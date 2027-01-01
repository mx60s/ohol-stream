import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import recipe_overlay as recipes
from recipe_overlay import CLIENT, ROOT, digest


class TestRecipeOverlay(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.client = Path(tmp.name)
        self.files = {}
        manifest = b""
        for name in recipes.EXISTING:
            raw = name.encode()
            if name.startswith("agent/"):
                self.files[ROOT + name] = raw
            else:
                path = self.client / "frozen/agents/src" / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(raw)
            manifest += f"{digest(raw)}  ./agents/src/{name}\n".encode()
        release = json.dumps({"frozen": digest(manifest), "model": "unchanged"}).encode()
        self.files[CLIENT + "frozen.sha256"] = manifest
        self.files[CLIENT + "release.json"] = release
        self.files[CLIENT + "client.sha256"] = (f"{digest(manifest)}  frozen.sha256\n"
                                               f"{digest(release)}  release.json\n"
                                               f"{digest(b'repaired')}  restore.mjs\n").encode()
        self.files[CLIENT + "restore.mjs"] = b"repaired"

    def test_complete_checksums(self):
        files = self.files
        pins = recipes.apply(files, self.client)
        for key, pin in pins.items():
            self.assertEqual(digest(files[key]), pin)
        self.assertNotIn(CLIENT + "restore.mjs", pins)
        self.assertEqual(len(pins), len(recipes.EXISTING) + len(recipes.NEW) + 3)
        for name, prefix in [("frozen.sha256", CLIENT + "frozen/"), ("client.sha256", CLIENT)]:
            for line in files[CLIENT + name].decode().splitlines():
                sig, key = line.split("  ")
                self.assertEqual(sig, digest(files[prefix + key.removeprefix("./")]))
        self.assertEqual(json.loads(files[CLIENT + "release.json"]),
                         {"model": "unchanged", "frozen": digest(files[CLIENT + "frozen.sha256"])})
        with self.assertRaises(ValueError):
            recipes.apply(files, self.client)

    def test_fail_closed(self):
        for path in (ROOT + "agent/observe.ts", CLIENT + "client.sha256", ROOT + recipes.NEW[0]):
            files = {**self.files, path: b"unexpected"}
            before = files.copy()
            with patch.object(recipes, "source", lambda name: b"updated"), self.assertRaises(ValueError):
                recipes.apply(files, self.client)
            self.assertEqual(files, before)
