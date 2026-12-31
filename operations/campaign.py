"""Install and arm the single West 89 successor after its keyless restoration succeeds."""
import sys,os,hashlib,json,time,modal,runpy
from pathlib import Path
import demo,bridge as b,rehearsal
D=Path(__file__).resolve().parent
os.umask(0o077)
def sha(p):return hashlib.sha256((D/p).read_bytes()).hexdigest()
def stamp():
 return hashlib.sha256(('ongoing/v1 '+rehearsal.fingerprint()+' '+sha('bridge.py')+' '+sha('campaign.py')).encode()).hexdigest()
def ctrl():return modal.Dict.from_name(b.SERIES)
def clean(c):
 assert __debug__ and not b.stopped(c) and not c.get('failure') and not c.get('ongoing:error')
 assert not c.get('ongoing:armed') and not c.get('s007:claim') and not c.get('s007:job')
 assert c.get('resume1214:armed')['stamp']==b.PREVIOUS==c.get('s006:claim')['stamp']
 assert c.get('s006:job')==b.S006_JOB and c.get('s005:status')['backup']['sha']==b.S005
 assert b.successor(c.get('s005:status')) and c.get('progress')['slot']=='s006'
 current=c.get('s006:status')
 assert current['seam']==23541 and current['turn']>23541 and current['alive']>0 and current['phase']=='playing'
 assert current['model']==b.MODEL and not current['failed'] and not current['halt']
 assert current['id']==b.GAME and not current['committed']
 assert c.get('latest')['slot']=='s006' and time.time()-current['at']<120
 assert modal.Function.from_name(b.LEGACY,'active').get_current_stats().num_running_inputs==1
 assert modal.Function.from_name(b.ARCHIVE,'preserve').hydrate().object_id
def run(n,s):
 import sys
 sys.path.insert(0,'/opt/driver')
 import bridge
 return bridge.active(n,s)
def hold(s):
 import sys
 sys.path.insert(0,'/opt/driver')
 import bridge
 return bridge.wait_for_commit(s)
def install():
 clean(ctrl())
 sys.path.insert(0,str(D.parent.parent/'v38-proxy'))
 import check
 auth=modal.Secret.from_dict({'OPENROUTER_API_KEY':check.key()})
 app=modal.App(b.NAME,include_source=False)
 volume=modal.Volume.from_name(b.SERIES)
 seal=stamp()
 im=demo.image().add_local_file(D/'bridge.py','/opt/driver/bridge.py',copy=True)
 lite=modal.Image.debian_slim(python_version='3.12').add_local_file(D/'bridge.py','/opt/driver/bridge.py',copy=True)
 active=app.function(image=im,cpu=(1.25,5),memory=(6144,45056),timeout=72500,serialized=True,nonpreemptible=True,
    max_containers=1,single_use_containers=True,retries=0,volumes={'/series':volume},secrets=[auth],name='active')(run)
 waiter=app.function(image=lite,cpu=.125,memory=384,timeout=30000,serialized=True,nonpreemptible=True,
    max_containers=1,single_use_containers=True,retries=0,name='wait_for_commit')(hold)
 with modal.enable_output():app.deploy()
 assert stamp()==seal
 info=dict(stamp=seal,function=active.object_id,waiter=waiter.object_id,app=app.app_id,release=sha('app/client/release.json'),code=rehearsal.fingerprint())
 (D/'deployment.json').write_text(json.dumps(info,indent=2))
 print('Deployed. No handoff armed.',info)
def launch():
 c=ctrl()
 clean(c)
 info=json.loads((D/'deployment.json').read_bytes())
 assert info['stamp']==stamp() and info['code']==rehearsal.fingerprint() and info['release']==sha('app/client/release.json')
 r=json.loads((D/'app/client/release.json').read_bytes())
 assert r['model']==b.MODEL and r['trialGain']==0 and r['thinkBackground'] and not r['personalitySteering']
 assert r['study66']==json.loads((D/'app/guard/game.json').read_bytes()) and r['study66']['game']==b.GAME
 proof=rehearsal.verify(5)
 assert proof['native']==b.NATIVE and proof['source']==b.S005
 wait=modal.Function.from_name(b.NAME,'wait_for_commit').hydrate()
 assert wait.object_id==info['waiter']
 game=modal.Function.from_name(b.NAME,'active').hydrate()
 assert game.object_id==info['function']
 for fn in (wait,game):
  s=fn.get_current_stats();assert not s.num_running_inputs and not s.backlog
 arm=dict(**info,game=b.GAME,native=b.NATIVE,seconds=b.SECONDS,source=b.S005,capMicro=None,at=time.time(),oldArchiveJob=c.get('archive-job'))
 assert arm['oldArchiveJob']
 clean(c)
 assert c.put('ongoing:proof',dict(proof,stamp=info['stamp']),skip_if_exists=True)
 assert c.put('ongoing:armed',arm,skip_if_exists=True)
 assert b.registered(c,stamp())==arm
 j=wait.spawn(info['stamp'])
 assert c.put('ongoing:wait-job',j.object_id,skip_if_exists=True)
 print('Watching s006 for clean shutdown',j.object_id)
if __name__=='__main__':
 op=sys.argv[1]
 if op=='install':install()
 elif op=='launch':launch()
 elif op=='check':clean(ctrl());print('OK',stamp())
 elif op=='stop':
  c=ctrl();assert c.get('resume1214:armed')['stamp']==b.PREVIOUS
  c.put('STOP',True);print('Requested stop at the next safe boundary for West 89')
 else:raise ValueError('unknown mode')
