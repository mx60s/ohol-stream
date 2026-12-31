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
            parent = root / "first"
            old = read(parent / "final.json")
            before = {k: sha(k.read_bytes()) for k in parent.rglob("*") if k.is_file() and "catalog" not in k.parts}
            def reject(message, *argv):
                result = subprocess.run(["./ohol", *argv], env=env, cwd=ROOT, text=True, capture_output=True, timeout=20)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(message, result.stderr)

            self.assertIn("saved turns 1–10", run("checkpoints", "first"))
            self.assertEqual(plan["env"]["TRACE_CLOTHING"], "1")
            self.assertEqual(plan["effective"]["config"]["checkpointInterval"], 1)
            args = ["resume", "first", "restarted", "--turn", "7", "--rounds", "2", "--set", "durationSeconds=86400"]
            branch = json.loads(run(*args, "--plan", "--json"))
            self.assertEqual(branch["mockRounds"], 9)
            self.assertEqual(branch["resume"]["round"], 7)
            self.assertEqual(branch["resume"]["planSha256"], plan["sha256"])
            legacy = json.loads(run(*[a if a != "--turn" else "--checkpoint" for a in args], "--plan", "--json"))
            self.assertEqual(legacy["sha256"], branch["sha256"])
            run(*args, "--expect", branch["sha256"])
            child = root / "restarted"
            final = read(child / "final.json")
            self.assertEqual(final["lastCheckpoint"], 9)
            self.assertEqual(final["runId"], old["runId"])
            self.assertEqual((final["births"], final["alive"], final["costUsd"]), (3, 3, 0))
            self.assertAlmostEqual(final["gameTime"], branch["resume"]["gameTime"] + 4.8, places=4)
            self.assertEqual(sorted(read(child / "reconnected.json")["players"]), [2, 3, 4])
            positions = (Path(final["eventsDir"]) / "positions.jsonl").read_text().splitlines()
            self.assertEqual([json.loads(row)["turn"] for row in positions], [8, 9])
            self.assertEqual({k: sha(k.read_bytes()) for k in before}, before)
            self.assertEqual(run("checkpoints", "restarted").splitlines(),
                             ["restarted · saved turns 8–9", "first · saved turns 1–7"])
            newest = json.loads(run("resume", "restarted", "third", "--plan", "--json"))
            self.assertEqual(newest["resume"]["round"], 9)
            self.assertEqual(newest["durationSeconds"], 0)
            earlier = json.loads(run("resume", "restarted", "third", "--turn", "1", "--plan", "--json"))
            self.assertEqual((earlier["resume"]["name"], earlier["resume"]["round"]), ("first", 1))
            reject("not saved", "resume", "restarted", "third", "--turn", "10")
            reject("starting at 1", "resume", "first", "third", "--turn", "0")
            reject("already exists", "resume", "first", "restarted", "--turn", "2")
            corrupt = child / "checkpoints" / final["runId"] / "round-00000009" / "manifest.sha256"
            corrupt.chmod(0o600)
            corrupt.write_text("0"*64)
            reject("checksum", "resume", "restarted", "third")
            self.assertFalse((root / "third").exists())
