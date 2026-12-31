import json

WINDOW = 30 * 60_000

def native_cluster(root, state):
    """Replay the private life store, returning only aggregate counts to the controller."""
    directory = root / 'logs' / 'research'
    snapshot = directory / 'lives.snapshot.json'
    journal = directory / 'lives.journal.jsonl'
    run, now = state['runId'], state['now']
    if not run or state['id'] != root.name or type(now) is not int:
        return None
    try:
        rows = json.loads(snapshot.read_bytes())
        if not isinstance(rows, list):
            return None
        count = len(rows)
        if journal.exists():
            with journal.open('rb') as stream:
                for line in stream:
                    if not line.endswith(b'\n'):
                        break  # The writer is still appending. Retry on the next tick.
                    rows.append(json.loads(line))
    except (OSError, ValueError):
        return None
    lives = {}
    for i, row in enumerate(rows):
        if not isinstance(row, dict):
            return None
        pid, birth, death = row.get('playerId'), row.get('bornAt'), row.get('diedAt')
        if (type(pid) is not int or row.get('runId') != run or row.get('lifeId') != f'{run}:{pid}'
                or row.get('lostAt') or type(birth) is not int or not 0 < birth <= now
                or (death is not None and (type(death) is not int or not birth <= death <= now))
                or (row.get('deathReason') == 'hunger' and death is None)):
            return None
        if pid in lives and (i < count or lives[pid]['bornAt'] != birth):
            return None
        lives[pid] = row  # Journal updates replace whole records.
    # The status and life store can straddle a birth, a death or journal rotation.
    # Never count an incomplete population. Recheck at the next status tick.
    deaths = sum(p.get('diedAt') is not None for p in lives.values())
    if (not lives or len(lives) != state['births'] or deaths != state['deaths']
            or len(lives)-deaths != state['alive']):
        return None
    return cluster(lives.values(), min(p['bornAt'] for p in lives.values()), now)

def cluster(lives, start, end):
    """Replay event times so even a burst between reader updates is caught."""
    def alive(at):
        return sum(p["bornAt"] <= at and (not p.get("diedAt") or p["diedAt"] > at)
                   for p in lives)
    deaths = sorted(p["diedAt"] for p in lives if p.get("deathReason") == "hunger"
                    and start < p["diedAt"] <= end)
    for t in deaths[2:]:
        left = max(start, t - WINDOW)
        count = sum(left < d <= t for d in deaths)
        n = alive(left)
        if n and count >= 3 and count * 3 >= n:
            return dict(firstBoundary=left, through=t, initial=n, hunger=count, survivors=alive(t))
    return None


