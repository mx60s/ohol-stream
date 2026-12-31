"""Loopback-only OpenRouter relay for a single West 89 colony, with no personality steering."""
import aiohttp, asyncio, time, secrets, hashlib, json, math, collections, re, os
from aiohttp import web
import sonnet
from structured import format_actions, unpack
from check import MODEL, PROVIDER, ORDER, TAG, GAME, API, CONCURRENCY, THINK_TOKENS, PROMPT_TOKENS, DURATION, MAX_IN, MAX_OUT
from rate import encode, Capped, reserve
if not __debug__:raise RuntimeError('Assertions required')
STOP=()
# aiohttp raises ClientPayloadError separately from ClientConnectionError
# when the body ends early (e.g. truncated chunked or Content-Length replies).
TRANSPORT_ERRORS=(aiohttp.ClientPayloadError,aiohttp.ClientConnectionError,asyncio.TimeoutError,ConnectionError)
class TransportDeferred(Exception):pass
class Reject(Exception):pass
class Context(Exception):pass
class WriterRejected(Exception):pass
class WriterDeferred(Exception):
    def __init__(self,seconds):
        self.seconds=min(900,max(5,math.ceil(seconds)))
class Cooldown(Exception):pass
class Busy(Exception):
    def __init__(self,seconds):self.seconds=seconds
class Throttled(Busy):pass
def guard(x):
    if not x:raise Reject()
def unique(pairs):
    result=dict(pairs)
    guard(len(pairs)==len(result))
    return result
def score(x):return type(x) in (float,int) and math.isfinite(x) and -1<=x<=1
def parsed_life(text):
    guard(isinstance(text,str) and len(text)<=512)
    obj=json.loads(text,object_pairs_hook=unique)
    guard(type(obj) is dict and set(obj) in ({'life_id','traits'},{'life_id','drawOrdinal','traits'},{'life_id'}))
    guard(isinstance(obj['life_id'],str) and re.fullmatch(re.escape(GAME)+r'-r1-[0-9a-z]{1,32}:[1-9][0-9]{0,15}',obj['life_id']))
    if 'drawOrdinal' in obj:guard(type(obj['drawOrdinal']) is int and 0<=obj['drawOrdinal']<2**32)
    if 'traits' not in obj:return obj
    traits=obj['traits']
    guard(type(traits) is dict and set(traits)==set('OCEAN') and all(score(v) for v in traits.values()))
    return obj

def prepare(q):
    # All roles share one backbone. The 200-token transcript has a distinct,
    # independently validated schema, unlike ordinary actions and reflections.
    if isinstance(q,dict) and q.get('max_tokens')==sonnet.MAX_TOKENS:
        guard(q.get('model')==MODEL==sonnet.MODEL and q.get('usage')=={'include':True})
        guard(q.keys()<=set('model temperature messages max_tokens stream chat_template_kwargs usage provider'.split()))
        guard(q.get('stream') is False and q['temperature']==.8 and q['max_tokens']==sonnet.MAX_TOKENS)
        guard(q.get('provider')==dict(order=[ORDER],allow_fallbacks=False))
        guard(q.get('chat_template_kwargs')=={'enable_thinking':False})
        messages=q['messages']
        guard(isinstance(messages,list) and len(messages)==2 and [m['role'] for m in messages]==['system','user'])
        system=messages[0]['content']
        if isinstance(system,list):
            guard(len(system)==1 and system[0].get('type')=='text')
            system=system[0]['text']
        return 'summary',sonnet.query(system,messages[1]['content'])
    # The only allowed game calls are an ordinary action and a reflection.
    guard(isinstance(q,dict) and q['model']==MODEL and q.get('stream') is False and q['temperature']==.8)
    guard(q.keys()<=set('model temperature messages max_tokens tools tool_choice parallel_tool_calls stream response_format reasoning chat_template_kwargs usage provider'.split()))
    guard(q.get('provider')==dict(order=[ORDER],allow_fallbacks=False))
    guard(q.get('chat_template_kwargs',{}).get('enable_thinking',False)is False)
    guard(isinstance(q['messages'],list)and 1<=len(q['messages'])<=250)
    guard(q['messages'][0]['role']=='system'and all(m.get('role')in ('system','assistant','user','tool')for m in q['messages']))
    txt=encode(q).decode()
    guard(len(txt)<240000 and not re.search(r'(?i)\b(?:hf_|sk-or-|sk-proj-|rp_)[a-zA-Z0-9_-]{16,}|\bBearer\s+[\w-]{18,}|/Users/|-----BEGIN PRIVATE|runpod\.net|modal\.host|\b(?:authorization|api[_ -]?key)\s*[:=]',txt))
    out={k:q[k]for k in ['messages','max_tokens','temperature']}
    out.update(model=MODEL,stream=False,usage=dict(include=True),
               provider=dict(only=[TAG],allow_fallbacks=False,zdr=True,data_collection='deny',
                             max_price=dict(prompt=MAX_IN,completion=MAX_OUT)))
    if q.get('tools'):
        out['reasoning']=dict(enabled=False,exclude=True)
        guard(q.get('tool_choice')=='required'and not q.get('parallel_tool_calls')and not q.get('response_format') and q['max_tokens']==400)
        guard(q.get('reasoning',{}).get('effort')=='none' and all(x['type']=='function'for x in q['tools']))
        format_actions(q,out)
        return 'decision',out
    if q.get('response_format'):
        guard(q['response_format']==dict(type='json_object') and q['max_tokens']==1900)
        guard(q.get('reasoning')==dict(max_tokens=1400) and not q.get('chat_template_kwargs'))
        out['max_tokens']=THINK_TOKENS
        out['reasoning']=dict(effort='medium')
        out['response_format']=dict(type='json_schema',json_schema=dict(name='reflection',strict=True,schema=dict(type='object',properties=dict(thought=dict(type='string',minLength=1,maxLength=300),goal=dict(type='string',minLength=1)),additionalProperties=False,required=['thought','goal'])))
        return 'think',out
    raise Reject()

async def get_balance(client,route):
    """Only a numeric balance enters game monitoring; no key metadata."""
    async def read(path):
        async with client.get(API+path,headers=route.headers,allow_redirects=False,
                              timeout=aiohttp.ClientTimeout(total=10,connect=5)) as res:
            guard(res.status==200)
            return (await res.json())['data']
    credits, key = await asyncio.gather(read('credits'),read('key'))
    amount=credits['total_credits']-credits['total_usage']
    if key.get('limit_remaining') is not None:amount=min(amount,key['limit_remaining'])
    guard(math.isfinite(amount))
    return max(0,math.floor(amount*1e6))

async def ready(client,route):
    guard(not any(p.exists() for p in STOP))
    route.balance=await get_balance(client,route)
    route.checked=time.monotonic()
    guard(route.balance>0)

class Relay:
    def __init__(self,run,ledger,client,route):
        guard(run==GAME and route.checked>0)
        self.token=secrets.token_urlsafe(32)
        self.run=run
        self.ledger=ledger
        self.client=client
        self.route=route
        self.halt=''
        self.calls=collections.Counter()
        self.failures=0
        self.consecutive=0
        self.after=0.
        self.gate=asyncio.Semaphore(CONCURRENCY)
        self.throttled=0
        self.rate_window=collections.deque()
        self.rate_gate=asyncio.Lock()
        self.rate_probe=False
        self.rate_blocked=0
        self.rate_ramp_until=0.
        self.rate_next=0.
        self.lives={}
        self.run_id=None
        self.limit=time.monotonic()+DURATION+145
        self.writer_after=0.
        self.writer_gate=asyncio.Semaphore(4)
        self.writer_failures=0
        self.credit_ceiling=route.balance
        self.credit_refreshed=route.checked
        self.credit_lock=asyncio.Lock()

    @property
    def credit_usd(self):
        return max(0,self.credit_ceiling-self.ledger.used)/1e6

    def stopped(self):
        if not self.halt and time.monotonic()>=self.limit:self.halt='deadline'
        return self.halt or any(p.exists() for p in STOP)

    async def refresh(self):
        """Allow later top-ups. Do not add in-flight holds to observed balance."""
        if time.monotonic()-self.credit_refreshed<(10 if self.credit_usd<1 else 90):return
        async with self.credit_lock:
            if time.monotonic()-self.credit_refreshed<(10 if self.credit_usd<1 else 90):return
            known=self.ledger.used-sum(v[1] for v in self.ledger.pending.values())
            try:amount=await get_balance(self.client,self.route)
            except Exception:
                # The last ceiling and the dollar cap remain in force.
                print('Could not refresh credit, retaining prior ceiling',flush=True)
            else:self.credit_ceiling=known+amount
            self.credit_refreshed=time.monotonic()

    async def begin(self,kind,out,life_id):
        await self.refresh()
        guard(not self.stopped())
        hold=reserve(out)
        if self.ledger.used+hold>min(self.ledger.budget,self.credit_ceiling):
            # A short hold can resolve while an expensive reflection is still pending.
            if self.ledger.pending:raise Busy(1)
            self.halt='limit' if self.ledger.budget<=self.credit_ceiling else 'credits'
            raise Capped()
        return self.ledger.begin(self.run,kind,out,life_id)

    def note_throttle(self):
        # Multiple requests already in flight may hit the same provider limit.
        # Maintain lifetime telemetry, but count recent 429s separately from errors.
        now=time.monotonic()
        self.throttled+=1
        self.rate_window.append(now)
        while self.rate_window[0]<=now-600:
            self.rate_window.popleft()
        self.rate_probe=True
        if len(self.rate_window)>=360 and not self.halt:self.halt='rate limit'

    async def deliver(self,q,kind,out,lid,deadline):
        # A real pending request tests the route after cooldown. Release the
        # remaining batch gradually only once that request succeeds. In normal
        # traffic neither the lock nor the initial stagger affects throughput.
        if self.rate_probe or self.rate_ramp_until>time.monotonic():
            wait=deadline-time.monotonic()-2
            if wait<=0:raise Cooldown()
            try:await asyncio.wait_for(self.rate_gate.acquire(),wait)
            except asyncio.TimeoutError:raise Cooldown() from None
            try:
                while max(self.after,self.rate_next)>time.monotonic():
                    ready_at=max(self.after,self.rate_next)
                    if ready_at+2>=deadline:raise Cooldown()
                    await asyncio.sleep(max(0,ready_at-time.monotonic()))
                guard(not self.stopped())
                if self.rate_probe:
                    before=self.throttled
                    try:answer=await self.once(q,kind,out,lid,deadline-time.monotonic())
                    except Throttled:
                        self.rate_blocked+=1
                        if self.rate_blocked>=12 and not self.halt:self.halt='rate limit'
                        raise
                    self.rate_blocked=0
                    if before==self.throttled:
                        self.rate_probe=False
                        self.rate_ramp_until=time.monotonic()+3
                        self.rate_next=time.monotonic()+.125
                    return answer
                if self.rate_ramp_until>time.monotonic():self.rate_next=time.monotonic()+.125
            finally:
                self.rate_gate.release()
        left=deadline-time.monotonic()
        if left<2:raise TimeoutError()
        return await self.once(q,kind,out,lid,left)

    async def send(self,q,life):
        start=time.monotonic()
        lid=life['life_id']
        run_id=lid.split(':')[0]
        if self.run_id is None:self.run_id=run_id
        guard(self.run_id==run_id)
        self.lives.setdefault(lid,True)
        try:kind,out=prepare(q)
        except sonnet.Invalid:raise WriterRejected() from None
        if kind=='summary':
            return await self.write_summary(out,lid)
        deadline=min(self.limit,start+(285 if kind=='think' else 90))
        async with self.gate:
            for n in range(3):
                while self.after>time.monotonic():
                    if self.after+2>=deadline:raise Busy(2)
                    await asyncio.sleep(self.after-time.monotonic()+secrets.randbelow(300)/1000)
                guard(not self.stopped())
                left=deadline-time.monotonic()
                if left<2:raise TimeoutError()
                try:return await self.deliver(q,kind,out,lid,deadline)
                except TRANSPORT_ERRORS:
                    if self.halt:raise
                    # No answer reached the game. Retry the identical request
                    # once within its original deadline, with a new reservation.
                    if n>=1 or deadline-time.monotonic()<=3:raise TransportDeferred() from None
                    await asyncio.sleep(1)
                except Busy as b:
                    self.after=max(self.after,time.monotonic()+max(b.seconds,2.25*2**n))
                    if n==2 or self.halt:raise
        raise Reject()

    async def write_summary(self,out,lid):
        guard(out['model']==sonnet.MODEL)
        remaining=self.writer_after-time.monotonic()
        if remaining>0:raise WriterDeferred(remaining)
        if self.writer_gate.locked():raise WriterDeferred(10)
        async with self.writer_gate:
            try:i=await self.begin('summary',out,lid)
            except Busy:raise WriterDeferred(10) from None
            start=time.monotonic()
            try:
                r=await asyncio.wait_for(sonnet.send(self.client,self.route.token,out),40)
                u=r['usage']
                self.ledger.end(i,status=200,model=r['model'],provider=r['provider'],providerTag=sonnet.TAG,
                     cost=u['cost'],prompt=u['prompt_tokens'],completion=u['completion_tokens'],
                     reasoning=0,captured=False,ms=round(1000*(time.monotonic()-start)),finish='stop',
                     receipt=hashlib.sha256(r['id'].encode()).hexdigest())
                self.calls['summary']+=1
                if start>=self.writer_after:self.writer_failures=0
                return 'summary',r
            except BaseException as e:
                if i in self.ledger.pending:self.ledger.end(i,status=0,failed='unavailable')
                if not isinstance(e,Exception):raise
                if str(e)=='Flash memory HTTP 402':self.halt='credits'
                self.writer_failures+=1
                delay=min(600,15*2**min(6,self.writer_failures-1))
                self.writer_after=max(self.writer_after,time.monotonic()+delay)
                print('Memory writer deferred (transport)',delay,flush=True)
                raise WriterDeferred(delay) from None

    async def once(self,q,kind,out,lid,left):
        i=await self.begin(kind,out,lid)
        start=time.monotonic()
        status=0
        reading_body=False
        try:
            async with self.client.post(API+'chat/completions',data=encode(out),headers=self.route.headers,
                      allow_redirects=False,timeout=aiohttp.ClientTimeout(total=left,connect=8)) as res:
                status=res.status
                if status!=200:
                    if status in (429,500,502,503,504,524):
                        retry=res.headers.get('Retry-After','')
                        error=Throttled if status==429 else Busy
                        raise error(int(retry) if retry.isdecimal() else 0)
                    if status in (400,413):
                        try:message=(await res.json()).get('error',{}).get('message','')
                        except Exception:message=''
                        if re.search(r'context length|too many tokens|context window',str(message),re.I):
                            raise Context()
                    self.halt='credits' if status==402 else 'routing'
                    raise Reject()
                reading_body=True
                r=await res.json()
                reading_body=False
            guard('error'not in r and r.get('model')==MODEL and r.get('provider')==PROVIDER)
            u=r['usage'];a=u['prompt_tokens'];b=u['completion_tokens']
            guard(type(a)is int and type(b)is int and 0<a<=262144 and 0<=b<=out['max_tokens']+4)
            guard(type(u['cost']) in (int,float) and 0<=u['cost'] and math.ceil(u['cost']*1e6)<=math.ceil(a*MAX_IN+b*MAX_OUT)+3)
            guard(isinstance(r.get('id'),str) and len(r['id'])>0)
            guard(len(r['choices'])==1 and 'message'in r['choices'][0])
            ch=r['choices'][0];m=ch['message']
            t=(u.get('completion_tokens_details') or {}).get('reasoning_tokens') or 0
            guard(type(t)is int and 0<=t<=b)
            details=m.get('reasoning_details') or []
            captured=any(isinstance(v,str)and v.strip()for v in (m.get('reasoning'),m.get('reasoning_content'),*[v.get('text')for v in details if v.get('type')=='reasoning.text']))
            self.ledger.end(i,status=200,reasoning=t,captured=captured,prompt=a,completion=b,
                            ms=round(1000*(time.monotonic()-start)),model=MODEL,provider=PROVIDER,providerTag=TAG,
                            cost=u['cost'],finish=ch.get('finish_reason'),receipt=hashlib.sha256(r['id'].encode()).hexdigest())
            if kind=='decision':
                guard(t==0 and not captured and not details)
                for field in ('reasoning','reasoning_details','reasoning_content'):m.pop(field,None)
                unpack(r,q)
            # The usage counter and optional reasoning text are separate provider fields.
            # Forward the original reflection to the game parser, which handles an empty
            # or malformed conclusion for that player. Keep both receipt fields verbatim.
            self.consecutive=0
            self.calls[kind]+=1
            return kind,r
        except BaseException as e:
            if i in self.ledger.pending:self.ledger.end(i,status=status,failed=type(e).__name__)
            if isinstance(e,Context):raise
            if status==429 and isinstance(e,Throttled):
                self.note_throttle()
                raise
            self.consecutive+=1
            self.failures+=1
            # A 200 header alone does not establish receipt of a full body.
            # Invalid JSON, content type, route, usage and price stay fatal.
            interrupted=reading_body and isinstance(e,TRANSPORT_ERRORS)
            if not self.halt:
                if self.consecutive>=12 or self.failures>=80 or (status==200 and not interrupted):self.halt='errors'
            print('Request unsuccessful',type(e).__name__,status,kind,flush=True)
            raise
    async def reply(self,req):
        if req.remote!='127.0.0.1'or not secrets.compare_digest(req.headers.get('Authorization',''),'Bearer '+self.token):return web.Response(status=403)
        if req.method=='GET':
            return web.json_response(dict(data=[dict(id=MODEL,max_model_len=PROMPT_TOKENS)]))
        try:
            guard(len(req.headers.getall('X-OHOL-Life',[]))==1)
            life=parsed_life(req.headers['X-OHOL-Life'])
            q=await req.json()
            _,result=await self.send(q,life)
            return web.json_response(result)
        except TransportDeferred:
            # The game treats 408 as transient but does not immediately replay
            # it three more times as it would a 5xx.
            return web.json_response(dict(error=dict(message='request timed out')),status=408)
        except WriterDeferred as e:
            return web.json_response(dict(error=dict(message='writer deferred')),status=429,
                                     headers={'Retry-After':str(e.seconds)})
        except WriterRejected:
            return web.json_response(dict(error=dict(message='writer input rejected')),status=422,
                                     headers={'X-OHOL-Writer':'rejected'})
        except Context:
            return web.json_response(dict(error=dict(message='context length exceeded')),status=400)
        except (KeyError,TypeError,ValueError,AssertionError,OverflowError) as e:
            self.halt='format'
            print('Unexpected local schema',type(e).__name__,flush=True)
        except Exception as e:
            if isinstance(e,Reject) and not self.halt:self.halt='format'
        if self.halt=='rate limit' or (not self.halt and self.rate_probe):
            return web.json_response(dict(error=dict(message='rate limited')),status=429,
                                     headers={'Retry-After':str(max(1,math.ceil(self.after-time.monotonic())))})
        return web.json_response(dict(error=dict(message='request declined')),status=400 if self.halt else 503)
    async def start(self):
        app=web.Application(client_max_size=512*1024)
        app.router.add_get('/v1/models',self.reply,allow_head=False)
        app.router.add_post('/v1/chat/completions',self.reply)
        self.runner=web.AppRunner(app,access_log=None,shutdown_timeout=40)
        await self.runner.setup()
        site=web.TCPSite(self.runner,'127.0.0.1',0)
        await site.start();port=self.runner.addresses[0][1]
        return dict(base_url=f'http://127.0.0.1:{port}/v1',api_key=self.token,model=MODEL,side=MODEL)
