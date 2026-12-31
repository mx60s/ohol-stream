"""Read-only handoff evidence. This is also used by audit.sh inside a writer."""
import hashlib, json
from pathlib import Path

def closed_lines(path):
    with path.open('rb') as f:
        for line in f:
            if line.endswith(b'\n'):
                yield json.loads(line)

def handoff(directory,rec,status):
    # Verify the sealed boundary even after one of the restored people dies.
    key=rec['turn']
    prior=(directory/'segments'/str(key)/'final.json').read_bytes()
    assert hashlib.sha256(prior).hexdigest()==rec['finalSHA'], 'Previous final report digest changed'
    old=json.loads(prior)
    assert old['turn']==key and abs(old['gameTime']-rec['gameTime'])<0.001, 'Clock mismatch'
    assert old['id']==status['id'] and old['runId']==status['runId']==rec['runId']
    assert old['model']==status['model'] and rec['verified'] and not rec.get('founderBirths')
    assert old['phase']=='stopped' and old['failed'] is False and old['stopReason']=='deadline'
    assert status['checkpoint']['turn']==key and status['checkpoint']['admitted']
    assert status['turn']>=key and status['gameTime']>=rec['gameTime']-0.001
    supplied=set(rec['restored'])
    assert len(supplied)==len(rec['restored'])==old['alive']==old['births']-old['deaths']
    assert status['births']>=old['births'] and status['deaths']>=old['deaths']
    # Read the snapshot before and after the journal. A snapshot rotation is safe to retry.
    d=directory/'logs/research'
    for _ in range(3):
        snap=(d/'lives.snapshot.json').read_bytes()
        updates=list(closed_lines(d/'lives.journal.jsonl'))
        if snap==(d/'lives.snapshot.json').read_bytes():break
    else:raise RuntimeError('Roster rotated. Retry the read-only audit.')
    people={x['playerId']:x for x in json.loads(snap)+updates}
    present={i for i,x in people.items() if x['bornAt']<=old['now'] and (x.get('diedAt') is None or x['diedAt']>old['now']) and (x.get('lostAt') is None or x['lostAt']>old['now'])}
    assert supplied==present,'Player IDs at the save do not match the restored roster'
    return dict(saved=key,roster=len(present),clock='matched',prior_sha='matched')

def connection_report(rows):
    opened={};resumed=set();ms=[];changed=[];lost=0
    for x in rows:
        k=(x.get('agentId'),x.get('playerId'))
        if x.get('event')=='connection-lost':
            opened.setdefault(k,x['t'])
        if x.get('event')!='reconnected':continue
        if x.get('sameProcess') is False and x.get('clean') and x.get('memory')=='restored':resumed.add(x['playerId'])
        if k in opened:
            ms.append(x['t']-opened.pop(k))
            changed.extend(x.get('changed') or [])
            lost+=int(x.get('memory')!='kept')
    return resumed,dict(restored_clean=len(resumed),later_reconnects=len(ms),max_ms=max(ms,default=0),unmatched_losses=len(opened),memory_not_kept=lost,position_changes=changed.count('position'))

def verify_live_handoff(path):
    run=Path(path)
    r=json.loads((run/'reconnected.json').read_bytes())
    s=json.loads((run/'status.json').read_bytes())
    print('Save comparison',handoff(run,r,s),flush=True)
    log=run/'logs'/Path(s['eventsDir']).name
    import projection
    returning,summary=connection_report(projection.stream(log,'outages',True))
    print('Connections',summary,flush=True)
    assert set(r['restored'])==returning,'Inspect the initial reconnect events'
