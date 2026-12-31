import { test } from "node:test";
import assert from "node:assert/strict";
import { GameData } from "../game/gameData.ts";
import { search } from "../game/search.ts";
import { traceRig } from "./trace-rig.ts";
import { recallTopic } from "./traceview.ts";

test("writing topics find physical stationery, preserving the personal notebook", () => {
  const gd=new GameData();
  const { A,game }=traceRig({gd,decisions:[],players:[{ id:1,x:0,y:0,age:20,held:0,female:true }],over:{traceRecipeOnly:true,traceCraftingHelp:true,traceWorkingMemory:true}});
  const c=A.recallCtx(A.viewCtx(game.world));
  for(const topic of ["write","how do I write a note?", "writing","note","public notes","message","leave a message","how to write on paper"]) {
    const s=recallTopic(topic,c,20);
    assert.match(s,/Blank Paper with Charcoal/,topic+" "+s);
    assert.doesNotMatch(s,/White Rose|White Apron/);
  }
  assert.doesNotMatch(recallTopic("my notes",c,20),/Blank Paper with Charcoal/);
  for(const q of ["Written Paper","Paper with Charcoal Writing"]) {
    const s=search(gd,q);
    assert(s.kind==="steps");
    assert.match(s.steps.join("\n"),/Hold Blank Paper with Charcoal and use say/);
    assert.doesNotMatch(s.steps.join("\n"),/bare hands on Blank Paper with Charcoal/);
  }
});
