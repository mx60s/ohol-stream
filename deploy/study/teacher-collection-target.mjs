import fs from 'node:fs';
import path from 'node:path';

export function fourGenerationLife(records, gameTime) {
  const byId = new Map(records.map(l => [l.lifeId,l]));
  for (const person of records) {
    if (person.generation!==4) continue;
    const age = person.diedAt!=null ? person.ageAtDeath : person.lostAt==null && Number.isFinite(person.bornGame) ? (gameTime-person.bornGame)/60 : null;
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

// Only the small accepted-decision index is read; raw prompts may grow by gigabytes during a collection.
export function collectionTarget(logDir,runId,gameTime) {
  if (!Number.isFinite(gameTime)) return null;
  const research=path.join(logDir,'research'), snapshot=path.join(research,'lives.snapshot.json');
  const lives=new Map();
  if (fs.existsSync(snapshot)) for (const l of JSON.parse(fs.readFileSync(snapshot,'utf8'))) if (l.runId===runId) lives.set(l.lifeId,l);
  const journal=path.join(research,'lives.journal.jsonl');
  if (fs.existsSync(journal)) for (const line of fs.readFileSync(journal,'utf8').split('\n').slice(0,-1)) {
    if (!line) continue;
    const l=JSON.parse(line); if (l.runId===runId) lives.set(l.lifeId,l);
  }
  const descendant=fourGenerationLife([...lives.values()],gameTime);
  if (!descendant) return null;
  const accepted=new Set();
  for (const folder of fs.readdirSync(logDir,{withFileTypes:true})) {
    if (!folder.isDirectory() || !folder.name.startsWith(runId+'-')) continue;
    const dir=path.join(logDir,folder.name);
    for (const f of fs.readdirSync(dir).filter(s=>/^trace-decisions(?:\.\d{8}T\d{6}Z(?:-\d+)?)?\.jsonl$/.test(s))) {
      for (const line of fs.readFileSync(path.join(dir,f),'utf8').split('\n').slice(0,-1)) {
        if (!line) continue;
        const e=JSON.parse(line);
        if (Number.isSafeInteger(e.round) && Number.isSafeInteger(e.playerId) && e.agentId) accepted.add([e.round,e.playerId,e.agentId].join('/'));
      }
    }
  }
  return accepted.size>=8000 ? {decisions:accepted.size,descendant} : null;
}
