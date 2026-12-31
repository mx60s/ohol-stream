"""Convert a closed, local natural-map run into the existing colony outcome ledger.

Only the host's final.json closes a pilot. A stopped life (lostAt) is censored,
never dead. Only completed turns are counted, except a final extinction which
can halt the coordinator before it emits the last position. A provider request
is not a decision until it appears in both llm and trace-decisions.
"""
import collections
import hashlib
import json
import math
import re
from pathlib import Path

from .ledger import check, insert, ledger, tool


def _eligible(row, birth, death, last, cutoff):
    pid, turn, t = row["playerId"], row["round"], row["t"]
    check(type(pid) is int and type(turn) is int and turn > 0 and type(t) is int,
          "invalid decision identity")
    if turn > last or t > cutoff:
        return False
    check(pid in birth and birth[pid] <= t, "decision before birth")
    return t <= death.get(pid, cutoff)


def score(name, *, runs_dir, allow_mock=False):
    """Return ledger plus integer-keyed birth/death times and accepted decision index."""
    check(re.fullmatch(r"[a-z][a-z0-9-]{0,62}", name), "invalid pilot id")
    root = Path(runs_dir) / name
    final = json.loads((root / "final.json").read_bytes())
    check(final["id"] == name and final["phase"] == "stopped" and final["failed"] is False
          and final["stopReason"] in {"deadline", "stop-request", "signal", "extinction"},
          "not a cleanly stopped pilot")
    check(final["mock"] is False or (allow_mock and final["mock"] is True), "mock pilot")
    log = Path(final["eventsDir"]).resolve()
    run = final["runId"]
    check(log.parent == (root / "logs").resolve() and log.name.startswith(run + "-")
          and json.loads((log / "settings.json").read_bytes())["runId"] == run,
          "wrong pilot log directory")

    # Fingerprint input artifacts including rotated segments, without retaining
    # the prompts or extended reasoning. This is provenance, not a signature.
    digest = hashlib.sha256()

    def lines(stem):
        parts = sorted(log.glob(stem + ".*.jsonl")) + [log / (stem + ".jsonl")]
        for part in parts:
            digest.update(part.name.encode() + b"\0")
            with part.open("rb") as stream:
                for line in stream:
                    check(line.endswith(b"\n"), "truncated " + stem)
                    digest.update(line)
                    yield json.loads(line)

    clock = {}
    for r in lines("positions"):
        if "turn" in r:
            insert(clock, r["turn"], r["t"])
    check(clock and list(clock) == list(range(1, len(clock) + 1))
          and final["turn"] in (len(clock), len(clock) + 1)
          and list(clock.values()) == sorted(clock.values()) and clock[len(clock)] <= final["now"],
          "missing or inconsistent pilot clock")
    last, cutoff = len(clock), clock[len(clock)]
    if final["stopReason"] == "extinction":
        check(final["alive"] == 0, "extinction with live players")
        last, cutoff = final["turn"], final["now"]

    research = log.parent / "research"
    check((research / "lives.journal.jsonl").stat().st_size == 0, "unflushed life journal")
    raw = (research / "lives.snapshot.json").read_bytes()
    digest.update(raw)
    life = {}
    for r in json.loads(raw):
        check(r["runId"] == run, "foreign life")
        insert(life, r["playerId"], r)
    check(len(life) == final["births"] and sum(r["diedAt"] is not None for r in life.values())
          == final["deaths"] == len(life) - final["alive"], "life count mismatch")

    birth, death, records = {}, {}, []
    for pid, r in life.items():
        # Validate against independent world events in ledger.context below.
        if r["bornAt"] > cutoff:
            continue
        birth[pid] = r["bornAt"]
        if r["diedAt"] is not None and r["diedAt"] <= cutoff:
            death[pid] = r["diedAt"]
        records.append(dict(r, type="life"))
    for e in lines("events"):
        if e["kind"] in {"birth", "death", "action"} and e["t"] <= cutoff:
            records.append(dict(type="worldEvent", event=e))

    accepted = {}
    for r in lines("trace-decisions"):
        if _eligible(r, birth, death, last, cutoff):
            insert(accepted, (r["playerId"], r["round"]), r["agentId"])

    data = []
    carried = set()
    for r in lines("llm"):
        if not r.get("trace"):
            if r.get("kind") == "think" and r["t"] <= cutoff and r["startRound"] <= last:
                fields = ("t", "playerId", "agentId", "lifeIndex", "startRound",
                          "endRound", "outcome", "trigger")
                records.append(dict(type="side", kind="think", **{k: r.get(k) for k in fields},
                                    set={"goal": (r.get("set") or {}).get("goal")}))
            continue
        if not _eligible(r, birth, death, last, cutoff):
            continue
        pid, turn = r["playerId"], r["round"]
        check(accepted.pop((pid, turn), None) == r["agentId"], "unmatched or duplicate decision")
        check(not r.get("traceValidationError") and not r.get("error")
              and r["finishReason"] == "stop" and r["reply"] == r["content"]
              and r["reply"].endswith("</tool_call>"), "invalid trace")
        check(r["servedModel"] == r["requestedModel"] == final["model"]
              and r["routeKind"] == "control" and r["request"]["temperature"] == .8,
              "unexpected decision route")
        check(math.isfinite(r["decisionAge"]) and r["decisionAge"] >= 0
              and all(type(r[k]) is int and r[k] > 0 for k in ("promptTokens", "completionTokens")),
              "invalid decision metadata")
        dec = dict(type="decision", accepted=True, **{k: r[k] for k in
                   ("playerId", "agentId", "lifeIndex", "round", "t", "decisionAge", "content")})
        check(tool(dec), "unparseable decision")
        if any(tool_def["function"]["name"] == "jump" for tool_def in r["request"]["tools"]):
            carried.add((pid, turn))
        records.append(dec)
        data.append([pid, turn, r["t"], r["decisionAge"], r["promptTokens"], r["completionTokens"]])
    check(not accepted and 0 < len(data) <= final["calls"]["decision"], "missing decision log")
    records.append(dict(type="ledger", runId=run, accepted=len(data)))
    db = ledger(dict(runId=run, phase="finished", round=last, sha256=digest.hexdigest(),
                     accepted=len(data)), records)
    counts = collections.Counter(row[0] for row in data)
    check(all(counts[r["playerId"]] == r["decisions"] for r in db["lives"]),
          "decision index and ledger diverge")
    db["snapshot"].update(cutoff=cutoff, stopReason=final["stopReason"], mock=final["mock"],
                          model=final["model"], hostTurn=final["turn"])
    db.update(birth=birth, death=death, data=data, cannotCraft=carried)
    return db
