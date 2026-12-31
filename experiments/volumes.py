"""Private Modal snapshots. Only the last manifest publishes a new set of files."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
from itertools import batched
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import tempfile
import zlib

from config import digest, sha
from records import ARCHIVE_ITEMS, verify

NAME = re.compile("[a-z0-9][a-z0-9-]{0,47}")
BLOCK = 1024 * 1024
META_LIMIT = 128 * BLOCK
SHARD_FILES = 2048
HASH = re.compile("[0-9a-f]{64}")


def _volume(name):
    import modal
    return modal.Volume.from_name(name, create_if_missing=False)


def _allowed(path):
    parts = path.split("/")
    if len(parts) == 1:
        return path in ARCHIVE_ITEMS - {"logs", "checkpoints"}
    if parts[0] not in {"logs", "checkpoints"}:
        return False
    if parts[:2] == ["checkpoints", ".objects"]:
        parts = parts[1:]
    return (all(re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9_.-]{0,254}", p) for p in parts[1:])
            and not re.search(r"(?i)/(secrets?|credentials?|tokens?|api[_-]?keys?)([./-]|$)", path)
            and re.search(r"\.(json|jsonl(\.\d+)?|log|sha256|txt|gz)$", parts[-1]))


def _sources(root, packed):
    def fail(error):
        raise error

    for directory, dirs, files, fd in os.fwalk(root, onerror=fail):
        rel = Path(directory).relative_to(root)
        if not rel.parts:
            dirs[:] = [d for d in dirs if d in {"logs", "checkpoints"}]
        dirs[:] = [d for d in dirs if not d.startswith(".") or rel / d == Path("checkpoints/.objects")]
        # Every completed round points to objects published before its manifest.
        dirs.sort(key=lambda d: d == ".objects")
        for d in dirs:
            if not stat.S_ISDIR(os.stat(d, dir_fd=fd, follow_symlinks=False).st_mode):
                raise ValueError("Linked run directory")
        for filename in sorted(files):
            path = (rel / filename).as_posix()
            if path in packed or not _allowed(path):
                continue
            info = os.stat(filename, dir_fd=fd, follow_symlinks=False)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError(f"Unsafe file {path}")
            yield path, info, fd


def _blocks(path, info, fd):
    name = path.rsplit("/", 1)[-1]
    with os.fdopen(os.open(name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=fd), "rb") as f:
        if not os.path.samestat(info, os.fstat(f.fileno())):
            raise ValueError(f"File replaced during upload {path}")
        for offset in range(0, info.st_size, BLOCK):
            size = min(BLOCK, info.st_size - offset)
            data = f.read(size)
            if len(data) != size:
                raise ValueError(f"File shortened during upload {path}")
            yield data


def _read(volume, key, limit=META_LIMIT):
    data = bytearray()
    for block in volume.read_file(key):
        if len(data) + len(block) > limit:
            raise ValueError("Oversized volume object")
        data.extend(block)
    return data


def _put(volume, batch, force=True):
    with volume.batch_upload(force=force) as out:
        for key, data in batch.items():
            out.put_file(io.BytesIO(data), key, mode=0o600)


def _manifest(volume, name):
    meta = json.loads(_read(volume, f"/{name}/manifest.json"))
    checksum = meta.pop("sha256")
    if digest(meta) != checksum or meta["schema"] not in (1, 2) or meta["name"] != name:
        raise ValueError("Volume manifest mismatch")
    entries = meta["entries"]
    if not {"resolved.json", "launch.json"} <= entries.keys():
        raise ValueError("Incomplete volume manifest")
    for path, (size, _, blocks) in entries.items():
        if (not _allowed(path) or type(size) is not int or size < 0 or not isinstance(blocks, list)
                or len(blocks) != (size + BLOCK - 1) // BLOCK
                or not all(HASH.fullmatch(b) for b in blocks)):
            raise ValueError(f"Invalid volume entry {path}")
    shards = meta["shards"] if meta["schema"] == 2 else []
    for key, count, size, last in shards:
        if (not HASH.fullmatch(key) or not 1 <= count <= SHARD_FILES or size < 0
                or type(last) is not int or last < 0):
            raise ValueError("Invalid volume index")
    return entries, shards


def _object(volume, name, key, cache=None):
    def decode(raw):
        decoder = zlib.decompressobj()
        data = decoder.decompress(raw, BLOCK + 1)
        if not decoder.eof or decoder.unused_data or len(data) > BLOCK or sha(data) != key:
            raise ValueError("Corrupt volume block")
        return data

    if cache:
        path = cache / key
        try:
            st = path.lstat()
            if stat.S_ISREG(st.st_mode) and st.st_size <= 2 * BLOCK:
                return decode(path.read_bytes())
        except (OSError, ValueError, zlib.error):
            pass
    raw = _read(volume, f"/{name}/objects/{key}", 2 * BLOCK)
    data = decode(raw)
    if cache:
        with tempfile.NamedTemporaryFile(dir=cache, delete=False) as f:
            f.write(raw)
        os.replace(f.name, path)
    return data


def _latest(paths):
    return max((int(m[1]) for path in paths
                if (m := re.fullmatch(r"checkpoints/[^/]+/round-(\d+)/manifest.sha256", path))), default=0)


def _shard(volume, name, ref, cache=None):
    key, count, size, last = ref
    packs = json.loads(_object(volume, name, key, cache))
    for blocks, rows in packs:
        total = sum(r[1] for r in rows)
        if (not rows or not all(HASH.fullmatch(h) for h in blocks)
                or len(blocks) != max(1, (total + BLOCK - 1) // BLOCK)
                or len(blocks) > 1 and len(rows) != 1):
            raise ValueError("Invalid checkpoint pack")
        for path, length, _, h in rows:
            if (not path.startswith("checkpoints/") or not _allowed(path)
                    or type(length) is not int or length < 0 or not HASH.fullmatch(h)):
                raise ValueError("Invalid checkpoint index entry")
            count -= 1
            size -= length
    if count or size or last != _latest(r[0] for _, rows in packs for r in rows):
        raise ValueError("Checkpoint index totals mismatch")
    return packs


def _existing(volume, folder, shards):
    cache = folder / ".volume-index"
    if cache.is_symlink():
        raise ValueError("Linked checkpoint index")
    cache.mkdir(mode=0o700, exist_ok=True)
    packed = set()
    for ref in shards:
        for _, rows in _shard(volume, folder.name, ref, cache):
            for path, size, stamp, h in rows:
                local = folder / path
                try:
                    info = local.lstat()
                    if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size != size or
                            info.st_mtime_ns != stamp and sha(local.read_bytes()) != h):
                        raise ValueError(f"Immutable file changed: {path}")
                except FileNotFoundError:
                    raise ValueError(f"Immutable file lost: {path}") from None
                packed.add(path)
    return packed


class Checkpoints:
    """Pack small immutable files together. A shard indexes one batch in pack order."""
    def __init__(self, store):
        self.store = store
        self.shards = []
        self.data = bytearray()
        self.rows = []
        self.packs = []
        self.count = self.size = self.extra = 0

    def _pack(self):
        if self.rows:
            self.packs.append([[self.store(self.data)], self.rows])
            self.data.clear()
            self.rows = []

    def add(self, path, size, stamp, blocks):
        if len(self.data) + size > BLOCK:
            self._pack()
        if size > BLOCK:
            keys, checksum = [], hashlib.sha256()
            for data in blocks:
                keys.append(self.store(data))
                checksum.update(data)
            self.packs.append([keys, [[path, size, stamp, checksum.hexdigest()]]])
            self.extra += len(keys)
        else:
            data = b"".join(blocks)
            self.rows.append([path, size, stamp, sha(data)])
            self.data.extend(data)
        self.count += 1
        self.size += size
        if self.count + self.extra >= SHARD_FILES:
            self.flush()

    def flush(self):
        if self.count:
            self._pack()
            index = json.dumps(self.packs, separators=(",", ":")).encode()
            if len(index) > BLOCK:
                raise ValueError("Checkpoint index too large")
            last = _latest(r[0] for _, rows in self.packs for r in rows)
            self.shards.append([self.store(index), self.count, self.size, last])
            self.packs = []
            self.count = self.size = self.extra = 0


def _identity(root, name):
    for f in ("resolved.json", "launch.json"):
        st = (root/f).lstat()
        if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_size > META_LIMIT:
            raise ValueError("Invalid run metadata")
    plan = verify(json.loads((root/"resolved.json").read_bytes()))
    launch = (root/"launch.json").read_bytes()
    record = json.loads(launch)
    if plan["name"] != name or record["planSha256"] != plan["sha256"] or not record.get("createdUtc"):
        raise ValueError("Launch does not match resolved plan")
    return launch


def _summary(name, entries, shards):
    return dict(name=name, files=len(entries) + sum(s[1] for s in shards),
                bytes=sum(e[0] for e in entries.values()) + sum(s[2] for s in shards),
                lastCheckpoint=max((_latest(entries), *(s[3] for s in shards))), final="final.json" in entries)


def upload(folder: Path, volume_name: str):
    name = folder.name
    if not NAME.fullmatch(name) or folder.is_symlink():
        raise ValueError("Invalid run folder")
    launch = _identity(folder, name)
    volume = _volume(volume_name)
    try:
        previous, shards = _manifest(volume, name)
    except FileNotFoundError:
        previous, shards = {}, []
    key = f"/{name}/launch.json"
    try:
        guard = _read(volume, key)
    except FileNotFoundError:
        if previous:
            raise ValueError("Missing volume launch record")
        _put(volume, {key: launch}, force=False)
        guard = launch
    if guard != launch:
        raise ValueError(f"{name} already belongs to a different launch")
    if "final.json" in previous and not (folder/"final.json").is_file():
        raise ValueError("Cannot replace a completed run with an open snapshot")
    known = {h for _, _, blocks in previous.values() for h in blocks}
    entries, batch = {}, {}
    sent = 0

    def store(data):
        nonlocal sent
        h = sha(data)
        if h not in known:
            known.add(h)
            batch[f"/{name}/objects/{h}"] = zlib.compress(data, 1)
            sent += 1
            if len(batch) >= 32:
                _put(volume, batch)
                batch.clear()
        return h

    checkpoints = Checkpoints(store)
    packed = _existing(volume, folder, shards)
    for path, info, fd in _sources(folder, packed):
        size, stamp = info.st_size, info.st_mtime_ns
        if path in previous and previous[path][:2] == [size, stamp]:
            entries[path] = previous[path]
            continue
        if path not in previous and path.startswith("checkpoints/"):
            checkpoints.add(path, size, stamp, _blocks(path, info, fd))
        else:
            entries[path] = [size, stamp, [store(data) for data in _blocks(path, info, fd)]]
    checkpoints.flush()
    for path, entry in previous.items():
        if path.startswith("checkpoints/") or path in ("resolved.json", "final.json"):
            if path not in entries or entries[path][2] != entry[2]:
                raise ValueError(f"Immutable file lost or changed: {path}")
        if path in ("receipts.jsonl", "logs/stream.jsonl") and entries.get(path, [-1])[0] < entry[0]:
            raise ValueError(f"Refusing to shorten {path}")
        if path.startswith("logs/") and re.search(r"\.\d{8}T\d{6}Z(-\d+)?\.jsonl$|\.jsonl\.\d+$", path):
            entries.setdefault(path, entry)
    if _identity(folder, name) != launch:
        raise ValueError("Launch changed during upload")
    if batch:
        _put(volume, batch)
    combined = shards + checkpoints.shards
    if entries != previous or checkpoints.shards:
        meta = dict(schema=2, name=name, entries=entries, shards=combined)
        body = json.dumps(dict(meta, sha256=digest(meta)), separators=(",", ":")).encode()
        if len(body) > META_LIMIT:
            raise ValueError("Snapshot manifest too large")
        if previous and _manifest(volume, name) != (previous, shards):
            raise ValueError("A different uploader updated the record. Retry from the original host")
        _put(volume, {f"/{name}/manifest.json": body})
    return dict(_summary(name, entries, combined), uploadedBlocks=sent)


def download(name: str, volume_name: str, destination: Path):
    if not NAME.fullmatch(name):
        raise ValueError("Invalid run name")
    if os.path.lexists(destination):
        raise FileExistsError(destination)
    if destination.parent.absolute() != destination.parent.resolve():
        raise ValueError("Use a real directory for the download")
    volume = _volume(volume_name)
    entries, shards = _manifest(volume, name)
    summary = _summary(name, entries, shards)
    destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if shutil.disk_usage(destination.parent).free < summary["bytes"] + summary["files"] * 4096 + 2 * 1024**3:
        raise ValueError("Insufficient storage for download and 2 GiB reserve")
    with tempfile.TemporaryDirectory(prefix=".download-", dir=destination.parent) as tmp:
        root = Path(tmp)

        def restore(path, entry=None, expected=None):
            size, stamp, blocks = entry or entries[path]
            checksum = hashlib.sha256()
            target = root / path
            target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            with target.open("xb") as f:
                os.fchmod(f.fileno(), 0o600)
                for h in blocks:
                    data = _object(volume, name, h)
                    if len(data) != min(BLOCK, size - f.tell()):
                        raise ValueError(f"Corrupt volume block for {path}")
                    if expected:
                        checksum.update(data)
                    f.write(data)
            if expected and checksum.hexdigest() != expected:
                raise ValueError(f"Corrupt checkpoint file {path}")
            os.utime(target, ns=(stamp, stamp))

        def unpack(pack):
            blocks, rows = pack
            if len(blocks) > 1:
                path, size, stamp, h = rows[0]
                return restore(path, (size, stamp, blocks), h)
            data = _object(volume, name, blocks[0])
            offset = 0
            for path, size, stamp, h in rows:
                part = data[offset:offset + size]
                if len(part) != size or sha(part) != h:
                    raise ValueError(f"Corrupt packed file {path}")
                target = root / path
                target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                with target.open("xb") as f:
                    os.fchmod(f.fileno(), 0o600)
                    f.write(part)
                os.utime(target, ns=(stamp, stamp))
                offset += size
            if offset != len(data):
                raise ValueError("Unexpected bytes after checkpoint pack")

        with ThreadPoolExecutor(max_workers=8) as pool:
            for group in batched(entries, 512):
                list(pool.map(restore, group))
            for ref in shards:
                list(pool.map(unpack, _shard(volume, name, ref)))
        if _identity(root, name) != _read(volume, f"/{name}/launch.json"):
            raise ValueError("Volume launch mismatch")
        if os.path.lexists(destination):
            raise FileExistsError(destination)
        root.rename(destination)
    return summary


def list_runs(volume_name: str):
    volume = _volume(volume_name)
    names = [e.path.strip("/") for e in volume.listdir("/") if e.type.name == "DIRECTORY"]
    return sorted(n for n in names if NAME.fullmatch(n) and
                  any(Path(e.path).name == "manifest.json" for e in volume.listdir("/" + n)))


def main():
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="command", required=True)
    for action in ("check", "list", "upload", "download"):
        sub = commands.add_parser(action)
        if action in ("upload", "download"):
            sub.add_argument("record")
        sub.add_argument("volume")
        if action == "download":
            sub.add_argument("destination", type=Path)
    args = parser.parse_args()
    if args.command == "check":
        _volume(args.volume).listdir("/")
        return {"ok": True}
    if args.command == "list":
        return list_runs(args.volume)
    if args.command == "upload":
        return upload(Path(args.record), args.volume)
    return download(args.record, args.volume, args.destination)


if __name__ == "__main__":
    os.umask(0o077)
    try:
        print(json.dumps(main()))
    except Exception as err:
        sys.exit(f"Volume transfer failed ({type(err).__name__}): {err}")
