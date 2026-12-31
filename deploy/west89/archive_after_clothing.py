"""Upgrade only West 89's terminal public preserver after its s009 job succeeded.

Run 'check' or 'apply' with WEST89_ROOT pointing at the historical release tree.
No dispatch, controller mutation, game credentials, private archive copy or HTTP
endpoint. The running game continues independently. Only a later terminal job
can write the public volume.
"""
import hashlib
import inspect
import json
import os
from pathlib import Path
import re
import sys
import textwrap
import time

if not __debug__:
    raise RuntimeError("Assertions required")
WEST = Path(os.environ["WEST89_ROOT"]).resolve(strict=True)
SOURCE = WEST / "next89/public_archive/stream.py"
ORIGINAL = "5836d4b44d0bc462e067982307adae573926329858d86e3000065350b06d8818"
OUT = WEST / "wardrobe"
GAME = "v38-89-west"
SERIES = "ohol-west89-continuations"
FEED = "ohol-west-harvest-public-study89"
PUBLIC = "ohol-west-harvest-reader-snapshots-study89"
APP = "ohol-west89-recovery-archive"
JOB = "fc-01MB6TJHX72QKWD9F55WGZJRPR"
STAMP = "c051737afa7e5b3ea501f98fdfb420180d07a861f7e28dee22070f5feac0250f"
CLOTHING = "e32b9688f9898108aee74a94c7002735948d4e94fa33bea81683026d8330e7fc"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def digest(value):
    return sha(json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode())


def verify_pause(control, pin, saved, continued):
    """Included in the serialized worker, with no reference to local files."""
    import hashlib
    import json

    def signature(value):
        return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()).hexdigest()

    assert control.get("s009:job") == pin["intent"]["job"]
    assert control.get("clothing89:pause") == pin["intent"]
    assert signature(saved) == pin["receipt"] and saved["backup"]["sha"] == pin["source"]
    assert saved["turn"] == pin["turn"] >= pin["intent"]["turn"] > saved["seam"] == 60448
    assert saved["more"] is False and saved["complete"] is True and saved["headroomStop"] is True
    assert saved["stopReason"] == "budget-stop" and saved["halt"] == "finished" and saved["alive"] > 0
    assert control.get("s009:claim")["stamp"] == pin["stamp"]
    release = control.get("handoff89:clothing-v1")
    assert release["version"] == pin["intent"]["version"]
    assert release["version"] == signature({k: v for k, v in release.items() if k != "version"})
    if continued:
        child = control.get("handoff89:early-clothing-v1")
        assert child["version"] == signature({k: v for k, v in child.items() if k != "version"})
        assert child["verified"] is True and child["cost"] == 0 and child["firstSlot"] == 10
        assert child["parent"] == release["version"] == control.get("s010:clothing-release")
        assert child["version"] == control.get("s010:early-clothing-release")
        for field in ("intent", "receipt", "source", "roster", "turn"):
            assert child[field] == pin[field]
        if pin.get("child"):
            assert pin["child"] == child["version"]


def bind(control, saved, raw, pause, job):
    """Seal the exact terminal receipt and durable public manifest together."""
    assert pause["version"] == CLOTHING and pause["slot"] == "s009" and pause["job"] == JOB
    assert pause["container"] == "ta-01MB6TJJ3JJ4N1RA9YMGMYG0FR"
    assert saved["id"] == GAME and saved["slot"] == saved["physical"] == "s009"
    assert saved["model"] == "deepseek/deepseek-v4.1-flash-1214"
    assert saved["phase"] == "stopped" and saved["failed"] is False and saved["committed"] is True
    assert saved["calls"]["missingCost"] == saved["pending"] == 0
    backup = saved["backup"]
    assert backup["name"] == "complete" and re.fullmatch("[a-f0-9]{64}", backup["sha"])
    assert 0 < backup["bytes"] < 130 * 2**30
    idx = json.loads(raw)
    assert idx["run"] == "pilot-" + GAME and idx["phase"] == "finished" and idx["callSource"] == "relay"
    assert idx["round"] == saved["turn"] == saved["exported"]
    assert len(idx["agents"]) == saved["births"] == len(idx["fileDigests"])
    assert sum(a["alive"] for a in idx["agents"]) == saved["alive"] == saved["births"] - saved["deaths"]
    assert sum(a["turns"] for a in idx["agents"]) == idx["lastSeq"] + 1
    assert set(idx["fileDigests"]) == {a["agent"] + ".bin" for a in idx["agents"]}
    for name, sig in idx["fileDigests"].items():
        assert re.fullmatch(r"a[0-9]{2}\.[1-9][0-9]{0,3}\.bin", name) and re.fullmatch("[a-f0-9]{64}", sig)
    child = control.get("handoff89:early-clothing-v1")
    pin = dict(slot="s009", turn=saved["turn"], source=backup["sha"], receipt=digest(saved),
               roster=sha(raw), archive=job, intent=pause, stamp=STAMP, child=child and child["version"])
    verify_pause(control, pin, saved, bool(control.get("s010:claim")))
    return pin


def resolve_mount(code):
    # Modal mounts may expose /published as a symlink. Resolve only the
    # infrastructure root. The game folder must still be an ordinary directory.
    old = "folder=Path('/published')/g"
    assert code.count(old) == 1
    return code.replace(old, "folder=Path('/published').resolve(strict=True)/g")


def source(pin):
    """Derive the worker from the exact deployed verifier. Keep all prefix checks."""
    raw = SOURCE.read_bytes()
    assert sha(raw) == ORIGINAL
    code = raw.decode().split("def preserve(", 1)[1].split("if __name__=='__main__':", 1)[0]
    code = "def preserve(" + code

    def change(old, new):
        nonlocal code
        assert code.count(old) == 1, old
        code = code.replace(old, new)

    change("    complete=set()", "    complete=set()\n    pin=" + repr(pin) + "\n" +
           textwrap.indent(inspect.getsource(verify_pause), "    "))
    change("assert last>=7", "assert last>=9")
    change("                if number==last:", """                if number==9:
                    verify_pause(control,pin,s,last>9)
                    if last>9:
                        seam=s['turn']
                        continue
                if number==last:""")
    change("                    return base", "                    return pin")
    # Before replacing the published head, retain the complete s009 image in
    # a sibling directory. A failed staging attempt never alters its source.
    change("        first=old['lastSeq']+1", """        saved=folder.parent/('.s009-'+base['roster'])
        saved.mkdir(mode=0o700,exist_ok=True)
        assert saved.resolve()==saved and not saved.is_symlink()
        def preserve_file(name,data):
            target=saved/name
            assert not target.is_symlink()
            if target.exists():
                assert target.read_bytes()==data
            else:
                with tempfile.NamedTemporaryFile(dir=saved,delete=False) as out:
                    assert out.write(data)==len(data)
                os.replace(out.name,target)
        first=old['lastSeq']+1""")
    anchor = "                    assert digest(original)==old['fileDigests'][name]"
    change(anchor, anchor + "\n                    preserve_file(name,original)")
    change("            assert all(extra)", """            assert all(extra)
            preserve_file('agents.json',prior)""")
    # An idempotent retry of the old terminal job must match its exact digest.
    anchor = "        if original!=roster:return advance"
    change(anchor, "        if idx['round']==base['turn']:assert digest(original)==digest(roster)==base['roster']\n" + anchor)
    return resolve_mount(code)


def build(code, modal, public, snapshots):
    namespace = dict(__name__="__main__", modal=modal, public=public, snapshots=snapshots)
    exec(compile(code, "<west89-terminal-preserver>", "exec"), namespace)
    return namespace["preserve"]


def run(mode):
    import modal
    assert mode in ("check", "apply")
    os.umask(0o077)
    receipt = OUT / "archive-clothing.json"
    app_id = modal.App.lookup(APP, create_if_missing=False).app_id
    current = modal.Function.from_name(APP, "preserve").hydrate()
    control = modal.Dict.from_name(SERIES)
    public = modal.Volume.from_name(PUBLIC).hydrate()
    feed = modal.Dict.from_name(FEED).hydrate()
    saved = control.get("s009:status")
    job = control.get("archive-job")
    assert job and modal.FunctionCall.from_id(job).get(timeout=0) == [GAME], "Wait for the s009 archive"
    pause = json.loads((OUT / "pause.json").read_bytes())
    raw = b"".join(public.read_file(GAME + "/agents.json"))
    assert saved["turn"] == 61916 and (saved["births"], saved["deaths"], saved["alive"]) == (967, 943, 24)
    assert saved["startedAt"] == 1798747412273 and saved["now"] == 1798752778378
    pin = bind(control, saved, raw, pause, job)
    private = modal.Volume.from_name(SERIES)
    root = "s009/" + GAME + "/"
    entry, = private.listdir(root + "complete.tar.gz")
    assert entry.size == saved["backup"]["bytes"]
    assert b"".join(private.read_file(root + "complete.sha256")).decode().split() == [pin["source"], "complete.tar.gz"]
    code = source(pin)
    worker = build(code, modal, public, feed)

    def stable():
        assert control.get("archive-job") == job and control.get("s009:status") == saved
        assert b"".join(public.read_file(GAME + "/agents.json")) == raw
        if not control.get("s010:claim"):
            assert control.get("latest") == saved and feed.get(GAME + "/agents.json") == raw
        verify_pause(control, pin, saved, bool(control.get("s010:claim")))
        stats = current.get_current_stats()
        assert not stats.num_running_inputs and not stats.backlog

    stable()
    print("Verified terminal archive", job, "s009", pin["turn"], pin["roster"], flush=True)
    if mode == "check":
        return
    assert not receipt.exists(), "Already deployed. Check archive-clothing.json."
    app = modal.App(APP, include_source=False)
    fn = app.function(name="preserve", serialized=True, image=modal.Image.debian_slim(python_version="3.12"),
                      cpu=.5, memory=1024, max_containers=1, nonpreemptible=True, volumes={"/published": public},
                      timeout=86400, retries=0, scaledown_window=5)(worker)
    stable()
    with modal.enable_output():
        app.deploy(strategy="rolling")
    assert app.app_id == app_id and fn.object_id == current.object_id
    with receipt.open("x") as fp:
        json.dump(dict(app=app_id, function=fn.object_id, pin=pin, worker=sha(code.encode()), at=time.time()), fp, indent=2)
    print("Updated terminal public preserver", app_id, fn.object_id, flush=True)


if __name__ == "__main__":
    mode, = sys.argv[1:]
    run(mode)
