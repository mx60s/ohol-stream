import { config as c } from "../src/config.ts";
import { collectEffective } from "../src/runsettings.ts";
import { thinkPromptOptions, thinkSuffix } from "../src/agent/prompt.ts";
import { periodSystem } from "../src/agent/memory.ts";
import { traceSystem, traceTools } from "../src/agent/trace.ts";

const effective = await collectEffective({
  env: process.env, serverSettingsDir: "server/settings", contentDir: "server/contentSettings",
  mapSeed: process.env.MAP_SEED!
});
const system = traceSystem(c.traceThought, c.tracePrepareSupplies, c.traceHomeBase, c.traceTimedCrafts, c.traceRecipeOnly, c.traceCommunity);
const menu = (age: number, carried = false) => traceTools({ age, carried,
  thinkTurns: c.thinkTurn ? c.thinkTurns : null, thinkBackground: c.thinkBackground, thoughtArg: c.traceThought === "arg" });
const tools = menu(25);
const think = thinkPromptOptions(c);
const suffix = think ? thinkSuffix(think) : null;
const stages = { infant: menu(1), child: menu(3), carried: menu(3, true), olderChild: menu(5) };
const memory = [periodSystem(0), periodSystem(1)];
process.stdout.write(JSON.stringify({ effective, system, tools, stages, suffix, memory }));
