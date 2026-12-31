"""Offline s006 → s009 → s010+ preservation including exact old details."""
import copy
import gzip
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import time
from types import SimpleNamespace
import unittest

import archive_after_clothing as patch


def fixtures():
    file = patch.SOURCE.with_name("verify.py")
    assert patch.sha(file.read_bytes()) == "0dbc47ecef2c04fccca75f2fa30b5d528bd9210e70194ec487fb7d03d167a778"
    spec = importlib.util.spec_from_file_location("old_test", file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.CUTOFF.update({7:46366, 8:60448, 9:62000, 11:80000})
    module.RECOVERY = patch.STAMP
    return module


f = fixtures()


def successor(n):
    idx, files = f.snapshot(n)
    person, body = f.life(4, [(4, 62000), (5, 63000)])
    idx["agents"][-1] = person
    files["a04.1.bin"] = body
    idx["fileDigests"]["a04.1.bin"] = f.sha(body)
    idx.update(lastSeq=5, lastT=105)
    return idx, files


def manifest(idx, data):
    return dict(data, **{"agents.json": f.encode(idx)})


class TestArchive(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.folder = self.root / f.G
        self.folder.mkdir()
        self.c = f.controls(10)
        self.c["clothing89:pause"] = json.loads((patch.OUT / "pause.json").read_bytes())
        self.c["s009:job"] = patch.JOB
        self.c["handoff89:clothing-v1"] = json.loads((patch.OUT / "rolled.json").read_bytes())["release"]
        s = self.c["s009:status"]
        s.update(physical="s009", complete=True, more=False, stopReason="budget-stop",
                 headroomStop=True, halt="finished", calls={"missingCost": 0})
        s["backup"]["bytes"] = 100
        self.old = manifest(*f.snapshot(9))
        claim = self.c.pop('s010:claim')
        self.pin = patch.bind(self.c, s, self.old["agents.json"], self.c["clothing89:pause"], "test-job")
        self.c['s010:claim'] = claim
        child = dict(parent=patch.CLOTHING, firstSlot=10, verified=True, cost=0,
                     roster=self.pin["roster"], turn=self.pin["turn"],
                     intent=self.pin["intent"], receipt=self.pin["receipt"], source=self.pin["source"])
        child["version"] = patch.digest(child)
        self.c["handoff89:early-clothing-v1"] = child
        self.c["s010:early-clothing-release"] = child["version"]
        self.c["s010:clothing-release"] = patch.CLOTHING
        self.saved = self.root / (".s009-" + self.pin["roster"])
        self.commits = []
        self.new = manifest(*successor(10))
        self.install(self.old)

    def install(self, files):
        for name, data in files.items():
            (self.folder / name).write_bytes(data)

    def execute(self, data, original=False):
        control = copy.deepcopy(self.c)
        feed = {f.G + "/" + name: body for name, body in data.items()}
        api = SimpleNamespace(Dict=SimpleNamespace(from_name=lambda _: self.c))
        volume = SimpleNamespace(commit=lambda: self.commits.append(1), reload=lambda: None)
        if original:
            code = patch.SOURCE.read_text()
            code = code[code.index("def preserve("):code.index("if __name__=='__main__':")]
        else:
            code = patch.source(self.pin)
        code = code.replace("Path('/published')", "Path(" + repr(str(self.root)) + ")")
        code = code.replace("except Exception as e:print(g,type(e).__name__,flush=True)", "except Exception:raise")
        worker = patch.build(code, api, volume, feed)
        before = os.umask(0o077)
        try:
            self.assertEqual(worker(int(time.time()) + 60, [f.G]), [f.G])
        finally:
            os.umask(before)
            self.assertEqual(self.c, control)

    def check_files(self, path, data):
        self.assertEqual({p.name: p.read_bytes() for p in path.iterdir()}, data)

    def test_modal_mount_link_is_allowed(self):
        link = self.root / "published"
        link.symlink_to(self.root, target_is_directory=True)
        self.root = link
        self.execute(self.new)
        self.check_files(self.folder, self.new)
        self.check_files(self.saved, self.old)

    def test_redirected_game_folder_is_refused(self):
        target = self.root / "other"
        self.folder.rename(target)
        self.folder.symlink_to(target, target_is_directory=True)
        with self.assertRaises(AssertionError):
            self.execute(self.new)
        self.check_files(target, self.old)
        self.assertFalse(self.commits)

    def test_complete_chain_and_idempotence(self):
        for item in self.folder.iterdir():
            item.unlink()
        self.install(manifest(*f.snapshot(6)))
        terminal = self.c["latest"]
        self.c["latest"] = self.c["s009:status"]
        self.execute(self.old, original=True)
        self.execute(self.old)
        self.check_files(self.folder, self.old)
        self.c["latest"] = terminal
        self.execute(self.new)
        self.check_files(self.saved, self.old)
        self.check_files(self.folder, self.new)
        self.execute(self.new)
        self.assertEqual(len(self.commits), 2)

    def test_later_deadline_chain(self):
        later = f.controls(11)
        for key in ("latest", "s010:status", "s011:status", "s011:claim"):
            self.c[key] = later[key]
        self.execute(manifest(*successor(11)))
        self.check_files(self.saved, self.old)

    def test_unchanged_s009_metadata_required(self):
        for key, field, change in (
            ("s009:status", "headroomStop", False),
            ("s009:status", "more", True),
            ("s009:status", "stopReason", "deadline"),
            ("s009:status", "halt", "other"),
            ("s009:status", "complete", False),
            ("s009:status", "alive", 2),
            ("s009:status", "seam", 60000),
            ("s006:status", "turn", 30000),
            ("s008:status", "complete", True),
            ("s008:status", "stopReason", "budget-stop"),
            ("s010:status", "seam", 62001),
            ("s010:claim", "stamp", "0"*64),
            ("clothing89:pause", "job", "different"),
            ("handoff89:early-clothing-v1", "source", "a"*64),
        ):
            with self.subTest(key=key, field=field):
                original = copy.deepcopy(self.c)
                self.c[key][field] = change
                with self.assertRaises(AssertionError):
                    self.execute(self.new)
                self.c = original
                self.check_files(self.folder, self.old)
        self.assertFalse(self.commits)

    def test_bind_after_successor_begins(self):
        self.pin = patch.bind(self.c, self.c["s009:status"], self.old["agents.json"],
                              self.c["clothing89:pause"], "test-job")
        self.assertEqual(self.pin["child"], self.c["s010:early-clothing-release"])
        self.execute(self.new)
        self.check_files(self.saved, self.old)

    def test_reject_resealed_wrong_source(self):
        child = self.c["handoff89:early-clothing-v1"]
        child.pop("version")
        child["source"] = "a"*64
        child["version"] = patch.digest(child)
        self.c["s010:early-clothing-release"] = child["version"]
        with self.assertRaises(AssertionError):
            self.execute(self.new)

    def test_reject_missing_receipt(self):
        self.c.pop("s010:early-clothing-release")
        with self.assertRaises(AssertionError):
            self.execute(self.new)

    def test_reject_changed_old_note_or_gap(self):
        for detail in (True, False):
            with self.subTest(detail=detail):
                idx, files = successor(10)
                life = json.loads(gzip.decompress(files["a04.1.bin"]))
                if detail:
                    life["details"]["4"]["trace"]["actionNote"] = "Rewritten"
                else:
                    life["turns"][1]["seq"] = 4
                files["a04.1.bin"] = f.pack(life)
                idx["fileDigests"]["a04.1.bin"] = f.sha(files["a04.1.bin"])
                with self.assertRaises(AssertionError):
                    self.execute(manifest(idx, files))
                self.check_files(self.folder, self.old)
                self.assertFalse(self.commits)

    def test_reject_changed_s009_roster(self):
        (self.folder / "agents.json").write_bytes(self.old["agents.json"] + b" ")
        with self.assertRaises(AssertionError):
            self.execute(self.new)
        self.assertFalse(self.commits)

    def test_reject_collision(self):
        self.saved.mkdir()
        (self.saved / "a01.1.bin").write_bytes(b"other")
        with self.assertRaises(AssertionError):
            self.execute(self.new)
        self.check_files(self.folder, self.old)
        self.assertFalse(self.commits)

    def test_offline_serialization(self):
        try:
            from modal._serialization import serialize
        except ModuleNotFoundError:
            self.skipTest("Modal SDK unavailable")
        import pickle
        fn = patch.build(patch.source(self.pin), None, None, None)
        restored = pickle.loads(serialize(fn))
        self.assertEqual(restored.__name__, "preserve")
        self.assertTrue({"modal", "public", "snapshots"} <= set(restored.__globals__))


if __name__ == "__main__":
    unittest.main()
