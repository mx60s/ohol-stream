"""Private, disposable index for one writer container's immutable LLM rotations.

The source always opens and passes the exporter's file checks. Closed files are
immutable by the game logger's contract. Local inode and nanosecond timestamps
are an invalidation signal, not an archive seal. This module is never used by
the signed inspector, the archive verifier, or the game's restore path.
"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import tempfile

ROOT = Path('/tmp').resolve() / '.west89-reader-index'
MIN_FREE = 48 * 1024**3  # guard/controller.py stops the game below 32 GiB
MAX_SOURCE = 64 * 1024**2  # the logger normally rotates at 32 MiB
MAX_CACHE = 24 * 1024**2
MAX_ROWS = 20000
HERE = Path(__file__).resolve()
VERSION = hashlib.sha256(HERE.read_bytes() + HERE.with_name('projection.py').read_bytes()).digest()

# Retain the exact inputs to the existing projection, including validation
# and rejection flags. Do not duplicate prompt transcripts or canonical history.
BASE = 't agentId lifeIndex playerId round kind servedModel requestedModel provider'.split()
DETAIL = BASE + (
    'startRound outcome canonicalReply toolCalls trace routeKind systemSha '
    'finishReason decisionAge observation reply reasoningTokens replyBack set'
).split()
FLAGS = (
    'error traceValidationError toolChoiceRefused noCallRetry partialThought '
    'partialReasoning partialReply traceEnvelopeError reasoningText'
).split()


def compact(row):
    kind = row.get('kind')
    if kind in ('yearline', 'yearblock', 'summary', 'nudge'):
        return {k: row[k] for k in BASE if k in row}
    result = {k: row[k] for k in DETAIL if k in row}
    # Guards test these only for truthiness. Avoid duplicating diagnostic text.
    for key in FLAGS:
        if key in row:
            result[key] = bool(row[key])
    if 'reasoning' in row:
        result['reasoning'] = row['reasoning'] if kind == 'think' else bool(row['reasoning'])
    return result


def stamp(st):
    return st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns


def private(st, mode):
    return st.st_uid == os.geteuid() and stat.S_IMODE(st.st_mode) == mode


def lookup(path, identity):
    """Verify the entire cache before yielding any record. No pickle or executable data."""
    try:
        st = path.lstat()
        if not (stat.S_ISREG(st.st_mode) and private(st, 0o600)
                and st.st_nlink == 1 and 32 < st.st_size <= MAX_CACHE + 32):
            return
        with path.open('rb') as f:
            if stamp(os.fstat(f.fileno())) != stamp(st):
                return
            digest = f.read(32)
            payload = f.read(MAX_CACHE + 1)
        if len(payload) != st.st_size - 32 or digest != checksum(identity, payload):
            return
        rows = json.loads(payload)
        if type(rows) is list and len(rows) <= MAX_ROWS and all(type(r) is dict for r in rows):
            return rows
    except (OSError, ValueError, RecursionError):
        return


def checksum(identity, payload):
    h = hashlib.sha256(identity)
    h.update(payload)
    return h.digest()


def save(path, identity, rows):
    payload = json.dumps(rows, allow_nan=False, separators=(',', ':')).encode('ascii')
    if len(payload) > MAX_CACHE or shutil.disk_usage(ROOT).free < MIN_FREE + len(payload):
        return
    file = tempfile.NamedTemporaryFile(dir=ROOT, delete=False)
    try:
        with file:
            file.write(checksum(identity, payload))
            file.write(payload)
        os.replace(file.name, path)
    finally:
        Path(file.name).unlink(missing_ok=True)


def read_closed(path, st, source, records):
    if not 0 < st.st_size <= MAX_SOURCE:
        yield from records()
        return
    try:
        ROOT.mkdir(mode=0o700, exist_ok=True)
        directory = ROOT.lstat()
        if not stat.S_ISDIR(directory.st_mode) or not private(directory, 0o700):
            raise OSError('not a private directory')
    except OSError:
        yield from records()
        return
    key = hashlib.sha256(os.fsencode(path)).hexdigest()
    target = ROOT / key
    identity = VERSION + key.encode('ascii') + repr(stamp(st)).encode('ascii')

    def unchanged():
        assert stamp(os.fstat(source.fileno())) == stamp(st) == stamp(path.lstat()), 'Closed log changed'

    unchanged()
    rows = lookup(target, identity)
    if rows is not None:
        yield from rows
        unchanged()
        return
    # On a miss, let every original record go through the ordinary parser and
    # validator. Never swallow a source read, JSON, schema or visibility error.
    rows = []
    for row in records():
        if rows is not None:
            if len(rows) >= MAX_ROWS or type(row) is not dict:
                rows = None
            else:
                rows.append(compact(row))
        yield row
    unchanged()
    if rows is not None:
        try:
            save(target, identity, rows)
        except (OSError, ValueError, RecursionError):
            pass  # index is optional, including on full scratch disks
