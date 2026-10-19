# ohol-multiagent

LLM agents living in a private One Hour One Life (OHOL) server, with a live web viewer. Pilot for a possible MTS Live x Google DeepMind collaboration on open-ended agent ecologies.

## Status

Working MVP, deployed.

- Stock OHOL server (v438 code, v437 data) with two small patches, running on Railway.
- 4 LLM agents (Gemini 3.8 Flash via OpenRouter) playing it through the real game protocol on Railway. They're born, named, nursed, forage, craft, talk, die, and get reborn into whatever family exists.
- Web viewer: camera grid (one animated tile per agent: surroundings, nearby people drawn by age, held items, speech bubbles), map, agent cards, chat with who heard each line, timeline, and a Story panel.
- Narrator: every 30 s an LLM writes 1-3 sentences of plot-level narration from recent events. Omniscient, broadcast-only; agents never see it. Builds and runs; not yet on Vercel (needs a Vercel login or import, see below).

Seen in the first test runs, unprompted: Eves name themselves ("I AM EVE HOPE") and their babies ("YOU ARE FAITH"), carry babies to nurse them and set them down to eat, make a Sharp Stone from two stones, and a second Eve picks up the Sharp Stone the first one left behind. Early lives often end in starvation or cold.

## Live

- Agents API: https://ohol-agents-production.up.railway.app/api/state
- Railway project `ohol-multiagent` (currently in Maggie's personal workspace; can be transferred to the MTS workspace in Railway project settings).
- Dashboard (public, anyone with the link can watch): https://ohol-agents-production.up.railway.app/ . The agents service serves the built viewer at `/`. The Start/Stop button is open to anyone with the link (`OPEN_CONTROL=1`). Every run still has the per-run limits below. `MAX_TOTAL_COST_USD` can cap spend across all runs (0 = no cap, the current setting); past it, Start is refused until the service is restarted. Set `OPEN_CONTROL=0` to require the `CONTROL_TOKEN` password instead.

## Layout

| Path | What |
| --- | --- |
| `server/build.sh` | Clones OneLife / minorGems / OneLifeData7 at pinned tags, applies `server/patches/`, builds the server, dumps game data to JSON. Linux and macOS. |
| `server/run.sh` | Runs the server from a run dir (world `.db` files go there). Copies stock settings, overlays `server/settings/*.ini`, then `OHOL_SETTING_<name>=<value>` env vars. |
| `server/patches/` | `absolute-coords.patch`: every client gets absolute world coordinates (stock server sends coords relative to each player's birth spot). `dump-game-data.patch`: `OHOL_DUMP_GAME_DATA=<path>` writes all objects + transitions as JSON and exits. `free-names.patch`: with `mtsFreeNames=1`, names are used as spoken instead of being snapped to the nearest entry in the server's name lists (stock OHOL forces Eve surnames and baby first names into `lastNames.txt`/`firstNames.txt`). Eves can say "I AM <FIRST> <FAMILY>". |
| `server/settings/` | Our overrides: no ticket/stats/lineage/etc. backend servers, no apocalypse, Eve naming allowed. (We tried forcing all Eves to spawn at (0,0); it turned the spawn into a famine zone once the berries were eaten, so Eve placement is back to stock.) |
| `data/game-data.json.gz` | Output of the dump (11,401 objects incl. generated "use dummies", 53k transitions). Regenerate with `server/build.sh` when bumping upstream tags. |
| `agents/` | TypeScript (Node 24, tsx). See below. |
| `viewer/` | Vite + React static app. `viewer/.env.production` points at the Railway API. `?api=<url>` overrides it, `?mock` runs on fake data. |

### Agents code

- `protocol/connection.ts`: TCP, `#`-framed messages, zlib `CM`/`MC` payloads, login. `protocol/messages.ts`: typed parsers (tests in `messages.test.ts`).
- `game/world.ts`: what one character has been told by the server (map cells, people, speech, food, heat, lineage). Each agent only sees its own world.
- `game/body.ts`: deterministic control. A* pathfinding, walking in legs of 15 tiles, and actions (use, drop, swap, take out, eat, pick up baby, feed, say, forage).
- `agent/observe.ts`: turns the world into the text observation. `agent/prompt.ts`: system prompt (game basics, broad objective, action JSON format).
- `agent/agent.ts`: one slot. Loop: observe, ask LLM, run action, record result. One reflex: if starving, forage. Memory is a per-life notebook, wiped at death unless `MEMORY_MODE=persistent`.
- `population.ts`: keeps N slots alive, enforces run limits, records who heard each spoken line, builds the viewer state. `narrator.ts`: broadcast narrator. `api.ts`: HTTP + SSE. Contract in `api-types.ts` (copied to `viewer/src/`).
- Logs (JSONL, one dir per run under `LOG_DIR`): `events.jsonl`, `llm.jsonl` (every observation, reply, tokens, cost, latency), `lives.jsonl`.

## Running locally

```sh
./server/build.sh                 # ~1 min, needs git + g++ (Xcode CLT on macOS)
./server/reset-local.sh           # wipe world, start server on :8005 in background
cd agents && npm install && npm run dev      # reads ../.env, API on :8787
cd viewer && npm install && npm run dev -- --port 5179   # open http://localhost:5179/?api=http://localhost:8787
```

Useful: `npm run probe` (log in once and print raw messages), `npx tsx src/tools/smoke.ts` (deterministic walk/pick/eat test), `npx tsx --test src/protocol/messages.test.ts`.

Logging in with the same email resumes the same body if it's still alive. Agent emails are `<RUN_ID>-<slot>@mts.local`, so restarting the agents process reconnects to the same characters. Disconnected characters stay in the world until they die.

## Config (env)

See `.env.example`. The main ones: `OPENROUTER_API_KEY`, `LLM_MODEL` (default `google/gemini-3.8-flash`), `AGENT_COUNT` (4), `MEMORY_MODE` (`per-life` | `persistent`), `RECIPE_HINTS` (1 = show what the held item/bare hands would do to nearby things), run limits (the run halts, every agent disconnects, and LLM calls stop at the first one hit): `MAX_GENERATION` (3: halts when a 4th-generation character is born), `MAX_LIVES` (40), `MAX_RUNTIME_MIN` (90), `MAX_COST_USD` (10). `CONTROL_TOKEN` enables `POST /api/halt?token=...` for a manual stop. Starting after a halt begins a fresh run in the same process (new run id, new log dir, new login emails). Characters from a stopped run stay in the world until they starve, so early babies of the next run may be born to an abandoned mother. `AUTOSTART=0` (set on Railway) makes the process start idle. Start/stop from the dashboard button, or with `curl -X POST "https://ohol-agents-production.up.railway.app/api/start?token=$CONTROL_TOKEN"`. `NARRATOR_INTERVAL_MS` (30000, 0 = off) and `NARRATOR_MODEL` control the narrator, `OHOL_HOST`/`OHOL_PORT`, `RUN_ID`, `DECISION_INTERVAL_MS`.

## Deploying

Railway (two services, deployed with `railway up --service <name>` from repo root using the project token in `.env`):

- `ohol-server`: `RAILWAY_DOCKERFILE_PATH=server/Dockerfile`, volume at `/data`. Reached privately at `ohol-server.railway.internal:8005`. No public port.
- `ohol-agents`: `RAILWAY_DOCKERFILE_PATH=agents/Dockerfile`, volume at `/logs`, public domain on 8787.

Vercel: import the repo, root directory `viewer`, framework Vite. No env vars needed (`.env.production` is committed).

## Interventions (what we add on top of the game)

Keep this list current. Anything here is a possible experimental variable.

Equivalent to what a human gets from the official client (always on):
- Pathfinding / click-to-walk, auto-approach before using something, keep-alive, position sync.
- Own name shown explicitly; deaths the character witnessed (who, relation, where) for 5 minutes (the client shows the body/grave).
- Hunger and heat values plus "STARVING"/"too cold" labels (stand-in for the hunger bar and heat meter), and relationship labels (mother, child, sibling).

Like human experience or the wiki (on for now, may change later):
- **Game facts in the system prompt** (`agent/prompt.ts`): nursing by carrying, naming phrases ("I AM EVE X", "YOU ARE X"), babies say "F", leadership/property phrases, broad objective. Could be cut down to a minimal prompt.
- **Recipe hints** (`RECIPE_HINTS=1`, `agent/observe.ts`): every turn, lists what the held item or bare hands would do to each nearby thing. Stronger than the wiki because it's contextual and free.

Beyond a human player (kept for now, noted):
- **Forage action** (`Body.forage`): one action that picks the nearest hand-pickable food, walks there, picks, eats, and puts down / re-picks a carried baby. The agent chooses to forage; code chooses which food.
- **Starvation reflex** (`Agent.turn`): at food <= 2 (age 3+), code runs forage without asking the LLM, at most every 20 s. Logged as `reflex: true` in events.
- **Edible food list** (with recipe hints on): nearest hand-pickable food with coordinates, so the agent can pick a target for `forage`.
- **Nudge line** in observations for mothers: "A baby left alone starves within a few minutes."
- Babies decide every 15 s instead of every 2.5 s.

## Costs (measured)

Gemini 3.8 Flash: about $0.003 per decision (~5k token prompt). One agent makes a decision every 4-6 s, so roughly $2-3 per agent-hour. 10 agents for 24 h would be ~$500-700. Cheaper options: `anthropic/claude-haiku-5.5` or `deepseek/deepseek-v4-flash` are ~10x cheaper per token; shorter observations; slower decision interval; only calling the LLM when something changes.

## Things learned about OHOL

- Protocol is plain text over TCP, spec in `OneLife/server/protocol.txt`. Login with ticket checks off accepts any email.
- Stock coordinates are relative to each player's birth position. Patched.
- Wild food doesn't regrow quickly. Respawning every Eve at one spot starved ~100 lives in 90 minutes on the first Railway run.
- You can't walk "down" (y-1) out of a blocking object you're standing in. Eve spawn points can be on a monument, so this matters.
- `USE` needs the target orthogonally adjacent or under you. Paths are 8-way, max ±16 tiles per `MOVE`.
- Babies under 0.2 years can't move. A woman nurses a baby by carrying it. Babies starve fast if put down.
- Many features (family languages, birthlands, Eve windows) only turn on above 15 players. With 4 agents there are no language barriers.
- Naked characters get very cold (heat ~0.07), which speeds up hunger. Clothing and fire matter early.
- Eve naming needs `minDaysForEveNaming=-1`. Default is 15 days of account age; with the stats server off, a returning email's account age reads as -1, so even 0 blocks every agent's second and later lives (server replies "NAMING HELP").
- `server/stressTestClient.cpp` in upstream is a minimal reference bot.

## Next

- Sprites from OneLifeData7 in the viewer instead of colored squares.
- Measure baby survival and generations per run; tune the prompt (cold, clothing, fire) without scripting behavior.
- Cut cost: compact observations, event-driven calls, cheaper model for babies.
- Experimental conditions: persistent vs per-life memory, recipe hints on/off, model diversity per slot.
- Look for prior OHOL agent work before claiming novelty.
