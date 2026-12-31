import json
import os
import signal
import socket
import subprocess
import time

from config import BASE, BUILD, NODE, PYTHON, ROOT, TRAITS


def watch(command, env):
    child = subprocess.Popen(command, cwd=ROOT, env=env, start_new_session=True)

    def close(*_):
        child.send_signal(signal.SIGINT)

    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, close)
    if child.wait() not in (0, -signal.SIGINT, 130):
        raise ValueError("Spectator failed")


def relay(plan, folder):
    env = dict(BASE, HOME=str(folder))
    cwd = ROOT
    if plan["mock"]:
        args = ["experiments/mock.py", str(folder)]
    elif plan["route"]["kind"] == "vllm":
        env.update(PYTHONPATH=str(ROOT / "deploy/relay"), OHOL_STEERING_API_KEY=os.environ["OHOL_STEERING_API_KEY"],
                   OHOL_STEERING_URL=os.environ["OHOL_STEERING_URL"])
        args = ["-m", "steering", "serve", str(folder)]
        cwd = TRAITS
    else:
        env["OPENROUTER_API_KEY"] = os.environ["OPENROUTER_API_KEY"]
        args = ["deploy/relay/serve.py", str(folder)]
    return subprocess.Popen([PYTHON, "-B", *args], env=env, cwd=cwd, stdout=subprocess.PIPE, start_new_session=True)


def play(folder, plan):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = str(sock.getsockname()[1])
    proxy = relay(plan, folder)
    try:
        line = proxy.stdout.readline()
        if not line:
            raise ValueError("The model relay failed to start")
        handshake = json.loads(line)
        base = handshake["base"]
        env = dict(BASE, **plan["env"], HOME=str(folder), DATA_DIR=str(folder), WORLD_DIR=str(folder/"world"),
                   LOG_DIR=str(folder/"logs"), OHOL_CHECKPOINT_DIR=str(folder/"checkpoints"),
                   OHOL_PORT=port, GAME_PORT=port, PORT_OVERRIDE=port, LLM_BASE_URL=base,
                   LLM_PODS=json.dumps([dict(name=plan["env"]["LLM_PROVIDER_ORDER"], llm=base)]),
                   STUDY_COMMIT=plan["source"]["commit"], STUDY_PATCHES_SHA256=plan["native"]["patches"])
        args = [*NODE, "agents/colony/play.mts", str(folder), str(BUILD)]
        with (folder/"game.log").open("x") as log:
            game = subprocess.Popen(args, env=env, cwd=ROOT, stdin=subprocess.PIPE, stdout=log, stderr=log,
                                    start_new_session=True)
            game.stdin.write(handshake["token"].encode())
            game.stdin.close()
            def stop(*_):
                (folder/"STOP").touch()
            for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
                signal.signal(sig, stop)
            while game.poll() is None:
                if proxy.poll() is not None and not (folder / "STOP").exists():
                    (folder / "relay-stop.json").write_text('{"reason":"Unexpected exit"}\n')
                    stop()
                time.sleep(.25)
        if game.returncode:
            raise ValueError(f"Game failed. See {folder}/game.log and server.log")
    finally:
        if proxy.poll() is None:
            proxy.terminate()
        try:
            proxy.wait(timeout=45)
        except subprocess.TimeoutExpired:
            proxy.kill()
            proxy.wait()
