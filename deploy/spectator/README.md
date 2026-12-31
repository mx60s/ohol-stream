# Spectator

Run `./ohol stream NAME` from the repository root. Open [the browser source](http://127.0.0.1:8790/stream.html) in OBS at 1920 × 1080 or use the [overview](http://127.0.0.1:8790/index.html). The command prints the actual URLs if the port differs. Ctrl-C closes only this viewer and camera. A stopped run displays its last position without making model calls.

## Setup

Use Node 24 and Python 3.12. The root setup provides the Python environment. Install the viewer once with `npm --prefix viewer ci` and generate its art with `npm --prefix viewer run assets`. The generated PNGs and object index must match [the recorded digest](../../viewer/art.sha256). They use OneLifeData7 at the [server data revision](../../server/sources.env). Each stream builds into a fresh temporary directory and serves only that build and the read-only API.

## Before running the game

Set the [stream options](../../experiments/defaults.json) on the experiment. The viewer reads the saved `resolved.json` for that run.

| Setting | Effect |
| --- | --- |
| `enabled`, `port` | Enable the separate stream command and select its loopback port. |
| `director`, `jevModel` | Use the shared TypeScript director in `jev` or `heuristic` mode. |
| `intervalMs`, `minDwellMs`, `maxDwellMs` | Reconsider a shot every 10 seconds after at least 30 seconds. Jev rotates families by four minutes. |
| `deathHoldMs`, `cutawayMs`, `cutawayP` | Stay with a death for eight seconds and allow ten-second cutaways at a 0.70 threshold. |
| `narratorIntervalMs`, `narratorModel` | Zero disables narration. For example, 90000 requests an occasional caption for the ticker, independently of camera selection. |

Jev and narration use `OPENROUTER_API_KEY` and can incur charges while the feed has viewers. Their spending is separate from the player budget. For a free camera choose `heuristic` and leave narration off. Mock experiments force those settings and show a MOCK label.

## Data flow

1. [source.py](source.py) checks the run identity, reads completed observations and filters actions, speech, food and inventions. [terrain.py](terrain.py) accumulates terrain from actual sightings.
2. [engine.mts](engine/engine.mts) passes public events to the existing [Director](../../agents/src/director.ts) and optional [Narrator](../../agents/src/narrator.ts). One decision serves all viewers. The first living person fills the frame while the camera starts.
3. [routes.py](routes.py) serves public fields. [selection.py](selection.py) checks life IDs, cutaways and death holds, including immediate reuse of an agent slot. A browser pin affects only its viewer.
4. `logs/stream.jsonl` records the selected focus, frame, latest caption and cumulative usage. To estimate stream spend, take the last `meta.costUsd` and `meta.narratorCostUsd` for each `session`, then sum across sessions. These are observed provider receipts. A final interrupted call may be absent.

For external hosting, point an HTTPS reverse proxy at this loopback port, forward site and API paths together, and disable response buffering for `/api/stream`. Keep run folders and game services private. The command creates no public endpoint or deployment.

## Offline tests

From the repository root with the Python environment prepared:

```sh
.venv/bin/python -B -m unittest discover -s deploy/spectator
OHOL_NO_DOTENV=1 NARRATOR_QUIET_HOURS='' node --experimental-transform-types --test deploy/spectator/engine/test.mts
npm --prefix viewer test
```

The December 31 public deployment is archived at Git tag `west89/s009`, including the Modal observer, worker, archive API and Pages viewer. [release.json](release.json) records the historical hashes. That deployment used its own West 89 resources and a fallback family rotation. Use the tag for comparison only. New streams use local data by default and never contact the old observer unless a viewer explicitly selects `?west=89`.
