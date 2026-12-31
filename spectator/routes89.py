"""Read-only data source for the original OHOL camera at /stream.html.

make_app receives an async function returning one complete public frame.
No game sockets, log access, control routes, model calls or credentials.
"""
import asyncio
from bisect import bisect_right
from collections import deque
import gzip
import hashlib
import json
import math
import re
import time

from fastapi import FastAPI, HTTPException, Query, Request
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import Response, StreamingResponse

RUN = 'pilot-v38-89-west'
MODEL = 'deepseek/deepseek-v4.1-flash-1214'
STALE_MS = 45_000
MAX_STREAMS = 12
MAX_OPENS_PER_MINUTE = 72
STREAM_SECONDS = 120
PING_SECONDS = 12
POLL_SECONDS = 1
FRAME_CACHE_SECONDS = .4


def _pick(row, keys):
    """Restrict wire records to the viewer's public scalar fields."""
    return {k: row[k] for k in keys.split() if k in row and
            (row[k] is None or type(row[k]) in (str, int, bool) or
             type(row[k]) is float and math.isfinite(row[k]))}


def _flower(row, out):
    if isinstance(row.get('flower'), dict):
        out['flower'] = _pick(row['flower'], 'shape color label')
    return out


def _person(row):
    core = _pick(row, 'agentId lifeId lineageId name age female x y held')
    player = _flower(row, dict(core, **_pick(row, 'id displayId moving dying homesick')))
    if isinstance(row.get('condition'), dict):
        player['condition'] = _pick(row['condition'], 'kind name')
    agent = dict(core, playerId=row['id'], **_pick(row, 'lifeIndex status motherId eveId generation '
                                                  'food foodCapacity heat lastAction lastSaid thinking'))
    agent.setdefault('status', 'alive')
    return player, agent


def _life(row):
    out = _pick(row, 'lifeId agentId lifeIndex playerId name female displayId lineageId motherLifeId '
                     'motherPlayerId generation bornAt ageAtBirth birthX birthY diedAt ageAtDeath '
                     'deathReason lostAt presumedEndAt status updatedAt timeScale')
    out['runId'] = RUN
    out['childLifeIds'] = [k for k in row.get('childLifeIds') or []
                           if type(k) is str and k.startswith(RUN + ':')]
    out['updatedAt'] = max(out.get(k) or 0 for k in ('bornAt', 'diedAt', 'lostAt', 'updatedAt'))
    return _flower(row, out)


def _events(rows):
    # The source supplies only public action descriptions. Never forward the
    # submitted tool envelope, inference notes, goals, or generic system text.
    allowed = {'say': 'playerId x y', 'birth': 'playerId motherId eve',
               'death': 'playerId age reason', 'action': 'playerId'}
    by_seq = {}
    for row in rows:
        kind = row.get('kind')
        seq = row.get('seq')
        if kind not in allowed or type(seq) is not int or seq < 1:
            continue
        event = _pick(row, 'seq t kind agentId playerId name text')
        data = row.get('data')
        if isinstance(data, dict):
            extra = event['data'] = _pick(data, allowed[kind])
            if kind == 'action' and type(data.get('emote')) is str and data['emote'] in (
                    'happy mad angry sad devious joy blush hubba ill yoohoo hmph love oreally shock point wait wave here upyours'.split()
                ) and row.get('text')=='emote '+data['emote']:
                extra['emote']=data['emote']
            if kind == 'say' and isinstance(data.get('heardBy'), list):
                extra['heardBy'] = [s for s in data['heardBy'] if type(s) is str and re.fullmatch('a[0-9]{2}', s)]
        by_seq[seq] = event
    return [by_seq[k] for k in sorted(by_seq)[-500:]]


def _encode(data):
    return json.dumps(data, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode()


class _Body:
    """Encode large shared responses once per frame, outside the request loop."""
    def __init__(self, data):
        self.raw = _encode(data)
        self.zipped = gzip.compress(self.raw, compresslevel=2, mtime=0) if len(self.raw) >= 2048 else None
        self.etag = 'W/"' + hashlib.sha256(self.raw).hexdigest() + '"'

    def serve(self, request):
        headers = {'Cache-Control': 'private, no-cache', 'ETag': self.etag, 'Vary': 'Accept-Encoding'}
        if request.headers.get('if-none-match') == self.etag:
            return Response(status_code=304, headers=headers)
        payload = self.raw
        if self.zipped:
            for item in request.headers.get('accept-encoding', '').lower().split(','):
                codec, _, params = item.strip().partition(';')
                if codec.strip() == 'gzip' and not re.fullmatch(r'\s*q\s*=\s*0(?:\.0*)?\s*', params):
                    payload = self.zipped
                    headers['Content-Encoding'] = 'gzip'
                    break
        return Response(payload, media_type='application/json', headers=headers)


def _json(data):
    return Response(_encode(data), media_type='application/json', headers={'Cache-Control': 'no-store'})


def _frame_key(frame):
    # Corrections to a paused frame can add a meter without advancing time.
    return (frame['round'], frame['now'], frame['phase'],
            tuple((p.get('id'),p.get('food'),p.get('foodCapacity')) for p in frame['players']))


class _View:
    def __init__(self, frame, previous):
        self.key = _frame_key(frame)
        self.round, self.now, self.phase = self.key[:3]
        self.started = frame['startedAt']
        self.active = frame.get('activeMs')
        self.players, self.agents = [], []
        for row in frame['players']:
            player, agent = _person(row)
            self.players.append(player)
            self.agents.append(agent)
        self.stats = _pick(frame['stats'], 'alive totalBirths totalDeaths maxGeneration families')
        self.focus = _pick(frame.get('focus') or {}, 'agentId lifeId since')
        self.events = _events(frame['events'])
        self.lives = sorted((_life(r) for r in frame['lives']), key=lambda r: (r['updatedAt'], r['lifeId']))
        self.updated = [r['updatedAt'] for r in self.lives]
        inv = [dict(_pick(r, 'item objectId lifeId name t'), runId=RUN) for r in frame.get('inventions') or []]
        self.inventions = sorted(inv, key=lambda r: r['t'], reverse=True)
        self.names = {str(k): v for k, v in frame['names'].items() if str(k).isdigit() and type(v) is str}
        self.objects = previous.objects if previous and self.names == previous.names else _Body({'names': self.names})
        cells = [c for c in frame['cells'] if isinstance(c, (list, tuple)) and len(c)==5 and
                 all(type(x) is int for x in c)]
        visible = {str(k) for c in cells for k in c[3:] if k > 0}
        self.map = _Body(dict(runId=RUN, cells=cells, names={k:self.names[k] for k in sorted(visible) if k in self.names}))
        # OHOL's minimap samples biomes at the lower corner of each 2x2 block.
        small = {}
        for x,y,biome,_,_ in cells:
            if biome >= 0:
                small.setdefault((x//2*2, y//2*2), biome)
        self.minimap = _Body(dict(runId=RUN, block=2, cells=[[x,y,k,0,0] for (x,y),k in small.items()]))

    def state(self, unavailable=False):
        ended = self.phase == 'stopped' and self.stats.get('alive') == 0
        status, reason = 'running', None
        if ended:
            status, reason = 'halted', 'Colony ended'
        elif self.phase != 'playing':
            status, reason = 'paused', 'Between sessions'
        elif unavailable or time.time()*1000 - self.now > STALE_MS:
            status, reason = 'paused', 'Feed delayed'
        label = f'West 89 · DeepSeek Flash 1214 · Round {self.round:,}'
        if reason:
            label += ' · ' + reason
        run = dict(id=RUN, label=label, model=MODEL, round=self.round, startedAt=self.started, status=status,
                   memoryMode='per-life', targetPopulation=24, continuous=True,
                   pauseReason=reason if status=='paused' else None, haltReason=reason if ended else None)
        if type(self.active) in (int,float) and math.isfinite(self.active) and self.active >= 0:
            run['activeMs'] = self.active
        return dict(now=self.now, round=self.round, run=run, stats=self.stats, players=self.players,
                    agents=self.agents, focus=self.focus, story=None, traitDims=[])


class _Feed:
    def __init__(self, frame):
        self.frame = frame
        self.lock = asyncio.Lock()
        self.view = None
        self.expires = 0
        self.delayed = False
        self.opened = deque()
        self.active = 0

    async def get(self):
        async with self.lock:
            if time.monotonic() >= self.expires:
                try:
                    frame = await self.frame()
                    if frame.get('runId', RUN) != RUN or (self.view and frame['round'] < self.view.round):
                        raise ValueError('unexpected run or round')
                    key = _frame_key(frame)
                    if not self.view or self.view.key != key:
                        self.view = await asyncio.to_thread(_View, frame, self.view)
                    self.delayed = False
                except Exception:
                    # The old frame remains usable. No exception detail from
                    # the upstream process should cross the public boundary.
                    self.delayed = True
                self.expires = time.monotonic() + FRAME_CACHE_SECONDS
            if self.view is None:
                raise HTTPException(503, 'Waiting for the first confirmed frame', headers={'Retry-After':'2'})
            return self.view

    async def messages(self, cursor):
        start = last = time.monotonic()
        yield b'retry: 3000\n\n'
        while time.monotonic() - start < STREAM_SECONDS:
            events = (await self.get()).events
            lines = []
            for row in events:
                if row['seq'] > cursor:
                    cursor = row['seq']
                    lines.append(b'id: %d\ndata: ' % cursor + _encode(row) + b'\n\n')
            if lines:
                last = time.monotonic()
                yield b''.join(lines)
            elif time.monotonic() - last >= PING_SECONDS:
                last = time.monotonic()
                yield b': keepalive\n\n'
            await asyncio.sleep(POLL_SECONDS)


class _Stream(StreamingResponse):
    def __init__(self, feed, cursor):
        self.feed = feed
        super().__init__(feed.messages(cursor), media_type='text/event-stream',
                         headers={'Cache-Control':'no-store, no-transform','X-Accel-Buffering':'no'})

    async def __call__(self, scope, receive, send):
        now = time.monotonic()
        while self.feed.opened and self.feed.opened[0] <= now-60:
            self.feed.opened.popleft()
        if self.feed.active >= MAX_STREAMS or len(self.feed.opened) >= MAX_OPENS_PER_MINUTE:
            return await Response(status_code=429, headers={'Retry-After':'5'})(scope, receive, send)
        self.feed.active += 1
        self.feed.opened.append(now)
        try:
            await super().__call__(scope, receive, send)
        finally:
            self.feed.active -= 1


class _Atlas:
    """Share one immutable picture per source revision. Don't let a retry erase discoveries."""
    def __init__(self, load):
        self.load = load
        self.lock = asyncio.Lock()
        self.until = 0
        self.raw = self.compact = self.expanded = None
        self.turn = self.size = 0

    @staticmethod
    def validate(raw):
        assert type(raw) is bytes and len(raw) <= 2_000_000
        data = json.loads(gzip.decompress(raw))
        assert data['runId'] == RUN and type(data['turn']) is int and data['turn']>=60448
        end = prev = None
        count = 0
        for row in data['rows']:
            x,y,biome,n = row
            assert all(type(k) is int for k in row) and 0 < n <= 2_000_000
            assert abs(x)<=1e7 and abs(y)<=1e7 and -1<=biome<=255
            assert prev is None or y>prev or (y==prev and x>=end)
            if biome<0:row[2]=7
            end,prev = x+n,y
            count+=n
        assert 0 < count == data['count'] <= 2_000_000
        return data, _Body(dict(runId=RUN,block=1,count=count,rows=data['rows']))

    @staticmethod
    def expand(raw):
        from codec89 import unpack
        return _Body(unpack(raw))

    async def picture(self, compact):
        async with self.lock:
            if time.monotonic() >= self.until:
                try:
                    raw = await self.load()
                    if raw != self.raw:
                        data, body = await asyncio.to_thread(self.validate, raw)
                        if data['turn'] >= self.turn and data['count'] >= self.size:
                            self.raw,self.compact,self.expanded = raw,body,None
                            self.turn,self.size = data['turn'],data['count']
                except Exception:
                    if self.raw is None: raise HTTPException(503,'Waiting for explored terrain')
                self.until = time.monotonic()+8
            if compact:return self.compact
            if self.expanded is None:self.expanded = await asyncio.to_thread(self.expand,self.raw)
            return self.expanded


def make_app(frame, load_atlas=None, camera=None):
    history = _Atlas(load_atlas) if load_atlas else None
    app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
    app.add_middleware(CORSMiddleware, allow_origins=['https://mvonebers.com','https://www.mvonebers.com'],
                       allow_origin_regex=r'https?://(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?',
                       allow_methods=['GET'], allow_headers=['Last-Event-ID'])
    feed = _Feed(frame)

    @app.get('/api/state')
    async def state():
        current = await feed.get()
        data = current.state(feed.delayed)
        # A Jev choice can arrive between frames. Never mutate the shared frame.
        if camera and data['run']['status']=='running':
            try:
                focus = camera(current)
                if focus is not None:
                    data['focus'] = focus
            except Exception as err:
                print('Using frame camera',type(err).__name__,flush=True)
        return _json(data)

    @app.get('/api/map')
    async def world(request: Request):
        return (await feed.get()).map.serve(request)

    @app.get('/api/minimap')
    async def minimap(request: Request, format: str = "cells"):
        if history is not None:
            return (await history.picture(format == "rows")).serve(request)
        return (await feed.get()).minimap.serve(request)

    @app.get('/api/objects')
    async def objects(request: Request):
        return (await feed.get()).objects.serve(request)

    @app.get('/api/inventions')
    async def inventions(limit: int = Query(20, ge=1, le=200)):
        return _json(dict(inventions=(await feed.get()).inventions[:limit]))

    @app.get('/api/lives')
    async def lives(request: Request, since: int = Query(0, ge=0), limit: int = Query(500, ge=1, le=1000)):
        current = await feed.get()
        start = bisect_right(current.updated, since)
        end = min(start+limit, len(current.lives))
        # Include a whole timestamp group, since the viewer advances using
        # only that timestamp and cannot retrieve ties from a second page.
        if end > start:
            end = bisect_right(current.updated, current.updated[end-1], lo=end)
        # The last journal flush may be slightly later than the picture.
        # A timestamp behind the cursor would look like a world reset to the client.
        stamp = max(current.now, current.updated[-1] if current.updated else 0)
        data = dict(lives=current.lives[start:end], now=stamp, more=end<len(current.lives), traitDims=[])
        return _Body(data).serve(request)

    @app.get('/api/lineages')
    async def lineages():
        current=await feed.get()
        grouped={}
        for life in current.lives:
            if life.get('lineageId'):
                grouped.setdefault(life['lineageId'],[]).append(life)
        result=[]
        for family,group in sorted(grouped.items()):
            founder=next((l for l in group if l['lifeId']==family),None)
            if not founder:continue
            alive=[l['lifeId'] for l in group if l.get('status')=='alive']
            ended=all(l.get('status')=='dead' and l.get('diedAt') for l in group)
            result.append(dict(lineageId=family,eveLifeId=founder['lifeId'],eveName=founder.get('name'),
                founderIsEve=not founder.get('motherLifeId'),foundedAt=founder['bornAt'],
                extinctAt=max(l['diedAt'] for l in group) if ended else None,
                living=len(alive),livingLifeIds=alive,totalLives=len(group),
                maxGeneration=max(l.get('generation') or 1 for l in group),meanTraits={}))
        return _json(dict(now=current.now,traitDims=[],lineages=result))

    def lookup(current, life_id):
        if re.fullmatch(RUN+r':[0-9]+',life_id):
            for person in current.lives:
                if person['lifeId']==life_id:return person
        raise HTTPException(404,'Life not found')

    @app.get('/api/lives/{life_id}')
    async def life(life_id: str):
        return _json(lookup(await feed.get(),life_id))

    @app.get('/api/lives/{life_id}/log')
    async def public_log(life_id: str, before: int = Query(0,ge=0), limit: int = Query(100,ge=1,le=1000)):
        current=await feed.get()
        pid=lookup(current,life_id).get('playerId')
        rows=[e for e in reversed(current.events) if pid is not None and e.get('playerId')==pid
              and (not before or e['seq']<before)]
        return _json(dict(lifeId=life_id,events=rows[:limit],nextBefore=rows[limit-1]['seq'] if len(rows)>limit else None))

    @app.get('/api/events')
    async def events(since: int = Query(0, ge=0)):
        return _json(dict(events=[r for r in (await feed.get()).events if r['seq'] > since]))

    @app.get('/api/stream')
    async def stream(request: Request, since: int = Query(0, ge=0)):
        await feed.get()
        last = request.headers.get('last-event-id','')
        cursor = max(since, int(last)) if re.fullmatch('[0-9]{1,18}', last) else since
        return _Stream(feed, cursor)

    return app
