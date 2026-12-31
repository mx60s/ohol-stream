"""Immutable input records and private, portable log archives."""
import difflib
import hashlib
import json
import os
from pathlib import Path
import re
import tarfile

from config import ROOT, digest, read, sha

ARCHIVE_ITEMS = {"logs", "checkpoints", "catalog.json", "final.json", "game.log", "launch.json", "previous.json",
                 "receipts.jsonl", "reconnected.json", "resolved.json", "server.log", "status.json", "relay-stop.json"}
RUNS = Path(os.environ.get("OHOL_RUNS", ROOT / ".colonies")).expanduser().resolve()


def folder(name):
    if not re.fullmatch("[a-z0-9][a-z0-9-]{0,47}", name):
        raise ValueError("Run names use 1–48 lowercase letters, digits or hyphens")
    if any(RUNS.is_relative_to(ROOT / "viewer" / d) for d in ("public", "dist")):
        raise ValueError("Keep private run storage outside public viewer directories")
    path = RUNS / name
    if path.is_symlink():
        raise ValueError("Run directory cannot be a link")
    return path


def write(path, value):
    with path.open("x") as f:
        json.dump(value, f, indent=2, ensure_ascii=False, allow_nan=False)
        f.write("\n")


def verify(plan):
    if plan.get("schema") != 1 or digest({k:v for k,v in plan.items() if k != "sha256"}) != plan["sha256"]:
        raise ValueError("Run record checksum mismatch")
    return plan


def record(name):
    if name.endswith(".json"):
        return verify(read(Path(name)))
    plan = verify(read(folder(name) / "resolved.json"))
    if plan["name"] != name:
        raise ValueError("Run identity mismatch")
    return plan


def histories():
    for path in sorted(RUNS.glob("*/resolved.json"), key=lambda p: p.stat().st_mtime_ns, reverse=True):
        if not path.parent.is_symlink():
            yield record(path.parent.name)


def flatten(x, prefix=""):
    if isinstance(x, dict):
        for key, value in x.items():
            yield from flatten(value, f"{prefix}.{key}" if prefix else key)
    else:
        yield prefix, x


def changes(a, b):
    left, right = dict(flatten(a)), dict(flatten(b))
    for key in sorted(left.keys() | right.keys()):
        if left.get(key) != right.get(key):
            yield key, left.get(key), right.get(key)


def conditions(plan):
    return {k: plan.get(k) for k in ["settings", "effective", "prompts", "stream", "mock",
                                      "mockRounds", "resume", "storage", "native", "steering", "node", "python"]} | {
        "env": {k: v for k, v in plan["env"].items() if k != "RUN_ID"}}


def compare(a, b, full=False):
    def short(x):
        if x is None:
            return "—"
        text = json.dumps(x, ensure_ascii=False) if not isinstance(x, str) else x
        if re.fullmatch(r"[a-f0-9]{40}|[a-f0-9]{64}", text):
            return text[:12]
        if len(text) > 80 or "\n" in text:
            return "sha256 " + sha(text.encode())[:12]
        return text

    print(f"Comparing {a['name']} → {b['name']}")
    lines, details = [], []
    for section in ("source", "traits"):
        x, y = a.get(section, {}), b.get(section, {})
        for field in ("commit", "dirty", "sha256"):
            if x.get(field) != y.get(field):
                lines.append((section+"."+field, short(x.get(field)), short(y.get(field))))
        details += [(f, short(h1)[:12], short(h2)[:12]) for f,h1,h2 in changes(x.get("files", {}), y.get("files", {}))]
    prompt_diffs = []
    for key, x, y in changes(conditions(a), conditions(b)):
        if key.startswith("prompts."):
            before, after = (v if isinstance(v, str) else json.dumps(v, indent=2) for v in (x,y))
            prompt_diffs.extend(difflib.unified_diff(before.splitlines(), after.splitlines(), key, key, n=0, lineterm=""))
        dest = details if key.startswith(("effective.", "env.")) else lines
        if key.startswith("stream.") and a["settings"]["stream"] != b["settings"]["stream"]:
            continue
        dest.append((key.removeprefix("settings."), short(x), short(y)))
    if not lines and not details:
        print("No differences in code, settings or prompt templates.")
    else:
        for k, x, y in lines + details:
            print(f"  {k:<42}  {x} → {y}")
        for line in prompt_diffs:
            print("  " + (line if full or len(line) < 240 else line[:237] + "…"))


def archive(name):
    root = folder(name)
    record(name)
    if not (root/"final.json").is_file():
        raise ValueError("Only a stopped game can be archived")
    path = RUNS / (name + ".tar.gz")
    checksum = RUNS / (path.name + ".sha256")
    if checksum.exists() or path.exists():
        raise FileExistsError(f"An archive already exists for {name}")
    partial = RUNS / (path.name + ".partial")
    with tarfile.open(partial, "x:gz", compresslevel=3) as tar:
        for item in sorted(root.iterdir()):
            if item.is_symlink() or item.name.startswith("."):
                continue
            if item.name in ARCHIVE_ITEMS:
                tar.add(item, arcname=f"{name}/{item.name}", filter=lambda m: m if m.isdir() or m.isfile() else None)
    with partial.open("rb") as data, checksum.open("x") as out:
        out.write(hashlib.file_digest(data,"sha256").hexdigest() + "  " + path.name + "\n")
    partial.rename(path)
    print(path)
