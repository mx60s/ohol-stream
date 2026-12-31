"""Copy one sealed interrupted long game. Never write to the source volume."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import tarfile

PILOT = 'v38-89-west'
GAIN = 0

# Refused requests stopped these exact batches before any native move.
# New ordinary budget, stop-request and deadline saves do not require new pins.
REFUSED = {
    4268: (
        '8eca6a1737b323590af456bb9c440dca26b0a788fadfbeacf900be546445a421',
        'ce3c922d0a77bcb51f45a90549d905930bb3d6179d08d7222d23c12ddb8e7142',
        '1e1439c5342cc5e7aec5e3b84f55730aadd674f200281750a32c6183ffe054d6',
        4267, 1796698240.8, 0),
    14291: (
        '3ab667c1beb5e5f18f63b01dd2606d8314ebed52d8fe048507375d5e434ce439',
        'adae18ea9537376b3996c79998e4be3fdc3f225b47f8b2586fc5e8179db4524f',
        '63052cd6dacb41f65a2363fd30ab5326103b3093e25411fc7fb48b709a027160',
        14287, 1796722271.488, 11027),
    6911: (
        '4f0fc31b9e1ba844f2a87d54b5cd13c1cdd5b9a131edf1603037107bd11e5dfa',
        'f6b4572ed8050180af8057c8879cf72ef92a76133caaa0086764a7ce241b2621',
        '30394bb634c85d66222783539c0645baf84f518c8f97983c4d3ef2b4f4dcb25e',
        6909, 1796704574.607, 4268),
}

def verify_refusal(folder, source, status):
    # Archive, final and identity must describe the same interrupted session.
    assert status['runId']=='v38-89-west-r1-my6j8hi7' and status['mock'] is False
    assert status['failed'] is True and status['stopReason']=='request-refused'
    assert status['phase']=='stopped' and status['alive']==24 and status['calls']['missingCost']==0
    sig,final,identity,acts,clock,parent=REFUSED[status['turn']]
    assert source==sig and status['gameTime']==clock
    assert hashlib.sha256((folder/'final.json').read_bytes()).hexdigest()==final
    assert hashlib.sha256((folder/'identity.json').read_bytes()).hexdigest()==identity
    assert (status.get('checkpoint') or {}).get('turn',0)==parent
    return acts

def verify_frame(folder, status):
    # Position samples are emitted at act-end. A canceled decision batch has
    # no new sample. Never infer a position from an unexecuted request.
    location=folder/'logs'/Path(status['eventsDir']).name
    assert location.resolve()==location and location.name.startswith(status['runId']+'-')
    live=location/'positions.jsonl'
    assert live.is_file()
    files=[live]+sorted(location.glob('positions.*.jsonl'),reverse=True)
    for path in files:
        if not path.stat().st_size:continue
        with path.open('rb') as f:
            f.seek(max(0,path.stat().st_size-2**20))
            data=f.read()
        assert data.endswith(b'\n')
        last=json.loads(data.rstrip(b'\n').rsplit(b'\n',1)[-1])
        assert last['turn'] in (status['turn'],status['turn']-1)
        assert last['t']<=status['now'] and abs(last['gameTime']-status['gameTime'])<.002
        assert last['players'] and not last.get('terminal')
        return
    raise AssertionError('No end-of-act position sample')

def clone(g, expected, *, src, seconds, mock=False, game=None, local=False, receipt=None):
    assert __debug__ and g == PILOT
    assert src is not None and re.fullmatch("[0-9a-f]{64}",expected)
    if game is None:game=Path('/output')/g
    if src is None:
        release=Path('/opt/client/release.json').read_bytes()
        assert expected==hashlib.sha256(release).hexdigest()
        plan=json.loads(release)['study66']
        assert plan['game']==g and plan['mapSeed']=='4166624042 2565079105'
        assert game.resolve()==game and not (game/'runs').exists()
        game.mkdir(parents=True,exist_ok=True)
        cohorts=[dict(tiles=plan['spawnTiles'],profiles=plan['profileByBirthSlot'],start=0)]
        from seed_tiles import seed_tiles
        seed_tiles(game,cohorts[0]['tiles'],plan['mapSeed'])
        with (game/'succession.json').open('x') as out:
            json.dump(dict(seconds=seconds,sourceTurn=0,priorDuration=0,extinct=False,cohorts=cohorts),out)
        return dict(source=expected,round=0,olderTurns=[],priorStart=None,extinct=False,cohort=1,tiles=cohorts[0]['tiles'])
    src = src.parent.parent.resolve(strict=True)/g/'complete.tar.gz'
    assert src.resolve() == src and src.is_file() and 0 < src.stat().st_size < 130 * 2**30
    assert game.resolve() == game and not (game/'runs').exists()
    if not local:
        seal = src.with_name('complete.sha256')
        assert seal.resolve() == seal and seal.stat().st_size < 128
        sign, name = seal.read_text().split()
        assert name == src.name and re.fullmatch('[0-9a-f]{64}', sign)
        if expected is not None:
            assert expected == sign
        expected = sign
    prefix = f'{g}/runs/{g}/'
    dest = game / 'runs' / g
    previous = game / 'origin'
    import capsule
    archive,check=capsule.select(src,expected,receipt)
    sig=expected
    def unpack(stream):
        size = count = 0
        for e in stream:
            if e.name.startswith(prefix):
                rel, base = e.name[len(prefix):], dest
                if rel == 'STOP':
                    continue
            elif e.name.startswith(g+'/verified-index/'):
                rel,base=e.name[len(g+'/verified-index/'):],Path('/tmp')/('public-prefix-'+sig)
                assert rel=='done' or re.fullmatch(r'a[0-9]{2}[.]\d{1,4}[.]bin',rel)
            elif e.name.startswith((g + '/provenance/', g + '/origin/')) or e.name in {
                    g + '/' + name for name in ('receipts.jsonl','compression.jsonl','wording.jsonl','client.log','resumed.json','succession.json','site.json','grave-migration.json')}:
                rel, base = e.name[len(g)+1:], previous
            else:
                continue
            count += 1
            size += e.size
            if count%256==1: assert shutil.disk_usage(game.anchor).free>20*2**30
            assert e.isfile() and e.size >= 0 and size <= 350 * 2**30 and count <= 600000
            assert all(s not in ('', '.', '..', 'STOP', 'NEXT') for s in rel.split('/'))
            path = base / rel
            assert path.resolve() == path and base in path.parents
            path.parent.mkdir(parents=True, exist_ok=True)
            with stream.extractfile(e) as inp, path.open('xb') as out:
                shutil.copyfileobj(inp, out)
            assert e.size == path.stat().st_size
            os.utime(path, (e.mtime,e.mtime))
    capsule.stream_archive(archive,check,unpack)
    prior = json.loads((dest/'final.json').read_bytes())
    assert 0 < prior['alive'] <= 24 and prior['cohort']==1
    assert prior['turn'] >= 23541 and prior['stopReason']=='deadline' and not prior['failed']
    if prior['turn']==11027:
        assert hashlib.sha256((dest/'final.json').read_bytes()).hexdigest()=='c1eb64d1c82a71275975d75ad30088c42ed806b65006fd1b98a4b13afc5ed0ad'
        assert prior['now']==1798515381197 and prior['startedAt']==1798504876805
        assert prior['model']=='deepseek/deepseek-v4.1-flash' and prior['alive']==24 and prior['births']==159
        assert prior['stopReason']=='budget-stop' and not prior['failed']
    else:
        assert prior['turn']>11027 and prior['model']=='deepseek/deepseek-v4.1-flash-1214'

    settings = json.loads((dest/'identity.json').read_bytes())
    assert settings['id'] == prior['id'] == g and prior['mock'] is settings['mock'] and (mock or not prior['mock'])
    assert re.fullmatch(re.escape(g)+r'-r1-[a-z0-9]{1,32}',prior['runId'])
    assert settings['trialGain'] == GAIN
    assert settings['clientSha256'] == hashlib.sha256((previous/'provenance/client.sha256').read_bytes()).hexdigest()
    assert settings['frozenSha256'] == hashlib.sha256((previous/'provenance/frozen.sha256').read_bytes()).hexdigest()
    assert settings['durationSeconds']==prior['durationSeconds'] and 1<=prior['durationSeconds']<=43200
    assert prior['phase']=='stopped'
    state=json.loads((dest/'logs/research/turn-state.json').read_bytes())
    assert state['phase'] in ('idle','stopped') and state['n']==prior['turn']
    assert state['admissions']['runId']==prior['runId']
    assert 0 < state['counters']['totalActs'] <= prior['turn']
    if prior['alive']:verify_frame(dest,prior)
    if prior['stopReason']=='request-refused':
        assert state['phase']=='idle' and state['counters']['totalActs']==verify_refusal(dest,sig,prior)
        if prior['turn']==14291:
            assert hashlib.sha256((previous/'receipts.jsonl').read_bytes()).hexdigest()=='dbfcd916a87ea681f4a3c00fb9c2a98b05054d5ceb85a500c2709f882d73c07c'
            assert state['counters']['missedTurns']==0
            for name,pin in {'logs/research/turn-state.json': '8d24dc42eba1bcec8dcdc6ac9990c169a06a52911a491f03e14745c46674df01', 'logs/research/lives.snapshot.json': '60626b186df6405306cc441a1c63788992aa48343f41d90dd9e5259efc6086ed', 'logs/research/current-run.json': 'de9d6a538b4200c4c856f3dc9f4ee6ee75b628ee28b31e65a571324f46bb58cb', 'world/mtsClockNow.txt': 'e78bdabff44f71ce62bb552cdfe1826f42bd4a97598965c89fe1ca92d18b7b93', 'world/mtsClockGame.txt': 'd98516b1e246b877e3a8494c81c95442d8974d96772aba17f0faa9f577c308a8', 'world/playerSaves.txt': '07e4e97406c9009b52eefd63c5e98d303f2718b39fa363acbc68f6fadadca015'}.items():
                assert hashlib.sha256((dest/name).read_bytes()).hexdigest()==pin
        if prior['turn']==6911:
            assert hashlib.sha256((previous/'receipts.jsonl').read_bytes()).hexdigest()=='30191f43298a3d95469683fe1d6b009fd6fd114fa8af93ca6a4066d5c531007d'
            for name,pin in {
                'logs/research/turn-state.json': '29d04903cdd59ea02d9b23d548679186722f9544a929828740c01231ae9427a6',
                'logs/research/lives.snapshot.json': '15f9fcac4f44ec667841c62328bde383e6853316cf7d3bff3b8d507ea0c088b6',
                'logs/research/current-run.json': 'bb0d8c043e3fd232389ff8d974fcea7af62b7fe38220cd3bdf61c2fe75866d7f',
                'world/mtsClockNow.txt': '2aa008616d8321fd4f47fcaa15def105d52b3df7507ee86520dfdddcddc48b90',
                'world/mtsClockGame.txt': '0fa4c90f21b3f4f3666eb39e8ceae1a6d2995af6dbc7b217726aff006d88a507',
                'world/playerSaves.txt': 'de7d8af68aee558f1d8a11dbf654bad6673fd938487debe4d83b051412764354',
            }.items():
                assert hashlib.sha256((dest/name).read_bytes()).hexdigest()==pin
    else:
        # Controller errors are distinct from the client's final save status.
        # A normal credit stop must have a clean final save and exact bodies.
        assert prior['failed'] is False
        assert prior['stopReason'] in ('deadline','extinction','stop-request','budget-stop') or (mock and prior['mock'] and prior['stopReason']=='mock-complete')
    assert prior['deadline']-prior['startedAt']==prior['durationSeconds']*1000 and prior['now']>=prior['startedAt']
    sourceTurn=prior['turn']
    assert sourceTurn>0 and 0<=prior['alive']<=24 and prior['alive']==prior['births']-prior['deaths']
    assert (prior['stopReason']=='extinction') == (prior['alive']==0)
    assert 0<=prior['calls']['reportedCostUsd']<=120 and settings['personalitySteering'] is False
    # Prepaid balance plus the unchanged per-session spend guard apply from s007.
    assert 0 <= prior['priorCostUsd'] < float('inf')
    assert prior['calls']['missingCost']==0
    assert not (game/'STOP').exists() and not (dest/'STOP').exists()
    assert not (game/'NEXT').exists() and not (dest/'NEXT').exists()
    assert not (dest/'segments'/str(sourceTurn)).exists()
    assert (previous/'receipts.jsonl').is_file()
    # Verify the entire chain of older save references before new writes.
    chain=[]
    older=prior
    origin=previous
    while older.get('checkpoint'):
        ck=older['checkpoint']
        turn=ck['turn']
        assert type(turn) is int and 0<turn<older['turn'] and ck['admitted']
        meta=dest/'segments'/str(turn)
        raw=(meta/'final.json').read_bytes()
        assert hashlib.sha256(raw).hexdigest()==ck['finalSHA']
        older=json.loads(raw)
        assert older['turn']==turn and older['runId']==prior['runId']
        assert older['gameTime']==ck['gameTime'] and older['eventsDir'].endswith('/'+ck['source'])
        assert (meta/'lives.snapshot.json').is_file() and (dest/'logs'/ck['source']/'settings.json').is_file()
        receipt=json.loads((origin/'resumed.json').read_bytes())
        assert receipt['round']==turn and re.fullmatch(r'[0-9a-f]{64}',receipt['source'])
        if older['failed'] is True:
            verify_refusal(meta,receipt['source'],older)
        else:
            assert older['failed'] is False
        origin=origin/'origin'
        chain.append(turn)
    expected={str(i) for i in chain}
    assert {d.name for d in (dest/'segments').glob('*')}==expected
    assert not older.get('checkpoint') and older['cohort']==1
    if chain:
        assert (previous/'origin/receipts.jsonl').is_file()
        assert json.loads((previous/'resumed.json').read_bytes())['round']==chain[0]
    info = dict(source=sig, round=prior['turn'], olderTurns=chain, priorStart=prior['startedAt'],
                priorEnd=prior['now'], decoder='xgrammar compact JSON')
    with (game/'resumed.json').open('x') as dst:
        json.dump(info,dst)
    cache=Path('/tmp')/('public-prefix-'+sig)
    if (cache/'done').exists():
        index,report=json.loads((cache/'done').read_bytes())
        assert index['phase']=='finished' and index['round']==prior['turn']==report['round']
        assert index['run']=='pilot-'+g and report['fixture']==prior['mock']
        for fn,sha in index['fileDigests'].items():
            assert re.fullmatch(r'a[0-9]{2}[.]\d{1,4}[.]bin',fn) and hashlib.sha256((cache/fn).read_bytes()).hexdigest()==sha
        cache.rename(cache.with_name('public-prefix-'+hashlib.sha256((dest/'final.json').read_bytes()).hexdigest()))
    import sys
    sys.path.insert(0,'/opt/spawn')
    import select_site
    world=dest/'world'
    extinct=prior['alive']==0
    rotation=[[3,4,5],[1,2,0],[0,2,4],[1,3,5]]
    cohorts=settings.get('cohorts',[dict(tiles=['-513,257','-508,257','-509,253'],profiles=rotation[0],start=0)])
    if extinct:
        site=select_site.select(world,dest,cohorts)
        cohorts.append(dict(tiles=site['tiles'],profiles=rotation[len(cohorts)%4],start=sourceTurn))
        (game/'site.json').write_text(json.dumps(site))
    plan=dict(seconds=seconds,sourceTurn=sourceTurn,priorDuration=prior['durationSeconds'],extinct=extinct,cohorts=cohorts)
    (game/'succession.json').write_text(json.dumps(plan))
    from ledger import prepare
    (game/'grave-migration.json').write_text(json.dumps(prepare(dest)))
    center=tuple(map(int,cohorts[-1]['tiles'][0].split(',')))
    cells=select_site.survey(world,center,110)
    with (dest/'tiles-base.jsonl').open('a') as base:
        json.dump({'turn':sourceTurn+1,'tiles':[[x,y,c.biome,c.floor,c.base if c.oid>0 else 0] for (x,y),c in cells.items()]},base,separators=(',',':'))
        base.write('\n')
    return dict(**info,deferred=archive!=src,extinct=extinct,cohort=len(cohorts),tiles=cohorts[-1]['tiles'])
