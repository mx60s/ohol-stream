"""Terrain only. The sources are actual observers' pre-action views, never world survey files."""
from pathlib import Path
import os,sys,json,gzip,base64,hashlib,time,re,stat
import itertools
D=Path('/output/v38-89-west/runs/v38-89-west')
GAME='v38-89-west-r1-my6j8hi7'
PUBLIC='pilot-v38-89-west'
DAY8='4a91faa3f63b5c6e7f78a3329512f0e2355a3361bb8a31a438ff3b5c92b60dc1'
def regular(p):
    assert p.resolve()==p and p.is_file() and p.stat().st_nlink==1
    return p
def view(path):return json.loads(regular(path).read_bytes())
def logs(folder):
    result=[]
    for f in folder.iterdir():
        if f.name=='tiles.jsonl':result.append(((2,),f))
        elif m:=re.fullmatch(r'tiles\.jsonl\.(\d+)',f.name):result.append(((0,-int(m[1])),f))
        elif m:=re.fullmatch(r'tiles\.(\d{8}T\d{6}Z)(?:-(\d+))?\.jsonl',f.name):result.append(((1,m[1],int(m[2] or '1')),f))
    return [regular(p)for _,p in sorted(result)]
def roster(root):
    book=root/'logs/research'
    snap=book/'lives.snapshot.json'
    ix=snap.stat().st_ino
    people={p['playerId']:p['agentId']for p in view(snap) if p['runId']==GAME}
    with regular(book/'lives.journal.jsonl').open('rb') as f:
        for line in f:
            if line.endswith(b'\n') and line.strip():
                p=json.loads(line)
                if p['runId']==GAME:people[p['playerId']]=p['agentId']
    assert ix==snap.stat().st_ino and people
    return people
def valid(x,y):return type(x)is int and type(y)is int and -10**7<=x<=10**7 and -10**7<=y<=10**7 and (x,y)!=(1977,1977)
def wire(obj):return json.dumps(obj,allow_nan=False,separators=(',',':')).encode()
def apply(rows,people,grid,limit):
    ntiles,nrows,missing,invalid=0,0,0,0
    start=last=0
    for line in rows:
        r=json.loads(line)
        t=r['turn'];pid=r['playerId'];ox=r['x'];oy=r['y']
        assert type(t)is int and last<=t<=limit and r['radius']==8
        if not start:start=t
        last=t
        assert people[pid]==r['agentId']
        nrows+=1
        if not valid(ox,oy):
            invalid+=1;continue
        for cell in r['tiles']:
            x,y,b=cell[:3]
            if not (valid(x,y) and abs(x-ox)<=8 and abs(y-oy)<=8):
                invalid+=1;continue
            assert type(b)is int and -1<=b<=255
            ntiles+=1
            if b<0:missing+=1
            key=(x,y)
            prev=grid.get(key)
            if prev is None or b>=0:
                rank=(t,-max(abs(x-ox),abs(y-oy)),-pid)
                if prev is None or b>=0 and (prev[0]<0 or rank>prev[1:]):
                    grid[key]=(b,*rank)
    return [start,last,nrows,ntiles,missing,invalid,len(grid)]
def frozen(root=D):
    os.nice(13)
    labels=[4268,6911,11027,14291,23541,32105,46366,60448]
    grid={}
    people=roster(root)
    assert len(people)==943
    last=0;report=[]
    previous=None
    for t in labels:
        f=(root/'segments'/str(t) if t!=60448 else root)/'final.json'
        sig=hashlib.sha256(regular(f).read_bytes()).hexdigest()
        st=view(f)
        if t==60448:assert sig==DAY8
        if previous:assert st['checkpoint']['finalSHA']==previous
        previous=sig
        assert st['runId']==GAME and st.get('mock') is False and st['turn']==t
        p=Path(st['eventsDir']).name
        assert p.startswith(GAME+'-')
        files=logs(root/'logs'/p)
        def lines():
            for path in files:
                with path.open('rb') as stream:
                    for line in stream:
                        assert line.endswith(b'\n')
                        yield line
        data=apply(lines(),people,grid,t)
        assert data[0]==last+1 and data[1]==t
        report.append(data)
        print('Observed',*data,flush=True)
        last=t
    a=sorted([[x,y,b] for (x,y),(b,*_) in grid.items()])
    checksum=hashlib.sha256(wire(a)).hexdigest()
    return dict(runId=PUBLIC,round=last,cells=a,report=report,digest=checksum)
