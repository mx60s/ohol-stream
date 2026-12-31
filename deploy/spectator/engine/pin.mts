// Packaging only. Regenerate the exact runtime subset from the original viewer
// checkout. No model, game or server process is launched here.
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
const commit = "4131b6138f6b198f2e0249115ca54e210c75ec90";
const dir = fileURLToPath(new URL(".",import.meta.url));
const repo = fileURLToPath(new URL("../../../",import.meta.url));
const west = process.env.WEST89_ROOT;
if (!west) throw Error("Set WEST89_ROOT to the verified West 89 run directory.");
const frozen = pathToFileURL(west+"/incident89/handoff/app/client/frozen/agents/src/game/gameData.ts");
const hashes: Record<string,string> = {};
mkdirSync(dir+"original/agent", {recursive:true});
function pin(file:string, data:Buffer) {
  hashes[file] = createHash("sha256").update(data).digest("hex");
  writeFileSync(dir+file,data);
}
for (const file of ["director.ts","jev.ts","safety.ts","cues.ts","agent/naming.ts"]) {
  pin("original/"+file, execFileSync("git",["show",commit+":agents/src/"+file], {cwd:repo}));
}
// Mirror the live RunController's foodNames()/dangerRadius() callbacks.
process.env.OHOL_NO_DOTENV = "1";
process.env.OHOL_SETTING_mtsObjectTimerMultiplier = "2";
const {GameData} = await import(frozen.href);
const gd = new GameData(), danger:Record<string,string> = {}, food = new Set<string>();
for (const [id, name] of Object.entries(gd.allNames()) as [string,string][]) {
  if (gd.isFood(+id)) food.add(name.toLowerCase());
  if (gd.dangerRadius(+id)>0) danger[id] = name;
}
pin("objects.json",Buffer.from(JSON.stringify({food:[...food].sort(),danger})+"\n"));
writeFileSync(dir+"pins.json", JSON.stringify({commit, hashes},null,2)+"\n");
