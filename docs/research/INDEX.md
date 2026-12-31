# Research notes: index

Where to find things, with a short summary of each run. All times are Pacific.

## West 89 source map

**Verified on 31 December 2026, session 009, release `f8c7144511f3`.** The live [stream](https://mvonebers.com/ohol-agents/stream.html) and [research site](https://mvonebers.com/ohol-agents/index.html?west=89) use a Modal game. The Fly instructions below describe older runs. Booting Fly would start a different world.

For new experiments use the [experiment launcher](../../README.md) and [versioned defaults](../../experiments/defaults.json). Run `./ohol verify-west` for the pinned session 009 archive. Inspect its release with `git show 0baf775:opt/client/release.json`. The [clothing overlay](../../deploy/west89/clothing-release.json) records the planned change from session 010.

The following table documents the original host handoff under `~/Documents/Codex/2026-12-15/he/work/west89/`. These historical paths are unnecessary for new runs.

| Question | Where to look |
|---|---|
| Which world is playing? | `ongoing/README.md` and `ongoing/watch.py` identify the session, single writer and release. Session 009 continued the same world from round 60,448. |
| Which game code is actually running? | `checkpoint89/rolled.json` records the deployed hashes. `checkpoint89/stage.py` combines `incident89/handoff/app/`, `fast89/` and the overrides in `checkpoint89/`. `checkpoint89/deploy.py` adds the spectator files. |
| Which rules and prompt do players get? | Start at `incident89/handoff/app/client/settings.mjs`, `interface.env` and `frozen/agents/src/agent/`. Apply `checkpoint89/delta/` over the client. Check the run's effective `settings.json` and recorded requests. The model changed at round 11,028. Since then actions, reflections and new memories use DeepSeek V4.1 Flash 1214 with steering off. |
| Who picks the shot? | [Original Jev director](../../deploy/spectator/README.md) in the private spectator worker. The game observer’s family rotation remains the fallback. |
| What serves the live data? | `stream89/station89.py` and `stream89/routes89.py` serve the frame. `stream89/station.json` lists the deployed files. `stream89/history89/` serves archived life records separately. |
| What draws the stream? | `stream89/pages/viewer/` is a Git worktree of `~/ohol-stream`. At this check it held `public/main` at `bf5ab07` in detached HEAD mode. `src/pages/stream.tsx` picks the supplied subject or the viewer's local pin. `src/stream/WorldCamera.tsx` draws the shot. |
| Why do readers disagree about the latest turn? | The [public log](https://qwen-colony-logs-k7m4.mvonebers.chatgpt.site/?colony=v38-89-west) and [signed inspector](https://ohol-turn-inspector-h3w8.mvonebers.chatgpt.site/?w=89) update from exports and verified archive snapshots, independently of the live camera. See `ongoing/README.md`. |

### Camera history and restoration

The original TypeScript controller starts narration and camera selection separately in `agents/src/runs.ts`. The Fly configuration selected Jev. The original director also supports local scoring, brief cutaways and a hold at death. In the December pilot, `deploy/study/pilot-repeat.env` overrides `shared.env` to select local scoring and disable narration.

The pilot still writes local director logs. At first the public spectator used its own family rotation instead. At round 61,354 the game selected Sorrel V Yoshitake and the public camera showed Robertanthony Lagro.

On December 31 the public camera returned to the original TypeScript director with Jev enabled. The private worker receives the filtered public frames and keeps the model credential out of the website. The existing spectator now applies the selection through `stream89/station89.py` and `stream89/routes89.py`. The [director release](../../deploy/spectator/release.json) records the exact implementation hashes. No gameplay release was needed.

### What Git can recover

- The experiment code lives in [mx60s/ohol-stream](https://github.com/mx60s/ohol-stream). The separate [mx60s/ohol-agents](https://github.com/mx60s/ohol-agents) repository publishes the viewer. The 13 commits from `678963f` to `bf5ab07` changed only `viewer/`. Their accompanying server tree predates West 89.
- The West manifest names `9b360be` as its base. Excluding the generated commit marker, 431 of 490 files match, 48 differ and 11 are absent at that revision. The differences include tests, prompts, loop recovery, memory and native patches. Verify the client against `checkpoint89/delta/client.sha256` and `frozen.sha256` before treating a checkout as equivalent.
- `~/.codex/worktrees/qwen-repeat-pilot/ohol-stream/deploy/study/west/` and the sibling study folder `work/traits50/` describe earlier Qwen experiments. `~/ohol-traits` is a separate repository. These are useful for ancestry. The release and recorded calls establish what West 89 used.

For a future run, compare the resolved settings, prompt, model routes and camera choices with the intended predecessor. Preserve the original saves and record intentional differences alongside the release.

## Runs

| Run | When | Model | What it was | Notes |
|---|---|---|---|---|
| r1–r8 | Nov 16–17 | Qwen3 (self-hosted), Gemini 3.8 Flash in early dev | Dev and pilot runs: new-player prompt, turn clock, overnight | [overnight](overnight-2026-11-17.md) · [new player](run-2026-11-17-newplayer.md) · [turn clock](run-2026-11-17-turnclock.md) |
| **r9** | Nov 18, 3:49 pm → Nov 19, 10:50 am | Qwen3.8 (self-hosted, RunPod H200) | First long run, 20+ slots | No report yet. See the summary below and [highlights](highlights-2026-11-19.md) |
| **r10** | Nov 19, ~11:50 am → 7:53 pm | Claude Sonnet 5.5, medium effort | Tech-path test: 8 slots, 2 Eves side by side, per-family task lists | No report yet. See the summary below and [highlights](highlights-2026-11-19.md) |
| r11, r12 | Nov 19, ~7:55 pm | Sonnet 5.5 | False starts (see the r13 summary). Not data | — |
| **r13** | Nov 19, 7:58 → 9:10 pm | Sonnet 5.5 | Personality run: 3 Eves, each family with a heritable prompted descriptor, no new Eves | No report yet. See the summary below and [highlights](highlights-2026-11-19.md) |

### r9: Qwen, first long run
- 334 lives, 300 deaths and 151 Eves. No founding family survived; the last Thorndale starved at 3:38 am.
- **Famine:** every Eve was forced to spawn near (-150,60). The first camp ate that area bare, so later Eves lived a median of 53 minutes. There was also an earlier famine, 9–11 pm, before spawning was a factor.
- **How tech spread:** through tools left by the dead, not through teaching. Examples: Fire Bow Drills reused up to 11 h later, and kindling up to 15 h later. Fire was relit about 57 times by 20 families.
- **Deliberate teaching before death:** 9 of the 16 who died of old age tried it. Luna Hollyhill taught Ivy, and Ivy made fire 16 minutes after Luna died.
- **Halted** after the GPU credit ran out and the clock kept running unplayed. Fixed: the turn clock now holds while the model fails, and HTTP 404 counts as an outage.

### r10: Sonnet test with task lists
- **Families:**
  - Ashfield and Flintridge started 9 tiles apart.
  - Stonefield and Thistledown were later Eves.
  - Thistledown outlived them all and reached generation 5.
- **Firsts:**
  - Firing Adobe Kiln, Clay Bowl and Bowl of Water (Violet Stonefield).
  - Planted carrots, beans and wheat, though the carrots were never watered.
  - Hazel worked out rabbit bait and got the first fur.
  - Property fence twigs, made by accident.
- **Findings:**
  - Orders run from mothers to children (390 against 26 the other way).
  - Families scatter after the matriarch dies, and knowledge dies with each person.
  - Deathbed handoffs happen, but often with nobody near enough to hear.
  - The remember list was almost never used (12 entries in 5 hours).
- **Fixes during the run:**
  - no new Eves (`NO_NEW_EVES`);
  - longer spacing between births;
  - year-line memory;
  - distance shown on family notices, and feedback when naming reaches nobody;
  - camera rotation between families;
  - the minimap ignores data from another run.

### r13: three heritable personalities
- **Families:** Meadowrue (sociable and sentimental), Emberwild (adventurous and creative), Thornberry (conscientious and restless).
- **Prompt change:** the opening became "How you spend your life is up to you" at 8:40 pm.
- **Result: the descriptors were too strong.**
  - The Meadowrues fell into an "I love you" loop and barely foraged.
  - The Thornberrys stayed terse and kept working.
  - The Emberwilds kept to themselves.
  - Families met and introduced themselves around the fire, and the first fire took two families.
- **Next:** write a doc on gentler personality interventions (steering, softer wording, mixed traits). Spawn Eves on adjacent tiles and delay the first babies so families mix.
- **False starts:**
  - r11: the scatter counted babies, so the third Eve landed 190 tiles away.
  - r12: the request for fresh land was never written, because of a quoting bug.

## Other notes in this repo
- [highlights-2026-11-19.md](highlights-2026-11-19.md): 17 moments from r9, r10 and r13, with exact quotes.
- [cost/](cost/README.md): cost model.
- [calibration/](calibration/README.md): model calibration runs.
- [selfhost-bench.md](selfhost-bench.md) and [selfhost-optimize.md](selfhost-optimize.md): GPU serving.
- [fire-discoverability.md](fire-discoverability.md) and [techtree-audit.md](techtree-audit.md): game mechanics.
- [time-scale.md](time-scale.md): game speed.
- [../turn-clock.md](../turn-clock.md): turn-based clock.
- [../data-format.md](../data-format.md): log formats.
- [../../deploy/README.md](../../deploy/README.md): deploys, hot updates and world regeneration.

## Outside the repo
- **Budget and spend:** `docs/private/budget.md`. It's gitignored, so it isn't published.
- **Full chat transcripts** (the most complete record of decisions): `~/ohol-archive/transcripts/*.jsonl`.
- **Raw run logs:** on the Fly volume at `/data/logs/<runId>-<stamp>/`. Each folder has `events.jsonl` and `llm.jsonl`; `inventions.jsonl` and `research/` are shared across runs. The machine must be running to read them; it's stopped and auto-start is off as of Nov 19, 10:25 pm.
- **Keys:** `~/.config/persona-neurons/keys.env` (OpenRouter, RunPod) and `~/.config/artificial-selection/` (control token and others).
