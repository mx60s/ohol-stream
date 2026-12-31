"""Read-only s011 verification. Pass the active container ID, or --self-test locally.

Only numeric delivery evidence leaves the worker. An early check is provisional
until all 15 rounds have elapsed. Historical messages never count as a notice.
"""
import inspect
import json
import re
import subprocess
import sys


def audit(root, expected):
    import hashlib, json
    from pathlib import Path

    assert __debug__
    for name, digest in expected.items():
        p = Path(name)
        assert p.resolve() == p and hashlib.sha256(p.read_bytes()).hexdigest() == digest, name
    state = json.loads((root / "status.json").read_bytes())
    assert state["phase"] == "playing" and not state["failed"] and not state["mock"]
    assert state["model"] == "deepseek/deepseek-v4.1-flash-1214"
    start, end = 62233, 62247
    assert state["checkpoint"]["turn"] == start-1 and state["checkpoint"]["admitted"]
    folder = root / "logs" / Path(state["eventsDir"]).name
    assert folder.is_dir() and folder.resolve() == folder
    expected_people = (1142, 1143, 1147, 1149, 1153)
    by_player = {key: dict(first=None, observed=0, last=0, retry=0, decisions=0) for key in expected_people}
    label = "Recipe correction for Iron Ore:"

    def hits(text):
        # A remark quoting another player or a saved note is not a fresh notice.
        return sum(line.startswith(label) for line in text.splitlines())

    def content(msg):
        body = msg.get("content") or ""
        if isinstance(body, list):
            return "".join(part.get("text","") for part in body if part["type"] == "text")
        return body

    def decisions():
        for path in [*sorted(folder.glob("llm.*.jsonl")), folder/"llm.jsonl"]:
            if not path.is_file():
                continue
            with path.open("rb") as f:
                for line in f:
                    if not line.endswith(b"\n"):
                        continue
                    row = json.loads(line)
                    if "decisionAge" not in row or row.get("kind") not in (None,"decision","error"):
                        continue
                    if row["round"] > end:
                        return
                    if row["round"] >= start:
                        yield row

    other = mismatched = last_round = decisions_seen = late = 0
    for row in decisions():
        decisions_seen += 1
        last_round = max(last_round, row["round"])
        count = hits(row["observation"])
        messages = [m for m in row["messages"] if m.get("role") in ("user","tool")]
        assert messages
        last = hits(content(messages[-1]))
        retry = 0
        # A logged no-call retry appends a fixed reminder after this turn's
        # original request. Keep this case separate from a literal last hit.
        if (row.get("noCallRetry") and len(messages)>1 and
                content(messages[-1]) == "You act only by calling a tool. Call one tool now."):
            retry = hits(content(messages[-2]))
        mismatched += int(count != last + retry)
        person = by_player.get(row["playerId"])
        if person is None:
            other += count + last + retry > 0
            continue
        if count and person["first"] is None:
            person["first"] = row["round"]
            late += int(person["decisions"] > 0)
        person["observed"] += count
        person["last"] += last
        person["retry"] += retry
        person["decisions"] += 1

    delivered = sum(p["observed"] == p["last"] + p["retry"] == 1 for p in by_player.values())
    duplicates = sum(max(0,p["observed"]-1) for p in by_player.values())
    complete = state["turn"] > end
    summary = dict(files=len(expected), round=state["turn"], scanned_through=last_round, complete=complete,
                   decisions=decisions_seen, delivered=delivered, duplicate=duplicates, unexpected=other,
                   mismatched=mismatched, delayed=late, recipients=by_player)
    print(json.dumps(summary,sort_keys=True),flush=True)
    assert not (duplicates or other or mismatched), "Check duplicate, unexpected or unmatched corrections"
    if complete:
        assert last_round == end and delivered == len(expected_people), "Check incomplete notice delivery"
    return summary


def pins():
    import roll_iron as i
    assert __debug__
    info = json.loads(i.RECEIPT.read_bytes())
    marker = info["release"]
    assert marker == json.loads(i.PLAN.read_bytes())
    assert marker["version"] == i.b.digest({k:v for k,v in marker.items() if k!="version"})
    assert marker["parent"] == i.EARLY["version"] and marker["firstSlot"] == 11
    assert marker["turn"] == i.TURN and marker["final"] == i.FINAL and marker["intent"] == i.INTENT
    assert marker["job"] == i.JOB and marker["verified"] and marker["cost"] == 0
    assert info["app"] == i.e.PREDECESSOR["app"] and info["function"] == i.e.PREDECESSOR["function"]
    _, bundle = i.package()
    assert marker["bundle"] == bundle["version"]
    assert marker["files"].keys() == set(bundle["files"]) | {i.e.BRIDGE,i.e.CLONE}
    assert all(marker["files"][k]==v for k,v in bundle["files"].items())
    return {**i.e.CHILD["files"], **i.e.CHILD["spectator"], **i.EARLY["files"], **marker["files"]}


def self_test():
    """In-memory controller-free fixture using throwaway JSONL files only."""
    import hashlib, tempfile
    from pathlib import Path
    from unittest.mock import patch

    with tempfile.TemporaryDirectory() as d:
        root=Path(d).resolve()
        folder=root/"logs"/"s011"
        folder.mkdir(parents=True)
        cfg=dict(phase='playing',failed=False,mock=False,model="deepseek/deepseek-v4.1-flash-1214",
                 checkpoint=dict(turn=62232,admitted=True),turn=62248,eventsDir="s011")
        status=root/"status.json"
        status.write_text(json.dumps(cfg))
        signed={str(status):hashlib.sha256(status.read_bytes()).hexdigest()}
        notice="Recipe correction for Iron Ore: fixture"
        def row(pid,n,observed=True,wire=None,retry=False):
            text=notice if observed else "new result"
            tail=text if wire is None else wire
            msgs=[dict(role="user",content=notice),dict(role="assistant",content=notice),
                  dict(role="tool",content=[dict(type="text",text=tail)])]
            if retry:
                msgs.append(dict(role="user",content="You act only by calling a tool. Call one tool now."))
            return json.dumps(dict(playerId=pid,round=n,decisionAge=21,observation=text,messages=msgs,
                                   noCallRetry=retry))+"\n"
        (folder/"llm.20261231T225840Z.jsonl").write_text(
            row(1234,62232)+row(1142,62233)+row(1143,62233,retry=True)+row(1147,62233))
        path=folder/"llm.jsonl"
        good=row(1149,62234)+row(1153,62234)+row(1142,62235,False)+row(1200,62247,False)
        path.write_text(good+row(1142,62248)+'{"partial":')
        with patch("builtins.print"):
            result=audit(root,signed)
            assert result["delivered"]==5 and result["recipients"][1143]["retry"]==1
            assert result["recipients"][1142]["last"]==1 and result["unexpected"]==0
            for invalid in (good+row(1142,62247), good+row(1234,62247), good+row(1153,62247,False,notice),
                            good.replace(row(1153,62234),row(1153,62234,True,"other")),good.replace(row(1149,62234),"")):
                path.write_text(invalid)
                try:audit(root,signed)
                except AssertionError:pass
                else:raise AssertionError("Bad delivery accepted")
            path.write_text(good)
            try:audit(root,{str(status):"0"*64})
            except AssertionError:pass
            else:raise AssertionError("Changed pin accepted")
    print("Offline checks passed for rotated and current logs, retry, history, scope, reissue, omission and pins.")


if __name__=="__main__":
    if sys.argv[1:]==["--self-test"]:
        self_test()
    else:
        container, = sys.argv[1:]
        assert re.fullmatch("ta-[A-Z0-9]+",container)
        path="/output/v38-89-west/runs/v38-89-west"
        script=("from pathlib import Path\nimport time\n" + inspect.getsource(audit)
                + f"\naudit(Path({path!r}),{pins()!r})\ntime.sleep(.3)")
        result = subprocess.run([sys.executable,"-B","-m","modal","container","exec","--no-pty",container,
                                 "--","python","-BI","-c",script])
        sys.exit(result.returncode)
