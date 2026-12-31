import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from source import Objects

HERE = Path(__file__).resolve().parent
from source import EMOTES, Source, action_result, public_event, reverse_rows

GAME = "test"
RUN = "test-r1-a"
PUBLIC = "colony-test"
RESOLVED = dict(
    name=GAME,
    env=dict(RUN_ID=GAME, AGENT_COUNT="2", LLM_MODEL="example", NARRATOR_INTERVAL_MS="0"),
    stream=json.loads((HERE.parents[1] / "experiments/defaults.json").read_bytes())["stream"],
)


def js(obj):
    return json.dumps(obj, separators=(",", ":"))


def lines(file, *rows):
    with file.open("a") as f:
        for row in rows:
            f.write(js(row) + "\n")


def person(pid, mom=None):
    return dict(
        runId=RUN,
        agentId="a%02d" % pid,
        lifeId=RUN + ":" + str(pid),
        lineageId=RUN + ":1",
        name="IRIS NOLING" if pid == 1 else "LIRA NOLING",
        playerId=pid,
        lifeIndex=4,
        displayId=19,
        female=True,
        generation=1 if mom is None else 2,
        bornAt=pid * 5000,
        updatedAt=pid * 5000,
        ageAtBirth=14 if mom is None else 0,
        motherPlayerId=mom,
        birthX=-3,
        birthY=4,
        flower=dict(shape="tulip", color="pink", label="PRIVATE SENTINEL"),
        goal="PRIVATE SENTINEL",
        account="PRIVATE SENTINEL",
    )


def event(i, kind, text, **data):
    return dict(seq=i, t=119900 + i, playerId=1, agentId="a01", kind=kind, text=text, data=data)


class Projection(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory(dir=HERE)
        self.addCleanup(t.cleanup)
        self.d = Path(t.name).resolve()
        self.direct = self.d / "logs" / (RUN + "-2026-12-31T11-40-11-001Z")
        self.book = self.d / "logs/research"
        self.direct.mkdir(parents=True)
        (self.book / "agent-state").mkdir(parents=True)
        self.status = dict(
            id=GAME, runId=RUN, mock=False, phase="playing", eventsDir=str(self.direct), checkpoint=dict(turn=98)
        )
        (self.d / "status.json").write_text(js(self.status))
        (self.book / "lives.snapshot.json").write_text(js([person(1)]))
        lines(self.book / "lives.journal.jsonl", person(2, 1))
        for pid in (1, 2):
            body = dict(
                playerId=1,
                savedAt=119999,
                body=dict(x=-3, y=4, food=8, held=0),
                history=["PRIVATE SENTINEL"],
                goal="PRIVATE SENTINEL",
            )
            (self.book / "agent-state" / (RUN + "-a%02d.json" % pid)).write_text(js(body))
        self.positions = self.direct / "positions.jsonl"
        self.events = self.direct / "events.jsonl"
        self.tiles = self.direct / "tiles.jsonl"
        self.sample = dict(
            t=120000,
            turn=101,
            states={"1": "thinking"},
            players=[[1, -3, 4, 23.4, -2, 1], [2, 1977, 1977, 0.8, 0, 0]],
        )
        lines(self.positions, self.sample, dict(kind="walk", id=1))
        self.tile = dict(
            t=119990,
            turn=101,
            playerId=1,
            agentId="a01",
            x=-3,
            y=4,
            tiles=[[-3, 4, 1, 5, 33], [-2, 4, 1, 5, 34, [111]], [-40, 3, 0, 0, 500]],
        )
        lines(
            self.tiles,
            dict(self.tile, turn=99, tiles=[[-2, 5, 1, 2, 3]]),
            dict(self.tile, turn=100, tiles=[[-2, 6, 1, 2, 3], [-3, 4, 2, 5, 100]]),
            self.tile,
            dict(self.tile, playerId=2, agentId="a02", x=-1, tiles=[[-3, 4, 0, 0, 0]]),
            dict(self.tile, turn=102, tiles=[[-2, 8, 1, 2, 3]]),
        )
        lines(
            self.events,
            event(1, "say", "HI LIRA!", heardBy=["a02", "PRIVATE SENTINEL"], x=-3, y=4),
            event(2, "thought", "PRIVATE SENTINEL"),
            event(3, "action", "PRIVATE SENTINEL", action=dict(type="remember")),
            event(4, "action", "PRIVATE SENTINEL", action=dict(type="look", thought="PRIVATE SENTINEL")),
            event(5, "say", "SYSTEM PROMPT PRIVATE SENTINEL"),
            event(6, "say", "PRIVATE SENTINEL\n"),
            event(
                7,
                "action",
                "PRIVATE SENTINEL -> use: tile (-3,4) Stone -> nothing; holding nothing -> Stone",
                action=dict(type="use"),
                heldBefore="nothing",
                heldAfter="Stone",
            ),
            event(8, "action", "eat -> ate Gooseberry; food 1 -> 5/12", action=dict(type="eat")),
            event(
                9,
                "action",
                "use -> use: holding PRIVATE SENTINEL -> Stone",
                heldBefore="PRIVATE SENTINEL",
                heldAfter="Stone",
                action=dict(type="use"),
            ),
            event(
                10,
                "action",
                "use -> use: holding nothing -> Stone; PRIVATE SENTINEL",
                heldBefore="nothing",
                heldAfter="Stone",
                action=dict(type="use"),
            ),
            event(11, "birth", "PRIVATE SENTINEL"),
            event(101, "say", "PRIVATE SENTINEL"),
        )
        self.src = Source(self.d, RESOLVED)

    def test_fields_timestamps_privacy(self):
        f = self.src.frame()
        self.assertIs(f, self.src.read())
        self.assertEqual((f["startedAt"], f["now"], f["round"], f["phase"]), (5000, 120000, 101, "playing"))
        self.assertEqual(f["stats"], dict(totalBirths=2, totalDeaths=0, alive=2, maxGeneration=2, families=1))
        self.assertNotIn("PRIVATE SENTINEL", js(f))
        self.assertNotIn(RUN, js(f))
        self.assertNotIn("goal", js(f))
        self.assertEqual(f["lives"][0]["childLifeIds"], [PUBLIC + ":2"])
        self.assertEqual(f["lives"][1]["motherLifeId"], PUBLIC + ":1")
        self.assertEqual(f["lives"][1]["flower"]["label"], "pink tulip")
        mom, baby = f["players"]
        self.assertEqual((mom["food"], baby["food"]), (8, None))
        self.assertEqual((mom["moving"], mom["thinking"], mom["lastSaid"]), (True, True, "HI LIRA!"))
        self.assertEqual((baby["x"], baby["y"], mom["heldId"]), (-3, 4, -2))
        self.assertEqual(sorted(f["cells"]), [[-3, 4, 1, 5, 33], [-2, 4, 1, 5, 34], [-2, 6, 1, 2, 3]])
        self.assertEqual([x["seq"] for x in f["events"]], [1, 4, 7, 8, 9, 10, 11])
        self.assertEqual(f["events"][0]["data"]["heardBy"], ["a02"])
        self.assertEqual(
            f["events"][2]["text"], "use (-3, 4) -> use: tile (-3,4) Stone -> nothing; holding nothing -> Stone"
        )
        self.assertEqual(f["events"][3]["text"], "eat -> ate Gooseberry; food 1 -> 5/12")
        self.assertEqual(f["events"][4]["text"], "use")
        self.assertEqual(f["events"][5]["text"], "use")

    def test_updates_journal_and_terminal(self):
        self.src.frame()
        lines(
            self.book / "lives.journal.jsonl",
            dict(person(1), diedAt=120001, ageAtDeath=23.5, deathReason="killed_418"),
        )
        lines(self.events, dict(event(200, "death", "PRIVATE SENTINEL"), t=120001))
        lines(self.positions, dict(self.sample, t=120010, turn=102, players=[[2, -4, 8, 0.9, 34, 0]]))
        f = self.src.frame()
        self.assertEqual(f["stats"]["alive"], 1)
        self.assertEqual(f["stats"]["totalDeaths"], 1)
        self.assertEqual(f["players"][0]["held"], "Sharp Stone")
        self.assertEqual(f["events"][-1]["data"]["reason"], "killed_418")
        self.assertEqual(f["lives"][0]["status"], "dead")
        (self.d / "final.json").write_text(js(dict(self.status, phase="stopped", turn=103)))
        final = self.src.frame()
        self.assertEqual((final["phase"], final["round"]), ("stopped", 102))

    def test_tail_rotations_torn_write_and_limits(self):
        self.events.rename(self.direct / "events.jsonl.1")
        lines(self.direct / "events.20261229T181212Z.jsonl", dict(event(21, "say", "YES"), t=119998))
        lines(self.direct / "events.20261229T181212Z-2.jsonl", dict(event(22, "say", "NO"), t=119999))
        lines(self.events, event(23, "say", "OK"))
        with self.events.open("a") as f:
            f.write('{"torn":"' + "X" * 158000)
        self.assertEqual([r["seq"] for r in reverse_rows(self.direct, "events", 200000)][:4], [23, 22, 21, 101])
        self.assertEqual([e["seq"] for e in self.src.frame()["events"]][-3:], [21, 22, 23])
        self.events.unlink()
        lines(self.events, *(dict(event(i, "say", "OK"), t=119999) for i in range(100, 600)))
        lines(self.positions, dict(self.sample, t=120001, turn=102))
        self.assertEqual([e["seq"] for e in self.src.frame()["events"]], list(range(300, 600)))

    def test_loading_malformed_and_unverified_input_wait(self):
        for change in (
            dict(mock=True),
            dict(phase="loading"),
            dict(runId=RUN + "-wrong"),
            dict(checkpoint=dict(turn=101)),
        ):
            (self.d / "status.json").write_text(js(dict(self.status, **change)))
            self.assertIsNone(self.src.read())
        (self.d / "status.json").write_text(js(self.status))
        self.positions.write_text('{"t": 100')
        self.assertIsNone(self.src.read())
        self.positions.unlink()
        self.positions.symlink_to(self.events)
        self.assertIsNone(self.src.read())

    def test_stack_and_invalid_results(self):
        ctx = dict(heldBefore="Basket containing 3 Gooseberry", heldAfter="nothing")
        text = "drop -> drop: tile (1,-2) nothing -> Basket containing 3 Gooseberry; holding Basket containing 3 Gooseberry -> nothing"
        self.assertEqual(
            action_result("drop", text, ctx, self.src.labels), text.replace("drop ->", "drop (1, -2) ->")
        )
        self.assertIsNone(action_result("drop", text.replace("Gooseberry", "SECRET"), ctx, self.src.labels))
        self.assertIsNone(action_result("drop", text, dict(ctx, heldBefore="nothing"), self.src.labels))
        self.assertIsNone(action_result("drop", text + "\nSECRET", ctx, self.src.labels))
        self.assertIsNone(action_result("use", text, ctx, self.src.labels))

    def test_gesture(self):
        for name in EMOTES:
            e = event(
                1,
                "action",
                f'emote {name} -> you made the "{name}" emote; people near you see it',
                action={"type": "emote", "name": name, "private": "NOT PUBLIC"},
            )
            confirmed = public_event(e, {1: person(1)}, set())
            self.assertNotIn("NOT PUBLIC", str(confirmed))
            self.assertEqual(confirmed["data"]["emote"], name)
            e["text"] = "nothing happened"
            self.assertIsNone(public_event(e, {1: person(1)}, set()))


class TestObjects(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "logs/inventions.jsonl"
        self.path.parent.mkdir()
        self.objects = Objects(tmp.name, RUN, PUBLIC)
        self.row = dict(item="Sharp Stone", objectId=34, name="TEST LAGRO", t=1000, runId=RUN, lifeId=RUN + ":42")

    def add(self, **fields):
        with self.path.open("a") as f:
            print(json.dumps(dict(self.row, **fields)), file=f)

    def test_catalog(self):
        self.assertEqual(len(self.objects.names), 10810)
        self.assertEqual(self.objects.names["34"], "Sharp Stone")
        self.assertEqual(self.objects.names["1598"], "Iron Ore Pile")
        self.assertEqual(self.objects.names["3875"], "Pile of Letter Stock")

    def test_time_order_identity_and_cache(self):
        self.add(extra="unpublished text")
        self.add(item="Thread", objectId=58, t=1050)
        self.add(t=1100)
        self.assertEqual(self.objects.inventions({"now": 999}), [])
        a = self.objects.inventions(SimpleNamespace(now=1000))
        self.assertEqual(a, [dict(self.row, runId=PUBLIC, lifeId=PUBLIC + ":42")])
        a[0]["name"] = "MUTATION"
        b = self.objects.inventions({"now": 1100})
        self.assertEqual([x["item"] for x in b], ["Thread", "Sharp Stone"])
        self.assertEqual(b[-1]["name"], "TEST LAGRO")

    def test_missing_torn_and_appended(self):
        self.assertEqual(self.objects.inventions({"now": 1100}), [])
        self.path.write_bytes(b"broken\n" + json.dumps(self.row).encode())
        self.assertEqual(self.objects.inventions({"now": 1100}), [])
        with self.path.open("ab") as f:
            f.write(b"\n")
        self.assertEqual(len(self.objects.inventions({"now": 1100})), 1)
        self.assertEqual(self.objects.inventions({}), [])
        self.path.unlink()
        self.assertEqual(self.objects.inventions({"now": 1100}), [])

    def test_output_whitelist(self):
        self.add(t="1000")
        self.add(item="not a real item")
        self.add(runId="other")
        self.add(lifeId=RUN + ":42?secret")
        self.add(objectId=True)
        self.add(name="<script>private</script>", lifeId=None, secret="private")
        rows = self.objects.inventions({"now": 1100})
        self.assertEqual(rows, [dict(self.row, name=None, lifeId=None, runId=PUBLIC)])

    def test_newest_200(self):
        for i, (oid, name) in enumerate(list(self.objects.names.items())[:210]):
            self.add(item=name, objectId=int(oid), t=1000 + i)
        rows = self.objects.inventions({"now": 1210})
        self.assertEqual(len(rows), 200)
        self.assertEqual((rows[0]["t"], rows[-1]["t"]), (1209, 1010))
