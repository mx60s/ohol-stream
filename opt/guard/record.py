"""Write small incremental, compressed private snapshots. The final tar is self-contained."""
import hashlib,os,time,shutil,tarfile
from pathlib import Path
def pack(g,previous,final):
    game=Path('/output')/g
    now=int(time.time())
    output=Path(os.environ.get('SERIES_DEST','/archive'))/g
    output.mkdir(parents=True,exist_ok=True)
    (game/'provenance').mkdir(exist_ok=True)
    for file in ('roles.mjs','phenotype.mjs','route.mjs','release.json','client.sha256','frozen.sha256'):
        if not (game/'provenance'/file).exists():shutil.copyfile('/opt/client/'+file,game/'provenance'/file)
    for file in ('relay.py','rate.py','check.py','policy.py','sonnet.py','sonnet_prompts.json','game.json'):
        if not (game/'provenance'/file).exists():shutil.copyfile('/opt/guard/'+file,game/'provenance'/file)
    state={};name='complete' if final else 'partial-'+str(now)
    here=Path('/tmp')/(g+'-private.tar.gz')
    with tarfile.open(here,'w:gz',compresslevel=2,dereference=True) as tar:
        for root,dirs,files in os.walk(game,followlinks=False):
            dirs[:]=[n for n in sorted(dirs) if not (Path(root)/n).is_symlink() and not n.startswith('.pending-')]
            for file in sorted(files):
                p=Path(root)/file
                if p.is_symlink() or not p.is_file() or p.name.endswith('.tmp'):continue
                rel=str(p.relative_to(game.parent))
                if not final and '/world/' in rel:continue
                try:
                    st=p.stat();v=(st.st_mtime_ns,st.st_size)
                    if previous.get(rel)!=v or final:tar.add(p,arcname=rel,recursive=False)
                    state[rel]=v
                except FileNotFoundError:
                    if final:raise
    sha=hashlib.sha256()
    dest=output/(name+'.tar.gz')
    with here.open('rb') as f, (output/(name+'.writing')).open('wb') as w:
        while b:=f.read(1024*1024):
            w.write(b);sha.update(b)
    os.replace(output/(name+'.writing'),dest)
    (output/(name+'.sha256')).write_text(sha.hexdigest()+'  '+dest.name+'\n')
    size=here.stat().st_size;here.unlink()
    return state,dict(name=name,at=now,bytes=size,sha=sha.hexdigest())
