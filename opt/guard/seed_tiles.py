"""Observer-only seeded map for a fresh world. Never opens a game world or binds a socket."""
import hashlib
import json
from pathlib import Path
import re
import shutil
import struct
import sys
import tempfile

def seed_tiles(game, tiles, seed=None, *, epoch=1796688000, radius=110,
               frozen_server=Path('/opt/client/frozen/server')):
    """Call before first boot only. During all subsequent legs use select_site.survey on the sealed clone."""
    sys.path.insert(0, '/opt/spawn')
    import select_site as ss
    game=Path(game)
    assert game.is_dir() and not (game/'runs').exists()
    if seed is None:
        seed='%d %d'%struct.unpack('>II',hashlib.sha256(b'rl21-map-v1/13/west').digest()[:8])
    assert re.fullmatch('[0-9]+ [0-9]+',seed) and all(0<=int(a)<=4294967295 for a in seed.split())
    x,y=map(int,tiles[0].split(','))
    assert type(epoch)==type(radius)==int and 1<=radius<=320
    assert tiles==[f'{x+i},{y+j}' for i,j in ss.OFFSETS]
    with tempfile.TemporaryDirectory(prefix='initial-terrain-') as tmp:
        t=Path(tmp)
        for name in ('objects','categories','transitions','tutorialMaps'):
            shutil.copytree((ss.SERVER/name).resolve(strict=True),t/name,copy_function=shutil.copyfile)
        for stem in ('curseWordList','dataVersionNumber','femaleNames','firstNames','isAHAP','lastNames',
                     'maleNames','namesInfo','serverCodeVersionNumber','wordList'):
            source=ss.SERVER/(stem+'.txt')
            if source.exists():shutil.copyfile(source,t/source.name)
        for name in ('settings','contentSettings'):
            target=t/name
            target.mkdir()
            for base in (ss.SERVER,frozen_server):
                for f in (base/name).glob('*.ini'):
                    if not re.search('secret|password|url[.]ini',f.name,re.I):
                        shutil.copyfile(f,target/f.name)
        settings=dict.fromkeys(ss.DISABLE,'0')
        settings.update(mtsTurnClock=1,timeScale=0.33,mtsObjectTimerMultiplier=2,
                        forceEveLocationX=x,forceEveLocationY=y,mtsFounderOffsets='0,0;5,0;4,-4')
        for key,value in settings.items():(t/'settings'/(key+'.ini')).write_text(str(value))
        (t/'biomeRandSeed.txt').write_text(seed)
        (t/'mtsClockGame.txt').write_text(f'{epoch}.000000\n')
        (t/'survey-spec.txt').write_text(f'{x} {y} {radius} {epoch}.000000\n')
        ss._run(t,'--survey')
        assert (t/'biomeRandSeed.txt').read_text().strip()==seed
        rows=[]
        with (t/'survey.txt').open() as stream:
            for line in stream:
                i,j,*data=map(int,line.split())
                assert abs(i-x)<=radius and abs(j-y)<=radius
                cell=ss.Cell(*data)
                rows.append([i,j,cell.biome,cell.floor,cell.base if cell.oid>0 else 0])
        assert len({(a,b) for a,b,*_ in rows})==len(rows)==(radius*2+1)**2
        with (game/'tiles-initial.jsonl').open('x') as dest:
            json.dump({'turn':1,'tiles':rows},dest,separators=(',',':'))
            dest.write('\n')
    return len(rows)
