import {readFileSync} from 'node:fs';
import path from 'node:path';

// The final layer for new student runs. The same file is read by the GPU and archive tools.
const profile = JSON.parse(readFileSync(new URL('./teacher-student-profile.json', import.meta.url),'utf8'));
export const studentSettings = Object.freeze(profile.settings);
const personaSettings = Object.freeze({...profile.settings,...profile.persona.settings});
// Prior worlds are for display only. Their deployment receipts remain authoritative.
const previousStudent = Object.freeze(Object.fromEntries(
  Object.entries(studentSettings).filter(([key])=>key!=='TRACE_LOOP_COMPRESSION')));
const previousPersona = Object.freeze({...previousStudent,...profile.persona.settings,
  MIXED_SCALING_VERSION:'v3-2026-12-05-x0.85',
  MIXED_SCALING_SHA256:'98b11b3dcce7556e8a1dfa1b0834c41a72c319b9ba7302c3034dd1e667ac6280'});
function studentProfile(persona, current) {
  if (persona) return current ? personaSettings : previousPersona;
  return current ? studentSettings : previousStudent;
}
export function verifyStudent(settings, persona = false) {
  const current = settings.RUN_ID === collections['sentence-student'].id + '-attempt-' + (persona ? '10' : '9');
  if (settings.TRACE_LOOP_COMPRESSION !== (current ? '1' : undefined)) throw Error('Student setting changed: TRACE_LOOP_COMPRESSION');
  for (const [key, value] of Object.entries(studentProfile(persona, current))) {
    if (settings[key] !== value) throw Error('Student setting changed: '+key);
  }
  if (persona && (settings.MIXED_ISOLATION_AUDIT !== '1' || settings.MIXER_SET !== 'raw' ||
      settings.STUDY_ARM !== 'mixed' || settings.LLM_MODEL !== 'base' ||
      !/^[a-f0-9]{64}$/.test(settings.MIXED_P053_B_SHA256))) throw Error('Unsafe personality adapter configuration');
  if (!persona && (settings.STUDY_ARM === 'mixed' || settings.MIXED_P053_B_SHA256)) throw Error('Unexpected personality adapter');
  if (settings.LLM_VISIBLE_SIDE_REPLIES !== '0' || settings.LLM_VISIBLE_MEMORY_REPLIES !== '1' ||
      settings.THINK_TURN !== '1' || settings.LLM_SIDE_MODEL !== 'base' ||
      settings.LLM_ORDINARY_THINKING !== 'off' || settings.LLM_CAPTURE_REASONING !== '1' ||
      settings.TRACE_HUNGER_ASSIST !== '1' || settings.TRACE_CRAFTING_HELP !== '1' ||
      settings.MAX_WORLD_TURNS !== '0' || settings.EXCLUSIVE_ACTIONS !== '1' ||
      Number(settings.THINK_MAX_MODEL_LEN) < Number(settings.LLM_MAX_MODEL_LEN) +
        Number(settings.THINK_TOKENS) + Number(settings.THINK_ANSWER_TOKENS))
    throw Error('Invalid student model or action settings');
  if (settings.EARLY_MAX_BABIES !== settings.OHOL_SETTING_mtsEarlyMaxBabies ||
      settings.EARLY_MAX_GENERATIONS !== settings.OHOL_SETTING_mtsEarlyMaxGenerations ||
      Number(settings.FOUNDER_GRACE_YEARS)*60 !== Number(settings.OHOL_SETTING_mtsEveBirthCooldownSeconds))
    throw Error('Student birth settings disagree with the native server');
}

// Keep old baseline limits when opening archived worlds. New attempts use the current profile.
const historicalBaselineMinutes = {4:180,5:60,6:60};

const collections = {
  'sentence-teacher': { id:'pilot-qwen397b-teacher-sentence-20261212', name:'397B teacher', model:'qwen397b-matched', modelName:'Qwen3.5-397B-A17B', side:'qwen397b-matched' },
  'sentence-student': { id:'pilot-qwen32b-adapter-sentence-20261212', name:'32B student', model:'qwen32b-night-adapter', modelName:'Qwen3-32B with the teacher-trace adapter', side:'base' },
};

export function nightColony(key, attempt = '1', variant = 'baseline') {
  if (variant !== 'baseline' && (variant !== 'persona' || key !== 'sentence-student' || Number(attempt) < 5))
    throw Error('Unexpected pilot variant');
  const spec = collections[key];
  if (!spec) return null;
  if (!/^[1-9]\d?$/.test(attempt)) throw Error('Pilot attempt must be an integer from 1 through 99');
  const runId = spec.id + (attempt === '1' ? '' : '-attempt-' + attempt);
  if (key === 'sentence-student' && Number(attempt) >= 4) {
    if (variant === 'persona') return {...spec,key,attempt,runId,root:path.join('/data',runId),currentStudent:true,persona:true,
      name:'32B student · personality',modelName:'Qwen3-32B with teacher-trace and personality adapters',
      model:personaSettings.LLM_MODEL,side:personaSettings.LLM_SIDE_MODEL,profile:studentProfile(true,attempt === '10'),
      playMinutes:attempt === '10' ? profile.persona.playMinutes : 90,craftingHelp:true};
    return {...spec,key,attempt,runId,root:path.join('/data',runId),currentStudent:true,profile:studentProfile(false,attempt === '9'),
      model:studentSettings.LLM_MODEL,side:studentSettings.LLM_SIDE_MODEL,
      playMinutes:attempt === '9' ? profile.playMinutes : historicalBaselineMinutes[attempt] ?? 120,craftingHelp:true};
  }
  // Preserve historical identities for the phone archive.
  const timedStudent = key === 'sentence-student' && Number(attempt) >= 2;
  const craftingHelp = key === 'sentence-student' && Number(attempt) >= 3;
  return {...spec,key,attempt,runId,root:path.join('/data',runId),
    ...(timedStudent ? {name:craftingHelp ? '32B student · hunger and crafting help' : '32B student · hunger assistance',playMinutes:120} : {}),
    ...(craftingHelp ? {craftingHelp:true} : {})};
}

export function nightSettings(colony) {
  const logs = path.join(colony.root,'logs');
  return {RUN_ID:colony.runId,RUN_LABEL:colony.name + ' · single-sentence thoughts',DATA_DIR:colony.root,
    WORLD_DIR:path.join(colony.root,'world'),LOG_DIR:logs,MONITOR_LOG_LINK:logs+'/{logPath}',
    MONITOR_PAUSE_COMMAND:'touch '+logs+'/research/pause.flag',MONITOR_RESUME_COMMAND:'rm '+logs+'/research/pause.flag',
    LLM_MODEL:colony.model,LLM_MODEL_NAME:colony.modelName,LLM_SIDE_MODEL:colony.side,
    ...(colony.currentStudent ? colony.profile : colony.playMinutes ? {TRACE_HUNGER_ASSIST:'1',MAX_WORLD_TURNS:'0'} : {}),
    ...(!colony.currentStudent && colony.craftingHelp ? {TRACE_CRAFTING_HELP:'1'} : {})};
}
