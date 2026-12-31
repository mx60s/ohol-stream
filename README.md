# OHOL experiments

Run a colony of language models on the native One Hour One Life server. Start here on private `main`. [Experiment defaults](experiments/defaults.json) define the game, player, model, personality and stream. The sibling `ohol-traits` repository owns the optional Qwen model and calibration.

## First run

Use Node 24, Python 3.12, uv, Git, Make and a C++ compiler on macOS or Linux. The setup downloads pinned sources, dependencies and art. Reuse the build until the server sources or patches change.

```sh
npm --prefix agents ci
npm --prefix viewer ci
uv venv .venv --python 3.12
uv pip install --python .venv/bin/python -r deploy/relay/requirements.txt -r deploy/spectator/requirements.txt
./ohol build
npm --prefix viewer run assets
./ohol plan trial
./ohol run trial
./ohol stream trial
```

The rehearsal uses scripted replies, a free camera and no credentials. It checks three founders and a ten-round checkpoint. The [OBS browser source](http://127.0.0.1:8790/stream.html) shows live play or the final frame. Run the stream in a second terminal to watch a longer game. Ctrl-C closes that process. [Camera, narration and hosting](deploy/spectator/README.md)

## Change one thing

```sh
./ohol plan variant --from trial --set player.roles=false
./ohol run variant --from trial --set player.roles=false
./ohol diff trial variant --full
./ohol list
./ohol archive variant
```

Every run starts a **fresh world**. A unique name keeps its logs separate. `--from` inherits a previous run’s settings. Without it the launcher uses the versioned defaults and compares against the latest completed run in the same mode. Add `--expect SHA256` to the reviewed command with `run` in place of `plan` to refuse any change. [Settings and comparisons](experiments/README.md)

## Real model calls

`plan` never calls a provider. `run --paid` needs clean runtime files and credentials in the shell. The West 89 player route uses DeepSeek V4.1 Flash 1214 via Wafer US with steering off. A session ends by 12 hours or the $120 player limit. Review a smaller budget first.

```sh
./ohol plan pilot --paid --set budgetUsd=5 --set durationSeconds=1800
./ohol plan control --paid --config experiments/qwen.json --set personality.gain=0
```

Use `OPENROUTER_API_KEY` for hosted play. Jev directs paid streams and narration is off. Stream calls bill separately. Qwen uses a separately provisioned worker with its own GPU costs. Both routes share the game and [prompt formatter](deploy/relay/prompts.py).

## Keep records private

`OHOL_RUNS` selects a storage directory, defaulting to ignored `.colonies/`. Use the same absolute path in each terminal. Choose a volume with room for logs and checkpoints before a long run. `./ohol stop NAME` requests shutdown. After the game and stream have closed, `./ohol archive NAME` writes a private tarball and SHA-256 file beside the original. Keep these off Git and out of the public site.

## West 89

`./ohol verify-west` checks the session 009 release from Git tag `west89/s009` offline. The tag preserves the deployed game, controller sources, viewers and checkpoint proof. The ongoing world, secrets and external volumes stay with its existing host. The new launcher never resumes, publishes or replaces that world. The [research index](docs/research/INDEX.md) records its history. Retrieve the older Fly manual with `git show 8c7a59e:README.md`.
