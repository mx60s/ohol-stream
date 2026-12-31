"""Project the verified fresh or continuing West 89 run to agents.json and one compressed file per life.

    python3 -BI export.py v38-89-west /output /public
    python3 -BI export.py v38-89-west /output --mock-check

The second mode verifies only a mock in memory and has no output path.
"""
import base64, gzip, json, os, pathlib, re, subprocess, sys, tempfile
from pathlib import Path
if not __debug__: raise SystemExit("Assertions required")
HERE=Path(__file__).resolve().parent
sys.dont_write_bytecode=True
sys.path.insert(0,str(HERE))
from projection import sha, obj, regular, project, unique
GAMES=('v38-89-west',)
DURATIONS={'v38-89-west': 43200}
ORIGINAL='deepseek/deepseek-v4.1-flash'
MODEL='deepseek/deepseek-v4.1-flash-1214'
SWITCH_AFTER=11027
SETTINGS={ORIGINAL:'69f545f31412b81c2ee0e5b7986404efb81c894de1ed92d5147115fc7cae088f',MODEL:'1ea89c77d9e2022e10b861b4bc851e90d048b2d0a324132dc7ed9f7157aa7f58'}
COMMIT='9b360beeb8fc8a772b727f4e55cdcebe7aa3a26c'
SYSTEM='67f912268790a6283dc53ed500d00ba7e3818606318d9a7f29ab88e56b9e9e04'
MAPS={'v38-89-west': (13, '4166624042 2565079105', ['-513,257', '-508,257', '-509,253'])}
GAINS={'v38-89-west': 0}
PATTERN=re.compile(r'a[0-9]{2}\.\d{1,4}\.bin')
wire=lambda x:json.dumps(x,allow_nan=False,ensure_ascii=False,separators=(',',':')).encode()

def game_root(mirror,game):
    assert game in GAMES
    mirror=Path(mirror).resolve()
    options=[mirror/game/'runs'/game,mirror/'runs'/game,mirror/game]
    found=[p for p in options if (p/'identity.json').is_file()]
    if len(found)!=1:raise FileNotFoundError
    root=found[0]
    assert root.resolve()==root
    return root


ROLES='536ea7239d893c9f68d3978d6ec0e93da8e7e92a013a3eff2c0b0bd10d3fe985'

def segment(root,meta,game,mock):
    assert game in GAMES and root.name==game
    proof=obj(meta/'identity.json')
    end=meta/'final.json';live=not end.exists()
    s=obj(meta/'status.json' if live else end)
    assert s['mock'] is proof['mock'] is mock and s['id']==proof['id']==game
    # The life-ID transport uses the legacy traitSource name even at zero gain.
    assert proof['personalitySteering'] is False and proof['treatment']=='unsteered' and proof['traitSource']=='steered'
    assert proof['commit']==COMMIT and proof['systemHash']==SYSTEM
    pair,seed,founders=MAPS[game]
    assert proof['mapSeed']==seed and proof['site']=='west' and proof['mapPair']==pair
    assert proof['trialGain']==GAINS[game]
    # Model and writer are fixed per session, including in archived segments.
    source=(s.get('checkpoint') or {}).get('turn',0)
    assert type(source) is int and 0<=source<s['turn']
    model=MODEL if source>=SWITCH_AFTER else ORIGINAL
    assert model==MODEL or s['turn']<=SWITCH_AFTER
    assert proof['model']==proof['side']==s['model']==s['side']==model
    assert proof['memoryWriter']==(model if model==MODEL else 'anthropic/claude-sonnet-4.6')
    assert (proof['provider'],proof['providerName'],proof['providerTag'])==('wafer','Wafer','wafer/us')
    assert proof['thinkRoute']['upstreamReasoning']=={'effort':'medium'} and proof['thinkRoute']['upstreamMaxTokens']==65536
    assert proof['wire']=='native' and proof['toolChoice']=='required'
    assert proof['gameDataSha256']=='b6240587abf5873f90f4da618d14dac29400b2c459ffa18268e04cadb8342960'
    assert 'cohorts' in proof
    rotation=[[3,4,5],[1,2,0],[0,2,4],[1,3,5]]
    assert len(proof['cohorts'])==proof['cohort']==s['cohort']
    assert proof['cohorts'][0]==dict(tiles=founders,start=0,profiles=rotation[0])
    for i,c in enumerate(proof['cohorts']):
        assert c['profiles']==rotation[i%4] and len(c['tiles'])==3
        if i:assert proof['cohorts'][i-1]['start']<c['start']<s['turn']
    founders=proof['cohorts'][-1]['tiles']
    assert proof['founders']==founders and sorted(s['founders'])==sorted(founders)
    assert s['durationSeconds']==proof['durationSeconds']
    assert 1<=s['durationSeconds']<=43200 and (not mock or s['durationSeconds']==600)
    assert proof['rolesSha']==ROLES and proof['settingsSha256']==SETTINGS[model]
    assert proof['study66']=={'game': 'v38-89-west', 'arm': 'unsteered', 'gain': 0, 'replicate': 2, 'transform_sha': None, 'plan_sha': 'b6cf61aa7d611f8407f40762064ba621d63bcee7431f0b5814288353dce91ce1', 'basis_sha': None, 'durationSeconds': 43200, 'rotation': 0, 'profileByBirthSlot': [3, 4, 5], 'spawnTiles': ['-513,257', '-508,257', '-509,253'], 'mapSeed': '4166624042 2565079105', 'seedNamespace': 'west81-pair-2', 'source': '1906ca342adbb792bcb72ef74418a56fd66d07e26df07fff14db1d30c8ec2647'}
    assert s['phase']==('playing' if live else 'stopped') and (not live or not s['failed'])
    assert 0<=s['alive']<=24 and s['alive']+s['deaths']==s['births'] and s['turn']>0
    logical=s['runId']
    assert re.fullmatch(re.escape(game)+r'-r1-[0-9a-z]+',logical)
    ev=Path(s['eventsDir'])
    assert re.fullmatch(re.escape(logical)+r'-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z',ev.name)
    d=root/'logs'/ev.name
    assert d.resolve()==d
    st=obj(d/'settings.json')
    assert st['runId']==logical and st['commit']==COMMIT and st['serverPatchesMatch']
    assert st['serverBinarySha256']==proof['serverBinarySha256']
    assert st['env']['STUDY_SETTINGS_SHA256']==proof['settingsSha256']
    c=st['effective']['config'];server=st['effective']['server']
    assert c['runId']==game and c['foodBonusS']==120 and c['memoryLifetimeOverview'] and c['checkpointInterval']==10
    assert c['thinkBackground'] and c['thinkTurns']==1
    assert c['continuous'] and c['traceRecipeOnly'] and c['traceSavedNotes'] and c['noNewEves'] and not c['autoForage']
    assert c['agentCount']==24 and c['initialEves']==3 and c['turnClock'] and c['turnGameS']==2.4
    assert server['mtsObjectTimerMultiplier']=='2' and server['mtsLoopRetirement']=='1'
    assert c['objectTimerMultiplier']==2 and c['traceRepeatedWork'] and c['traceLoopRecovery'] and c['traceLoopRetirement']
    assert server['mtsFullSpeech']=='1' and server['newPlayerFoodDecrementSecondsBonus']=='120'
    assert server['minFoodDecrementSeconds']=='20' and server['maxFoodDecrementSeconds']=='100'
    assert server['indoorFoodDecrementSecondsBonus']=='100' and server['mtsNewPlayerFoodBonus']=='1'
    for k,v in {'singleDaughterAge':0,'earlyMaxBabies':2,'earlyMaxGenerations':5}.items():
        assert c[k]==v and server['mts'+k[0].upper()+k[1:]]==str(v)
    return dict(root=meta,proof=proof,game=game,model=model,logical=logical,events=d.name,status=s,event_dir=d,
                provider='Wafer',slug='wafer',systemHash=SYSTEM,roleHashes=proof['roleHashes'])

# Each interrupted batch below was verified separately before resumption.
# New ordinary budget, stop-request and deadline saves do not require new pins.
REFUSED = {
    4268: (
        '8eca6a1737b323590af456bb9c440dca26b0a788fadfbeacf900be546445a421',
        'ce3c922d0a77bcb51f45a90549d905930bb3d6179d08d7222d23c12ddb8e7142',
        '1e1439c5342cc5e7aec5e3b84f55730aadd674f200281750a32c6183ffe054d6',
        4267, 1796698240.8, 0),
    6911: (
        '4f0fc31b9e1ba844f2a87d54b5cd13c1cdd5b9a131edf1603037107bd11e5dfa',
        'f6b4572ed8050180af8057c8879cf72ef92a76133caaa0086764a7ce241b2621',
        '30394bb634c85d66222783539c0645baf84f518c8f97983c4d3ef2b4f4dcb25e',
        6909, 1796704574.607, 4268),
    14291: (
        '3ab667c1beb5e5f18f63b01dd2606d8314ebed52d8fe048507375d5e434ce439',
        'adae18ea9537376b3996c79998e4be3fdc3f225b47f8b2586fc5e8179db4524f',
        '63052cd6dacb41f65a2363fd30ab5326103b3093e25411fc7fb48b709a027160',
        14287, 1796722271.488, 11027),
}
OUTAGE_RECEIPTS='dbfcd916a87ea681f4a3c00fb9c2a98b05054d5ceb85a500c2709f882d73c07c'
OUTAGE_LIVES='60626b186df6405306cc441a1c63788992aa48343f41d90dd9e5259efc6086ed'

def verify_outage(last,receipt,path):
    # Bind the new seam to the one sealed transport failure and its previous
    # deployment. The resumed archive keeps its predecessor under origin/.
    st=last['status']
    assert st['failed'] is True and st['model']==MODEL and st['turn']==14291
    assert st['births']==211 and st['deaths']==187 and st['calls']['missingCost']==0
    assert receipt['olderTurns']==[11027,6911,4268]
    assert st['checkpoint']['finalSHA']=='c1eb64d1c82a71275975d75ad30088c42ed806b65006fd1b98a4b13afc5ed0ad'
    source=path/'origin'
    assert obj(source/'resumed.json')['source']=='ecea8871c19becd13f6fb22e57c3a9fb6118f4918fbfbb561966ee4d9edacff3'
    assert sha(regular(source/'receipts.jsonl').read_bytes())==OUTAGE_RECEIPTS
    assert sha(regular(last['root']/'lives.snapshot.json').read_bytes())==OUTAGE_LIVES

def bind_run(root,game,mock):
    now=segment(root,root,game,mock)
    path=root.parent.parent
    plan=obj(path/'succession.json')
    assert plan['cohorts']==now['proof']['cohorts'] and plan['sourceTurn']==(now['status'].get('checkpoint') or {}).get('turn',0)
    assert mock or plan['seconds']==now['status']['durationSeconds']
    if plan['sourceTurn']==0:
        assert not plan['extinct'] and plan['priorDuration']==0 and now['proof']['cohort']==1
    cur=now
    while cur['status'].get('checkpoint'):
        receipt=obj(path/'resumed.json')
        n=cur['status']['checkpoint']['turn']
        assert receipt['round']==n and re.fullmatch('[0-9a-f]{64}',receipt['source'])
        last=bind_previous(root,game,cur)
        st=last['status']
        assert st['phase']=='stopped' and st['turn']==n
        if n==14291:verify_outage(last,receipt,path)
        if st['failed'] is True:
            archive,final,identity,_,clock,parent=REFUSED[n]
            assert receipt['source']==archive
            assert cur['status']['checkpoint']['finalSHA']==final
            assert sha(regular(last['root']/'identity.json').read_bytes())==identity
            assert st['runId']=='v38-89-west-r1-my6j8hi7' and not st['mock']
            assert (st.get('checkpoint') or {}).get('turn',0)==parent
            assert st['stopReason']=='request-refused' and st['alive']==24 and st['gameTime']==clock
        else:
            assert st['failed'] is False
            assert st['stopReason'] in (('deadline','extinction','mock-complete') if st['mock'] else ('deadline','extinction','stop-request','budget-stop'))
        before=last['proof']['cohorts']
        assert cur['proof']['cohorts'][:len(before)]==before
        assert len(cur['proof']['cohorts'])==len(before)+int(st['alive']==0)
        cur=last;path=path/'origin'
    assert not cur['proof'].get('checkpoint') and cur['proof']['cohort']==1
    return now

def bind_previous(root,game,now):
    s=now['status'];p=now['proof'];ck=s['checkpoint']
    n=ck['turn']
    assert type(n)is int and 0<n<s['turn'] and ck['admitted'] is True
    assert all(p['checkpoint'][k]==ck[k] for k in ('turn','gameTime','source','worldSHA','finalSHA'))
    assert re.fullmatch('[0-9a-f]{64}',ck['worldSHA'])
    old=root/'segments'/str(n)
    assert old==old.resolve() and old.is_dir()
    assert sha(regular(old/'final.json').read_bytes())==ck['finalSHA']
    previous=obj(old/'final.json')
    assert not previous['mock'] or s['mock']
    prior=segment(root,old,game,previous['mock'])
    assert prior['events']==ck['source']<now['events']
    assert prior['logical']==now['logical']==p['logicalRunId']
    assert all(prior['proof'][k]==p[k] for k in ('trialGain','roleHashes','rolesSha','study66','serverBinarySha256'))
    if n==SWITCH_AFTER:
        assert prior['model']==ORIGINAL and now['model']==MODEL
        assert previous['stopReason']=='budget-stop' and not previous['failed']
        assert previous['alive']==24 and previous['births']==159
    else:
        assert prior['model']==now['model'] and prior['proof']['settingsSha256']==p['settingsSha256']
    assert previous['turn']==n and abs(previous['gameTime']-ck['gameTime'])<.002
    assert previous['now']<=s['startedAt'] and previous['births']<=s['births'] and previous['deaths']<=s['deaths']
    prefix=old/'lives.snapshot.json'
    people=obj(prefix)
    assert len(people)==previous['births']
    active=sorted(r['playerId'] for r in people if not r.get('diedAt') and not r.get('lostAt'))
    assert active==sorted(ck['restored']) and len(active)==previous['alive']
    prior['registry']=prefix
    now['prior']=prior
    return prior

def pack(bind):
    game=bind['game']
    projection=project(bind,include_turn_text=True)
    # The serializer validates the complete stream before writing any result.
    # Keep individual JSON strings small even when a world spans many lives.
    rows=projection.pop('rows')
    files={}
    with subprocess.Popen(['node','--max-old-space-size=20480',str(HERE/'public.mjs'),game],
                          stdin=subprocess.PIPE,stdout=subprocess.PIPE,cwd=HERE,
                          env={'PATH':os.environ['PATH'],'LANG':'C.UTF-8'}) as child:
        try:
            child.stdin.write(wire({**projection,'rowCount':len(rows)})+b'\n')
            for start in range(0,len(rows),128):
                child.stdin.write(wire(rows[start:start+128])+b'\n')
            child.stdin.close()
            del rows
            report=json.loads(child.stdout.readline(),object_pairs_hook=unique)
            for line in child.stdout:
                k,v=json.loads(line,object_pairs_hook=unique)
                assert (k=='agents.json' or PATTERN.fullmatch(k)) and k not in files
                files[k]=base64.b64decode(v,validate=True)
            assert child.wait()==0
        except BaseException:
            child.kill()
            raise
    assert report['pilot']==game and report['mode']=='relay' and report['lives']>=3 and report['calls']>0
    assert report['phase'] in ('started','finished') and report['round']>0
    idx=json.loads(files.pop('agents.json'),object_pairs_hook=unique)
    assert idx['run']=='pilot-'+game and idx['round']==report['round'] and idx['phase']==report['phase']
    assert idx['lastSeq']==report['rows']-1 and set(files)=={a['agent']+'.bin' for a in idx['agents']}
    assert len(files)==report['lives']==report['files']-1 and all(PATTERN.fullmatch(k) for k in files)
    return idx,files,report

def retain(prior,current):
    # Replay the original filter over the original life register. Do not infer
    # an answer to an old call from the first observation after reconnecting.
    old,base,record=prior
    idx,files,report=current
    assert old['run']==idx['run'] and old['phase']=='finished' and old['round']<idx['round']
    assert old['lastSeq']<idx['lastSeq'] and old['lastT']<idx['lastT']
    agents={a['agent']:a for a in idx['agents']}
    count=0
    def read(x):return json.loads(gzip.decompress(x),object_pairs_hook=unique)
    for person in old['agents']:
        who=person['agent'];name=who+'.bin';current=agents[who]
        assert all(person[k]==current[k] for k in ('lifeId','bornAt','generation','playerId','agentId'))
        assert person.get('founderMix')==current.get('founderMix')
        before=read(base[name]);after=read(files[name])
        end=len(before['turns'])
        assert end==person['turns']<=len(after['turns'])
        for a,b in zip(before['turns'],after['turns']):
            assert all(a[k]==b[k] for k in ('seq','t','agent','playerId','round','kind'))
            seq=str(a['seq'])
            assert before['details'][seq]['trace'].get('call')==after['details'][seq]['trace'].get('call')
            assert before['details'][seq].get('events')==after['details'][seq].get('events')
        for row in after['turns'][end:]:
            assert row['seq']>old['lastSeq'] and row['round']>old['round']
            assert all(row.get(k) is None or row[k]>old['lastSeq'] for k in ('thinkingSeq','thinkingForSeq'))
        after['turns'][:end]=before['turns']
        after['details'].update(before['details'])
        if len(after['turns'])==end:files[name]=base[name]
        else:files[name]=gzip.compress(wire(after)+b'\n',compresslevel=5,mtime=0)
        count+=end
    assert count==record['rows']==old['lastSeq']+1
    report['retained']=count

def export(root,game,mock=False):
    bind=bind_run(root,game,mock)
    worlds=[bind]
    while 'prior' in worlds[-1]:worlds.append(worlds[-1]['prior'])
    # Fresh worlds have no predecessor cache or synthetic turn-zero receipt.
    history=None
    if len(worlds)>1:
        cache=Path('/tmp')/('public-prefix-'+bind['status']['checkpoint']['finalSHA'])
        if (cache/'done').exists():
            index,report=json.loads((cache/'done').read_bytes())
            history=(index,{a['agent']+'.bin':(cache/(a['agent']+'.bin')).read_bytes() for a in index['agents']},report)
        else:
            for world in reversed(worlds[1:]):
                step=pack(world)
                if history:retain(history,step)
                history=step
            cache.mkdir(mode=0o700,exist_ok=True)
            for file,raw in history[1].items():(cache/file).write_bytes(raw)
            replace(cache/'done',wire([history[0],history[2]]))
    current=pack(bind)
    if history:retain(history,current)
    current[2]['segments']=len(worlds)
    idx,files,report=current
    idx['fileDigests']={k:sha(v) for k,v in files.items()}
    if mock:
        # The wire-level mock is for private rehearsal only.
        assert bind['status']['mock'] is True
        report['fixture']=True
    else:
        assert bind['status']['mock'] is False
        if idx['phase']=='finished':assert bind['status']['turn']==idx['round']
    if idx['phase']=='finished':
        # Include a sealed, replay-verified prefix in the private archive. A new
        # boot still validates the archive, world, identity chain and every digest.
        saved=root.parent.parent/'verified-index'
        saved.mkdir(mode=0o700,exist_ok=True)
        for name,payload in files.items():replace(saved/name,payload)
        replace(saved/'done',wire([idx,report]))
    files['agents.json']=wire(idx)+b'\n'
    report['bytes']=sum(map(len,files.values()))
    return files,report

def replace(path,content):
    assert path.resolve()==path
    if path.exists() and regular(path).read_bytes()==content:return
    fd,tmp=tempfile.mkstemp(prefix='.pending-',dir=path.parent)
    try:
        with os.fdopen(fd,'wb') as h:h.write(content)
        os.replace(tmp,path)
    finally:
        if os.path.exists(tmp):os.unlink(tmp)

def install(folder,game,files,report):
    assert folder.name==game and game in GAMES and not report['fixture']
    assert folder.resolve()==folder
    folder.mkdir(mode=0o700,parents=True,exist_ok=True)
    roster=folder/'agents.json'
    if roster.exists():
        old=obj(roster);new=json.loads(files['agents.json'])
        assert old['run']==new['run'] and new['lastSeq']>=old['lastSeq'] and new['round']>=old['round']
        if old['phase']=='finished':assert old==new
        agents={a['agent']:a for a in new['agents']}
        for prior in old['agents']:
            after=agents[prior['agent']]
            assert after['turns']>=prior['turns']
            assert all(prior[k]==after[k] for k in ('bornAt','lifeId','agentId','playerId','generation'))
    for name in sorted(files):
        if name!='agents.json':
            assert PATTERN.fullmatch(name)
            replace(folder/name,files[name])
    replace(roster,files['agents.json'])

def main(argv):
    os.umask(0o077)
    game,mirror,dest=argv
    root=game_root(mirror,game)
    mock=dest=='--mock-check'
    files,report=export(root,game,mock)
    if not mock:install(Path(dest).resolve()/game,game,files,report)
    print(json.dumps(report,sort_keys=True),flush=True)

if __name__=='__main__':
    try:main(sys.argv[1:])
    except Exception as exc:
        # Do not print arbitrary game content, filesystem paths or raw errors.
        tb=exc.__traceback__
        while tb.tb_next:tb=tb.tb_next
        print('Snapshot held.',type(exc).__name__,Path(tb.tb_frame.f_code.co_filename).name,tb.tb_lineno,file=sys.stderr)
        sys.exit(1)
