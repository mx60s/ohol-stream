"""Put the verified s008 public prefix in s009's private reader cache.

Called once by the s009 driver before bridge.active. No controller writes,
publications or access to any private transcript. STOP and duplicate dispatch
handling remain with the driver.
"""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
import tempfile
import time

import bridge as b

if not __debug__:
    raise RuntimeError('Assertions required')

# verifier.py checks these exact final.json bytes on the full archive AND the
# independent native clone. export.py keys its cache by checkpoint.finalSHA.
FINAL_SHA = '4a91faa3f63b5c6e7f78a3329512f0e2355a3361bb8a31a438ff3b5c92b60dc1'
CACHE = Path('/tmp') / ('public-prefix-' + FINAL_SHA)


def _unique(pairs):
    result = dict(pairs)
    assert len(result) == len(pairs)
    return result


def _interrupted(c):
    return b.stopped(c) or c.get('s009:claim') is not None


def _check(c, plan):
    assert not c.get('failure') and b.unhandled_error(c) is None
    assert c.get(b.PLAN) == plan and c.get(b.RESOLVED) == b.digest(plan)
    assert c.get('s009:dispatch')['stamp'] == b.STAMP
    assert c.get('s009:claimed') is None and c.get('s009:status') is None
    status = b.validate_plan(plan)
    assert c.get('s008:status') == status == c.get('latest')
    assert status['births'] == 943 and status['alive'] == 24 and status['turn'] == 60448
    return status


def _manifest(raw, proof, status):
    assert type(raw) is bytes and hashlib.sha256(raw).hexdigest() == proof['roster']
    idx = json.loads(raw, object_pairs_hook=_unique)
    assert idx['run'] == 'pilot-' + b.GAME and idx['phase'] == 'finished'
    assert idx['round'] == status['turn'] and idx['callSource'] == 'relay'
    agents, files = idx['agents'], idx['fileDigests']
    assert len(files) == len(agents) == status['births']
    assert all(type(a['alive']) is bool and type(a['turns']) is int and a['turns'] >= 0 for a in agents)
    assert sum(a['alive'] for a in agents) == status['alive']
    assert {a['agent'] + '.bin' for a in agents} == set(files)
    for name, sig in files.items():
        assert re.fullmatch(r'a[0-9]{2}\.[0-9]{1,4}\.bin', name)
        assert re.fullmatch('[0-9a-f]{64}', sig)
    rows = sum(a['turns'] for a in agents)
    assert rows == idx['lastSeq'] + 1 and rows > 0
    # retain() needs the exact previous row count. The verifier checked the
    # real, non-fixture relay report. Do not synthesize any missing metrics.
    counts = dict(round=idx['round'], lives=len(agents), rows=rows)
    report = dict(**counts, pilot=b.GAME, phase=idx['phase'], mode=idx['callSource'], fixture=False)
    done = b'[' + raw + b',' + json.dumps(report, separators=(',', ':')).encode() + b']'
    return files, done, counts


def _get(feed, key):
    for attempt in range(3):
        try:
            return feed.get(key)
        except Exception:
            if attempt == 2:
                raise
            time.sleep(1 + attempt)


def prime(c):
    """Return confirmed counts, or None if the driver must handle STOP/claim."""
    if _interrupted(c):
        return None
    plan = c.get(b.PLAN)
    status = _check(c, plan)
    feed = b.modal.Dict.from_name(b.FEED)
    base = b.GAME + '/'
    raw = _get(feed, base + 'agents.json')
    files, done, counts = _manifest(raw, plan['proof'], status)
    assert CACHE.resolve() == CACHE and not CACHE.is_symlink()
    existing = CACHE.exists()
    if existing:
        assert {p.name for p in CACHE.iterdir()} == set(files) | {'done'}
        assert not (CACHE / 'done').is_symlink() and (CACHE / 'done').read_bytes() == done

    with tempfile.TemporaryDirectory(dir=CACHE.parent, prefix='.s008-') as temp:
        dest = CACHE if existing else Path(temp) / 'verified'
        if not existing:
            dest.mkdir(mode=0o700)

        def copy(name):
            path = dest / name
            if existing:
                assert path.is_file() and not path.is_symlink()
                payload = path.read_bytes()
            else:
                payload = _get(feed, base + name)
            assert type(payload) is bytes and payload[:2] == b'\x1f\x8b'
            assert hashlib.sha256(payload).hexdigest() == files[name]
            if not existing:
                with path.open('xb') as out:
                    written = out.write(payload)
                    assert written == len(payload)

        names = list(files)
        with ThreadPoolExecutor(max_workers=8) as pool:
            for i in range(0, len(names), 96):
                if _interrupted(c):
                    return None
                list(pool.map(copy, names[i:i+96]))
        if _interrupted(c):
            return None
        assert _get(feed, base + 'agents.json') == raw
        assert _check(c, plan) == status
        if not existing:
            with (dest / 'done').open('xb') as marker:
                marker.write(done)
            assert not CACHE.exists() and not CACHE.is_symlink()
            dest.rename(CACHE)
    return counts
