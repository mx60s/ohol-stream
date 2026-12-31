# West 89 after the original 24 hours

[Public reader](https://qwen-colony-logs-k7m4.mvonebers.chatgpt.site/?colony=v38-89-west) · [Turn inspector](https://ohol-turn-inspector-h3w8.mvonebers.chatgpt.site/?w=89) · [OpenRouter credit](https://openrouter.ai/settings/credits)

The owner requested indefinite continuation on 29 December 2026. Keep the same families and map until extinction or an explicit stop. The prior 24-hour and $185 cumulative limits still apply to the original s006 job. They end at that handoff. No fresh colony or new founders. The prior routing, play rules, memory system, food, weather, object timers, birth rules and prompts are unchanged. Since round 11,028 the sole model for ordinary actions, thinking and new memories has been DeepSeek V4.1 Flash 1214 via Wafer US with zero retention. No personality steering.

## Operations

From this directory, use the existing local Python installation.

```sh
export M="$HOME/Documents/Codex/2026-11-16/hey-so/work/cloud-env/bin/python"
"$M" -B watch.py
"$M" -B costs.py
bash audit.sh
bash pace.sh
bash history_check.sh
"$M" -B inspect_status.py
```

Run audit.sh and history_check.sh during play after the first decision in the live session. If the game and waiter both appear in the container list, inspect their roles before targeting audit.sh at the one game container by ID. A game restore alone can take minutes. The scripts may see no slots while saving. The signed reader works from a verified archive and can trail the public one by tens of minutes. Pass the latest exported slot, e.g. `"$M" -B refresh.py s007`, for one refresh. It skips an in-flight job. Add `--wait` to wait for the result. Use `"$M" -B ../next89/public_archive/audit.py` after the terminal preservation of a slot from s007 onward. For terminal s006 use the older audit at ../resume1214/public_archive/audit.py.

On an explicit owner stop only use `"$M" -B campaign.py stop` once. This writes the shared STOP and applies to the old writer, the waiter, and every extension. Wait for committed and exported to agree and verify the archive and readers. Do not clear claims or stop flags.

## Handoff and recovery, December 30

s006 ended normally at round 32,105, with 23 alive and 491 lives logged. The original controller verified the private archive and durable public roster, saved their digests in ongoing:base and dispatched s007. Admission stopped before the first call because a baby was being carried when play paused. The baby's client observed an intermediate tile on its mother's walk. The server stored both on a tile two steps further along the same walk. The original s007 copy made zero requests and inherited the prior final report. Its files, claim and error are retained. Its inherited usage is counted only once.

The recovery code is in [next89](../next89). The validator requires the carrier and passenger to name each other, both tiles to occur on the recorded walk, both server positions to coincide and the passenger to reconnect on that tile with the same carrier. Other position, food, identity and memory checks remain. The sealed source is unchanged. The new controller verifies the old claims, archive digest, roster, absence of spend in the failed attempt and a keyless rehearsal of the full handoff. Its claim and dispatch are each single use.

Use the commands above for daily checks. Inspect [guard.log](../next89/guard.log) and recovery89:armed to verify the first recovery dispatch. The running app from this point is ohol-west89-recovery. For logical s007 only, s007r1 is the actual directory and job, dispatch, claim and claimed key prefix. s007r0:status preserves the original failed status. From s008 onward normal physical names apply. For all live sessions, progress, latest and the slot status keys use the logical slot. Do not use the empty s007 directory as a restore source. The corrected signed inspector resolves s007r1 using the recovery proof and both generations of claims. The terminal public archival worker is ohol-west89-recovery-archive.

After a normal 12-hour deadline the writer saves and checks its final archive and public roster before requesting one successor. Saving, checking and reloading tens of GB can take an hour or more. Game time is paused then. A finished public roster alone does not establish extinction. On a controller error check existing jobs, recovery89:error, the active physical key's startup-failure, STOP, the saved turn and receipts before acting. The original ongoing:error from bridge.py line 171 is historical once the recovery is armed. Do not replay launch, install or staging scripts, clear claims, or allow more than one writer. Do not resume an owner stop or extinction. Save and verify the last archive and both readers before ending monitoring.

## When the provider is throttling

Check the last position frame and hold event in `bash pace.sh`. The attempt counter in `watch.py` also advances during retries. On December 30 the game held the clock for 218 seconds, then resumed at 16:15:45 Central on the same writer. The position frames jumped from 39,212 to 39,231 during this episode. The pace percentiles only describe consecutive pairs. Check the number of frames in the last ten minutes for the effect on real throughput. The relay backs off and tests the route with a pending request. Never restart a live or held writer.

If a provider halt becomes terminal, distinguish the controller's halt reason from the client's stop-request. Check both shared STOP flags and owner intent. A non-deadline stop with survivors needs investigation. The automatic deadline continuation cannot accept it. Verify the complete archive, receipts, clock, bodies, position frame gap, outage records and durable public roster. A recovery must bind the exact previous job and digest, handle that predecessor in the future archive chain, and confirm the independent patrol is active again. Keep the original claims. See the recovery checklist below.

## Public reader and interrupted batches

After the December 30 outage, play resumed but the public feed stopped at 39,206. The exporter rejected a pattern of alternating failed probes and idle scheduler labels. The game recorded a single full clock step of 2.4 seconds between position frames 39,212 and 39,231. The journal accounts for 18 held attempts, nine with logged failures and nine without calls. The exporter now verifies the native hold and release, timing, clock, affected attempts, provider event and failures before admitting that pattern. It preserves actual calls on their original labels and does not manufacture positions or actions.

The active s007r1 had only its reader projection replaced at 16:37 Central. The next worker image uses the same correction above the untouched v2 admission code. The admission release still starts with 664f6926b648. From s008, verify the separate reader release 988c1e8dfb2c and its parent with watch.py. The original files, code checks and job IDs are intact. See ../hold89 for local tests, the evidence from the in-memory verification and the release log. Never repeat the installation or rollout. After a reader interruption allow one old export to finish and a fresh export to run. Check the published round passes 39,231 before requesting another signed refresh. Its private view follows the public feed.

At 16:53 Central the public feed reached 39,762. All 23 people alive throughout the hold had verified public files with records on both sides, including exactly 17 decisions returned during the interrupted batches. These calls did not advance the world. The signed reader refresh started at 16:53 and reached 39,940 at 17:29. Both readers passed the outage.

## Cost and storage

The per-session relay retains a hard $120 API safeguard and reserves the maximum before each call. Available prepaid credit is checked repeatedly. Below $0.90 of settled headroom the controller requests a graceful save. costs.py adds recorded model usage and identifiable West 89 Modal billing, estimating the unpublished portion of the hour at the previous six-hour average. Budget reservations for failed and outstanding requests are separate. The game uses Modal CPU jobs, no GPUs. Check available credit well before it runs out, particularly before a handoff. The owner is open to funding the run. No payment automation is installed. The in-app billing page required login when checked.

The prior active log limit was 28,000 MiB, already below today's retained history. Starting in s007 the effective setting must be 393,216 MiB. The verifier only allows this exact increase. Full archives are still verified by digest, per-file safety limits, lineage, identity, and the recorded client manifests. There is 512 GiB of local scratch per observed worker. The new bounded restore allows up to 130 GiB compressed and 350 GiB extracted. Check growth before any complete archive reaches 90 GiB, or if free scratch falls below 180 GiB. Revise the storage strategy before the next handoff in that case. Keep original saves intact.

The existing 20-minute check runs on the host Mac and may be delayed by sleep. The game, transition controller and primary public reader run on Modal independently.

## Independent cloud check

The Mac check was suspended during clamshell sleep on December 30. A second monitor, ohol-west89-patrol, samples the server every two minutes on Modal. It watches the round itself, worker count, phase, backup, export, provider credit and failures. It keeps the most recent 36 hours of samples under its own private dictionary. It has no mounted game data or model key. It stops on a terminal event or controller failure and renews its observation worker after 16 hours if the game is still live. Chat alerts and manual investigations still require a local check.

Use `"$M" -B ../incident89/deploy_patrol.py check` to see the latest observation. Do not relaunch the patrol when the Mac wakes up. An explicit owner stop uses the original campaign command above. It also retires the patrol. The patrol's own disable command affects monitoring alone. A status older than six minutes deserves inspection. Check the actual server and controller first. A replay of the reader can take tens of minutes without affecting play.

Only a missing dispatch can be repaired by this monitor. It requires an idle and empty queue, an undispatched successor, a healthy and verified deadline with survivors and credit, prior session continuity, the roster, archive metadata and a matching seal. After six minutes with no dispatch it requires one further confirmation. The real writer still verifies the full bytes before any model call. Only one rescue is allowed per slot. A lost acknowledgement, a failed restore, a partial backup, extinction, insufficient credit, or an owner stop must never be bypassed. Check the original and next job IDs, remote stats, STOP flags and diagnostics first. Never clear a prior claim. A disabled or sleeping Mac does not receive chat alerts.

## Version 2 handoff checks

The existing s007r1 game started at 10:07:20 a.m. Central on December 30. Its original controller will still finish the save and dispatch. A rolling deployment stages the new code for s008 and later. See [deployment evidence](../incident89/handoff/rolled.json), [smoke test](../incident89/handoff/trial.py) and [recovery report](../../../outputs/west89-overnight-and-recovery.html). No other writer or second world is needed. Never use the deployment or trial command to restart a live game.

Use `"$M" -B watch.py`. The line about the next admission release should show false for s007 and true once s008 or later has entered. During the pause confirm that the writer is saving, loading or waiting on a specific submitted job. Confirm the earlier session's complete archive, byte count, SHA-256, final round, number alive and finished roster agree. If any part is missing, inspect progress and evidence. The public reader may say finished while the world is being saved. A delayed inspector or public feed alone is insufficient reason to start another job.

Use `bash audit.sh` once the next session has started. This now rechecks the fingerprint of the prior final report, game clock, reconstructed living roster and connection records. A lost connection that reopens with the same identity can update a position. Look into any memory loss or persistent unmatched loss. `bash history_check.sh` checks that the first decision in each segment is one round after the previous save and that closed log rotations remain. Also check that subsequent rounds, receipts, partial saves and the public export advance. Verify that the signed inspector reaches this new session after its normal refresh. Report combined costs and any unexplained gaps.

### If another handoff fails

1. Determine the active logical slot and physical attempt from the control records. Inspect both STOP flags, owner intent, the old and new claim, dispatch receipt, running jobs and queue before taking action. A missing receipt can mean the server already accepted a request. Never manually clear a claim. Starting with the new dispatcher, an arriving job can supply its own ID on a lost acknowledgment. The s007r1 sender is still the earlier version, so a lost receipt on this first transition can still require intervention.
2. If it never dispatched, the independent patrol may submit once after two samples confirm the prerequisites. For a real validation failure read the startup diagnostic and error location. Check that the previously validated archive and roster remain unchanged. A zero-call, zero-round clone occasionally inherits the previous final report. Exclude those duplicate receipts. If new rounds or charges exist, reconcile them and preserve the newer evidence before considering recovery. Never silently replay paid or visible actions.
3. For a failed preflight, preserve the failed job, evidence and IDs. Use the original sealed world for an isolated rehearsal of the repair. A partial snapshot cannot pass the finished-session checks. Validate manifest, map clock, people, food, carried relationships, memories, rules, history and receipts. A hidden coordinate only has meaning for a verified passenger. Do not move a child or relax general position checks. The new startup gate holds the coordinator until every body is verified. A timeout still fails closed.
4. Only after a clean rehearsal, with the owner's continuation still in effect and no live or pending writer, bind any necessary new attempt to the verified source and failed attempt under a separate single-use claim. Reuse the same logical slot. Preserve prior claims. Check the first new decision, prior fingerprint and every survivor after recovery. If proof is inconclusive, keep the world frozen and report what needs review. Never run a second copy of the same active colony.

Offline checks from `../incident89/handoff` use `node --test test_carry.mjs`, `node --experimental-transform-types --test test_clock.mjs`, `"$M" -B test_v2.py`, `"$M" -B ../test_patrol.py` and `"$M" -B ../test_continuity.py`. The tests in test_existing_handoff.py reproduce the old limitations. A passing characterization of an old fault is not evidence that the fault was repaired.

## Background saves for the next workers

See [the transfer runbook](../fast89/README.md). Session 008 has the older in-memory packer. Its public export subprocess has the closed-log reader cache. The replacement worker builds the compressed archive during play. Its first input from 008 still has the old complete archive only. The first separate resume file will be made at the end of 009. For an early stop or a short session the remaining files may still take time to pack.

Watch the transfer line in watch.py. A successful sidecar load can show the game advancing while the reader displays the preceding save. Use the active server audit to establish the clock, player roster and first actions. Once the historical inputs have verified, run the history audit too. A history failure halts promotion and requires review of the preserved private copy. Never use a partial archive, a .preparing file or a quarantine directory to launch a game.

## Session 008 public reader repair, December 31

Check [the reconnect runbook](../reconnect89/README.md), stage.log and follow.log in that directory if a recovery is in progress. The two clocks at 55,082 and 56,501 paused during reconnects while other players submitted actions. Session 008 reached round 60,448 with 24 alive. Its original recovery89:error must remain. Use watch.py to validate the exact correction and distinguish live errors, including recovery89:post-error. Do not duplicate a job or a patrol. The fast transfer release is inherited by session 009 onward.

## West 89 spectator site

[The original live page](https://mvonebers.com/ohol-agents/stream.html) now shows West 89. See [stream89](../stream89/README.md). During the s008 handoff it holds the last real position picture at 60,447. The deployment for s009 includes a separate, optional camera that wakes only after gameplay is verified. At each handoff, including the first s009 start, run `"$M" -B ../stream89/verify_site.py` and compare its state and round to watch.py. Confirm the public round is advancing after 60,448. If the stream is delayed, diagnose the observer independently without restarting or duplicating play. The private camera worker uses TypeSafe Jev 1.13 for the public stream. The game model and narrator settings are unchanged. See ~/ohol-stream/deploy/spectator/README.md. The cost report includes the camera separately.

The expanded West 89 minimap includes all observed terrain since round one. verify_site.py checks at least 414,362 distinct squares. The camera keeps a much smaller recent set. Check the first live terrain publication in the observer log or compare counts after new areas are explored. The terrain sender only publishes changes.

## Session 008 checkpoint capacity, December 31

See [the checkpoint repair notes](../checkpoint89/README.md) and checkpoint89/recovery.log for the active continuation of the reconnect fix. The full archive is intact. Combined life logs exceeded the rolling checkpoint limit. The child release uses the original stop and claim guards and retains the existing reader, camera, backgrounds, provider, prompts, clock and game settings. When reviewing s009 onward use this child release's verification receipt, release and patrol. Do not launch any additional verifier or game while either the job or its follow-up is already in progress.
