import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import subprocess
import sys

from config import BASE, HERE, ROOT, BUILD, PYTHON, merge, read, resolve, sha, source
from launch import play
from records import archive, compare, flatten, folder, histories, record, write


def parser():
    cli = argparse.ArgumentParser(prog="./ohol", description="Plan, rehearse and run one isolated OHOL colony.")
    actions = cli.add_subparsers(dest="command", required=True)
    actions.add_parser("setup", help="install locked dependencies, build the server and prepare viewer art")
    actions.add_parser("build", help="build the pinned loopback-only native server")
    actions.add_parser("list", help="list local run records")
    sub = actions.add_parser("settings", help="browse available settings and defaults or a saved run")
    sub.add_argument("prefix", nargs="?", help="a group or field such as game.wildFoodSeconds")
    sub.add_argument("--run", metavar="NAME", help="read the requested settings from this run")
    sub.add_argument("--json", action="store_true", help="export nested JSON suitable for --config")
    sub = actions.add_parser("show", help="print a verified manifest or its recorded launch arguments")
    sub.add_argument("name")
    sub.add_argument("--args", action="store_true", help="show the original run arguments and config overlay")
    actions.add_parser("verify-west", help="verify the archived West 89 release offline")
    for cmd, help in {"plan":"compare a proposed run without starting it", "run":"start a fresh game (offline by default)"}.items():
        sub = actions.add_parser(cmd, help=help)
        sub.add_argument("name", **({"nargs":"?", "default":"preview"} if cmd=="plan" else {}))
        sub.add_argument("--from", dest="prior", metavar="RUN", help="inherit a run's settings and compare against it")
        sub.add_argument("--config", type=Path, help="small JSON overrides for this experiment")
        sub.add_argument("--model", help="change the main model and any roles following it")
        sub.add_argument("--set", dest="overrides", action="append", default=[], metavar="FIELD=VALUE")
        mode = sub.add_mutually_exclusive_group()
        mode.add_argument("--paid", action="store_true", help="use the configured provider instead of mock responses")
        mode.add_argument("--mock", action="store_true", help="use scripted replies, no external requests")
        sub.add_argument("--rounds", type=int, help="rehearsal length, default one checkpoint")
        sub.add_argument("--json", action="store_true", help="print the resolved manifest")
        sub.add_argument("--expect", metavar="SHA256", help="require the exact digest shown by plan NAME")
    sub = actions.add_parser("diff", help="compare saved manifests and prompts")
    sub.add_argument("before")
    sub.add_argument("after")
    sub.add_argument("--full", action="store_true")
    for cmd, help in {"stream":"view an existing game on loopback", "archive":"bundle closed logs and checkpoints",
                      "stop":"request a graceful stop for a local run"}.items():
        actions.add_parser(cmd, help=help).add_argument("name")
    return cli


def settings(args):
    values = record(args.run)["settings"] if args.run else read(HERE / "defaults.json")
    if args.prefix:
        parts = args.prefix.split(".")
        value = values
        for part in parts:
            if not isinstance(value, dict) or part not in value:
                raise ValueError(f"Unknown setting {args.prefix}")
            value = value[part]
        for part in reversed(parts):
            value = {part: value}
        values = value
    if args.json:
        print(json.dumps(values, indent=2, ensure_ascii=False))
        return
    notes = read(HERE / "fields.json")
    for key, value in flatten(values):
        print(f"{key} = {json.dumps(value, ensure_ascii=False)}")
        if key in notes:
            print("  " + notes[key])


def completed(plan):
    final = folder(plan["name"]) / "final.json"
    return final.exists() and not read(final)["failed"]


def configure(args):
    name = args.name
    folder(name)
    mock = not args.paid
    if args.rounds is not None and (args.rounds <= 0 or not mock):
        raise ValueError("--rounds is only for rehearsals and must be positive")
    prior = record(args.prior) if args.prior else next((p for p in histories() if p["mock"] == mock and completed(p)), None)
    c = read(HERE / "defaults.json")
    if args.prior:
        merge(c, prior["settings"])
    args.overlay = None
    if args.config:
        raw = args.config.read_bytes()
        patch = json.loads(raw)
        merge(c, patch)
        args.overlay = dict(path=str(args.config), sha256=sha(raw), values=patch)
    if args.model:
        c["model"] = args.model
    for override in args.overrides:
        field, sep, raw = override.partition("=")
        if not sep:
            raise ValueError("Use --set field=value")
        try:
            patch = json.loads(raw)
        except json.JSONDecodeError:
            patch = raw
        for part in reversed(field.split(".")):
            patch = {part: patch}
        merge(c, patch)
    plan = resolve(c, name, mock, args.rounds)
    if not args.json:
        mode = "offline mock" if mock else "provider"
        print(f"{name} · {mode} · {c['model']} via {c['route']['provider']} · {c['game']['population']} slots")
        print(f"Personality gain {c['personality']['gain']} · camera {plan['stream']['director']} · "
              f"narration {'on' if plan['stream']['narratorIntervalMs'] else 'off'}")
        print(f"Game limit {'$0' if mock else '$'+str(c['budgetUsd'])} · {c['durationSeconds']} s · "
              f"revision {plan['source']['commit'][:12]}{' + local edits' if plan['source']['dirty'] else ''}")
        if prior:
            compare(prior, plan)
        elif args.config or args.model or args.overrides:
            base = resolve(read(HERE/"defaults.json"), "defaults", mock)
            compare(base, plan)
        else:
            print("Using the West 89 defaults. No completed run to compare.")
        print(f"Plan SHA256 {plan['sha256']}", flush=True)
    else:
        print(json.dumps(plan, indent=2, ensure_ascii=False), flush=True)
    if args.expect and args.expect != plan["sha256"]:
        raise ValueError("Plan changed since review")
    return plan, prior


def start(args):
    plan, prior = configure(args)
    if args.command == "plan":
        return
    if not plan["native"]["binary"]:
        raise ValueError("Run ./ohol build before starting a game")
    if args.paid:
        if plan["source"]["dirty"] or plan.get("traits", {}).get("dirty"):
            raise ValueError("Uncommitted runtime changes. Commit the intended code before paid runs")
        keys = ["OPENROUTER_API_KEY"] if plan["route"]["kind"] == "openrouter" else ["OHOL_STEERING_URL","OHOL_STEERING_API_KEY"]
        for key in keys:
            if not os.environ.get(key):
                raise ValueError(f"Set {key} for this route")
    path = folder(args.name)
    path.mkdir(mode=0o700, parents=True)
    write(path/"resolved.json", plan)
    previous = dict(name=prior["name"], sha256=prior["sha256"], inherited=bool(args.prior)) if prior else None
    write(path/"launch.json", dict(schema=1, createdUtc=datetime.now(timezone.utc).isoformat(),
                                  planSha256=plan["sha256"], argv=args.argv, config=args.overlay, previous=previous))
    if previous:
        write(path/"previous.json", previous)
    print(f"Recording {path}", file=sys.stderr, flush=True)
    try:
        play(path, plan)
    except BaseException:
        if not (path / "final.json").exists():
            write(path / "final.json", dict(id=args.name, phase="stopped", failed=True, stopReason="launch-failed"))
        raise
    print((path/"final.json").read_text().strip(), file=sys.stderr)


def execute(args):
    cmd = args.command
    if cmd in ("setup", "build"):
        if cmd == "setup":
            for package in ("agents", "viewer"):
                subprocess.run(["npm", "--prefix", package, "ci", "--no-audit"], cwd=ROOT, check=True)
            python = ROOT / ".venv/bin/python"
            if not python.exists():
                subprocess.run(["uv", "venv", ".venv", "--python", "3.12"], cwd=ROOT, check=True)
            subprocess.run(["uv", "pip", "install", "--python", str(python), "-r", "experiments/requirements.lock"],
                           cwd=ROOT, check=True)
            subprocess.run(["npm", "--prefix", "viewer", "run", "assets"], cwd=ROOT, check=True, env=BASE | {"HOME": os.environ["HOME"]})
        subprocess.run(["bash", "server/build.sh", str(BUILD)], cwd=ROOT, check=True,
                       env=dict(os.environ, OHOL_LOCAL_ONLY="1", LC_ALL="C"))
    elif cmd == "verify-west":
        from history import verify_west
        verify_west()
    elif cmd in ("plan", "run"):
        start(args)
    elif cmd == "settings":
        settings(args)
    elif cmd == "list":
        for p in histories():
            final = folder(p["name"]) / "final.json"
            status = final.with_name("status.json")
            info = read(final) if final.exists() else read(status) if status.exists() else {}
            print(p["name"], "mock" if p["mock"] else "provider", "git", p["source"]["commit"][:12],
                  "plan", p["sha256"][:12], p["settings"]["model"], info.get("stopReason") or "open",
                  "checkpoint", info.get("lastCheckpoint") or "—")
    elif cmd == "diff":
        compare(record(args.before), record(args.after), args.full)
    elif cmd == "archive":
        archive(args.name)
    elif cmd == "show":
        result = record(args.name)
        if args.args:
            path = folder(args.name) / "launch.json"
            if not path.is_file():
                raise ValueError("No launch arguments saved. Use ./ohol settings --run " + args.name)
            launch = read(path)
            if launch["planSha256"] != result["sha256"]:
                raise ValueError("Launch record points to another plan")
            result = launch
        print(json.dumps(result, indent=2, ensure_ascii=False))
    elif cmd == "stop":
        path = folder(args.name)
        record(args.name)
        if (path/"final.json").exists():
            raise ValueError("Already stopped")
        (path/"STOP").touch()
        print(f"Stop requested. Check {path}/final.json for completion.")
    elif cmd == "stream":
        path = folder(args.name)
        plan = record(args.name)
        paths = ["viewer", "deploy/spectator", "agents/src", "data"]
        current = source(ROOT, paths)
        prefixes = tuple(p + "/" for p in paths)
        saved = {k: h for k, h in plan["source"]["files"].items() if k.startswith(prefixes)}
        if saved != current["files"]:
            raise ValueError("Stream code changed. Use the revision in the saved manifest")
        env = dict(BASE, HOME=os.environ["HOME"])
        if not plan["mock"]:
            env["OPENROUTER_API_KEY"] = os.environ.get("OPENROUTER_API_KEY", "")
        os.chdir(ROOT)
        os.execvpe(PYTHON, [PYTHON, "-B", "deploy/spectator/serve.py", str(path)], env)


def main():
    os.umask(0o077)
    try:
        args = parser().parse_args()
        args.argv = sys.argv[1:]
        execute(args)
    except (KeyError, OSError, ValueError, subprocess.CalledProcessError) as err:
        sys.exit(f"ohol: {err}")
