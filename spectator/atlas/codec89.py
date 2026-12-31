"""Rows of consecutive explored squares. Unvisited gaps are never filled."""
import gzip,json
RUN='pilot-v38-89-west'
def pack(grid,turn):
    rows=[]
    for x,y in sorted(grid,key=lambda p:(p[1],p[0])):
        b=grid[(x,y)][0]
        if rows and rows[-1][1]==y and rows[-1][2]==b and rows[-1][0]+rows[-1][3]==x:
            rows[-1][3]+=1
        else:rows.append([x,y,b,1])
    data=json.dumps(dict(runId=RUN,turn=turn,count=len(grid),rows=rows),separators=(',',':')).encode()
    return gzip.compress(data,compresslevel=3,mtime=0)
def unpack(blob):
    assert type(blob) is bytes and len(blob)<2_000_000
    body=json.loads(gzip.decompress(blob))
    assert body['runId']==RUN and body['turn']>=60448
    count=body['count']
    assert type(count)is int and 0<count<=2_000_000
    out=[]
    prev=None;end=None
    for x,y,b,n in body['rows']:
        assert all(type(k)is int for k in (x,y,b,n))
        assert -1<=b<=255 and 0<n<=count-len(out)
        assert prev is None or y>prev or y==prev and x>=end
        prev=y;end=x+n
        for k in range(x,end):out.append([k,y,b if b>=0 else 7,0,0])
    assert len(out)==count
    return dict(runId=RUN,block=1,cells=out)
