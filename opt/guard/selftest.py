"""Offline mock relay checks. No sockets or external credentials."""
import asyncio,json,tempfile,time,sys
from pathlib import Path
from types import SimpleNamespace
if not __debug__:raise RuntimeError('Assertions required')
sys.path.insert(0,str(Path(__file__).resolve().parent))
import projection
import relay,policy,community,intent
from rate import Ledger
from check import Route,GAME,CONCURRENCY,THINK_TOKENS
from starvation import cluster
from multidict import CIMultiDict

route=Route('fixture1','local-fixture-token-123456789',time.time()+45600,projection.digest(projection.runtime(json.loads(Path(__file__).with_name('calibration.json').read_bytes()))))
assert route.base=='https://fixture1-8000.proxy.runpod.net/v1/'
fake_host='west-66.us-east.modal.host'
modal_route=Route(fake_host,route.token,route.deadline,route.sha)
assert modal_route.base=='https://west-66.us-east.modal.host/v1/'
assert modal_route.token not in repr(modal_route) and fake_host not in repr(modal_route)
for forbidden in ['https://'+fake_host,fake_host+'/v1/',fake_host+'.invalid',fake_host+':443',
                  'x.us-east.modal.host','guest@'+fake_host,'west-66.x.y.modal.host',
                  'west66.'+'x'*25+'.modal.host','west-66.US.modal.host','127.0.0.1']:
    try:Route(forbidden,route.token,route.deadline,route.sha)
    except ValueError as err:assert forbidden not in str(err)
    else:raise AssertionError('Accepted an unreviewed GPU host')
class Reply:
    headers={}
    def __init__(self,data,status=200):self.data=data;self.status=status
    async def __aenter__(self):
        await asyncio.sleep(.001)
        return self
    async def __aexit__(self,*_):pass
    async def json(self):return self.data
class GPU:
    calls=0;finished=False;bad=False;ctx=False;timeout_once=False;poll=None
    def verify(self,url,kw):
        assert {k:v for k,v in kw['headers'].items() if k!='X-Ohol-Poll'}==route.headers and kw['allow_redirects'] is False
        assert url.startswith(route.base)
    def get(self,url,**kw):
        self.verify(url,kw);assert url==route.base+'study-ready'
        return Reply(dict(sha=route.sha,ready=True,study=relay.STUDY_CONTROL['plan_sha']))
    def post(self,url,**kw):
        self.verify(url,kw)
        out=json.loads(kw['data'])
        assert url==route.base+'chat/completions' and out['sha']==route.sha
        assert out['control']==relay.STUDY_CONTROL
        assert set(out)=={'control','kind','messages','max_tokens','temperature','response_format','life','sha'}
        self.calls+=1
        k=out['kind'];life=out['life']
        assert 'life_id' not in json.dumps(out['messages'])
        assert route.token not in json.dumps(out)
        token=kw['headers'].get('X-Ohol-Poll')
        if k=='think':
            assert token and len(token)==40
            if self.poll is None:
                self.poll=(token,kw['data'])
                return Reply({'status':'pending'},202)
            assert self.poll==(token,kw['data'])
            self.poll=None
        else:assert token is None and self.poll is None
        if self.timeout_once:
            assert k=='think'
            self.timeout_once=False
            self.previous=out
            return Reply({},524)
        if getattr(self,'previous',None) is not None:
            assert self.previous==out
            self.previous=None
        if self.ctx:return Reply({'error':'context'},400)
        if k=='decision':
            assert out['response_format']['json_schema']['schema']['required']==['note','choice']
            assert out['max_tokens']==400
            content=json.dumps(dict(note='Examine the camp.',choice=dict(name='look',arguments={})))
        elif k=='think':
            assert out['response_format']['json_schema']['name']=='reflection' and out['max_tokens']==THINK_TOKENS
            content=json.dumps(dict(thought='I found water.',goal='Tell the others.'))
        else:
            assert k=='summary' and out['response_format'] is None and out['max_tokens']==200
            content='I looked around.'
        stamp=dict(sha=route.sha,control=relay.STUDY_CONTROL.copy(),life_id=life['life_id'],weights=[life['traits'][t]*projection.GAIN for t in 'OCEAN'])
        if self.bad:stamp['weights'][0]=.95
        message=dict(role='assistant',content=content)
        u=dict(prompt_tokens=100,completion_tokens=40,cost=0)
        if k=='think':
            message['reasoning_content']='Synthetic game text.'
            u['completion_tokens_details']=dict(reasoning_tokens=4)
        return Reply(dict(id=f'test-{self.calls}',model=relay.MODEL,provider=relay.PROVIDER,personality=stamp,usage=u,
                          choices=[dict(index=0,message=message,finish_reason='stop')]))
def header(i):
    return json.dumps(dict(life_id=GAME+'-r1-abc:'+str(i),traits=dict(O=i/24,C=.5,E=-1,A=0,N=1)))
def request(srv,kind='decision',i=1):
    system='Watch your food and the local weather.\n'+community.COMMUNITY+'\n\n'+community.HOME+'\n'+intent.OLD
    q=dict(model=relay.MODEL,stream=False,temperature=.8,provider={'order':['self-hosted'],'allow_fallbacks':False},
           messages=[dict(role='system',content=system),dict(role='user',content='Hello.')])
    if kind=='decision':
        look={'name':'look','parameters':{'properties':{},'required':[]}}
        q.update(tool_choice='required',max_tokens=400,tools=[{'type':'function','function':look}],reasoning={'effort':'none'})
    elif kind=='think':q.update(max_tokens=1900,response_format={'type':'json_object'},reasoning={'max_tokens':1400})
    else:q.update(max_tokens=200,chat_template_kwargs={'enable_thinking':False})
    async def body():return q
    return SimpleNamespace(headers=CIMultiDict({'Authorization':'Bearer '+srv.token,'X-OHOL-Life':header(i)}),
                           method='POST',remote='127.0.0.1',json=body)
cls=policy.install(relay)
async def exercise(tmp):
    ledger=Ledger(tmp/'receipts.jsonl')
    client=GPU()
    await relay.ready(client,route)
    srv=cls(GAME,ledger,client,route)
    req=request(srv);req.headers['Authorization']='wrong'
    assert (await srv.reply(req)).status==403 and not client.calls
    done=await asyncio.gather(*(srv.reply(request(srv,i=i+1)) for i in range(CONCURRENCY)))
    for res in done:
        assert res.status==200 and b'personality' not in res.body
        item=json.loads(res.body)['choices'][0]
        assert item['finish_reason']=='tool_calls' and item['message']['tool_calls'][0]['function']['name']=='look'
    for kind in ('think','summary'):
        res=await srv.reply(request(srv,kind))
        assert res.status==200 and b'weights' not in res.body
    assert len(srv.lives)==24 and ledger.n==ledger.accepted==26 and not ledger.pending
    client.timeout_once=True
    response=await srv.reply(request(srv,'think'))
    assert response.status==200 and not srv.halt and not client.timeout_once and client.previous is None and client.poll is None
    assert ledger.n==28 and ledger.accepted==27 and not ledger.pending
    client.ctx=True
    assert (await srv.reply(request(srv))).status==400 and not srv.halt
    client.ctx=False;client.bad=True
    assert (await srv.reply(request(srv))).status==400 and srv.halt=='errors'
    assert not ledger.pending and ledger.used==0
    ledger.f.close()
    data=(tmp/'receipts.jsonl').read_text()
    assert route.token not in data and route.pod not in data and 'messages' not in data
    assert sum('personality' in json.loads(l) for l in data.splitlines())==27
    for row in map(json.loads,data.splitlines()):
        if 'personality' in row:assert row['personality']['control']==relay.STUDY_CONTROL
    assert not client.finished
    for txt in ['{}',header(25),header(0),header(1).replace('O','Q'),header(1).replace('"C":','"C":1,"C":')]:
        try:relay.parsed_life(txt)
        except relay.Reject:pass
        else:raise AssertionError('Malformed life accepted')
    srv.halt='';srv.limit=time.monotonic()-1
    assert srv.stopped() and srv.halt=='deadline'
    assert cluster([dict(bornAt=0,diedAt=i+1,deathReason='hunger') for i in range(3)],0,10)['hunger']==3
for route in (route,modal_route):
    with tempfile.TemporaryDirectory() as tmp:asyncio.run(exercise(Path(tmp).resolve()))
print('Passed mock West 88 relay checks. 24 simultaneous decisions, think, summary, context, drift, starvation, deadline, 524 retry, and no shutdown.')
