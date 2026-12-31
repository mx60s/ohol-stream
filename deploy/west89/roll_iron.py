"""West 89 s010 owner-requested pause for the Iron Ore recipe correction.

bundle hashes the proposed files locally. check verifies the sealed s010.
deploy HASH only updates the idle dispatcher. resume admits this exact save
once, after successful public preservation. Later handoffs need deadlines.
"""
import json
import os
from pathlib import Path
import sys
import tempfile
import time

import modal
import early_clothing as e
from clothing_release import b, previous, stage
from early_clothing import r

OUT = e.WEST / "iron"
EARLY = json.loads(e.RECEIPT.read_bytes())["release"]
JOB = json.loads(e.STARTED.read_bytes())["job"]
KEY = "handoff89:iron-v1"
REQUIRED = ("agent/traceview.ts", "game/search.ts")
OPTIONAL = ("agent/trace.ts",)
RECEIPT = OUT / "early-release.json"
STARTED = OUT / "early-job.json"
PLAN = OUT / "early-plan.json"
PAUSE = "iron89:pause"
INTENT = json.loads((OUT / "pause.json").read_bytes())
TURN = 62232
FINAL = "eb8b25e1dcf4795a5796c45451a3a0fa44af1222097a63ef3ef2e4cd0b3bc727"
if not __debug__:
    raise RuntimeError("Checks required")
assert JOB == "fc-01MB71PCTB8E41X9QFTY5HJMMZ"
assert EARLY["version"] == "983e030ebfc7775c65ceb2566f99d83d29971b4a15156d9bf35e220d7d6eb70b"
assert b.digest(INTENT) == "21ed4add00fae280839b97dc67e5f03120d1153f22502000508577ea84491ddf"
assert INTENT["slot"] == "s010" and INTENT["job"] == JOB and INTENT["version"] == EARLY["version"]


def package(directory=OUT):
    """Only the explicitly listed runtime paths and their checksums may change."""
    assert __debug__ and EARLY == json.loads(e.APPROVED.read_bytes())
    assert EARLY["version"] == b.digest({k:v for k,v in EARLY.items() if k != "version"})
    files = e.original_files()
    overlay = e.overrides(EARLY["source"], EARLY["receipt"])
    assert EARLY["files"] == {k:r.digest(v) for k,v in overlay.items()}
    files.update(overlay)
    pins = {**e.CHILD["files"], **e.CHILD["spectator"], **EARLY["files"]}
    assert all(pins[k] == r.digest(v) for k,v in files.items())
    replace = stage.checkpoint.one
    frozen, client, release = [r.CLIENT + name for name in ("frozen.sha256","client.sha256","release.json")]
    manifest = files[frozen]
    touched = [frozen, client, release]
    for name in REQUIRED + OPTIONAL:
        path = directory / "agents/src" / name
        if name in OPTIONAL and not path.exists():
            continue
        assert path.resolve(strict=True) == path and path.is_file(), name
        key = r.ROOT + name
        prior = files[key] if key in files else (stage.checkpoint.C / "frozen/agents/src" / name).read_bytes()
        raw = path.read_bytes()
        if name in OPTIONAL and raw == prior:
            continue
        assert raw.strip() and raw != prior, name
        suffix = ("  ./agents/src/" + name + "\n").encode()
        manifest = replace(manifest, r.digest(prior).encode()+suffix, r.digest(raw).encode()+suffix)
        files[key] = raw
        touched.append(key)
    old, new = r.digest(files[frozen]).encode(), r.digest(manifest).encode()
    updated = replace(files[release], old, new)
    files[client] = replace(replace(files[client], old, new),
                            r.digest(files[release]).encode(), r.digest(updated).encode())
    files[release], files[frozen] = updated, manifest
    meta = dict(firstSlot=11, turn=TURN, final=FINAL, intent=INTENT, parent=EARLY["version"], job=JOB, script=stage.sha(Path(__file__)),
                files={k:r.digest(files[k]) for k in touched})
    meta["version"] = b.digest(meta)
    return files, meta


def verify_status(h):
    assert b.valid(h) and h["complete"] is True and h["more"] is False and 0 <= h["used"] < 119
    assert h["slot"] == h["physical"] == "s010" and h["seam"] == e.TURN
    assert h["turn"] == TURN and (h["births"],h["deaths"],h["alive"]) == (972,949,23)
    assert h["headroomStop"] and h["stopReason"] == "budget-stop" and h["halt"] == "finished"
    assert h["startedAt"] == 1798754264803 and h["now"] == 1798755189906
    assert h["startedAt"] < INTENT["at"]*1000 < h["now"] and INTENT["turn"] <= TURN
    assert h["transfer"].get("hydrated") and not h["transfer"].get("historyFailure")


def data_for(h, roster, directory=OUT):
    verify_status(h)
    assert len(roster) == 64 and all(c in "0123456789abcdef" for c in roster)
    files, bundle = package(directory)
    source, receipt = h["backup"]["sha"], b.digest(h)
    once = stage.checkpoint.one
    bridge = once(files[e.BRIDGE], b"        else:\n            assert successor(prior)",
        f"""        elif n==11:
            assert valid(prior) and prior['turn']=={TURN} and prior['seam']=={e.TURN}
            assert prior['stopReason']=='budget-stop' and prior['headroomStop'] and prior['halt']=='finished'
            assert prior['alive']==23 and prior['complete'] and not prior['more']
            assert prior['backup']['sha']=='{source}' and digest(prior)=='{receipt}'
            assert c.get('s010:job')=='{JOB}' and digest(c.get('{PAUSE}'))=='{b.digest(INTENT)}'
        else:
            assert successor(prior)""".encode())
    bridge = once(bridge, b"            if n!=10:assert prior['more'] and not prior['complete']",
        b"            if n not in (10,11):assert prior['more'] and not prior['complete']")
    bridge = once(bridge, b"        raw=roster(prior)",
        f"""        raw=roster(prior)
        if n==11:assert hashlib.sha256(raw).hexdigest()=='{roster}'""".encode())
    clone = once(files[e.CLONE], b"    else:\n        assert prior['stopReason']=='deadline'",
        f"""    elif sig=='{source}':
        assert prior['stopReason']=='budget-stop' and prior['turn']=={TURN} and prior['alive']==23
        assert hashlib.sha256((dest/'final.json').read_bytes()).hexdigest()=='{FINAL}'
    else:
        assert prior['stopReason']=='deadline'""".encode())
    marker = dict(bundle, source=source, receipt=receipt, roster=roster, verified=True, cost=0,
                  files=dict(bundle["files"]), bundle=bundle["version"])
    for path, data in ((e.BRIDGE, bridge), (e.CLONE, clone)):
        compile(data, path, "exec")
        files[path] = data
        marker["files"][path] = r.digest(data)
    del marker["version"]
    marker["version"] = b.digest(marker)
    return marker, files


def layers(c, meta):
    records = previous.lineage(c) + (r.PARENT, e.CHILD, EARLY, meta)
    names = ("admission","reader","transfer","reconnect","clothing","early-clothing","iron")
    keys = ("handoff89:v2","handoff89:reader-v1","handoff89:transfer-v1",b.RELEASE,e.KEY,e.ADDENDUM,KEY)
    return tuple(zip(names, keys, records, strict=True))


def dispatcher(chain):
    """Capture only data in the remote function. Keep all inherited release checks."""
    def active(n, stamp):
        from pathlib import Path
        import hashlib, sys, modal
        sys.path.insert(0, "/opt/driver")
        import bridge
        c = modal.Dict.from_name(bridge.SERIES)
        try:
            assert __debug__ and stamp == bridge.STAMP and type(n) is int and n >= 11
            prior, _, transfer, reconnect, clothing, early, iron = (m for _,_,m in chain)
            last = stamp
            for _, key, record in chain:
                assert c.get(key) == record and record["parent"] == last
                last = record["version"]
            assert prior["source"] == bridge.SEALED and transfer["version"] == bridge.TRANSFER
            for m in (prior, transfer, reconnect, clothing, early, iron):
                assert m["verified"] and m["cost"] == 0
            for m in (reconnect, clothing, early, iron):
                assert bridge.digest({k:v for k,v in m.items() if k != "version"}) == m["version"]
            assert early["firstSlot"] == clothing["firstSlot"] == 10 and iron["firstSlot"] == 11
            assert c.get("clothing89:pause") == early["intent"]
            assert c.get("s009:job") == early["intent"]["job"] and c.get("s010:job") == iron["job"]
            assert c.get("iron89:pause") == iron["intent"]
            pause = c.get("s010:status")
            assert bridge.digest(pause) == iron["receipt"] and pause["backup"]["sha"] == iron["source"]
            saved = c.get("s009:status")
            assert bridge.digest(saved) == early["receipt"] and saved["backup"]["sha"] == early["source"]
            assert set(early["files"]) == {"/opt/driver/bridge.py","/opt/guard/clone.py"}
            for name, sig in {**clothing["files"], **early["files"], **iron["files"]}.items():
                p = Path(name)
                assert p.resolve() == p and hashlib.sha256(p.read_bytes()).hexdigest() == sig
            for name, _, m in chain:
                key = "s%03d:%s-release" % (n, name)
                if not c.put(key, m["version"], skip_if_exists=True):
                    assert c.get(key) == m["version"]
        except Exception as exc:
            bridge.error(c, "s%03d" % n, exc)
            raise RuntimeError("West 89 iron recipe release verification failed") from None
        return bridge.active(n, stamp)
    return previous.with_observer(active, e.CHILD["spectator"])


def idle(c, expected):
    assert not b.stopped(c) and not c.get("failure") and c.get(KEY) == expected
    arm = b.registered(c,b.STAMP)
    assert modal.App.lookup(b.NAME, create_if_missing=False).app_id == arm["app"] == e.PREDECESSOR["app"]
    writer = modal.Function.from_name(b.NAME, "active").hydrate()
    assert writer.object_id == arm["function"] == e.PREDECESSOR["function"]
    for name in (b.NAME, b.LEGACY, "ohol-west89-ongoing"):
        stats = modal.Function.from_name(name, "active").get_current_stats()
        assert not stats.num_running_inputs and not stats.backlog, name
    assert c.get("s010:job") == JOB and c.get("s010:claimed")["hash"] == b.NATIVE
    assert c.get("s010:claim")["stamp"] == c.get("s010:dispatch")["stamp"] == b.STAMP
    assert c.get("clothing89:pause") == e.INTENT and c.get("s009:job") == e.JOB
    saved = c.get("s009:status")
    assert e.data_for(saved, EARLY["roster"])[0] == EARLY
    assert c.get(PAUSE) == INTENT
    chain = layers(c, expected)
    for name, key, record in chain[:-1]:
        assert c.get(key) == record and c.get("s010:"+name+"-release") == record["version"]
    for suffix in ("status","job","claim","claimed","dispatch","dispatch-uncertain","startup-failure",
                   "unverified","owner-close",*(name+"-release" for name,_,_ in chain)):
        assert c.get("s011:"+suffix) is None, suffix
    for suffix in ("unverified","owner-close","startup-failure"):
        assert c.get("s010:"+suffix) is None, suffix
    p = c.get("progress")
    h = c.get("s010:status")
    verify_status(h)
    assert c.get("latest") == h
    assert p["slot"] == "s010" and p["finished"] and p["healthy"] and p["reason"] == "budget-stop"
    assert p["micro"] == h["cumulativeMicro"] == saved["cumulativeMicro"] + round(h["used"]*1e6)
    roster = r.digest(b.roster(h))
    assert not b.stopped(c)
    return arm, h, roster


def verify_seal(h):
    v = modal.Volume.from_name(b.SERIES)
    root = "s010/" + b.GAME + "/"
    backup = h["backup"]
    assert b"".join(v.read_file(root+"complete.sha256")).decode().split() == [backup["sha"],"complete.tar.gz"]
    sizes = {Path(row.path).name:row.size for row in v.listdir(root)}
    assert sizes["complete.tar.gz"] == backup["bytes"]
    if fast := backup.get("resume"):
        assert fast["source"] == backup["sha"] and sizes["resume.tar.gz"] == fast["bytes"] > 0
    print("Sealed save",TURN,h["alive"],backup["bytes"],"fast transfer",bool(backup.get("resume")),flush=True)


def archive_done(c, roster):
    job = c.get("archive-job")
    assert job and job != json.loads(e.STARTED.read_bytes())["archive"]
    assert modal.FunctionCall.from_id(job).get(timeout=0) == [b.GAME]
    v = modal.Volume.from_name("ohol-west-harvest-reader-snapshots-study89")
    assert r.digest(b"".join(v.read_file(b.GAME+"/agents.json"))) == roster
    assert c.get("archive-job") == job
    return job


def credit():
    sys.path.insert(0,str(e.WEST.parent/"v38-proxy"))
    import check
    assert check.available() > 1
    return check


def deploy(c, expected_bundle=None):
    assert not PLAN.exists() and not RECEIPT.exists() and not STARTED.exists()
    arm, h, roster = idle(c, None)
    verify_seal(h)
    spec, files = data_for(h, roster)
    print("Bundle SHA256", spec["bundle"], "release", spec["version"], flush=True)
    if expected_bundle is None:
        return
    assert expected_bundle == spec["bundle"]
    secret = modal.Secret.from_dict({"OPENROUTER_API_KEY":credit().key()})
    app = modal.App(b.NAME, include_source=False)
    with tempfile.TemporaryDirectory() as tmp:
        fn = app.function(image=r.image(tmp,files), cpu=(1.25,5), memory=(6144,45056), timeout=72500,
                          serialized=True, nonpreemptible=True, max_containers=1, single_use_containers=True,
                          retries=0, volumes={"/series":modal.Volume.from_name(b.SERIES)},
                          secrets=[secret], name="active")(dispatcher(layers(c, spec)))
        assert data_for(h, roster) == (spec, files)
        assert idle(c, None) == (arm, h, roster)
        with PLAN.open("x") as f:
            json.dump(spec, f, indent=2)
        assert c.put(KEY, spec, skip_if_exists=True)
        with modal.enable_output():
            app.deploy(strategy="rolling")
        assert app.app_id == arm["app"] and fn.object_id == arm["function"]
    assert idle(c, spec) == (arm, h, roster)
    with RECEIPT.open("x") as f:
        json.dump(dict(app=app.app_id, function=fn.object_id, release=spec, at=time.time()), f, indent=2)
    print("Deployed idle dispatcher. No game submitted.",flush=True)


def resume(c):
    assert not STARTED.exists()
    receipt = json.loads(RECEIPT.read_bytes())
    spec = receipt["release"]
    arm, h, roster = idle(c, spec)
    assert arm["app"] == receipt["app"] and arm["function"] == receipt["function"]
    assert spec == json.loads(PLAN.read_bytes()) == data_for(h, roster)[0]
    verify_seal(h)
    archived = archive_done(c, roster)
    credit()
    assert not b.stopped(c)
    job = b.spawn(c, 11, arm)
    with STARTED.open("x") as f:
        json.dump(dict(at=time.time(),job=job,archive=archived,turn=TURN),f,indent=2)
    print("Handoff",job,flush=True)
    assert job.startswith("fc-"), "Inspect existing dispatch. Do not submit a second time."


if __name__ == "__main__":
    os.umask(0o077)
    args = sys.argv[1:]
    if args == ["bundle"]:
        print(json.dumps(package()[1],indent=2))
    elif args == ["check"]:
        deploy(modal.Dict.from_name(b.SERIES))
    elif len(args)==2 and args[0]=="deploy":
        deploy(modal.Dict.from_name(b.SERIES),args[1])
    elif args == ["resume"]:
        resume(modal.Dict.from_name(b.SERIES))
    else:
        raise SystemExit("Expected bundle, check, deploy SHA256, or resume")
