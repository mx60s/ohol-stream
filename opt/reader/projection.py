"""Fresh-game projection from v38-return-view/source.py @ 36a7018d. No raw exports."""
import collections, hashlib, json, os, re, math
if not __debug__:raise SystemExit("Assertions required")

def sha(x):return hashlib.sha256(x).hexdigest()
def regular(p):
    assert p==p.resolve() and p.is_file() and p.stat().st_nlink<=1,'Source type mismatch'
    return p
def obj(p):
    p=regular(p)
    assert p.stat().st_size < 8_000_000
    return json.loads(p.read_bytes())
def pick(r,k):return {t:r[t]for t in k.split()if t in r}
def generations(folder,name):
    """Mirror events.ts ordering, including multiple rotations in one second."""
    parts={}
    pattern=re.escape(name)
    for path in folder.iterdir():
        if m:=re.fullmatch(pattern+r'\.jsonl\.(\d+)',path.name):
            key=(0,-int(m[1]))
        elif m:=re.fullmatch(pattern+r'\.(\d{8}T\d{6}Z)(?:-(\d+))?\.jsonl',path.name):
            key=(1,m[1],int(m[2]or 1))
        else:
            continue
        assert key not in parts
        parts[key]=path
    return [parts[key] for key in sorted(parts)]+[folder/(name+'.jsonl')]

def stream(folder,name,preview,*,compact=False):
    parts=generations(folder,name)
    # Keep the captured tail open. It may be renamed and replaced while we
    # validate the preceding segments. A race during capture fails closed.
    with regular(parts[-1]).open('rb') as tail:
        limits=[(p,regular(p).stat()) for p in parts]
        assert generations(folder,name)==parts
        for path,st in limits:
            with (tail if path==parts[-1] else path.open('rb')) as f:
                opened=os.fstat(f.fileno())
                assert (opened.st_dev,opened.st_ino)==(st.st_dev,st.st_ino)
                def records():
                    left=st.st_size
                    while left:
                        line=f.readline(left)
                        assert line
                        left-=len(line)
                        if not line.endswith(b'\n'):
                            assert preview and path==parts[-1] and not left
                            break
                        yield json.loads(line)
                if compact and name=='llm' and (not preview or path!=parts[-1]):
                    from llmcache import read_closed
                    yield from read_closed(path,st,f,records)
                else:
                    yield from records()

def matches(r,bind):
    return (r.get('servedModel')==r.get('requestedModel')==bind['model']
        and isinstance(r.get('provider'),str)
        and r['provider'].casefold() in {bind['provider'].casefold(),bind['slug'].casefold()})

# Keep the native game schema and only the public portion of the selected arguments.
ARGUMENTS={'look':(),'jump':(),'think':(),'go':('target','x','y'),'use':('target','x','y'),
    'drop':('target','x','y'),'eat':('target',),'give':('person',),'use_on_person':('person',),'pick_up_baby':('person',),
    'recall':('topic',),'emote':('name',),'say':('text',),'wait':('turns',),'remember':('text',),'set_goal':('text',)}
def unique(pairs):
    d=dict(pairs)
    assert len(d)==len(pairs)
    return d
# Keep the public serializer's credential filter intact. A spoken compound
# ending in '-bearer ' can hit the same guard. Suppress the affected fields
# and their echoes without losing the turn or blocking other players.
BEARER=re.compile(r'(?<![A-Za-z0-9_])Bearer\s+',re.I)
def call(r):
    calls=r.get('toolCalls')or[]
    if not calls:
        assert not r.get('canonicalReply') and not r.get('reply')
        return None
    assert type(calls)is list and len(calls)==1 and calls[0].get('type')=='function'
    assert r.get('finishReason')in ('stop','tool_calls') and r.get('canonicalReply')
    f=calls[0]['function'];name=f['name']
    assert name in ARGUMENTS
    a=f['arguments']
    if isinstance(a,str):a=json.loads(a or '{}',object_pairs_hook=unique)
    assert type(a)is dict
    if name=='use_on_person':
        # This tool accepts exactly one name or flower, never another property.
        # Avoid publishing the malformed payload or treating it as a valid call.
        person=a.get('person')
        if (set(a)!={'person'} or type(person)is not str or not person.strip() or
                not re.fullmatch(r"[A-Za-z0-9 ’',()&:+/\-]{1,80}[?]?",person) or not safe(person,81)):
            return dict(name=name,arguments={},hidden=True)
    # A native backend can include surplus keys. Unknown fields must never cross the projection.
    hidden=bool(set(a)-set(ARGUMENTS[name]))
    out={}
    for k,v in a.items():
        if name in ('remember','set_goal') or k not in ARGUMENTS[name] or v is None:
            hidden=True
            continue
        if k in ('x','y','turns'):
            if type(v)not in (int,float) or not math.isfinite(v) or abs(v)>1000000:
                hidden=True
                continue
        elif type(v)is not str or not v or len(v)>(200 if name=='say' else 160) or '\n'in v or '\r'in v:
            hidden=True
            continue
        if isinstance(v,str) and BEARER.search(v):
            hidden=True
            continue
        if k in ('target','name','person','topic'):
            # A baby can be targeted by a generated description with a decimal age.
            # Keep dots restricted to the age. Withhold a malformed field in
            # the same way as an overlength argument, without losing later rounds.
            age_target = (k=='target' and re.fullmatch(
                r"baby (?:boy|girl), [0-9]\.[0-9], with (?:a|an) [a-z ]{1,44}",v,re.ASCII|re.I))
            if not (age_target or re.fullmatch(r"[A-Za-z0-9 ’',()&:+/\-]{1,80}[?]?",v)):
                hidden=True
                continue
        out[k]=v
    return dict(name=name,arguments=out,hidden=hidden)
# An ordinary world message can contain an earlier private memory, a planning conclusion,
# or a refused/aborted think. Retain only its verified final status line in such cases.
PRIVATE=re.compile(r'Notes you wrote earlier|You thought for|You had got this far|You are thinking\. Your body|What you saved:|What you have learned:|Your notes:|Your saved notes:|Saved memories:|Your decisions:|Previous goals:|Your (?:earlier|past) years:|Your goal(?:, set at (?:age )?\d+| is now)?:|goal set:|(?:^|\n)Your goals?:|interrupted after|You were thinking|your thoughts did not come together',re.I)
CLOSE=re.compile(r'Hands: [^\r\n]{1,400}\. Food: \d{1,4} of \d{1,4}\. Weather: (?:comfortable|cold|cool|warm|hot)\.')
# Only complete verbatim game birthday lines may accompany a limited observation.
# A clipped quote or any other text on the same line fails the allowlist.
BIRTHDAYS={
    "You are now 5. You can say up to 200 characters, including numbers and map coordinates.",
    "You are now 1. You can wriggle out of someone's arms.",
    "You are now 3. You can feed yourself. You will walk slowly until you are 10.",
    "You are now 10. You walk at full speed, and you can carry a baby.",
    "You are now 14. You can nurse a baby you carry. You can have children from age 25 until your 37th birthday.",
    "You are now 40. After this birthday you can no longer nurse a baby.",
    "Women can nurse from age 14 to 40. Births are possible from age 25 until the 37th birthday.",
    "You are now 14, and can give birth to children.",
    "You are now 14. You can nurse a baby you carry. You can have children from age 25.",
    "Women can nurse from age 14. From now on, births are possible from age 25 to 40.",
    "You are now 40. After this birthday you can no longer give birth or nurse a baby.",
    *(f'You are now {age}. You will die of old age at 60.' for age in range(55,60)),
    *(f'You are now {age}.' for age in range(1,61) if age not in (1,3,10,55)),
}
BIRTHDAYS={notice+suffix for notice in BIRTHDAYS for suffix in ('',' You will remember this.',' You will remember these.')}
def visible(text,previous=None):
    assert isinstance(text,str)and 0<len(text)<65536
    last=text.splitlines()[-1]
    assert CLOSE.fullmatch(last),'Unknown game status line'
    if previous in ('remember','set_goal','think','recall','unsafe') or PRIVATE.search(text) or BEARER.search(text):
        return '\n'.join([*(line for line in text.split('\n') if line in BIRTHDAYS),last]),True
    return text,False
def projection(r,previous,bind):
    o=pick(r,'t agentId lifeIndex playerId round')
    # Annual notes and summaries may restate the author's own thoughts. Never transfer.
    if r.get('kind') in ('yearline','yearblock','summary','nudge'):return None
    if r.get('kind')=='think':
        assert r.get('outcome') in ('kept','interrupted-kept','interrupted','dropped','error','deadline','unreadable')
        return dict(o,type='side',kind='think',startRound=r['startRound'],outcome=r['outcome'])
    if r.get('error'):
        assert not r.get('canonicalReply') and not r.get('toolCalls')
        return None
    assert r.get('trace') and not {'briefPeriod','briefOmitted'}.intersection(r['trace'])
    assert not r.get('kind')
    assert matches(r,bind) and r.get('routeKind')=='control'
    assert r.get('systemSha') in (bind['systemHash'], *bind['roleHashes'].values()) and not r.get('traceValidationError')
    assert not r.get('toolChoiceRefused') and not r.get('noCallRetry')
    assert r.get('finishReason')in ('stop','tool_calls','length','max_tokens','error',None)
    assert type(r['round'])is int and r['round']>0 and type(r['t'])is int
    age=r['decisionAge']
    assert type(age) in (int,float) and math.isfinite(age) and 0<=age<=120
    o['age']=math.floor(age)
    key=(r['agentId'],r['lifeIndex'],r['playerId'])
    text,limited=visible(r['observation'],previous.get(key))
    tool=call(r)
    if tool:
        # traceview.ts recallTopic names every note/goal/learned passage explicitly.
        # Public recipe text is kept only for a named query with none of those markers.
        if tool['hidden'] and tool['name']!='say':previous[key]='unsafe'
        elif tool['name']=='recall' and tool['arguments'].get('topic'):previous[key]='named-topic'
        else:previous[key]=tool['name']
    return dict(o,type='decision',observation=text,limited=limited,native=tool,finishReason=r.get('finishReason'),
                trace=pick(r['trace'],'cuts'))

def event(r):
    kind=r['kind']
    assert kind in ('action','death','say','phrase')
    o=pick(r,'seq t agentId playerId kind')
    d=r.get('data')or{}
    if kind=='say':
        o['data']=pick(d,'heardBy')
    if kind=='action':
        a=(d.get('action')or{}).get('type')
        if 'remember'in d:a='remember'
        if 'forget'in d:a='forget'
        assert a in (set(ARGUMENTS)|{'goal','forget'})
        if a in ('goal','set_goal','remember','forget','recall','think','say'):
            # Such events contain arguments, recalled text, intended speech or a goal.
            # Transfer the action identity only. Actual speech has its own public event.
            o['text']=a+' [text omitted]'
            return o
    if kind=='phrase':
        # Preserve both versions of ordinary game phrases, including automatic capitalization.
        words=d['phrase']['said']
        prefix='"'+words+'" -> '
        assert r['text'].startswith(prefix)
        o['text']=r['text'] if safe_goal(words) else '[phrase omitted] -> '+r['text'][len(prefix):]
    else:o['text']=r['text']
    assert not PRIVATE.search(o['text']),'Unexpected private result'
    if BEARER.search(o['text']):
        o['text']='[speech omitted]' if kind=='say' else '[event text omitted]'
    return o


# Same visibility rule as agents/src/safety.ts cleanText. JavaScript caps UTF-16 code units.
def clean(s,limit=None):
    assert isinstance(s,str)
    s=' '.join(s.split())
    b=s.encode('utf-16-le')
    if limit is not None and len(b)>2*limit:
        s=b[:2*(limit-1)].decode('utf-16-le','ignore').rstrip()+'…'
    return s
unsafe=re.compile(r'(?:[<>\x00-\x1f\x7f-\x9f\u200B-\u200F\u202a-\u202e\u2060-\u206f\ufeff@{}]|\b(?:sk-|hf_|gh[pors]_)[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|(?:https?|file|ftp)://|\bwww\.|\bBearer\s+|/(?:Users|home|run|data|app|root|var|private|tmp|etc|workspace|opt)/|\.fly\.dev|runpod|openrouter|deepinfra|venice ai|api[_ -]?key|authorization\s*[:=]|private key|password|[\w-]{43,}|pilot-qwen|localhost|127\.0\.0\.1|\b(?:system prompt|developer message|reasoning_content|assistant to=|scratchpad|chain of thought|internal reasoning|tool_calls?|private thoughts?|raw reply|ignore previous instructions)\b)',re.I)
def safe(s,cap):
    return type(s)is str and 0<len(s)<=cap and not unsafe.search(s) and not PRIVATE.search(s)
def usable(r,bind):
    return matches(r,bind) and not any(r.get(k)for k in (
        'partialThought','partialReasoning','partialReply','error','traceValidationError',
        'traceEnvelopeError','noCallRetry','toolChoiceRefused'))
def note(r,bind):
    if not (usable(r,bind)and not r.get('reasoning') and not r.get('reasoningText') and r.get('trace') and not r.get('kind')and r.get('routeKind')=='control'
        and r.get('systemSha') in (bind['systemHash'], *bind['roleHashes'].values()) and r.get('finishReason')=='tool_calls' and r.get('toolCalls')and r.get('reply')):return {}
    supplied=r['reply']
    if not safe(supplied,4096):return {}
    parsed=call(r)
    c=r['toolCalls'][0]
    # This ID form is minted by structured.unpack only after a valid choice JSON object.
    if not re.fullmatch('call_[0-9a-f]{23}',c.get('id','')):return {}
    wire=json.loads(c['function']['arguments'],object_pairs_hook=unique)
    text,tag,tail=r['canonicalReply'].partition('\n<tool_call>\n')
    end='\n</tool_call>'
    if not tag or not tail.endswith(end):return {}
    body=json.loads(tail[:-len(end)],object_pairs_hook=unique)
    if body!={'name':parsed['name'],'arguments':wire} or 'thought'in wire:return {}
    if not safe(text,400) or text!=clean(supplied,400):return {}
    # Never include overflow deleted by the game, even if present in the relay's JSON.
    return {'actionNote':text,**({'noteClipped':True}if text!=clean(supplied)else{})}
def safe_goal(v):
    # An ASCII arrow or spaced greater-than sign separates crafting states.
    # Substitute only for the guard. Retain exact verified game bytes.
    return type(v)is str and len(v)<=4096 and safe(v.replace('->','→').replace(' > ',' → '),4096)
def reflection(r,bind):
    if not (usable(r,bind) and r.get('kind')=='think'and r.get('finishReason')=='stop'and not r.get('toolCalls')
        and (r.get('outcome')=='kept' or (r.get('outcome')=='interrupted-kept'and r.get('replyBack')is True))):return {}
    kept=r.get('set')
    if type(kept)is not dict or set(kept)!={'thought','goal','remember'}or kept['remember']!=[]:return {}
    try:parsed=json.loads(r['reply'],object_pairs_hook=unique)
    except (TypeError,KeyError,AssertionError,ValueError):return {}
    if type(parsed)is not dict or set(parsed)!={'thought','goal'}:return {}
    if not safe(parsed['thought'],300)or not safe(kept['thought'],300)or kept['thought']!=clean(parsed['thought']):return {}
    if parsed['goal'] is not None and not safe_goal(parsed['goal']):return {}
    out={'text':kept['thought']}
    if kept['goal']is not None:
        if not safe_goal(parsed['goal'])or not safe_goal(kept['goal'])or kept['goal']!=clean(parsed['goal']):return {}
        out['savedGoal']=kept['goal']
    return {'reflection':out}

# Verify what the player submitted independently of the subsequent game receipt.
def tool_text(r,bind):
    if not usable(r,bind) or r.get('finishReason')!='tool_calls':return
    c=r['toolCalls'][0];f=c['function'];k=f['name']
    if k not in ('say','remember','set_goal')or not re.fullmatch('call_[a-f0-9]{23}',c.get('id','')):return
    args=json.loads(f['arguments'],object_pairs_hook=unique)
    if set(args)!={'text'} or not safe_goal(args['text'])or len(args['text'])>2500:return
    _,tag,tail=r['canonicalReply'].partition('<tool_call>\n')
    end='\n</tool_call>'
    if not tag or not tail.endswith(end):return
    if json.loads(tail[:-len(end)],object_pairs_hook=unique)!={'name':k,'arguments':args}:return
    return k,args['text']
def stored(what,start,stop,events):
    if not what or what[0] not in ('remember','set_goal'):return
    k,text=what
    clean_text=clean(text,500 if k=='set_goal' else None)
    count=len(clean_text.encode('utf-16-le'))//2
    if k=='remember'and count>200:
        ok=[e for e in events if start<=e['t']<stop
            and e['kind']=='system'and(e.get('data')or{}).get('invalidAction')is True
            and e.get('text','').rstrip('.')==f'invalid action: your note was too long ({count} characters). Nothing was saved. Try again with 200 characters or fewer']
        if len(ok)==1:return dict(name=k,text=text,stored='',count=count,kept=0,rejected=True)
        return
    saved=[]
    for e in events:
        if e['kind']!='action'or not start<=e['t']<stop:continue
        d=e.get('data')or{};a=d.get('action')or{}
        if k=='remember':value=d.get('remember')
        elif a.get('type')in ('goal','set_goal'):value=a.get('text')
        else:continue
        if value!=clean_text:continue
        status=e.get('text','').rpartition(' -> ')[-1]
        if status in ('kept','goal set')or status.startswith(('kept;','you already had a note like this')):saved.append(value)
    if len(saved)==1:return dict(name=k,text=text,stored=saved[0],count=len(text.encode('utf-16-le'))//2,kept=count)
def held_labels(pos,bind,live):
    """Return scheduler gaps matched to a complete native outage journal pair.

    During provider backoff there may be several failed probes alternating
    with attempts where the scheduler didn't make a single model call.
    Require the whole gap to be accounted for by one hold in the same slot.
    The journal never leaves the exporter.
    """
    pairs={}
    candidates=[(a,b)for a,b in zip(pos,pos[1:])if b['turn']>a['turn']+2]
    while bind and candidates:
        old=bind.get('prior')
        start=old['status']['turn'] if old else 0
        local=[(a,b) for a,b in candidates if start<a['turn']<b['turn']<=bind['status']['turn']]
        folder=bind['event_dir']
        if local and (folder/'outages.jsonl').exists():
            rows=[r for r in stream(folder,'outages',live)if r.get('event')in ('held','unheld')]
            for a,b in local:
                records=[r for r in rows if a['t']<r['t']<=b['t']]
                if [r['event'] for r in records]!=['held','unheld']:continue
                h,u=records
                n=b['turn']-a['turn']-1
                if not (a['t']<h['since']==u['since']<=h['t']<=u['t']==u['until']<=b['t']
                        and u['heldMs']==u['until']-u['since']>0 and not u.get('into')
                        and 0<h['turns']<=u['turns']==n
                        and h['gameTime']==a['gameTime'] and abs(b['gameTime']-a['gameTime']-2.4)<.002
                        and h['missing'] and h['missing'].items()<=u['missing'].items()
                        and set(u['missing'].values())<={'failed','model failing'}):continue
                pairs[a['turn']]=b['turn']
        bind,live=old,False
    return pairs

def clock_gaps(pos, after=0, holds=None):
    # If the action batch times out the scheduler can skip a round label
    # without advancing the world. Preserve the original labels for all rows.
    missing=set();previous=after
    for r in pos:
        assert type(r['turn'])is int and previous < r['turn']
        assert r['turn']<=previous+32 or (r['turn']<=previous+512 and (holds or {}).get(previous)==r['turn'])
        missing.update(range(previous+1,r['turn']))
        previous=r['turn']
    assert pos
    return missing
def provider_idle_rounds(pos,called,failed,events,holds=None):
    """Recognize consecutive request-free scheduler labels during a recorded pause.

    Calls retain their original labels. Accept either a bracketed single
    pause or a journal-confirmed hold with one or more failed batches.
    """
    idle=set()
    for a,b in zip(pos,pos[1:]):
        first,last=a['turn']+1,b['turn']-1
        if (holds or {}).get(a['turn'])==b['turn']:
            gap=set(range(first,last+1))
            if (first in failed and (gap & called)==(gap & failed)
                    and any(a['t']<t<b['t'] and state=='down' for t,state in events)):
                idle.update(gap-called)
                continue
        if last-first<2 or first not in failed or last not in failed:continue
        if abs(b['gameTime']-a['gameTime']-2.4)>=.002:continue
        between=set(range(first+1,last))
        if between & called:continue
        if [state for t,state in events if a['t']<t<b['t']]==['down','up']:
            idle.update(between)
    return idle

def connection_event(e):
    return e['kind']=='system' and bool({'lostConnection','reconnect'}.intersection(e.get('data') or {}))

def disconnect_steps(pos,seams,terminal,read_events,people,away=None):
    # waitPaused() freezes an open window if a player disconnects. Accept
    # only isolated short steps between normal ticks, never invent the lost
    # fraction. Until the next full tick and reconnect arrive, withhold.
    checked=set()
    candidates=[]
    for i,b in enumerate(pos):
        n=b['turn']
        if (i<2 or i+1>=len(pos) or n in seams or n in terminal
                or not 0<b['gameTime']-pos[i-1]['gameTime']<2.398
                or abs(pos[i+1]['gameTime']-b['gameTime']-2.4)>=.002):
            continue
        candidates.append(i)
    if not candidates:return checked
    records=list(read_events())
    events=[e for e in records if connection_event(e)]
    for i in candidates:
        prev,a,b,c=pos[i-2:i+2]
        n=b['turn']
        pair=[e for e in events if a['t']<e['t']<=c['t']]
        assert len(pair)==2
        assert prev['turn']+2==a['turn']+1==n
        assert c['turn'] in (n+1,n+2)
        assert not set(range(n-2,c['turn']+1)).intersection(set(seams).union(terminal))
        assert abs(a['gameTime']-prev['gameTime']-2.4)<.002
        assert all(abs(r['gameTime']-round(r['gameTime'],3))<.000001 for r in (prev,a,b,c))
        lost,back=pair
        assert all(type(r['t']) is int for r in (prev,a,lost,b,back,c))
        assert prev['t']<a['t']<lost['t']<=b['t']<back['t']<c['t']
        # Two 50 ms polls normally suffice to freeze the world.
        assert b['t']-lost['t']<=200
        assert all(type(e['seq']) is int for e in pair) and 0<lost['seq']<back['seq']
        pid=lost['playerId']
        assert type(pid) is int and pid>0
        who,=[r for r in people if r['playerId']==pid]
        assert who['bornAt']<=a['t'] and all(not who.get(k) or who[k]>b['t'] for k in ('diedAt','lostAt'))
        agent=who['agentId']
        assert lost['agentId']==back['agentId']==agent and re.fullmatch(r'a[0-9]{2}',agent)
        assert lost['text']==agent+' lost connection' and back['text'].startswith(agent+' reconnected to ')
        assert lost['data']=={'playerId':pid,'lostConnection':True} and lost['data']['lostConnection'] is True
        info=back['data']
        assert info['reconnect'] is True and 'lostConnection' not in info
        assert all(type(x) is int and x==pid for x in (lost['data']['playerId'],back['playerId'],info['playerId']))
        assert type(info['lifeIndex']) is int and info['lifeIndex']==who['lifeIndex']>0
        assert info['generation']==who['generation']
        # The seat vanishes from the active states for the frozen sample only.
        assert [str(pid) in r['states'] for r in (a,b,c)]==[True,False,True]
        if c['turn']==n+2:
            # A partial tick can be followed by a paused decision batch while
            # this player reconnects. Keep every call and its original label.
            # The game clock still advances by exactly one full tick to c.
            assert away is not None and n+1 not in away
            pauses=[e for e in records if b['t']<e['t']<c['t'] and e['kind']=='system'
                    and (e.get('text') or '').startswith('turn clock:')]
            pause,=pauses
            assert pause['text']==('turn clock: 1 agent(s) without a decision (away); the clock stays paused '
                                   'until every agent in the world has one or the bound for each has passed')
            assert pause.get('playerId') is None and pause.get('agentId') is None
            assert lost['seq']<pause['seq']<back['seq'] and b['t']<pause['t']<=back['t']<c['t']
            away[n+1]=(pid,b['t'],pause['t'],set())
        checked.add(n)
    return checked

def check_away_call(away,r):
    if r.get('kind') or r.get('round') not in away:return
    pid,start,end,seen=away[r['round']]
    who=r['playerId']
    assert type(who) is int and who!=pid and who not in seen
    assert start<r['t']<=end
    assert not r.get('error') and r.get('toolCalls')
    seen.add(who)

def away_rounds(away,gaps,called,failed):
    result=set(away)
    assert result<=gaps and result<=called and not result.intersection(failed)
    assert all(len(x[3])>0 for x in away.values())
    return result

def validate_clock_steps(pos, live, read_events, seams=(),terminal=None, *, people=(), away=None):
    frozen=disconnect_steps(pos,seams,terminal or {},read_events,people,away)
    i = 1
    while i < len(pos):
        a, b = pos[i-1], pos[i]
        step = b['gameTime'] - a['gameTime']
        assert a['t'] <= b['t']
        if terminal and b['turn'] in terminal:
            # A clock receipt, never an interpolated observation.
            assert abs(step-terminal[b['turn']])<.002
            i+=1
            continue
        if b['turn'] in frozen or abs(step - 2.4) < .002 or ((b['turn'] in seams or (not live and i == len(pos)-1)) and 0 <= step < 2.4):
            i += 1
            continue
        # If the game clock was still running when the server timed out,
        # the next normal sample captures the missing fraction of a tick.
        assert i+1 < len(pos) and 0 < step < 2.4
        c = pos[i+1]
        assert a['turn']+1 == b['turn'] == c['turn']-1 and b['t'] <= c['t']
        assert abs(c['gameTime'] - a['gameTime'] - 4.8) < .002
        note = (f"turn clock: the game clock didn't reach {a['gameTime']+2.4:.1f} s within 8 s "
                f"(last report: {b['gameTime']:.1f} s, running); no new turn until it reports paused")
        assert sum(1 for event in read_events()
                   if event.get('kind') == 'system' and event.get('agentId') is None
                   and event.get('playerId') is None and event.get('text') == note
                   and a['t'] < event['t'] <= b['t'] and b['t']-event['t'] <= 100) == 1
        i += 2


def combined(bind,name,live,with_source=False,*,compact=False):
    prior=bind.get('prior')
    if not prior:
        for row in stream(bind['event_dir'],name,live,compact=compact):
            yield (row,bind) if with_source else row
        return
    old=prior['status']
    for entry in combined(prior,name,False,with_source,compact=compact):
        row=entry[0] if with_source else entry
        n=row.get('round' if name=='llm' else 'turn') if name!='events' else None
        assert row['t']<=old['now'] and (not n or n<=old['turn'])
        yield entry
    for row in stream(bind['event_dir'],name,live,compact=compact):
        n=row.get('round' if name=='llm' else 'turn') if name!='events' else None
        assert row['t']>old['now']
        if name=='positions' and n==old['turn']:
            assert abs(row['gameTime']-old['gameTime'])<.002
            continue
        assert not n or n>old['turn']
        yield (row,bind) if with_source else row

def project(bind, *, include_turn_text=False, cache_llm=True):
    root=bind["root"]
    previous={}
    live=not(root/'final.json').exists()
    GAME=bind["game"]
    s,d=bind["status"],bind["event_dir"]
    after,then,last=0,0,-1
    assert bind['events']==d.name
    assert bind['logical']==s['runId'] and s['model']==bind['model']
    assert type(s['turn'])is int and s['turn']>after
    pos=[pick(r,'t turn gameTime states')for r in combined(bind,'positions',live)if r.get('turn')and r['turn']<=s['turn']]
    holds=held_labels(pos,bind,live)
    gaps=clock_gaps(pos,after,holds)
    seams=set()
    held_boundaries=[]; terminal={}
    history=bind
    while 'prior' in history:
        history=history['prior']
        old=history['status']
        first=next(i for i,row in enumerate(pos) if row['turn']>old['turn'])
        assert first>0
        seam=pos[first-1]
        seams.add(seam['turn'])
        if old.get('stopReason')=='extinction' and old['alive']==0:
            # An empty game can stop after the last positions were emitted.
            # The sealed native clock, rather than any invented player location,
            # certifies the elapsed ticks at an empty-world boundary.
            delta=old['turn']-seam['turn']
            elapsed=old['gameTime']-seam['gameTime']
            assert 0<=delta<=3 and -.002<=elapsed<=delta*2.4+.002
            assert seam['t']<=old['now']<pos[first]['t']
            for gap in range(seam['turn']+1,old['turn']+1):
                gaps.remove(gap)
                held_boundaries.append({**old,'turn':gap})
            if elapsed>.002:
                assert abs(elapsed/2.4-round(elapsed/2.4))<.002
                terminal[old['turn']]=elapsed
                pos.insert(first,dict(turn=old['turn'],gameTime=old['gameTime'],t=old['now']))
                seams.add(old['turn'])
            continue
        assert seam['turn'] in (old['turn'],old['turn']-1)
        assert seam['t']<=old['now']<pos[first]['t']
        assert abs(seam['gameTime']-old['gameTime'])<.002
        if seam['turn']<old['turn']:
            gaps.remove(old['turn'])
            held_boundaries.append(old)
    failed_rounds=set()
    called_rounds=set()
    provider_events=[]
    clock_events=[]

    turn=pos[-1]['turn'];cut=pos[-1]['t']
    # Include every recorded tail call once the shutdown has fully completed.
    # A held batch may have calls but no position or action receipt.
    if not live:
        turn=s['turn'];cut=s['now']
    file=bind.get('registry',d.parent/'research/lives.snapshot.json')
    people=obj(file)if file.exists()or not live else []
    if live:
        log=d.parent/'research/lives.journal.jsonl'
        if log.exists():
            updated={r['lifeId']:r for r in people}
            for row in stream(log.parent,'lives.journal',live):
                assert row['runId']==s['runId']
                updated[row['lifeId']]=row
            people=list(updated.values())
    assert len(people)==s['births'] and len(people)>=3
    ids={r['playerId'] for r in people}
    assert len(ids)==len(people) and all(type(i)is int and i>0 for i in ids)
    alias='pilot-'+GAME
    shown=[]
    mapping={s['runId']+':'+str(k):alias+':'+str(k)for k in ids}
    for r in people:
        assert r['runId']==s['runId'] and r['lifeId']==s['runId']+':'+str(r['playerId'])
        o=pick(r,'agentId lifeIndex playerId name generation bornAt diedAt lostAt ageAtDeath deathReason motherPlayerId')
        for k in ('lifeId','motherLifeId','lineageId'):
            if r.get(k) is not None:o[k]=mapping[r[k]]
        shown.append(dict(o,type='life'))
    assert all(type(r.get('bornAt'))is int and r['bornAt']<=cut for r in people)
    if live:assert all(not r.get('diedAt')or r['diedAt']<=cut for r in people)
    occupied=set();n=collections.Counter();say=collections.defaultdict(list)
    thoughts=collections.defaultdict(list);receipts=collections.defaultdict(list);public=[]
    for e in combined(bind,'events',live):
        assert type(e['seq'])is int and e['seq']>last and e['t']>then
        if (connection_event(e) or
            (e['kind']=='system' and (e.get('text') or '').startswith('turn clock:'))):
            clock_events.append(e)
        if e['t']>cut:continue
        if e['kind']=='system' and e.get('agentId') is None:
            text=e.get('text','')
            if text.startswith('LLM provider failing (') and text.endswith('agents are idle until it recovers'):
                provider_events.append((e['t'],'down'))
            if text=='LLM provider recovered':
                provider_events.append((e['t'],'up'))
        if e['kind']=='thought':
            thoughts[e['agentId'],e['playerId'],e['text']].append(e['t'])
        if e['kind']in ('action','system'):
            data=e.get('data')or{}
            if 'remember'in data or (data.get('action')or{}).get('type')in ('goal','set_goal')or data.get('invalidAction'):
                receipts[e.get('agentId'),e.get('playerId')].append(e)
        if e['kind']not in ('action','death','say','phrase'):continue
        item=event(e)
        if item['kind']=='say':say[item['playerId']].append((item['t'],item['text']))
        public.append(dict(type='worldEvent',event=item))
    away={}
    validate_clock_steps(pos,live,lambda:iter(clock_events),seams,terminal,people=people,away=away)
    pending={}
    for r,source in combined(bind,'llm',live,with_source=True,compact=cache_llm):
        assert r['t']>then
        if r.get('round'):assert r['round']>after
        if r['t']>cut or (r.get('round')or 0)>turn:continue
        # The scheduler can hold a batch with other players' completed calls.
        # One failed request explains the missing step. Keep all original calls
        # on their own round and match outcomes independently by life and time.
        if r.get('round') in gaps:
            called_rounds.add(r['round'])
            check_away_call(away,r)
        if r.get('round') in gaps and not r.get('kind') and r.get('error'):
            assert not r.get('toolCalls') and not r.get('reply')
            failed_rounds.add(r['round'])
        if r.get('kind') in ('yearline','yearblock','summary') and r.get('servedModel') is not None:
            if source['model']=='deepseek/deepseek-v4.1-flash':
                assert r['requestedModel']==r['servedModel']=='anthropic/claude-sonnet-4.6' and r['provider']=='Amazon Bedrock'
            else:
                assert source['model']=='deepseek/deepseek-v4.1-flash-1214' and matches(r,source)
        elif r.get('servedModel')is not None:assert matches(r,source)
        row=projection(r,previous,source)
        if not row:continue
        if row['type']=='decision':
            key=(r['playerId'],r['round'])
            assert key not in occupied
            occupied.add(key)
            n['calls'if row['native']else'unusable']+=1
            if row['limited']:n['partial']+=1
            if row['native']:pending[key]=(note(r,source),tool_text(r,source))
            if row['native'] and usable(r,source) and not r.get('reply'):
                row['noActionNote']=True
                n['toolOnly']+=1
        else:
            n[row['kind']]+=1
            if matches(r,source)and 'reasoningTokens'in r:
                usage=r['reasoningTokens']
                assert type(usage)is int and 0<=usage<=65536
                row['reasoningTokens']=usage
                n['meteredReflections']+=1
            if include_turn_text and row.get('kind')=='think' and matches(r,source):
                # Only the provider field of a DeepSeek player thinking turn, keyed by
                # that actual event. Never publish requests, developer messages,
                # action reasoning, debug data or incomplete responses.
                body=r.get('reasoning')
                if isinstance(body,str) and body.strip() and not r.get('error') and not r.get('partialReasoning'):
                    assert source['model'] in ('deepseek/deepseek-v4.1-flash','deepseek/deepseek-v4.1-flash-1214') and row.get('reasoningTokens',0)>0
                    row['gameThinkText']=body
            extra=reflection(r,source)
            if extra and any(0<=r['t']-t<=1000 for t in thoughts[r['agentId'],r['playerId'],extra['reflection']['text']]):
                row.update(extra);n['reflections']+=1
        shown.append(row)
    idle=provider_idle_rounds(pos,called_rounds,failed_rounds,provider_events,holds)
    waiting=away_rounds(away,gaps,called_rounds,failed_rounds)
    assert n['calls']>0 and gaps==failed_rounds|idle|waiting
    n['timeoutsWithoutStep']=len(failed_rounds)
    if idle:n['providerIdleWithoutStep']=len(idle)
    later={};following={}
    for row in reversed(shown):
        if row['type']!='decision':continue
        pid=row['playerId'];actor=row['agentId'];stop=later.get(pid,cut+1)
        answer,what=pending.get((pid,row['round']),({},None))
        if answer and any(row['t']<=t<stop for t in thoughts[actor,pid,answer['actionNote']]):
            row.update(answer);n['notes']+=1
        saved=stored(what,row['t'],stop,receipts[actor,pid])
        if saved:
            row['recordedTool']=saved
            n['rejected'if saved.get('rejected')else saved['name']]+=1
        tool=row['native']
        if what:
            assert tool and tool['name']==what[0]
            tool['arguments']={'text':what[1]}
            tool['hidden']=False
        elif tool and tool['name']=='say':
            # Older formats lack a verified submission envelope. Require a matching event.
            text=tool['arguments'].get('text')
            if not text or not any(row['t']<=t<later.get(pid,cut+1) and heard==text for t,heard in say[pid]):
                tool['arguments']={}
                tool['hidden']=True
                # The speaker's private attempt can reappear even when the world
                # actually spoke a truncated or corrected form. Keep the public event.
                nxt=following.get(pid)
                if nxt and not nxt['limited']:
                    nxt['observation'],nxt['limited']=visible(nxt['observation'],'unsafe')
                    n['partial']+=1
        if tool and tool['hidden']:n['restrictedArgs']+=1
        following[pid]=row
        later[pid]=row['t']
    if live:assert not(root/'final.json').exists()
    cuts=[]
    for held in held_boundaries:
        for r in shown:
            if r['type']!='decision' or r['round']!=held['turn']:continue
            if not any(e['event']['playerId']==r['playerId'] and r['t']<=e['event']['t']<=held['now'] for e in public):
                cuts.append([r['round'],r['playerId']])
    if not live and turn>pos[-1]['turn']:
        # Skip any result that belongs to the resumed life. A prior call
        # with a recorded event of its own remains part of normal history.
        for r in shown:
            if r['type']!='decision' or r['round']<=pos[-1]['turn']:continue
            if not any(e['event']['playerId']==r['playerId'] and e['event']['t']>=r['t'] for e in public):
                cuts.append([r['round'],r['playerId']])
    return dict(rows=shown+public,manifest=dict(round=turn,phase='started'if live else 'finished',counts=n,
                mode='relay',fixture=False,held=cuts),ledger=dict(runId=alias))


