// Internal identifiers preserve life continuity. The API receives no traits or vector additions.
import assert from 'node:assert/strict';
import { asTraits, drawGenome, genomeParamsFromEnv, lifeSeed, poleCoefficients } from './frozen/agents/src/traits.ts';

const cfg=genomeParamsFromEnv({"TRAIT_ADULT_AGE":"14","TRAIT_CLIP":"1","TRAIT_CLIP_GENOTYPE":"0","TRAIT_DIMS":"O,C,E,A,N","TRAIT_FOUNDERS":"simplex","TRAIT_FOUNDER_SD":"0.21","TRAIT_MODEL":"study","TRAIT_MUTATION_SD":"0.06","TRAIT_NOISE_SD":"0.02","TRAIT_SEED":"20271438","TRAIT_W_CIV":"0.01","TRAIT_W_MOTHER":"0.97"});
export const treatment='unsteered';
export function verifyGenetics(c) {
  assert.equal(c.genomeRelay,true);
  assert.equal(c.traitSource,'steered');
  assert.deepEqual(c.genome,cfg);
  assert.deepEqual(c.traitDims,cfg.traits);
  assert.equal(c.motherWaitMs,30000);
}

// One run, no reused player IDs. A slot and a name can both be
// reused, so we only resolve the exact life handle captured at dispatch.
export function privatePhenotypes(run,save,cohorts,starts) {
  const cohortOf=pid=>starts.findLastIndex(first=>pid>=first);
  const rows=new Map();
  function resolve(lifeId,kind,prior=null) {
    assert(['decision','think','summary'].includes(kind));
    assert(typeof lifeId==='string' && lifeId.length<=128);
    const {runId,lives}=run();
    const l=lives.get(lifeId);
    assert(l && l.lifeId===lifeId && l.runId===runId && lifeId===runId+':'+l.playerId);
    assert(Number.isSafeInteger(l.playerId) && l.playerId>0);
    assert.equal(l.traitSource,'steered');
    const g=l.genome;
    assert(g && g.model==='study' && !g.fallback);
    assert.deepEqual(g.traits,cfg.traits);
    const ci=cohortOf(l.playerId);
    assert(ci>=0&&cohorts[ci]);
    const first = l.generation===1 && ci===0;
    if (first) assert([3,4,5].includes(g.founderIndex));
    const seedIndex = first ? [3,4,2][g.founderIndex-3] : l.playerId;
    assert.deepEqual(g.seed,lifeSeed(cfg.seed,'west81-pair-2:'+seedIndex));
    const traits=asTraits(cfg.traits,g.p);
    assert.deepEqual(l.traits,traits);
    assert(g.p.length===5 && g.p.every(x=>Number.isFinite(x) && Math.abs(x)<=1));
    let row=rows.get(lifeId);
    if(!row){
      let ctx, birthSlot=null;
      if(l.generation===1) {
        assert(!l.inherited && l.motherLifeId===null && l.motherPlayerId===null);
        assert(g.kind==='founder' && [0,1,2,3,4,5].includes(g.founderIndex));
        birthSlot=cohorts[ci].tiles.indexOf(l.birthX+','+l.birthY);
        assert(birthSlot>=0);
        assert.equal(g.founderIndex,cohorts[ci].profiles[birthSlot]);
        assert(![...rows.values()].some(r=>cohortOf(r.playerId)===ci&&r.founderIndex===g.founderIndex));
        ctx={kind:'founder',founderIndex:g.founderIndex};
      }else{
        assert(g.kind==='child' && l.inherited && g.motherLifeId===l.motherLifeId);
        const mother=lives.get(l.motherLifeId);
        assert(mother && mother.runId===runId && mother.playerId===l.motherPlayerId);
        assert.equal(cohortOf(mother.playerId),ci);
        assert.equal(mother.generation+1,l.generation);
        assert.deepEqual(g.motherG,mother.genome.g);
        ctx={kind:'child',motherG:g.motherG,civMean:g.civ.mean};
      }
      // Independent replay from the actual game's birth seed and ancestry.
      const replay=drawGenome(cfg,ctx,g.seed);
      for(const k of ['g','e','p'])assert.deepEqual(g[k],replay[k]);
      row=Object.freeze({life_id:lifeId,traits:Object.freeze(traits),founderIndex:g.founderIndex,birthSlot,
        generation:l.generation,playerId:l.playerId,agentId:l.agentId,motherLifeId:l.motherLifeId,
        rawPoles:poleCoefficients(g.traits,g.p),calls:{decision:0,think:0,summary:0}});
      rows.set(lifeId,row);
      if(!prior)save([...rows.values()]);
    }
    assert.deepEqual(row.traits,traits);
    assert.equal(row.agentId,l.agentId);
    if(prior){
      // Validate every original genotype from ancestry and the saved birth seed.
      // Loading the original call counters is separate from making a new call.
      assert.deepEqual(JSON.parse(JSON.stringify({...row,calls:prior.calls})),prior);
      Object.assign(row.calls,prior.calls);
      return;
    }
    row.calls[kind]++;
    return JSON.stringify({life_id:lifeId,traits:row.traits});
  }
  function restore(players) {
    assert.equal(rows.size,0);
    for(const p of players)resolve(p.life_id,'decision',p);
    assert.equal(rows.size,players.length);
  }
  return {resolve,restore,flush:()=>save([...rows.values()]),size:()=>rows.size};
}
