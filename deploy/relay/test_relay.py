"""Run with python -m unittest discover -s deploy/relay. No provider, credentials or game required."""
import asyncio
from copy import deepcopy
import json
import math
from pathlib import Path
import tempfile
import time
import unittest

import aiohttp

from openrouter import Policy, TRANSCRIPT
from prompts import dump, messages, preview
from serve import API, Ledger, Relay, microdollars, serve


def example():
    return {
        "name": "trial",
        "route": {"provider": "wafer/us", "providerName": "Wafer", "maxPromptPrice": .036,
                  "maxCompletionPrice": .35, "thinkTokens": 65536, "reasoning": "medium"},
        "env": {"LLM_MODEL": "example/main", "THINK_MODEL": "example/think",
                "MEMORY_PERIOD_MODEL": "example/memory", "MAX_COST_USD": "2"},
        "prompts": {"memory": ["Write one sentence.", "Write a shorter one."]},
    }


def request(kind="decision"):
    system = "Custom. You may write one short thought before the call."
    user = "You see a tree."
    q = dict(model="example/main", temperature=.8, usage={"include": True},
             provider={"order": ["wafer"], "allow_fallbacks": False})
    if kind == "decision":
        look = dict(name="look", description="Look.", parameters=dict(type="object", properties={}))
        q.update(max_tokens=400, reasoning={"effort": "none"}, parallel_tool_calls=False,
                 tools=[dict(type="function", function=look)], tool_choice="required")
    elif kind == "think":
        q.update(model="example/think", max_tokens=1900, response_format={"type": "json_object"},
                 reasoning={"max_tokens": 1400}, stream=True, stream_options={"include_usage": True})
    elif kind == "summary":
        system = "Write one sentence."
        user = f"The player's ages during this period: 3 to 8.\n\n{TRANSCRIPT}\n- saw: A tree."
        q.update(model="example/memory", max_tokens=200, chat_template_kwargs={"enable_thinking": False}, stream=False)
    q["messages"] = [dict(role="system", content=[dict(type="text", text=system)]), dict(role="user", content=user)]
    return q


class PromptTests(unittest.TestCase):
    def test_menu_and_service_preview_match(self):
        q = request()
        summary = preview(q["messages"][0]["content"][0]["text"], q["tools"], [])
        kind, out = Policy(example()).prepare(q)
        self.assertEqual(kind, "decision")
        self.assertEqual(out["messages"][0]["content"], summary["decision"])
        self.assertIn("Custom. Before the call", summary["decision"])
        self.assertNotIn("home base", summary["decision"])
        self.assertEqual(out["response_format"]["json_schema"]["schema"]["required"], ["note", "choice"])

    def test_compact_waits_without_mutating_logs(self):
        for kind in ("think", "decision"):
            q = request(kind)
            fn = dict(name="wait", arguments={"turns": 2})
            for i in range(3):
                result = f"You waited 1 of 2 turns and were woken.\nYou saw {i}."
                if kind == "think":
                    action = dict(role="assistant", content=f"wait\n<tool_call>\n{dump(fn)}\n</tool_call>")
                    receipt = dict(role="user", content=f"<tool_response>\n{result}\n</tool_response>")
                else:
                    tool = dict(id=str(i), function=dict(name="wait", arguments=dump(fn["arguments"])))
                    action = dict(role="assistant", content="wait", tool_calls=[tool])
                    receipt = dict(role="tool", tool_call_id=str(i), content=result)
                q["messages"].extend([action, receipt])
            before = deepcopy(q)
            rendered = messages(q["messages"], q.get("tools"))
            self.assertEqual(q, before)
            self.assertEqual(len(rendered), 2)
            self.assertIn("Wait ×3. Time spent waiting: 3 turns.", rendered[-1]["content"])
            self.assertIn("[3 · 1 of 2 turns, woken early]\nYou saw 2.", rendered[-1]["content"])

    def test_swapping_models_and_provider_keeps_the_route_pinned(self):
        plan = example()
        plan["route"].update(provider="other/eu", providerName="Other", reasoning="none")
        plan["env"].update(LLM_MODEL="other/main", LLM_SIDE_MODEL="other/main", THINK_MODEL="route")
        policy = Policy(plan)
        for kind in ("decision", "think", "summary"):
            q = request(kind)
            q["provider"]["order"] = ["other"]
            q["model"] = "example/memory" if kind == "summary" else "other/main"
            _, out = policy.prepare(q)
            self.assertEqual(out["model"], q["model"])
            self.assertEqual(out["provider"]["only"], ["other/eu"])
            self.assertFalse(out["provider"]["allow_fallbacks"])
            self.assertFalse(out["reasoning"]["enabled"])
            with self.assertRaises(ValueError):
                policy.prepare(request(kind))

    def test_invalid_settings(self):
        for value in ("nan", "inf", -1):
            with self.assertRaises(ValueError):
                microdollars(value)
        self.assertEqual(microdollars("500.25"), 500_250_000)
        self.assertEqual(microdollars("0.0000001"), 0)
        config = example()
        config["route"]["maxPromptPrice"] = float("inf")
        with self.assertRaises(ValueError):
            Policy(config)

    def test_session_duration(self):
        def deadline(seconds):
            plan = dict(example(), durationSeconds=seconds)
            return Relay(Path("."), plan, None, "", None).deadline

        self.assertEqual(deadline(0), math.inf)
        self.assertEqual(Relay(Path("."), example(), None, "", None).deadline, math.inf)
        before = time.monotonic()
        limit = deadline(86400)
        self.assertLessEqual(before + 86400 + 145, limit)
        self.assertLessEqual(limit, time.monotonic() + 86400 + 145)
        for invalid in (-1, False, "0", None):
            with self.assertRaises(ValueError):
                deadline(invalid)


class Reply:
    headers = {}

    def __init__(self, body, status=200):
        self.body = body
        self.status = status

    async def __aenter__(self):
        await asyncio.sleep(.001)
        return self

    async def __aexit__(self, *args):
        pass

    async def json(self):
        return self.body


class Provider:
    def __init__(self):
        self.calls = []
        self.cost = .000007
        self.provider = "Wafer"
        self.status = 200
        self.headers = {}

    def get(self, url, **kwargs):
        if url == API + "credits":
            return Reply(dict(data=dict(total_credits=50, total_usage=4)))
        if url == API + "key":
            return Reply(dict(data={"limit_remaining": 3}))
        raise AssertionError(url)

    def post(self, url, **kwargs):
        body = json.loads(kwargs["data"])
        self.calls.append((url, kwargs, body))
        if body["model"].endswith("think"):
            message = dict(role="assistant", content='{"thought":"A tree.","goal":"Look."}', reasoning="Thinking.")
        elif body["model"].endswith("memory"):
            message = dict(role="assistant", content="You saw a tree.")
        else:
            choice = dict(name="look", arguments={})
            message = dict(role="assistant", content=dump(dict(note="Look for trees.", choice=choice)))
        response = Reply(dict(model=body["model"], id=f"fake-{len(self.calls)}", provider=self.provider,
                          choices=[dict(finish_reason="stop", index=0, message=message)],
                          usage=dict(cost=self.cost, prompt_tokens=100, completion_tokens=20)), self.status)
        response.headers = self.headers
        return response


class LoopbackTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)
        self.receipts = self.folder / "receipts.jsonl"
        self.file = self.receipts.open("xb")
        self.addCleanup(self.file.close)
        self.provider = Provider()
        self.http = aiohttp.ClientSession(trust_env=False)
        self.addAsyncCleanup(self.http.close)
        await self.connect(example())

    async def connect(self, plan):
        self.ledger = Ledger(self.file, microdollars(plan["env"]["MAX_COST_USD"]))
        self.relay = Relay(self.folder, plan, self.provider, "private-upstream", self.ledger)
        handshake = await self.relay.start()
        self.addAsyncCleanup(self.relay.runner.cleanup)
        self.base = handshake["base"]
        self.headers = {"Authorization": "Bearer " + handshake["token"], "X-OHOL-Life-ID": "trial-r1-abc:1"}

    async def post(self, q, **headers):
        return await self.http.post(self.base + "/chat/completions", headers={**self.headers, **headers}, json=q)

    async def test_mock_and_other_transports_do_not_launch_openrouter(self):
        plan = example()
        for patch in (dict(mock=True), dict(route={"kind": "vllm"}), dict(env={"OHOL_STEERING": "1"})):
            (self.folder / "resolved.json").write_text(dump(plan | patch))
            with self.assertRaisesRegex(ValueError, "mock run|unsteered OpenRouter"):
                await serve(self.folder)

    async def test_routing_and_receipts(self):
        async with self.http.get(self.base + "/models", headers=self.headers) as response:
            self.assertEqual((await response.json())["data"][0]["id"], "example/main")
        for kind in ("decision", "think", "summary"):
            response = await self.post(request(kind), **{"X-OHOL-Private": "local metadata"})
            self.assertEqual(response.status, 200)
            if kind == "think":
                self.assertEqual(response.content_type, "text/event-stream")
                chunk = json.loads((await response.text()).splitlines()[0].removeprefix("data: "))
                self.assertEqual(chunk["choices"][0]["delta"]["reasoning"], "Thinking.")
            else:
                msg = (await response.json())["choices"][0]["message"]
                if kind == "decision":
                    self.assertEqual(msg["tool_calls"][0]["function"]["name"], "look")
                else:
                    self.assertEqual(msg["content"], "You saw a tree.")
        self.assertEqual(self.ledger.used, 21)
        self.assertEqual(self.ledger.pending, {})
        self.assertEqual(self.relay.ceiling, 3_000_000)
        for url, kwargs, body in self.provider.calls:
            self.assertEqual(url, API + "chat/completions")
            self.assertFalse(kwargs["allow_redirects"])
            self.assertEqual(set(kwargs["headers"]), {"Authorization", "Content-Type"})
            self.assertNotIn("trial-r1-", dump(body))
            self.assertNotIn(self.relay.token, dump(body))
            self.assertFalse(body["stream"])
            self.assertEqual(body["provider"], dict(only=["wafer/us"], zdr=True, data_collection="deny",
                                                  allow_fallbacks=False, max_price=dict(prompt=.036, completion=.35)))
        self.assertEqual(self.provider.calls[1][2]["max_tokens"], 65536)
        self.assertEqual(self.provider.calls[1][2]["reasoning"], {"effort": "medium"})
        raw = self.receipts.read_text()
        self.assertEqual(len(raw.splitlines()), 6)
        for secret in ("private-upstream", self.relay.token, "You see a tree.", "Thinking."):
            self.assertNotIn(secret, raw)

    async def test_parallel_budget(self):
        self.ledger.budget = 100_000
        replies = await asyncio.gather(*(self.post(request()) for _ in range(6)))
        self.assertTrue(all(r.status == 200 for r in replies))
        self.assertLessEqual(self.ledger.used, self.ledger.budget)
        self.ledger.budget = 1000
        self.assertEqual((await self.post(request())).status, 402)
        self.assertEqual(len(self.provider.calls), 6)
        self.assertTrue(self.relay.stop.exists())

    async def test_no_session_cap_still_enforces_provider_credit(self):
        plan = dict(example(), durationSeconds=0)
        plan["env"]["MAX_COST_USD"] = "0.0"
        await self.connect(plan)
        self.assertEqual(self.ledger.budget, math.inf)
        self.assertEqual(self.relay.ceiling, 3_000_000)
        self.ledger.used = 2_000_000
        self.assertEqual((await self.post(request())).status, 200)
        self.assertEqual(self.ledger.used, 2_000_007)
        self.assertLessEqual(self.provider.calls[0][1]["timeout"].total, 90)
        self.ledger.used = self.relay.ceiling - 1
        self.assertEqual((await self.post(request())).status, 402)
        self.assertEqual(len(self.provider.calls), 1)
        self.assertTrue(self.relay.stop.exists())

    async def test_resume_accepts_only_the_original_run(self):
        plan = dict(example(), name="continuation", resume={"runId": "trial-r1-abc"})
        plan["env"]["RUN_ID"] = "trial"
        await self.connect(plan)
        self.assertFalse(self.relay.life.fullmatch("trial-r1-other:1"))
        self.assertFalse(self.relay.life.fullmatch("continuation-r1-abc:1"))
        for life in ("trial-r1-abc:1", "trial-r1-abc.2:1", "trial-r1-abc:2"):
            self.assertEqual((await self.post(request(), **{"X-OHOL-Life-ID": life})).status, 200)
        self.assertEqual(self.relay.run_id, "trial-r1-abc")
        self.assertEqual(self.ledger.count, 3)
        self.assertEqual((await self.post(request(), **{"X-OHOL-Life-ID": "trial-r2-abc:1"})).status, 400)
        self.assertEqual(len(self.provider.calls), 3)
        plan["resume"]["runId"] = "other-r1-abc"
        with self.assertRaises(ValueError):
            await self.connect(plan)

    async def test_backoff_does_not_extend_or_reserve_when_already_busy(self):
        self.provider.status = 429
        self.provider.headers = {"Retry-After": "120"}
        self.assertEqual((await self.post(request())).status, 429)
        until = self.relay.backoff
        self.assertEqual((await self.post(request())).status, 429)
        self.assertEqual(self.relay.backoff, until)
        self.assertEqual(len(self.provider.calls), 1)
        self.assertEqual(self.relay.failures, 0)
        self.provider.status = 200
        self.relay.backoff = time.monotonic() - 1
        self.assertEqual((await self.post(request())).status, 200)
        self.assertEqual(self.relay.backoff, 0)
        self.assertGreater(self.relay.ramp_until, time.monotonic())

    async def test_throttles_and_outages_are_counted_separately(self):
        self.provider.status = 429
        self.provider.headers = {"Retry-After": "120"}
        for n in range(12):
            self.relay.backoff = time.monotonic() - 1
            self.assertEqual((await self.post(request())).status, 429)
            self.assertEqual(self.relay.stop.exists(), n == 11)
        self.assertEqual(self.relay.failures, 0)

    async def test_unavailable_provider_stops_after_twelve_consecutive_errors(self):
        self.provider.status = 503
        self.provider.headers = {"Retry-After": "120"}
        for n in range(12):
            self.relay.backoff = 0
            self.assertEqual((await self.post(request())).status, 429)
            self.assertEqual(self.relay.stop.exists(), n == 11)
        self.assertEqual(self.relay.consecutive, 12)
        self.assertFalse(self.relay.throttles)

    async def test_wrong_route_or_price_keeps_full_reservation(self):
        self.provider.cost = 5
        self.assertEqual((await self.post(request())).status, 400)
        self.assertTrue(self.relay.stop.exists())
        info = json.loads((self.folder / "relay-stop.json").read_bytes())
        self.assertIn("receipt", info["reason"])
        self.assertEqual(self.ledger.used, json.loads(self.receipts.read_text().splitlines()[0])["hold"])

    async def test_upstream_provider_mismatch(self):
        self.provider.provider = "Other"
        self.assertEqual((await self.post(request())).status, 400)
        self.assertTrue(self.relay.stop.exists())
        info = json.loads((self.folder / "relay-stop.json").read_bytes())
        self.assertIn("receipt", info["reason"])

    async def test_unauthorized_and_private_inputs(self):
        q = request("think")
        q["messages"][0]["x-ohol-life"] = "private metadata"
        with self.assertRaises(ValueError):
            self.relay.policy.prepare(q)
        self.assertEqual((await self.post(request(), Authorization="Bearer wrong")).status, 403)
        q = request("summary")
        q["messages"][1]["content"] += "\n- saw: https://example.com"
        self.assertEqual((await self.post(q)).status, 422)
        self.assertFalse(self.relay.stop.exists())
        self.assertEqual((await self.post(request(), **{"X-OHOL-Life-ID": "other:1"})).status, 400)
        self.assertFalse(self.provider.calls)


if __name__ == "__main__":
    unittest.main()
