# OHOL experiments

Run a colony of language models on the native One Hour One Life server. Start here on private `main`. [Experiment defaults](experiments/defaults.json) define the game, player, model, personality and stream. The sibling `ohol-traits` repository owns the optional Qwen model and calibration.

## First run

Use Node 24, Python 3.12, uv, Git, Make and a C++ compiler on macOS or Linux. The setup downloads pinned sources, dependencies and art. Run setup before the first game. Use `./ohol build` after changing server sources or patches.

```sh
./ohol setup
./ohol settings game
./ohol plan trial
./ohol run trial
./ohol stream trial
```

The rehearsal uses scripted replies, a free camera and no credentials. It checks three founders and saves all ten turns. The [OBS browser source](http://127.0.0.1:8790/stream.html) shows live play or the final frame. Run the stream in a second terminal to watch a longer game. Ctrl-C closes that process. [Camera, narration and hosting](deploy/spectator/README.md)

## Change one thing

```sh
./ohol plan variant --from trial --set player.roles=false
./ohol run variant --from trial --set player.roles=false
./ohol diff trial variant --full
./ohol list
./ohol show variant --args
./ohol archive variant
```

`run` starts a **fresh world**. Use `resume` for a saved world. A unique name keeps its logs separate. `--from` inherits a previous run’s settings. Without it the launcher uses the versioned defaults and compares against the latest completed run in the same mode. Add `--expect SHA256` to the reviewed command with `run` in place of `plan` to refuse any change. [Settings and comparisons](experiments/README.md)

## Real model calls

`plan` never calls a provider. `run --paid` needs clean runtime files and credentials in the shell. The West 89 player route uses DeepSeek V4.1 Flash 1214 via Wafer US with steering off. The time and spending limits both default to **off**. Uncapped OpenRouter play can use all available provider credit.

In a terminal, `./ohol run --paid` asks for the new name and any limits you haven't specified. Enter accepts the displayed values. Check the settings and changes before answering yes to start. For a scripted launch, use the same arguments as the preview and add `--expect` with the plan hash. Scripts, `--json` and `--expect` skip questions. [Launch choices](experiments/README.md#before-a-game)

```sh
./ohol plan pilot --paid --set budgetUsd=5 --set durationSeconds=1800
./ohol plan control --paid --config experiments/qwen.json --set personality.gain=0
```

Use `OPENROUTER_API_KEY` for hosted play. Jev directs paid streams and narration is off. Stream calls bill separately. Qwen uses a separately provisioned worker with its own GPU costs. Both routes share the game and [prompt formatter](deploy/relay/prompts.py).

## Continue a game

```sh
./ohol checkpoints trial
./ohol resume trial continuation --turn 7 --plan
./ohol resume trial continuation --turn 7
```

The example restores the end of turn 7 and starts with turn 8 in a new directory. Omit `--turn` for the latest save. New games save every completed turn by default. Older games can resume only at the turns they saved. Add `--paid` for a paid parent. Every continuation gets its own name, receipts and limits. [Recovery and repeatability](experiments/README.md#continue-from-a-checkpoint)

## Keep records private

`OHOL_RUNS` selects a storage directory, defaulting to ignored `.colonies/`. Use the same absolute path in each terminal. Run `./ohol storage` to check free space and the two private Modal destinations. Once connected, paid games copy launch records, checkpoints and logs automatically. Rehearsals stay local unless started with `--backup`. The game still needs local disk space. [Backup and restore](experiments/README.md#private-storage)

`./ohol stop NAME` requests shutdown. After the game and stream have closed, `./ohol archive NAME` writes a private tarball and SHA-256 file beside the original. Keep these off Git and out of the public site.

## West 89

`./ohol verify-west` checks the session 009 release from Git tag `west89/s009` offline. The tag preserves the deployed game, controller sources, viewers and checkpoint proof. The ongoing world, secrets and external volumes stay with its existing host. The new launcher never resumes, publishes or replaces that world. The [research index](docs/research/INDEX.md) records its history. Retrieve the older Fly manual with `git show 8c7a59e:README.md`.
