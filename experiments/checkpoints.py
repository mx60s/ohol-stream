"""Select and verify a committed round before starting a separate branch."""
import re
import subprocess

from config import BASE, NODE, ROOT, read, sha
from records import changes, folder, verify


def rounds(plan):
    root = folder(plan["name"]) / "checkpoints"
    prefix = re.escape(plan["env"]["RUN_ID"])
    pinned = plan.get("resume", {}).get("runId")
    found = {}
    for path in root.glob("*/round-*/manifest.sha256"):
        run_id = path.parent.parent.name
        if (not re.fullmatch(prefix + r"-r[1-9]\d*-[0-9a-z]+", run_id)
                or pinned and run_id != pinned or path.resolve() != path):
            raise ValueError("Unexpected checkpoint location")
        match = re.fullmatch(r"round-(\d{8,})", path.parent.name)
        if not match or int(match[1]) in found:
            raise ValueError("Ambiguous checkpoint round")
        found[int(match[1])] = path.parent
    return found


def select(plan, number):
    paths = rounds(plan)
    if not paths:
        raise ValueError("No committed checkpoint available")
    number = max(paths) if number is None else number
    if number not in paths:
        raise ValueError(f"No checkpoint at round {number}. Use ./ohol checkpoints {plan['name']}")
    path = paths[number]
    manifest = path / "manifest.json"
    digest = sha(manifest.read_bytes())
    saved = read(manifest)
    if (manifest.is_symlink() or digest != (path / "manifest.sha256").read_text().strip() or
            saved["runId"] != path.parent.name or saved["round"] != number):
        raise ValueError("Checkpoint identity or checksum mismatch")
    entries = {entry["name"]: entry["sha256"] for entry in saved["entries"]}
    for name in ("resolved.json", "launch.json"):
        original = folder(plan["name"]) / name
        if entries.get("checkpoint/" + name) != sha(original.read_bytes()):
            raise ValueError(f"Missing or mismatched checkpoint copy of {name}")
    return dict(name=plan["name"], planSha256=plan["sha256"], manifestSha256=digest,
                runId=saved["runId"], prefix=plan["env"]["RUN_ID"], round=number, gameTime=saved["gameTime"])


def runtime_changed(parent, plan):
    return any(parent.get(key, {}).get("sha256") != plan.get(key, {}).get("sha256")
               for key in ("source", "traits"))


def compatible(parent, plan):
    for section in ("native", "prompts", "steering", "route", "mock"):
        if plan.get(section) != parent.get(section):
            raise ValueError(f"Cannot restore with changed {section}. Check the original revision")
    for section in ("env", "effective"):
        allowed = {"MAX_COST_USD", "MAX_TOTAL_COST_USD", "RESUME_WORLD_TURN_NUMBER",
                   "config.maxCostUsd", "config.maxTotalCostUsd", "config.resumeWorldTurnNumber"}
        for key, _, _ in changes(parent[section], plan[section]):
            if key not in allowed:
                raise ValueError(f"Cannot restore with changed {section}.{key}")


def extract(resume, target):
    path = (folder(resume["name"]) / "checkpoints" / resume["runId"] /
            f"round-{resume['round']:08d}")
    dest = target / "restore"
    if sha((path / "manifest.json").read_bytes()) != resume["manifestSha256"]:
        raise ValueError("Checkpoint changed since review")
    subprocess.run([*NODE, "--input-type=module", "-e",
                    "import {extractRound} from './agents/src/rewind/archive.ts'; extractRound(process.argv[1], process.argv[2])",
                    str(path), str(dest)], cwd=ROOT, env=BASE, check=True)
    saved = verify(read(dest / "checkpoint/resolved.json"))
    launch = read(dest / "checkpoint/launch.json")
    if saved["sha256"] != resume["planSha256"] or launch["planSha256"] != saved["sha256"]:
        raise ValueError("Restored a different launch")
