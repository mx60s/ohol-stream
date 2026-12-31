"""One act-boundary save to correct a recipe, preserving the family's current progress."""
import json, modal, subprocess, sys, time
from early_clothing import b, CHILD, ADDENDUM, STARTED, RECEIPT, WEST

OUT = WEST / "iron"
CONTAINER = "ta-01MB71PD8JY0Y0Y2BKV1MQP7RR"
JOB = "fc-01MB71PCTB8E41X9QFTY5HJMMZ"
PAUSE = "iron89:pause"

if __name__ == "__main__":
    assert __debug__ and not (OUT/"pause.json").exists()
    c = modal.Dict.from_name(b.SERIES)
    cmd = [sys.executable, "-B", "-m", "modal", "container"]
    tasks = json.loads(subprocess.check_output(cmd + ["list","--json"]))
    assert [t["container_id"] for t in tasks if t["app_name"] == b.NAME] == [CONTAINER]
    assert not b.stopped(c) and not c.get("failure")
    b.registered(c,b.STAMP)
    release=json.loads(RECEIPT.read_bytes())["release"]
    assert c.get(ADDENDUM)==release and c.get("s010:early-clothing-release")==release["version"]
    assert c.get("s010:clothing-release")==CHILD["version"]==release["parent"]
    assert c.get("s010:job")==JOB==json.loads(STARTED.read_bytes())["job"]
    assert c.get("s010:claim")["stamp"]==b.STAMP and c.get("s010:claimed")["hash"]==b.NATIVE
    assert not any(c.get("s011:"+k) for k in ("dispatch","claim","job","status"))
    assert c.get("progress")["slot"]=="s010"
    h=c.get("s010:status")
    assert h["phase"]=="playing" and not h["halt"] and not h["failed"] and h["alive"]>0
    assert h["seam"]==61916 and h["turn"]>=62210 and h["model"]==b.MODEL and time.time()-h["at"]<90
    assert h["transfer"]["hydrated"]["files"]==2561 and not h["transfer"].get("historyFailure")
    turn=h["turn"]
    intent = dict(at=time.time(),slot="s010",job=JOB,container=CONTAINER,turn=turn,
                  purpose="Owner-requested early handoff for iron and well recipes",version=release["version"])
    assert c.put(PAUSE,intent,skip_if_exists=True)
    with (OUT/"pause.json").open("x") as f: json.dump(intent,f,indent=2)
    assert not b.stopped(c) and c.get("s010:job")==JOB and not c.get("s011:dispatch")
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
