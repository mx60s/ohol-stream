import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {collectionTarget, founderOutcome} from '../study/teacher-collection-target.mjs';
import {nightColony, nightSettings} from '../study/teacher-night-colony.mjs';
import {playDeadline, stopReason} from '../study/teacher-pilot.mjs';

test('teacher completes after a third-generation child is weaned, older founders have data, and all three generations made decisions', t=>{
  const log=fs.mkdtempSync(path.join(os.tmpdir(),'night-target-'));t.after(()=>fs.rmSync(log,{recursive:true,force:true}));
  const run='night-sample';const research=path.join(log,'research'), dir=path.join(log,run+'-events');
  fs.mkdirSync(research);fs.mkdirSync(dir);
  const lives=[1,2,3].map(n=>({runId:run,lifeId:'L'+n,lineageId:'L1',generation:n,playerId:n,motherLifeId:n===1?null:'L'+(n-1),motherPlayerId:n===1?null:n-1,bornAt:n,bornGame:[0,1200,2410][n-1]}));
  fs.writeFileSync(path.join(research,'lives.snapshot.json'),JSON.stringify(lives));
  fs.writeFileSync(path.join(dir,'trace-decisions.jsonl'),Array.from({length:2000},(_,i)=>JSON.stringify({round:i,agentId:'a0'+(i%3+1),playerId:i%3+1})).join('\n')+'\n');
  assert.equal(collectionTarget(log,run,2639,'sentence-teacher',6),null);
  assert.equal(collectionTarget(log,run,2640,'sentence-teacher',6).generation,3);
  assert.equal(collectionTarget(log,run,2640,'sentence-student',6),null);
});

test('student target requires confirmed death for every original founder',()=>{
  const founders=Array.from({length:6},(_,i)=>({lifeId:i,lineageId:i,bornAt:i,playerId:i,motherLifeId:null,generation:1,diedAt:i+100,deathReason:'hunger'}));
  assert.equal(founderOutcome(founders.slice(0,5),6),null);
  assert.equal(founderOutcome([...founders.slice(0,5),{...founders[5],diedAt:null,lostAt:11}],6),null);
  assert.equal(founderOutcome([...founders,{...founders[0],bornAt:11,lifeId:8,lineageId:8,diedAt:null}],6).founders.length,6);
});

test('subsequent attempts get a fresh world and active model routes',()=>{
  const student=nightColony('sentence-student','2'),teacher=nightColony('sentence-teacher');
  assert.equal(student.runId,'pilot-qwen32b-adapter-sentence-20261212-attempt-2');
  assert.equal(nightSettings(student).LLM_SIDE_MODEL,'base');
  assert.equal(nightSettings(teacher).LLM_MODEL,'qwen397b-matched');
  assert.equal(teacher.playMinutes,undefined);
  assert.throws(()=>nightColony('sentence-teacher','../1'));
});

test('the hunger pilot runs from the game start for two hours and can end when the colony dies or the owner stops it',()=>{
  const pilot=nightColony('sentence-student','2'), original=nightColony('sentence-student','1');
  assert.equal(nightSettings(pilot).TRACE_HUNGER_ASSIST,'1');
  assert.equal(nightSettings(pilot).MAX_WORLD_TURNS,'0');
  assert.equal(nightSettings(original).TRACE_HUNGER_ASSIST,undefined);
  assert.equal(nightSettings(nightColony('sentence-teacher','2')).TRACE_HUNGER_ASSIST,undefined);
  assert.equal(original.playMinutes,undefined);
  const start=17_000, leaseEnd=start+9_000_000, deadline=playDeadline(leaseEnd,start,pilot.playMinutes);
  assert.equal(deadline,start+7_200_000);
  assert.equal(playDeadline(start+6_000_000,start,pilot.playMinutes),start+6_000_000-45_000);
  const status={round:6000,maxRounds:Number(nightSettings(pilot).MAX_WORLD_TURNS),now:deadline-1,deadline};
  assert.equal(stopReason(status),null);
  assert.equal(stopReason({...status,extinct:true}),'colony-extinct');
  assert.equal(stopReason({...status,requestedStop:true}),'owner-stop');
  assert.equal(stopReason({...status,now:deadline}),'time-limit');
});

test('the crafting pilot inherits the two-hour hunger experiment with a fresh world and its own help flag',()=>{
  const hunger=nightColony('sentence-student','2'),craft=nightColony('sentence-student','3');
  assert.equal(craft.runId,'pilot-qwen32b-adapter-sentence-20261212-attempt-3');
  assert.equal(craft.playMinutes,120);
  const expected=Object.fromEntries(Object.entries(nightSettings(hunger)).map(([k,v])=>[k,v.replaceAll(hunger.runId,craft.runId).replace(hunger.name,craft.name)]));
  assert.deepEqual(nightSettings(craft),{...expected,TRACE_CRAFTING_HELP:'1'});
  for(const [key,attempt] of [['sentence-student','1'],['sentence-student','2'],['sentence-teacher','3']])
    assert.equal(nightSettings(nightColony(key,attempt)).TRACE_CRAFTING_HELP,undefined);
});

test('archived student worlds keep their original time limits',()=>{
  const baseline = attempt => nightColony('sentence-student',attempt).playMinutes;
  assert.deepEqual(['4','5','6'].map(baseline),[180,60,60]);
  assert.equal(nightColony('sentence-student','6','persona').playMinutes,90);
});

test('archived baseline 7 keeps its original duration and settings',async()=>{
  const {launchDeadline}=await import('../study/teacher-pilot.mjs');
  const {verifyStudent}=await import('../study/teacher-night-colony.mjs');
  for (const attempt of ['7','8','99']) {
    const c=nightColony('sentence-student',attempt), s=nightSettings(c);
    assert.equal(c.playMinutes,120);
    assert.equal(c.persona,undefined);
    assert.equal(s.TRACE_LOOP_COMPRESSION,undefined);
    assert.throws(()=>verifyStudent({...s,TRACE_LOOP_COMPRESSION:'1'}),/TRACE_LOOP_COMPRESSION/);
    assert.equal(nightColony('sentence-student',attempt,'persona').playMinutes,attempt==='99' ? 30 : 90);
    assert.equal(nightColony('sentence-teacher',attempt).playMinutes,undefined);
    assert.ok(c.root.endsWith('-attempt-'+attempt));
    verifyStudent(s);
    for (const k of ['LLM_VISIBLE_SIDE_REPLIES','LLM_VISIBLE_MEMORY_REPLIES','LLM_SIDE_MODEL','THINK_TURN','TRACE_HUNGER_ASSIST','TRACE_CRAFTING_HELP','OHOL_SETTING_mtsBirthCooldownTaperSeconds'])
      assert.throws(()=>verifyStudent({...s,[k]:'bad'}),new RegExp(k));
    assert.deepEqual([s.THINK_MAX_MODEL_LEN,s.THINK_TURNS,s.THINK_TOKENS,s.THINK_ANSWER_TOKENS],['24576','6','1400','500']);
    assert.deepEqual([s.EARLY_MAX_BABIES,s.EARLY_MAX_GENERATIONS,s.OHOL_SETTING_mtsBirthCooldownTaperSeconds],['3','3','80']);
    const begin=12345, game=begin+300_000, end=launchDeadline(begin,begin+132*60000,c.playMinutes);
    assert.equal(end,begin+130*60000);
    const deadline=playDeadline(end,game,c.playMinutes);
    assert.equal(deadline,game+120*60000);
    assert.equal(stopReason({now:game+30*60000,deadline}),null);
    assert.equal(stopReason({now:game+60*60000,deadline}),null);
    assert.equal(stopReason({now:deadline-1,deadline}),null);
    assert.equal(stopReason({now:deadline,deadline}),'time-limit');
    assert.equal(launchDeadline(begin,begin+120000,c.playMinutes),begin);
  }
});

test('personality is an explicit variant of a fresh student world, with unchanged game rules',async()=>{
  const {verifyStudent}=await import('../study/teacher-night-colony.mjs');
  const {teacherRoute}=await import('../study/teacher-pilot.mjs');
  const persona=nightColony('sentence-student','5','persona');
  const control=nightColony('sentence-student','5');
  assert.equal(persona.playMinutes,90);
  assert.equal(control.playMinutes,60);
  assert.equal(control.persona,undefined);
  assert.equal(control.model,'qwen32b-night-adapter');
  assert.equal(nightSettings(control).MIXED_P053_B_SHA256,undefined);
  const mixed=nightSettings(persona);
  assert.equal(mixed.EARLY_POPULATION_CAPS,'25:12,45:16');
  assert.equal(nightSettings(nightColony('sentence-teacher')).EARLY_POPULATION_CAPS,undefined);
  assert.equal(mixed.STUDY_ARM,'mixed');
  assert.equal(mixed.LLM_MODEL,'base');
  assert.deepEqual(Object.keys(control.profile).filter(k=>mixed[k]!==control.profile[k]),['LLM_MODEL']);
  const checked={...mixed,MIXER_SET:'raw',MIXED_ISOLATION_AUDIT:'1'};
  verifyStudent(checked,true);
  assert.throws(()=>verifyStudent(checked));
  assert.throws(()=>verifyStudent({...checked,MIXED_ISOLATION_AUDIT:'0'},true));
  assert.throws(()=>nightColony('sentence-student','4','persona'));
  assert.throws(()=>nightColony('sentence-teacher','5','persona'));
  assert.throws(()=>nightColony('sentence-student','5','personna'));
  const host='https://abc-8000.proxy.runpod.net';
  assert.equal(JSON.parse(teacherRoute(host+'/v1',true).LLM_PODS)[0].mixer,host+'/mixer');
  assert.equal(JSON.parse(teacherRoute(host+'/v1').LLM_PODS)[0].mixer,undefined);
});

test('baseline 9 keeps compression while persona 10 follows the baseline 14 treatment for 30 minutes',async()=>{
  const {verifyStudent}=await import('../study/teacher-night-colony.mjs');
  const {launchDeadline}=await import('../study/teacher-pilot.mjs');
  const prior=nightColony('sentence-student','7'), archived=nightColony('sentence-student','8','persona');
  const control=nightColony('sentence-student','9'), mixed=nightColony('sentence-student','10','persona');
  assert.deepEqual(control.profile,{...prior.profile,TRACE_LOOP_COMPRESSION:'1'});
  assert.equal(control.model,'qwen32b-night-adapter');
  assert.equal(archived.playMinutes,90);
  assert.equal(archived.profile.TRACE_LOOP_COMPRESSION,undefined);
  assert.equal(archived.profile.MIXED_SCALING_VERSION,'v3-2026-12-05-x0.85');
  assert.deepEqual(mixed.profile,{...archived.profile,TRACE_LOOP_COMPRESSION:'0',TRACE_LOOP_INTERVENTION:'actions',
    MIXED_SCALING_VERSION:'v3-2026-12-05-x0.60',
    MIXED_SCALING_SHA256:'5029f1356cd4dadddebf7136452f7d2d66c9b29918fe3b98278300847dd638dc'});
  assert.equal(mixed.profile.MIXED_P053_B_SHA256,'7d001d0c81076b863bda678c7c1f3a3b12255c2a9efe45e45b224e2db54d9755');
  assert.equal(mixed.model,'base');
  const checked={...nightSettings(mixed),MIXER_SET:'raw',MIXED_ISOLATION_AUDIT:'1'};
  for (const key of ['MIXED_SCALING_VERSION','MIXED_SCALING_SHA256'])
    assert.throws(()=>verifyStudent({...checked,[key]:archived.profile[key]},true),new RegExp(key));
  const reference=nightColony('sentence-student','14');
  assert.equal(reference.profile.TRACE_LOOP_INTERVENTION,mixed.profile.TRACE_LOOP_INTERVENTION);
  assert.equal(reference.profile.TRACE_LOOP_COMPRESSION,mixed.profile.TRACE_LOOP_COMPRESSION);
  for (const value of [undefined,'off','reflect'])
    assert.throws(()=>verifyStudent({...checked,TRACE_LOOP_INTERVENTION:value},true),/TRACE_LOOP_INTERVENTION/);
  for (const [c,settings,minutes] of [[control,nightSettings(control),30],[mixed,checked,30]]) {
    assert.equal(c.runId,'pilot-qwen32b-adapter-sentence-20261212-attempt-'+c.attempt);
    assert.equal(c.playMinutes,minutes);
    assert.equal(settings.LLM_SIDE_MODEL,'base');
    assert.equal(settings.THINK_MODEL,'route');
    verifyStudent(settings,c.persona);
    for (const value of [undefined,c.persona?'1':'0','true'])
      assert.throws(()=>verifyStudent({...settings,TRACE_LOOP_COMPRESSION:value},c.persona),/TRACE_LOOP_COMPRESSION/);
    const begin=12_345,game=begin+300_000, end=launchDeadline(begin,begin+(minutes+45)*60_000,c.playMinutes);
    assert.equal(end,begin+(minutes+10)*60_000);
    const deadline=playDeadline(end,game,c.playMinutes);
    assert.equal(deadline,game+minutes*60_000);
    assert.equal(stopReason({now:deadline-1,deadline}),null);
    assert.equal(stopReason({now:deadline,deadline}),'time-limit');
  }
  for (const id of ['09','010','10x','100']) assert.throws(()=>nightColony('sentence-student',id));
});

test('the pin selects exactly one allowed treatment and preserves all earlier choices', async () => {
  const {checkBaselinePin,baselineAttempt,verifyStudent} = await import('../study/teacher-night-colony.mjs');
  const profile=JSON.parse(fs.readFileSync(new URL('../study/teacher-student-profile.json',import.meta.url)));
  const arms=['off','reflect','pivot','actions','actions_reflect','outcomes','temp','think128'];
  for (const arm of arms) {
    const settings={...profile.settings,TRACE_LOOP_INTERVENTION:arm};
    assert.equal(checkBaselinePin({...profile,settings}),baselineAttempt);
  }
  const future={...profile,playMinutes:30,baselineAttempt:'13',priorInterventions:{11:'off',12:'actions'}};
  assert.equal(checkBaselinePin(future),'13');
  assert.equal(baselineAttempt,'21');
  assert.deepEqual(profile.priorInterventions,{'11':'actions','12':'actions','13':'actions','14':'actions','15':'actions','17':'actions','20':'actions'});
  assert.equal(profile.settings.TRACE_LOOP_INTERVENTION,'actions');
  assert.equal(profile.playMinutes,90);
  for (const override of [{baselineAttempt:'9'},{baselineAttempt:14},{baselineAttempt:'15'},
    {priorInterventions:{11:'off'}},{priorInterventions:{11:'off',13:'actions'}},
    {priorInterventions:{11:'off',12:'other'}},{playMinutes:60},
    {settings:{...profile.settings,TRACE_LOOP_COMPRESSION:'1'}},
    {settings:{...profile.settings,TRACE_LOOP_INTERVENTION:'other'}}])
    assert.throws(()=>checkBaselinePin({...future,...override}),/Invalid/);
  const prior=nightColony('sentence-student','7').profile;
  for (const [attempt,arm] of Object.entries({...profile.priorInterventions,[baselineAttempt]:profile.settings.TRACE_LOOP_INTERVENTION})) {
    const c=nightColony('sentence-student',attempt);
    assert.equal(c.playMinutes,['20','21'].includes(attempt) ? 90 : attempt==='17' ? 530 : attempt==='15' ? 60 : 30);
    assert.deepEqual(c.profile,{...prior,TRACE_LOOP_COMPRESSION:'0',TRACE_LOOP_INTERVENTION:arm,...(['20','21'].includes(attempt) ? profile.baseline20 : {}),
      ...(attempt==='21' ? profile.baseline21 : {})});
    const settings=nightSettings(c);
    verifyStudent(settings);
    for (const value of [undefined,'1'])
      assert.throws(()=>verifyStudent({...settings,TRACE_LOOP_COMPRESSION:value}),/TRACE_LOOP_COMPRESSION/);
    for (const value of [undefined,'bad',...arms.filter(a=>a!==arm)])
      assert.throws(()=>verifyStudent({...settings,TRACE_LOOP_INTERVENTION:value}),/TRACE_LOOP_INTERVENTION/);
  }
  for (const [id,variant] of [['6','persona'],['7','baseline'],['8','persona'],['9','baseline']]) {
    const c=nightColony('sentence-student',id,variant), settings=nightSettings(c);
    assert.equal(settings.TRACE_LOOP_INTERVENTION,undefined);
    assert.throws(()=>verifyStudent({...settings,TRACE_LOOP_INTERVENTION:'off'},c.persona),/TRACE_LOOP_INTERVENTION/);
  }
});

test('baselines 20 and 21 have three founders and a single daughter per eligible mother', async () => {
  const {checkBaselinePin,verifyStudent}=await import('../study/teacher-night-colony.mjs');
  const profile=JSON.parse(fs.readFileSync(new URL('../study/teacher-student-profile.json',import.meta.url)));
  const s=nightSettings(nightColony('sentence-student','20'));
  assert.equal(s.INITIAL_EVES,'3');
  assert.equal(s.AGENT_COUNT,'24');
  assert.equal(s.NO_NEW_EVES,'1');
  assert.equal(s.OHOL_SETTING_mtsFounderOffsets,'0,0;5,0;4,-4');
  assert.equal(s.STUDY_FOUNDER_TILES,'-300,470;-295,470;-296,466');
  for (const [key,value] of Object.entries(profile.baseline20)) {
    assert.equal(s[key],value);
    assert.throws(()=>verifyStudent({...s,[key]:undefined}),new RegExp(key));
    assert.throws(()=>checkBaselinePin({...profile,baseline20:{...profile.baseline20,[key]:'0'}}),/Invalid/);
  }
  for (const [id,variant] of [['17','baseline'],['19','persona'],['20','persona'],['21','persona'],['22','baseline']]) {
    const prior=nightSettings(nightColony('sentence-student',id,variant));
    assert.equal(prior.MTS_SINGLE_DAUGHTER_AGE,undefined);
    assert.equal(prior.OHOL_SETTING_mtsFounderOffsets,undefined);
    assert.equal(prior.EARLY_MAX_BABIES,'3');
    assert.equal(prior.OHOL_SETTING_mtsEarlyMaxGenerations,'3');
  }
  const previous=nightSettings(nightColony('sentence-student','17'));
  assert.throws(()=>verifyStudent({...previous,MTS_SINGLE_DAUGHTER_AGE:'25',OHOL_SETTING_mtsSingleDaughterAge:'25'}),/birth settings/);
});

test('only 21 extends the Ember Shaft, retaining baseline 20 settings and the complete play window', async () => {
  const {checkBaselinePin,verifyStudent}=await import('../study/teacher-night-colony.mjs');
  const profile=JSON.parse(fs.readFileSync(new URL('../study/teacher-student-profile.json',import.meta.url)));
  const previous=nightColony('sentence-student','20'), main=nightColony('sentence-student','21');
  const timer='OHOL_SETTING_mtsEmberShaftSeconds';
  assert.equal(main.playMinutes,previous.playMinutes);
  assert.equal(main.profile[timer],'16');
  assert.deepEqual(main.profile,{...previous.profile,[timer]:'16'});
  verifyStudent(nightSettings(main));
  for (const baseline21 of [undefined,{}, {[timer]:'15'}, {[timer]:'16',AUTO_FORAGE:'1'}])
    assert.throws(()=>checkBaselinePin({...profile,baseline21}),/ember timer/);
  assert.throws(()=>checkBaselinePin({...profile,settings:{...profile.settings,[timer]:'16'}}),/shared ember timer/);
  for (const value of [undefined,'10','15','17'])
    assert.throws(()=>verifyStudent({...nightSettings(main),[timer]:value}),/mtsEmberShaftSeconds/);
  for (const c of [previous,nightColony('sentence-student','17'),nightColony('sentence-student','19','persona'),
                   nightColony('sentence-student','21','persona'),nightColony('sentence-student','22')]) {
    const settings=nightSettings(c);
    assert.equal(settings[timer],undefined);
    assert.throws(()=>verifyStudent({...settings,[timer]:'16'},c.persona),/mtsEmberShaftSeconds/);
  }
});

test('only the dedicated baseline machine may launch 21 with its exact public reader list', async () => {
  const {pilotHostMatches,minimumLaunchWindow,launchDeadline} = await import('../study/teacher-pilot.mjs');
  const env={FLY_APP_NAME:'artificial-selection-pilot', FLY_MACHINE_ID:'83d492c7de0398',
    TEACHER_PUBLIC_COLONIES:'sentence-student-15,sentence-student-17,sentence-student-20,sentence-student-21'};
  const main=nightColony('sentence-student','21');
  for (const id of ['6','7','8','9','10','11','12','13','14','15','16','17','18','19','20','21','22','99']) {
    for (const variant of ['baseline','persona']) {
      const c=nightColony('sentence-student',id,variant);
      assert.equal(pilotHostMatches(env,c),id==='21' && variant==='baseline');
    }
  }
  for (const wrong of [null, nightColony('sentence-teacher','21'),{...main,playMinutes:60},
      {...main,persona:true},{...main,runId:'other'},{...main,root:'/data/other'}, {...main,profile:{...main.profile}}])
    assert.equal(pilotHostMatches(env,wrong),false);
  for (const bad of [{FLY_APP_NAME:'artificial-selection-persona'}, {FLY_MACHINE_ID:'1234567890abcd'},
      {EXPECTED_PERSONA_MACHINE_ID:'1234567890abcd'},{TEACHER_PUBLIC_COLONIES:undefined},
      {TEACHER_PUBLIC_COLONIES:'sentence-student-15,sentence-student-17,sentence-student-20'},{TEACHER_PUBLIC_COLONIES:env.TEACHER_PUBLIC_COLONIES+',sentence-student-14'}])
    assert.equal(pilotHostMatches({...env,...bad},main),false);
  const minute=60_000, end=120*minute;
  assert.equal(minimumLaunchWindow(nightColony('sentence-student','15')),66*minute);
  assert.equal(minimumLaunchWindow(nightColony('sentence-student','17')),516*minute);
  assert.equal(minimumLaunchWindow(main),96*minute);
  const deadline=launchDeadline(21*minute,end,main.playMinutes);
  assert.ok(deadline-21*minute>=minimumLaunchWindow(main));
  assert.ok(deadline-23*minute<minimumLaunchWindow(main));
  assert.equal(playDeadline(deadline,27*minute,main.playMinutes),117*minute);
  assert.equal(playDeadline(deadline,28*minute,main.playMinutes),end-165_000);
});

test('pilot 10 keeps the founder simplex and adjusts only mutation and noise in the inheritance model', async () => {
  const {readFileSync}=await import('node:fs');
  const {verifyStudent}=await import('../study/teacher-night-colony.mjs');
  const base=Object.fromEntries(readFileSync(new URL('../study/shared.env',import.meta.url),'utf8')
    .split(/\r?\n/).filter(line=>line.startsWith('TRAIT_')).map(line=>line.split('=')));
  const env = (n,arm) => ({...base,...nightSettings(nightColony('sentence-student',n,arm))});
  const control=env('14','baseline'), persona=env('10','persona');
  assert.equal(control.TRAIT_NOISE_SD,'0.25');
  assert.equal(persona.TRAIT_NOISE_SD,'0.02');
  assert.equal(control.TRAIT_MUTATION_SD,'0.13');
  assert.deepEqual(Object.keys(base).filter(k=>control[k]!==persona[k]),['TRAIT_MUTATION_SD','TRAIT_NOISE_SD']);
  assert.deepEqual([persona.TRAIT_FOUNDERS,persona.TRAIT_SEED,persona.TRAIT_FOUNDER_SD,persona.TRAIT_MUTATION_SD,
    persona.TRAIT_W_MOTHER,persona.TRAIT_W_CIV],['simplex','20261204','0.3','0.06','0.9','0.05']);
  assert.throws(()=>verifyStudent({...persona,TRAIT_MUTATION_SD:'0.13'},true),/TRAIT_MUTATION_SD/);
  assert.throws(()=>verifyStudent({...persona,TRAIT_NOISE_SD:'0.25'},true),/TRAIT_NOISE_SD/);
});

test('persona 15 onward changes only founder spread and the two inheritance weights', async () => {
  const {verifyStudent}=await import('../study/teacher-night-colony.mjs');
  const persona=id=>nightColony('sentence-student',id,'persona');
  const prior=persona('10');
  const changes={TRAIT_FOUNDER_SD:'0.25',TRAIT_W_MOTHER:'0.97',TRAIT_W_CIV:'0.01'};
  for (const c of [persona('6'),persona('8'),prior,persona('14'),nightColony('sentence-student','15')])
    for (const key of Object.keys(changes)) assert.equal(Object.hasOwn(c.profile,key),false);
  for (const id of ['15','16','17']) {
    const c=persona(id);
    assert.equal(c.playMinutes,60);
    assert.deepEqual(c.profile,{...prior.profile,...changes});
    const settings={...nightSettings(c),MIXER_SET:'raw',MIXED_ISOLATION_AUDIT:'1'};
    verifyStudent(settings,true);
    for (const key of Object.keys(changes))
      assert.throws(()=>verifyStudent({...settings,[key]:undefined},true),new RegExp(key));
  }
});

test('matched and follow-up pilots require voluntary meals and preserve hunger cues and archived settings', async () => {
  const {verifyStudent}=await import('../study/teacher-night-colony.mjs');
  for (const [id,arm] of [['15','baseline'],['16','persona'],['17','baseline'],['18','persona'],['19','persona'],['20','baseline'],['21','baseline']]) {
    const c=nightColony('sentence-student',id,arm);
    const s=nightSettings(c);
    assert.equal(s.AUTO_FORAGE,'0');
    assert.equal(s.TRACE_HUNGER_ASSIST,'1');
    for (const value of [undefined,'1']) assert.throws(()=>verifyStudent({...s,AUTO_FORAGE:value},c.persona),/AUTO_FORAGE/);
  }
  for (const [id,arm] of [['14','baseline'],['10','persona']])
    assert.equal(nightSettings(nightColony('sentence-student',id,arm)).AUTO_FORAGE,undefined);
});

test('student routing starts at 22 without changing older profiles, play windows or teacher settings', async () => {
  const {verifyStudent}=await import('../study/teacher-night-colony.mjs');
  const check=(c,delta={})=>verifyStudent({MIXER_SET:'raw',MIXED_ISOLATION_AUDIT:'1',...nightSettings(c),...delta},c.persona);
  for (let n=1;n<=99;n++) {
    const id=String(n);
    assert.equal(nightSettings(nightColony('sentence-teacher',id)).STUDENT_LIFE_ROUTE,undefined);
    for (const arm of n>=5 ? ['baseline','persona'] : ['baseline']) {
      const c=nightColony('sentence-student',id,arm);
      if (n<22) {
        assert.equal(Object.hasOwn(nightSettings(c),'STUDENT_LIFE_ROUTE'),false);
        if (c.currentStudent) assert.throws(()=>check(c,{STUDENT_LIFE_ROUTE:'1'}),/STUDENT_LIFE_ROUTE/);
        continue;
      }
      const prior=nightColony('sentence-student',c.persona?'21':'7',arm);
      assert.deepEqual(c.profile,{...prior.profile,STUDENT_LIFE_ROUTE:'1'});
      assert.equal(c.playMinutes,c.persona?30:120);
      assert.equal(c.runId,'pilot-qwen32b-adapter-sentence-20261212-attempt-'+id);
      check(c);
      for (const value of [undefined,'0','yes']) assert.throws(()=>check(c,{STUDENT_LIFE_ROUTE:value}),/STUDENT_LIFE_ROUTE/);
    }
  }
});

test('archived persona 19 preserves its spread and cannot launch from the 21 image', async () => {
  const {pilotHostMatches,checkCollectionTarget,minimumLaunchWindow}=await import('../study/teacher-pilot.mjs');
  const main=nightColony('sentence-student','19','persona'), prior=nightColony('sentence-student','18','persona');
  assert.equal(prior.playMinutes,75);
  assert.deepEqual(prior.profile,{...nightColony('sentence-student','16','persona').profile,TRAIT_FOUNDER_SD:'0.275'});
  const env={FLY_APP_NAME:'artificial-selection-persona', FLY_MACHINE_ID:'1234567890abcd', EXPECTED_PERSONA_MACHINE_ID:'1234567890abcd',
    TEACHER_PUBLIC_COLONIES:'sentence-student-6,sentence-student-8,sentence-student-10,sentence-student-16,sentence-student-18,sentence-student-19'};
  assert.equal(main.playMinutes,30);
  assert.deepEqual(main.profile,{...prior.profile,TRAIT_FOUNDER_SD:'0.30'});
  assert.equal(minimumLaunchWindow(main),27*60_000);
  assert.equal(checkCollectionTarget(main),true);
  assert.equal(pilotHostMatches(env,main),false);
  for (const c of [prior,nightColony('sentence-student','17'),nightColony('sentence-student','19'),nightColony('sentence-student','20','persona')]) {
    assert.equal(pilotHostMatches(env,c),false);
    assert.equal(checkCollectionTarget(c),false);
  }
  for (const bad of [{FLY_APP_NAME:'wrong'}, {FLY_MACHINE_ID:'00000000000000'}, {EXPECTED_PERSONA_MACHINE_ID:undefined},
      {FLY_MACHINE_ID:'83d492c7de0398',EXPECTED_PERSONA_MACHINE_ID:'83d492c7de0398'},
      {TEACHER_PUBLIC_COLONIES:undefined},{TEACHER_PUBLIC_COLONIES:env.TEACHER_PUBLIC_COLONIES+',sentence-student-17'}])
    assert.equal(pilotHostMatches({...env,...bad},main),false);
  for (const bad of [{profile:prior.profile},{runId:'other'},{root:prior.root},{playMinutes:60}])
    assert.equal(pilotHostMatches(env,{...main,...bad}),false);
});
