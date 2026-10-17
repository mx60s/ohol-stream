# ohol-multiagent

LLM agents living in a private One Hour One Life (OHOL) server, with a live web viewer. Pilot for a possible MTS Live x Google DeepMind collaboration on open-ended agent ecologies.

Goal of the MVP: a private OHOL server running 24/7, a handful of LLM agents playing it through the real game protocol, being born, raising kids, and dying, with every observation, action, and chat line logged, and a public web page showing it live.

## Status

Nothing is built yet. This README describes the plan and what we know. It will be updated as parts land.

## Pieces

| Dir | What | Runs on |
| --- | --- | --- |
| `server/` | Dockerfile that builds the stock OHOL server (C++) plus game data, with our settings and a small patch. | Railway |
| `agents/` | TypeScript. Protocol client, world model, low-level skills (walk, pick up, eat), LLM decision loop, population manager, event log, HTTP/SSE API. | Railway |
| `viewer/` | Static web app. Map of the world, list of living agents, chat feed, event timeline. Reads from the agents API. | Vercel |

## Hosting

Vercel can't run the game server or the agents. Both are long-running processes holding open TCP connections. So:

- Railway: two services in one project.
  - `ohol-server`: built from `server/Dockerfile`. Needs a volume (the world is saved to disk as `.db` files). Port 8005 is TCP. Agents reach it over Railway private networking. A public TCP proxy is optional, only needed if we want to connect the real game client to look around.
  - `ohol-agents`: built from `agents/`. Needs a public HTTP domain for the viewer API and a volume for logs.
- Vercel: `viewer/`, with one env var pointing at the agents API URL.

## What's needed from you

1. A Railway project. Either a project token (`RAILWAY_TOKEN`) so I can deploy from the CLI, or link the GitHub repo in the Railway dashboard yourself.
2. An LLM API key. The code talks to any OpenAI-compatible endpoint. Default is OpenRouter (`OPENROUTER_API_KEY`), which lets us swap models (Gemini, Claude, etc.) with one env var.
3. A Vercel project linked to this repo, root directory `viewer/`.

## How OHOL works (the parts that matter here)

- Source is public domain: `jasonrohrer/OneLife` (server and client), `jasonrohrer/minorGems` (library), `jasonrohrer/OneLifeData7` (objects, recipes). The server builds with `./configure 1 && make` on Linux and `./configure 2 && make` on macOS. Only needs g++ and make.
- Protocol is plain text over TCP, messages end in `#`. Full spec is `OneLife/server/protocol.txt`. Some messages are zlib-compressed (`CM`, and map chunks `MC`).
- Login: server sends `SN` with a challenge, client sends `LOGIN client_tag email pw_hash key_hash 0#`. With ticket server checks off, any email works and hashes aren't checked. Client tag must start with `client_`; we use `client_mts_agent`.
- Actions are short commands: `MOVE`, `USE x y`, `DROP x y -1`, `SELF` (eat/clothe self), `BABY x y` (pick up baby), `UBABY` (feed/clothe another player), `REMV` (take from container), `SAY 0 0 text`, `KA` (keep-alive).
- One in-game year is 60 real seconds by default. Max life is 60 years, so one hour.
- New logins are born as a baby to a fertile woman if one exists, else as an Eve. Babies can't feed themselves. A mother has to pick the baby up to nurse it. If agent mothers ignore babies, babies die and the population collapses. This is the first thing to test.
- Speech is limited to (age + 1) characters. Babies can barely speak.
- Food drains every 4 to 20 seconds depending on age. A decision loop slower than about 10 seconds risks starving.

### Gotchas found so far

- Coordinates sent to each client are relative to that player's own birth position, so two agents describe the same tile with different numbers. Plan: patch the server so all players get absolute coordinates. That makes the shared map and agent-to-agent directions trivial.
- Many features only switch on above 15 active players: family languages, apocalypse, Eve placement windows, birthlands. With a small agent population, family language barriers won't happen unless we lower `minActivePlayersForLanguages`.
- Stock settings expect Jason Rohrer's backend services (ticket, stats, lineage, life token, fitness, arc servers). All of those get turned off in `server/settings/`.
- Map chunk binary format is defined in `server/map.cpp` / `server.cpp` (`getChunkMessage`). We decode it client-side.
- Object names and recipes come from `OneLifeData7/objects/*.txt` and `transitions/*.txt`. The agents load these to turn object IDs into names.
- The repo includes `server/stressTestClient.cpp`, a minimal bot. Useful reference for the login flow.

## Agent design (MVP)

- One process runs N agents, each with its own TCP connection and login email.
- Deterministic code handles: parsing, the local map, pathfinding, walking, keep-alive, and simple reflexes (eat when starving if holding food).
- The LLM gets a text observation every few seconds or on important events (someone spoke, hunger dropped, baby born) and returns one action as JSON: move to, use, pick up, drop, eat, pick up baby, feed someone, say something, plus a short private note to itself.
- The observation only contains what the character could see or know: nearby tiles and objects by name, nearby people and what they said, own hunger/heat/age/held item. No global map, no telepathy.
- Memory: a short rolling notebook per life. Wiped on death (default experimental condition). A persistent-memory condition can be added later as a flag.
- Recipe knowledge is a flag. Off: agents only see object names and learn by trying. On: they get hints for what the held item can be used on (roughly what human players get from the wiki).
- Population manager keeps N agents alive. When one dies, it logs in again and gets born into whatever family exists.
- Every observation, prompt, response, action, chat line, birth, and death goes to JSONL logs, one file per run.

## Cost estimate

Rough, to be measured. One decision per agent every ~6 s is ~600 calls per agent-hour. At ~3k input and ~200 output tokens per call with a Flash-class model, that's somewhere around $0.50 to $1 per agent-hour. 10 agents for 24 hours is roughly $100 to $250. Cheaper models or event-driven calls (only call the LLM when something changes) cut this a lot.

## Open questions

- Can a Flash-class model keep a baby alive? If not, add a nursing reflex or use a stronger model for mothers.
- How many agents before social dynamics get interesting, and before cost hurts.
- Whether to give agents the recipe wiki. Real players have it, but it removes discovery.
- How to render the map nicely. MVP uses colored tiles plus object names. Real sprites from OneLifeData7 later.
- Prior work check: existing OHOL bots and agent experiments, before claiming novelty.

## Local dev

To be filled in once the code exists. Plan: build the server natively on macOS (`./configure 2 && make`, confirmed working), run agents with `npm run dev`, run the viewer with `npm run dev` in `viewer/`.
