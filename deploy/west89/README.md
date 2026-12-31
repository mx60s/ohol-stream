# West 89 live game updates

The live world uses a frozen build. The source of future gameplay changes is the agents directory in this repository. The session 009 rollout is a historical dependency, as are its exact controller, checkpoint patch, reader and stream camera. The release for session 010 overlays four production files from this repository.

| Area | Source |
| --- | --- |
| Search, receipts, worn items | `agents/src/agent/traceview.ts` |
| Menu, age restrictions and parsing | `agents/src/agent/trace.ts` |
| Execution and loop checks | `agents/src/agent/agent.ts` |
| Clothing changes and empty hand checks | `agents/src/game/body.ts` |
| Public call and slot validation, stream events | `deploy/west89/clothing_reader.py` |

## Session 010 clothing release

The December 31, 2026 release uses the source commit recorded in `clothing-release.json`. The owner requested immediate activation. The ordinary early-save signal ended session 009 after round 61,916 with 24 survivors. Its final report calls this a `budget-stop` because early saves and credit pauses share the same signal. The service retains the actual reason in `clothing89:pause`.

Sessions 010 and 011 each have a separate, one-use exception to the usual deadline rule. The launcher checks the previous job, full backup, final report, live roster, confirmation of public archival and the absence of any other writer. The loader checks the native save before admitting a player. No founder replacement or clock advance is part of this release. Session 012 and later require the normal deadline.

On the original host the historical files and operational receipts live below `~/Documents/Codex/2026-12-15/he/work/west89`. Set `WEST89_ROOT` to that directory for these scripts. The `wardrobe` subdirectory contains checked.json, rolled.json and the offline test logs. The separate history service at `stream89/history89/archive.py` recognizes wear and undress. The agent study page still shows the original recorded text of old turns.

Use the existing read-only monitor `ongoing/watch.py`. It checks the clothing and early handoff receipts from session 010 onward. A missing receipt after startup requires investigation. Never replay deployment as a way to restart a stopped or interrupted game.

## Session 011 iron and wells

The engine represents changes to other tiles as transitions. The well in such a transition triggers the change automatically. A character cannot hold a well. See `runTapoutOperation` in the native server’s `map.cpp`. This world's birthland restriction starts at 1,000 players, above the population cap of 24.

- `agents/src/game/search.ts` verifies the nine stone additions needed for a full Well Site, renders the tenth separately and distinguishes the automatic vein change from hand gathering. This also covers iron used in longer recipes. The raw client search and native transitions stay intact.
- `agents/src/agent/traceview.ts` links the spring, vein and well pages. On a returning life’s first answered observation the client records the correction version. Prior readers of Iron Ore, Loose Muddy Iron Vein or both Ready Well Site and Muddy Iron Vein receive the correction once, with no location or goal supplied. It remains in the turn history like any other event. The client leaves saved notes alone.
- The patch applies only those two TypeScript files to the previously deployed clothing client. Look for the exact source and the isolated fixture result under `$WEST89_ROOT/iron`. The checked bundle starts with `471a72069f2d`. The release additionally pins the actual finished archive, roster, transfer and admission checks. Keep the receipt from `early-release.json` with the terminal archive.

`pause_for_iron.py` records the intent to save. `roll_iron.py` only permits an early restart from the verified save at round 62,232. The next session must start at 62,233. `archive_after_iron.py` and `monitor_after_iron.py` advance the public archive and observer after the handoff. Never resubmit an uncertain job or repeat a pause. For read-only checks use `ongoing/watch.py`, `ongoing/audit.sh` and `monitor_after_iron.py status`.

## Verification

Run the clothing and search tests from `agents` with Node 24.

```sh
node --import tsx --test src/agent/trace-clothing-search.test.ts src/agent/trace-wear.test.ts src/agent/trace-iron.test.ts src/game/search.test.ts
npm run typecheck
```

From this directory `python3 -B test_clothing_reader.py` verifies projection and serialization with synthetic records and the original reader. The release uses a separate, isolated cloud test with mock responses, no volume and no inference key. That test verifies the client checksums before installing any test fixtures. The test files and mock game never enter the live image. The dispatch check deserializes the actual function with a simulated controller and tests the rejection of a bad checksum. The rollout driver accepts only the specific healthy session 009, a matching offline receipt, no later claim or job and an unused release key. It cannot be reused for a second update.


## Operations

The pause, deployment, archive transition and observer renewal are historical one-time actions. Do not repeat them. Their separate receipts are kept in the private `wardrobe` and `iron` directories. The dispatcher and observer each have a single reservation for their respective jobs. The archive update allows later shutdowns to extend the existing round 61,916 snapshot. The observer can recover a missing session 011 dispatch from a valid session 010 deadline only if the earlier save and both clothing receipts still match.

For a read-only check during session 010, run `verify_live_clothing.py <active-container-id>` with the Modal Python environment. It checks the deployed files and up to 48 eligible logged requests. It outputs counts without any player or model text. Use `ongoing/audit.sh` for continuity and `stream89/verify_site.py` for the public stream. The public log reader can lag the video while earlier logs reload in the background.

## December 31 verification

The game stopped at round 61,916 and accepted its next decisions at 61,917. All 24 players returned with matching memory records and positions. The first 48 eligible recorded requests contained both clothing tools. Players under three and carried players retain their existing menu.

The first public backup attempt rejected the symlink Modal creates for the volume mount. The repaired copy resolved that mount and still rejected redirected game folders. It verified the full public history through 61,916, comprising 967 lives and 1,035,361 records. The private save was already complete. The original and replacement public job identifiers remain in the operational receipts. The same mount correction applies to future backups.

## Session 011 verification

The recipe source is in `fb773cf`. The running client applies those changes to the frozen clothing build, preserving its system prompt and tool menu. All 23 survivors reconnected from round 62,232 with matching positions and memories. All 23 acted on the first round back. In rounds 62,233 through 62,247, `verify_live_iron.py` checked the 32 deployed files and 224 decisions. It found a correction in five first requests, with no other recipients or repeats. The saved public history covers 972 lives through round 62,232. The live stream and observer resumed.

For a read-only audit of this specific session use `python3 -B verify_live_iron.py <active-container-id>` from here with the Modal environment and `WEST89_ROOT` set. Its sample is the first 15 rounds even when invoked later. The old archive and the new public preserver have separate receipts. Patrol epoch 3 checks one game process. The observer can only recover a missing launch after a verified ordinary deadline.
