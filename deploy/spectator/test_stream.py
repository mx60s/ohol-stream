import asyncio
import json
import time
import unittest
from types import SimpleNamespace

import httpx

import serve
import test_source as fixture


class Stream(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        sample = fixture.Projection()
        sample.setUp()
        self.addCleanup(sample.doCleanups)
        self.game = sample
        self.resolved = dict(fixture.RESOLVED, mock=True)
        self.status = dict(sample.status, mock=True, startedAt=int(time.time() * 1000) - 4000)
        (sample.d / "status.json").write_text(fixture.js(self.status))
        # Keep the sentinel's timestamp beyond the new frame.
        rows = sample.events.read_text().splitlines()
        beyond = dict(json.loads(rows[-1]), t=self.status["startedAt"] + 86400000)
        sample.events.write_text("\n".join([*rows[:-1], fixture.js(beyond)]) + "\n")
        fixture.lines(sample.positions, dict(sample.sample, t=int(time.time() * 1000)))
        (sample.d / "assets").mkdir()
        self.app = serve.application(sample.d, self.resolved, sample.d / "assets")
        await self.enterAsyncContext(self.app.router.lifespan_context(self.app))
        self.client = await self.enterAsyncContext(
            httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://127.0.0.1")
        )

    async def test_stream_files(self):
        response = await self.client.get("/api/state")
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("PRIVATE SENTINEL", response.text)
        self.assertNotIn(fixture.RUN, response.text)
        state = response.json()
        self.assertEqual(state["run"]["id"], fixture.PUBLIC)
        self.assertEqual(state["run"]["model"], "MOCK · example")
        self.assertEqual(state["run"]["targetPopulation"], 2)
        self.assertEqual(state["round"], 101)
        self.assertTrue(state["focus"]["lifeId"].startswith(fixture.PUBLIC))
        (self.game.d / "launch.json").write_text("{}")
        for path in ("/logs/research/lives.snapshot.json", "/status.json", "/resolved.json", "/launch.json", "/api/control"):
            self.assertEqual((await self.client.get(path)).status_code, 404)
        self.assertEqual((await self.client.post("/api/state")).status_code, 405)
        self.assertEqual((await self.client.get("/")).headers["location"], "/stream.html")
        self.assertEqual((await self.client.get("/api/lineages")).json()["lineages"][0]["living"], 2)
        self.assertEqual((await self.client.get("/api/map")).json()["runId"], fixture.PUBLIC)
        atlas = (await self.client.get("/api/minimap?format=rows")).json()
        self.assertEqual(atlas["count"], 4)
        self.assertEqual(atlas["block"], 1)
        self.assertEqual((await self.client.get("/api/minimap")).json()["block"], 1)
        for _ in range(4):
            await self.client.get("/api/state")
        async with asyncio.timeout(5):
            while not (self.game.d / "logs/stream.jsonl").exists():
                await asyncio.sleep(0.025)
        log = (self.game.d / "logs/stream.jsonl").read_text().splitlines()
        self.assertEqual(len(log), 1)
        receipt = json.loads(log[0])
        self.assertEqual(receipt["meta"]["calls"], 0)
        self.assertEqual(receipt["meta"]["model"], "heuristic")
        self.assertEqual(receipt["runId"], fixture.PUBLIC)

    async def test_resumed_segment_preserves_terrain_and_uses_the_new_public_id(self):
        game = self.game
        plan = dict(self.resolved, name="branch", resume={"runId": fixture.RUN})
        segment = game.direct.parent / (fixture.RUN + "-2026-12-31T12-00-00-000Z")
        segment.mkdir()
        fixture.lines(segment / "positions.jsonl", dict(game.sample, turn=103))
        fixture.lines(segment / "events.jsonl", fixture.event(50, "say", "HELLO"))
        fixture.lines(segment / "tiles.jsonl", dict(game.tile, turn=103, tiles=[[-2, 7, 1, 0, 0]]))
        status = dict(self.status, id="branch", eventsDir=str(segment))
        (game.d / "status.json").write_text(fixture.js(status))
        wrong = dict(plan, resume={"runId": fixture.RUN + "b"})
        self.assertIsNone(serve.Source(game.d, wrong).read())
        source = serve.Source(game.d, plan)
        frame = source.frame()
        self.assertEqual(frame["runId"], "colony-branch")
        self.assertNotIn(fixture.RUN, fixture.js(frame))
        self.assertEqual([e["seq"] for e in frame["events"]], [50])
        self.assertEqual(frame["cells"], [[-2, 7, 1, 0, 0]])
        other = segment.with_name(fixture.RUN + "-r2-b-2026-12-31T12-00-00-000Z")
        other.mkdir()
        fixture.lines(other / "tiles.jsonl", dict(game.tile, turn=101, tiles=[[-2, 9, 1, 0, 0]]))
        terrain = serve.Terrain(source)
        terrain.update(SimpleNamespace(run=frame["runId"], lives=frame["lives"], round=frame["round"]))
        self.assertIn((-2, 6), terrain.grid)
        self.assertIn((-2, 7), terrain.grid)
        self.assertNotIn((-2, 9), terrain.grid)

    async def test_wrong_mock_or_missing_data(self):
        for patch in ({"mock": False}, {"runId": "other-r1-a"}):
            (self.game.d / "status.json").write_text(fixture.js(dict(self.status, **patch)))
            self.assertEqual((await self.client.get("/api/state")).status_code, 503)
            self.assertFalse((self.game.d / "logs/stream.jsonl").exists())
