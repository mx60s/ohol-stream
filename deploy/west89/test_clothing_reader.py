"""Run offline with WEST89_ROOT pointing at the directory holding checkpoint89/."""

import base64
import gzip
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

if __package__:
    from .clothing_reader import overrides
else:
    from clothing_reader import overrides

GAME = "v38-89-west"
ROOT = Path(os.environ.get(
    "WEST89_ROOT", Path.home() / "Documents/Codex/2026-12-15/he/work/west89"
)).resolve()
STATUS = "Hands: empty. Food: 3 of 9. Weather: cool."
OBSERVATION = "Wearing (slot and item): 2 Rabbit Fur Shoe, 3 Rabbit Fur Shoe.\n" + STATUS


def load_python(data, name):
    module = {}
    exec(compile(data, name, "exec"), module)
    return module


class ClothingReader(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        files = overrides(ROOT)
        cls.projection = load_python(files["/opt/reader/projection.py"], "projection.py")
        cls.screen = load_python(files["/opt/screen/source89.py"], "source89.py")
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.public = Path(temp.name).resolve() / "public.mjs"
        cls.public.write_bytes(files["/opt/reader/public.mjs"])
        reader = ROOT / "incident89/handoff/app/reader/export/teacher-phone-reader.mjs"
        shutil.copyfile(reader, cls.public.with_name(reader.name))

    def call(self, name, args):
        envelope = dict(name=name, arguments=json.dumps(args))
        return self.projection["call"]({
            "toolCalls": [dict(type="function", function=envelope)],
            "finishReason": "tool_calls", "canonicalReply": "present",
        })

    def render(self, calls, *, success=True):
        # Exercise the actual JS serializer and pinned TurnLog, without any live logs.
        run = "pilot-" + GAME
        person = dict(agentId="a01", lifeIndex=1, playerId=2)
        rows = [dict(person, type="life", lifeId=run + ":2", name="MAY HILL",
                     generation=1, bornAt=1, lineageId=run + ":2")]
        for i, call in enumerate(calls, 1):
            rows.append(dict(person, type="decision", age=18, t=i+1, round=i,
                             trace={}, observation=OBSERVATION, limited=False,
                             finishReason="tool_calls", native=call))
        manifest = dict(mode="relay", phase="started", fixture=False, held=[],
                        counts=dict(calls=len(calls)), round=len(calls))
        header = dict(ledger=dict(runId=run), manifest=manifest, rowCount=len(rows))
        process = subprocess.run(
            ["node", str(self.public), GAME], input=json.dumps(header) + "\n" + json.dumps(rows) + "\n",
            capture_output=True, text=True, timeout=20,
        )
        if not success:
            self.assertNotEqual(process.returncode, 0)
            self.assertEqual(process.stdout, "")
            return
        self.assertEqual(process.returncode, 0, process.stderr)
        report, *files = map(json.loads, process.stdout.splitlines())
        self.assertEqual(report["calls"], len(calls))
        return json.loads(gzip.decompress(base64.b64decode(dict(files)["a01.1.bin"])))

    def test_round_trip_with_slot_zero_and_backpack(self):
        calls = [self.call("wear", {})] + [self.call("undress", {"slot": i}) for i in range(6)]
        data = self.render(calls)
        for i, call in enumerate(calls):
            detail = data["details"][str(i)]["trace"]
            self.assertEqual(detail["told"], OBSERVATION)
            self.assertEqual(detail["call"], {
                "name": "undress" if i else "wear", "args": {"slot": i-1} if i else {}
            })
            self.assertFalse(call["hidden"])

    def test_bad_arguments_are_withheld_without_stopping_publication(self):
        malformed = [self.call("undress", {"slot": x}) for x in
                     (-1, 6, 2.1, True, None, "3", ["secret"], {"text": "secret"})]
        malformed.extend([
            self.call("undress", {}), self.call("undress", {"slot": 2, "thought": "secret"}),
            self.call("wear", {"slot": 0}), self.call("wear", {"text": "secret"}),
        ])
        for call in malformed:
            self.assertTrue(call["hidden"])
            self.assertEqual(call["arguments"], {})
        data = self.render(malformed + [self.call("look", {})])
        self.assertNotIn("secret", json.dumps(data))
        for i in range(len(malformed)):
            self.assertTrue(data["details"][str(i)]["trace"]["call"]["argumentsWithheld"])
        self.assertEqual(data["turns"][-1]["action"], "look")

    def test_serializer_rechecks_scope_and_type(self):
        for name, args in [("look", {"slot": 2}), ("wear", {"text": "bad"}),
                           ("undress", {"slot": -1}), ("undress", {"slot": "1"}),
                           ("undress", {"slot": 2, "person": "OTHER"})]:
            with self.subTest(name=name, args=args):
                self.render([dict(name=name, arguments=args, hidden=False)], success=False)

    def test_privacy_and_unknown_arguments(self):
        self.assertEqual(self.projection["visible"](OBSERVATION), (OBSERVATION, False))
        self.assertEqual(self.projection["visible"](OBSERVATION, "recall"), (STATUS, True))
        with self.assertRaises(AssertionError):
            self.call("unrecognized", {})
        self.assertEqual(self.call("go", {"x": 2, "y": 3, "slot": 1}),
                         dict(name="go", arguments={"x": 2, "y": 3}, hidden=True))
        self.assertTrue(self.call("use_on_person", {"person": "MAY", "slot": 1})["hidden"])

    def test_spectator_never_exposes_clothing_arguments(self):
        for name in ["wear", "undress"]:
            row = dict(kind="action", playerId=2, agentId="a01", seq=1, t=2, text="secret",
                       data=dict(action=dict(type=name, slot=4, text="secret")))
            event = self.screen["public_event"](row, {2: dict(agentId="a01", name="MAY")}, set())
            self.assertEqual(event["text"], name)
            self.assertEqual(event["data"], dict(playerId=2, command=name))

    def test_changed_parent_is_not_accepted(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "checkpoint89/reader/projection.py"
            path.parent.mkdir(parents=True)
            path.write_bytes(b"unreviewed edits")
            with self.assertRaises(ValueError):
                overrides(Path(temp))


if __name__ == "__main__":
    unittest.main()
