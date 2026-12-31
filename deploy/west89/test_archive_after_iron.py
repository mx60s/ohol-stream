"""Offline s009 → s010 → s011 checks. Never start a cloud job."""
import copy
import gzip
import json
import os
import pickle
import time
from types import SimpleNamespace
import unittest

import archive_after_iron as iron
import test_archive_after_clothing as existing


prior = iron.prior
f = existing.f


def next_lives(leg):
    idx, files = existing.successor(leg)
    person, body = f.life(4, [(4, 62000), (5, 63000), (6, f.CUTOFF[leg])])
    idx["agents"][-1] = person
    files["a04.1.bin"] = body
    idx["fileDigests"]["a04.1.bin"] = f.sha(body)
    idx.update(lastSeq=6, lastT=106)
    return existing.manifest(idx, files)


class TestIronArchive(unittest.TestCase):
    def setUp(self):
        self.fixture = a = existing.TestArchive()
        self.addCleanup(a.doCleanups)
        a.setUp()
        self.c = c = a.c
        self.old = prior.bind(c, c["s009:status"], a.old["agents.json"], c["clothing89:pause"], "s009-test")
        s = c["s010:status"]
        s.update(physical="s010", stopReason="budget-stop", headroomStop=True, halt="finished",
                 calls={"missingCost": 0}, transfer={"hydrated": {"files": 2561}})
        s["backup"]["bytes"] = 1234
        c["latest"] = s
        c["s010:job"] = iron.JOB
        pause = json.loads((iron.OUT / "pause.json").read_bytes())
        c["iron89:pause"] = self.pause = dict(pause, version=self.old["child"])
        # Run the current archive worker against a terminal NEXT save before
        # constructing the new preserver. s009 remains in its original sibling.
        a.execute(a.new)
        a.check_files(a.saved, a.old)
        a.check_files(a.folder, a.new)
        a.commits.clear()
        self.raw = a.new["agents.json"]
        self.job = "s010-test"
        release = dict(parent=self.old["child"], firstSlot=11, verified=True, cost=0, intent=self.pause,
                       job=iron.JOB, turn=s["turn"], final=iron.FINAL, roster=prior.sha(self.raw),
                       source=s["backup"]["sha"], receipt=prior.digest(s))
        release["version"] = prior.digest(release)
        c["handoff89:iron-v1"] = release
        self.pin = self.bind()
        self.saved = a.root / (".s010-" + self.pin["roster"])
        self.data = next_lives(11)
        self.follow(11)

    def bind(self):
        return iron.bind(self.c, self.old, self.c["s010:status"], self.raw, self.pause, self.job)

    def follow(self, leg):
        later = f.controls(leg)
        for i in range(11, leg + 1):
            slot = f"s{i:03d}:"
            for field in ("status", "claim"):
                self.c[slot + field] = later[slot + field]
        self.c["latest"] = later["latest"]
        for name in ("clothing-release", "early-clothing-release"):
            self.c["s011:" + name] = self.c["s010:" + name]
        self.c["s011:iron-release"] = self.pin["child"]

    def execute(self, data):
        a = self.fixture
        before = copy.deepcopy(self.c)
        feed = {f.G + "/" + name: raw for name, raw in data.items()}
        api = SimpleNamespace(Dict=SimpleNamespace(from_name=lambda _: self.c))
        volume = SimpleNamespace(commit=lambda: a.commits.append(1), reload=lambda: None)
        code = iron.source(self.old, self.pin)
        code = code.replace("Path('/published')", "Path(" + repr(str(a.root)) + ")")
        code = code.replace("except Exception as e:print(g,type(e).__name__,flush=True)", "except Exception:raise")
        worker = prior.build(code, api, volume, feed)
        permissions = os.umask(0o077)
        try:
            self.assertEqual(worker(int(time.time()) + 60, [f.G]), [f.G])
        finally:
            os.umask(permissions)
            self.assertEqual(before, self.c)

    def test_existing_worker_hash(self):
        receipt = iron.previous()
        self.assertEqual(receipt["worker"], iron.WORKER)
        self.assertEqual(receipt["pin"]["turn"], 61916)

    def test_staged_history_and_repeat(self):
        a = self.fixture
        self.assertEqual(self.bind(), self.pin)
        self.c["latest"] = self.c["s010:status"]
        self.execute(a.new)
        self.assertFalse(a.commits)
        self.follow(11)
        self.execute(self.data)
        self.execute(self.data)
        self.assertEqual(a.commits, [1])
        a.check_files(a.saved, a.old)
        a.check_files(self.saved, a.new)
        a.check_files(a.folder, self.data)

    def test_normal_deadline_and_terminal_stop(self):
        from unittest.mock import patch
        with patch.dict(f.CUTOFF, {12: 90000}):
            self.follow(12)
            self.c["s012:status"]["stopReason"] = "stop-request"
            self.c["latest"] = self.c["s012:status"]
            data = next_lives(12)
            self.execute(data)
            a = self.fixture
            a.check_files(a.saved, a.old)
            a.check_files(self.saved, a.new)
            a.check_files(a.folder, data)

    def test_mount_symlink_allowed(self):
        a = self.fixture
        link = a.root / "published"
        link.symlink_to(a.root, target_is_directory=True)
        a.root = link
        self.execute(self.data)
        a.check_files(a.folder, self.data)

    def test_reject_symlink_inside_mount(self):
        a = self.fixture
        moved = a.root / "moved"
        a.folder.rename(moved)
        a.folder.symlink_to(moved, target_is_directory=True)
        with self.assertRaises(AssertionError):
            self.execute(self.data)
        a.check_files(moved, a.new)
        self.assertFalse(a.commits)

    def test_reject_changed_or_missing_proof(self):
        for key, field, bad in (
            ("s009:status", "seam", 60000),
            ("s010:status", "seam", 61999),
            ("s010:status", "headroomStop", False),
            ("s010:status", "more", True),
            ("s010:status", "complete", False),
            ("s010:status", "stopReason", "deadline"),
            ("s010:status", "failed", True),
            ("s010:claim", "stamp", "b" * 64),
            ("s011:status", "seam", 69999),
            ("s011:claim", "stamp", "b" * 64),
            ("iron89:pause", "job", "other"),
            ("handoff89:iron-v1", "receipt", "b" * 64),
            ("s010:job", None, "other"),
            ("s011:clothing-release", None, None),
            ("s011:early-clothing-release", None, None),
            ("s011:iron-release", None, None),
        ):
            with self.subTest(key=key, field=field):
                original = self.c
                self.c = copy.deepcopy(original)
                if field is None:
                    self.c[key] = bad
                else:
                    self.c[key][field] = bad
                with self.assertRaises(AssertionError):
                    self.execute(self.data)
                self.c = original
                self.fixture.check_files(self.fixture.folder, self.fixture.new)
                self.assertFalse(self.fixture.commits)

    def test_reject_resealed_foreign_job(self):
        for key in ("turn", "receipt", "roster", "source", "final", "parent", "job"):
            with self.subTest(field=key):
                release = self.c["handoff89:iron-v1"]
                changed = dict(release)
                del changed["version"]
                changed[key] = "0" * 64
                changed["version"] = prior.digest(changed)
                self.c["handoff89:iron-v1"] = changed
                self.c["s011:iron-release"] = changed["version"]
                with self.assertRaises(AssertionError):
                    self.bind()
                self.c["handoff89:iron-v1"] = release

    def test_reject_changed_prior_detail_or_repeated_turn(self):
        for key in ("detail", "turn"):
            with self.subTest(key=key):
                data = copy.deepcopy(self.data)
                name = "a04.1.bin"
                life = json.loads(gzip.decompress(data[name]))
                if key == "detail":
                    life["details"]["5"]["trace"] = {"call": "changed"}
                else:
                    life["turns"][-1]["seq"] = 5
                data[name] = f.pack(life)
                roster = json.loads(data["agents.json"])
                roster["fileDigests"][name] = f.sha(data[name])
                data["agents.json"] = f.encode(roster)
                with self.assertRaises(AssertionError):
                    self.execute(data)
                self.fixture.check_files(self.fixture.folder, self.fixture.new)
                self.assertFalse(self.fixture.commits)

    def test_reject_changed_s010_head(self):
        (self.fixture.folder / "agents.json").write_bytes(self.raw + b" ")
        with self.assertRaises(AssertionError):
            self.execute(self.data)
        self.assertFalse(self.fixture.commits)

    def test_serialization(self):
        try:
            from modal._serialization import serialize
        except ModuleNotFoundError:
            self.skipTest("Modal SDK unavailable")
        fn = prior.build(iron.source(self.old, self.pin), None, None, None)
        loaded = pickle.loads(serialize(fn))
        self.assertEqual(loaded.__name__, "preserve")
        self.assertTrue({"modal", "public", "snapshots"} <= set(loaded.__globals__))


if __name__ == "__main__":
    unittest.main()
