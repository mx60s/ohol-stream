"""Two fresh names must reproduce the same inputs on the native server."""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

from config import BASE, BUILD, ROOT, read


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
            run("run", "first", "--expect", plan["sha256"])
            run("run", "second", "--from", "first")
            self.assertIn("No differences", run("diff", "first", "second"))
            for name in ("first", "second"):
                final = read(root / name / "final.json")
                self.assertEqual(final["stopReason"], "mock-complete")
                self.assertEqual(final["lastCheckpoint"], 10)
                self.assertEqual(final["costUsd"], 0)
            a, b = inputs(root / "first"), inputs(root / "second")
            self.assertEqual((len(a[0]), len(a[1]), len(a[2])), (3, 3, 31))
            self.assertEqual(a, b)
