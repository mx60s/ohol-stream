import { createInterface } from "node:readline";
import { Llm } from "../../../agents/src/agent/llm.ts";
import { config } from "../../../agents/src/config.ts";
import { Camera, names, type Settings } from "./engine.mts";
import { JevClient, type DecisionsClient } from "../../../agents/src/jev.ts";

// Explicit opt-in offline client. No HTTP, including when credentials exist.
// Pick the first suggested subject and approve eligible cutaways.
const offline: DecisionsClient = {
  overBudget: false,
  async decide(req) {
    const q = req.questions.focus;
    const ids = q?.type === "choice" ? Object.keys(q.criteria) : [];
    const answers = ids.length
      ? {
          focus: {
            type: "choice",
            choice: ids[0],
            probabilities: Object.fromEntries(ids.map((id, i) => [id, i === 0 ? 1 : 0])),
          },
          switch: { type: "noul", noul: 0 },
        }
      : { cutaway: { type: "noul", noul: 1 } };
    return { answers, usage: { costUsd: 0, inputTokens: 0, outputTokens: 0 }, model: req.model, latencyMs: 0 };
  },
};
if (process.argv[2] === "--catalog") {
  console.log(JSON.stringify(names));
  process.exitCode = 0;
} else {
  const settings: Settings = JSON.parse(process.argv[2]);
  const mock = process.argv[3] === "--mock";
  const key = process.env.OPENROUTER_API_KEY?.trim();
  if (settings.director === "jev" && !mock && !key) throw Error("Jev requires OPENROUTER_API_KEY");
  if (!["jev", "heuristic"].includes(settings.director)) throw Error("Unknown director");
  const client = settings.director === "heuristic" ? null : mock ? offline : new JevClient({ apiKey: key! });
  const narrate = settings.narratorIntervalMs > 0 && !mock;
  if (narrate && !key) throw Error("Narration requires OPENROUTER_API_KEY");
  const camera = new Camera(settings, client, mock, narrate ? new Llm(config) : undefined);
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    try {
      const { frame } = JSON.parse(line);
      if (!mock && Math.abs(Date.now() - frame.now) > 45000) {
        process.stdout.write('{"ok":false,"error":"stale_frame"}\n');
        continue;
      }
      const out = await camera.step(frame);
      process.stdout.write(JSON.stringify(out) + "\n");
    } catch {
      process.stdout.write('{"ok":false,"error":"invalid_frame"}\n');
    }
  }
}
