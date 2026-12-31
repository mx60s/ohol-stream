"""Keep the terminal reader archive append-only across West 89's iron update.

Run check or apply only after the s010 public archive and s011 release exist.
This changes only the idle public preserver. The worker has no private mount,
inference credentials, dispatch path or HTTP endpoint.
"""
import inspect
import json
import os
import re
import sys
import textwrap
import time

import archive_after_clothing as prior

OUT = prior.WEST / "iron"
GAME = prior.GAME
JOB = "fc-01MB71PCTB8E41X9QFTY5HJMMZ"
CONTAINER = "ta-01MB71PD8JY0Y0Y2BKV1MQP7RR"
FINAL = "eb8b25e1dcf4795a5796c45451a3a0fa44af1222097a63ef3ef2e4cd0b3bc727"
WORKER = "86075f6fac61f32c1e054700abcdca3a801b02aae69ab2310e5f814911101dbe"


def previous():
    """Verify the source and roster pins of the deployed s009 → s010 worker."""
    receipt = json.loads((prior.OUT / "archive-clothing.json").read_bytes())
    assert receipt["worker"] == WORKER == prior.sha(prior.source(receipt["pin"]).encode())
    return receipt


def verify_iron(control, old, pin, saved, continued):
    """Runs locally and in the serialized preserver, independent of this module."""
    import hashlib
    import json

    def digest(data):
        return hashlib.sha256(json.dumps(data, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()).hexdigest()

    assert pin["slot"] == saved["physical"] == saved["slot"] == "s010"
    assert control.get("s010:job") == pin["intent"]["job"]
    assert control.get("iron89:pause") == pin["intent"]
    assert control.get("s010:claim")["stamp"] == old["stamp"] == pin["stamp"]
    assert control.get("s010:early-clothing-release") == old["child"] == pin["intent"]["version"]
    assert saved["turn"] == saved["exported"] == pin["turn"] >= pin["intent"]["turn"] > saved["seam"] == old["turn"]
    assert saved["stopReason"] == "budget-stop" and saved["halt"] == "finished" and saved["headroomStop"] is True
    assert saved["complete"] is True and saved["more"] is False and saved["alive"] > 0
    assert digest(saved) == pin["receipt"] and saved["backup"]["sha"] == pin["source"]
    release = control.get("handoff89:iron-v1")
    assert release["version"] == pin["child"] == digest({k:v for k,v in release.items() if k != "version"})
    assert release["firstSlot"] == 11 and release["parent"] == old["child"]
    assert release["job"] == pin["intent"]["job"]
    assert release["verified"] is True and release["cost"] == 0
    for field in ("intent", "turn", "receipt", "source", "roster", "final"):
        assert release[field] == pin[field]
    if continued:
        assert control.get("s011:clothing-release") == old["intent"]["version"]
        assert control.get("s011:iron-release") == release["version"]
        assert control.get("s011:early-clothing-release") == old["child"]


def bind(control, old, saved, raw, pause, job):
    """Bind the game receipt to the exact s010 public head and s011 release."""
    prior.verify_pause(control, old, control.get("s009:status"), True)
    assert pause["job"] == JOB and pause["slot"] == "s010" and pause["container"] == CONTAINER
    assert job and job != old["archive"]
    assert saved["id"] == GAME and saved["model"] == "deepseek/deepseek-v4.1-flash-1214"
    assert saved["phase"] == "stopped" and saved["failed"] is False and saved["committed"] is True
    assert saved["calls"]["missingCost"] == saved["pending"] == 0
    assert not saved["transfer"].get("historyFailure") and saved["transfer"].get("hydrated")
    backup = saved["backup"]
    assert backup["name"] == "complete" and re.fullmatch("[a-f0-9]{64}", backup["sha"])
    assert 0 < backup["bytes"] < 130 * 2**30
    idx = json.loads(raw)
    assert idx["run"] == "pilot-" + GAME and idx["phase"] == "finished" and idx["callSource"] == "relay"
    assert idx["round"] == saved["turn"]
    assert len(idx["agents"]) == saved["births"] == len(idx["fileDigests"])
    assert sum(a["alive"] for a in idx["agents"]) == saved["alive"] == saved["births"] - saved["deaths"]
    assert sum(a["turns"] for a in idx["agents"]) == idx["lastSeq"] + 1
    assert set(idx["fileDigests"]) == {a["agent"] + ".bin" for a in idx["agents"]}
    for name, sig in idx["fileDigests"].items():
        assert re.fullmatch(r"a[0-9]{2}\.[1-9][0-9]{0,3}\.bin", name) and re.fullmatch("[a-f0-9]{64}", sig)
    release = control.get("handoff89:iron-v1")
    pin = dict(slot="s010", turn=saved["turn"], source=backup["sha"], receipt=prior.digest(saved),
               roster=prior.sha(raw), archive=job, intent=pause, stamp=prior.STAMP, child=release["version"], final=FINAL)
    verify_iron(control, old, pin, saved, bool(control.get("s011:claim")))
    return pin


def source(old, pin):
    """Retain the old checks, including mount resolution and exact life prefixes."""
    code = prior.source(old)

    def change(before, after):
        nonlocal code
        assert code.count(before) == 1, before
        code = code.replace(before, after)

    change("    complete=set()", "    complete=set()\n    iron=" + repr(pin) + "\n" +
           textwrap.indent(inspect.getsource(verify_iron), "    "))
    change("assert last>=9", "assert last>=10")
    change("                if number==last:", """                if number==10:
                    verify_iron(control,pin,iron,s,last>10)
                    if last>10:
                        seam=s['turn']
                        continue
                if number==last:""")
    change("                    return pin", "                    return iron")
    change("folder.parent/('.s009-'+base['roster'])", "folder.parent/('.s010-'+base['roster'])")
    return code


def run(mode):
    import modal

    if mode not in ("check", "apply") or not __debug__:
        raise SystemExit("Expected check or apply with assertions enabled")
    os.umask(0o077)
    receipt = OUT / "archive-iron.json"
    deployed = previous()
    old = deployed["pin"]
    app_id = modal.App.lookup(prior.APP, create_if_missing=False).app_id
    current = modal.Function.from_name(prior.APP, "preserve").hydrate()
    assert app_id == deployed["app"] and current.object_id == deployed["function"]
    control = modal.Dict.from_name(prior.SERIES)
    public = modal.Volume.from_name(prior.PUBLIC).hydrate()
    feed = modal.Dict.from_name(prior.FEED).hydrate()
    saved = control.get("s010:status")
    assert (saved["turn"], saved["births"], saved["deaths"], saved["alive"]) == (62232, 972, 949, 23)
    assert saved["startedAt"] == 1798754264803 and saved["now"] == 1798755189906
    release = json.loads((OUT / "early-release.json").read_bytes())["release"]
    assert release == json.loads((OUT / "early-plan.json").read_bytes()) == control.get("handoff89:iron-v1")
    job = control.get("archive-job")
    assert job and job != old["archive"] and modal.FunctionCall.from_id(job).get(timeout=0) == [GAME]
    pause = json.loads((OUT / "pause.json").read_bytes())
    raw = b"".join(public.read_file(GAME + "/agents.json"))
    pin = bind(control, old, saved, raw, pause, job)
    private = modal.Volume.from_name(prior.SERIES)
    root = "s010/" + GAME + "/"
    entry, = private.listdir(root + "complete.tar.gz")
    assert entry.size == saved["backup"]["bytes"]
    assert b"".join(private.read_file(root + "complete.sha256")).decode().split() == [pin["source"], "complete.tar.gz"]
    code = source(old, pin)
    worker = prior.build(code, modal, public, feed)

    def stable():
        assert control.get("archive-job") == job and control.get("s010:status") == saved
        assert b"".join(public.read_file(GAME + "/agents.json")) == raw
        earlier = b"".join(public.read_file(".s009-" + old["roster"] + "/agents.json"))
        assert prior.sha(earlier) == old["roster"]
        if not control.get("s011:claim"):
            assert control.get("latest") == saved and feed.get(GAME + "/agents.json") == raw
        assert bind(control, old, saved, raw, pause, job) == pin
        stats = current.get_current_stats()
        assert not stats.num_running_inputs and not stats.backlog

    stable()
    print("Verified terminal archive", job, pin["slot"], pin["turn"], pin["roster"], flush=True)
    if mode == "check":
        return
    assert not receipt.exists(), "Already deployed. Check archive-iron.json."
    app = modal.App(prior.APP, include_source=False)
    fn = app.function(name="preserve", serialized=True, image=modal.Image.debian_slim(python_version="3.12"),
                      cpu=.5, memory=1024, max_containers=1, nonpreemptible=True,
                      volumes={"/published": public}, timeout=86400, retries=0, scaledown_window=5)(worker)
    stable()
    with modal.enable_output():
        app.deploy(strategy="rolling")
    assert app.app_id == app_id and fn.object_id == current.object_id
    with receipt.open("x") as fp:
        json.dump(dict(app=app_id, function=fn.object_id, pin=pin, worker=prior.sha(code.encode()), at=time.time()), fp, indent=2)
    print("Updated terminal public preserver", app_id, fn.object_id, flush=True)


if __name__ == "__main__":
    mode, = sys.argv[1:]
    run(mode)
