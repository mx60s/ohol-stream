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

The December 31, 2026 release uses the source commit recorded in `clothing-release.json`. The owner requested immediate activation. The ordinary early-save signal ended session 009 after round 61,916 with 24 survivors. Its final report calls this a `budget-stop` because early saves and credit pauses share the same signal. The service retains the actual reason in `clothing89:pause`.

Session 010 is the sole exception to the usual deadline rule. The launcher checks the previous job, full backup, final report, live roster, confirmation of public archival and the absence of any other writer. The loader checks the native save before admitting a player. No founder replacement or clock advance is part of this release. Session 011 and later require the normal deadline.

On the original host the historical files and operational receipts live below `~/Documents/Codex/2026-12-15/he/work/west89`. Set `WEST89_ROOT` to that directory for these scripts. The `wardrobe` subdirectory contains checked.json, rolled.json and the offline test logs. The separate history service at `stream89/history89/archive.py` recognizes wear and undress. The agent study page still shows the original recorded text of old turns.

Use the existing read-only monitor `ongoing/watch.py`. It checks the clothing and early handoff receipts from session 010 onward. A missing receipt after startup requires investigation. Never replay deployment as a way to restart a stopped or interrupted game.

## Verification

Run the clothing and search tests from `agents` with Node 24.

```sh
node --import tsx --test src/agent/trace-clothing-search.test.ts src/agent/trace-wear.test.ts
npm run typecheck
```

From this directory `python3 -B test_clothing_reader.py` verifies projection and serialization with synthetic records and the original reader. The release uses a separate, isolated cloud test with mock responses, no volume and no inference key. That test verifies the client checksums before installing any test fixtures. The test files and mock game never enter the live image. The dispatch check deserializes the actual function with a simulated controller and tests the rejection of a bad checksum. The rollout driver accepts only the specific healthy session 009, a matching offline receipt, no later claim or job and an unused release key. It cannot be reused for a second update.


## Operations

The pause, deployment, archive transition and observer renewal are historical one-time actions. Do not repeat them. Their separate receipts are kept in the private `wardrobe` directory. The dispatcher and observer each have a single reservation for their respective jobs. The archive update allows later shutdowns to extend the existing round 61,916 snapshot. The observer can recover a missing session 011 dispatch from a valid session 010 deadline only if the earlier save and both clothing receipts still match.

For a read-only check during session 010, run `verify_live_clothing.py <active-container-id>` with the Modal Python environment. It checks the deployed files and up to 48 eligible logged requests. It outputs counts without any player or model text. Use `ongoing/audit.sh` for continuity and `stream89/verify_site.py` for the public stream. The public log reader can lag the video while earlier logs reload in the background.

## December 31 verification

The game stopped at round 61,916 and accepted its next decisions at 61,917. All 24 players returned with matching memory records and positions. The first 48 eligible recorded requests contained both clothing tools. Players under three and carried players retain their existing menu.

The first public backup attempt rejected the symlink Modal creates for the volume mount. The repaired copy resolved that mount and still rejected redirected game folders. It verified the full public history through 61,916, comprising 967 lives and 1,035,361 records. The private save was already complete. The original and replacement public job identifiers remain in the operational receipts. The same mount correction applies to future backups.
