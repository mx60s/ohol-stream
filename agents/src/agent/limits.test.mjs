// Unit tests only. No game, model, credentials or service required.
import {test} from "node:test";
import assert from "node:assert/strict";
import {traceAction, traceTools, parseTraceReply, emptyTrace} from "./trace.ts";
import {resultText} from "./traceview.ts";
import {readThinkingResult} from "./thinkturn.ts";
import {Agent} from "./agent.ts";
import {Body} from "../game/body.ts";

const tools=traceTools({age:20,thinkTurns:3}).map(x=>x.function.name);
function call(name,args={},names=tools){
  const parsed=parseTraceReply("",[{function:{name,arguments:JSON.stringify(args)}}]);
  assert.equal(parsed.ok,true);
  return traceAction(parsed.call,names);
}
const cfg={traceFormat:true,thinkTurn:true,thinkTurns:3,turnClock:true,exclusiveActions:true,llmVisibleSideReplies:true,thinkRememberMax:0};
function fake(){
  const a=Object.create(Agent.prototype);
  Object.assign(a,{cfg,hooks:{},history:[],historyN:0,trace:emptyTrace(),traceNotices:[],mem:{add(){}},goal:"old",llm:{},ev(){},
    endThinking(job,outcome,text){this.outcome=outcome;this.report=text},
    applyThought(t){assert.equal(t,"")},
    runSteps(){assert.fail("a rejected input must not reach the game")},
    applyGoal(){assert.fail("a rejected conclusion must not change the goal")},
    applyRemember(){assert.fail("a rejected conclusion must not change memory")}});
  return a;
}
const reply=(thought,goal="goal")=>({text:JSON.stringify({thought,goal}),finishReason:"stop"});
const job=(thought,goal)=>({done:true,abort:new AbortController(),startActs:0,result:reply(thought,goal)});
test("Tool name fields at limit, over limit, and visible receipts without echoing text",async()=>{
  for(const [tool,field,limit] of [
    ["go","target",60],["use","target",60],["drop","target",60],["eat","target",60],
    ["give","person",60],["pick_up_baby","person",60],["recall","topic",60],["say","text",200]
  ]){
    const exact="X".repeat(limit);
    assert.ok(call(tool,{[field]:"  "+exact+"\n\t ".repeat(45)}).action);
    const {error,action}=call(tool,{[field]:exact+"Y"});
    assert.equal(action,undefined);
    assert.ok(error && !error.includes(exact));
    const a=fake();
    await a.applyTrace({kind:"reply",reply:{invalid:error}});
    assert.equal(a.trace.results.length,1);
    assert.equal(a.trace.results[0],resultText("(no valid action)",error));
    const text=a.trace.results[0];
    assert.ok(text.startsWith("Nothing happened:"));
    for (const part of [tool,field,String(limit+1),"Try "+tool+" again","at most "+limit])assert.ok(text.includes(part),text);
  }
});
test("Mixed targets, incidental args, tool availability, UTF-16 and normalization",()=>{
  const name="m".repeat(61);
  assert.ok(call("use",{target:name,x:1,y:2}).error);
  assert.ok(call("use",{target:"m".repeat(59)+"🌼"}).error.includes("61 UTF-16 units"));
  assert.ok(call("use",{target:"m".repeat(60)+"\u200C"}).action);
  assert.equal(call("give",{person:name},["look"]).error,'there is no tool called "give". Your tools: look');
  assert.deepEqual(call("look",{target:name}),{action:{type:"look"}});
  assert.deepEqual(call("recall",{target:name}),{action:{type:"recall"}});
  assert.deepEqual(call("recall"),{action:{type:"recall"}});
  assert.deepEqual(call("go",{target:"(3,4)"}),{action:{type:"go",x:3,y:4}});
  assert.deepEqual(call("drop"),{action:{type:"drop"}});
  assert.deepEqual(call("eat"),{action:{type:"eat"}});
  assert.equal(call("give",{person:"LILAC",text:name}).action.who,"LILAC");
});
test("Ordinary speech, infant cry and existing age receipts survive",()=>{
  const {action}=call("say",{text:"find me"});
  assert.equal(action.text,"find me");
  assert.equal(call("say",{text:"F"}).action.text,"F");
  const body=Object.create(Body.prototype);
  let sent=0;
  Object.assign(body,{world:{self:{id:1,held:{id:0}},currentAge(){return 1.5},leaders:new Map()},
    send(){sent++}});
  const receipt=body.say(action.text);
  assert.equal(sent,1);
  assert.ok(receipt.includes('said "FI" (cut off: at your age you can only say 2 letters)'));
  assert.ok(resultText("say",receipt,{action}).includes("You can say about 2 letters at a time at your age"));
});
test("Exclusive ordinary and thinking goals remain unlimited; visible one-line limit uses code points",()=>{
  const goal="m".repeat(648);
  assert.equal(call("set_goal",{text:goal}).action.text,goal);
  const accepted=readThinkingResult(reply("🌼".repeat(300),goal),cfg);
  assert.equal(accepted.ok,true);
  assert.equal(accepted.goal,goal);
  assert.equal(Array.from(accepted.thought).length,300);
  for(const thought of ["", "x\ny", null]){
    const result=readThinkingResult(reply(thought,goal),cfg);
    assert.equal(result.ok,false);assert.equal(result.overlongVisibleThought,undefined);
  }
});
test("Normal and interrupted rejections retain the single original receipt, no saved goal",()=>{
  for(const interrupted of [false,true]){
    const a=fake();
    const j=job("🌼".repeat(301),"new");
    if(interrupted)a.interruptThinking(j,"you heard a cry");
    else a.finishThinking(j,0);
    assert.equal(a.outcome,interrupted?"interrupted":"unreadable");
    assert.equal(a.goal,"old");
    assert.equal(a.trace.results.length,1);
    const s=a.trace.results[0];
    assert.ok(!s.includes("🌼")&&!s.includes("new"));
    for (const part of ['"thought"','301 characters','one line of at most 300 characters','Nothing was kept'])assert.ok(s.includes(part),s);
    if(interrupted)assert.ok(s.includes("you heard a cry"));
  }
});
test("Unfinished or incomplete replies do not trigger the new hint",()=>{
  const a=fake(),j=job("p".repeat(301));
  j.result.finishReason="length";a.interruptThinking(j,"cold");
  assert.equal(a.goal,"old");assert.equal(a.trace.results.length,1);
  assert.ok(!a.trace.results[0].includes("300 characters"));
  const no=readThinkingResult({...reply("p".repeat(301)),reasoningTokens:1},cfg);
  assert.equal(no.ok,false);assert.equal(no.overlongVisibleThought,undefined);
});
