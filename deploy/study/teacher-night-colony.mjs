import path from 'node:path';

const collections = {
  'sentence-teacher': { id:'pilot-qwen397b-teacher-sentence-20261212', name:'397B teacher', model:'qwen397b-matched', modelName:'Qwen3.5-397B-A17B', side:'qwen397b-matched' },
  'sentence-student': { id:'pilot-qwen32b-adapter-sentence-20261212', name:'32B student', model:'qwen32b-night-adapter', modelName:'Qwen3-32B with the teacher-trace adapter', side:'base' },
};

export function nightColony(key, attempt = '1') {
  const spec = collections[key];
  if (!spec) return null;
  if (!/^[1-9]\d?$/.test(attempt)) throw Error('Pilot attempt must be an integer from 1 through 99');
  const runId = spec.id + (attempt === '1' ? '' : '-attempt-' + attempt);
  const timedStudent = key === 'sentence-student' && ['2','3'].includes(attempt);
  const craftingHelp = key === 'sentence-student' && attempt === '3';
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
    ...(colony.playMinutes ? {TRACE_HUNGER_ASSIST:'1',MAX_WORLD_TURNS:'0'} : {}),
    ...(colony.craftingHelp ? {TRACE_CRAFTING_HELP:'1'} : {})};
}
