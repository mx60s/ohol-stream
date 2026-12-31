"""Resolve one experiment without using the shell's game settings."""
import hashlib
import importlib.metadata
import json
import math
import os
import platform
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
HERE = ROOT / "experiments"
TRAITS = ROOT.with_name("ohol-traits")
BUILD = (ROOT / ".native").resolve()
VENV = ROOT / ".venv/bin/python"
PYTHON = os.environ.get("OHOL_PYTHON", str(VENV) if VENV.is_file() else sys.executable)
NODE = ["node", "--import", "./agents/node_modules/tsx/dist/loader.mjs"]
BASE = {"PATH": os.environ["PATH"], "LANG": "C", "TSX_DISABLE_CACHE": "1"}
sys.path.insert(0, str(ROOT / "deploy/relay"))
RUNTIME = ["ohol", "experiments", "agents/src", "agents/colony", "agents/package*.json",
           "server", "data", "deploy/relay", "deploy/spectator", "viewer"]


def read(path):
    return json.loads(path.read_bytes())


def output(*args, cwd=ROOT, env=None, data=None):
    return subprocess.check_output(args, cwd=cwd, env=env, text=True, input=data).strip()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def digest(value):
    return sha(json.dumps(value, sort_keys=True, allow_nan=False).encode())


def merge(base, patch, prefix=""):
    if not isinstance(patch, dict):
        raise ValueError(f"Expected an object at {prefix or 'root'}")
    for key, value in patch.items():
        field = prefix + key
        if key not in base:
            raise ValueError(f"Unknown setting {field}")
        old = base[key]
        if isinstance(old, dict):
            merge(old, value, field + ".")
        elif type(old) is type(value) or (type(old) is float and type(value) is int):
            base[key] = float(value) if type(old) is float else value
        else:
            raise ValueError(f"Expected {type(old).__name__} for {field}")
    return base


def validate(c):
    g, p, t, s, r = (c[k] for k in ("game", "player", "personality", "stream", "route"))
    for model in [c["model"], c["reflectionModel"] or c["model"], c["memoryModel"] or c["model"], s["jevModel"], s["narratorModel"]]:
        if not re.fullmatch(r"[A-Za-z0-9./_:-]+", model):
            raise ValueError("Invalid model ID")
    if not math.isfinite(c["budgetUsd"]) or c["budgetUsd"] < 0 or c["durationSeconds"] < 0:
        raise ValueError("Use nonnegative session limits. Zero disables a limit")
    if not re.fullmatch(r"\d{1,10} \d{1,10}", g["seed"]) or max(map(int, g["seed"].split())) > 2**32 - 1:
        raise ValueError("game.seed needs two unsigned 32-bit integers")
    if not 0 <= g["admissionSeed"] < 2**32 or not re.fullmatch(r"[A-Za-z0-9_.-]+",g["identitySeed"]):
        raise ValueError("Invalid admission or identity seed")
    n = len(g["founders"])
    if not 1 <= n <= 6 or not n <= g["population"] <= 100:
        raise ValueError("Use 1–6 distinct founder tiles and enough population slots")
    if not all(isinstance(v, str) and re.fullmatch(r"-?\d{1,6},-?\d{1,6}", v) for v in g["founders"]):
        raise ValueError("Each founder needs an x,y tile")
    tiles = [tuple(map(int, v.split(","))) for v in g["founders"]]
    if len(set(tiles)) != n:
        raise ValueError("Duplicate founder tiles")
    for key, allowed in (("profiles", range(6)), ("noiseSeeds", range(2, 2+n))):
        ids = t[key]
        if len(ids) != n or any(type(i) is not int or i not in allowed for i in ids) or len(set(ids)) != n:
            raise ValueError(f"Supply one distinct {key} index per founder in {allowed}")
    if not 0 <= t["gain"] <= 1 or not t["namespace"] or not 0 <= t["seed"] < 2**32:
        raise ValueError("Invalid gain, seed or namespace")
    if r["kind"] not in ("openrouter", "vllm") or (r["kind"] == "openrouter" and t["gain"]):
        raise ValueError("Personality steering requires the self-hosted Qwen route")
    if r["kind"] == "vllm" and (r["provider"] != "self-hosted" or r["providerName"] != "Self-hosted"
                                  or c["model"] != "qwen/qwen3.8-27b" or c["reflectionModel"] or c["memoryModel"]
                                  or r["reasoning"] != "medium" or r["thinkTokens"] != 65536):
        raise ValueError("Use the pinned Qwen model and reflection settings in experiments/qwen.json")
    if s["director"] not in ("jev", "heuristic") or not 1024 <= s["port"] <= 65535 or not 0 <= s["cutawayP"] <= 1:
        raise ValueError("Invalid stream director, port or cutaway probability")
    if s["minDwellMs"] > s["maxDwellMs"] or s["narratorIntervalMs"] < 0 or any(v <= 0 for k, v in s.items() if k.endswith("Ms") and k != "narratorIntervalMs"):
        raise ValueError("Invalid camera timings")
    if any(v <= 0 for v in [*g["wildFoodSeconds"].values(), g["foodIntervalScale"], g["checkpointRounds"],
                              g["logLimitMiB"], p["thinkTurns"], p["historyMax"], p["historyKeep"]]):
        raise ValueError("Game timers, log limits and history lengths must be positive")
    if (p["thinkNudgeRounds"] < 2 or p["thinkRepeatCount"] < 0 or p["historyKeep"] >= p["historyMax"]
            or g["emberSeconds"] not in (10, 16) or g["objectTimerMultiplier"] not in (1, 2)):
        raise ValueError("Invalid nudge interval, history length or object timer")
    if not 1 <= p["memoryYears"] <= 5 or not 0 <= g["foodBonusSeconds"] or g["founderGraceYears"] < 0:
        raise ValueError("Use a 1–5 year memory period and nonnegative bonus and grace values")
    for k in ("earlyMaxBabies", "earlyGenerations"):
        if g[k] < 0:
            raise ValueError(f"Invalid {k}")
    if any(v < 0 or not math.isfinite(v) for v in [t["motherWeight"], t["communityWeight"], t["noiseSd"],
                                                   t["mutationSd"], t["founderSd"]]) or t["motherWeight"] + t["communityWeight"] > 1:
        raise ValueError("Invalid inheritance weights or standard deviations")
    digest(c)


def environment(c, name):
    g, p, t = c["game"], c["player"], c["personality"]
    x, y = map(int, g["founders"][0].split(","))
    offsets = [(int(a)-x, int(b)-y) for a, b in (tile.split(",") for tile in g["founders"])]
    scale = g["foodIntervalScale"]
    env = dict(
        RUN_ID=name, LLM_MODEL=c["model"], LLM_SIDE_MODEL=c["model"], THINK_MODEL=c["reflectionModel"] or "route",
        MEMORY_PERIOD_MODEL=c["memoryModel"] or c["model"], LLM_PROVIDER_ORDER=c["route"]["provider"].split("/")[0],
        MAX_COST_USD=c["budgetUsd"], MAX_TOTAL_COST_USD=c["budgetUsd"], DIRECTOR_INTERVAL_MS=0,
        MAP_SEED=g["seed"], ADMISSION_SEED=g["admissionSeed"], IDENTITY_SEED=g["identitySeed"],
        AGENT_COUNT=g["population"], INITIAL_EVES=len(offsets),
        STUDY_FOUNDER_TILES=";".join(g["founders"]), OHOL_SETTING_mtsEveScatterStartCount=len(offsets),
        OHOL_SETTING_forceEveLocationX=x, OHOL_SETTING_forceEveLocationY=y,
        OHOL_SETTING_mtsFounderOffsets=";".join(f"{a},{b}" for a,b in offsets),
        EARLY_POPULATION_CAPS=g["earlyCaps"], FOUNDER_GRACE_YEARS=g["founderGraceYears"],
        OHOL_SETTING_mtsEveBirthCooldownSeconds=g["founderGraceYears"] * 60,
        EARLY_MAX_BABIES=g["earlyMaxBabies"], OHOL_SETTING_mtsEarlyMaxBabies=g["earlyMaxBabies"],
        EARLY_MAX_GENERATIONS=g["earlyGenerations"], OHOL_SETTING_mtsEarlyMaxGenerations=g["earlyGenerations"],
        FOOD_BONUS_S=g["foodBonusSeconds"], OHOL_SETTING_newPlayerFoodDecrementSecondsBonus=g["foodBonusSeconds"],
        OHOL_SETTING_minFoodDecrementSeconds=4*scale, OHOL_SETTING_maxFoodDecrementSeconds=20*scale,
        OHOL_SETTING_indoorFoodDecrementSecondsBonus=20*scale, OHOL_SETTING_mtsFullSpeech=g["fullSpeech"],
        OHOL_SETTING_mtsEmberShaftSeconds=g["emberSeconds"], OHOL_SETTING_mtsObjectTimerMultiplier=g["objectTimerMultiplier"],
        OHOL_CHECKPOINT_INTERVAL=g["checkpointRounds"], LOG_MAX_TOTAL_MB=g["logLimitMiB"],
        TRACE_CLOTHING=p["clothing"], TRACE_COMMUNITY=p["community"], TRACE_HOME_BASE=p["homeBase"], OHOL_FOOD_MARKS=p["edibleLabels"],
        TRACE_HIDE_FAILED_REPEATS=p["hideFailedRepeats"], TRACE_LOOP_RECOVERY=p["loopRecovery"],
        OHOL_SETTING_mtsLoopRetirement=p["loopRecovery"], MEMORY_BLOCK_YEARS=p["memoryYears"],
        THINK_BACKGROUND=p["thinkBackground"], THINK_TURNS=p["thinkTurns"], THINK_NUDGE_EVERY_TURNS=p["thinkNudgeRounds"],
        THINK_NUDGE_ON_REPEAT=p["thinkRepeatCount"], TRACE_TURNS_MAX=p["historyMax"], TRACE_TURNS_KEEP=p["historyKeep"],
        OHOL_STEERING=t["gain"] > 0, TRAIT_SEED=t["seed"], TRAIT_FOUNDER_SD=t["founderSd"],
        TRAIT_W_MOTHER=t["motherWeight"], TRAIT_W_CIV=t["communityWeight"],
        TRAIT_MUTATION_SD=t["mutationSd"], TRAIT_NOISE_SD=t["noiseSd"])
    capacity = int((ROOT / "server/settings/maxPlayers.ini").read_text())
    if g["population"] > capacity:
        env["OHOL_SETTING_maxPlayers"] = g["population"]
    return {k: str(int(v) if isinstance(v, bool) else v) for k, v in env.items()}


def source(root, paths):
    rev = output("git", "rev-parse", "HEAD", cwd=root)
    dirty = output("git", "status", "--porcelain", "--untracked-files=all", "--", *paths, cwd=root)
    hashes = {}
    for name in output("git", "ls-files", "-co", "--exclude-standard", "-z", "--", *paths, cwd=root).split("\0"):
        path = root / name
        if name and path.is_file():
            hashes[name] = sha(path.read_bytes())
    return dict(commit=rev, dirty=bool(dirty), sha256=digest(hashes), files=hashes)


def build_id():
    patches = sorted((ROOT / "server/patches").glob("*.patch"))
    pins = dict(line.split("=") for line in (ROOT / "server/sources.env").read_text().splitlines()
                if line and not line.startswith("#"))
    lines = [f"{sha(f.read_bytes())}  {f.name}" for f in patches]
    for repo, key in [("minorGems", "MINORGEMS"), ("OneLife", "ONELIFE"), ("OneLifeData7", "DATA")]:
        lines.append(f"source {repo} {pins[key+'_COMMIT']}")
    expected = sha(("\n".join(lines) + "\n").encode())
    server = BUILD / "OneLife/server"
    stamp = server / "mtsPatches.txt"
    binary = server / "OneLifeServer"
    if not stamp.exists() or not binary.is_file():
        return dict(patches=expected, binary=None)
    actual = sha(binary.read_bytes())
    loopback = BUILD / "loopback.sha256"
    if not loopback.is_file() or loopback.read_text().strip() != actual:
        raise ValueError("Expected the loopback-only server. Run ./ohol build")
    if stamp.read_text().splitlines() != lines + ["digest " + expected, "binary " + actual]:
        raise ValueError("Stale native build. Run ./ohol build")
    return dict(patches=expected, binary=actual)


def resolve(c, name, mock, rounds=None, *, resume=None, storage=None):
    validate(c)
    route = c["route"]
    if not mock and route["kind"] == "vllm" and c["budgetUsd"]:
        raise ValueError("A player budget cannot limit GPU rental. Set budgetUsd=0 and limit the worker separately")
    fixed = read(HERE / "runtime.json")
    env = environment(c, name)
    if set(env) & fixed.keys():
        raise ValueError("Duplicate game setting")
    env.update(fixed)
    # Resolve the actual TS configuration once with stable placeholders for per-process paths and sockets.
    preview = dict(env, RUN_ID="colony", WORLD_DIR="/run/world", DATA_DIR="/run", LOG_DIR="/run/logs",
                   OHOL_CHECKPOINT_DIR="/run/checkpoints", LLM_BASE_URL="http://127.0.0.1:9000/v1",
                   OHOL_PORT="8005", GAME_PORT="8005", HOME="/run")
    preview["LLM_PODS"] = json.dumps([dict(name=env["LLM_PROVIDER_ORDER"], llm=preview["LLM_BASE_URL"])])
    result = json.loads(output(*NODE, "agents/colony/preview.mts", env=BASE | preview))
    effective = result.pop("effective")
    prompts = json.loads(output(PYTHON, "-B", "deploy/relay/prompts.py", data=json.dumps(result)))
    prompts["roles"] = read(HERE / "roles.json") if c["player"]["roles"] else {}
    src = source(ROOT, RUNTIME)
    plan = dict(schema=1, name=name, mock=mock, settings=c, source=src, native=build_id(),
                node=output("node", "-v"), python=json.loads(output(PYTHON, "-B", __file__, env=BASE)),
                durationSeconds=c["durationSeconds"], route=route,
                stream=c["stream"] | (dict(director="heuristic", narratorIntervalMs=0) if mock else {}),
                env=env, effective=effective, prompts=prompts)
    if route["kind"] == "vllm":
        plan["traits"] = source(TRAITS, ["steering"])
        plan["steering"] = json.loads(output(PYTHON, "-B", "-m", "steering", "describe", "--gain",
                                             str(c["personality"]["gain"]), cwd=TRAITS, env=BASE))
    from openrouter import Policy
    Policy(plan)
    if mock:
        interval = c["game"]["checkpointRounds"]
        plan["mockRounds"] = rounds if rounds is not None else (10 if interval == 1 else interval)
        if plan["mockRounds"] < 1 or plan["mockRounds"] % interval:
            raise ValueError("Mock rounds must be a positive multiple of game.checkpointRounds")
    if resume:
        plan["resume"] = resume
        plan["env"]["RUN_ID"] = resume["prefix"]
        if mock:
            plan["mockRounds"] += resume["round"]
    if storage:
        plan["storage"] = storage
    plan["sha256"] = digest(plan)
    return plan


if __name__ == "__main__":
    versions = {d.name.lower().replace("_", "-"): d.version for d in importlib.metadata.distributions()}
    names = [line.split("==")[0] for line in (HERE / "requirements.lock").read_text().splitlines()]
    print(json.dumps(dict(version=platform.python_version(), packages={k: versions.get(k) for k in names})))
