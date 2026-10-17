import { config } from "./config.ts";
import { GameData } from "./game/gameData.ts";
import { EventLog } from "./events.ts";
import { Population } from "./population.ts";
import { startApi } from "./api.ts";
import { Narrator } from "./narrator.ts";

if (!config.llmApiKey) {
  console.error("No LLM key: set OPENROUTER_API_KEY (or LLM_API_KEY)");
  process.exit(1);
}

const gd = new GameData();
const log = new EventLog(config.logDir, config.runId);
console.log(`logs -> ${log.dir}`);
const pop = new Population(config, gd, log);
startApi(config.port, pop, log, gd, config.controlToken);
if (config.autostart) void pop.start();
else console.log("AUTOSTART=0: idle until POST /api/start?token=...");
if (config.narratorIntervalMs > 0) new Narrator(pop, log, pop.llm, config.narratorIntervalMs, config.narratorModel).start();

const shutdown = () => {
  log.emitEvent("system", { text: "run stopping" });
  pop.stop();
  setTimeout(() => process.exit(0), 300);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
