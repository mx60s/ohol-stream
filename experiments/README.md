# Experiment guide

## What to edit

| Question | Starting point |
| --- | --- |
| Which model, game rules, interventions or camera? | [defaults.json](defaults.json). Use a small JSON override file for a named treatment. |
| Which fixed switches and role instructions? | [runtime.json](runtime.json) and [roles.json](roles.json). Keep shared settings here. |
| How do settings reach the server and players? | [config.py](config.py) resolves one environment. [preview.mts](../agents/colony/preview.mts) runs the real prompt and settings code. |
| Where does a run start? | [cli.py](cli.py) → [launch.py](launch.py) → [play.mts](../agents/colony/play.mts) → [RunController](../agents/src/runs.ts). |
| What goes to the model? | [Player menu](../agents/src/agent/trace.ts), [memory](../agents/src/agent/memory.ts), [request formatter](../deploy/relay/prompts.py), [provider policy](../deploy/relay/openrouter.py). |
| Where do traits come from? | [Inheritance](../agents/src/traits.ts) and [assignment](../agents/src/lives.ts). The sibling `ohol-traits/steering` package projects traits onto the model. |
| Who controls the camera? | [Spectator](../deploy/spectator/README.md) reads the logs and runs the [director](../agents/src/director.ts). The game has no second camera. |

## Controls

`./ohol settings` lists every public field with its default and meaning. Filter by a group, such as `./ohol settings player`, or a nested field, such as `./ohol settings game.wildFoodSeconds`. Use `./ohol settings --run trial` for saved choices. Add `--json` to export a reusable configuration. This view shows requested values. Check `./ohol show trial` for the effective camera and other runtime adjustments.

Configuration applies in order from defaults, optional `--from`, `--config`, `--model` and repeated `--set field=value` flags. Values use JSON types. The launcher rejects unknown keys. Shell game settings and local dotenv files are excluded. A paid run always requires `--paid`, even when inheriting from another paid run.

| Change | Default and example |
| --- | --- |
| Player model | `--model vendor/model` changes decisions, reflection and summaries together. Set `reflectionModel` or `memoryModel` to override one. An empty string follows the main model. |
| Hosted routing | One provider with zero data retention, no fallback. Check `route.provider`, `route.providerName` and prompt/completion price ceilings in USD per million tokens. A new model must support the configured route and structured replies. |
| Game | Three fixed founders, 24 slots, early caps of 12 and 16. For fewer slots adjust `game.earlyCaps` too. Empty text disables the early caps. The map, admissions, flower names and thinking reminders have separate inputs from the run name. |
| Food and time | `game.foodIntervalScale`, `foodBonusSeconds`, `objectTimerMultiplier`, `emberSeconds` and five `wildFoodSeconds` values. [Food rules](../agents/colony/food.mjs) check the client and server transition banks. |
| Player | Community, home base, founder/parent roles, edible labels and loop recovery are on. Memory uses five-year periods and reflection runs in the background. Set `player.clothing=true` for the [successor menu and searches](../deploy/west89/clothing-release.json). Session 009 used the original menu. |
| Personality | Seed, founder profile order, noise, inheritance and mutation are recorded. Hosted play uses gain 0. [qwen.json](qwen.json) selects a self-hosted model with gain 0.5. |
| Stream | Jev every 10 seconds, 30-second minimum shot, four-minute maximum and eight-second death hold. Set `stream.director=heuristic` for a free camera. Set `stream.narratorIntervalMs=90000` to enable occasional captions. |
| Run length | Rehearsals use one checkpoint by default. `--rounds 100` runs ten at the default interval. The duration is a wall-clock limit. The 384 GiB threshold can prune rotated logs older than 24 hours. A fresh session is shorter, and checkpoints and world data are separate. The launcher stops near 2 GiB of free disk. |

## Paired Qwen runs

Place both repositories side by side. Follow the worker setup in `ohol-traits/README.md`. Set `OHOL_STEERING_URL` and `OHOL_STEERING_API_KEY` privately for real inference. Rehearse both arms first.

```sh
./ohol run q-control --config experiments/qwen.json --set personality.gain=0
./ohol plan q-treatment --from q-control --set personality.gain=0.5
./ohol run q-treatment --from q-control --set personality.gain=0.5
./ohol diff q-control q-treatment
```

Mocks exercise the game and request shape with scripted replies. The real worker verifies its profile and receipts and steers decisions and reflection. Memory summaries stay unsteered. Keep the same GPU revision and stop the separately billed worker when finished.

## Inspect a run

`./ohol list` shows the run name, mode, Git revision, plan hash, model, stop reason and last saved round. `./ohol show NAME --args` shows the actual argument vector after shell parsing, the JSON override path, its SHA-256 and contents, and whether the previous settings were inherited. Credentials belong in environment variables, never in arguments. Older records still support `./ohol settings --run NAME` even if no launch arguments were captured.

A checkpoint contains the plan and launch arguments under `checkpoint/` alongside the game state. Identical contents share storage under `checkpoints/.objects/`. Preserve the entire checkpoint directory. The last completed checkpoint can precede the stop round. No checkpoint exists if the game ends before the first interval. A new run uses the current checkout. `--from` does not restore the old code, world, paid mode or rehearsal length.

`./ohol show NAME` prints the verified record. `./ohol plan NAME --json` prints a proposed record. Comparisons accept run names or paths to saved `resolved.json` files. `--full` on `diff` shows unabridged prompt changes. A different run name changes the plan checksum. The comparison ignores the name and process-local paths. A repeat fixes the inputs. Model sampling, timing and world outcomes can still diverge.

| Per-run path | Contents |
| --- | --- |
| `launch.json` | Launch time in UTC, arguments, config overlay and reference to the plan and comparison run. |
| `resolved.json`, `previous.json` | Code revisions and file hashes, native build, environment, effective rules, menu variants, reflection instructions, role suffixes, memory prompts and previous plan reference. |
| `catalog.json`, `logs/*/settings.json` | Verified food changes and runtime settings. |
| `logs/*/` | Life histories, actions, prompts, model replies, traits, positions and observed terrain. `logs/stream.jsonl` records camera sessions. |
| `receipts.jsonl` | Player request digests and accounting. An unconfirmed charge retains its reservation. |
| `status.json`, `final.json`, `relay-stop.json` | Current progress, last verified checkpoint, final state and any relay failure. |
| `checkpoints/` | Round snapshots. Archives include these and the logs. The disposable `catalog/` and mutable `world/` are excluded. |

Run `shasum -a 256 -c NAME.tar.gz.sha256` in the storage directory after copying an archive. A log archive supports analysis. It does not contain a running host or provide automatic world continuation. Keep a separate private backup of the full folder for world recovery.

## Checks

With the native build present, the first command runs two isolated mock games and compares founder traits, reminder schedules and request hashes.

```sh
.venv/bin/python -B -m unittest discover -s experiments
.venv/bin/python -B -m unittest discover -s deploy/relay
.venv/bin/python -B -m unittest discover -s deploy/spectator
npm --prefix agents run typecheck
OHOL_NO_DOTENV=1 npm --prefix agents test
npm --prefix viewer test
./ohol verify-west
```
