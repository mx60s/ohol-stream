"""Read-only verification of the active game's tools. Run with a container ID.

Checks logged requests locally in the worker. No credentials, prompts, player
identifiers, observations or replies are included in the resulting report.
"""
from pathlib import Path
import json
import re
import sys
import subprocess


def audit(root, expected):
    import hashlib
    import json
    import time
    from pathlib import Path
    assert __debug__
    for path, digest in expected.items():
        assert hashlib.sha256(Path(path).read_bytes()).hexdigest() == digest, path
    state = json.loads((root/'status.json').read_bytes())
    assert state['model']=='deepseek/deepseek-v4.1-flash-1214' and not state['mock']
    assert state['phase']=='playing' and not state.get('failed')
    assert state['checkpoint']['admitted'] and state['checkpoint']['turn']==61916
    folder=root/'logs'/Path(state['eventsDir']).name
    assert folder.is_dir() and folder.resolve()==folder
    counts = dict(eligible=0, changed=0, young=0)
    tools = {'wear','undress'}
    first = None
    for path in [*sorted(folder.glob('llm.*.jsonl')),folder/'llm.jsonl']:
        if not path.exists():
            continue
        with path.open('rb') as fp:
            for row in fp:
                if not row.endswith(b'\n'):
                    continue
                record = json.loads(row)
                request = record.get('request') or {}
                menu = {fn['function']['name']:fn['function'] for fn in request.get('tools') or []}
                if 'look' not in menu or 'decisionAge' not in record:
                    continue
                assert record['round']>61916
                if record['decisionAge'] < 3 or 'jump' in menu:
                    assert tools.isdisjoint(menu)
                    counts['young']+=1
                elif 'use' in menu:
                    assert request['model']==state['model']
                    counts['eligible']+=1
                    assert tools.issubset(menu)
                    assert menu['wear']['parameters']['properties']=={}
                    assert menu['undress']['parameters']['required']==['slot']
                    counts['changed']+=1
                    if first is None:
                        first=(record['round'],len(menu))
                if counts['eligible']>=48:
                    break
        if counts['eligible']>=48:
            break
    assert first is not None and counts['eligible']==counts['changed']>0, counts
    print('Verified production files',len(expected),'round',state['turn'],'first eligible round / menu size',first,
          'observed menus',counts,flush=True)
    time.sleep(.3)


if __name__ == '__main__':
    import inspect
    import early_clothing as e
    container, = sys.argv[1:]
    assert re.fullmatch('ta-[A-Z0-9]+',container)
    marker=json.loads(e.RECEIPT.read_bytes())['release']
    assert marker['parent']==e.CHILD['version']
    expected={**e.CHILD['files'], **marker['files'], **e.CHILD['spectator']}
    path='/output/'+e.b.GAME+'/runs/'+e.b.GAME
    source='from pathlib import Path\n'+inspect.getsource(audit)+f'\naudit(Path({path!r}),{expected!r})'
    subprocess.run([sys.executable,'-B','-m','modal','container','exec','--no-pty',container,
                    '--','python','-BI','-c',source],check=True)
