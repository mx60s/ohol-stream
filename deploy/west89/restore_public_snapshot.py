"""Restore the single failed s009 public copy on Modal's linked volume root.

The owner pause is already sealed. No game or private storage is accessed.
Keep the existing public roster as the required prefix and retain both job IDs.
"""
import json
import sys
import time

import modal
import archive_after_clothing as a

OLD = 'fc-01MB71CFBVEA97CJFVVYD8R7HB'
PUBLIC_ID = 'vo-1qUVC96gnqO4QOw3Em3Pd1'
PREFIX = 'clothing89:public-repair'
FILE = a.OUT / 'public-repair.json'


def snapshot():
    raw = a.SOURCE.read_bytes()
    assert a.sha(raw) == a.ORIGINAL
    text = 'def preserve(' + raw.decode().split('def preserve(', 1)[1].split("if __name__=='__main__':", 1)[0]
    text = a.resolve_mount(text)
    # Report only the failing line to the operator if a second check fails.
    return text.replace('except Exception as e:print(g,type(e).__name__,flush=True)',
                        'except Exception as e:print(g,type(e).__name__,e.__traceback__.tb_lineno,flush=True)')


def guard(c, v, f):
    h=c.get('s009:status')
    assert c.get('latest')==h and h['turn']==61916 and h['complete'] and h['committed']
    assert c.get('progress')['slot']=='s009' and not c.get('s010:claim') and not c.get('s010:dispatch')
    assert c.get('archive-job')==OLD and v.object_id==PUBLIC_ID
    proof = c.get('handoff89:early-clothing-v1')
    assert proof['receipt']==a.digest(h) and proof['source']==h['backup']['sha']
    base = c.get('ongoing:base')
    assert a.sha(b''.join(v.read_file(a.GAME+'/agents.json')))==base['roster'] and base['turn']==32105
    assert a.sha(f.get(a.GAME+'/agents.json'))==proof['roster']
    assert not c.get('STOP') and not c.get(a.GAME+':stop')
    return proof['roster']


def repair():
    assert __debug__ and not FILE.exists()
    c=modal.Dict.from_name(a.SERIES)
    v=modal.Volume.from_name(a.PUBLIC).hydrate()
    f=modal.Dict.from_name(a.FEED).hydrate()
    app=modal.App.lookup(a.APP,create_if_missing=False)
    fn=modal.Function.from_name(a.APP,'preserve').hydrate()
    source=snapshot()
    pin=guard(c,v,f)
    state=dict(at=time.time(),old=OLD,roster=pin,source=a.sha(source.encode()))
    assert c.put(PREFIX,state,skip_if_exists=True)
    assert fn.get_current_stats().num_running_inputs==1 and not fn.get_current_stats().backlog
    # The original task consistently fails the path test before any writes.
    modal.FunctionCall.from_id(OLD).cancel(terminate_containers=True)
    for _ in range(50):
        stats=fn.get_current_stats()
        if not stats.num_running_inputs and not stats.backlog: break
        time.sleep(1)
    else: raise RuntimeError('Archive worker still in use')
    assert guard(c,v,f)==pin
    worker = a.build(source,modal,v,f)
    rollout = modal.App(a.APP, include_source=False)
    new=rollout.function(name='preserve', serialized=True, image=modal.Image.debian_slim(python_version='3.12'),
                         cpu=.5, memory=1024, max_containers=1, nonpreemptible=True, volumes={'/published':v},
                         timeout=86400, retries=0, scaledown_window=5)(worker)
    with modal.enable_output():
        rollout.deploy(strategy='rolling')
    assert rollout.app_id==app.app_id and new.object_id==fn.object_id
    assert guard(c,v,f)==pin and c.get(PREFIX)==state
    assert not fn.get_current_stats().num_running_inputs and not fn.get_current_stats().backlog
    job=fn.spawn(int(time.time())+4800,[a.GAME])
    assert c.put(PREFIX+':job',job.object_id,skip_if_exists=True)
    with FILE.open('x') as out:
        json.dump(dict(state,job=job.object_id),out)
    print('Started replacement public copy',job.object_id,flush=True)


def confirm():
    record=json.loads(FILE.read_bytes())
    c=modal.Dict.from_name(a.SERIES)
    job=record['job']
    assert record['old']==OLD and c.get(PREFIX+':job')==job and record['source']==a.sha(snapshot().encode())
    assert modal.FunctionCall.from_id(job).get(timeout=1200)==[a.GAME]
    v=modal.Volume.from_name(a.PUBLIC).hydrate()
    assert v.object_id==PUBLIC_ID and record['roster']==a.sha(b''.join(v.read_file(a.GAME+'/agents.json')))
    assert c.get('archive-job')==OLD and c.get('s009:status')==c.get('latest') and not c.get('s010:claim')
    c.put('archive-job',job)
    assert c.get('archive-job')==job
    print('Confirmed complete public archive',job,flush=True)


if __name__ == '__main__':
    {'repair':repair,'confirm':confirm}[sys.argv[1]]()
