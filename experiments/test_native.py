"""Two fresh names must reproduce the same inputs on the native server."""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

from config import BASE, BUILD, ROOT, read, sha


def inputs(folder):
    final = read(folder / "final.json")
    log = Path(final["eventsDir"])

    def lines(path):
        return map(json.loads, path.read_text().splitlines())

    births = [row["data"] for row in lines(log / "events.jsonl") if row["kind"] == "birth"]
    traits = [{k: row[k] for k in ("playerId", "seed", "g", "e", "p")} for row in lines(log / "genomes.jsonl")]
    requests = sorted((r["kind"], r["systemSha"]) for r in lines(folder / "receipts.jsonl"))
    return births, traits, requests


@unittest.skipUnless((BUILD / "loopback.sha256").exists(), "Run ./ohol setup for native rehearsals")
class NativeTests(unittest.TestCase):
    def test_repeat(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            env = dict(BASE, HOME=str(root), OHOL_RUNS=str(root))

            def run(*args):
                result = subprocess.run(["./ohol", *args], env=env, cwd=ROOT, text=True, capture_output=True, timeout=150)
                self.assertEqual(result.returncode, 0, result.stderr)
                return result.stdout

            plan = json.loads(run("plan", "first", "--json"))
            overlay = root / "settings.json"
            overlay.write_text('{"game":{"population":24}}')
            argv = ["run", "first", "--config", str(overlay), "--expect", plan["sha256"]]
            run(*argv)
            launch = json.loads(run("show", "first", "--args"))
            self.assertEqual(launch["argv"], argv)
            self.assertEqual(launch["config"]["sha256"], sha(overlay.read_bytes()))
            self.assertEqual(launch["config"]["values"], read(overlay))
            run("run", "second", "--from", "first")
            self.assertIn("No differences", run("diff", "first", "second"))
            previous = json.loads(run("show", "second", "--args"))["previous"]
            self.assertEqual(previous, {"name": "first", "inherited": True, "sha256": plan["sha256"]})
            self.assertEqual(json.loads(run("settings", "--run", "first", "--json")), plan["settings"])
            for name in ("first", "second"):
                final = read(root / name / "final.json")
                self.assertEqual(final["stopReason"], "mock-complete")
                self.assertEqual(final["lastCheckpoint"], 10)
                self.assertEqual(final["costUsd"], 0)
                folder = root / name
                checkpoint = folder / "checkpoints" / final["runId"] / "round-00000010" / "manifest.json"
                entries = {e["name"]: e["sha256"] for e in read(checkpoint)["entries"]}
                for f in ("launch.json", "resolved.json"):
                    self.assertEqual(entries["checkpoint/" + f], sha((folder / f).read_bytes()))
            a, b = inputs(root / "first"), inputs(root / "second")
            self.assertEqual((len(a[0]), len(a[1]), len(a[2])), (3, 3, 31))
            self.assertEqual(a, b)
