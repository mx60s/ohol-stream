"""West 89 clothing update. Derive from the verified s009 image, never submit a game.

Use WEST89_ROOT for the existing local handoff directory. No save or production
credentials are mounted for the image checks. Only the existing controller can
start the next session, when it verifies the preceding session's final save.
"""
from pathlib import Path
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time

import modal
import clothing_reader

if not __debug__:
    raise RuntimeError("Run with checks enabled")
HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
WEST = Path(os.environ["WEST89_ROOT"]).resolve(strict=True)
BASE = WEST / "checkpoint89"
OUT = WEST / "wardrobe"
sys.dont_write_bytecode = True
sys.path.insert(0, str(BASE))
import deploy as previous
from deploy import b, stage

PREDECESSOR = json.loads((BASE / "rolled.json").read_bytes())
PARENT = PREDECESSOR["release"]
KEY = "handoff89:clothing-v1"
JOB = "fc-01MB6TJHX72QKWD9F55WGZJRPR"
CLIENT = "/opt/client/"
ROOT = CLIENT + "frozen/agents/src/"
CHANGES = ("agent/agent.ts", "agent/trace.ts", "agent/traceview.ts", "game/body.ts")
TESTS = ("game/fakeGame.ts", "agent/trace-clothing-search.test.ts", "agent/trace-wear.test.ts")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def changes():
    """Replace only the runtime source files listed here and derive each enclosing digest."""
    assert PARENT["version"] == "f8c7144511f31d1c68ef02bf2071d4806a38911977a2425d8753f4a222e948f9"
    assert previous.pins() == PARENT["files"] and previous.cameras() == PARENT["spectator"]
    assert PARENT["script"] == stage.sha(BASE / "deploy.py")
    assert PARENT["version"] == b.digest({k:v for k,v in PARENT.items() if k != "version"})
    delta = BASE / "delta"
    files = clothing_reader.overrides(WEST)
    manifest = (delta / "frozen.sha256").read_bytes()
    for path in CHANGES:
        before = stage.checkpoint.C / "frozen/agents/src" / path
        raw = (REPO / "agents/src" / path).read_bytes()
        assert digest(raw) != stage.sha(before)
        suffix = ("  ./agents/src/" + path + "\n").encode()
        manifest = stage.checkpoint.one(manifest, stage.sha(before).encode() + suffix, digest(raw).encode() + suffix)
        files[ROOT + path] = raw
    client = (delta / "client.sha256").read_bytes()
    source = (delta / "release.json").read_bytes()
    old = stage.sha(delta / "frozen.sha256").encode()
    release = stage.checkpoint.one(source, old, digest(manifest).encode())
    client = stage.checkpoint.one(client, old, digest(manifest).encode())
    client = stage.checkpoint.one(client, digest(source).encode(), digest(release).encode())
    files.update({CLIENT + "frozen.sha256": manifest, CLIENT + "release.json": release,
                  CLIENT + "client.sha256": client})
    return files


def manifest(files):
    pins = PARENT["files"].copy()
    cameras = PARENT["spectator"].copy()
    for target, raw in files.items():
        idx = cameras if target.startswith("/opt/screen/") else pins
        idx[target] = digest(raw)
    return dict(parent=PARENT["version"], firstSlot=10, files=pins, spectator=cameras,
                script=stage.sha(Path(__file__)), reader=stage.sha(HERE / "clothing_reader.py"),
                checks={name: stage.sha(REPO / "agents/src" / name) for name in TESTS})


def image(tmp, files):
    # Inherit the complete production image, including the background transfer
    # code, observer and reconnect guards. No edits to the sealed release.
    assert {p.name for p in previous.VIEW.iterdir()} == set(previous.OBSERVERS)
    im = stage.image().add_local_file(BASE / "prefix.py", previous.PREFIX, copy=True)
    im = im.add_local_dir(previous.VIEW, "/opt/screen", copy=True)
    folder = Path(tmp) / "opt"
    for target, raw in files.items():
        dst = folder / Path(target).relative_to("/opt")
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(raw)
    return im.add_local_dir(folder, "/opt", copy=True)


def offline_probe():
    def verify_image(spec):
        import hashlib, json, os, subprocess, sys
        from pathlib import Path
        assert __debug__ and "OPENROUTER_API_KEY" not in os.environ
        for p, pin in {**spec["files"], **spec["spectator"]}.items():
            assert hashlib.sha256(Path(p).read_bytes()).hexdigest() == pin
        cmd = ["/bin/bash", "/opt/client/run.sh", "v38-89-west", "--check"]
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=150)
        if r.returncode:
            print(r.stderr[-1600:], flush=True)
            raise ValueError("Client offline fixture failed")
        report, = [json.loads(l.split(" ",1)[1]) for l in r.stderr.splitlines() if l.startswith("HARVEST_CHECK ")]
        assert report["mode"] == "offline-fixtures"
        samples = json.loads(r.stdout)
        tools = next(sample["tools"] for sample in samples.values() if sample.get("tools"))
        menus = {t["function"]["name"]: t["function"] for t in tools}
        assert menus["wear"]["parameters"]["properties"] == {}
        assert menus["undress"]["parameters"]["required"] == ["slot"]
        sys.path.insert(0, "/opt/guard")
        import structured
        for name in ("wear", "undress"):
            assert structured.spec(menus[name])["properties"]["name"]["enum"] == [name]
        subprocess.run(["node", "--check", "/opt/reader/public.mjs"], check=True)
        # Only the test image has these test files. It has no volume, save or model key.
        root = Path("/opt/client/frozen/agents")
        for name, pin in spec["checks"].items():
            fixture = (Path("/opt/fixtures") / name).read_bytes()
            assert hashlib.sha256(fixture).hexdigest() == pin
            (root / "src" / name).write_bytes(fixture)
        subprocess.run(["node", "--import", "tsx", "--test", "src/agent/trace-wear.test.ts",
                        "src/agent/trace-clothing-search.test.ts"], cwd=root, check=True, timeout=100)
        return dict(system=report["systemHash"], native=report["nativeHash"], model=report["model"],
                    tools=len(tools), offline=True, verified=True)

    return verify_image


def test():
    subprocess.run([sys.executable, "-B", "test_clothing_reader.py"], cwd=HERE, check=True)
    subprocess.run(["npm", "run", "typecheck"], cwd=REPO / "agents", check=True)
    files = changes()
    spec = manifest(files)
    print("Proposed release", b.digest(spec), flush=True)
    return files, spec


def check(files, spec):
    app = modal.App("ohol-west89-clothing-check", include_source=False)
    with tempfile.TemporaryDirectory() as tmp:
        im = image(tmp, files)
        for name in TESTS:
            im = im.add_local_file(REPO / "agents/src" / name, "/opt/fixtures/" + name, copy=True)
        probe = app.function(image=im, cpu=2, memory=4096, timeout=300, retries=0,
                             serialized=True, name="check")(offline_probe())
        with modal.enable_output(), app.run():
            job = probe.spawn(spec)
            proof = job.get(timeout=360)
            assert proof["offline"] and proof["verified"] and proof["native"] == b.NATIVE and proof["model"] == b.MODEL
            assert proof["system"] == json.loads(files[CLIENT+"release.json"])["systemHash"]
            assert spec == manifest(changes())
            row = dict(spec=spec, proof=proof, worker=job.object_id)
            (OUT / "checked.json").write_text(json.dumps(row, indent=2))
            print("Verified image", proof, flush=True)
