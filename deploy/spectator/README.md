# Live Jev director

This is the camera integration for the [live stream](https://mvonebers.com/ohol-agents/stream.html). It runs separately from the game, does not change the players' inputs and leaves narration off.

## What controls the picture

1. The West 89 observer publishes an already filtered frame. The private Modal service `ohol-west89-jev` takes no input from the browser. Its single worker reads the latest frame from that feed. Only the worker has an OpenRouter key. There is no game volume or game control connection.
2. `engine/engine.mts` maps the people, speech, public actions, inventions and visible animals to the original [Director](../../agents/src/director.ts) and [Jev client](../../agents/src/jev.ts). The five imported source files are byte-identical to those in the original November checkout. The generated Git export under `engine/original/` is ignored. The build verifies every file against the pinned Git commit. Do not edit the export.
3. The settings match the original Fly setup. TypeSafe Jev 1.13 weighs in on the subject and cutaways. Model and local scores have equal weight. The director checks for a switch after at least 30 seconds on a person, normally checks every 10 seconds thereafter, and rotates by four minutes. The death hold is eight seconds. Cutaways last up to ten seconds with a 0.70 threshold. Timing follows fresh public frames, so a slow round can delay a switch. Private goals, model notes and narrator lines are unavailable to this camera.
4. `selection.py` is mounted in the existing spectator API. The API requests a decision for each new active frame while people view the site. It shares the result across viewers without blocking the picture on a model reply. It checks identity by life, including a death immediately followed by a newborn in the same slot. Only the selected subject, shot timing and validated cutaway are public. A viewer may pin a living player locally.
5. If a Jev call fails the original director can use its local scores. The spectator uses the frame's family rotation while warming up or if there is no valid, recent selection. The in-game heuristic director also still writes its old logs. Those logs are not evidence of what the public stream showed.

## Reproduction and checks

The existing spectator lives under `$WEST89_ROOT/stream89`. On the study Mac the parent is `~/Documents/Codex/2026-12-15/he/work/west89`. The API entry point is `station89.py`. Its `view` function binds the private worker's `decide` method to `Selection`. In `routes89.py`, the state handler applies the selection after retrieving a cached frame. This allows the shot to change between map updates. The API resolves this folder via `OHOL_SPECTATOR_SOURCE` or `~/ohol-stream/deploy/spectator`. The site is the separate `public/main` worktree under `stream89/pages`. See the [source map](../../docs/research/INDEX.md#west-89-source-map).

Run these checks from this directory with Node 24, the study environment's Python 3.12 and a local Git object for the commit in `engine/pins.json`. The pin command regenerates only local build inputs. The tests use no model credits.

```sh
export WEST89_ROOT="$HOME/Documents/Codex/2026-12-15/he/work/west89"
node --no-warnings --experimental-transform-types engine/pin.mts
node --no-warnings --experimental-transform-types --test engine/test.mts
python3 -B test_selection.py
```

Use `director_service.py status` with the existing Modal Python environment for private counters. It does not ask Jev a question. A cold worker has no counters. The `probe` command can make a paid decision on the latest real frame. The operator can compare the worker's last focus with the public state at the same round. The `ongoing/costs.py` report includes the camera's OpenRouter receipts and the Modal billing report.

For an intentional release, deploy the private class with `director_service.py deploy` and check a real verdict before changing the spectator API. If the selector or API changes, publish `stream89/station89.py deploy` from its existing location too. A spectator release requires no game deployment or save restore. An existing OBS source receives the selected subject from the state feed. Refresh the browser source to pick up viewer changes.

The first live verification on December 31, 2026 observed the director and the website both following slot a13 at round 61,525 and a08 at 61,526. The frame fallback still chose a15. The frontend at `bf5ab077fb` passed mobile and desktop pin and unpin checks.
