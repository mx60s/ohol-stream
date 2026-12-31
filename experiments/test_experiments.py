import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import cli
import records
from config import HERE, digest, environment, merge, read, sha, validate


def defaults():
    return read(HERE / "defaults.json")


class ExperimentTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.enterContext(patch.object(records, "RUNS", self.root))

    def plan(self, *args):
        log = io.StringIO()
        with contextlib.redirect_stdout(log):
            result, _ = cli.configure(cli.parser().parse_args(["plan", *args]))
        return result, log.getvalue()

    def test_every_setting_is_documented_and_exportable(self):
        self.assertEqual(set(dict(records.flatten(defaults()))), set(read(HERE / "fields.json")))
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            cli.execute(cli.parser().parse_args(["settings", "game.wildFoodSeconds", "--json"]))
        self.assertEqual(json.loads(output.getvalue()), {"game": {"wildFoodSeconds": defaults()["game"]["wildFoodSeconds"]}})
        with self.assertRaisesRegex(ValueError, "Unknown setting"):
            cli.execute(cli.parser().parse_args(["settings", "player.typo"]))
        self.assertNotIn("OHOL_SETTING_maxPlayers", environment(defaults(), "test"))
        cfg = merge(defaults(), {"game": {"population": 70}})
        self.assertEqual(environment(cfg, "test")["OHOL_SETTING_maxPlayers"], "70")

    def test_pin_west_defaults_and_ignore_shell_settings(self):
        with patch.dict(os.environ, LLM_MODEL="wrong", AGENT_COUNT="99", OPENROUTER_API_KEY="dummy-credential"):
            p, _ = self.plan("west", "--paid", "--json")
        self.assertNotIn("dummy-credential", json.dumps(p))
        self.assertEqual(p["effective"]["config"]["agentCount"], 24)
        self.assertEqual(p["env"]["LLM_MODEL"], "deepseek/deepseek-v4.1-flash-1214")
        self.assertEqual(p["route"]["provider"], "wafer/us")
        self.assertEqual(p["stream"]["director"], "jev")
        self.assertEqual(p["stream"]["narratorIntervalMs"], 0)
        self.assertEqual(p["env"]["OHOL_STEERING"], "0")
        self.assertEqual(p["native"]["patches"], "8b8dc498536284a21cc16bd6806a5c602f024066164e052406bff3cafd48d8bd")
        self.assertEqual(sha(p["prompts"]["think"].encode()), "67f912268790a6283dc53ed500d00ba7e3818606318d9a7f29ab88e56b9e9e04")
        self.assertEqual(p["env"]["TRACE_CLOTHING"], "1")
        self.assertEqual(sha(p["prompts"]["decision"].encode()), "25c75635cb0193c6112f6eb7f77f518d314fecdc63eb10623840bc47c37abd28")
        for tool in ('"wear"', '"undress"'):
            self.assertIn(tool, p["prompts"]["decision"])
            self.assertNotIn(tool, p["prompts"]["stages"]["infant"])
            self.assertNotIn(tool, p["prompts"]["stages"]["carried"])
        self.assertIn('"jump"', p["prompts"]["stages"]["infant"])
        self.assertNotIn('"pick_up_baby"', p["prompts"]["stages"]["child"])
        self.assertIn("thought", p["prompts"]["thinkSuffix"])

    def test_named_plans_inherit_and_guard_overrides(self):
        p, _ = self.plan("a", "--model", "example/test", "--set", "budgetUsd=1", "--set", "player.clothing=false")
        self.assertEqual(sha(p["prompts"]["decision"].encode()), "411616bb36363891c065fa001b24ba6a521f8cd58c909434c948407917ec49c0")
        self.assertEqual(p["stream"]["director"], "heuristic")
        self.assertEqual(p["env"]["MEMORY_PERIOD_MODEL"], "example/test")
        folder = records.folder("a")
        folder.mkdir()
        records.write(folder / "resolved.json", p)
        records.write(folder / "final.json", {"failed": False})
        same, log = self.plan("b", "--from", "a")
        self.assertIn("No differences", log)
        self.assertEqual(same["env"]["TRACE_CLOTHING"], "0")
        self.assertEqual(same["prompts"], p["prompts"])
        self.plan("b", "--from", "a", "--expect", same["sha256"])
        with self.assertRaisesRegex(ValueError, "Plan changed"):
            self.plan("b", "--from", "a", "--set", "budgetUsd=1.5", "--expect", same["sha256"])
        other, log = self.plan("c", "--from", "a", "--set", "player.clothing=true")
        self.assertIn("prompts.decision", log)
        self.assertIn('"undress"', other["prompts"]["decision"])
        self.assertEqual(p["prompts"]["think"], other["prompts"]["think"])

    def test_settings_are_typed_and_checked(self):
        for obj in [{"typo": 1}, {"player": {"roles": 1}}, {"stream": {"port": 1}}, {"personality": {"gain": 0.5}},
                    {"game": {"founders": ["1,1", "01,1", "2,1"]}}, {"budgetUsd": -1}, {"durationSeconds": -1}]:
            with self.subTest(obj=obj), self.assertRaises(ValueError):
                validate(merge(defaults(), obj))
        c = merge(defaults(), read(HERE / "qwen.json"))
        merge(c, {"personality": {"gain": 0}})
        validate(merge(c, {"personality": {"gain": .5}}))
        with self.assertRaises(ValueError):
            validate(merge(c, {"route": {"provider": "unknown"}}))

    def test_archives_are_private_and_checksummed(self):
        for name in ("", "..", "self/other", "UPPER"):
            with self.assertRaises(ValueError):
                records.folder(name)
        where = records.folder("one")
        where.mkdir()
        p = dict(schema=1, name="one")
        records.write(where / "resolved.json", dict(p, sha256=digest(p)))
        with self.assertRaises(ValueError):
            records.archive("one")
        records.write(where / "final.json", {"failed": False})
        records.write(where / "launch.json", {"planSha256": digest(p)})
        records.write(where / "private.json", {"private": True})
        (where / "logs").mkdir()
        (where / "logs" / "link").symlink_to(where / "private.json")
        (where / "logs" / "events.jsonl").write_text("{}\n")
        with contextlib.redirect_stdout(io.StringIO()):
            records.archive("one")
        bundle = self.root / "one.tar.gz"
        self.assertEqual(hashlib.sha256(bundle.read_bytes()).hexdigest(), (self.root / "one.tar.gz.sha256").read_text().split()[0])
        with tarfile.open(bundle) as archive:
            self.assertEqual(set(archive.getnames()), {"one/final.json", "one/launch.json", "one/resolved.json", "one/logs", "one/logs/events.jsonl"})
        with self.assertRaises(FileExistsError):
            records.archive("one")
        (where / "resolved.json").write_text('{"schema":1,"sha256":"bad"}')
        with self.assertRaisesRegex(ValueError, "checksum"):
            records.record("one")

    def test_handshake_failure_closes_record(self):
        plan = {"name": "test", "native": {"binary": "sample"}, "sha256": "example"}
        args = cli.parser().parse_args(["run", "test"])
        args.argv, args.overlay = ["run", "test"], None
        with patch.object(cli, "configure", return_value=(plan, None)), patch.object(cli, "play", side_effect=ValueError), \
                contextlib.redirect_stderr(io.StringIO()), self.assertRaises(ValueError):
            cli.start(args)
        self.assertEqual(read(self.root / "test/launch.json")["argv"], args.argv)
        self.assertEqual(read(self.root / "test/final.json")["stopReason"], "launch-failed")
        self.assertFalse(cli.completed(plan))

    def test_ask_only_for_unspecified_limits_and_save_answers(self):
        args = cli.parser().parse_args(["run", "--paid"])
        with patch("sys.stdin.isatty", return_value=True), patch("builtins.input", side_effect=["pilot", "2h", "$2.50"]), \
                contextlib.redirect_stdout(io.StringIO()):
            plan, _ = cli.configure(args)
        self.assertEqual(args.answers, dict(name="pilot", durationSeconds=7200, budgetUsd=2.5))
        self.assertEqual(plan["name"], "pilot")
        self.assertEqual(plan["durationSeconds"], 7200)
        self.assertEqual(plan["effective"]["config"]["maxCostUsd"], 2.5)
        self.assertEqual(plan["env"]["MAX_TOTAL_COST_USD"], "2.5")
        with patch("sys.stdin.isatty", return_value=True), patch("builtins.input", side_effect=["", ""]), \
                contextlib.redirect_stdout(io.StringIO()):
            plan, _ = cli.configure(cli.parser().parse_args(["run", "off", "--paid"]))
        self.assertEqual(plan["durationSeconds"], 0)
        self.assertEqual(plan["effective"]["config"]["maxCostUsd"], 0)
        self.assertEqual(plan["effective"]["config"]["maxTotalCostUsd"], 0)
        with patch("sys.stdin.isatty", return_value=True), patch("builtins.input", side_effect=AssertionError), \
                contextlib.redirect_stdout(io.StringIO()):
            self.plan("no-input", "--paid")
            cli.configure(cli.parser().parse_args(["run", "off", "--paid", "--expect", plan["sha256"]]))
            cli.configure(cli.parser().parse_args(["run", "on", "--paid", "--set", "durationSeconds=86400",
                                                   "--set", "budgetUsd=150"]))
            cli.configure(cli.parser().parse_args(["run", "trial", "--json"]))

    def test_paid_cancel_leaves_nothing(self):
        args = cli.parser().parse_args(["run", "cancel", "--paid"])
        plan = {"native": {"binary": "ok"}, "source": {"dirty": False}, "route": {"kind": "openrouter"}}
        with patch.object(cli, "configure", return_value=(plan, None)), patch("sys.stdin.isatty", return_value=True), \
                patch.dict(os.environ, OPENROUTER_API_KEY="mock"), patch("builtins.input", return_value=""), \
                self.assertRaisesRegex(ValueError, "Cancelled"):
            cli.start(args)
        self.assertFalse(records.folder("cancel").exists())

    def test_reserve_private_directories_and_paid_storage(self):
        from config import ROOT
        with patch.object(records, "RUNS", ROOT / "viewer/public/storage"), self.assertRaisesRegex(ValueError, "public"):
            records.folder("example")
        config = dict(profile="test", environment="main", runs="main-copy", backups="second-copy")
        records.write(self.root / ".modal.json", config)
        with patch.object(cli.storage, "transfer", side_effect=AssertionError):
            self.assertEqual(self.plan("provider", "--paid")[0]["storage"], config)
            self.assertNotIn("storage", self.plan("local")[0])
            self.assertEqual(self.plan("cloud", "--backup")[0]["storage"], config)
            with self.assertRaisesRegex(ValueError, "GPU"):
                self.plan("qwen", "--paid", "--config", str(HERE / "qwen.json"), "--set", "budgetUsd=5")

    def test_cloud_launch_records_failure_before_final_sync(self):
        args = cli.parser().parse_args(["run", "broken", "--backup"])
        args.argv, args.overlay = ["run", "broken", "--backup"], None
        plan = {"native": {"binary": "sample"}, "sha256": "example", "storage": {"runs":"a","backups":"b"}}
        snapshots = []

        def transfer(config, command, *params):
            if command == "list":
                return [[], []]
            final = params[0] / "final.json"
            snapshots.append(read(final)["stopReason"] if final.exists() else None)
            return [dict(lastCheckpoint=0), dict(lastCheckpoint=0)]

        with patch.object(cli, "configure", return_value=(plan, None)), patch.object(cli, "play", side_effect=ValueError), \
                patch.object(cli.storage, "both", side_effect=transfer), contextlib.redirect_stderr(io.StringIO()), \
                self.assertRaises(ValueError):
            cli.start(args)
        self.assertEqual(snapshots, [None, "launch-failed"])
        self.assertEqual(read(self.root / "broken/backup.json")["copies"]["backups"]["lastCheckpoint"], 0)

    def test_resume_source_drift_requires_review(self):
        args = cli.parser().parse_args(["resume", "parent", "child"])
        parent = {"source": {"sha256": "old"}}
        plan = {"source": {"sha256": "new"}, "resume": {"name": "parent"}}
        with patch.object(cli, "configure", return_value=(plan, parent)), self.assertRaisesRegex(ValueError, "--expect"):
            cli.start(args)
        self.assertFalse(records.folder("child").exists())
