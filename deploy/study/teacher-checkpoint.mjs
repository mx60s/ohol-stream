// Restore only bodies the stopped game's player save, life ledger and individual agent memories agree were alive.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const read = file => fs.readFileSync(file);
const json = file => JSON.parse(read(file));
const hash = buf => createHash('sha256').update(buf).digest('hex');
const checked = (ok, msg) => { if (!ok) throw Error('source checkpoint: ' + msg); };

// Version 1 of mtsWritePlayer in server/patches/player-saves.patch places birth time after these length-prefixed lists.
function nativeBirthTime(fields) {
  let i = 12;
  function skipList(width) {
    const count = Number(fields[i]);
    checked(Number.isSafeInteger(count) && count >= 0 && i + count * width < fields.length, 'malformed native player list');
    i += 1 + count * width;
  }
  skipList(1); // lineage ids
  skipList(4); // ancestor id, email, name and birth time
  i += 2; // following id and leading color
  skipList(1); // exiles
  skipList(2); // owned tile coordinates
  return Number(fields[i]);
}

export function inspectDinner(source) {
  const research = path.join(source, 'logs/research'), world = path.join(source, 'world');
  const cur = json(path.join(research, 'current-run.json'));
  const final = json(path.join(source, 'lifecycle/finished.json'));
  const turns = json(path.join(research, 'turn-state.json'));
  const livesInput = read(path.join(research, 'lives.snapshot.json'));
  const lives = JSON.parse(livesInput);
  const saves = read(path.join(world, 'playerSaves.txt'));
  const lines = saves.toString('latin1').split('\n');
  const header = lines[0].trim().split(/\s+/);
  const clock = Number(read(path.join(world, 'mtsClockGame.txt')).toString().trim());
  const seed = read(path.join(world, 'biomeRandSeed.txt')).toString().trim();
  const deaths = lives.filter(l => l.diedAt != null);
  checked(cur.halted && final.reason === 'round-limit' && final.gameExit === 0 && final.runId === cur.runId, 'colony did not stop cleanly at its collection limit');
  checked(turns.n === final.maxRounds && turns.admissions?.runId === cur.runId && Number.isFinite(cur.updatedAt), 'round or login identity mismatch');
  checked(header[0] === 'MTSPLAYERSAVE' && header[1] === '1' && Number.isFinite(clock) && Math.abs(Number(header[3]) - clock) < .01, 'native save and frozen game clock differ');
  checked(read(path.join(research,'lives.journal.jsonl')).toString().trim() === '', 'unmerged life journal');
  checked(path.dirname(cur.eventsDir) === path.join(source,'logs') && path.basename(cur.eventsDir).startsWith(cur.runId + '-'), 'unrecognized event directory');
  const live = new Map();
  for (const line of lines) {
    if (!line.startsWith('P ')) continue;
    const fields = line.split(' ');
    const [, escaped, player] = fields;
    const email = decodeURIComponent(escaped), playerId = Number(player);
    const person = lives.find(l => l.playerId === playerId && l.runId === cur.runId);
    checked(!live.has(playerId) && !!person && person.diedAt == null && person.lostAt === cur.updatedAt &&
      email === cur.runId + '-' + person.agentId + '@mts.local', 'a saved player does not correspond to a life lost only at halt');
    const born = nativeBirthTime(fields);
    checked(Number.isFinite(born) && Number.isFinite(person.bornGame) && Math.abs(born - person.bornGame) < .01 &&
      born <= clock && Number(fields[9]) === (person.motherPlayerId ?? -1), 'birth time or parent differs for ' + person.agentId);
    const memoryFile = path.join(research, 'agent-state', cur.runId + '-' + person.agentId + '.json');
    const raw = read(memoryFile), mem = JSON.parse(raw);
    checked(mem.playerId === playerId && mem.clean && mem.bodyExact && mem.trace && Array.isArray(mem.trace.turns) &&
      Number.isFinite(mem.gameTime) && Math.abs(mem.gameTime - clock) < .01, 'mismatched body, memory, or game clock for ' + person.agentId);
    live.set(playerId, { playerId, agentId:person.agentId, lifeId:person.lifeId, name:person.name, motherLifeId:person.motherLifeId,
      generation:person.generation, email, ageAtCheckpoint:(clock-born)/60, originalLostAt:person.lostAt, retainedTurns:mem.trace.turns.length, memorySha256:hash(raw) });
  }
  checked(live.size > 0 && live.size === Number(header[5]) && lives.filter(l => l.lostAt === cur.updatedAt && l.diedAt == null).length === live.size,
    'failed to account for every native saved body and every administrative loss');
  const manifest = { sourceDir:source, sourceRunId:cur.runId, sourceEvents:cur.eventsDir, sourceStoppedAt:final.stoppedAt,
    originalRound:turns.n, clock, seed, playerSaveSha256:hash(saves), originalLivesSha256:hash(livesInput), bodies:[...live.values()],
    retainedDeaths:deaths.length, sourceReportedSpendUsd:read(path.join(research,'spend.jsonl')).toString().trim().split('\n')
      .filter(Boolean).reduce((sum,l) => sum + Number(JSON.parse(l).usd),0) };
  return { cur, lives, live, manifest };
}

// The old segment and spend ledger stay in their own root. The copy contains the research state needed for a real reconnect.
export function restoreDinner(source, destination, expectedSeed) {
  checked(path.resolve(source) !== path.resolve(destination), 'archive and destination coincide');
  checked(!fs.existsSync(path.join(destination,'world')) && !fs.existsSync(path.join(destination,'logs/research')), 'destination already has game state');
  const { cur, lives, live, manifest } = inspectDinner(source);
  checked(manifest.seed === expectedSeed, 'terrain seed mismatch');
  const dir = fs.mkdtempSync(path.join(destination, '.checkpoint-'));
  try {
    const srcWorld = path.join(source, 'world'), dstWorld = path.join(dir, 'world');
    const inputs = [];
    // Distinct writable files for the new game. Server executable / data links are regenerated by server/run.sh.
    fs.cpSync(srcWorld,dstWorld,{ recursive:true, preserveTimestamps:true, filter: src => !fs.lstatSync(src).isSymbolicLink() });
    for (const name of ['map.db','biomeRandSeed.txt','mtsClockGame.txt','playerSaves.txt']) {
      const digest = hash(read(path.join(srcWorld,name)));
      checked(hash(read(path.join(dstWorld,name))) === digest, name + ' copy differs');
      inputs.push({name,sha256:digest});
    }
    const stagedLogs = path.join(dir, 'logs');
    const srcResearch = path.join(source,'logs/research'), dstResearch=path.join(stagedLogs,'research');
    fs.cpSync(srcResearch,dstResearch,{recursive:true, preserveTimestamps:true, filter: src =>
      !fs.lstatSync(src).isSymbolicLink() && !['spend.jsonl','pause.flag','new-run.flag','launch-refusals.txt'].includes(path.basename(src))});
    // LifeStore keeps appending to the relative path chosen at birth. Seed these indexes in the new collection.
    // Raw events and LLM decisions stay in the archive, with each subsequent segment written only once.
    const segment = path.basename(cur.eventsDir), indexes = [];
    for (const person of lives.filter(l => live.has(l.playerId) && l.runId === cur.runId)) {
      const expected = path.join(segment, 'lives', String(person.playerId) + '.jsonl');
      checked(person.logPath === expected, 'unexpected life index path for ' + person.agentId);
      const prior = path.join(source, 'logs', expected), next = path.join(stagedLogs, expected);
      checked(fs.lstatSync(prior).isFile(), 'source life index missing for ' + person.agentId);
      fs.mkdirSync(path.dirname(next), { recursive:true });
      fs.copyFileSync(prior, next);
      const digest = hash(read(prior));
      checked(hash(read(next)) === digest, 'life index copy differs for ' + person.agentId);
      indexes.push({playerId:person.playerId, sha256:digest});
    }
    // Preserve every death and its ancestry. The stock halt marks all open lives lost with one timestamp.
    // These twelve accounts were still saved alive at that precise game time. Record each source tombstone above.
    for (const l of lives) if (live.has(l.playerId) && l.runId === cur.runId) l.lostAt = null;
    fs.writeFileSync(path.join(dstResearch,'lives.snapshot.json'), JSON.stringify(lives));
    fs.writeFileSync(path.join(dstResearch,'current-run.json'), JSON.stringify({...cur,halted:false}));
    fs.mkdirSync(path.join(destination,'logs'),{recursive:true});
    fs.renameSync(dstWorld,path.join(destination,'world'));
    fs.renameSync(path.join(stagedLogs,segment),path.join(destination,'logs',segment));
    fs.renameSync(dstResearch,path.join(destination,'logs/research'));
    return { ...manifest, worldFilesVerified:inputs, lifeIndexesVerified:indexes, at:new Date().toISOString() };
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
}
