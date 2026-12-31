"""Request one act-boundary save of the old West 89 worker, never an owner STOP."""
import json, modal, os, subprocess, sys, time
from clothing_release import b, KEY, OUT, JOB
from roll_clothing import healthy

CONTAINER = "ta-01MB6TJJ3JJ4N1RA9YMGMYG0FR"
PAUSE = "clothing89:pause"
if __name__ == "__main__":
    assert __debug__
    release = json.loads((OUT / "rolled.json").read_text())
    assert release["observedJob"] == JOB
    c = modal.Dict.from_name(b.SERIES)
    cmd = [sys.executable, "-B", "-m", "modal", "container"]
    tasks = json.loads(subprocess.check_output(cmd + ["list","--json"]))
    assert [t["container_id"] for t in tasks if t["app_name"] == b.NAME] == [CONTAINER]
    turn = healthy(c,release["release"])
    assert turn > release["after"]
    intent = dict(at=time.time(),slot="s009",job=JOB,container=CONTAINER,turn=turn,
                  purpose="Owner-requested early handoff to clothing release",version=release["release"]["version"])
    assert c.put(PAUSE,intent,skip_if_exists=True)
    (OUT/"pause.json").write_text(json.dumps(intent,indent=2))
    assert not b.stopped(c) and c.get("s009:job")==JOB and not c.get("s010:dispatch")
    script = """
from pathlib import Path
import json,sys,time
game=Path('/output/v38-89-west')
root=game/'runs'/game.name
s=json.loads((root/'status.json').read_bytes())
assert s['id']==game.name and s['model']=='deepseek/deepseek-v4.1-flash-1214'
assert s['phase']=='playing' and s['turn']>=int(sys.argv[1]) and not s['failed']
assert s['alive']>0 and not s['stopReason'] and not s['mock']
assert not any(p.exists() for p in (game/'STOP', root/'STOP',root/'final.json',game/'NEXT'))
(game/'NEXT').touch(exist_ok=False)
print('Requested next act boundary at round',s['turn'],flush=True)
time.sleep(.5)
"""
    subprocess.run(cmd+["exec","--no-pty",CONTAINER,"--","python","-BI","-c",script,str(turn)],check=True)
