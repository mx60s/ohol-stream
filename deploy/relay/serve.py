"""Private one-run relay. The one-line stdout handshake is for the launcher only."""
import asyncio
import hashlib
import json
import math
import os
from pathlib import Path
import re
import secrets
import signal
import sys
import time
from collections import deque
from decimal import Decimal

import aiohttp
from aiohttp import web

from openrouter import BadTranscript, Policy, require
from prompts import dump, text, unpack

API = "https://openrouter.ai/api/v1/"
TRANSIENT = (aiohttp.ClientPayloadError, aiohttp.ClientConnectionError, asyncio.TimeoutError)


class Refusal(Exception):
    def __init__(self, status, message, retry=0):
        self.status, self.message, self.retry = status, message, retry

    def response(self):
        headers = {"Retry-After": str(math.ceil(self.retry))} if self.retry else {}
        return web.json_response({"error": {"message": self.message}}, status=self.status, headers=headers)


class Throttled(Refusal):
    pass


class Deferred(Refusal):
    pass


def microdollars(usd):
    value = Decimal(str(usd))
    if not value.is_finite() or value < 0:
        raise ValueError("MAX_COST_USD must be finite and nonnegative")
    return math.inf if value == 0 else int(value * 1_000_000)


def digest(data):
    return hashlib.sha256(data.encode()).hexdigest()


class Ledger:
    def __init__(self, file, budget):
        self.file = file
        self.budget = budget
        self.pending = {}
        self.used = self.count = 0

    @property
    def settled(self):
        return self.used - sum(self.pending.values())

    def record(self, **fields):
        line = (dump(dict(wall=time.time(), **fields)) + "\n").encode()
        if self.file.write(line) != len(line):
            raise OSError("Incomplete charge receipt")
        self.file.flush()
        os.fsync(self.file.fileno())

    def begin(self, life, kind, out, hold, ceiling):
        if self.used + hold > min(self.budget, ceiling):
            if self.pending:
                raise Deferred(429, "Pending reservations", 1)
            raise Refusal(402, "Insufficient budget or credit")
        self.count += 1
        i = self.count
        self.record(op="reserve", i=i, kind=kind, life_id=life, hold=hold, model=out["model"],
                    request=digest(dump(out)), systemSha=digest(text(out["messages"][0]["content"])))
        self.pending[i] = hold
        self.used += hold
        return i

    def end(self, i, **info):
        # A lost reply may have been billed. Only a verified receipt releases a hold.
        hold = self.pending[i]
        charge = math.ceil(info["cost"] * 1e6) if "cost" in info else hold
        require(0 <= charge <= hold)
        self.record(op="finish", i=i, micro=charge, **info)
        self.used += charge - self.pending.pop(i)


class Relay:
    def __init__(self, folder, manifest, client, key, ledger):
        self.policy = Policy(manifest)
        self.client, self.ledger = client, ledger
        self.headers = {"Authorization": "Bearer " + key, "Content-Type": "application/json"}
        self.token = secrets.token_urlsafe(32)
        self.stop = folder / "STOP"
        self.halt = ""
        base = manifest["env"].get("RUN_ID") or manifest["name"]
        run = re.escape(base) + r"-r[1-9]\d*-[0-9a-z]{1,32}"
        if manifest.get("resume") is not None:
            saved = manifest["resume"]["runId"]
            require(re.fullmatch(run, saved))
            run = re.escape(saved)
        # A recycled player ID has a life suffix such as .2 before the colon.
        self.life = re.compile("(" + run + r")(?:\.(?:[2-9]|[1-9]\d{1,15}))?:[1-9]\d{0,15}")
        self.run_id = None
        self.ceiling = self.refreshed = 0
        self.credit_lock = asyncio.Lock()
        self.gate = asyncio.Semaphore(24)
        self.writers = asyncio.Semaphore(4)
        self.backoff = self.writer_after = 0
        self.failures = self.consecutive = self.writer_failures = 0
        self.throttles = deque(maxlen=360)
        self.blocked = self.next_call = self.ramp_until = 0
        self.probe = asyncio.Lock()
        duration = manifest.get("durationSeconds", 0)
        require(type(duration) is int and duration >= 0)
        self.deadline = time.monotonic() + duration + 145 if duration else math.inf

    def halt_game(self, reason):
        if not self.halt:
            self.halt = reason
            self.stop.with_name("relay-stop.json").write_text(dump({"reason": reason}) + "\n")
            self.stop.touch(exist_ok=True)
            print("Relay stopped:", reason, file=sys.stderr, flush=True)

    async def refresh_credit(self):
        async def read(path):
            async with self.client.get(API + path, headers=self.headers, allow_redirects=False,
                                       timeout=aiohttp.ClientTimeout(total=10)) as response:
                require(response.status == 200)
                return (await response.json())["data"]

        interval = 10 if self.ceiling - self.ledger.used < 1_000_000 else 90
        if self.refreshed and time.monotonic() - self.refreshed < interval:
            return
        async with self.credit_lock:
            if self.refreshed and time.monotonic() - self.refreshed < interval:
                return
            known = self.ledger.settled
            try:
                credits, key = await asyncio.gather(read("credits"), read("key"))
                amount = credits["total_credits"] - credits["total_usage"]
                if key.get("limit_remaining") is not None:
                    amount = min(amount, key["limit_remaining"])
                self.ceiling = known + max(0, math.floor(amount * 1e6))
            except Exception:
                if not self.refreshed:
                    raise ValueError("OpenRouter credit check failed") from None
                print("Using last known credit ceiling", file=sys.stderr, flush=True)
            self.refreshed = time.monotonic()

    async def attempt(self, life, kind, out, deadline):
        await self.refresh_credit()
        now = time.monotonic()
        if self.halt or self.stop.exists() or now >= self.deadline:
            raise Refusal(409, "Run stopped")
        if deadline - now < 1:
            raise Refusal(408, "Call deadline")
        i = self.ledger.begin(life, kind, out, self.policy.reservation(out), self.ceiling)
        status = 0
        info = {}
        try:
            async with self.client.post(API + "chat/completions", data=dump(out).encode(),
                                        headers=self.headers, allow_redirects=False,
                                        timeout=aiohttp.ClientTimeout(total=deadline - now, connect=8)) as response:
                status = response.status
                if status in (429, 500, 502, 503, 504, 524):
                    wait = response.headers.get("Retry-After", "")
                    busy = Throttled if status == 429 else Refusal
                    raise busy(429, "Provider busy", int(wait) if wait.isdecimal() else 2)
                if status in (400, 413):
                    error = await response.text()
                    if re.search("context length|context window|too many tokens", error, re.I):
                        raise Refusal(400, "Context length exceeded")
                if status != 200:
                    raise Refusal(402 if status == 402 else 403, "Provider rejected request")
                result = await response.json()
            info = self.policy.validate(result, kind, out)
            return result, info["receipt"]
        finally:
            self.ledger.end(i, status=status, ms=round((time.monotonic() - now) * 1000), **info)

    def failed(self):
        self.consecutive += 1
        self.failures += 1
        if self.consecutive >= 12 or self.failures >= 80:
            self.halt_game("Repeated provider outage")

    async def deliver(self, life, kind, out, deadline):
        # After a throttle, probe with one pending call and ramp up over three seconds.
        if self.backoff or self.ramp_until > time.monotonic():
            async with self.probe:
                while (ready := max(self.backoff, self.next_call)) > time.monotonic():
                    if ready + 1 >= deadline:
                        raise Deferred(429, "Provider busy", ready - time.monotonic())
                    await asyncio.sleep(ready - time.monotonic())
                if self.backoff:
                    until = self.backoff
                    try:
                        result = await self.attempt(life, kind, out, deadline)
                    except Throttled:
                        self.blocked += 1
                        if self.blocked >= 12:
                            self.halt_game("Provider rate limit")
                        raise
                    self.blocked = 0
                    if self.backoff == until:
                        self.backoff = 0
                        self.ramp_until = time.monotonic() + 3
                        self.next_call = time.monotonic() + .125
                    return result
                if self.ramp_until > time.monotonic():
                    self.next_call = time.monotonic() + .125
        return await self.attempt(life, kind, out, deadline)

    async def send(self, life, kind, out):
        start = time.monotonic()
        if kind == "summary":
            if self.writers.locked() or start < self.writer_after:
                raise Refusal(429, "Memory deferred", max(10, self.writer_after - start))
            async with self.writers:
                try:
                    result = await self.attempt(life, kind, out, start + 40)
                    if start >= self.writer_after:
                        self.writer_failures = 0
                    return result
                except (Refusal, *TRANSIENT) as err:
                    if isinstance(err, Refusal) and err.status in (402, 403, 409):
                        raise
                    self.writer_failures += 1
                    delay = min(600, 15 * 2 ** min(6, self.writer_failures - 1))
                    self.writer_after = time.monotonic() + delay
                    raise Refusal(429, "Memory deferred", delay) from None

        deadline = min(self.deadline, start + (285 if kind == "think" else 90))
        async with self.gate:
            for n in range(3):
                try:
                    result = await self.deliver(life, kind, out, deadline)
                    self.consecutive = 0
                    return result
                except TRANSIENT:
                    self.failed()
                    if self.halt or n or deadline - time.monotonic() <= 3:
                        raise Refusal(408, "Call timed out") from None
                    await asyncio.sleep(1)
                except Refusal as err:
                    if err.status != 429 or self.halt:
                        raise
                    now = time.monotonic()
                    if isinstance(err, Throttled):
                        self.throttles.append(now)
                        if len(self.throttles) == self.throttles.maxlen and now - self.throttles[0] < 600:
                            self.halt_game("Provider rate limit")
                    elif not isinstance(err, Deferred):
                        self.failed()
                    if self.halt or self.backoff >= deadline - 1:
                        raise
                    self.backoff = max(self.backoff, now + max(err.retry, 2.25 * 2**n))
                    if n == 2 or self.backoff >= deadline:
                        raise

    async def complete(self, life, q):
        kind, out = self.policy.prepare(q)
        for attempt in range(2):
            result, receipt = await self.send(life, kind, out)
            choice = result["choices"][0]
            if kind != "decision":
                break
            unpack(choice, q["tools"], receipt)
            note = choice["message"].get("content") or ""
            if choice["finish_reason"] != "tool_calls" or (note.strip() and len(note) <= 300):
                break
            if attempt:
                raise Refusal(429, "Missing action note", 2)
        result = {key: result[key] for key in ("model", "provider", "usage", "choices")}
        if kind != "think":
            return web.json_response(result)
        choice["delta"] = choice.pop("message")
        return web.Response(text="data: " + dump(result) + "\n\ndata: [DONE]\n\n", content_type="text/event-stream")

    def life_id(self, request):
        life, = request.headers.getall("X-OHOL-Life-ID", [])
        return life

    async def reply(self, request):
        auth = request.headers.get("Authorization", "").encode()
        if request.remote != "127.0.0.1" or not secrets.compare_digest(auth, ("Bearer " + self.token).encode()):
            return web.Response(status=403)
        if request.method == "GET":
            models = dict.fromkeys(self.policy.models.values())
            return web.json_response(dict(data=[dict(id=m, max_model_len=self.policy.context) for m in models]))
        try:
            life = self.life_id(request)
            match = self.life.fullmatch(life)
            require(match)
            run = match[1]
            self.run_id = self.run_id or run
            require(self.run_id == run)
            q = await request.json()
            require(self.token not in dump(q))
            return await self.complete(life, q)
        except BadTranscript:
            return Refusal(422, "Memory input rejected").response()
        except Refusal as err:
            if err.status in (402, 403, 409) and not self.stop.exists():
                self.halt_game(err.message)
            return err.response()
        except Exception as err:
            self.halt_game("Invalid request or receipt (" + type(err).__name__ + ")")
            return Refusal(400, "Request declined").response()

    async def start(self):
        await self.refresh_credit()
        if self.ceiling <= 0:
            raise ValueError("No available OpenRouter credit")
        app = web.Application(client_max_size=512 * 1024)
        app.router.add_get("/v1/models", self.reply, allow_head=False)
        app.router.add_post("/v1/chat/completions", self.reply)
        self.runner = web.AppRunner(app, access_log=None, shutdown_timeout=40)
        await self.runner.setup()
        await web.TCPSite(self.runner, "127.0.0.1", 0).start()
        port = self.runner.addresses[0][1]
        return dict(base=f"http://127.0.0.1:{port}/v1", token=self.token)


async def serve(folder, relay_type=Relay, key_name="OPENROUTER_API_KEY", receipts_name="receipts.jsonl"):
    manifest = json.loads((folder / "resolved.json").read_bytes())
    if manifest.get("mock"):
        raise ValueError("A mock run cannot use a live provider")
    if relay_type is Relay and (manifest["route"].get("kind", "openrouter") != "openrouter"
                                or manifest["env"].get("OHOL_STEERING", "0") != "0"):
        raise ValueError("Expected an unsteered OpenRouter run")
    os.umask(0o077)
    key = os.environ.pop(key_name, "")
    if not key.strip():
        raise ValueError(f"Set {key_name}")
    budget = microdollars(manifest["env"]["MAX_COST_USD"])
    if (folder / "STOP").exists():
        raise ValueError("Run is stopped")
    stopped = asyncio.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        asyncio.get_running_loop().add_signal_handler(sig, stopped.set)
    parent = os.getppid()
    async with aiohttp.ClientSession(trust_env=False, connector=aiohttp.TCPConnector(limit=24)) as client:
        with (folder / receipts_name).open("xb") as receipts:
            relay = relay_type(folder, manifest, client, key, Ledger(receipts, budget))
            print(dump(await relay.start()), flush=True)
            try:
                while not stopped.is_set() and os.getppid() == parent and not relay.stop.exists():
                    if time.monotonic() >= relay.deadline:
                        relay.halt_game("Deadline")
                        break
                    try:
                        await asyncio.wait_for(stopped.wait(), 1)
                    except asyncio.TimeoutError:
                        pass
            finally:
                relay.halt = relay.halt or "Exit"
                await relay.runner.cleanup()


if __name__ == "__main__":
    asyncio.run(serve(Path(sys.argv[1]).resolve(strict=True)))
