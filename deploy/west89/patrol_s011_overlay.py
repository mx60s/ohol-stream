"""Optional observer-only fix before monitor_after_clothing.py launch.

Use 'ready' (read only), then 'deploy' once, synchronously before rearming.
Never retry an uncertain deployment. No calls to any game or observer entry
point. Keep the dispatch token, epoch and frozen deployment files intact.
"""
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import time

import monitor_after_clothing as m

b, p, modal = m.b, m.p, m.modal
BASE = "4b0f712fa1aabaa5fd7f6d4776b9c03cece571629561c4f061571582b4b811b8"
KEY = p.PREFIX + "s011-overlay"
PINS = ("s009:job", "clothing89:pause", "handoff89:clothing-v1", "handoff89:early-clothing-v1",
        "s010:clothing-release", "s010:early-clothing-release", "s010:job")


def render(status_sha, pins_sha):
    """Change only recover()'s predecessor test, never the writer or successor()."""
    assert m.deployed.version() == m.TOKEN == BASE
    src = m.deployed.P.read_text()
    check = f"""
def _early(c,b,prev):
    return (b.digest(prev)=={status_sha!r} and b.valid(prev)
            and b.digest([c.get(k) for k in {PINS!r}])=={pins_sha!r}
            and c.get('s011:clothing-release') is None and c.get('s011:early-clothing-release') is None)
"""
    # Recheck the exact pins after examining the archive and after reserving.
    for old, new in (
        ("not b.successor(prev)", "not (_early(c,b,prev) if n==10 else b.successor(prev))"),
        ("or reserved(c,key)\n", "or reserved(c,key)\n                or (n==10 and not _early(c,b,c.get('s009:status')))\n"),
    ):
        assert src.count(old) == 1
        src = src.replace(old, new)
    data = (src + check).encode()
    compile(data, "patrol.py", "exec")
    return data


def prepare(c, d):
    observed = m.ready(c, d)
    local = m.WEST / "wardrobe"
    release = json.loads((local / "early-release.json").read_text())["release"]
    job = json.loads((local / "early-job.json").read_text())["job"]
    pins = [c.get(key) for key in PINS]
    assert pins[0] == pins[1]["job"] and pins[1] == release["intent"]
    assert pins[2]["version"] == pins[4] == release["parent"]
    assert pins[3] == release and pins[5] == observed["release"] == release["version"]
    assert release["turn"] == 61916 and release["verified"] and release["firstSlot"] == 10
    assert release["receipt"] == b.digest(c.get("s009:status"))
    assert observed["writer"] == pins[6] == job
    assert not p.reserved(c, "s011") and d.get("s011:rescue") is None
    assert all(c.get("s011:" + k) is None for k in ("clothing-release", "early-clothing-release"))
    data = render(release["receipt"], b.digest(pins))
    receipt = dict(base=BASE, release=release["version"], writer=job, sha=hashlib.sha256(data).hexdigest())
    return data, receipt


def deploy_image(data):
    def observe(num, token):
        import sys
        sys.path.insert(0, "/opt/monitor")
        import patrol
        return patrol.monitor(num, token)

    with tempfile.TemporaryDirectory() as temp:
        copy = Path(temp) / "patrol.py"
        copy.write_bytes(data)
        app = modal.App(p.APP, include_source=False)
        image = (modal.Image.debian_slim(python_version="3.12")
                 .add_local_file(copy, "/opt/monitor/patrol.py", copy=True)
                 .add_local_file(m.deployed.B, "/opt/monitor/bridge.py", copy=True))
        app.function(image=image, cpu=.125, memory=256, serialized=True, nonpreemptible=True,
                     max_containers=1, single_use_containers=True, timeout=65000, retries=0,
                     name="observe")(observe)
        with modal.enable_output():
            app.deploy()


def run(c, d, mode):
    assert mode in ("ready", "deploy")
    assert d.get(KEY) is None and d.get(KEY + ":done") is None, "Inspect the prior reservation"
    data, receipt = prepare(c, d)
    if mode == "deploy":
        reservation = dict(receipt, at=time.time())
        assert d.put(KEY, reservation, skip_if_exists=True)
        assert prepare(c, d) == (data, receipt) and d.get(KEY) == reservation
        deploy_image(data)
        assert prepare(c, d) == (data, receipt) and d.get(KEY) == reservation
        assert d.put(KEY + ":done", receipt, skip_if_exists=True)
    print(mode, "s011 observer fallback", receipt["sha"], "No observer or game submitted.")


if __name__ == "__main__":
    run(modal.Dict.from_name(p.SERIES), modal.Dict.from_name(p.APP), sys.argv[1])
