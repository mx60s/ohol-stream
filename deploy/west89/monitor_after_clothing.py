"""Rearm the existing West 89 observer only after session 010 is playing.

'status' and 'ready' are read-only. 'launch' reserves exactly the next observer
epoch before submitting once. On an uncertain response inspect 'status'. Never
clear the reservation or resubmit it. This command cannot start a game.
"""
import json
import os
from pathlib import Path
import sys
import time

import modal

if not __debug__:
    raise RuntimeError("Run with checks enabled")

WEST = Path(os.environ["WEST89_ROOT"]).resolve(strict=True)
sys.path.insert(0, str(WEST / "checkpoint89/patrol"))
import deploy_patrol as deployed

b, p = deployed.b, deployed.p
TOKEN = deployed.version()
RENEW, EPOCH, JOB = (p.PREFIX + suffix for suffix in ("renew-2", "epoch-2", "job-2"))
CLOTHING = json.loads((Path(__file__).parent / "clothing-release.json").read_bytes())


def gate(c, d):
    assert p.enabled(d, TOKEN) and not p.stopped(c) and not p.fault(c, b)
    assert p.count(p.WRITER) == (1, 0) and p.count(p.APP, "observe") == (0, 0)
    assert d.get(JOB) is None and d.get(EPOCH) is None
    assert c.get("progress")["slot"] == "s010" and not c.get("s010:owner-close")
    assert not c.get("s010:unverified") and not c.get("s010:startup-failure")


def ready(c, d):
    """Match the retired observer, the exact early save and the resumed writer."""
    assert d.get(RENEW) is None, "Renewal already reserved. Inspect status."
    gate(c, d)
    assert b.registered(c, p.EXPECTED)["stamp"] == p.EXPECTED
    old = d.get("status")
    prior_job = d.get(deployed.JOB)
    assert prior_job and d.get(deployed.EPOCH)["job"] == prior_job
    assert d.get(deployed.DEPLOY)["token"] == old["patrol"] == TOKEN
    assert old["slot"] == "s009" and old["state"] == "credit stop"
    assert modal.FunctionCall.from_id(prior_job).get(timeout=0) == "credit stop"

    pause = c.get("clothing89:pause")
    assert pause == json.loads((WEST / "wardrobe/pause.json").read_bytes())
    assert pause["job"] == c.get("s009:job") and pause["slot"] == "s009"
    prior = c.get("s009:status")
    assert b.valid(prior) and prior["slot"] == prior["physical"] == "s009"
    assert prior["stopReason"] == "budget-stop" and prior["headroomStop"] and prior["alive"] > 0
    assert prior["complete"] and not prior["more"] and prior["halt"] == "finished"
    assert prior["turn"] >= old["turn"] >= pause["turn"] > prior["seam"] == 60448
    parent, child = c.get("handoff89:clothing-v1"), c.get("handoff89:early-clothing-v1")
    assert parent["version"] == pause["version"] == CLOTHING["version"] == child["parent"]
    assert parent["parent"] == CLOTHING["parent"] == c.get(b.RELEASE)["version"]
    assert child["source"] == prior["backup"]["sha"]
    for name, release in (("clothing", parent), ("early-clothing", child)):
        assert release["version"] == b.digest({k:v for k,v in release.items() if k != "version"})
        assert c.get(f"s010:{name}-release") == release["version"]

    progress, h = c.get("progress"), c.get("s010:status")
    assert not progress.get("finished") and progress["priorMicro"] == prior["cumulativeMicro"]
    assert c.get("s010:claim")["stamp"] == c.get("s010:dispatch")["stamp"] == p.EXPECTED
    assert c.get("s010:claimed")["hash"] == b.NATIVE and c.get("s010:job")
    assert h["id"] == p.GAME and h["slot"] == h["physical"] == "s010" and h["model"] == p.MODEL
    assert h["phase"] == "playing" and h["turn"] > h["seam"] == prior["turn"]
    assert h["alive"] > 0 and h["verified"] > 0 and -30 <= time.time() - h["at"] < 180
    assert not any(h.get(k) for k in ("headroomStop", "stopReason", "failed", "halt", "committed"))
    assert not (h.get("transfer") or {}).get("historyFailure")
    return dict(previous=old, previousJob=prior_job, writer=c.get("s010:job"),
                source=child["source"], release=child["version"], turn=h["turn"])


def launch(c, d):
    observer = modal.Function.from_name(p.APP, "observe").hydrate()
    receipt = ready(c, d)
    # Use the same atomic reservation as the monitor's regular 16-hour renewal.
    # Its value is read only for existence by the observer.
    receipt["at"] = time.time()
    assert d.put(RENEW, receipt, skip_if_exists=True), "Concurrent renewal"
    assert d.get(RENEW) == receipt and d.get("status") == receipt["previous"]
    gate(c, d)
    assert c.get("s010:job") == receipt["writer"] and not p.stopped(c) and p.enabled(d, TOKEN)
    job = observer.spawn(2, TOKEN)
    assert d.put(JOB, job.object_id, skip_if_exists=True)
    print("Reserved observer epoch 2", job.object_id, flush=True)


def verify(c, d):
    for _ in range(60):
        h = d.get("status") or {}
        epoch = d.get(EPOCH)
        if epoch and h.get("slot") == "s010" and h["at"] >= epoch["at"]:
            assert epoch["job"] == d.get(JOB) and h["patrol"] == TOKEN and p.enabled(d, TOKEN)
            assert h["phase"] == h["state"] == "playing" and h["writers"] == [1, 0]
            assert h["turn"] >= d.get(RENEW)["turn"] and -30 <= time.time() - h["at"] < 180
            assert not p.stopped(c) and not p.fault(c, b) and p.count(p.APP, "observe") == (1, 0)
            print("Verified", h["slot"], h["turn"], h["state"], "one observer and one writer")
            return
        time.sleep(2)
    raise RuntimeError("Inspect the existing observer and poll-error. Never resubmit.")


def main(mode):
    c, d = modal.Dict.from_name(p.SERIES), modal.Dict.from_name(p.APP)
    if mode == "status":
        print("Observers", p.count(p.APP, "observe"), "enabled", p.enabled(d, TOKEN))
        for name in (deployed.JOB, deployed.EPOCH, RENEW, JOB, EPOCH, "status", "poll-error"):
            print(name, d.get(name))
    elif mode == "ready":
        print("Ready at s010 round", ready(c, d)["turn"])
    elif mode == "launch":
        launch(c, d)
        verify(c, d)
    elif mode == "verify":
        verify(c, d)
    else:
        raise SystemExit("Expected status, ready, launch or verify")


if __name__ == "__main__":
    main(sys.argv[1])
