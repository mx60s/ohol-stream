import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {config} from '../../agents/src/config.ts';
import {sideModel,sideModelOptions,summaryCallOptions,thinkRequestOptions,traceCallOptions} from '../../agents/src/agent/agent.ts';
import {Llm, type LlmResult, type ChatMessage, type ChatOptions} from '../../agents/src/agent/llm.ts';
import {callText, parseStrictTraceReply, traceSystem, traceTools} from '../../agents/src/agent/trace.ts';
import {sayLimit} from '../../agents/src/game/body.ts';
import {YEAR_LINE_SYSTEM,yearLineInput} from '../../agents/src/agent/memory.ts';
import {thinkPromptOptions,thinkSuffix} from '../../agents/src/agent/prompt.ts';
import {thinkingProblems,summaryProblems,memoryProbeRoute} from '../../agents/src/tools/mode-probe.ts';
import {isMatchedStudent,isMixedStudent} from '../../agents/src/agent/thinkturn.ts';
import {SAMPLE_YEAR} from '../../agents/src/tools/adapter-probe.ts';

const student = JSON.parse(readFileSync(new URL('./teacher-student-render.json', import.meta.url), 'utf8'));
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

// A baby's opening and an adult's next decision. All model-visible tool definitions and tag rules come from the harness.
export function example(age: number) {
  const tools = traceTools({age, thinkTurns:config.thinkTurn ? config.thinkTurns : null});
  const messages: ChatMessage[] = [{role:'system', content:traceSystem(config.traceThought)}, {role:'user', content:age < 3
    ? 'You are a girl, 1.\nYour mother is here.\n\nHands: empty. Food: 3 of 4. Heat: comfortable.'
    : 'You are a woman, 21.\nClose by: Stone 1 north.\n\nHands: empty. Food: 9 of 20. Heat: comfortable.'}];
  if (age >= 3) messages.push({role:'assistant',content:callText({thought:'I can reach the stone.',name:'use',args:{target:'Stone'}})},
    {role:'user',content:'<tool_response>\nYou picked up the Stone.\n\nHands: Stone. Food: 9 of 20. Heat: comfortable.\n</tool_response>'});
  const options = traceCallOptions(config,tools,age);
  return {age, messages, tools, options};
}

type Example = ReturnType<typeof example>;
type Post = (url: string, body: Record<string,unknown>) => Promise<any>;

// Compare the server's real chat rendering to a plain completion containing the exact pinned student prompt.
// Both sides use the teacher's tokenizer. Its vocabulary may differ from the student's; its prompt text must match.
export async function verifyInput(ex: Example, post: Post) {
  const root = config.llmBaseUrl.replace(/\/v1\/?$/, '');
  const reference = student.examples[String(ex.age)];
  assert.ok(reference, 'missing student template fixture for age ' + ex.age);
  assert.equal(sha(JSON.stringify({messages:ex.messages,tools:ex.tools})),reference.inputSha256, 'student fixture differs from the current shared harness');
  const model = config.llmModel;
  const rendered = await post(root + '/v1/chat/completions/render', {model, messages:ex.messages, max_tokens:config.llmReplyMaxTokens, temperature:0.8, ...ex.options.extra});
  const ids = rendered.token_ids;
  assert.ok(Array.isArray(ids) && ids.length > 0 && ids.every(Number.isSafeInteger), 'endpoint returned no rendered chat tokens');
  const referenceIds = await post(root + '/tokenize', {model, prompt:reference.prompt, add_special_tokens:false});
  assert.deepEqual(ids,referenceIds.tokens,'endpoint renderer differs from the student prompt');
  return {sha256:sha(JSON.stringify(ids)),count:ids.length};
}

export function decoderChallenge(ex: Example, nonce: string) {
  // The visible prompts and tool definitions carry neither secret. Encode both directly in the student grammar.
  // A server that returns a plausible normal action cannot pass by chance.
  const extra = structuredClone(ex.options.extra) as any;
  const [thought,oneCall] = extra.response_format.format.elements;
  thought.pattern = nonce + '\\n';
  oneCall.tags = oneCall.tags.filter((t: any) => t.begin.includes('"name": "say"'));
  assert.equal(oneCall.tags.length,1);
  const word = nonce.slice(-Math.min(sayLimit(ex.age),nonce.length));
  oneCall.tags[0].content.json_schema.properties.text.enum = [word];
  return {options:{...ex.options,extra}, thought:nonce, speech:word};
}

export async function runTeacherProbe(post: Post, chat: (ms: ChatMessage[], options: ChatOptions)=>Promise<LlmResult>, nonce=()=>randomBytes(10).toString('hex'), registered?: string) {
  assert.equal(config.traceStrictReply,true); assert.equal(config.traceWire,'qwen'); assert.equal(config.traceThought,'required');
  assert.equal(config.llmOrdinaryThinking,'off'); assert.equal(config.llmReasoningStyle,'vllm');
  assert.deepEqual([...new Set(config.pods.pods.map(p=>p.llm))],[config.llmBaseUrl], 'probe must use the exact game endpoint');
  const matchedStudent = isMatchedStudent(config);
  if (isMixedStudent(config)) assert.match(registered ?? '',/^agent-persona-preflight-[a-f0-9]{12}$/,'expected registered persona');
  else assert.equal(registered,undefined,'unexpected persona route');
  const ordinaryModel = registered ?? config.llmModel;
  if (matchedStudent) {
    assert.ok(thinkPromptOptions(config), 'matched student must offer think');
    assert.equal(config.llmVisibleSideReplies,false,'matched student requires extended reasoning');
    assert.equal(config.llmCaptureReasoning,true,'matched student must capture reasoning');
    assert.equal(config.llmVisibleMemoryReplies,true,'matched student requires visible-only memory');
    assert.ok(config.memoryYears && !config.memorySummary,'matched student requires annual memory');
    assert.equal(sideModel(config,'think'),registered || config.studentLifeRoute ? null : 'base');
    assert.equal(sideModel(config,'summary'),config.studentLifeRoute ? null : 'base');
  }
  const examples=[example(1),example(21)], tokens: {sha256:string;count:number}[] = [];
  const thoughtPattern = (ex: Example) => (ex.options.extra?.response_format as { format: { elements: { pattern: string }[] } }).format.elements[0].pattern;
  const ordinaryThoughtPattern = thoughtPattern(examples[0]);
  assert.equal(thoughtPattern(examples[1]), ordinaryThoughtPattern);
  // No generation is attempted unless both the opening and assistant/world history render exactly.
  for (const ex of examples) tokens.push(await verifyInput(ex,post));
  const evidence=(age:number,kind:string,r:LlmResult)=>({
    age,kind,provider:r.provider??null,spendUsd:r.costUsd,promptTokens:r.promptTokens,completionTokens:r.completionTokens,
    servedModel:r.servedModel??null,finishReason:r.finishReason,reasoningTokens:r.reasoningTokens??0,
    reasoningChars:r.reasoningText?.trim().length??0,latencyMs:r.latencyMs,
  });
  const calls: ReturnType<typeof evidence>[]=[];
  const record=(age:number,kind:string,r:LlmResult)=>calls.push(evidence(age,kind,r));
  for (const ex of examples) {
    for (const kind of ['decoder','ordinary']) {
      const challenge = kind==='decoder' ? decoderChallenge(ex,nonce()) : null;
      const r=await chat(ex.messages,{...(challenge?.options ?? ex.options),...(registered ? {model:registered} : {}),deadline:Date.now()+20_000});
      assert.equal(r.servedModel,ordinaryModel,'wrong served teacher model');
      if (config.llmProviderOrder.length) assert.equal(r.provider?.toLowerCase(),config.llmProviderOrder[0].toLowerCase(),'wrong served teacher provider');
      const parsed=parseStrictTraceReply(r,ex.tools,sayLimit(ex.age),!challenge && config.traceSingleSentence);
      if (!parsed.ok) throw Error('ordinary turn violated student rules: ' + parsed.reason);
      if (challenge) {
        assert.equal(parsed.call.thought,challenge.thought,'backend did not enforce hidden thought constraint');
        assert.equal(parsed.call.name,'say','backend did not enforce hidden single-tool constraint');
        assert.equal(parsed.call.args.text,challenge.speech,'backend did not enforce hidden speech constraint');
      }
      assert.equal(r.promptTokens,tokens[examples.indexOf(ex)].count,'generation saw a different number of input tokens than the verified render');
      record(ex.age,kind,r);
    }
  }
  const adult=examples[1];
  const think=thinkPromptOptions(config);
  if (think) {
    const ask=`You are thinking. Your body stands still.\n\nYou have saved nothing yet.\n\nYou have no goal yet.\n\n${adult.messages[1].content}\n\n${thinkSuffix(think)}`;
    const history:ChatMessage[]=[...adult.messages,{role:'assistant',content:callText({thought:'I need a plan.',name:'think',args:{}})},
      {role:'user',content:'<tool_response>\n'+ask+'\n</tool_response>'}];
    const opts=thinkRequestOptions(config);
    // The probe has no LifeRoute. Its client defaults to base, so pass the verified persona explicitly.
    const route=registered || config.studentLifeRoute ? {model:ordinaryModel} : sideModelOptions(sideModel(config,'think'),null);
    const r=await chat(history,{...opts,extra:{...opts.extra,tools:adult.tools,tool_choice:'none'},...route,deadline:Date.now()+(matchedStudent ? config.thinkDeadlineMs : 30_000)});
    assert.deepEqual(thinkingProblems(r,config,ordinaryModel),[],'optional thinking action violated the student rules');
    record(adult.age,'think',r);
  }
  if (config.memoryYears) {
    const ms:ChatMessage[]=[{role:'system',content:YEAR_LINE_SYSTEM},{role:'user',content:yearLineInput(20,21,SAMPLE_YEAR)}];
    const memory=memoryProbeRoute(config,ordinaryModel);
    const r=await chat(ms,{...summaryCallOptions(config,true),...memory.options,deadline:Date.now()+20_000});
    if (matchedStudent) assert.equal(r.servedModel,memory.expected,'wrong served annual memory model');
    assert.deepEqual(summaryProblems(r,config.memoryYearThinking===false,config.llmVisibleMemoryReplies),[],'annual memory violated the student rules');
    record(adult.age,'year',r);
  }
  return {ok:true,endpoint:config.llmBaseUrl,model:config.llmModel,ordinaryModel,
    ...(matchedStudent ? {thinkModel:config.studentLifeRoute ? ordinaryModel : registered ?? 'base',ordinaryThoughtPattern} : {}),
    ...(config.studentLifeRoute ? {memoryModel:ordinaryModel} : {}),
    studentTemplateSha256:student.templateSha256,renderedTokens:tokens,calls};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const llm=new Llm(config);
  const post:Post=async (url,body)=>{
    const r=await fetch(url,{method:'POST',headers:{authorization:'Bearer '+config.llmApiKey,'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(12_000),redirect:'error'});
    if (!r.ok) throw Error('endpoint did not verify the student renderer: '+new URL(url).pathname+' HTTP '+r.status);
    return r.json();
  };
  const proof = await withProbeRoute(fetch, model=>runTeacherProbe(post,(ms,opts)=>llm.chat(ms,opts),undefined,model));
  console.log(JSON.stringify(proof));
}

// The GPU identity test leaves one non-neutral life for the grammar test.
// Rendering and tokenization use base. STUDENT_LIFE_ROUTE keeps all generation on the registered life.
export async function withProbeRoute<T>(send: typeof fetch, run: (model?: string)=>Promise<T>): Promise<T> {
  if (!isMixedStudent(config)) return run();
  const mixer = config.pods.pods[0]?.mixer;
  assert.equal(mixer,new URL(config.llmBaseUrl).origin+'/mixer');
  assert.ok(config.mixerApiKey,'missing mixer key');
  const agents = async (path:string,method:string) => {
    const r = await send(mixer+'/agents'+path,{method,redirect:'error',signal:AbortSignal.timeout(12_000),
      headers:{authorization:'Bearer '+config.mixerApiKey}});
    assert.ok(r.ok,'cannot verify persona registration');
    return r.json();
  };
  const {agents:rows} = await agents('','GET');
  assert.equal(rows.length,1,'expected only the preflight persona');
  const [entry] = rows;
  assert.equal(entry.id,'persona-preflight');
  try {
    assert.equal(entry.weights?.p053,1,'wrong trace adapter weight');
    assert.ok(entry.loaded && !entry.stale && !entry.load_error && entry.set==='raw' &&
      Object.keys(entry.coefficients).length===5 && Object.entries(entry.weights).some(([pole,v])=>pole!=='p053' && Number(v)>0),
      'inactive personality adapter');
    return await run(entry.model);
  } finally {
    assert.equal((await agents('/persona-preflight','DELETE')).deleted,true,'failed to unregister preflight persona');
  }
}
