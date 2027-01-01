"""Add the reviewed recipe files to the frozen West 89 client before rehearsal."""
from hashlib import sha256
from pathlib import Path
import subprocess

REPO = Path(__file__).resolve().parents[2]
COMMIT = "c2f280f1ef05d6c8215a42fafebfa0b05980e87d"
CLIENT = "/opt/client/"
ROOT = CLIENT + "frozen/agents/src/"
EXISTING = ("agent/observe.ts", "agent/traceview.ts", "game/gameData.ts", "game/search.ts")
NEW = ("game/production.ts", "game/outcomes.ts")


def digest(raw):
    return sha256(raw).hexdigest()


def replace(raw, before, after):
    if raw.count(before) != 1:
        raise ValueError("Wrong or ambiguous client checksum")
    return raw.replace(before, after)


def source(name):
    return subprocess.check_output(["git", "show", f"{COMMIT}:agents/src/{name}"], cwd=REPO)


def apply(files, client):
    """Update in memory only. Include the modified outer manifest in the release pins."""
    frozen, release, checks = (CLIENT + name for name in ("frozen.sha256", "release.json", "client.sha256"))
    manifest = files[frozen]
    delta = {}
    for name in EXISTING + NEW:
        key = ROOT + name
        original = client / "frozen/agents/src" / name
        suffix = f"  ./agents/src/{name}\n".encode()
        raw = source(name)
        if not raw.strip():
            raise ValueError(name)
        line = digest(raw).encode() + suffix
        if name in NEW:
            if suffix in manifest or key in files or original.exists():
                raise ValueError(f"Unexpected existing module {name}")
            manifest += line
        else:
            prior = files[key] if key in files else original.read_bytes()
            if raw == prior or manifest.count(suffix) != 1:
                raise ValueError(name)
            manifest = replace(manifest, digest(prior).encode() + suffix, line)
        delta[key] = raw
    before, after = digest(files[frozen]).encode(), digest(manifest).encode()
    delta[frozen] = manifest
    delta[release] = replace(files[release], before, after)
    delta[checks] = replace(replace(files[checks], before, after),
                            digest(files[release]).encode(), digest(delta[release]).encode())
    files.update(delta)
    return {key: digest(raw) for key, raw in delta.items()}
