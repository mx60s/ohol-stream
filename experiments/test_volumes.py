"""Exercise private snapshot publication against an in-memory volume."""
from contextlib import contextmanager
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import zlib

from config import digest, sha
import volumes


class Volume:
    def __init__(self):
        self.data = {}
        self.writes = []
        self.interrupt = False

    def read_file(self, key):
        if key not in self.data:
            raise FileNotFoundError(key)
        yield self.data[key][:10]
        yield self.data[key][10:]

    def listdir(self, path):
        prefix = path.rstrip("/") + "/"
        items = {}
        for key in self.data:
            if key.startswith(prefix):
                name, slash, _ = key[len(prefix):].partition("/")
                items[name] = SimpleNamespace(path=prefix + name,
                                              type=SimpleNamespace(name="DIRECTORY" if slash else "FILE"))
        return list(items.values())

    @contextmanager
    def batch_upload(self, force=False):
        changes = {}

        def put(file, key, mode):
            if not force and key in self.data:
                raise FileExistsError(key)
            if mode != 0o600:
                raise ValueError("Insecure transfer")
            changes[key] = file

        yield SimpleNamespace(put_file=put)
        if self.interrupt and any(k.endswith("/manifest.json") for k in changes):
            raise TimeoutError("Interrupted before publication")
        self.data.update((key, f.read()) for key, f in changes.items())
        self.writes.extend(changes)


class VolumeTests(unittest.TestCase):
    def setUp(self):
        self.volume = Volume()
        self.enterContext(patch.object(volumes, "_volume", return_value=self.volume))
        tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(tmp).resolve()
        self.game, self.dest = self.root / "game", self.root / "restored"
        self.game.mkdir()
        plan = dict(schema=1, name="game")
        plan["sha256"] = digest(plan)
        self.put("resolved.json", json.dumps(plan))
        self.launch = dict(planSha256=plan["sha256"], createdUtc="2026-12-31T12:00:00Z")
        self.put("launch.json", json.dumps(self.launch))
        self.put("logs/segment/events.jsonl", "first\n")
        self.put("checkpoints/.objects/body.gz", "compressed")
        self.put("checkpoints/game-r1-a/round-00000010/manifest.sha256", "hash")

    def put(self, name, data):
        path = self.game / name
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_text(data)

    def upload(self):
        return volumes.upload(self.game, "test")

    def download(self):
        return volumes.download("game", "test", self.dest)

    def test_private_round_trip(self):
        for key in ("world/map.db", ".env", "logs/.env", "logs/secret.json", "catalog/private.json",
                    "logs/pending.json.tmp", "checkpoints/abc/.writing-temp/manifest.json"):
            self.put(key, "omit")
        self.put("reconnected.json", "{}")
        self.put("receipts.jsonl", "")
        self.put("final.json", "{}")
        sent = self.upload()
        self.assertEqual(self.volume.writes[-1], "/game/manifest.json")
        self.assertEqual(volumes.list_runs("test"), ["game"])
        result = self.download()
        self.assertEqual(result["files"], 8)
        self.assertEqual(result["lastCheckpoint"], 10)
        self.assertEqual(result["bytes"], sent["bytes"])
        self.assertTrue(result["final"])
        self.assertEqual(self.dest.stat().st_mode & 0o777, 0o700)
        for path in self.dest.rglob("*"):
            if path.is_file():
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
                self.assertNotEqual(path.read_text(), "omit")
                self.assertEqual(path.read_bytes(), (self.game / path.relative_to(self.dest)).read_bytes())
        self.assertTrue((self.dest / "checkpoints/.objects/body.gz").is_file())
        with self.assertRaises(FileExistsError):
            self.download()
        (self.game / "final.json").unlink()
        with self.assertRaisesRegex(ValueError, "completed"):
            self.upload()

    def test_append_only_transfers_changed_blocks(self):
        self.put("logs/llm.jsonl", "A" * volumes.BLOCK + "partial")
        self.upload()
        self.volume.writes.clear()
        self.assertEqual(self.upload()["uploadedBlocks"], 0)
        self.assertFalse(self.volume.writes)
        with (self.game / "logs/llm.jsonl").open("a") as f:
            f.write(" tail\n")
        self.assertEqual(self.upload()["uploadedBlocks"], 1)
        self.assertEqual(len(self.volume.writes), 2)
        self.download()
        self.assertTrue((self.dest / "logs/llm.jsonl").read_text().endswith("partial tail\n"))

    def test_v1_download_and_incremental_upgrade(self):
        entries = {}
        for f in self.game.rglob("*"):
            if f.is_file():
                raw = f.read_bytes()
                entries[f.relative_to(self.game).as_posix()] = [len(raw), f.stat().st_mtime_ns, [sha(raw)]]
                self.volume.data["/game/objects/" + sha(raw)] = zlib.compress(raw)
        v1 = dict(schema=1, name="game", entries=entries)
        self.volume.data["/game/launch.json"] = (self.game / "launch.json").read_bytes()
        self.volume.data["/game/manifest.json"] = json.dumps(dict(v1, sha256=digest(v1))).encode()
        self.assertEqual(self.download()["lastCheckpoint"], 10)
        self.dest = self.root / "upgrade"
        self.put("checkpoints/game-r1-a/round-00000011/manifest.sha256", "next")
        self.upload()
        self.assertEqual(self.download()["lastCheckpoint"], 11)
        self.assertEqual((self.dest / "checkpoints/.objects/body.gz").read_bytes(), b"compressed")

    def test_shards_bound_the_manifest_and_skip_unchanged_files(self):
        for i in range(70):
            self.put(f"checkpoints/.objects/{i}.gz", f"data {i}")
        with patch.object(volumes, "SHARD_FILES", 32):
            sent = self.upload()
        first = json.loads(self.volume.data["/game/manifest.json"])
        self.assertEqual(len(first["shards"]), 3)
        self.assertFalse(any(k.startswith("checkpoints/") for k in first["entries"]))
        self.assertLess(sent["uploadedBlocks"], 12)
        with patch.object(volumes, "_blocks", side_effect=AssertionError("opened unchanged file")):
            self.assertEqual(self.upload()["uploadedBlocks"], 0)
        self.put("checkpoints/.objects/new.gz", "new")
        self.assertEqual(self.upload()["uploadedBlocks"], 2)
        second = json.loads(self.volume.data["/game/manifest.json"])
        self.assertEqual(second["shards"][:-1], first["shards"])
        self.assertEqual(self.download()["files"], sent["files"] + 1)
        self.assertEqual((self.dest / "checkpoints/.objects/69.gz").read_text(), "data 69")
        self.assertFalse((self.dest / ".volume-index").exists())

    def test_packed_checkpoint_guards_and_remote_verification(self):
        self.upload()
        self.upload()
        index = next((self.game / ".volume-index").iterdir())
        index.write_bytes(zlib.compress(b"bad cache"))
        self.assertEqual(self.upload()["uploadedBlocks"], 0)
        self.put("checkpoints/.objects/body.gz", "changed data")
        with self.assertRaisesRegex(ValueError, "Immutable"):
            self.upload()
        key = "/game/objects/" + index.name
        self.volume.data[key] = zlib.compress(b"bad remote index")
        with self.assertRaisesRegex(ValueError, "Corrupt"):
            self.download()
        self.assertFalse(self.dest.exists())

    def test_split_checkpoint_packs_and_large_files(self):
        for name, size in [("a", 600000), ("b", 600000), ("large", volumes.BLOCK + 7)]:
            self.put(f"checkpoints/.objects/{name}.gz", name[0] * size)
        self.upload()
        self.download()
        for path in (self.game / "checkpoints/.objects").iterdir():
            self.assertEqual((self.dest / "checkpoints/.objects" / path.name).read_bytes(), path.read_bytes())

    def test_failed_publication_keeps_old_snapshot_and_can_retry(self):
        self.volume.interrupt = True
        with self.assertRaises(TimeoutError):
            self.upload()
        self.assertEqual(volumes.list_runs("test"), [])
        self.volume.interrupt = False
        self.upload()
        self.put("logs/segment/events.jsonl", "second\n")
        self.volume.interrupt = True
        with self.assertRaises(TimeoutError):
            self.upload()
        self.download()
        self.assertEqual((self.dest / "logs/segment/events.jsonl").read_text(), "first\n")
        self.dest = self.root / "retry"
        self.volume.interrupt = False
        self.upload()
        self.download()
        self.assertEqual((self.dest / "logs/segment/events.jsonl").read_text(), "second\n")

    def test_launch_collision(self):
        self.upload()
        self.volume.writes.clear()
        self.put("launch.json", json.dumps(dict(self.launch, createdUtc="later")))
        with self.assertRaisesRegex(ValueError, "different launch"):
            self.upload()
        self.assertFalse(self.volume.writes)

    def test_reject_links(self):
        (self.game / "logs/note.json").symlink_to(self.game / "resolved.json")
        with self.assertRaisesRegex(ValueError, "Unsafe"):
            self.upload()
        (self.game / "logs/note.json").unlink()
        (self.game / "logs/elsewhere").symlink_to(self.root)
        with self.assertRaisesRegex(ValueError, "Linked"):
            self.upload()
        link = self.root / "alias"
        link.symlink_to(self.game)
        with self.assertRaises(ValueError):
            volumes.download("game", "test", link / "bad")

    def test_reject_tampered_manifest_block_and_path(self):
        self.upload()
        key = "/game/manifest.json"
        manifest = self.volume.data[key]
        meta = json.loads(manifest)
        meta["sha256"] = "0" * 64
        self.volume.data[key] = json.dumps(meta).encode()
        with self.assertRaisesRegex(ValueError, "manifest"):
            self.download()
        meta.pop("sha256")
        meta["entries"]["logs/../../escape.json"] = [0, 0, []]
        self.volume.data[key] = json.dumps(dict(meta, sha256=digest(meta))).encode()
        with self.assertRaisesRegex(ValueError, "entry"):
            self.download()
        self.assertFalse((self.root / "escape.json").exists())
        self.volume.data[key] = manifest
        block = next(k for k in self.volume.data if "/objects/" in k)
        self.volume.data[block] = zlib.compress(b"corrupt")
        with self.assertRaisesRegex(ValueError, "Corrupt"):
            self.download()
        self.assertFalse(self.dest.exists())
        self.assertFalse(list(self.root.glob(".download-*")))

    def test_stale_copy_cannot_overwrite_a_newer_checkpoint_or_receipts(self):
        self.put("receipts.jsonl", "a\nb\n")
        self.upload()
        self.put("receipts.jsonl", "a\n")
        with self.assertRaisesRegex(ValueError, "shorten"):
            self.upload()
        self.put("receipts.jsonl", "a\nb\n")
        (self.game / "checkpoints/.objects/body.gz").unlink()
        with self.assertRaisesRegex(ValueError, "Immutable"):
            self.upload()
        self.download()
        self.assertTrue((self.dest / "checkpoints/.objects/body.gz").exists())
        self.assertEqual((self.dest / "receipts.jsonl").read_text(), "a\nb\n")

    def test_pruned_rotations_remain_in_remote_history(self):
        old = "logs/segment/events.20261231T120000Z.jsonl"
        self.put(old, "old\n")
        self.upload()
        (self.game / old).unlink()
        self.put("logs/segment/events.jsonl", "more\n")
        self.upload()
        self.download()
        self.assertEqual((self.dest / old).read_text(), "old\n")
