"""Read-only cycle audit. Run python3 loop_audit.py SNAPSHOT_DIR [--through ROUND].

Inspect the returned round ranges before labelling a cycle harmful. This tool
does not modify prompts, take actions, assign welfare scores, or print prose.
"""
import argparse
import gzip
import json
import re
from collections import defaultdict
from pathlib import Path

# Keep movement for travel itself. For interactions, a walk before a receipt
# can vary even if the effect is identical. Do not erase changed item counts.
WALK = re.compile(r"^You walked \d+ tiles?(?: to \(-?\d+, -?\d+\))? and ")
TOOLS = {"go", "look", "drop", "use"}


def signature(call, observation):
    """Classify the previous action from the next observation in the same life."""
    name = call["name"]
    if name not in TOOLS:
        return None
    line = observation.partition("\n")[0]
    if not line:
        return None
    if name in {"use", "drop"}:
        if "Nothing happened:" in line:
            line = line[line.index("Nothing happened:"):]
        else:
            line = WALK.sub("You ", line)
    return name, json.dumps(call["arguments"], sort_keys=True), line


def cycle(steps):
    """Require three matching laps. Report the shortest period only."""
    for period in range(1, min(8, len(steps) // 3) + 1):
        lap = steps[-period:]
        if None in lap or lap * 3 != steps[-3 * period:]:
            continue
        if any(line.startswith("Nothing happened:") for _, _, line in lap):
            return period, "failed"
        if len(set(lap)) < 2:
            continue
        tools = {name for name, _, _ in lap}
        if tools == {"go", "look"}:
            return period, "survey"
        if "use" in tools and any(re.search(r"\b(?:took|picked up|put) ", line)
                                  for _, _, line in lap):
            return period, "handling"
    return None


def audit(rows, through):
    pending, history, active = {}, defaultdict(list), {}
    episodes = []
    for row in rows:
        if row["type"] != "decision" or row["round"] > through:
            continue
        player = row["playerId"]
        life = player, row["agentId"], row["lifeIndex"]
        if not row["accepted"]:
            pending.pop(life, None)
            history.pop(life, None)
            active.pop(life, None)
            continue
        prior = pending.get(life)
        body = row["content"].partition("<tool_call>")[2].partition("</tool_call>")[0]
        try:
            call = json.loads(body)
        except ValueError:
            raise ValueError(f"Cannot read accepted call at round {row['round']}") from None
        pending[life] = row["round"], call
        if not prior or prior[1]["name"] == "think":
            continue
        steps = history[life]
        steps.append((prior[0], signature(prior[1], row["observation"])))
        del steps[:-24]
        match = cycle([key for _, key in steps])
        if not match:
            active.pop(life, None)
            continue
        period, kind = match
        episode = active.get(life)
        if not episode or (episode["period"], episode["kind"]) != match:
            episode = dict(player=player, life=f"{life[1]}.{life[2]}", kind=kind, period=period,
                           start=steps[-3 * period][0], detected=row["round"], end=prior[0])
            episodes.append(episode)
            active[life] = episode
        episode["end"] = prior[0]
    return episodes


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("--through", type=int, default=10**9)
    args = parser.parse_args()
    with gzip.open(args.snapshot / "thoughts.jsonl.gz") as source:
        print(json.dumps(audit(map(json.loads, source), args.through), indent=2))
