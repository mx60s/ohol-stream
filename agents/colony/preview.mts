import { config as c } from "../src/config.ts";
import { collectEffective } from "../src/runsettings.ts";
import { periodSystem } from "../src/agent/memory.ts";
import { traceSystem, traceTools } from "../src/agent/trace.ts";

const effective = await collectEffective({
  env: process.env, serverSettingsDir: "server/settings", contentDir: "server/contentSettings",
  mapSeed: process.env.MAP_SEED!
});
const system = traceSystem(c.traceThought, c.tracePrepareSupplies, c.traceHomeBase, c.traceTimedCrafts, c.traceRecipeOnly, c.traceCommunity);
const tools = traceTools({ age: 25, thinkTurns: c.thinkTurns, thinkBackground: c.thinkBackground });
const memory = [periodSystem(0), periodSystem(1)];
process.stdout.write(JSON.stringify({ effective, system, tools, memory }));
