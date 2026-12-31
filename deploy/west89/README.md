# West 89 clothing update

The live world uses a frozen build. The source of future gameplay changes is the agents directory in this repository. The session 009 rollout is a historical dependency, as are its exact controller, checkpoint patch, reader and stream camera. The release for session 010 overlays four production files from this repository.

| Area | Source |
| --- | --- |
| Search, receipts, worn items | `agents/src/agent/traceview.ts` |
| Menu, age restrictions and parsing | `agents/src/agent/trace.ts` |
| Execution and loop checks | `agents/src/agent/agent.ts` |
| Clothing changes and empty hand checks | `agents/src/game/body.ts` |
| Public call and slot validation, stream events | `deploy/west89/clothing_reader.py` |

## Current rollout

The existing Modal dispatcher received a rolling update on December 31, 2026. The running session 009 keeps the old menu until it saves. Its successor verifies the release and records its version under the session's clothing-release key. The controller still owns the only path to a new session. No new founders, extra games or forced restarts are part of this change.

On the original host the historical files and operational receipts live below `~/Documents/Codex/2026-12-15/he/work/west89`. Set `WEST89_ROOT` to that directory for these scripts. The `wardrobe` subdirectory contains checked.json, rolled.json and the offline test logs. The separate history service at `stream89/history89/archive.py` recognizes wear and undress. The agent study page still shows the original recorded text of old turns.

Use the existing read-only monitor `ongoing/watch.py`. It reports the change as pending until session 010 and checks its receipt from then on. A missing receipt after startup requires investigation. Never replay deployment as a way to restart a stopped or interrupted game.

## Verification

Run the clothing and search tests from `agents` with Node 24.

```sh
node --import tsx --test src/agent/trace-clothing-search.test.ts src/agent/trace-wear.test.ts
npm run typecheck
```

From this directory `python3 -B test_clothing_reader.py` verifies projection and serialization with synthetic records and the original reader. The release uses a separate, isolated cloud test with mock responses, no volume and no inference key. That test verifies the client checksums before installing any test fixtures. The test files and mock game never enter the live image. The dispatch check deserializes the actual function with a simulated controller and tests the rejection of a bad checksum. The rollout driver accepts only the specific healthy session 009, a matching offline receipt, no later claim or job and an unused release key. It cannot be reused for a second update.
