"""Scale raw OCEAN traits to calibrated per-pole steering coefficients."""
import math,json,hashlib
def digest(o):
 return hashlib.sha256(json.dumps(o,sort_keys=True,allow_nan=False,separators=(',',':')).encode()).hexdigest()
def scale(genes,profile):
 assert len(genes)==5
 res=[]
 for x,d in zip(genes,'OCEAN'):
  assert math.isfinite(x) and -1<=x<=1
  side=d+('_high' if x>0 else '_low')
  top=profile['strengths'][side];floor=profile['founder'][side]
  assert 0<=floor<=top<=.65
  t=abs(x)
  val=floor*t/.30 if t<=.30 else floor+(t-.30)*(top-floor)/.70
  res.append(math.copysign(val,x))
 if 'correction' in profile:
  res=[math.fsum(u*v for u,v in zip(row,res,strict=True))for row in profile['correction']]
 # Bound the norm of the actual combined vector, including cross-trait correlations.
 gram=profile['gram']
 total=math.sqrt(max(0,sum(a*b*gram[i][j]for i,a in enumerate(res)for j,b in enumerate(res))))
 ratio=min(1.,profile['cap']/max(total,1e-20),profile['cap']/max(math.dist(res,[0]*5),1e-20))
 return [v*ratio for v in res]
