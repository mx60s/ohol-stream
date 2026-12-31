"""Serve one run on loopback. No game sockets or control API."""

import asyncio
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

import uvicorn
from starlette.responses import RedirectResponse
from starlette.staticfiles import StaticFiles

from routes import make_app
from selection import Selection
from source import BRIDGE, NODE_ENV, Source, load
from terrain import Terrain

VIEWER = Path(__file__).resolve().parents[2] / "viewer"


class Director:
    def __init__(self, source, settings):
        self.settings = dict(settings, runId=source.public)
        self.env = dict(NODE_ENV, **source.clock, NARRATOR_QUIET_HOURS="")
        self.child = None
        self.log = source.root / "logs" / "stream.jsonl"
        if source.mock:
            self.settings["director"] = "heuristic"
            self.settings["narratorIntervalMs"] = 0
        if self.settings["director"] == "jev" or self.settings.get("narratorIntervalMs", 0) > 0:
            key = os.environ.get("OPENROUTER_API_KEY", "").strip()
            if not key:
                raise ValueError(
                    "Jev and narration require OPENROUTER_API_KEY. For a free stream, use heuristic with narration off."
                )
            self.env["OPENROUTER_API_KEY"] = key
        elif self.settings["director"] != "heuristic":
            raise ValueError("Unknown director engine")

    async def close(self):
        if self.child and self.child.returncode is None:
            try:
                self.child.kill()
            except ProcessLookupError:
                pass
            await self.child.wait()
        self.child = None

    async def decide(self, frame):
        if self.child is None or self.child.returncode is not None:
            self.session = uuid.uuid4().hex
            self.child = await asyncio.create_subprocess_exec(
                *BRIDGE,
                json.dumps(self.settings),
                env=self.env,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
            )
        payload = {
            k: frame[k]
            for k in ("runId", "now", "round", "phase", "players", "events", "lives", "cells", "inventions")
        }
        try:
            self.child.stdin.write(
                json.dumps({"frame": payload}, separators=(",", ":"), allow_nan=False).encode() + b"\n"
            )
            await self.child.stdin.drain()
            result = json.loads(await self.child.stdout.readline())
            if (
                not result.get("ok")
                or result["round"] != frame["round"]
                or result["now"] != frame["now"]
                or result["meta"]["mock"] is not False
            ):
                raise ValueError("Unexpected camera response")
        except (Exception, asyncio.CancelledError):
            await self.close()
            raise
        reply = dict(runId=frame["runId"], round=result["round"], now=result["now"], focus=result["focus"])
        if self.settings.get("narratorIntervalMs", 0) > 0 and result.get("narration"):
            line = result["narration"]
            if (
                isinstance(line.get("text"), str)
                and 0 <= frame["now"] - line["at"] < 2 * self.settings["narratorIntervalMs"]
            ):
                reply["narration"] = line["text"][:500]
        with self.log.open("a") as f:
            print(json.dumps(dict(reply, session=self.session, meta=result["meta"]), separators=(",", ":")), file=f)
        return reply


def application(root, resolved, dist):
    source = Source(root, resolved)
    settings = resolved["stream"]
    director = Director(source, settings)
    camera = Selection(director.decide, settings)

    @asynccontextmanager
    async def lifespan(_):
        try:
            yield
        finally:
            if camera.pending:
                camera.pending.cancel()
                await asyncio.gather(camera.pending, return_exceptions=True)
            await director.close()

    async def current():
        return await asyncio.to_thread(source.frame)

    app = make_app(current, source.public, Terrain(source), camera, lifespan)

    @app.get("/")
    async def home():
        return RedirectResponse("/stream.html")

    app.mount("/", StaticFiles(directory=dist))
    return app


def verify_art():
    root = VIEWER / "public/ohol"
    digest = hashlib.sha256()
    for f in sorted(root.rglob("*")):
        if f.is_file() and not f.name.startswith("."):
            digest.update(f.relative_to(root).as_posix().encode() + b"\0")
            digest.update(hashlib.sha256(f.read_bytes()).digest())
    if digest.hexdigest() != (VIEWER / "art.sha256").read_text().strip():
        raise ValueError("Missing or changed viewer art. Run npm --prefix viewer run assets with Node 24.")


def build(dist):
    verify_art()
    if not (VIEWER / "node_modules/.bin/vite").is_file():
        raise ValueError("Install the viewer with npm --prefix viewer ci")
    env = {k: os.environ[k] for k in ("HOME", "PATH", "TMPDIR") if k in os.environ}
    env.update(VITE_API_URL="same-origin", VITE_SPECTATOR="1", OHOL_VIEWER_ENV=str(dist))
    subprocess.run(["npm", "run", "build", "--", "--outDir", str(dist), "--logLevel", "error"], cwd=VIEWER, env=env, check=True)


def main():
    root = Path(sys.argv[1]).resolve()
    resolved = load(root / "resolved.json")
    if not resolved["stream"]["enabled"]:
        raise ValueError("Streaming is disabled for this run")
    port = resolved["stream"]["port"]
    with tempfile.TemporaryDirectory(dir=root, prefix=".viewer-") as dist:
        app = application(root, resolved, dist)
        build(dist)
        print(f"OBS http://127.0.0.1:{port}/stream.html    Colony http://127.0.0.1:{port}/index.html", flush=True)
        uvicorn.run(app, host="127.0.0.1", port=port, access_log=False, timeout_graceful_shutdown=3)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError) as e:
        sys.exit(str(e))
