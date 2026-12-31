import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import subprocess
import sys

import checkpoints
import limits
import storage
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
    sub.add_argument("--runtime", action="store_true", help="inspect fixed runtime switches or a run's resolved environment")
    sub.add_argument("--json", action="store_true", help="export nested JSON suitable for --config")
    sub = actions.add_parser("show", help="print a verified manifest or its recorded launch arguments")
    sub.add_argument("name")
    sub.add_argument("--args", action="store_true", help="show the original run arguments and config overlay")
    actions.add_parser("verify-west", help="verify the archived West 89 release offline")
    sub = actions.add_parser("storage", help="show or connect dedicated Modal volumes for this run directory")
    sub.add_argument("--enable", metavar="PROFILE", help="check and save the named Modal profile")
    sub.add_argument("--environment", default="main")
    sub.add_argument("--runs", default="ohol-experiment-runs")
    sub.add_argument("--backups", default="ohol-experiment-backups")
    sub.add_argument("--list", action="store_true", help="list remote records on both volumes")
    sub = actions.add_parser("restore", help="download a private record without starting it")
    sub.add_argument("name")
    sub.add_argument("--backup", action="store_true", help="use the backup volume")
    for cmd, help in {"plan":"compare without starting", "run":"start fresh (offline by default)",
                      "resume":"continue a saved checkpoint under a new name"}.items():
        sub = actions.add_parser(cmd, help=help)
        sub.set_defaults(plan=cmd=="plan", prior=None, config=None, model=None, checkpoint=None)
        if cmd == "resume":
            sub.add_argument("prior", metavar="SOURCE")
            turn = sub.add_mutually_exclusive_group()
            turn.add_argument("--turn", dest="checkpoint", type=int, metavar="N",
                              help="restore the end of turn N, then play N+1 (default latest save)")
            turn.add_argument("--checkpoint", type=int, metavar="N", help="alias for --turn")
            sub.add_argument("--plan", action="store_true", help="preview without starting")
        else:
            sub.add_argument("--from", dest="prior", metavar="RUN", help="inherit settings in a fresh world")
            sub.add_argument("--config", type=Path, help="small JSON overrides for this experiment")
            sub.add_argument("--model", help="change the main model and any roles following it")
        sub.add_argument("name", nargs="?", default="preview" if cmd=="plan" else None)
        sub.add_argument("--set", dest="overrides", action="append", default=[], metavar="FIELD=VALUE",
                         help="resume allows only durationSeconds and budgetUsd" if cmd=="resume" else "override a setting")
        mode = sub.add_mutually_exclusive_group()
        mode.add_argument("--paid", action="store_true", help="use the configured provider instead of mock responses")
        mode.add_argument("--mock", action="store_true", help="use scripted replies")
        sub.add_argument("--backup", action="store_true", help="also back up this rehearsal to configured Modal volumes")
        sub.add_argument("--rounds", type=int, help="additional rehearsal turns, default 10 with per-turn saves")
        sub.add_argument("--json", action="store_true", help="print the resolved manifest without prompts")
        sub.add_argument("--expect", metavar="SHA256", help="require this exact plan and skip prompts")
    sub = actions.add_parser("diff", help="compare saved manifests and prompts")
    sub.add_argument("before")
    sub.add_argument("after")
    sub.add_argument("--full", action="store_true")
    for cmd, help in {"checkpoints":"list committed checkpoint rounds", "backup":"sync a run to both volumes",
                      "stream":"view an existing game on loopback", "archive":"bundle closed logs and checkpoints",
                      "stop":"request a graceful stop for a local run"}.items():
        actions.add_parser(cmd, help=help).add_argument("name")
    return cli


def settings(args):
    if args.runtime:
        values = record(args.run)["env"] if args.run else read(HERE / "runtime.json")
    else:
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
    asked_name = not args.name and limits.interactive(args)
    if asked_name:
        args.name = input("New run name ").strip()
    name = args.name
    if not name:
        raise ValueError("Supply a new run name")
    if folder(name).exists() and not args.plan:
        raise ValueError("That run already exists. Choose a new name")
    mock = not args.paid
    if args.rounds is not None and (args.rounds <= 0 or not mock):
        raise ValueError("--rounds is only for rehearsals and must be positive")
    prior = record(args.prior) if args.prior else next((p for p in histories() if p["mock"] == mock and completed(p)), None)
    c = read(HERE / "defaults.json")
    resume = None
    if args.command == "resume":
        folder(args.prior)
        if prior["mock"] != mock:
            raise ValueError("Match the original mode. Continuing a provider run requires --paid")
        prior, resume = checkpoints.branch(prior, args.checkpoint)
        if args.plan:
            checkpoints.check(resume)
        interval = c["game"]["checkpointRounds"]
        merge(c, {k:v for k,v in prior["settings"].items() if k not in ("durationSeconds", "budgetUsd")})
        c["game"]["checkpointRounds"] = interval
    elif args.prior:
        merge(c, prior["settings"])
    args.overlay = None
    explicit = set()
    if args.config:
        raw = args.config.read_bytes()
        patch = json.loads(raw)
        merge(c, patch)
        explicit.update(patch)
        args.overlay = dict(path=str(args.config), sha256=sha(raw), values=patch)
    if args.model:
        c["model"] = args.model
    for override in args.overrides:
        field, sep, raw = override.partition("=")
        if not sep:
            raise ValueError("Use --set field=value")
        if resume and field not in ("durationSeconds", "budgetUsd"):
            raise ValueError("Resume keeps game settings. Only durationSeconds and budgetUsd can change")
        explicit.add(field)
        try:
            patch = json.loads(raw)
        except json.JSONDecodeError:
            patch = raw
        for part in reversed(field.split(".")):
            patch = {part: patch}
        merge(c, patch)
    args.answers = limits.choose(args, c, explicit)
    if asked_name:
        args.answers["name"] = name
    volumes = storage.require() if args.backup else storage.configured() if args.paid else None
    plan = resolve(c, name, mock, args.rounds, resume=resume, storage=volumes)
    if resume:
        checkpoints.compatible(prior, plan)
    if args.json:
        print(json.dumps(plan, indent=2, ensure_ascii=False), flush=True)
    else:
        preview(plan, prior, args.prior)
    if args.expect and args.expect != plan["sha256"]:
        raise ValueError("Plan changed since review")
    return plan, prior


def preview(plan, prior, inherited):
    def enabled(value):
        return "on" if value else "off"

    c = plan["settings"]
    g, player, stream = c["game"], c["player"], plan["stream"]
    mock = plan["mock"]
    resume, volumes = plan.get("resume"), plan.get("storage")
    revision = plan["source"]["commit"][:12] + (" + local edits" if plan["source"]["dirty"] else "")
    mode = "rehearsal" if mock else c["route"]["provider"]
    print(f"{plan['name']} · {mode} · {c['model']} · revision {revision}")
    if resume:
        print(f"Restoring {resume['name']} after turn {resume['round']} · next turn {resume['round'] + 1} · new limits")
    else:
        print(f"Fresh world · settings from {inherited or 'defaults.json'} · seed {g['seed']}")
    print(f"{len(g['founders'])} founders · {g['population']} slots · personality gain {c['personality']['gain']} · "
          f"edible labels {enabled(player['edibleLabels'])} · clothing {enabled(player['clothing'])}")
    if stream["enabled"]:
        print(f"Separate stream · camera {stream['director']} · narration {enabled(stream['narratorIntervalMs'])}")
    else:
        print("Streaming disabled")
    duration = str(c["durationSeconds"]) + " s" if c["durationSeconds"] else "off"
    if mock:
        spend = f"$0 player cost · rehearsal ends at round {plan['mockRounds']}"
    elif c["route"]["kind"] == "vllm":
        spend = "GPU billed separately"
    else:
        spend = f"Player cap ${c['budgetUsd']}" if c["budgetUsd"] else "Player cap off · all available credit may be used"
    print(f"Time limit {duration} · {spend}")
    destination = f"Modal copies · {volumes['runs']} + {volumes['backups']}" if volumes else "Local storage only"
    cadence = "Every turn saved" if g["checkpointRounds"] == 1 else f"Saving every {g['checkpointRounds']} turns (gaps between saves)"
    print(f"{cadence} · {destination}")
    if prior:
        compare(prior, plan)
    elif c != read(HERE / "defaults.json"):
        compare(resolve(read(HERE/"defaults.json"), "defaults", mock, storage=volumes), plan)
    print(f"Plan SHA256 {plan['sha256']}", flush=True)


def start(args):
    plan, prior = configure(args)
    if args.plan:
        return
    if plan.get("resume") and not args.expect and checkpoints.runtime_changed(prior, plan):
        raise ValueError("Runtime files changed. Review resume with --plan, then use --expect SHA256")
    if not plan["native"]["binary"]:
        raise ValueError("Run ./ohol build before starting a game")
    if args.paid:
        if plan["source"]["dirty"] or plan.get("traits", {}).get("dirty"):
            raise ValueError("Uncommitted runtime changes. Commit the intended code before paid runs")
        keys = ["OPENROUTER_API_KEY"] if plan["route"]["kind"] == "openrouter" else ["OHOL_STEERING_URL","OHOL_STEERING_API_KEY"]
        for key in keys:
            if not os.environ.get(key):
                raise ValueError(f"Set {key} for this route")
        if limits.interactive(args) and input("Start paid game? [y/N] ").strip().lower() not in ("y", "yes"):
            raise ValueError("Cancelled before starting")
    path = folder(args.name)
    if plan.get("storage"):
        if any(args.name in names for names in storage.both(plan["storage"], "list")):
            raise ValueError("That name already exists on Modal. Choose a new name")
    path.mkdir(mode=0o700, parents=True)
    write(path/"resolved.json", plan)
    previous = dict(name=prior["name"], sha256=prior["sha256"], inherited=bool(args.prior)) if prior else None
    write(path/"launch.json", dict(schema=1, createdUtc=datetime.now(timezone.utc).isoformat(),
                                  planSha256=plan["sha256"], argv=args.argv, config=args.overlay,
                                  answers=getattr(args, "answers", {}), previous=previous))
    if previous:
        write(path/"previous.json", previous)
    print(f"Recording {path}", file=sys.stderr, flush=True)
    volumes = plan.get("storage")
    connected = False
    try:
        if plan.get("resume"):
            checkpoints.extract(plan["resume"], path)
        if volumes:
            storage.sync(volumes, path)
            connected = True
        with storage.watch_checkpoints(volumes, path):
            play(path, plan)
    except BaseException:
        if not (path / "final.json").exists():
            write(path / "final.json", dict(id=args.name, phase="stopped", failed=True, stopReason="launch-failed"))
        raise
    finally:
        if connected:
            storage.sync(volumes, path)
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
    elif cmd == "storage":
        if args.enable:
            storage.enable(args.enable, args.environment, args.runs, args.backups)
        storage.inspect(args.list)
    elif cmd == "backup":
        record(args.name)
        storage.sync(storage.require(), folder(args.name))
        print(f"Copied {args.name} to both Modal volumes")
    elif cmd == "restore":
        storage.restore(args.name, args.backup)
    elif cmd == "checkpoints":
        checkpoints.describe(record(args.name))
    elif cmd in ("plan", "run", "resume"):
        start(args)
    elif cmd == "settings":
        settings(args)
    elif cmd == "list":
        for p in histories():
            final = folder(p["name"]) / "final.json"
            status = final.with_name("status.json")
            info = read(final) if final.exists() else read(status) if status.exists() else {}
            backup = final.with_name("backup.json")
            if backup.is_file():
                receipt = read(backup)
                saved = min((c["lastCheckpoint"] for c in receipt.get("copies", {}).values()), default="—")
                copies = "sync failed" if receipt["error"] else f"Modal through {saved} at {receipt['utc'][:19]}Z"
            else:
                copies = "no sync receipt" if p.get("storage") else "local"
            print(p["name"], "mock" if p["mock"] else "provider", "git", p["source"]["commit"][:12],
                  "plan", p["sha256"][:12], p["settings"]["model"], info.get("stopReason") or "open",
                  "checkpoint", info.get("lastCheckpoint") or "—", copies)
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
        command = [PYTHON, "-B", "deploy/spectator/serve.py", str(path)]
        if not plan.get("storage") or plan["storage"] != storage.configured():
            os.chdir(ROOT)
            os.execvpe(PYTHON, command, env)
        from launch import watch
        try:
            watch(command, env)
        finally:
            if (path / "logs/stream.jsonl").exists():
                storage.sync(plan["storage"], path)


def main():
    os.umask(0o077)
    try:
        args = parser().parse_args()
        args.argv = sys.argv[1:]
        execute(args)
    except (EOFError, KeyboardInterrupt):
        sys.exit("ohol: Cancelled")
    except (KeyError, OSError, ValueError, subprocess.CalledProcessError) as err:
        sys.exit(f"ohol: {err}")
