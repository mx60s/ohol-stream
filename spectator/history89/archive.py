"""West 89 profiles. Only extract fields from the already published life logs."""
import asyncio
from collections import OrderedDict
import gzip
import hashlib
import json
import re
import time

ROOT = 'v38-89-west/'
RUN = 'pilot-v38-89-west'
TOOLS = frozenset('look jump think go use drop eat give use_on_person pick_up_baby recall emote say wait remember set_goal'.split())


def roster(raw):
    doc = json.loads(raw)
    people = {}
    for row in doc['agents']:
        key = row['agent']
        pid = row['playerId']
        path = key + '.bin'
        if (type(pid) is not int or not re.fullmatch(r'a[0-9]+\.[0-9]+',key)
            or key != f"{row['agentId']}.{row['lifeIndex']}" or row['lifeId'] != f'{RUN}:{pid}'
            or pid in people):
            raise ValueError('Life identity mismatch')
        digest = doc['fileDigests'].get(path)
        if digest and re.fullmatch('[0-9a-f]{64}', digest):
            people[pid] = row, digest
    return doc['round'], people


def extract(person, digest, blob):
    if not blob or hashlib.sha256(blob).hexdigest() != digest:
        raise ValueError('Archive update in progress')
    doc = json.loads(gzip.decompress(blob))
    rows = []
    for turn in doc['turns']:
        if turn['playerId'] != person['playerId'] or turn['agent'] != person['agent']:
            raise ValueError('Wrong life')
        d = doc['details'].get(str(turn['seq'])) or {}
        if d and (d.get('playerId') != person['playerId'] or d['agent'] != person['agent']):
            raise ValueError('Wrong detail')
        row = {k:turn[k] for k in ('seq','round','t','age','action') if k in turn}
        if turn.get('result') and turn['result'] != 'think [text omitted]':
            row['result'] = turn['result']
        if 'failed' in (turn.get('marks') or []):
            row['failed'] = True
        if turn['kind'] == 'think':
            row['tool'] = 'reflection'
            reflection = d.get('reflection') or {}
            if isinstance(reflection, dict):
                if reflection.get('text'):
                    row['reflection'] = reflection['text']
                if reflection.get('savedGoal'):
                    row['goal'] = reflection['savedGoal']
        else:
            call = (d.get('trace') or {}).get('call') or {}
            tool = call.get('name')
            row['tool'] = tool if tool in TOOLS else 'other'
            if d.get('actionNote'):
                row['intent'] = d['actionNote']
            if tool == 'say' and turn.get('say'):
                row['action'] = turn['say']
            receipt = d.get('recordedTool') or {}
            if receipt.get('stored') and receipt.get('kept', 0)>0 and not receipt.get('rejected'):
                if tool=='remember':
                    row['note'] = receipt['stored']
                    row['action'] = 'Saved a note'
                if tool=='set_goal':
                    row['goal'] = receipt['stored']
                    row['action'] = 'Set a goal'
        rows.append(row)
    if len(rows)!=person['turns']:
        raise ValueError('Incomplete life')
    return dict(lifeId=person['lifeId'], agent=person['agent'], bornAt=person['bornAt'],
                closed=bool(person['diedAt'] or person['lostAt']), rows=rows)


def make_app(get):
    from fastapi import FastAPI, HTTPException
    from starlette.middleware.cors import CORSMiddleware
    from starlette.middleware.gzip import GZipMiddleware
    from starlette.responses import JSONResponse
    app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
    app.add_middleware(GZipMiddleware,minimum_size=1500,compresslevel=3)
    app.add_middleware(CORSMiddleware,allow_origins=['https://mvonebers.com','https://www.mvonebers.com'],
                       allow_methods=['GET'])
    lock = asyncio.Lock()
    slots = asyncio.Semaphore(4)
    cache = OrderedDict()
    current, valid_until = None, 0

    @app.get('/lives/{pid:int}')
    async def life(pid: int):
        nonlocal current, valid_until
        try:
            async with lock:
                if time.monotonic() >= valid_until:
                    current = roster(await asyncio.wait_for(get(ROOT+'agents.json'), timeout=8))
                    valid_until = time.monotonic() + 25
                through, people = current
            if pid not in people:
                return JSONResponse({'pending':True, 'through':through}, headers={'Cache-Control':'public, max-age=15'})
            person, digest = people[pid]
            k = pid, digest, person['diedAt'], person['lostAt']
            if k not in cache:
                async with slots:
                    blob = await asyncio.wait_for(get(ROOT+person['agent']+'.bin'), timeout=10)
                    data = extract(person, digest, blob)
                    cache[k] = data
                    if len(cache)>24:
                        cache.popitem(last=False)
            cache.move_to_end(k)
            data = cache[k]
            return JSONResponse(dict(data,through=through), headers={'Cache-Control':
                'public, max-age=3600' if data['closed'] else 'public, max-age=20'})
        except (KeyError, ValueError, TypeError, OSError, TimeoutError):
            valid_until = 0
            raise HTTPException(503,'Updating archive',headers={'Retry-After':'25'}) from None
    return app
