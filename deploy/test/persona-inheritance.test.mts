import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {drawGenome, genomeParamsFromEnv, meanGenome} from '../../agents/src/traits.ts';
import {NpRandom} from '../../agents/src/genome/nprandom.ts';
import {nightColony, nightSettings} from '../study/teacher-night-colony.mjs';

const shared = Object.fromEntries(readFileSync(new URL('../study/shared.env', import.meta.url), 'utf8')
  .split(/\r?\n/).filter(line => line.startsWith('TRAIT_')).map(line => line.split('=')));
const params = (id: string) => genomeParamsFromEnv({...shared, ...nightSettings(nightColony('sentence-student', id, 'persona'))});

test('the smaller founder simplex preserves the six inherited directions', () => {
  for (let i = 0; i < 6; i++) {
    const ctx = {kind:'founder' as const, founderIndex:i};
    const old = drawGenome(params('10'), ctx, i);
    const next = drawGenome(params('15'), ctx, i);
    assert.deepEqual(next.e, old.e);
    assert.ok(next.g.every((x,j) => Math.abs(x - old.g[j]! * 5/6) < 1e-10));
  }
});

test('twenty generations of equal family sizes preserve spread and close mother-child resemblance', () => {
  const p = params('15'), rng = new NpRandom(4281);
  const gaps:number[] = [];
  let variance = 0;
  const worlds = 96;
  for (let run = 0; run < worlds; run++) {
    let lives = Array.from({length:6}, (_,founderIndex) => drawGenome(p,{kind:'founder',founderIndex},rng));
    for (let gen=2;gen<=20;gen++) {
      const civMean=meanGenome(lives.map(x=>x.g),5);
      // Two daughters per mother until generation 3, then one. No trait selection.
      lives=lives.flatMap(mother => Array.from({length:gen<=3 ? 2 : 1}, () => {
        const child=drawGenome(p,{kind:'child',motherG:mother.g,civMean},rng);
        gaps.push(Math.hypot(...child.p.map((v,j)=>v-mother.p[j]!)));
        return child;
      }));
    }
    const center=meanGenome(lives.map(x=>x.p),5);
    for(const life of lives) variance+=life.p.reduce((s,v,j)=>s+(v-center[j]!)**2,0)/(worlds*lives.length*5);
  }
  const spread=Math.sqrt(variance);
  const median=gaps.sort((a,b)=>a-b)[Math.floor(gaps.length/2)]!;
  assert.ok(spread>.225 && spread<.275, 'within-world generation-20 spread '+spread);
  assert.ok(median>.13 && median<.16, 'median mother-child distance '+median);
});
