"""West 89 s011 observer renewal and its single s012 missing-dispatch fallback.

Use status or ready for read-only inspection. After s011 is playing, run deploy
once, followed by launch once. Never retry an uncertain operation. Inspect the
reservations and use verify to check an already launched observer. This tool
submits no gameplay, and the observer has no game volume or model credentials.
"""
import hashlib
import json
import sys
import time

import patrol_s011_overlay as previous

m, b, p, modal = previous.m, previous.b, previous.p, previous.modal
TOKEN = previous.BASE
OUT = m.WEST / "iron"
KEY = p.PREFIX + "s012-overlay"
RENEW, JOB, EPOCH = (p.PREFIX + key + "-3" for key in ("renew", "job", "epoch"))
PRIOR = "s010"
LIVE = "s011"
OLD_JOB = "fc-01MB71SQXNCXJZZQ2J89EEJAN2"

FINAL = "eb8b25e1dcf4795a5796c45451a3a0fa44af1222097a63ef3ef2e4cd0b3bc727"
EXTRA = ("clothing-release", "early-clothing-release", "iron-release")
PINS = previous.PINS + ("s009:status", "iron89:pause", "handoff89:iron-v1",
                        "s011:job", "s011:clothing-release", "s011:early-clothing-release",
                        "s011:iron-release")


def verify_release(c, prior, pause):
    assert (prior["turn"], prior["alive"], prior["births"], prior["deaths"]) == (62232, 23, 972, 949)
    assert prior["now"] == 1798755189906 and prior["startedAt"] == 1798754264803
    release = c.get("handoff89:iron-v1")
    assert release == json.loads((OUT / "early-release.json").read_text())["release"]
    assert release == json.loads((OUT / "early-plan.json").read_text())
    assert release["turn"] == prior["turn"] and release["firstSlot"] == 11
    assert release["job"] == pause["job"] and release["intent"] == pause
    assert release["parent"] == pause["version"] == c.get("s010:early-clothing-release")
    assert release["source"] == prior["backup"]["sha"] and release["receipt"] == b.digest(prior)
    assert release["final"] == FINAL and release["verified"] and release["cost"] == 0
    assert release["version"] == b.digest({k:v for k,v in release.items() if k != "version"})
    assert release["version"] == c.get("s011:iron-release")
    for k in ("clothing-release", "early-clothing-release"):
        assert c.get("s011:"+k) == c.get("s010:"+k)
    job = json.loads((OUT / "early-job.json").read_text())
    assert job["turn"] == prior["turn"] and job["job"] == c.get("s011:job")
    return release["version"], job["job"]


def gate(c, d):
    assert p.enabled(d, TOKEN) and not p.stopped(c) and not p.fault(c, b)
    assert p.count(p.WRITER) == (1, 0) and p.count(p.APP, "observe") == (0, 0)
    assert d.get(JOB) is None and d.get(EPOCH) is None
    assert c.get("progress")["slot"] == LIVE and not c.get(LIVE+":owner-close")
    assert not c.get(LIVE+":unverified") and not c.get(LIVE+":startup-failure")


def original_image(c, d):
    """Reproduce and verify the s011 fallback before building on top of it."""
    pins = [c.get(k) for k in previous.PINS]
    _, pause, clothing, release, parent_id, release_id, job = pins
    assert pins[0] == pause["job"] and release["intent"] == pause
    assert clothing["version"] == parent_id == release["parent"] == m.CLOTHING["version"]
    assert release["version"] == release_id and release["turn"] == 61916
    assert release == json.loads((m.WEST / "wardrobe/early-release.json").read_text())["release"]
    assert job == json.loads((m.WEST / "wardrobe/early-job.json").read_text())["job"]
    assert release["receipt"] == b.digest(c.get("s009:status"))
    original = previous.render(release["receipt"], b.digest(pins))
    record = dict(base=TOKEN, release=release_id, writer=job, sha=hashlib.sha256(original).hexdigest())
    assert d.get(previous.KEY + ":done") == record
    reservation = d.get(previous.KEY)
    assert reservation and {k:v for k,v in reservation.items() if k != "at"} == record
    epoch2 = d.get(m.RENEW)
    assert epoch2["writer"] == job and epoch2["release"] == release_id
    return original


def render(original, status_digest, pins_digest):
    """Allow the verified early s010 only upstream of a *deadline* on s011."""
    src = original.decode()
    before = "else b.successor(prev))"
    guard = "or reserved(c,key)\n"
    assert src.count(before) == src.count(guard) == 1
    src = src.replace(before, "else _iron(c,b,prev) if n==11 else b.successor(prev))")
    src = src.replace(guard, guard + "                or (n==11 and not _iron(c,b,c.get('s010:status')))\n")
    src += f"""
def _iron(c,b,prev):
    return (b.digest(prev)=={status_digest!r} and b.valid(prev)
            and b.digest([c.get(k) for k in {PINS!r}])=={pins_digest!r}
            and all(c.get('s012:'+suffix) is None for suffix in {EXTRA!r}))
"""
    compile(src, "patrol.py", "exec")
    return src.encode()


def prepare(c, d):
    assert d.get(RENEW) is None, "Renewal already reserved. Inspect status."
    gate(c, d)
    assert b.registered(c, p.EXPECTED)["stamp"] == p.EXPECTED
    old = d.get("status")
    assert d.get(m.JOB) == d.get(m.EPOCH)["job"] == OLD_JOB
    assert d.get(m.deployed.DEPLOY)["token"] == old["patrol"] == TOKEN
    assert old["slot"] == PRIOR and old["state"] == "credit stop"
    assert modal.FunctionCall.from_id(OLD_JOB).get(timeout=0) == "credit stop"
    original = original_image(c, d)
    pause = c.get("iron89:pause")
    assert pause == json.loads((OUT / "pause.json").read_text())
    assert pause["job"] == c.get(PRIOR+":job") and pause["slot"] == PRIOR
    prior = c.get(PRIOR+":status")
    assert b.valid(prior) and prior["slot"] == prior["physical"] == PRIOR
    assert prior["stopReason"] == "budget-stop" and prior["headroomStop"] and prior["alive"] > 0
    assert prior["complete"] and not prior["more"] and prior["halt"] == "finished"
    assert prior["turn"] >= old["turn"] >= pause["turn"] > prior["seam"] == 61916
    assert prior == c.get("latest")
    assert not (prior.get("transfer") or {}).get("historyFailure")
    for slot in (PRIOR, LIVE):
        assert c.get(slot+":claim")["stamp"] == c.get(slot+":dispatch")["stamp"] == p.EXPECTED
        assert c.get(slot+":claimed")["hash"] == b.NATIVE and c.get(slot+":job")
    progress, h = c.get("progress"), c.get(LIVE+":status")
    assert not progress.get("finished") and progress["priorMicro"] == prior["cumulativeMicro"]
    assert h["id"] == p.GAME and h["slot"] == h["physical"] == LIVE and h["model"] == p.MODEL
    assert h["phase"] == "playing" and h["turn"] > h["seam"] == prior["turn"]
    assert h["alive"] > 0 and h["verified"] > 0 and -30 <= time.time() - h["at"] < 180
    assert not any(h.get(k) for k in ("headroomStop", "stopReason", "failed", "halt", "committed"))
    assert not (h.get("transfer") or {}).get("historyFailure")
    assert not p.reserved(c, "s012") and d.get("s012:rescue") is None
    assert all(c.get("s012:"+k) is None for k in EXTRA)
    release, writer = verify_release(c, prior, pause)
    data = render(original, b.digest(prior), b.digest([c.get(k) for k in PINS]))
    receipt = dict(base=TOKEN, previous=hashlib.sha256(original).hexdigest(),
                   writer=writer, release=release, source=prior["backup"]["sha"],
                   sha=hashlib.sha256(data).hexdigest())
    return data, receipt, old, h["turn"]


def deploy(c, d):
    assert d.get(KEY) is None and d.get(KEY+":done") is None, "Inspect prior deployment."
    data, record, _, _ = prepare(c, d)
    reservation = dict(record, at=time.time())
    assert d.put(KEY, reservation, skip_if_exists=True)
    assert prepare(c, d)[:2] == (data, record) and d.get(KEY) == reservation
    previous.deploy_image(data)
    assert prepare(c, d)[:2] == (data, record) and d.get(KEY) == reservation
    assert d.put(KEY+":done", record, skip_if_exists=True)
    print("Deployed observer fallback", record["sha"], "No jobs submitted.", flush=True)


def launch(c, d):
    observer = modal.Function.from_name(p.APP, "observe").hydrate()
    _, record, old, turn = prepare(c, d)
    assert d.get(KEY+":done") == record
    assert {k:v for k,v in d.get(KEY).items() if k != "at"} == record
    receipt = dict(previous=old, previousJob=OLD_JOB, writer=record["writer"],
                   source=record["source"], release=record["release"],
                   sha=record["sha"], turn=turn, at=time.time())
    assert d.put(RENEW, receipt, skip_if_exists=True), "Concurrent renewal"
    assert d.get(RENEW) == receipt and d.get("status") == old
    gate(c, d)
    assert c.get(LIVE+":job") == receipt["writer"] and d.get(KEY+":done") == record
    assert not p.stopped(c) and p.enabled(d, TOKEN)
    job = observer.spawn(3, TOKEN)
    assert d.put(JOB, job.object_id, skip_if_exists=True)
    print("Reserved observer epoch 3", job.object_id, flush=True)


def verify(c, d):
    for _ in range(60):
        h, epoch = d.get("status") or {}, d.get(EPOCH)
        if epoch and h.get("slot") == LIVE and h["at"] >= epoch["at"]:
            assert epoch["job"] == d.get(JOB) and h["patrol"] == TOKEN and p.enabled(d, TOKEN)
            assert h["phase"] == h["state"] == "playing" and h["writers"] == [1, 0]
            assert h["turn"] >= d.get(RENEW)["turn"] and -30 <= time.time() - h["at"] < 180
            assert d.get(KEY+":done")["sha"] == d.get(RENEW)["sha"]
            assert c.get(LIVE+":job") == d.get(RENEW)["writer"]
            assert not p.stopped(c) and not p.fault(c, b) and p.count(p.APP, "observe") == (1, 0)
            print("Verified", LIVE, h["turn"], "one observer and one writer")
            return
        time.sleep(2)
    raise RuntimeError("Inspect the observer and poll-error. Never resubmit.")


def main(mode):
    c, d = modal.Dict.from_name(p.SERIES), modal.Dict.from_name(p.APP)
    if mode == "status":
        print("Observers", p.count(p.APP, "observe"), "enabled", p.enabled(d, TOKEN))
        for k in (m.JOB, m.EPOCH, KEY, KEY+":done", RENEW, JOB, EPOCH, "status", "poll-error"):
            print(k, d.get(k))
    elif mode == "ready":
        print("Ready at s011 round", prepare(c, d)[3])
    elif mode == "deploy":
        deploy(c, d)
    elif mode == "launch":
        launch(c, d)
        verify(c, d)
    elif mode == "verify":
        verify(c, d)
    else:
        raise SystemExit("Use status, ready, deploy, launch or verify")


if __name__ == "__main__":
    main(sys.argv[1])
