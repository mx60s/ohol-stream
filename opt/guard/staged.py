"""Prepare the same complete West archive as record.pack, mostly during play.

Only finished inference logs go into the gzip stream before shutdown. A
preparing file, even if committed by Modal, is never a save. The controller
must stop the game and all its reporters before finish(), then commit the
returned archive and checksum together.
"""
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import tarfile
import threading
import time


_ROTATED = re.compile(r'llm\.\d{8}T\d{6}Z(?:-\d+)?\.jsonl')
_LEGACY = re.compile(r'llm\.jsonl\.\d+')
_PROVENANCE = {
    Path('/opt/client'): 'roles.mjs phenotype.mjs route.mjs release.json client.sha256 frozen.sha256',
    Path('/opt/guard'): 'relay.py rate.py check.py policy.py sonnet.py sonnet_prompts.json game.json',
}
_MIB = 1 << 20


def _require(value, message):
    if not value:
        raise RuntimeError(message)


def _stamp(st):
    _require(stat.S_ISREG(st.st_mode), 'not a regular file')
    # ctime and inode also catch replacement with restored mtime and size.
    return (st.st_mtime_ns, st.st_size, st.st_ctime_ns, st.st_dev, st.st_ino, st.st_mode)


def _raise(error):
    raise error


class _Sink:
    """One sequential writer, temporarily closed for Modal commit/reload."""
    def __init__(self, path, cancel):
        self.path = path
        self.cancel = cancel
        self.lock = threading.Lock()
        self.handle = None
        self.owned = False
        self.count = 0
        self.digest = hashlib.sha256()

    def write(self, data):
        with self.lock:
            _require(not self.cancel.is_set(), 'archive aborted')
            if self.handle is None:
                flags = os.O_WRONLY | os.O_NOFOLLOW
                flags |= os.O_APPEND if self.owned else os.O_CREAT | os.O_EXCL
                fd = os.open(self.path, flags, 0o600)
                self.owned = True
                self.handle = os.fdopen(fd, 'ab', buffering=_MIB)
                _require(os.fstat(fd).st_size == self.count, 'archive length changed on reload')
            n = self.handle.write(data)
            _require(n == len(data), 'short archive write')
            self.count += n
            self.digest.update(data)
            return n

    def close(self):
        # Caller holds lock. Gzip and tar state remain in memory across commits.
        if self.handle is not None:
            handle, self.handle = self.handle, None
            handle.close()
            _require(self.path.stat().st_size == self.count, 'archive length changed on close')


class Builder:
    interval = 30

    def __init__(self, game: Path, output: Path, current_seam: int):
        self.game = game.resolve(strict=True)
        self.root = self.game / 'runs' / self.game.name
        self.output = output.resolve()
        _require(not self.output.is_relative_to(self.game), 'output inside game tree')
        self.seam = current_seam
        self._stop = threading.Event()
        self._cancel = threading.Event()
        self._sink = _Sink(self.output / 'complete.preparing', self._cancel)
        self._thread = threading.Thread(target=self._work, name='west89-archive', daemon=True)
        self._seen = {}
        self._added = {}
        self._result = None
        self._error = None

    def start(self):
        self._thread.start()
        return self

    def pause(self):
        """Call off the event loop before a partial commit. Pair with resume()."""
        self._sink.lock.acquire()
        try:
            self._sink.close()
        except Exception as exc:
            # Staging failure must never prevent a normal incremental backup.
            self._error = exc
            self._cancel.set()
            self._stop.set()

    def resume(self):
        self._sink.lock.release()

    def abort(self):
        self._cancel.set()
        self._stop.set()
        if self._thread.is_alive():
            self._thread.join(timeout=2)

    def finish(self):
        """Finish on a frozen tree. Any exception requires a normal full backup."""
        self._stop.set()
        self._thread.join()
        if self._error is not None:
            raise RuntimeError('staged archive failed') from self._error
        _require(self._result is not None, 'no complete archive')
        return self._result

    def _candidates(self):
        # Use sealed final records to distinguish a prior session's closed
        # llm.jsonl from the identically named live append target.
        logs = self.root / 'logs'
        closed = set()
        for path in (self.root / 'segments').glob('*/final.json'):
            if path.parent.name.isdecimal() and int(path.parent.name) <= self.seam:
                prior = json.loads(path.read_bytes())
                if prior['phase'] == 'stopped' and prior['turn'] == int(path.parent.name):
                    closed.add(Path(prior['eventsDir']).name)
        seen = {}
        for folder in sorted(logs.iterdir()):
            if not folder.name.startswith(self.game.name + '-r1-') or folder.is_symlink() or not folder.is_dir():
                continue
            old = folder.name in closed
            for path in sorted(folder.iterdir()):
                if self._stop.is_set():
                    return
                if path in self._added or path.is_symlink():
                    continue
                if not (_ROTATED.fullmatch(path.name) or
                        old and (path.name == 'llm.jsonl' or _LEGACY.fullmatch(path.name))):
                    continue
                stamp = _stamp(path.lstat())
                if old or self._seen.get(path) == stamp:
                    yield path, stamp
                else:
                    seen[path] = stamp
        self._seen = seen

    def _tree(self):
        tree = {}
        for root, dirs, files in os.walk(self.game, onerror=_raise, followlinks=False):
            directory = Path(root)
            dirs[:] = [n for n in sorted(dirs)
                       if not n.startswith('.pending-') and not (directory / n).is_symlink()]
            for name in sorted(files):
                path = directory / name
                st = path.lstat()
                if stat.S_ISREG(st.st_mode) and not name.endswith('.tmp'):
                    tree[path] = _stamp(st)
        return tree

    def _add(self, tar, path, stamp):
        _require(path.resolve(strict=True) == path, 'symlink in source')
        name = str(path.relative_to(self.game.parent))
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), 'rb') as raw:
            _require(_stamp(os.fstat(raw.fileno())) == stamp, 'changed before packing')
            tar.addfile(tar.gettarinfo(fileobj=raw, arcname=name), raw)
            _require(_stamp(os.fstat(raw.fileno())) == stamp, 'changed during packing')
        self._added[path] = stamp

    def _complete(self, tar):
        # record.pack usually installed these at the first partial, but an
        # early clean exit must also have the exact same provenance.
        dest = self.game / 'provenance'
        dest.mkdir(exist_ok=True)
        _require(dest.resolve() == dest, 'unexpected provenance path')
        for folder, names in _PROVENANCE.items():
            for name in names.split():
                if not (dest / name).exists():
                    shutil.copyfile(folder / name, dest / name)
        tree = self._tree()
        _require(self._added.items() <= tree.items(), 'staged log changed or disappeared')
        for path, stamp in tree.items():
            if path not in self._added:
                self._add(tar, path, stamp)
        return tree

    def _work(self):
        sink = self._sink
        try:
            self.output.mkdir(parents=True, exist_ok=True)
            archive = self.output / 'complete.tar.gz'
            seal = self.output / 'complete.sha256'
            _require(not archive.exists() and not seal.exists(), 'already published')
            try:
                with gzip.GzipFile(fileobj=sink, mode='wb', compresslevel=2) as compressed, \
                     tarfile.open(fileobj=compressed, mode='w', dereference=True, copybufsize=_MIB) as tar:
                    while not self._stop.is_set():
                        for path, stamp in self._candidates():
                            self._add(tar, path, stamp)
                        self._stop.wait(self.interval)
                    _require(not self._cancel.is_set(), 'archive aborted')
                    staged = dict(staged=sink.count, stagedFiles=len(self._added),
                                  stagedRawBytes=sum(s[1] for s in self._added.values()))
                    tree = self._complete(tar)
            finally:
                with sink.lock:
                    sink.close()
            _require(tree == self._tree(), 'game tree changed during final save')
            _require(not self._cancel.is_set(), 'archive aborted')
            state = {str(p.relative_to(self.game.parent)): s[:2] for p, s in tree.items()}
            data = dict(name='complete', at=int(time.time()), bytes=sink.count,
                        sha=sink.digest.hexdigest(), **staged)
            tmp = self.output / 'complete.sha256.preparing'
            with tmp.open('x') as f:
                f.write(data['sha'] + '  ' + archive.name + '\n')
            os.replace(sink.path, archive)
            os.replace(tmp, seal)
            self._result = state, data
        except Exception as exc:
            if self._error is None:
                self._error = exc
            if sink.owned:
                sink.path.unlink(missing_ok=True)
