"""Reserve a worst-case amount before each call. Receipts carry microdollars and true provider charges."""
import hashlib, json, os, time, math, fcntl
from check import budget, MODEL, MAX_IN, MAX_OUT
import sonnet

def encode(o):return json.dumps(o,allow_nan=False,ensure_ascii=False,separators=(',',':')).encode()

class Capped(Exception):pass

def reserve(out):
    assert out['model']==MODEL
    if out['max_tokens']==sonnet.MAX_TOKENS:
        # The checked transcript uses at most one input token per UTF-8 byte
        # plus the same envelope allowance enforced by the writer.
        prompt=sum(len(m['content'].encode()) for m in out['messages'])+1024
        return math.ceil(prompt*MAX_IN+out['max_tokens']*MAX_OUT)+1
    # The guard restricts requests to this maximal context. Use the entire
    # context even for short actions, then settle against billed tokens.
    return math.ceil(262144*MAX_IN+(out['max_tokens']+4)*MAX_OUT)+4

class Ledger:
    def __init__(self,path):
        assert path.resolve()==path.absolute()
        self.f=path.open('xb',buffering=0)
        fcntl.flock(self.f,fcntl.LOCK_EX|fcntl.LOCK_NB)
        self.used=0;self.pending={};self.n=0;self.accepted=0
        self.budget=budget()
    def add(self,r):
        data=encode(r)+b'\n'
        if self.f.write(data)!=len(data):raise OSError('Incomplete cost receipt')
        os.fsync(self.f.fileno())
    def begin(self,run,kind,out,life_id):
        hold=reserve(out)
        if self.used+hold>self.budget:raise Capped()
        self.n+=1
        self.used+=hold
        extra={'writer':'flash1214'} if kind=='summary' else {}
        self.pending[self.n]=(life_id,hold,extra)
        self.add(dict(i=self.n,op='reserve',run=run,kind=kind,life_id=life_id,
                      request=hashlib.sha256(encode(out)).hexdigest(),hold=hold,wall=time.time(),**extra))
        return self.n
    def end(self,i,**meta):
        life,hold,extra=self.pending[i]
        # Retain the full reservation when a provider could have billed a
        # timed-out request or returned no valid price receipt.
        charge=hold
        if 'cost' in meta:
            assert meta['status']==200
            charge=math.ceil(meta['cost']*1e6)
            assert 0<=charge<=hold
        self.add(dict(i=i,op='finish',micro=charge,life_id=life,wall=time.time(),**meta,**extra))
        self.used+=charge-hold
        self.pending.pop(i)
        if 'failed' not in meta:self.accepted+=1
