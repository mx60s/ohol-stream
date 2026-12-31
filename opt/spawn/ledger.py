"""Restore only confirmed GRAVE_OLD identities before an OHOL restart.

Call prepare(run) on the fully extracted, stopped checkpoint, before native map
startup. Never call while clients are running. The server deletes grave.db on
startup. Originals stay untouched. The client must also see a real grave and a
native unknown-person response before the fallback can appear in observations.
"""
from collections import Counter
import json
import math
import os
from pathlib import Path
import re
import sys

from select_site import graves


def _require(ok, message):
    if not ok:
        raise ValueError(message)


def _number(n):
    return type(n) in (int,float) and math.isfinite(n)


def _confirmed(pid, roster, clock):
    life = roster.get(pid)
    if not life or not _number(life.get('diedAt')) or life.get('lostAt') is not None:
        return None
    born, age = life.get('bornGame'), life.get('ageAtDeath')
    if not (_number(born) and born > 0 and _number(age) and 0 <= age <= 60):
        return None
    # bornGame is the server's age-zero time, even for an age-14 founder.
    # The death age in lives is recorded to hundredths of a game year.
    died = round(born + 60*age, 3)
    if died > clock + 1:
        return None
    name = life.get('name')
    if name is not None and (not isinstance(name,str) or not name.isprintable() or len(name)>60):
        return None
    ancestors = []
    parent = life
    while parent.get('motherPlayerId') is not None:
        mid = parent['motherPlayerId']
        if type(mid) is not int or mid in ancestors or mid == pid or mid not in roster:
            return None
        if parent.get('motherLifeId') and parent['motherLifeId'] != roster[mid]['lifeId']:
            return None
        ancestors.append(mid)
        parent = roster[mid]
    if life.get('generation') != len(ancestors)+1 or parent.get('generation') != 1:
        return None
    if life.get('lineageId') and life['lineageId'] != parent.get('lifeId'):
        return None
    display = life.get('displayId')
    return dict(id=pid, name=name, displayId=display if type(display) is int else 0,
                ancestors=ancestors[:1024], eveId=parent['playerId'], diedGame=died)


def prepare(run: Path) -> dict:
    """Build the grave sidecar. Returns counts only, never names or coordinates."""
    run = Path(run)
    research = run/'logs'/'research'
    run_id = json.loads((research/'current-run.json').read_text())['runId']
    _require(isinstance(run_id,str) and re.fullmatch(r'[a-zA-Z0-9_.-]+',run_id), 'Invalid run ID')
    roster = json.loads((research/'lives.snapshot.json').read_text())
    _require(isinstance(roster,list), 'Unexpected life snapshot')
    lives = [r for r in roster if r.get('runId') == run_id and
             type(r.get('playerId')) is int and r['playerId'] > 0]
    counts = Counter(r['playerId'] for r in lives)
    unique = {r['playerId']:r for r in lives if counts[r['playerId']]==1}
    ledger = research/f'graves-{run_id}.json.legacy'
    removed = set()
    _require(not ledger.is_symlink(), 'Unexpected grave sidecar link')
    if ledger.exists():
        prior = json.loads(ledger.read_text())
        _require(prior['v']==1 and prior['runId']==run_id, 'Grave sidecar mismatch')
        for p in prior['removed']:
            _require(len(p)==3 and all(type(i) is int for i in p) and p[2]>0, 'Bad grave removal')
            removed.add(tuple(p))

    segments = sorted((p for p in (run/'segments').glob('*') if p.name.isdecimal()),
                      key=lambda p:int(p.name))
    worlds = [p/'world' for p in segments if (p/'world/grave.db').is_file()] + [run/'world']
    active = {}
    clears = 0
    for w in worlds:
        current = graves(w)
        seen = Counter(pid for x,y,pid in current if pid)
        # Any explicit rewrite supersedes an older ID at the same coordinate.
        # A moved body's last unambiguous native position supersedes all older ones.
        overwritten = {(x,y) for x,y,pid in current}
        active = {xy:k for xy,k in active.items() if xy not in overwritten and k[0] not in seen}
        stamp = w/'mtsClockGame.txt'
        clock = float(stamp.read_text().strip()) if stamp.exists() else math.inf
        for x,y,pid in current:
            if pid == 0:
                clears += 1
            elif seen[pid]==1 and (x,y,pid) not in removed:
                active[x,y] = (pid,clock)
    entries = []
    for (x,y),(pid,clock) in sorted(active.items()):
        person = _confirmed(pid,unique,clock)
        if person:
            entries.append(dict(x=x,y=y,**person))
    payload = dict(v=1,runId=run_id,graves=entries,removed=sorted(removed))
    tmp = ledger.with_name(ledger.name+'.tmp')
    with tmp.open('x') as f:
        json.dump(payload, f, separators=(',',':'), allow_nan=False)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp,ledger)
    return dict(databases=len(worlds), confirmed=len(entries), unconfirmed=len(active)-len(entries),
                nativeClears=clears, observedRemovals=len(removed))


if __name__=='__main__':
    if len(sys.argv)!=2:
        raise SystemExit('Usage: ledger.py /path/to/run')
    print(json.dumps(prepare(Path(sys.argv[1]))))
