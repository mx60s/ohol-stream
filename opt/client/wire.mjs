// Local proxy only, no direct upstream credentials, adapter upload, sampling or fallback route.
import assert from 'node:assert/strict';
import {validSystem} from './roles.mjs';
import { hash, model, systemHash, validateBase, provider, providerName, limit } from './settings.mjs';

export function connection(input) {
  assert(input && typeof input==='object' && !Array.isArray(input));
  assert.deepEqual(Object.keys(input).sort(),['api_key','base_url','model','side']);
  assert(input.model===model && input.side===model,'unexpected route');
  validateBase(input.base_url);
  assert(typeof input.api_key==='string' && /^[a-zA-Z0-9_-]{24,256}$/.test(input.api_key),'invalid local token');
  return Object.freeze({...input});
}
export const mock=connection({base_url:'http://127.0.0.1:19000/v1',api_key:'offline_test_token_000000000000',model,side:model});
export const inventory={data:[{id:model,max_model_len:24576}]};
const contentText=v=>typeof v==='string'?v:Array.isArray(v)&&v.length===1?v[0]?.text:null;
const writer=model, writerProvider=providerName;
export function role(body) {
  // All roles share one model. Validate the short memory envelope separately.
  if(body.model===writer && body.max_tokens===200){
    assert(body.stream===false && body.temperature===0.8 && body.usage?.include===true);
    assert.deepEqual(body.provider,{order:[provider],allow_fallbacks:false});
    assert(!body.tools && !body.tool_choice && !body.response_format && !body.reasoning);
    assert(body.max_tokens===200 && body.chat_template_kwargs?.enable_thinking===false);
    assert.deepEqual(body.messages.map(m=>m.role),['system','user']);
    assert(contentText(body.messages[0].content).startsWith('Write one complete sentence in second person (you), under 180 characters.'));
    assert(contentText(body.messages[1].content).startsWith("The player's ages during this period: "));
    return 'summary';
  }
  assert(body.model===model && Array.isArray(body.messages) && body.messages.length>=2);
  assert(body.stream===false && body.temperature===0.8 && body.usage?.include===true);
  assert.deepEqual(body.provider,{order:[provider],allow_fallbacks:false});
  assert(body.messages[0].role==='system');
  const system=contentText(body.messages[0].content);
  if(body.tools!==undefined){
    assert(validSystem(system,hash,systemHash));
    assert(Array.isArray(body.tools) && body.tools.length>0 && body.tool_choice==='required');
    assert(body.parallel_tool_calls===false && body.max_tokens===400 && !body.response_format);
    assert(body.reasoning?.effort==='none' && !body.chat_template_kwargs);
    assert(['user','tool'].includes(body.messages.at(-1)?.role),'no fallback or reminder turn');
    return 'decision';
  }
  assert(!body.tool_choice);
  if(body.response_format){
    assert(validSystem(system,hash,systemHash) && body.max_tokens===1900 && !body.chat_template_kwargs);
    assert.deepEqual(body.response_format,{type:'json_object'});
    assert.deepEqual(body.reasoning,{max_tokens:1400});
    return 'think';
  }
  assert(!body.reasoning && body.chat_template_kwargs?.enable_thinking===false);
  assert.fail('Summary writer missing');
}
export function invalidChoice(data,body,trace) {
  const ch=data.choices?.[0], m=ch?.message;
  if(!Array.isArray(data.choices)||data.choices.length!==1 || m?.role!=='assistant' || m.refusal ||
    !['stop','tool_calls'].includes(ch.finish_reason) || (m.content!=null && typeof m.content!=='string'))return 'envelope';
  if(!Array.isArray(m.tool_calls) || m.tool_calls.length!==1)return 'callCount';
  if(m.tool_calls[0]?.type!=='function')return 'wrongTool';
  const parsed=trace.parseTraceReply(m.content??'',m.tool_calls);
  if(!parsed.ok || parsed.extra)return 'unreadable';
  const names=body.tools.map(x=>x.function.name);
  if(!names.includes(parsed.call.name))return 'wrongTool';
  const applied=trace.traceAction(parsed.call,names);
  if(!('action' in applied)){
    // The game now rejects harmful clipping. Deliver its own exact limit notice to
    // the player. A malformed transport still fails all envelope checks above.
    const n=parsed.call.name;
    if(n==='remember'&&applied.error.startsWith('your note was too long ('))return 'fieldLimit';
    const f={go:'target',use:'target',drop:'target',eat:'target',give:'person',use_on_person:'person',pick_up_baby:'person',recall:'topic',say:'text'}[n];
    if(f&&applied.error.startsWith('the '+n+' '+f+' was too long ('))return 'fieldLimit';
    return 'badArguments';
  }
  return null;
}
export function counter(calls,onStop) {
  const window=[];
  return issue=>{
    calls.decisionReplies++;
    window.push(Number(Boolean(issue)));
    if(window.length>100)window.shift();
    if(issue){
      calls.noAcceptedTool++;
      calls.reasons[issue]=(calls.reasons[issue]??0)+1;
      calls.consecutive++;
    } else calls.consecutive=0;
    calls.invalidLast100=window.reduce((a,b)=>a+b,0);
    if(calls.consecutive>=3||calls.invalidLast100>=5)onStop('unusable-tools');
  };
}
export function fixture(kind,count,body) {
  const tool=count===3 && body.tools?.some(t=>t.function.name==='think')?'think':count===1?'look':'wait';
  const args=tool==='wait'?'{"turns":1}':'{}';
  const message=kind==='decision'?{role:'assistant',content:null,tool_calls:[
    {id:'call_'+count.toString(16).padStart(23,'0'),type:'function',function:{name:tool,arguments:args}}]}:{
    role:'assistant',content:kind==='think'?JSON.stringify({thought:'The path is clear.',goal:'Look around.'}):'You looked around.'};
  if(kind==='think')message.reasoning='fixture-capture-opaque';
  return {model:kind==='summary'?writer:model,provider:kind==='summary'?writerProvider:providerName,choices:[{index:0,message,finish_reason:kind==='decision'?'tool_calls':'stop'}],
    usage:{prompt_tokens:320,completion_tokens:30,cost:0,...(kind==='think'?{completion_tokens_details:{reasoning_tokens:4}}:{})}};
}
function unusable(data) {
  // Preserve billed usage and deliberately deliver an empty failed turn. This suppresses native
  // text fallback and prevents an extra model request for an unusable or multiple-tool response.
  return {model:data.model,provider:data.provider,usage:data.usage,
    choices:[{index:0,finish_reason:data.choices?.[0]?.finish_reason??null,message:{role:'assistant',content:''}}]};
}
export function install(route,isMock,onStop,signal,trace,resolveLife,observeMock,priorCost=0) {
  assert.equal(typeof resolveLife,'function');
  connection(route);
  assert(!observeMock || isMock);
  assert(Number.isFinite(priorCost)&&priorCost>=0&&priorCost<limit);
  if(isMock)assert.equal(route,mock);
  const send=globalThis.fetch;
  const calls={decision:0,think:0,summary:0,decisionReplies:0,noAcceptedTool:0,reasons:{},consecutive:0,
    lengthNotices:0,thinkCaptured:0,thinkReasoningTokens:0,thinkIncomplete:0,invalidLast100:0,httpErrors:0,reportedCostUsd:0,missingCost:0};
  const account=counter(calls,onStop);
  const fail=code=>{onStop(code);throw Error('Local pilot request blocked');};
  const base=route.base_url;
  globalThis.fetch=async function(url,options={}) {
    if(signal.aborted)throw Error('Stopped');
    const endpoint=String(url),method=options.method||'GET';
    if(endpoint===base.slice(0,-3)+'/version' && method==='GET')return new Response('Unavailable',{status:404});
    const models=endpoint===base+'/models' && method==='GET';
    if(!models && !(endpoint===base+'/chat/completions' && method==='POST'))return fail('endpoint-mismatch');
    if(new Headers(options.headers).get('authorization')!=='Bearer '+route.api_key)return fail('auth-mismatch');
    let kind,body,privateLife;
    if(!models){
      try {
        assert(!options.body.includes(route.api_key));
        body=JSON.parse(options.body);
        const streaming=body.stream===true;
        if(streaming)assert.deepEqual(body.stream_options,{include_usage:true});
        else assert(!body.stream && !body.stream_options);
        delete body.stream_options;
        body.stream=false;
        kind=role(body);
        assert.equal(streaming,kind==='think');
      }catch{return fail('wire-mismatch');}
      try {
        const headers=new Headers(options.headers);
        assert(!headers.has('x-ohol-life'));
        privateLife=resolveLife(headers.get('x-ohol-life-id'),kind);
        assert(typeof privateLife==='string' && privateLife.length>0);
      }catch{return fail('genome-mismatch');}
      calls[kind]++;
      if(observeMock)observeMock(kind,body);
    }
    let data;
    if(isMock)data=models?inventory:fixture(kind,calls[kind],body);
    else {
      const req={method,redirect:'error',signal:options.signal?AbortSignal.any([signal,options.signal]):signal,
        headers:{authorization:'Bearer '+route.api_key,...(models?{}:{'content-type':'application/json','X-OHOL-Life':privateLife})}};
      if(!models)req.body=JSON.stringify(body);
      const res=await send(endpoint,req);
      if(!res.ok){
        calls.httpErrors++;
        const status=res.status;
        // These statuses are for one private writer only. A 429 also prevents
        // automatic framework retries before the next eligible game decision.
        if(kind==='summary' && status===429){
          const seconds=Number(res.headers.get('retry-after'));
          const wait=Number.isInteger(seconds)&&seconds>=5&&seconds<=900?seconds:30;
          return Response.json({error:{message:'writer deferred'}},{status,headers:{'Retry-After':String(wait)}});
        }
        if(kind==='summary' && status===422 && res.headers.get('x-ohol-writer')==='rejected'){
          return Response.json({error:{message:'writer input rejected'}},{status});
        }
        if(status===400||status===413){
          const text=await res.text();
          if(/context length|context window|too many tokens|maximum.*tokens|too long/i.test(text)){
            return Response.json({error:{message:'context length exceeded'}},{status});
          }
        }
        // A non-context refusal must never trigger a second call with tool_choice=auto.
        if(status>=400 && status<500 && status!==408 && status!==429)onStop(status===402?'budget-stop':'request-refused');
        return Response.json({error:{message:'local route unavailable'}},{status});
      }
      try {data=await res.json();}catch{return fail('protocol-error');}
    }
    if(models){
      if(data?.data?.length!==1||data.data[0]?.id!==model||data.data[0]?.max_model_len!==24576)return fail('inventory-mismatch');
      return Response.json(inventory);
    }
    if(data?.model!==(kind==='summary'?writer:model) || data.provider!==(kind==='summary'?writerProvider:providerName))return fail('route-mismatch');
    if(Number.isFinite(data.usage?.cost) && data.usage.cost>=0)calls.reportedCostUsd+=data.usage.cost;
    else {calls.missingCost++;return fail('missing-cost');}
    if(kind==='decision'){
      let issue;
      try{issue=invalidChoice(data,body,trace);}catch{issue='unreadable';}
      if(issue==='fieldLimit'){calls.lengthNotices++;issue=null;}
      account(issue);
      if(issue)data=unusable(data);
    }
    if(priorCost+calls.reportedCostUsd>=limit)onStop('budget-stop');
    const choice=data.choices?.[0], m=choice?.message;
    const tokens=Number(data.usage?.completion_tokens_details?.reasoning_tokens??0);
    const details=Array.isArray(m?.reasoning_details)?m.reasoning_details:[];
    const captured=[m?.reasoning,m?.reasoning_content,...details.filter(v=>v?.type==='reasoning.text').map(v=>v.text)].some(s=>typeof s==='string'&&s.trim());
    if(kind==='think'){
      if(data.choices?.length!==1||m?.role!=='assistant'||m.refusal||m.tool_calls?.length||m.function_call||
        !['stop','length'].includes(choice.finish_reason)||!Number.isSafeInteger(tokens)||tokens<0)return fail('invalid-think-envelope');
      // A billed reasoning token does not guarantee a text fragment. Leave absent
      // fields absent. The game validates the visible conclusion for this player.
      if(m.content!=null&&typeof m.content!=='string')return fail('invalid-think-envelope');
      if(choice.finish_reason!=='stop')calls.thinkIncomplete++;
      if(captured)calls.thinkCaptured++;
      calls.thinkReasoningTokens+=tokens;
      // The local game consumes SSE. Send the completed reply without fabricating
      // reasoning, elapsed time, partial chunks or usage and never echo it in status.
      const delta={...m};
      if(!delta.reasoning?.trim()&&typeof delta.reasoning_content==='string')delta.reasoning=delta.reasoning_content;
      const chunk={model:data.model,provider:data.provider,usage:data.usage,choices:[{index:0,finish_reason:choice.finish_reason,delta}]};
      return new Response('data: '+JSON.stringify(chunk)+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
    }
    if(captured||details.length||tokens>0)return fail('unexpected-reasoning');
    return Response.json(data);
  };
  return calls;
}
