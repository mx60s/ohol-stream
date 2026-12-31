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

## Before a game

The launch rule is to ask about this session and show the rest. A terminal launch asks only for missing choices.

| Choice | Assumption |
| --- | --- |
| New record name | Ask if omitted. An existing name cannot be reused. |
| Fresh or saved world | `run` starts fresh, even with `--from`. `resume SOURCE NEW` uses the latest completed checkpoint unless you choose `--turn N`. |
| Inference | Scripted rehearsal unless you pass `--paid`. Resume requires the same mode as its parent. |
| Time | Ask for wall time. Enter accepts the displayed value. Use `off`, `90m`, `2h`, `1d` or whole seconds. Default off. |
| Player spending | Ask for USD on hosted paid games. Default off. Uncapped games can spend all available provider credit. Camera, narration, Modal storage and GPU rental are separate. Qwen does not meter GPU cost here. |
| Model, seeds, roles, traits, player tools, camera and checkpoints | Use the resolved settings and display changes. Launch the viewer separately with `./ohol stream NAME`. |
| Storage | Show the destinations. Automatically sync paid games when connected. Rehearsals stay local unless you add `--backup`. |
| Start | A terminal paid launch asks for a final yes after showing the plan. Enter cancels. |

Explicit limits in `--config` or `--set` skip their questions. `--from` suggests the inherited limits. `resume` starts a new session with both limits off. Limits never carry forward spent dollars or elapsed time. Entered values go into `launch.json` and the resolved plan.

`plan`, `resume --plan`, `--expect`, `--json` and non-interactive input skip all questions. Only a plan is a preview. A scripted `run --paid` can spend money immediately. To pin a script, preview it and pass that hash with identical settings, name and mode.

```sh
./ohol plan pilot --paid --set durationSeconds=5400 --set budgetUsd=5
./ohol run pilot --paid --set durationSeconds=5400 --set budgetUsd=5 --expect SHA256
```

## Controls

`./ohol settings` lists every public field with its default and meaning. Filter by a group, such as `./ohol settings player`, or a nested field, such as `./ohol settings game.wildFoodSeconds`. Use `./ohol settings --run trial` for saved choices. Add `--json` to export a reusable configuration. This view shows requested values. Check `./ohol show trial` for the effective camera and other runtime adjustments.

Configuration applies in order from defaults, optional `--from`, `--config`, `--model` and repeated `--set field=value` flags. Values use JSON types. The launcher rejects unknown keys. Use `./ohol settings --runtime` to see fixed switches and `./ohol settings --runtime --run trial` for the saved game environment. Change shared switches in Git. Native game mechanics, intervention logic, request deadlines and validation rules also live in code. Shell game settings and local dotenv files are excluded. A paid run always requires `--paid`, even when inheriting from another paid run.

| Change | Default and example |
| --- | --- |
| Player model | `--model vendor/model` changes decisions, reflection and summaries together. Set `reflectionModel` or `memoryModel` to override one. An empty string follows the main model. |
| Hosted routing | One provider with zero data retention, no fallback. Check `route.provider`, `route.providerName` and prompt/completion price ceilings in USD per million tokens. A new model must support the configured route and structured replies. |
| Game | Three fixed founders, 24 slots, early caps of 12 and 16. For fewer slots adjust `game.earlyCaps` too. Empty text disables the early caps. The map, admissions, flower names and thinking reminders have separate inputs from the run name. |
| Food and time | `game.foodIntervalScale`, `foodBonusSeconds`, `objectTimerMultiplier`, `emberSeconds` and five `wildFoodSeconds` values. [Food rules](../agents/colony/food.mjs) check the client and server transition banks. |
| Player | Community, home base, founder/parent roles, edible labels and loop recovery are on. Memory uses five-year periods and reflection runs in the background. New games use the [session 010 clothing menu and searches](../deploy/west89/clothing-release.json). |
| Personality | Seed, founder profile order, noise, inheritance and mutation are recorded. Hosted play uses gain 0. [qwen.json](qwen.json) selects a self-hosted model with gain 0.5. |
| Stream | Jev every 10 seconds, 30-second minimum shot, four-minute maximum and eight-second death hold. Set `stream.director=heuristic` for a free camera. Set `stream.narratorIntervalMs=90000` to enable occasional captions. |
| Run length | Rehearsals last ten turns by default. Use `--rounds 100` for 100 turns. With a custom save interval above one, rehearsals default to one interval and must end on a save. Both session limits use 0 for off. Extinction, provider credit, service or checkpoint failures and low disk space can still end play. The 384 GiB threshold applies only to eligible rotated logs older than 24 hours. The launcher stops near 2 GiB of free disk. |

### What a player sees

Food gets the suffix `(edible)` on the item itself. A fruit-bearing bush stays a bush. `TRACE_HUNGER_ASSIST` offers separate advice and `AUTO_FORAGE` is off.

Players can dress a small child with `use_on_person` in both menus. Clothing is on by default and adds garment and material searches, a worn-items list and two tools from age three when on the ground. `wear` puts on a held item and returns anything it replaces. `undress` takes an item into empty hands from the hat, tunic, either shoe, bottom or backpack slot. Use `--set player.clothing=false` for the session 009 menu. Inherited settings and checkpoint resumes keep the saved choice. The launcher explicitly sets both switches. A standalone TypeScript client without the switches defaults to clothing on and edible labels off.

Each player's active conversation counts completed turns. At 76 it drops the oldest 26 and carries forward a snapshot, active recipe and available year summaries. Token pressure can shorten it sooner. Private memories are per life and the research logs are separate. Loop recovery can clear a plan and force reflection. A third qualifying episode after two unsuccessful recoveries can end a life.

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
| `launch.json` | Launch time in UTC, arguments, answers, config overlay and reference to the plan and comparison run. |
| `resolved.json`, `previous.json` | Code revisions and file hashes, native build, environment, effective rules, menu variants, reflection instructions, role suffixes, memory prompts and previous plan reference. |
| `catalog.json`, `logs/*/settings.json` | Verified food changes and runtime settings. |
| `logs/*/` | Life histories, actions, prompts, model replies, traits, positions and observed terrain. `logs/stream.jsonl` records camera sessions. |
| `receipts.jsonl` | Player request digests and accounting. An unconfirmed charge retains its reservation. |
| `status.json`, `final.json`, `relay-stop.json` | Current progress, last verified checkpoint, final state and any relay failure. |
| `checkpoints/` | Round snapshots. Archives include these and the logs. The disposable `catalog/` and mutable `world/` are excluded. |

## Continue from a checkpoint

```sh
./ohol checkpoints trial
./ohol resume trial branch --turn 7 --rounds 3 --plan
./ohol resume trial branch --turn 7 --rounds 3
./ohol diff trial branch
```

Turn numbers refer to completed world turns, starting at 1. This example restores the end of turn 7 and plays turns 8, 9 and 10. To redo turn 7, select turn 6. To start over, use `run --from trial`. Omit `--turn` to select the latest save. The older spelling `--checkpoint` still works. A paid continuation needs `--paid` in place of `--rounds`.

The default save interval is one turn. Choosing a larger `game.checkpointRounds` on a new game reduces disk usage and leaves gaps in recovery. `--from` inherits the original cadence. A continuation uses the current default interval going forward, including when the source saved less often. A failed or unfinished turn has no usable save. Missing turns cannot be reconstructed from positions or model replies. The launcher refuses to substitute a nearby turn.

`./ohol checkpoints branch` shows the available ranges for each part of its history. A turn before the split comes from the parent. A later turn must come from the branch, even if the parent has a save with the same number. Restore the matching parent record if it is on another machine. A rollback leaves the original game and any running processes alone. A paid branch can run alongside a paid parent, with separate charges.

`--plan` checks the checkpoint data and roster offline. It never starts a game. Only `durationSeconds` and `budgetUsd` are adjustable on resume. The new plan records the source plan and checkpoint hashes. A code change requires reviewing `--plan` and supplying its `--expect` hash. Incompatible native builds, player prompts and game settings are rejected even with a reviewed hash.

The launcher checks the saved launch and plan, verifies each compressed object and restores into a new folder. It checks the world clock, players, memories and traits before play. `reconnected.json` records who came back and the server random epoch. An interrupted parent does not need a final report. A corrupt latest round fails explicitly. Choose an older intact round yourself.

The server advances its random epoch and consumes new ID numbers while reconnecting saved players. Existing identities persist. A pending action or model response may be interrupted. Future births and outcomes can diverge from uninterrupted play. For paired continuations use the same parent round. The new viewer gets fresh observations. Older exploration and full prior request history remain with the parent. Recovery requires launcher checkpoints with embedded `resolved.json` and `launch.json`. Legacy hosted saves use their own controller.

## Private storage

```sh
./ohol storage
./ohol storage --list
./ohol backup trial
./ohol restore trial --backup
```

`restore` requires an unused local name. It downloads a record without launching a game. Omit `--backup` to read the primary copy. Run `resume` on the restored record to play. `archive` still makes a local tarball. To check it, run `shasum -a 256 -c NAME.tar.gz.sha256` in the storage directory. Extract into a fresh storage directory and keep all checkpoint objects together.

The Modal connection lives in the chosen run directory's private `.modal.json`. For a new directory or computer, install and authenticate the Modal CLI and run `./ohol storage --enable PROFILE` against existing volumes. Defaults are environment `main`, `ohol-experiment-runs` and `ohol-experiment-backups`. Use `--environment`, `--runs` and `--backups` with `--enable` to specify others. Run this once per `OHOL_RUNS` directory. Switching directories without connecting storage gives local-only recording.

On a connected launch, both upload destinations must accept the initial record before the game starts. The first checkpoint triggers a background upload. Further uploads combine new turns and logs, waiting 30 seconds between batches. A failed upload retries, and a final sync runs at shutdown. A sudden host loss can leave the remote copies behind the last local save. Closing the viewer also syncs its log when connected to the same destinations. Use `./ohol list` for the last round copied to both volumes. Check `backup.json` for the detailed result. Retry with `./ohol backup NAME`. The legacy `BACKUP=off` switch controls an older in-game uploader. The launcher handles Modal independently.

Each volume holds compressed blocks and publishes a checksummed manifest last. Restore verifies the blocks and launch before exposing the directory. Old blocks can accumulate. Both copies share the same Modal workspace and access controls. The working files still live on the game host. Keep free space above the 2 GiB reserve. A checkpoint must fit the native archive reader's 1.5 GiB uncompressed and 8 MiB manifest limits. Per-run archives and both cloud copies contain private conversations and model replies. Keep them out of Git and off public sites.

## Checks

With the native build present, the first command compares two isolated rehearsals, continues one from its checkpoint and tests rejection of a corrupted save.

```sh
.venv/bin/python -B -m unittest discover -s experiments
.venv/bin/python -B -m unittest discover -s deploy/relay
.venv/bin/python -B -m unittest discover -s deploy/spectator
npm --prefix agents run typecheck
OHOL_NO_DOTENV=1 npm --prefix agents test
npm --prefix viewer test
./ohol verify-west
```
