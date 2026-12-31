import fs from 'node:fs';
import path from 'node:path';

function ageAtEnd(person, gameTime) {
  return person.diedAt != null ? person.ageAtDeath : person.lostAt == null && Number.isFinite(person.bornGame) ? (gameTime - person.bornGame) / 60 : null;
}

function grownDescendant(records, gameTime, generation) {
  const byId = new Map(records.map(l => [l.lifeId,l]));
  for (const person of records) {
    if (person.generation!==generation) continue;
    const age = ageAtEnd(person,gameTime);
    if (!(age>=3)) continue;
    let l=person;
    while (l.generation>1) {
      const mother=byId.get(l.motherLifeId);
      if (!mother || mother.playerId!==l.motherPlayerId || mother.generation!==l.generation-1 || mother.lineageId!==l.lineageId || mother.bornAt>l.bornAt) break;
      l=mother;
    }
    if (l.generation===1 && l.lifeId===person.lineageId) return {lifeId:person.lifeId,age};
  }
  return null;
}

export function fourGenerationLife(records, gameTime) { return grownDescendant(records,gameTime,4); }

export function founderOutcome(records, expected) {
  if (!Number.isSafeInteger(expected) || expected < 1) return null;
  const founders=records.filter(l=>l.generation===1 && l.lifeId===l.lineageId && l.motherLifeId==null)
    .sort((a,b)=>a.bornAt-b.bornAt || a.playerId-b.playerId).slice(0,expected);
  if (founders.length!==expected || founders.some(l=>l.diedAt==null || l.lostAt!=null)) return null;
  return {founders:founders.map(l=>({lifeId:l.lifeId,age:l.ageAtDeath,reason:l.deathReason}))};
}

// Only the small accepted-decision index is read; raw prompts may grow by gigabytes during a collection.
export function collectionTarget(logDir,runId,gameTime,kind,expectedFounders) {
  if (!Number.isFinite(gameTime)) return null;
  const research=path.join(logDir,'research'), snapshot=path.join(research,'lives.snapshot.json');
  const lives=new Map();
  if (fs.existsSync(snapshot)) for (const l of JSON.parse(fs.readFileSync(snapshot,'utf8'))) if (l.runId===runId) lives.set(l.lifeId,l);
  const journal=path.join(research,'lives.journal.jsonl');
  if (fs.existsSync(journal)) for (const line of fs.readFileSync(journal,'utf8').split('\n').slice(0,-1)) {
    if (!line) continue;
    const l=JSON.parse(line); if (l.runId===runId) lives.set(l.lifeId,l);
  }
  const records=[...lives.values()];
  if (kind==='sentence-student') return founderOutcome(records,expectedFounders);
  const generation=kind==='sentence-teacher' ? 3 : 4;
  if (generation===3 && !records.some(l=>l.generation===1 && ageAtEnd(l,gameTime)>=44)) return null;
  const descendant=generation===3 ? grownDescendant(records,gameTime,3) : fourGenerationLife(records,gameTime);
  if (!descendant) return null;
  const accepted=new Set(), byGeneration=new Map();
  const byPlayer=new Map(records.map(l=>[l.playerId,l]));
  for (const folder of fs.readdirSync(logDir,{withFileTypes:true})) {
    if (!folder.isDirectory() || !folder.name.startsWith(runId+'-')) continue;
    const dir=path.join(logDir,folder.name);
    for (const f of fs.readdirSync(dir).filter(s=>/^trace-decisions(?:\.\d{8}T\d{6}Z(?:-\d+)?)?\.jsonl$/.test(s))) {
      for (const line of fs.readFileSync(path.join(dir,f),'utf8').split('\n').slice(0,-1)) {
        if (!line) continue;
        const e=JSON.parse(line);
        if (!Number.isSafeInteger(e.round) || !Number.isSafeInteger(e.playerId) || !e.agentId) continue;
        const key=[e.round,e.playerId,e.agentId].join('/');
        if (accepted.has(key)) continue;
        accepted.add(key);
        const gen=byPlayer.get(e.playerId)?.generation;
        if (gen) byGeneration.set(gen, (byGeneration.get(gen)||0)+1);
      }
    }
  }
  if (generation===3 && (byGeneration.get(3)||0)<25) return null;
  return accepted.size>=(generation===3 ? 2000 : 8000) ? {generation,decisions:accepted.size,decisionsByGeneration:Object.fromEntries(byGeneration),descendant} : null;
}
