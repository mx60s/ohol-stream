import { createInterface } from "node:readline";
import { Camera } from "./engine.mts";
import { JevClient, type DecisionsClient } from "./original/jev.ts";

// Explicit opt-in offline client. No HTTP, including when credentials exist.
// Pick the first suggested subject and approve eligible cutaways.
const offline: DecisionsClient = {
  overBudget:false,
  async decide(req) {
    const q=req.questions.focus;
    const ids = q?.type==="choice" ? Object.keys(q.criteria) : [];
    const answers = ids.length ? {
      focus:{type:"choice",choice:ids[0],probabilities:Object.fromEntries(ids.map((id,i)=>[id,i===0?1:0]))},
      switch:{type:"noul",noul:0}
    } : {cutaway:{type:"noul",noul:1}};
    return {answers,usage:{costUsd:0,inputTokens:0,outputTokens:0},model:req.model,latencyMs:0};
  }
};
const mock = process.argv.length===3 && process.argv[2]==="--mock";
if (!mock && (process.argv.length!==2 || !process.env.OPENROUTER_API_KEY?.trim())) {
  process.stderr.write("Expected --mock or an OpenRouter credential.\n");
  process.exit(2);
}
const camera = new Camera(mock ? offline : new JevClient({apiKey:process.env.OPENROUTER_API_KEY!}),mock);
for await (const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
  try {
    const {frame} = JSON.parse(line);
    if (!mock && Math.abs(Date.now()-frame.now)>45000) {
      process.stdout.write('{"ok":false,"error":"stale_frame"}\n');
      continue;
    }
    const out = await camera.step(frame);
    process.stdout.write(JSON.stringify(out)+"\n");
  } catch {
    process.stdout.write('{"ok":false,"error":"invalid_frame"}\n');
  }
}
