# Offline colony scoring

Python 3.11+ and the standard library are sufficient. These tools read trusted local artifacts.
They do not launch a colony, contact an inference server, or update a model. Keep all
run files and generated reports outside the checkout. The agents image copies this directory.

Run the synthetic tests from the repository root.

```sh
python3 -B -m unittest discover -s agents/src/tools/colony_rl -t agents/src/tools
```

## Summarize an exported snapshot

Pass one or more directories containing `snapshot.json` and `thoughts.jsonl.gz`.
The ledger verifies the compressed file's SHA-256 and the accepted decision count.
It prints one JSON line per snapshot with metadata and aggregate counts. Live snapshots
use the advertised round as a cutoff.

```sh
cd agents/src/tools
python3 -B -m colony_rl.ledger /path/to/snapshot
```

## Score completed games and sample decisions

The Python API expects the local colony runner's directory layout. Each game has
`<runs_dir>/<name>/final.json`, a flushed life snapshot under `logs/research/`, and
a log directory under `logs/` containing settings, positions, events, trace decisions
and LLM records. The manifest's `eventsDir` must resolve to that log directory.
An absolute path in the manifest binds the archive to its original location.

Run this example from `agents/src/tools` with two independent games.

```python
from colony_rl.score import score
from colony_rl.returns import estimate, sample

games = {name: score(name, runs_dir="/path/to/runs") for name in ("east", "west")}
draws = sample(estimate(games), count=256, seed=123)
```

- `score` checks for a clean stop, matching served and requested model, control route,
  temperature 0.8, and accepted decisions in both logs. Synthetic runs require
  `allow_mock=True`. An incomplete final turn is excluded unless extinction closed it.
  The result includes IDs, token counts, timestamps and outcomes. It omits prompts
  and model replies.
- `ledger` verifies first products against game transitions. A successful recall or a
  voluntary retained goal earns a small, capped bonus only when a matching first
  follows within eight decisions. This association alone cannot establish causality.
- `estimate` computes undiscounted returns through the end of observation. Eligible
  contemporaries split 20% of first-product credit, with the rest going to the maker.
  Carried players and children under three get no crafting comparison. Unresolved
  child and adult survival outcomes are excluded from their respective comparisons.
  The baseline weights other eligible lives equally within generation and five-year
  age band, including peers from the same game.
- `sample` weights each decision by absolute advantage divided by its game's decision
  count. It merges repeated draws into `multiplicity` and signed `credit`. No
  measurable contrast raises `ValueError`. Use separate held-out games to evaluate
  policy changes.

For the second experiment, `estimate(games, recent=True)` keeps half of the
maker's personal credit uniform and distributes the rest with an eight-decision
half-life leading up to a verified first. The weights average one over that
maker's eligible decisions before and including the milestone. The colony share,
care, survival and information terms stay unchanged. This is a credit assignment
heuristic. Decisions close to an innovation may have been unrelated to it.
