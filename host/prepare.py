"""Prepare a separate, verifiable child release. No changes to the original job."""
from pathlib import Path
import checkpoint
D=Path(__file__).resolve().parent
B=D.parent/'reconnect89'
def edit(n, pairs):
    src=(B/n).read_text()
    for old,new in pairs:
        assert src.count(old)==1,(n,old)
        src=src.replace(old,new)
    (D/n).write_text(src)
childsha=checkpoint.sha((D/'delta/client.sha256').read_bytes())
prior=checkpoint.sha((checkpoint.C/'client.sha256').read_bytes())
assert prior=='df5b3588181a9b6d7d3abc60fde7aa83013e56e7b84287fe87c091c1749a4233'
edit('stage.py',[
    ('import demo\n','import demo,checkpoint\n'),
    ('    return mapping\n','    mapping.update(checkpoint.overrides())\n    return mapping\n'),
    ('def launch():','''def original_failed(c):
    # This exact keyless verifier must have exited before publication.
    import deploy
    path=D.parent/'reconnect89'
    old=json.loads((path/'verifier-job.json').read_bytes())
    assert old['worker']=='fc-01MB6QXH4M7WCJJREAZBB19VDZ'
    assert not any((path/n).exists() for n in ('proof.json','rolled.json'))
    try:
        modal.FunctionCall.from_id(old['worker']).get(timeout=0)
    except RuntimeError as exc:
        if str(exc)!='mock admission': raise
    else: raise RuntimeError('Prior result was successful. Do not submit.')
    assert json.loads(modal.Dict.from_name(b.FEED).get(b.GAME+'/agents.json'))['round']==55042
    deploy.safe(c,None)
def launch():'''),
    ("    d=digest()\n","    original_failed(c)\n    d=digest()\n"),
    ("        job=verifier.spawn(d)","        original_failed(c)\n        job=verifier.spawn(d)"),
    ("ohol-west89-verified-reconnect","ohol-west89-checkpoint-rehearsal"),
    ("cpu=(3,7)","cpu=(4,8)"),
])
edit('deploy.py',[
    ("|{'/opt/driver/verifier.py'}","|{'/opt/driver/verifier.py'}|set(stage.checkpoint.overrides())"),
    ("=={'/opt/driver/bridge.py','/opt/reader/projection.py'}", "=={'/opt/driver/bridge.py','/opt/reader/projection.py','/opt/client/client.sha256'}\n    assert files['/opt/client/client.sha256']=='"+childsha+"'"),
    ("if target not in ('/opt/driver/bridge.py','/opt/reader/projection.py'):", "if target=='/opt/client/client.sha256':\n                    assert pin=='"+prior+"'\n                    assert patch['files'][target]=='"+childsha+"'\n                elif target not in ('/opt/driver/bridge.py','/opt/reader/projection.py'):"),
])
edit('verifier.py',[
    ("    print('Native rehearsal", """    assert final['cleanTurn']==final['turn'] and final['cleanTurn']%10==0
    manifest=Path('/output')/g/'checkpoints'/final['runId']/('round-%08d'%final['cleanTurn'])/'manifest.json'
    assert manifest.with_suffix('.sha256').read_text().strip()==sha(manifest.read_bytes())
    size=sum(f['size'] for f in read(manifest)['entries'])
    assert 512*1024**2 < size <= 1536*1024**2
    print('Verified large round archive',size,'bytes',flush=True)
    print('Native rehearsal"""),
])
edit('follow.py', [
    ("direct=['follow.py'", "direct=['checkpoint.py','follow.py'"),
])
