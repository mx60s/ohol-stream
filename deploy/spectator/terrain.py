"""An incremental atlas of the tiles actually seen by players, including log rotations."""

import asyncio
import json
import os
import time

from routes import _Body
from source import is_segment, position, regular


class Terrain:
    def __init__(self, source):
        self.source = source
        self.lock = asyncio.Lock()
        self.offsets = {}
        self.grid = {}
        self.until = 0
        self.compact = self.full = None
        self.changed = False

    def observe(self, row, people):
        pid = row["playerId"]
        if people.get(pid) != row["agentId"]:
            return
        ox, oy = row["x"], row["y"]
        if not position(ox, oy):
            return
        for cell in row["tiles"]:
            x, y, biome = cell[:3]
            if not position(x, y) or type(biome) is not int or not -1 <= biome <= 255:
                continue
            distance = max(abs(x - ox), abs(y - oy))
            if distance > 8:
                continue
            previous = self.grid.get((x, y))
            rank = (row["turn"], -distance, -pid)
            if previous and (biome < 0 or (previous[0] >= 0 and rank <= previous[1])):
                continue
            if previous is None and len(self.grid) >= 2_000_000:
                raise ValueError("Too many terrain cells")
            self.grid[x, y] = (biome, rank)
            self.changed |= previous is None or previous[0] != biome

    def update(self, current):
        people = {r["playerId"]: r["agentId"] for r in current.lives}
        logs = self.source.root / "logs"
        for folder in sorted(logs.glob(self.source.run + "-*")):
            if not is_segment(self.source.run, folder.name) or not folder.is_dir() or folder.resolve() != folder:
                continue
            for path in sorted(folder.glob("tiles*.jsonl*")):
                stamp = regular(path)
                key = stamp.st_dev, stamp.st_ino
                start = self.offsets.get(key, 0)
                if start == stamp.st_size:
                    continue
                with path.open("rb") as f:
                    opened = os.fstat(f.fileno())
                    if (opened.st_dev, opened.st_ino) != key or opened.st_size < start:
                        raise ValueError("Rotating log")
                    f.seek(start)
                    for line in f:
                        if not line.endswith(b"\n") or f.tell() > stamp.st_size:
                            break
                        row = json.loads(line)
                        if row["turn"] > current.round:
                            break
                        self.observe(row, people)
                        self.offsets[key] = f.tell()
        if self.changed:
            rows = []
            for x, y in sorted(self.grid, key=lambda k: (k[1], k[0])):
                biome = self.grid[x, y][0]
                if biome < 0:
                    biome = 7
                if rows and rows[-1][1:3] == [y, biome] and rows[-1][0] + rows[-1][3] == x:
                    rows[-1][3] += 1
                else:
                    rows.append([x, y, biome, 1])
            self.compact = _Body(dict(runId=current.run, block=1, count=len(self.grid), rows=rows))
            self.full = None
            self.changed = False

    def expand(self):
        cells = [[x, y, b if b >= 0 else 7, 0, 0] for (x, y), (b, _) in self.grid.items()]
        return _Body(dict(runId=self.source.public, block=1, cells=cells))

    async def picture(self, current, compact):
        async with self.lock:
            if time.monotonic() >= self.until:
                try:
                    await asyncio.to_thread(self.update, current)
                except (OSError, ValueError, TypeError, KeyError):
                    pass
                self.until = time.monotonic() + 8
            if self.compact is None:
                return current.minimap
            if compact:
                return self.compact
            if self.full is None:
                self.full = await asyncio.to_thread(self.expand)
            return self.full
