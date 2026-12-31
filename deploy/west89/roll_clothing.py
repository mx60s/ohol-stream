"""Check or roll an existing West 89 dispatcher. This script cannot dispatch a game."""
import json
import os
from pathlib import Path
import sys
import tempfile
import time

import modal
import clothing_release as release
from clothing_release import b, previous, stage, WEST, OUT, PREDECESSOR, PARENT, KEY, JOB


def verified(spec):
    checked = json.loads((OUT / "checked.json").read_text())
    assert spec == checked["spec"]
    result = modal.FunctionCall.from_id(checked["worker"]).get(timeout=0)
    assert result == checked["proof"] and result["offline"] and result["verified"]
    assert result["native"] == b.NATIVE and result["model"] == b.MODEL
    marker = dict(**spec, worker=checked["worker"], verified=True, cost=0,
                  proof=stage.sha(OUT / "checked.json"), rollout=stage.sha(Path(__file__)))
    marker["version"] = b.digest(marker)
    return marker


def healthy(c, expected):
    assert __debug__ and not b.stopped(c) and not c.get("failure") and c.get(KEY) == expected
    arm = b.registered(c, b.STAMP)
    assert c.get(b.RELEASE) == PARENT
    assert modal.App.lookup(b.NAME, create_if_missing=False).app_id == PREDECESSOR["app"] == arm["app"]
    worker = modal.Function.from_name(b.NAME,"active").hydrate()
    assert worker.object_id == PREDECESSOR["function"] == arm["function"]
    stats = worker.get_current_stats()
    assert stats.num_running_inputs == 1 and not stats.backlog
    assert c.get("s009:job") == JOB and c.get("progress")["slot"] == "s009"
    assert c.get("s009:claimed")["hash"] == b.NATIVE and c.get("s009:claim")["stamp"] == b.STAMP
    lineage = previous.lineage(c) + (PARENT,)
    for name, ref in zip(("admission", "reader", "transfer", "reconnect"), lineage, strict=True):
        assert c.get("s009:" + name + "-release") == ref["version"]
    for key in ("claim","claimed","job","dispatch","dispatch-uncertain","status","admission-release",
                "reader-release","transfer-release","reconnect-release","clothing-release"):
        assert c.get("s010:" + key) is None
    h = c.get("s009:status")
    assert h["slot"] == h["physical"] == "s009" and h["seam"] == 60448
    assert h["turn"] >= h["exported"] > h["seam"] and h["alive"] > 0
    assert h["phase"] == "playing" and h["model"] == b.MODEL and not h["halt"] and not h["failed"]
    assert time.time() - h["at"] < 120 and h["deadline"]/1000 > time.time() + 3600
    return h["turn"]


def kernel(ancestors, child, early=None):
    key = KEY
    def run(n, stamp):
        import hashlib, sys, modal
        from pathlib import Path
        sys.path.insert(0, "/opt/driver")
        import bridge
        c = modal.Dict.from_name(bridge.SERIES)
        try:
            assert __debug__ and type(n) is int and n >= child["firstSlot"] == 10
            assert stamp == bridge.STAMP
            entries = (
                ("admission","handoff89:v2"), ("reader","handoff89:reader-v1"),
                ("transfer","handoff89:transfer-v1"), ("reconnect",bridge.RELEASE), ("clothing",key))
            records = (*ancestors, child)
            if early is not None:
                entries += (("early-clothing","handoff89:early-clothing-v1"),)
                records += (early,)
                assert early["firstSlot"] == 10 and early["verified"] and early["cost"] == 0
                assert bridge.digest({k:v for k,v in early.items() if k != "version"}) == early["version"]
                assert c.get("clothing89:pause") == early["intent"]
                assert c.get("s009:job") == early["intent"]["job"]
                saved = c.get("s009:status")
                assert bridge.digest(saved) == early["receipt"] and saved["backup"]["sha"] == early["source"]
                assert set(early["files"]) == {"/opt/driver/bridge.py", "/opt/guard/clone.py"}
            last = stamp
            for (_, pointer), meta in zip(entries, records, strict=True):
                assert c.get(pointer) == meta and meta["parent"] == last
                last = meta["version"]
            assert records[0]["source"] == bridge.SEALED and records[2]["version"] == bridge.TRANSFER
            for ref in (records[0], records[2], records[3], child):
                assert ref["verified"] and ref["cost"] == 0
            for record in (records[3], child):
                assert bridge.digest({k:v for k,v in record.items() if k != "version"}) == record["version"]
            pins = child["files"] if early is None else {**child["files"], **early["files"]}
            for name, expected in pins.items():
                p = Path(name)
                assert p.resolve() == p and hashlib.sha256(p.read_bytes()).hexdigest() == expected
            for (name, _), meta in zip(entries, records, strict=True):
                target = "s%03d:%s-release" % (n, name)
                if not c.put(target, meta["version"], skip_if_exists=True):
                    assert c.get(target) == meta["version"]
        except Exception as exc:
            bridge.error(c, "s%03d" % n, exc)
            raise RuntimeError("West 89 clothing release verification failed") from None
        return bridge.active(n, stamp)
    return run


def main(mode):
    assert mode in ("test", "check", "apply")
    os.umask(0o077)
    OUT.mkdir(exist_ok=True)
    files, spec = release.test()
    if mode == "test":
        return release.check(files, spec)
    c = modal.Dict.from_name(b.SERIES)
    marker = verified(spec)
    receipt = OUT / "rolled.json"
    assert not receipt.exists()
    before = healthy(c, None)
    ancestors = previous.lineage(c) + (PARENT,)
    print("Verified job", JOB, "round", before, "child", marker["version"], flush=True)
    if mode == "check":
        return
    sys.path.insert(0, str(WEST.parent / "v38-proxy"))
    import check
    assert check.available() > 1
    auth = modal.Secret.from_dict({"OPENROUTER_API_KEY":check.key()})
    app = modal.App(b.NAME, include_source=False)
    with tempfile.TemporaryDirectory() as tmp:
        im = release.image(tmp, files)
        volume = modal.Volume.from_name(b.SERIES)
        fn = app.function(image=im, cpu=(1.25,5), memory=(6144,45056), timeout=72500,
            serialized=True, nonpreemptible=True, max_containers=1, single_use_containers=True,
            retries=0, volumes={"/series":volume}, secrets=[auth], name="active")(
                previous.with_observer(kernel(ancestors, marker), marker["spectator"]))
        assert release.manifest(release.changes()) == spec and verified(spec) == marker
        before = healthy(c, None)
        assert c.put(KEY, marker, skip_if_exists=True)
        with modal.enable_output():
            app.deploy(strategy="rolling")
        assert app.app_id == PREDECESSOR["app"] and fn.object_id == PREDECESSOR["function"]
    for _ in range(14):
        after = healthy(c, marker)
        if after >= before + 3:
            break
        time.sleep(4)
    assert after > before, "Verify the existing game before taking further action"
    with receipt.open("x") as f:
        json.dump(dict(app=app.app_id, function=fn.object_id, release=marker, observedJob=JOB,
                       before=before, after=after, at=time.time()), f, indent=2)
    print("Same writer advancing", before, after, marker["version"], flush=True)


if __name__ == "__main__":
    main(sys.argv[1])
