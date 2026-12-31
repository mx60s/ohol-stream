"""Check the West 89 source record without checking out or executing its code."""
import io
import json
import subprocess
import tarfile

from config import BASE, ROOT, output, sha

TAG = "west89/s009"
COMMIT = "0baf775785ffab4f7d7410cfa0da6b2bfae9774f"
VIEWER = "bf5ab077fba22ea3fade6f1e217b9421280b5ba8"
VIEWER_TREE = "70d06b55ab59497c7b9a3eb7dfc23364af602ef4"
OFFLINE = dict(BASE, GIT_NO_LAZY_FETCH="1", GIT_NO_REPLACE_OBJECTS="1")


def verify_west():
    if output("git", "tag", "--list", TAG, env=OFFLINE):
        if output("git", "rev-parse", f"refs/tags/{TAG}^{{commit}}", env=OFFLINE) != COMMIT:
            raise ValueError(f"{TAG} no longer points to {COMMIT}")

    data = subprocess.check_output(
        ["git", "archive", "--format=tar", COMMIT, "host", "opt", "spectator"],
        cwd=ROOT, env=OFFLINE)
    with tarfile.open(fileobj=io.BytesIO(data)) as archive:
        files = {m.name: archive.extractfile(m).read() for m in archive if m.isfile()}

    def check(path, expected):
        if path not in files or sha(files[path]) != expected:
            raise ValueError(f"{TAG} missing or changed file {path}")

    release = json.loads(files["host/rolled.json"])["release"]
    version = release.pop("version")
    if sha(json.dumps(release, sort_keys=True, separators=(",", ":")).encode()) != version:
        raise ValueError("West 89 host release hash mismatch")
    check("host/deploy.py", release["script"])
    check("host/proof.json", release["proof"])
    proof = json.loads(files["host/proof.json"])
    if not (release["verified"] and proof["verified"] and proof["source"] == release["source"]):
        raise ValueError("West 89 checkpoint proof mismatch")
    for group in ("files", "spectator"):
        for path, expected in release[group].items():
            check(path.lstrip("/"), expected)

    counts = {}
    for group, prefix in [("client", "opt/client"), ("frozen", "opt/client/frozen")]:
        lines = files[f"opt/client/{group}.sha256"].decode().splitlines()
        for line in lines:
            expected, path = line.split("  ", 1)
            check(f"{prefix}/{path.removeprefix('./')}", expected)
        counts[group] = len(lines)
    client = json.loads(files["opt/client/release.json"])

    stream = json.loads(files["spectator/release.json"])
    check("spectator/selection.py", stream["selector"])
    check("spectator/director_service.py", stream["service"])
    for group, prefix in [("engine", "spectator/engine"), ("spectator", "spectator")]:
        for path, expected in stream[group].items():
            check(f"{prefix}/{path}", expected)
    tree = output("git", "rev-parse", f"{COMMIT}:viewer", env=OFFLINE)
    if stream["viewer"] != VIEWER or tree != VIEWER_TREE:
        raise ValueError("West 89 viewer tree mismatch")

    print(f"Verified {TAG} at {COMMIT}")
    print(f"Host release {version}")
    print(f"  {len(release['files'])} worker, {len(release['spectator'])} screen, deploy script and proof")
    print(f"  {counts['client']} client, {counts['frozen']} frozen")
    print(f"  {len(stream['engine'])} engine, {len(stream['spectator'])} spectator, selector and service")
    print(f"Viewer tree {tree}")
    print(f"Historical system hash {client['systemHash']}")
    print(f"Recorded checkpoint {proof['slot']} turn {proof['turn']} with {proof['alive']} alive")
