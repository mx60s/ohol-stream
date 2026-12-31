"""Choose tightly grouped founders from a stopped OHOL world without touching the save.

Survey and grave queries use different entry points on the offline probe. Callers
must supply a complete, validated, stationary save; never call against a running game.
"""
from collections import Counter, deque
from pathlib import Path
from typing import NamedTuple
import gzip
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile

PROBE = Path('/opt/spawn-probe')
SERVER = Path('/opt/ohol/OneLife/server')
OFFSETS = ((0, 0), (5, 0), (4, -4))
REQUIRED = ['biomeRandSeed.txt', 'mtsClockGame.txt', 'timeScaleEpoch.txt',
            'mtsGameplayRandomEpoch.txt', 'mtsPeriodicPlacements.txt',
            'map.db', 'mapTime.db', 'biome.db', 'floor.db', 'floorTime.db', 'lookTime.db', 'meta.db']
OPTIONAL = ['lastEveLocation.txt', 'eve.db', 'recentPlacements.txt', 'eveRadius.txt',
            'landingLocations.txt', 'shutdownLongLineagePos.txt', 'mapDummyRecall.txt',
            'statue.db', 'statueTime.db']
DISABLE = ['allowBugReports', 'remoteReport', 'useArcServer', 'useCurseServer',
           'useFitnessServer', 'useLifeTokenServer', 'useLineageServer', 'useStatsServer',
           'requireTicketServerCheck', 'requireClientPassword', 'saveBackups',
           'apocalypsePossible', 'babyApocalypsePossible', 'rocketEnabled',
           'mtsPlayerSaves', 'useTestMap']


class Cell(NamedTuple):
    oid: int
    floor: int
    biome: int
    raw: int
    food: int       # object ID returned by a hand pick, 0 for no direct food
    water: int      # can fill the ordinary empty clay bowl
    hazard: int     # contact hazard before or after resolving due transitions
    usable: int     # native mtsEveSpotUsable, allowing non-blocking objects
    base: int       # base object ID of generated partial-use objects


def _require(ok, reason):
    if not ok:
        raise ValueError(reason)


def _copy(src, dest):
    _require(src.is_file() and not src.is_symlink(), f'Expected regular file {src.name}')
    shutil.copyfile(src, dest)


def _run(folder, mode):
    env = dict(PATH='/usr/bin:/bin', HOME=str(folder), LANG='C', LC_ALL='C', TMPDIR=str(folder))
    args = [str(PROBE.resolve(strict=True)), mode]
    if sys.platform == 'darwin':
        # A separate restriction for tests on a Mac. The probe itself always
        # returns before the network listener (and disables reporting).
        policy = '(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath ' + json.dumps(str(folder.resolve())) + ') (literal "/dev/null"))'
        args = ['/usr/bin/sandbox-exec', '-p', policy] + args
    with (folder / 'native.log').open('wb') as log:
        proc = subprocess.run(args, stdin=subprocess.DEVNULL, stdout=log, stderr=log, cwd=folder,
                              timeout=115, env=env, close_fds=True)
    _require(proc.returncode == 0, f'Native map probe failed, code {proc.returncode}')


def graves(world: Path) -> list[list[int]]:
    """Native Lineardb3 iteration on a private copy, BEFORE any map initialization."""
    with tempfile.TemporaryDirectory(prefix='grave-read-') as tmp:
        tmp = Path(tmp)
        db = tmp/'copied-graves.db'
        _copy(Path(world)/'grave.db', db)
        size = db.stat().st_size
        with db.open('rb') as f:
            _require(f.read(11) == struct.pack('<3sII', b'Ld2', 8, 4) and
                     (size-11) % 12 == 0, 'Unexpected or truncated grave database')
        _run(tmp, '--graves')
        rows = [list(map(int, line.split())) for line in (tmp/'graves.txt').read_text().splitlines()]
        _require(all(len(p)==3 and p[2]>=0 for p in rows) and
                 len(rows)==(size-11)//12==len({(x,y) for x,y,_ in rows}),
                 'Inconsistent grave records')
        return sorted(rows)


def _prepare(world, tmp):
    # Map initialization can write to nearly every linked directory. No
    # symlinks or hardlinks into the game build or the production world.
    for name in REQUIRED:
        _copy(world/name, tmp/name)
    for name in OPTIONAL:
        if (world/name).exists():
            _copy(world/name, tmp/name)
    for name in ('objects', 'categories', 'transitions', 'tutorialMaps'):
        shutil.copytree((SERVER/name).resolve(strict=True), tmp/name, copy_function=shutil.copyfile)
    for fname in ('curseWordList', 'dataVersionNumber', 'femaleNames', 'firstNames',
                  'isAHAP', 'lastNames', 'maleNames', 'namesInfo', 'serverCodeVersionNumber', 'wordList'):
        p = SERVER/(fname+'.txt')
        if p.exists():
            _copy(p.resolve(strict=True), tmp/p.name)
    for name in ('settings', 'contentSettings'):
        src = world/name
        _require(src.is_dir() and not src.is_symlink(), f'Missing {name} at save')
        (tmp/name).mkdir()
        for p in src.glob('*.ini'):
            if not re.search('secret|password|url[.]ini', p.name, re.I):
                _copy(p, tmp/name/p.name)
    for key in DISABLE:
        (tmp/'settings'/(key+'.ini')).write_text('0')
    _require((tmp/'settings/mtsTurnClock.ini').read_text().strip()=='1', 'Expected saved turn clock')
    seed = (tmp/'biomeRandSeed.txt').read_text().split()
    _require(len(seed)==2 and all(0<=int(n)<=4294967295 for n in seed), 'Invalid map seed')
    stamp = float((tmp/'mtsClockGame.txt').read_text().strip())
    _require(math.isfinite(stamp) and stamp>0, 'No usable clock')
    return stamp


def survey(world: Path, center: tuple[int,int], radius: int) -> dict[tuple[int,int], Cell]:
    """Read a square at the paused clock via a fully isolated throwaway native map."""
    x,y = center
    _require(all(type(a) is int for a in (x,y,radius)) and 0<=radius<=320 and
             max(abs(x),abs(y))<=1000000, 'Invalid survey bounds')
    with tempfile.TemporaryDirectory(prefix='terrain-read-') as tmp:
        tmp = Path(tmp)
        t = _prepare(Path(world), tmp)
        (tmp/'survey-spec.txt').write_text(f'{x} {y} {radius} {t:.6f}\n')
        _run(tmp, '--survey')
        result = {}
        with (tmp/'survey.txt').open() as f:
            for line in f:
                a,b,*data=map(int,line.split())
                _require(abs(a-x)<=radius and abs(b-y)<=radius, 'Misdirected terrain')
                result[a,b]=Cell(*data)
        _require(len(result)==(2*radius+1)**2, 'Incomplete terrain')
        return result



# Stable object IDs in the study's OneLifeData7 snapshot. Major structures
# provide stronger evidence of an established camp than a lone dropped tool.
INFRASTRUCTURE = {
    237, 247, 249, 250,  # oven
    238, 281, 282, 293, 294, 299,  # kiln
    303, 304, 305,  # forge
    662, 663, 664, 665, 1097, 1098, 1861, 1862, 3031,  # wells
    2230,  # Newcomen tower
}
WORKSHOP = {71, 74, 82, 85, 233, 235, 236, 288, 334, 346, 850, 857, 1006, 1407, 1417}
STRUCTURES = {154, 155, 156, 213, 228, 229, 231, 1136, 1886, 1887, 1888}
POSITIONS = re.compile(r'positions(?:\.\d{8}T\d{6}Z(?:-\d+)?)?\.jsonl(?:\.\d+)?(?:\.gz)?$')
CLEARANCE = 18


def _near(a, b, radius):
    return abs(a[0]-b[0]) <= radius and abs(a[1]-b[1]) <= radius


def _occupation(run, start, fallback):
    """Center of activity, excluding earlier colonies and carried infants.

    One player waiting in place for many years should not dominate a camp.
    Bucket positions by four tiles, then weigh a 20 by 20 neighborhood.
    """
    visits = Counter()
    for path in sorted((Path(run)/'logs').glob('*/positions*.jsonl*')):
        if not POSITIONS.fullmatch(path.name):
            continue
        with (gzip.open if path.suffix == '.gz' else open)(path, 'rt') as stream:
            for line in stream:
                row = json.loads(line)
                if 'players' not in row or row['turn'] <= start:
                    continue
                for pid, x, y, age, *_ in row['players']:
                    if age >= 3:
                        visits[pid, int(x), int(y)] += 1
    if not visits:
        return fallback, 0
    bins = Counter()
    for (_, x, y), n in visits.items():
        for i in range(x//4-2, x//4+3):
            for j in range(y//4-2, y//4+3):
                bins[i,j] += min(25, n)
    bx, by = min(bins, key=lambda p: (-bins[p], math.dist((p[0]*4+2,p[1]*4+2),fallback), p))
    points = [(x,y,min(n,25)) for (_,x,y),n in visits.items() if _near((bx,by),(x//4,y//4),2)]
    den = sum(n for x,y,n in points)
    center = tuple(round(sum(p[i]*p[2] for p in points)/den) for i in range(2))
    return center, sum(visits.values())


def _camp(cells, center):
    sites = {}
    for xy, c in cells.items():
        if not _near(xy, center, 22):
            continue
        if c.base in INFRASTRUCTURE:
            sites[xy] = 9
        elif c.base in WORKSHOP:
            sites[xy] = 3
        elif c.base in STRUCTURES or c.floor:
            sites[xy] = 1
    if not sites:
        return center
    def evidence(xy):
        cluster = sum(v for p,v in sites.items() if _near(p,xy,6))
        return (cluster + sites[xy] - math.dist(xy,center)/2, sites[xy], xy)
    best = max(sites, key=evidence)
    return best if evidence(best)[0] >= 4 else center


def _counts(sources, radius):
    # Fast coarse filter only. The winning site still requires verified walking
    # paths to resources for each of the three separate starting tiles.
    counts = Counter()
    for x,y in sources:
        for i in range(x-radius, x+radius+1):
            for j in range(y-radius, y+radius+1):
                counts[i,j] += 1
    return counts


def _routes(cells, origin, trio):
    # Four-direction travel is conservative. A blocked resource can be used
    # from the neighboring tile. Count distinct sources, never total uses.
    queue = deque([(origin,0)])
    seen = {origin}
    food = {}
    water = None
    while queue:
        (x,y),d = queue.popleft()
        for p in ((x+1,y), (x-1,y), (x,y+1), (x,y-1)):
            c = cells.get(p)
            if not c or c.hazard:
                continue
            if c.food and d+1 <= 18:
                food.setdefault(p, d+1)
            if c.water and water is None:
                water = d+1
            if c.usable and p not in seen and d+1 < CLEARANCE:
                seen.add(p)
                queue.append((p,d+1))
    near = sum(d <= 10 for d in food.values())
    bushes = sum(cells[p].base == 30 for p in food)
    if water and len(food) >= 6 and near >= 2 and bushes and all(q in seen for q in trio):
        return dict(food18=len(food), food10=near, bushes18=bushes, waterSteps=water)


def _choose(cells, camp, old_tiles, outer):
    food = {p for p,c in cells.items() if c.food}
    water = {p for p,c in cells.items() if c.water}
    bushes = {p for p in food if cells[p].base == 30}
    if len(food) < 6 or not bushes or not water:
        return None
    unsafe = _counts((p for p,c in cells.items() if c.hazard), CLEARANCE)
    far, near = _counts(food,18), _counts(food,10)
    water_at, bushes_at = _counts(water,18), _counts(bushes,18)
    eligible = set()
    for p,c in cells.items():
        if (c.biome == 0 and c.usable and c.oid == c.raw == c.floor == 0 and
                60 <= math.dist(camp,p) <= outer and p not in unsafe and
                far[p] >= 6 and near[p] >= 2 and bushes_at[p] and water_at[p] and
                all(math.dist(p,old) >= 50 for old in old_tiles)):
            eligible.add(p)
    def candidates():
        for x,y in eligible:
            points = tuple((x+u,y+v) for u,v in OFFSETS)
            if not all(p in eligible for p in points):
                continue
            # Cap the benefit of an exceptional patch. Prefer a discoverable
            # settlement over an abundance of food far from earlier activity.
            score = (min(10,min(far[p] for p in points)) +
                     2*min(4,min(near[p] for p in points)) +
                     2*min(3,min(bushes_at[p] for p in points)))
            distance = max(abs(math.dist(p,camp)-72) for p in points)
            yield distance/6-score, points
    for _,trio in sorted(candidates()):
        # Require the full threat buffer to be within the surveyed square.
        if any((x+i,y+j) not in cells for x,y in trio for i in (-CLEARANCE,CLEARANCE)
               for j in (-CLEARANCE,CLEARANCE)):
            continue
        routes = []
        for p in trio:
            info = _routes(cells,p,trio)
            if not info:
                break
            routes.append(info)
        if len(routes)==3:
            return dict(tiles=[f'{x},{y}' for x,y in trio], camp=list(camp),
                        distances=[round(math.dist(p,camp),1) for p in trio],
                        resources=routes, hazardClearance=CLEARANCE,
                        searchDistance=outer)
    return None


def select(world: Path, run: Path, cohorts: list[dict]) -> dict:
    """Select one new trio. Return audit data for the operator only."""
    _require(bool(cohorts) and all(len(c['tiles']) == 3 for c in cohorts),
             'Expected prior cohorts with three founder tiles each')
    old_tiles = [tuple(map(int,v.split(','))) for c in cohorts for v in c['tiles']]
    _require(all(len(p)==2 for p in old_tiles), 'Unexpected founder coordinates')
    center, observations = _occupation(run, cohorts[-1]['start'], old_tiles[-3])
    # The initial survey covers even an infrastructure cluster offset by
    # 22 tiles from the activity center and a full 18-tile safety margin.
    first = survey(world, center, 130)
    camp = _camp(first, center)
    for outer in (90, 145, 230):
        terrain = first if outer==90 else survey(world, camp, outer+CLEARANCE)
        result = _choose(terrain, camp, old_tiles, outer)
        if result:
            result.update(activityCenter=list(center), positionSamples=observations)
            return result
    raise RuntimeError('No verified safe and provisioned trio within 230 tiles of camp')


if __name__=='__main__':
    if len(sys.argv)!=3 or sys.argv[1]!='graves':
        raise SystemExit('Usage: select_site.py graves /path/to/world')
    print(json.dumps(graves(Path(sys.argv[2])),separators=(',', ':')))
