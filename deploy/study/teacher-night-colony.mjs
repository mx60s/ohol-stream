import {readFileSync} from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';

// The final layer for new student runs. The same file is read by the GPU and archive tools.
const profile = JSON.parse(readFileSync(new URL('./teacher-student-profile.json', import.meta.url),'utf8'));
// The paired baseline is an immutable reference. Launch authority is checked in teacher-pilot.
// Only baseline attempts belong in the intervention history.
const baselineMinutes = new Map([['11',30],['12',30],['13',30],['14',30],['15',60],['17',530],['20',90],['21',90]]);
// Never merge this experiment into the shared baseline or the personality arm.
const singleDaughter = {
  AGENT_COUNT:'24', INITIAL_EVES:'3', NO_NEW_EVES:'1', OHOL_SETTING_mtsEveScatterStartCount:'3',
  OHOL_SETTING_mtsFounderOffsets:'0,0;5,0;4,-4', STUDY_FOUNDER_TILES:'-300,470;-295,470;-296,466',
  EARLY_MAX_BABIES:'1', EARLY_MAX_GENERATIONS:'1000',
  OHOL_SETTING_mtsEarlyMaxBabies:'1', OHOL_SETTING_mtsEarlyMaxGenerations:'1000',
  MTS_SINGLE_DAUGHTER_AGE:'25', OHOL_SETTING_mtsSingleDaughterAge:'25'
};
export function checkBaselinePin({baselineAttempt:id, settings, playMinutes, priorInterventions:prior, baseline20, baseline21}) {
  if (['20','21'].includes(id) && !isDeepStrictEqual(baseline20,singleDaughter)) throw Error('Invalid baseline 20 birth settings');
  if (id === '21' && !isDeepStrictEqual(baseline21,{OHOL_SETTING_mtsEmberShaftSeconds:'16'}))
    throw Error('Invalid baseline 21 ember timer');
  if (Object.hasOwn(settings ?? {},'OHOL_SETTING_mtsEmberShaftSeconds')) throw Error('Invalid shared ember timer');
  const allowed = new Set(['off','reflect','pivot','actions','actions_reflect','outcomes','temp','think128']);
  const earlier = [...baselineMinutes.keys()].filter(n=>Number(n)<Number(id));
  if (!baselineMinutes.has(id) || playMinutes !== baselineMinutes.get(id) ||
      settings?.TRACE_LOOP_COMPRESSION !== '0' || !allowed.has(settings.TRACE_LOOP_INTERVENTION) ||
      !prior || typeof prior !== 'object' || Array.isArray(prior) || Object.keys(prior).length !== earlier.length)
    throw Error('Invalid baseline intervention pin');
  for (const n of earlier)
    if (!Object.hasOwn(prior,n) || !allowed.has(prior[n])) throw Error('Invalid prior baseline intervention');
  return id;
}
export const baselineAttempt = checkBaselinePin(profile);
export const studentSettings = Object.freeze(profile.settings);
const baselines = new Map();
const arms = {...profile.priorInterventions,[baselineAttempt]:studentSettings.TRACE_LOOP_INTERVENTION};
for (const [attempt,arm] of Object.entries(arms)) {
  const population = ['20','21'].includes(attempt) ? profile.baseline20 : {};
  const timer = attempt === '21' ? profile.baseline21 : {};
  baselines.set(attempt,Object.freeze({...studentSettings,TRACE_LOOP_INTERVENTION:arm,...population,...timer}));
}

// Prior worlds are for display only. Their deployment receipts remain authoritative.
const previousStudent = Object.freeze(Object.fromEntries(
  Object.entries(studentSettings).filter(([key])=>key!=='TRACE_LOOP_COMPRESSION' && key!=='TRACE_LOOP_INTERVENTION')));
const compressedStudent = Object.freeze({...previousStudent,TRACE_LOOP_COMPRESSION:'1'});
const personaSettings = Object.freeze({...studentSettings,...profile.persona.settings});
// Through attempt 10 these three values came from shared.env. Keep those
// overrides absent from the historical profile and its settings digest.
const priorPersonaOverrides = Object.fromEntries(Object.entries(profile.persona.settings)
  .filter(([key])=>!['TRAIT_FOUNDER_SD','TRAIT_W_MOTHER','TRAIT_W_CIV'].includes(key)));
const persona18 = Object.freeze({...personaSettings,TRAIT_FOUNDER_SD:'0.275'});
const persona16 = Object.freeze({...personaSettings,TRAIT_FOUNDER_SD:'0.25'});
const persona10 = Object.freeze({...studentSettings,...priorPersonaOverrides});
const previousPersona = Object.freeze({...previousStudent,...priorPersonaOverrides,
  MIXED_SCALING_VERSION:'v3-2026-12-05-x0.85',
  MIXED_SCALING_SHA256:'98b11b3dcce7556e8a1dfa1b0834c41a72c319b9ba7302c3034dd1e667ac6280'});
// Version the routing default independently of the historical settings and launch pins.
const fixed22 = Object.freeze({...previousStudent,STUDENT_LIFE_ROUTE:'1'});
const mixed22 = Object.freeze({...personaSettings,STUDENT_LIFE_ROUTE:'1'});
function studentProfile(persona, attempt) {
  if (Number(attempt) >= 22) return persona ? mixed22 : fixed22;
  if (persona) return Number(attempt) >= 19 ? personaSettings : attempt === '18' ? persona18 : Number(attempt) >= 15 ? persona16 : attempt === '10' ? persona10 : previousPersona;
  return attempt === '9' ? compressedStudent : baselines.get(attempt) ?? previousStudent;
}
export function verifyStudent(settings, persona = false) {
  const prefix = collections['sentence-student'].id + '-attempt-';
  const attempt = settings.RUN_ID?.startsWith(prefix) ? settings.RUN_ID.slice(prefix.length) : '';
  const expected = studentProfile(persona, attempt);
  if (profile.manualMealAttempts.includes(attempt) && settings.AUTO_FORAGE !== '0')
    throw Error('Student setting changed: AUTO_FORAGE');
  for (const key of ['TRACE_LOOP_COMPRESSION','TRACE_LOOP_INTERVENTION','OHOL_SETTING_mtsEmberShaftSeconds','STUDENT_LIFE_ROUTE'])
    if (settings[key] !== expected[key]) throw Error('Student setting changed: '+key);
  for (const [key, value] of Object.entries(expected)) {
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
  if ((settings.MTS_SINGLE_DAUGHTER_AGE ?? '0') !== (expected.MTS_SINGLE_DAUGHTER_AGE ?? '0') ||
      (settings.OHOL_SETTING_mtsSingleDaughterAge ?? '0') !== (expected.OHOL_SETTING_mtsSingleDaughterAge ?? '0') ||
      settings.EARLY_MAX_BABIES !== settings.OHOL_SETTING_mtsEarlyMaxBabies ||
      settings.EARLY_MAX_GENERATIONS !== settings.OHOL_SETTING_mtsEarlyMaxGenerations ||
      Number(settings.FOUNDER_GRACE_YEARS)*60 !== Number(settings.OHOL_SETTING_mtsEveBirthCooldownSeconds))
    throw Error('Student birth settings disagree with the native server');
}

// Keep old baseline limits when opening archived worlds. New attempts use the current profile.
const historicalBaselineMinutes = {4:180,5:60,6:60,9:30};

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
      model:personaSettings.LLM_MODEL,side:personaSettings.LLM_SIDE_MODEL,profile:studentProfile(true,attempt),
      playMinutes:Number(attempt) >= 19 ? profile.persona.playMinutes : attempt === '18' ? 75 : Number(attempt) >= 15 ? 60 : attempt === '10' ? 30 : 90,craftingHelp:true};
    return {...spec,key,attempt,runId,root:path.join('/data',runId),currentStudent:true,profile:studentProfile(false,attempt),
      model:studentSettings.LLM_MODEL,side:studentSettings.LLM_SIDE_MODEL,
      playMinutes:baselineMinutes.get(attempt) ?? historicalBaselineMinutes[attempt] ?? 120,craftingHelp:true};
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
    ...(colony.currentStudent && profile.manualMealAttempts.includes(colony.attempt) ? {AUTO_FORAGE:'0'} : {}),
    ...(colony.currentStudent ? colony.profile : colony.playMinutes ? {TRACE_HUNGER_ASSIST:'1',MAX_WORLD_TURNS:'0'} : {}),
    ...(!colony.currentStudent && colony.craftingHelp ? {TRACE_CRAFTING_HELP:'1'} : {})};
}
