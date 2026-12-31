#!/bin/bash
# Start in an empty directory or resume the exact verified prior clone. run.sh v38-89-west 600 --mock or authorized duration from succession.json.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
export LC_ALL=C
root="$PWD/frozen"
stock="/opt/ohol"
expected="$(cat commit.txt)"
[[ "$expected" =~ ^[a-f0-9]{40}$ && "${OHOL_COMMIT:-$expected}" == "$expected" ]]
[[ -d frozen && ! -L frozen && ${1:-} =~ ^v38-89-west$ ]]
label="$1"
branch="/output/$label"
entry=pilot.mts
if [[ "$#" = 2 && "$2" = --check ]]; then
  entry=check.mts; set --
elif [[ "$#" = 3 && "$2" = 600 && ( "$3" = --mock || "$3" = --mock-starve ) ]]; then
  set -- "$branch" "$@"
elif [[ "$#" = 2 && "$2" =~ ^[1-9][0-9]{0,4}$ && "$2" -le 43200 && "${OHOL_AUTHORIZE_PAID_PILOT:-}" == "$label" ]]; then
  set -- "$branch" "$@"
else
  echo 'Expected a valid West 89 game ID with --check, 600 --mock/--mock-starve or authorized 1–43200 seconds.' >&2
  exit 2
fi
sha256sum --check --status client.sha256
(cd "$root" && sha256sum --check --status ../frozen.sha256)
if [[ "$entry" = pilot.mts ]]; then
  [[ ! -L "$branch" && -f "$branch/succession.json" && ! -L "$branch/succession.json" && ! -e "$branch/checkpoints" && ! -L "$branch/checkpoints" && ! -e "$branch/STOP" ]]
  if [[ -e "$branch/runs" || -L "$branch/runs" ]]; then
    [[ ! -L "$branch/runs" && -d "$branch/runs/$label/world" && -f "$branch/runs/$label/final.json" && ! -L "$branch/runs/$label/segments" ]]
  fi
fi
mkdir -p "$PWD/tmp"
nodebin="$(dirname "$(command -v node)")"
[[ "$("$nodebin/node" -p 'process.versions.node.split(".")[0]')" = 24 ]]
exec env -i PATH="$nodebin:/usr/local/bin:/usr/bin:/bin" HOME="$PWD" TMPDIR="$PWD/tmp" LANG=C \
  GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0 GIT_NO_REPLACE_OBJECTS=1 GIT_NO_LAZY_FETCH=1 \
  GIT_ALLOW_PROTOCOL=none GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \
  OHOL_CLOUD_LABEL="$label" OHOL_NO_DOTENV=1 MEMORY_PERIOD_MODEL=deepseek/deepseek-v4.1-flash-1214 TSX_DISABLE_CACHE=1 OHOL_ROLLBACK=1 OHOL_CHECKPOINT_DIR="$branch/checkpoints" OHOL_CHECKPOINT_INTERVAL=10 \
  TRACE_REPEATED_WORK=1 TRACE_LOOP_RECOVERY=1 OHOL_SETTING_mtsLoopRetirement=1 OHOL_SETTING_mtsObjectTimerMultiplier=2 OHOL_SETTING_mtsFullSpeech=1 FOOD_BONUS_S=120 TRACE_COMMUNITY=1 TRACE_SAVED_NOTES=1 OHOL_FOOD_MARKS=1 \
  "$nodebin/node" --import "$root/agents/node_modules/tsx/dist/loader.mjs" "./$entry" "$root" "$stock" "$expected" "$@"
