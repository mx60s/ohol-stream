"""Private run storage. Model keys stay out of the Modal process."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timezone
import fcntl
import json
import shutil
import os
from pathlib import Path
import subprocess
import sys
import threading

import records
from config import HERE, read

VOLUMES = ("runs", "backups")


def configured():
    path = records.RUNS / ".modal.json"
    return read(path) if path.is_file() else None


def transfer(config, volume, command, *args):
    python = Path.home() / ".local/share/uv/tools/modal/bin/python"
    if not python.is_file():
        python = sys.executable
    env = dict(PATH=os.environ["PATH"], HOME=str(Path.home()),
               MODAL_ENVIRONMENT=config["environment"], MODAL_PROFILE=config["profile"])
    cmd = [python, "-B", HERE / "volumes.py", command, *args[:1], config[volume], *args[1:]]
    try:
        timeout = {"check": 90, "list": 90, "upload": 3600}.get(command)
        result = subprocess.run(cmd, env=env, text=True, stdout=subprocess.PIPE, timeout=timeout, check=True)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
        raise ValueError(f"Modal {command} failed on {config[volume]}") from None
    return json.loads(result.stdout)


def both(config, command, *args):
    with ThreadPoolExecutor(max_workers=2) as pool:
        jobs = [pool.submit(transfer, config, volume, command, *args) for volume in VOLUMES]
        return [job.result() for job in jobs]


def enable(profile, environment, runs, backups):
    if runs == backups:
        raise ValueError("Choose separate run and backup volumes")
    config = dict(profile=profile, environment=environment, runs=runs, backups=backups)
    both(config, "check")
    records.RUNS.mkdir(mode=0o700, parents=True, exist_ok=True)
    if configured() != config:
        records.write(records.RUNS / ".modal.json", config)


def inspect(list_remote):
    print("Working directory", records.RUNS)
    parent = next(p for p in (records.RUNS, *records.RUNS.parents) if p.exists())
    print(f"{shutil.disk_usage(parent).free / 1024**3:.1f} GiB free locally · the game stops at 2 GiB")
    config = configured()
    if not config:
        print("Local only. Use ./ohol storage --enable PROFILE to connect existing Modal volumes.")
        return
    print(f"Modal · {config['profile']} / {config['environment']} · paid launches and --backup rehearsals")
    for key in VOLUMES:
        print(key, config[key])
        if list_remote:
            for name in transfer(config, key, "list"):
                print(" ", name)


def require():
    config = configured()
    if not config:
        raise ValueError("No Modal storage configured for this run directory. See ./ohol storage --help")
    return config


def restore(name, backup):
    path = records.folder(name)
    if path.exists():
        raise ValueError("Restore requires a new local directory")
    volume = "backups" if backup else "runs"
    transfer(require(), volume, "download", name, path)
    records.record(name)
    print(f"Restored {name} from {volume} to {path}")


def sync(config, path):
    with (path / ".backup.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        _upload(config, path)


def _upload(config, path):
    error, copies = None, {}
    try:
        copies = dict(zip(VOLUMES, both(config, "upload", path)))
    except (ValueError, OSError) as exc:
        error = str(exc)
    result = dict(utc=datetime.now(timezone.utc).isoformat(), error=error, storage=config, copies=copies)
    tmp = path / ".backup.tmp"
    tmp.write_text(json.dumps(result) + "\n")
    tmp.replace(path / "backup.json")
    if error:
        raise ValueError(f"{error}. Local files preserved. Retry ./ohol backup {path.name}")


@contextmanager
def watch_checkpoints(config, path):
    if not config:
        yield
        return
    done = threading.Event()

    def watch():
        last = 0
        while not done.wait(2):
            try:
                status = path / "status.json"
                saved = read(status).get("lastCheckpoint", 0) if status.exists() else 0
                if saved > last:
                    sync(config, path)
                    last = saved
                    done.wait(30)
            except (ValueError, OSError) as exc:
                print(f"Backup pending. {exc}", file=sys.stderr, flush=True)
                done.wait(30)

    worker = threading.Thread(target=watch, name="checkpoints")
    worker.start()
    try:
        yield
    finally:
        done.set()
        worker.join()
