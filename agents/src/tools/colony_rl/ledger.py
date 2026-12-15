"""Offline, outcome-grounded event ledger for the sentence-student colonies."""
from __future__ import annotations

import argparse
import bisect
import collections
import gzip
import hashlib
import json
import re
from pathlib import Path

# Integer thousandths avoid rounding when credit is accumulated. The fire path,
# excluding ignition itself, is worth less than a single successful ignition.
# Keys describe the actual (hands, tile) before and after a USE, never its request.
N = "nothing"
SCALE = 1000
CARE_AGE = 5
SURVIVAL_AGE = 40
CHILD_POINTS = 10
INFO_STEP = 50
INFO_CAP = 200
INFO_WINDOW = 8
PATH = {
    ("Stone", None, "Sharp Stone", None): ("Sharp Stone", 110),
    ("Sharp Stone", "Straight Branch", "Sharp Stone", "Long Straight Shaft"): ("Long Straight Shaft", 110),
    ("Sharp Stone", "Long Straight Shaft", "Sharp Stone", "Short Shaft"): ("Short Shaft", 110),
    ("Sharp Stone", "Small Curved Branch", "Sharp Stone", "Small Curved Shaft"): ("Small Curved Shaft", 110),
    ("Milkweed Stalk", "Milkweed Stalk", N, "Thread"): ("Thread", 165),
    ("Thread", "Thread", N, "Rope"): ("Rope", 220),
    ("Rope", "Small Curved Shaft", N, "Bow Drill Bow"): ("Bow Drill Bow", 330),
    ("Short Shaft", "Bow Drill Bow", N, "Fire Bow Drill"): ("Fire Bow Drill", 550),
    ("Rope", "Short Shaft", N, "Tied Short Shaft"): ("Tied Short Shaft", 220),
    ("Sharp Stone", "Tied Short Shaft", N, "Stone Hatchet"): ("Stone Hatchet", 550),
    ("Fire Bow Drill", "Long Straight Shaft", "Fire Bow Drill", "Ember Shaft"): ("Ember Shaft", 660),
    ("Leaf", "Ember Shaft", "Ember Leaf", "Long Straight Shaft"): ("Ember Leaf", 1650),
    ("Ember Leaf", "Juniper Tinder", "Leaf", "Smoldering Tinder"): ("Smoldering Tinder", 2750),
    ("Kindling", "Burning Tinder", N, "Fire"): ("Fire", 8800),
}
WOOD = {"Stakes", "Short Shaft", "Long Straight Shaft", "Small Curved Shaft", "Yew Shaft",
        "Straight Branch", "Small Curved Branch", "Yew Branch"}
OTHER = {
    ("Flint Chip", "Long Straight Shaft", "Flint Chip", "Wooden Tongs"): "Wooden Tongs",
    ("Sharp Stone", "Flint", "Sharp Stone", "Flint Chips"): "Flint Chips",
    ("Thread", "Harvested Tule", N, "Tule Stumps with Basket"): "Basket",
    ("Reed Bundle", "Harvested Tule", N, "Tule Stumps with Basket"): "Basket",
    ("Rope", "Long Straight Shaft", N, "Tied Long Shaft"): "Tied Long Shaft",
    ("Sharp Stone", "Tied Long Shaft", N, "Stone Hoe"): "Stone Hoe",
    ("Stone", "Clay", "Stone", "Wet Clay Bowl"): "Wet Clay Bowl",
    ("Skewer", "Clay", "Skewer", "Clay with Nozzle"): "Clay with Nozzle",
    ("Small Curved Branch", "Wheat Sheaf", "Small Curved Branch", "Threshed Wheat"): "Threshed Wheat",
    ("Thread", "Yew Shaft", N, "Fishing Pole without Hook"): "Fishing Pole without Hook",
}
NOTE = re.compile(r"^\(the Smoldering Tinder at \((-?\d+),(-?\d+)\) had become Burning Tinder\) ")
TILE = re.compile(r"use: tile \((-?\d+),(-?\d+)\) ([\w ()/\-]+) -> ([\w ()/\-]+)")
WEAR = re.compile(r" \(\d+/\d+ left\)$")
HAZARD = re.compile(
    r" \(your path passed within \d+ tiles? of a [\w ]+ at \(-?\d+,-?\d+\); no safer way around\)$")
GOAL_TERMS = re.compile(r"\b(?:" + "|".join(re.escape(v) for v in sorted(
    {k for k, _ in PATH.values()} | set(OTHER.values()) | {"Kindling", "Flint-tipped Bow Drill"},
    key=len, reverse=True)) + r")\b", re.I)


def check(ok, explanation):
    if not ok:
        raise ValueError(explanation)


def transition(e):
    """Parse only Body.summarize successes, with an exact action envelope and hand check."""
    d = e["data"]
    a = d.get("action", {})
    if e["kind"] != "action" or a.get("type") != "use":
        return
    x, y = a.get("x"), a.get("y")
    if type(x) is not int or type(y) is not int:
        return
    desc = f'use "{a["target"]}"' if a.get("target") else f"use ({x}, {y})"
    prefix = desc + " -> "
    if not e["text"].startswith(prefix):
        return
    body = HAZARD.sub("", e["text"][len(prefix):])
    timer = NOTE.match(body)
    if timer:
        if tuple(map(int, timer.groups())) != (x, y):
            return
        body = body[timer.end():]
    before, after = d.get("heldBefore"), d.get("heldAfter")
    if not before or not after:
        return
    if body == "use: holding Stone -> Sharp Stone" and (before, after) == ("Stone", "Sharp Stone"):
        return before, None, after, None
    if before != after:
        hand = f"; holding {before} -> {after}"
        if not body.endswith(hand):
            return
        body = body[:-len(hand)]
    m = TILE.fullmatch(body)
    if not m or tuple(map(int, m.groups()[:2])) != (x, y):
        return
    tile, result = m.groups()[2:]
    if timer and tile != "Burning Tinder":
        return
    return WEAR.sub("", before), tile, WEAR.sub("", after), result


def classify(change):
    if change in PATH:
        product, value = PATH[change]
        return ("ignition" if product == "Fire" else "precursor"), product, value
    if change in OTHER:
        return "innovation", OTHER[change], 110
    if change:
        held, tile, final, result = change
        if held == "Stone Hatchet" and tile in WOOD and result == "Kindling" and final in (
                "Stone Hatchet", "Broken Small Stone Tool"):
            return "precursor", "Kindling", 550


def outcome(age, death_age, threshold):
    # decisionAge is a numeric observation. Death reports may be rounded to 2 decimals.
    if age >= threshold or (death_age is not None and death_age > threshold):
        return "reached"
    if death_age is not None and death_age < threshold:
        return "died_before"
    return "unresolved"


def tool(x):
    if not x.get("accepted"):
        return None
    try:
        call = json.loads(x["content"].rsplit("<tool_call>", 1)[1].split("</tool_call>", 1)[0])
        return call["name"]
    except (KeyError, IndexError, ValueError, TypeError):
        return None


def insert(table, key, record):
    check(key not in table, f"duplicate identity {key}")
    table[key] = record


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def snapshot(path):
    source = path / "thoughts.jsonl.gz"
    meta = json.loads((path / "snapshot.json").read_bytes())
    check(meta["sha256"] == digest(source), "snapshot hash mismatch")
    with gzip.open(source) as f:
        result = ledger(meta, (json.loads(line) for line in f))
    return result


def context(meta, records):
    # Live extraction reads different files at different times. Limit it to the last
    # complete clock entry within the advertised round. Finished files need no trim.
    lives, births, deaths, decisions, sides, actions, clocks = {}, {}, {}, {}, {}, {}, {}
    control = None
    for x in records:
        kind = x["type"]
        pid = x.get("playerId")
        if kind == "life":
            insert(lives, pid, x)
        elif kind == "clock":
            insert(clocks, x["turn"], x["t"])
        elif kind == "ledger":
            check(control is None, "multiple run summaries")
            control = x
        elif kind == "decision":
            insert(decisions, (pid, x["round"]), {k: x[k] for k in
                                                  ("t", "round", "decisionAge", "agentId", "lifeIndex", "accepted")} | {"tool": tool(x)})
        elif kind == "side" and x["kind"] == "think":
            insert(sides, (pid, x["startRound"]), {k: x.get(k) for k in
                                                   ("t", "agentId", "lifeIndex", "outcome", "trigger", "endRound")} |
                   {"goal": (x.get("set") or {}).get("goal") or ""})
        elif kind == "worldEvent":
            e = x["event"]
            if e["kind"] == "action":
                insert(actions, e["seq"], e)
            elif e["kind"] in ("birth", "death"):
                insert(births if e["kind"] == "birth" else deaths, e["playerId"], e)
    check(control and control["runId"] == meta["runId"], "run id mismatch")
    check(sum(d["accepted"] for d in decisions.values()) ==
          control["accepted"] == meta["accepted"], "decision count mismatch")
    finish = meta["phase"] == "finished"
    cut = float("inf") if finish else clocks[meta["round"]]
    # A live life row can be behind a death record. Prefer the event, never infer
    # that a lost life died, and never use a later partially captured death.
    births = {k: v for k, v in births.items() if v["t"] <= cut}
    lives = {k: v for k, v in lives.items() if v["bornAt"] <= cut}
    deaths = {k: v for k, v in deaths.items() if v["t"] <= cut}
    check(set(births) == set(lives) and set(deaths) <= set(lives), "unmatched life records")
    index = {}
    for pid, life in lives.items():
        b = births[pid]
        bd = b["data"]
        check(type(pid) is int and life["lifeId"] == f'{meta["runId"]}:{pid}', "wrong life id")
        check((life["bornAt"], life["agentId"], pid, life["lifeIndex"], life["generation"], life["motherPlayerId"]) ==
              (b["t"], b["agentId"], bd["playerId"], bd["lifeIndex"], bd["generation"], bd["motherId"]), "birth mismatch")
        check(bd["eve"] is (life["generation"] == 1), "founder mismatch")
        mom = life["motherPlayerId"]
        if bd["eve"]:
            check(mom is None and life["motherLifeId"] is None, "founder has mother")
        else:
            check(mom in lives and lives[mom]["lifeId"] == life["motherLifeId"], "invalid mother")
            check(lives[mom]["generation"] + 1 == life["generation"] and lives[mom]["bornAt"] < life["bornAt"]
                  and births[mom]["data"]["female"] is True and (mom not in deaths or deaths[mom]["t"] >= life["bornAt"]), "impossible mother")
        de = deaths.get(pid)
        if de:
            check(de["agentId"] == life["agentId"] and de["data"]["playerId"]
                  == pid and de["t"] >= life["bornAt"], "death mismatch")
        if life["diedAt"] is not None and life["diedAt"] <= cut:
            check(de and de["t"] == life["diedAt"] and de["data"]
                  ["age"] == life["ageAtDeath"], "death age mismatch")
        elif finish:
            check(not de, "unrecorded death")
        insert(index, (life["agentId"], life["lifeIndex"]), pid)
    by_pid = collections.defaultdict(list)
    for (pid, rnd), d in decisions.items():
        if d["t"] > cut or (not finish and rnd > meta["round"]):
            continue
        check(index.get((d["agentId"], d["lifeIndex"])) ==
              pid and pid in lives, "decision belongs to another life")
        if pid in deaths and d["t"] > deaths[pid]["t"]:
            continue
        by_pid[pid].append(d)
    for ds in by_pid.values():
        ds.sort(key=lambda x: (x["t"], x["round"]))
    events = []
    for _, e in sorted(actions.items()):
        if e["t"] > cut:
            continue
        pid = e["playerId"]
        check(pid in lives and e["agentId"] == lives[pid]["agentId"]
              and e["t"] >= lives[pid]["bornAt"], "unmatched world action")
        if pid not in deaths or e["t"] <= deaths[pid]["t"]:
            events.append(e)
    return lives, births, deaths, by_pid, sides, events


def information(e, side, decision):
    a = e["data"]["action"]
    kind = a["type"]
    if kind == "recall":
        topic = a.get("what")
        if topic and e["text"] == f'recall "{topic}" -> recalled "{topic}"':
            return {topic.strip().casefold()}, "recall"
    elif kind == "think" and side:
        th = e["data"].get("think", {})
        if (th.get("startRound") == decision["round"] and side["endRound"] == th["endRound"]
                and th["outcome"] == side["outcome"] == "kept"
                and decision["t"] <= side["t"] <= e["t"]
                and side["agentId"] == decision["agentId"] and side["lifeIndex"] == decision["lifeIndex"]
                and th["trigger"] == side["trigger"]):
            return {m.group(0).casefold() for m in GOAL_TERMS.finditer(side["goal"])}, side["trigger"]
    return set(), None


def assign_credit(inputs, pid, event, step, cap_used):
    """One recent successful lookup or voluntary kept goal, at most once per first."""
    if step is None:
        return None
    prior = [r for r in inputs if r["playerId"] == pid and 1 <= step - r["step"] <= INFO_WINDOW]
    exact = [r for r in prior if event["product"].casefold() in r["topics"]]
    event["recentInformation"] = len(prior)
    event["matchedInformation"] = len(exact)
    for r in reversed(exact):
        if not r["used"] and r["source"] in ("recall", "voluntary") and cap_used[pid] < INFO_CAP:
            cap_used[pid] += INFO_STEP
            r["used"] = True
            return {"seq": r["seq"], "round": r["round"], "tool": r["kind"],
                    "distance": step - r["step"], "points": INFO_STEP / SCALE}
    return None


def ledger(meta, records):
    lives, births, deaths, ds, sides, events = context(meta, records)
    totals = collections.defaultdict(collections.Counter)
    children, milestones, inputs = [], [], []
    outcomes, counts, cap, detail = {}, collections.Counter(), collections.Counter(), {}
    for pid, v in sorted(lives.items()):
        death = deaths.get(pid)
        death_age = death["data"]["age"] if death else None
        observed_age = max([births[pid]["data"]["age"]] + [d["decisionAge"] for d in ds[pid]])
        outcomes[pid] = outcome(observed_age, death_age, CARE_AGE)
        check(not (death_age is not None and death_age < CARE_AGE <= observed_age), "conflicting age evidence")
        mom = v["motherPlayerId"]
        if mom is not None:
            reached = outcomes[pid] == "reached"
            ev = next((d for d in ds[pid] if d["decisionAge"] >= CARE_AGE), None)
            children.append(dict(child=pid, mother=mom, outcome=outcomes[pid], points=CHILD_POINTS if reached else 0,
                                 childEvidenceRound=ev["round"] if ev else None, deathSeq=death["seq"] if death else None))
            totals[mom][outcomes[pid]] += 1
        detail[pid] = dict(playerId=pid, lifeId=v["lifeId"], agentId=v["agentId"], lifeIndex=v["lifeIndex"],
                           generation=v["generation"], decisions=len(ds[pid]), deathAge=death_age,
                           cause=death["data"].get("reason") if death else None,
                           ageObserved=round(observed_age, 4), survival40=outcome(observed_age, death_age, SURVIVAL_AGE),
                           rightCensored=not bool(death))
    times = {pid: [d["t"] for d in ds[pid]] for pid in lives}
    matched = set()
    near = collections.Counter()
    window = collections.defaultdict(list)
    for e in events:
        pid, data = e["playerId"], e["data"]
        kind = data.get("action", {}).get("type")
        stats = totals[pid]
        step = bisect.bisect_right(times[pid], e["t"])
        dec = ds[pid][step - 1] if step else None
        if not dec or dec["tool"] != kind or (pid, step) in matched:
            dec, step = None, None
        else:
            matched.add((pid, step))
        if kind == "pick_up_baby" and data.get("heldBefore") == N:
            baby = re.fullmatch(r"baby #(\d+)", data.get("heldAfter") or "")
            if baby:
                target = int(baby[1])
                if target in lives and lives[target]["bornAt"] <= e["t"] and (
                        target not in deaths or deaths[target]["t"] >= e["t"]):
                    stats["ownPickups" if lives[target]["motherPlayerId"] == pid else "otherPickups"] += 1
        if kind in ("recall", "think"):
            stats[kind] += 1
            if dec:
                topics, source = information(e, sides.get((pid, dec["round"])), dec)
                inputs.append(dict(seq=e["seq"], playerId=pid, kind=kind, source=source,
                                   topics=topics, step=step, round=dec["round"], used=False))
                window[pid].append(inputs[-1])
            continue
        if kind != "use":
            continue
        stats["uses"] += 1
        delta = transition(e)
        result = classify(delta)
        if not result:
            continue
        category, product, amount = result
        counts[product] += 1
        stats["verified"] += 1
        if step is not None:
            recent = window[pid] = [r for r in window[pid] if 1 <= step - r["step"] <= INFO_WINDOW]
            for r in recent:
                near[r["kind"] + "NearbyPairs"] += 1
                if product.casefold() in r["topics"]:
                    near[r["kind"] + "MatchedPairs"] += 1
                    r["linked"] = True
        if counts[product] != 1:
            continue
        stats["firsts"] += 1
        stats[category] += amount
        ev = dict(seq=e["seq"], t=e["t"], playerId=pid, category=category, product=product,
                  round=dec["round"] if dec else None, points=amount / SCALE, change=delta)
        ev["information"] = assign_credit(inputs, pid, ev, step, cap)
        milestones.append(ev)
    for pid, record in detail.items():
        s = totals[pid]
        care_keys = ("reached", "died_before", "unresolved", "ownPickups", "otherPickups")
        record["care"] = {k: s[k] for k in care_keys}
        record["productivity"] = {k: s[k] for k in ("uses", "verified", "firsts", "think", "recall")}
        points = {k: s[k] for k in ("precursor", "ignition", "innovation")}
        points.update(family=CHILD_POINTS * SCALE * s["reached"], information=cap[pid])
        record["points"] = {k: n / SCALE for k, n in points.items()}
        record["points"]["observed"] = sum(points.values()) / SCALE
        record["incomplete"] = record["rightCensored"] or bool(s["unresolved"])
    summary = {
        "lives": len(lives), "deaths": len(deaths), "censored": len(lives) - len(deaths),
        "children": len(children), "childrenTo5": sum(c["outcome"] == "reached" for c in children),
        "childrenUnresolved": sum(c["outcome"] == "unresolved" for c in children),
        "survival40": dict(collections.Counter(r["survival40"] for r in detail.values())),
        "verifiedTransformations": sum(counts.values()), "innovations": len(milestones),
        "associations": sum(bool(ev.get("recentInformation")) for ev in milestones),
        "credited": dict(collections.Counter(ev["information"]["tool"] for ev in milestones if ev["information"])),
        "uses": sum(t["uses"] for t in totals.values()),
        "recalls": sum(t["recall"] for t in totals.values()), "thinks": sum(t["think"] for t in totals.values()),
        "ownPickups": sum(t["ownPickups"] for t in totals.values()),
        "otherPickups": sum(t["otherPickups"] for t in totals.values()),
        "occurrences": dict(counts),
        "informationDiagnostics": dict(near),
        "callsWithMatchingOutcome": dict(collections.Counter(r["kind"] for r in inputs if r.get("linked"))),
        "namedVoluntaryGoals": sum(r["source"] == "voluntary" and bool(r["topics"]) for r in inputs),
        "completedNamedRecalls": sum(r["source"] == "recall" for r in inputs)
    }
    return dict(snapshot={k: meta[k] for k in ("runId", "phase", "round", "sha256")}, summary=summary,
                milestones=milestones, children=children, lives=list(detail.values()))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshots", nargs="+", type=Path, help="one or more snapshot directories")
    for path in parser.parse_args().snapshots:
        report = snapshot(path)
        print(json.dumps({"snapshot": report["snapshot"], "summary": report["summary"]}, allow_nan=False))


if __name__ == "__main__":
    main()
