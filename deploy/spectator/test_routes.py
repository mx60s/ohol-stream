"""Local ASGI integration tests, no connection to a running colony."""

import asyncio
import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

import routes
import source
from test_source import PUBLIC


def sample():
    now = int(time.time() * 1000)
    player = dict(
        agentId="a01",
        id=1,
        playerId=1,
        name="Red",
        age=14,
        x=2,
        y=0,
        lifeId=PUBLIC + ":1",
        flower=dict(shape="rose", color="red", label="rose", secret="PRIVATE"),
        goal="PRIVATE",
        thinking=True,
        lastThought="PRIVATE",
        lastAction="walk",
    )
    lives = [
        dict(lifeId=PUBLIC + f":{n}", bornAt=n, updatedAt=u, memory="PRIVATE")
        for n, u in ((1, 100), (2, 100), (3, 200))
    ]
    events = [
        dict(seq=i, t=now, kind=k, text=text, thought="PRIVATE", data={"goal": "PRIVATE", "playerId": 1})
        for i, k, text in (
            (3, "say", "Hi"),
            (2, "action", "walk"),
            (3, "say", "Hi"),
            (4, "thought", "PRIVATE"),
            (5, "system", "PRIVATE"),
        )
    ]
    return dict(
        runId=PUBLIC,
        model="local-model",
        targetPopulation=4,
        round=70_000,
        now=now,
        startedAt=now - 2000,
        activeMs=1000,
        phase="playing",
        stats={"alive": 1, "secret": "PRIVATE"},
        focus={"lifeId": player["lifeId"], "reason": "PRIVATE"},
        players=[player],
        lives=lives,
        events=events,
        cells=[[x, 0, 1, 0, 3] for x in range(-100, 100)],
        names={"3": "Flower", "4": "Rock", "goal": "PRIVATE"},
        inventions=[dict(item="Flower", t=now, objectId=3, goal="PRIVATE")],
    )


class TestRoutes(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.frame = sample()
        self.calls = 0

        async def current():
            self.calls += 1
            if not self.frame:
                raise ValueError("PRIVATE")
            return self.frame

        self.client = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=routes.make_app(current, PUBLIC)),
            base_url="https://test",
            headers={"Origin": "https://mvonebers.com"},
        )
        self.addAsyncCleanup(self.client.aclose)
        p = patch.multiple(routes, STREAM_SECONDS=0.075, POLL_SECONDS=0.005, PING_SECONDS=0.015)
        p.start()
        self.addCleanup(p.stop)

    async def read(self, path, **kw):
        res = await self.client.get("/api/" + path, **kw)
        self.assertEqual(res.status_code, 200)
        self.assertIsNone(res.headers.get("access-control-allow-origin"))
        self.assertNotIn("PRIVATE", res.text)
        return res

    async def test_public_only(self):
        state = (await self.read("state")).json()
        self.assertEqual(state["run"]["status"], "running")
        self.assertEqual(state["run"]["activeMs"], 1000)
        self.assertEqual(state["run"]["startedAt"], self.frame["startedAt"])
        self.assertEqual(state["run"]["id"], PUBLIC)
        self.assertIn("70,000", state["run"]["label"])
        self.assertEqual(state["agents"][0]["playerId"], state["players"][0]["id"])
        self.assertEqual(state["focus"]["lifeId"], state["players"][0]["lifeId"])
        self.assertEqual((await self.read("inventions")).json()["inventions"][0]["item"], "Flower")
        self.assertEqual((await self.read("objects")).json()["names"]["4"], "Rock")
        events = (await self.read("events?since=2")).json()["events"]
        self.assertEqual([x["seq"] for x in events], [3])
        self.assertEqual(self.calls, 1)
        for path in ("/docs", "/openapi.json", "/api/stop", "/api/lives/1/log"):
            self.assertEqual((await self.client.get(path)).status_code, 404)
        self.assertEqual((await self.client.post("/api/state")).status_code, 405)

    async def test_pagination(self):
        first = (await self.read("lives?limit=1")).json()
        self.assertTrue(first["more"])
        self.assertEqual([x["updatedAt"] for x in first["lives"]], [100, 100])
        second = (await self.read("lives?since=100&limit=1")).json()
        self.assertFalse(second["more"])
        self.assertEqual([x["updatedAt"] for x in second["lives"]], [200])

    async def test_map(self):
        res = await self.read("map", headers={"Accept-Encoding": "gzip"})
        self.assertEqual(res.headers["content-encoding"], "gzip")
        self.assertEqual(res.json()["cells"], self.frame["cells"])
        self.assertEqual(res.json()["names"], {"3": "Flower"})
        raw = await self.read("map", headers={"Accept-Encoding": "gzip;q=0"})
        self.assertNotIn("content-encoding", raw.headers)
        self.assertEqual(raw.content, res.content)
        cached = await self.client.get("/api/map", headers={"If-None-Match": res.headers["etag"]})
        self.assertEqual(cached.status_code, 304)
        self.assertEqual(len((await self.read("minimap")).json()["cells"]), 100)

    async def test_cors(self):
        for origin, allowed in [("http://localhost:3000", False), ("https://mvonebers.com.bad", False)]:
            res = await self.client.get("/api/state", headers={"Origin": origin})
            self.assertEqual(res.headers.get("access-control-allow-origin"), origin if allowed else None)

    async def test_selected_focus_on_same_frame(self):
        result = None

        async def current():
            return self.frame

        app = routes.make_app(current, PUBLIC, camera=lambda view, running: result)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://test") as client:
            first = (await client.get("/api/state")).json()
            result = dict(agentId="a01", lifeId="r:1", since=100, cutaway={"label": "a birth"})
            fresh = (await client.get("/api/state")).json()
            self.assertEqual(fresh["round"], first["round"])
            self.assertEqual(fresh["focus"], result)
            result = None
            restored = (await client.get("/api/state")).json()
            self.assertEqual(first["focus"], restored["focus"])

    @patch.object(routes, "FRAME_CACHE_SECONDS", 0)
    async def test_stale(self):
        good = self.frame
        self.frame = None
        res = await self.client.get("/api/state")
        self.assertEqual(res.status_code, 503)
        self.assertNotIn("PRIVATE", res.text)
        for data, expected in (
            (good, "running"),
            (None, "paused"),
            (dict(good, round=1), "paused"),
            (good, "running"),
            (dict(good, now=1), "paused"),
            (dict(good, phase="stopped"), "paused"),
            (dict(good, phase="stopped", round=70001, stats={"alive": 0}), "halted"),
        ):
            self.frame = data
            self.assertEqual((await self.read("state")).json()["run"]["status"], expected)

    @patch.object(routes, "MAX_OPENS_PER_MINUTE", 2)
    @patch.object(routes, "MAX_STREAMS", 1)
    async def test_stream(self):
        request = asyncio.create_task(self.read("stream", headers={"Last-Event-ID": "2"}))
        while not self.calls:
            await asyncio.sleep(0.001)
        await asyncio.sleep(0.012)
        self.assertEqual((await self.client.get("/api/stream")).status_code, 429)
        res = await request
        self.assertTrue(res.headers["content-type"].startswith("text/event-stream"))
        self.assertIn(": keepalive", res.text)
        rows = [json.loads(s[6:]) for s in res.text.splitlines() if s.startswith("data: ")]
        self.assertEqual([r["seq"] for r in rows], [3])
        self.assertNotIn("data:", (await self.read("stream?since=3")).text)
        self.assertEqual((await self.client.get("/api/stream")).status_code, 429)

    @patch.object(routes, "FRAME_CACHE_SECONDS", 0)
    async def test_stream_deduplicates_new_frame(self):
        async def current():
            return self.frame

        it = routes._Feed(current, PUBLIC).messages(1)
        self.assertIn(b"retry:", await anext(it))
        self.assertEqual((await anext(it)).count(b"data:"), 2)
        self.frame["round"] += 1
        self.frame["events"].append(dict(seq=6, t=self.frame["now"], kind="birth", text="hi"))
        msg = await anext(it)
        self.assertEqual(msg.count(b"data:"), 1)
        self.assertIn(b"id: 6", msg)
        await it.aclose()


class Meter(unittest.TestCase):
    def test_recorded(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / "agent-state").mkdir()
            p = root / "agent-state" / "run-a01.json"

            def put(pid, food, cap):
                meter = dict(
                    age=37,
                    cap=cap,
                    heat=-2,
                    births=1,
                    kids=[2, 4],
                    speech=200,
                    food=12,
                    history="not for publication",
                )
                p.write_text(
                    json.dumps(
                        dict(
                            savedAt=36000,
                            playerId=pid,
                            body=dict(x=1, y=2, food=food, held=0),
                            history=[json.dumps(meter, separators=(",", ":"))],
                            trace=dict(mem=meter),
                        ),
                        separators=(",", ":"),
                    )
                )

            def read(t=36000):
                return source.recent_body(root, "run", dict(playerId=42, agentId="a01"), t)

            put(42, 12, 20)
            self.assertEqual(read(), (12, 20))
            put(42, 14, 17)
            self.assertEqual(read(), (14, 17))
            self.assertEqual(read(90000), (None, None))
            put(13, 12, 18)
            self.assertEqual(read(), (None, None))
            put(42, 18, 17)
            self.assertEqual(read(), (18, None))
            put(42, 0, 0)
            self.assertEqual(read(), (0, None))

    def test_refresh(self):
        f = sample()
        first = routes._frame_key(f)
        f["players"][0].update(food=12, foodCapacity=20)
        self.assertNotEqual(first, routes._frame_key(f))
        self.assertEqual(routes._View(f, None).state()["agents"][0]["foodCapacity"], 20)
