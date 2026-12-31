"""The private relay owns mixed-trait calibration. The GPU accepts a linear gain."""
from pathlib import Path
import json,math
from scale import scale,digest
GAIN=.25
TRIAL_GAIN=0.4
assert 0 <= TRIAL_GAIN <= 1
def runtime(profile):
    keys=profile['strengths'].keys()
    assert 0 < profile['cap'] <= GAIN
    return {k:profile[k] for k in ('layer','vector_sha','width','gram')} | dict(
        strengths={k:GAIN for k in keys},founder={k:GAIN*.3 for k in keys},cap=.3,study=profile)
def project(life,token):
    profile=json.loads(Path(__file__).with_name('calibration.json').read_bytes())
    assert digest(runtime(profile))==token
    raw=[life['traits'][k] for k in 'OCEAN']
    w=[TRIAL_GAIN*v for v in scale(raw,profile)]
    coords=[x/GAIN for x in w]
    assert all(-1<=v<=1 for v in coords)
    assert all(math.isclose(a,b,abs_tol=1e-9)for a,b in zip(scale(coords,runtime(profile)),w,strict=True))
    return dict(life_id=life['life_id'],traits=dict(zip('OCEAN',coords,strict=True))),w
