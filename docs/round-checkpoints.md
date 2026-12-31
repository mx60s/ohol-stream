# Local round checkpoints

Use the launcher from `~/ohol-stream`. By default it saves every completed world turn with a verified living roster. A rollback always creates a new record.

```sh
./ohol checkpoints trial
./ohol resume trial branch --turn 7 --plan
./ohol resume trial branch --turn 7
```

The branch starts after turn 7. Omit `--turn` for the latest checkpoint. Add `--paid` to both resume commands for a paid source. A source that saved only some turns can resume only from those saves. See the [experiment guide](../experiments/README.md#continue-from-a-checkpoint) for launch choices, cloud recovery and code changes.

## What can be recovered

A checkpoint includes the native map and timers, the native player save, the paused game clock, the life and admissions records, the current character snapshots and personal memory files, including goals and open recipes. It also includes settings for the relevant log segments, current events and individual life logs. The full inference logs stay with the original run.

The restart has the same limits as a normal server save. An unfinished action or a model response still in flight can be interrupted. A new native process can take different random draws. A restored game can diverge immediately. Never treat later model requests as a deterministic replay.

The old logs alone cannot supply a missing checkpoint. Player positions and terrain edits support a partial reconstruction, but leave out some timers, animal motion and transient events.

## Low-level integration without the launcher

Build the native server with the checkpoint patch and use a separate writable local archive directory for each world. The process that launches the game must pass the option to both the native server and the agents. A launcher that filters its environment needs to forward the variables explicitly.

```sh
# Both processes
export OHOL_ROLLBACK=1
export TURN_CLOCK=1

# Agent process
export OHOL_CHECKPOINT_DIR=/absolute/private/path/to/checkpoints
export OHOL_CHECKPOINT_INTERVAL=1
```

The feature is intended for the continuous, turn-clock study configuration with the native player saves, round-end saves and birth-readiness report enabled. The time and roster in all three native files must agree. Each enabled server drains its buffered map writes before reporting a completed turn. The agent process reads the same native receipt before and after copying. It checks each live slot against the native player ID and the life registry. A partial capture is skipped.

The interval uses the coordinator's round number. A round without a completed action window can be absent. A skipped round does not advance to the next one automatically. Use the list of real checkpoints to select a branch point. Save time is synchronous while the simulation clock is paused.

## Inspect or extract an archive without starting the game

Use the same checkout and pinned game assets as the source pilot. Run these commands from `agents/` with Node 24 and the project dependencies installed. Substitute actual paths from the archive.

```sh
node --import tsx src/tools/rewind.ts list /private/archive/run-id
node --import tsx src/tools/rewind.ts check /private/archive/run-id/round-00001200
node --import tsx src/tools/rewind.ts restore /private/archive/run-id/round-00001200 /private/new-branch
```

The final command verifies the stored bytes, refuses an existing destination, creates writable copies under `world/` and `logs/`, rebases the event directory in the copy and moves the previous clock report to `checkpoint/`. The extracted copy is inactive. It does not contact a provider or start a billable session.

Use a new archive root for a diverging branch to avoid round-number collisions. Keep the logical run ID for player logins and keep the branch's logs separate. Resume with the same map seed, game data, server settings and model configuration, and with `NEW_RUN=0`, `RESUME_WORLD_TURN_NUMBER=1` and `RESUME_ACROSS_SERVER_RESTART=1`. Verify clock, life IDs, memories, inventory and any interrupted actions before releasing live model requests. Past inference charges remain. The launcher asks about new session limits when starting a paid continuation.

## Storage and privacy

The archive has a hidden `.objects/` directory shared by the manifests. Keep it with the round directories. Repeated bytes are shared, compressed and checked with SHA-256. Large append-only logs share 64 KiB chunks. An archive refuses new writes when the remaining space would fall below 2 GiB. There is no automatic pruning. Keep these files private. They include personal notes, research logs and agent state.

## Saved notes in prompts

Independently, `TRACE_SAVED_NOTES=1` puts up to three complete recent notes at the beginning of ordinary trace requests. Original note numbers and approximate ages at writing are shown where available. The note list is assembled per request. It does not become a new memory. A full recall or a dedicated thinking turn still includes the full list once. The model sets its own goals.
