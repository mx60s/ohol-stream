"""Synthetic inputs for the two supported on-disk formats."""
import gzip
import hashlib
import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from .ledger import main, snapshot
from .returns import estimate, sample
from .score import _eligible, score
from .test_ledger import make_run


def lines(records):
    return b"".join(json.dumps(row).encode() + b"\n" for row in records)


class RunFiles(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.runs = Path(tmp.name)
        self.root = self.runs / "trial"
        self.log = self.root / "logs/example-001"
        self.research = self.log.parent / "research"
        self.log.mkdir(parents=True)
        self.research.mkdir()
        meta, rows = make_run()
        self.final = dict(id="trial", phase="stopped", failed=False, stopReason="stop-request",
                          mock=False, eventsDir=str(self.log), runId=meta["runId"], model="example",
                          turn=6, now=60, alive=2, births=2, deaths=0, calls={"decision": 2})
        (self.log / "settings.json").write_text(json.dumps({"runId": meta["runId"]}))
        self.lives = [dict(row, runId=meta["runId"]) for row in rows if row["type"] == "life"]
        self.events = [row["event"] for row in rows if row["type"] == "worldEvent"]
        self.trace = [row for row in rows if row["type"] == "decision"]
        self.trace.append(dict(self.trace[0], t=60, round=6))  # host stopped during this turn
        self.llm = [
            dict(row, trace=True, promptTokens=100, completionTokens=10, finishReason="stop",
                 reply=row["content"], servedModel="example", requestedModel="example",
                 routeKind="control", request=dict(temperature=.8, tools=[], prompt="synthetic prompt"))
            for row in self.trace
        ]
        clock = [dict(turn=i, t=i*10) for i in range(1, 6)]
        (self.log / "positions.0001.jsonl").write_bytes(lines(clock[:2]))
        (self.log / "positions.jsonl").write_bytes(lines(clock[2:]))
        (self.research / "lives.journal.jsonl").touch()

    def read(self, **options):
        (self.root / "final.json").write_text(json.dumps(self.final))
        (self.research / "lives.snapshot.json").write_text(json.dumps(self.lives))
        for name, rows in (("events", self.events), ("trace-decisions", self.trace), ("llm", self.llm)):
            (self.log / (name + ".jsonl")).write_bytes(lines(rows))
        return score("trial", runs_dir=self.runs, **options)

    def test_stop_censors_and_trims_partial_turn(self):
        db = self.read()
        self.assertEqual(db["snapshot"]["round"], 5)
        self.assertEqual(db["snapshot"]["hostTurn"], 6)
        self.assertEqual(db["data"], [[2, 4, 40, 5.1, 100, 10]])
        self.assertEqual(db["death"], {})
        self.assertEqual(db["summary"]["censored"], 2)
        self.assertEqual(db["summary"]["childrenTo5"], 1)
        self.assertEqual(db["summary"]["occurrences"], {"Fire": 1})
        self.assertNotIn("synthetic prompt", repr(db))
        self.assertNotIn("<tool_call>", repr(db))

    def test_extinction_can_close_last_unlogged_turn(self):
        self.final.update(stopReason="extinction", deaths=2, alive=0)
        for life, age in zip(self.lives, (41, 6)):
            life.update(diedAt=60, ageAtDeath=age, lostAt=None)
            pid = life["playerId"]
            self.events.append(dict(kind="death", seq=10+pid, t=60, playerId=pid,
                                    agentId=life["agentId"], data=dict(playerId=pid, age=age)))
        db = self.read()
        self.assertEqual(db["snapshot"]["round"], 6)
        self.assertEqual(len(db["data"]), 2)
        self.assertEqual(db["death"], {1: 60, 2: 60})

    def test_credit_uses_world_events_and_respects_carried_state(self):
        success = self.read()
        self.llm[0]["request"]["tools"] = [{"function": {"name": "jump"}}]
        self.assertEqual(self.read()["cannotCraft"], {(2, 4)})
        self.llm[0]["request"]["tools"] = []
        self.events.pop()
        missing = self.read()
        self.assertFalse(missing["milestones"])
        xs = estimate({"first": success, "second": missing})
        self.assertEqual([x["adv"] for x in xs], [8.8, -8.8])
        self.assertEqual(sorted(x["credit"] for x in sample(xs, 10, 123)), [-5, 5])

    def test_require_clean_shutdown_and_correct_directory(self):
        original = self.final
        for changes, error in [({"phase": "stopping"}, "stopped"), ({"failed": True}, "stopped"),
                               ({"id": "other"}, "stopped"), ({"eventsDir": str(self.root)}, "directory"),
                               ({"model": "different"}, "route"), ({"calls": {"decision": 0}}, "decision log"),
                               ({"stopReason": "extinction"}, "extinction")]:
            self.final = original | changes
            with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, error):
                self.read()

    def test_mock_requires_opt_in(self):
        self.final["mock"] = True
        with self.assertRaisesRegex(ValueError, "mock"):
            self.read()
        self.assertTrue(self.read(allow_mock=True)["snapshot"]["mock"])

    def test_reject_wrong_route_or_incomplete_trace(self):
        row = self.llm[0]
        for changes, error in [({"routeKind": "other"}, "route"), ({"servedModel": "different"}, "route"),
                               ({"request": {"temperature": 1}}, "route"), ({"finishReason": "length"}, "trace"),
                               ({"promptTokens": True}, "metadata"), ({"reply": "changed"}, "trace")]:
            self.llm[0] = row | changes
            with self.subTest(changes=changes), self.assertRaisesRegex(ValueError, error):
                self.read()

    def test_require_both_logs_to_agree(self):
        row = self.llm.pop(0)
        with self.assertRaisesRegex(ValueError, "missing decision"):
            self.read()
        self.llm.extend([row, row])
        with self.assertRaisesRegex(ValueError, "duplicate decision"):
            self.read()

    def test_reject_unflushed_journal_and_truncated_clock(self):
        journal = self.research / "lives.journal.jsonl"
        journal.write_bytes(b"{}\n")
        with self.assertRaisesRegex(ValueError, "unflushed"):
            self.read()
        journal.write_bytes(b"")
        (self.log / "positions.jsonl").write_bytes(b'{"turn": 3}')
        with self.assertRaisesRegex(ValueError, "truncated"):
            self.read()

    def test_invalid_ids(self):
        for name in ("../trial", "trial/logs", "trial.1", ""):
            with self.assertRaisesRegex(ValueError, "pilot id"):
                score(name, runs_dir=self.runs)

    def test_only_in_life_and_completed_decisions(self):
        def included(t, turn=3, pid=7):
            row = dict(playerId=pid, round=turn, t=t)
            return _eligible(row, {7: 10, 9: 15}, {7: 20}, 4, 30)

        self.assertTrue(included(20))
        self.assertFalse(included(21))
        self.assertTrue(included(30, 4, 9))
        self.assertFalse(included(31, 4, 9))
        self.assertFalse(included(29, 5, 9))
        with self.assertRaisesRegex(ValueError, "before birth"):
            included(14, 2, 9)


class SnapshotFiles(unittest.TestCase):
    def test_summary_only_and_checksum(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            meta, rows = make_run()
            data = gzip.compress(lines(rows))
            meta["sha256"] = hashlib.sha256(data).hexdigest()
            (root / "thoughts.jsonl.gz").write_bytes(data)
            (root / "snapshot.json").write_text(json.dumps(meta))
            before = set(root.iterdir())
            with patch("sys.argv", ["ledger", tmp]), redirect_stdout(io.StringIO()) as output:
                main()
            report = json.loads(output.getvalue())
            self.assertEqual(set(report), {"snapshot", "summary"})
            self.assertEqual(report["summary"]["occurrences"], {"Fire": 1})
            self.assertEqual(set(root.iterdir()), before)
            (root / "thoughts.jsonl.gz").write_bytes(data + b"x")
            with self.assertRaisesRegex(ValueError, "hash mismatch"):
                snapshot(root)
