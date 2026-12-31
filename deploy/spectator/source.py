"""Project the current game logs into a public frame. Only confirmed observations cross this boundary."""

import functools
import json
import math
import os
import re
import stat
import subprocess
from pathlib import Path

AGENT = re.compile(r"a(?:[0-9]{2}|100)")
NAME = re.compile(r"[A-Z' -]{1,80}")
# Speech here is the game server's public utterance, never submitted text.
SPEECH = re.compile(r"""[A-Z0-9 .,!?'"():\-/+&]{1,200}""")
PRIVATE = re.compile(
    r"\b(?:BEARER|PASSWORD|AUTHORIZATION|PRIVATE KEY|API KEY|SECRET|SYSTEM PROMPT|CHAIN OF THOUGHT|DEVELOPER MESSAGE|INTERNAL REASONING|RAW REPLY|IGNORE PREVIOUS INSTRUCTIONS|YOUR SAVED NOTES|YOUR EARLIER YEARS|YOUR GOAL|YOUR NOTES|LOCALHOST)\b|(?:SK|HF|GH\w)[-_][A-Z0-9_-]{12,}|[A-Z0-9_-]{32,}|(?:HTTPS?|FILE|FTP):|WWW\.|/USERS/|/HOME/|/OPT/|/TMP/|/ROOT/|/OUTPUT/|/SERIES/|/DATA/|127\.0\.0\.1",
    re.I,
)
EMOTES = frozenset(
    "happy mad angry sad devious joy blush hubba ill yoohoo hmph love oreally shock point wait wave here upyours".split()
)
PUBLIC_VERBS = frozenset("look jump go use drop eat wear undress give use_on_person pick_up_baby emote wait".split())
SHAPES = frozenset("rose wildrose milkweed cactus squash daisy tulip poppy iris lily forgetmenot".split())
COLORS = frozenset("red orange yellow white pink purple blue".split())
TILE = re.compile(r"tile \((-?\d{1,8}),\s*(-?\d{1,8})\) (.+?) -> (.+)")
HAND = re.compile(r"holding (.+?) -> (.+)")
MEAL = re.compile(r"ate (.+?); food (\d{1,4}) -> (\d{1,4})/(\d{1,4})")


def number(x):
    return x if type(x) in (int, float) and abs(x) < 2**53 and math.isfinite(x) else None


def integer(x):
    return x if type(x) is int and abs(x) < 2**53 else None


def position(x, y):
    return all(integer(i) is not None and abs(i) <= 10_000_000 for i in (x, y)) and (x, y) != (1977, 1977)


def safe_name(s):
    return s if type(s) is str and NAME.fullmatch(s) and not PRIVATE.search(s) else None


def is_segment(run, name):
    return re.fullmatch(re.escape(run) + r"-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z", name) is not None


def regular(path):
    st = path.lstat()
    if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or path.resolve() != path:
        raise ValueError("Unexpected source path")
    return st


def load(path):
    if regular(path).st_size > 32 * 1024**2:
        raise ValueError("Large metadata file")
    return json.loads(path.read_bytes())


def reverse_rows(folder, stem, limit):
    """Bounded newest-first JSONL tail including rotations. Ignore incomplete appends."""
    live = folder / (stem + ".jsonl")
    stamp = re.compile(re.escape(stem) + r"\.(\d{8}T\d{6}Z)(?:-(\d+))?\.jsonl")
    old = []
    for p in folder.iterdir():
        if m := stamp.fullmatch(p.name):
            old.append(((1, m[1], int(m[2] or 1)), p))
        elif m := re.fullmatch(re.escape(stem) + r"\.jsonl\.(\d+)", p.name):
            old.append(((0, "", -int(m[1])), p))
    for path in [live] + [p for _, p in sorted(old, reverse=True)]:
        before = regular(path)
        with path.open("rb") as f:
            opened = os.fstat(f.fileno())
            if (opened.st_dev, opened.st_ino) != (before.st_dev, before.st_ino):
                raise ValueError("Rotating log")
            end = opened.st_size
            rest = b""
            tail = True
            while end and limit:
                count = min(end, limit, 128 * 1024)
                end -= count
                limit -= count
                f.seek(end)
                chunk = f.read(count)
                if len(chunk) != count:
                    raise ValueError("Incomplete read")
                rows = (chunk + rest).split(b"\n")
                if tail:
                    rows.pop()  # only process completed records
                    if not rows:
                        continue
                    tail = False
                rest = rows.pop(0) if end else b""
                for line in reversed(rows):
                    if line:
                        yield json.loads(line)
        if not limit:
            break


def roster(root, run, now, public):
    def life_id(pid):
        return public + ":" + str(pid) if integer(pid) and pid > 0 else None

    snapshot = root / "lives.snapshot.json"
    stamp = regular(snapshot)
    rows = load(snapshot)
    journal = root / "lives.journal.jsonl"
    if journal.exists():
        if regular(journal).st_size > 32 * 1024**2:
            raise ValueError("Large journal")
        with journal.open("rb") as f:
            for line in f:
                if line.endswith(b"\n") and line.strip():
                    rows.append(json.loads(line))
    if regular(snapshot).st_ino != stamp.st_ino:
        raise ValueError("Rotating lives")
    latest = {r["playerId"]: r for r in rows if r.get("runId") == run}
    out = {}
    for p, r in latest.items():
        if not (life_id(p) and r["lifeId"] == run + ":" + str(p) and AGENT.fullmatch(r["agentId"])):
            raise ValueError("Invalid identity")
        if r["bornAt"] > now:
            continue
        d = {
            k: number(r.get(k))
            for k in (
                "lifeIndex",
                "playerId",
                "displayId",
                "motherPlayerId",
                "generation",
                "bornAt",
                "ageAtBirth",
                "birthX",
                "birthY",
                "timeScale",
                "updatedAt",
            )
        }
        death = integer(r.get("diedAt"))
        lost = integer(r.get("lostAt"))
        death = death if death and death <= now else None
        lost = lost if lost and lost <= now else None
        reason = r.get("deathReason")
        d.update(
            agentId=r["agentId"],
            lifeId=life_id(p),
            runId=public,
            name=safe_name(r.get("name")),
            female=r.get("female") if type(r.get("female")) is bool else None,
            motherLifeId=life_id(d["motherPlayerId"]),
            childLifeIds=[],
            diedAt=death,
            lostAt=lost,
            ageAtDeath=number(r.get("ageAtDeath")) if death else None,
            deathReason=reason
            if death and type(reason) is str and re.fullmatch("age|hunger|killed_[0-9]+|disconnected|quit", reason)
            else None,
            status="dead" if death else "lost" if lost else "alive",
        )
        eve = int(r["lineageId"].removeprefix(run + ":"))
        if not life_id(eve) or r["lineageId"] != run + ":" + str(eve):
            raise ValueError("Invalid founder")
        d["lineageId"] = life_id(eve)
        flower = r.get("flower") or {}
        if flower.get("shape") in SHAPES and flower.get("color") in COLORS:
            shape = flower["shape"]
            label = {
                "wildrose": "wild rose",
                "cactus": "cactus flower",
                "squash": "squash blossom",
                "forgetmenot": "forget-me-not",
            }.get(shape, shape)
            d["flower"] = dict(shape=shape, color=flower["color"], label=flower["color"] + " " + label)
        out[p] = d
    for d in out.values():
        if d["motherPlayerId"] in out:
            out[d["motherPlayerId"]]["childLifeIds"].append(d["lifeId"])
    return out


def object_text(raw, names):
    # Map through the frozen server catalogue. Retain only recognized use
    # counters, and recognized items inside containers. A free-text label,
    # e.g. the contents of a note, is never copied through.
    def item(name):
        if name in names:
            return name
        m = re.fullmatch(r"(.+) \((\d{1,4})/(\d{1,4}) left\)", name)
        if m and m[1] in names and 0 <= int(m[2]) <= int(m[3]):
            return f"{m[1]} ({int(m[2])}/{int(m[3])} left)"

    head, sep, contents = raw.partition(" containing ")
    label = item(head)
    if not label or not sep:
        return label
    out = []
    for chunk in contents.split(", "):
        match = re.fullmatch(r"(?:(\d{1,3}) )?(.+?)(?: \(with (\d{1,3}) inside\))?", chunk)
        if not match or not (thing := item(match[2])):
            return
        out.append(
            (str(int(match[1])) + " " if match[1] else "")
            + thing
            + (" (with " + str(int(match[3])) + " inside)" if match[3] else "")
        )
    return label + " containing " + ", ".join(out)


def action_result(verb, text, data, names):
    """Rebuild native body.summarize results for the viewer's describeAction.
    Never emit a command's input, its submitted notes, or verbatim result text.
    """
    if type(text) is not str or len(text) > 1200 or verb not in ("use", "drop", "eat"):
        return
    result = text.partition(" -> ")[2]
    if verb == "eat":
        m = MEAL.fullmatch(result)
        if m and (food := object_text(m[1], names)) and food != "nothing":
            return f"eat -> ate {food}; food {int(m[2])} -> {int(m[3])}/{int(m[4])}"
        return
    if not result.startswith(verb + ": "):
        return
    parts = result[len(verb) + 2 :].split("; ")
    if len(parts) > 2:
        return
    rendered = []
    prefix = verb
    for i, part in enumerate(parts):
        if i == 0 and (m := TILE.fullmatch(part)):
            x, y = int(m[1]), int(m[2])
            if not position(x, y):
                return
            prefix = f"{verb} ({x}, {y})"
            which = f"tile ({x},{y})"
            before, after = m[3], m[4]
        elif i == len(parts) - 1 and (m := HAND.fullmatch(part)):
            which = "holding"
            before, after = m[1], m[2]
            if (before, after) != (data.get("heldBefore"), data.get("heldAfter")):
                return
        else:
            return
        a, b = object_text(before, names), object_text(after, names)
        if not a or not b or a == b:
            return
        rendered.append(f"{which} {a} -> {b}")
    return f"{prefix} -> {verb}: " + "; ".join(rendered)


def public_event(row, people, names):
    kind = row.get("kind")
    if kind not in ("birth", "death", "action", "say"):
        return
    p = integer(row.get("playerId"))
    person = people.get(p)
    if not person or row.get("agentId") != person["agentId"] or not integer(row["seq"]) or not integer(row["t"]):
        return
    data = row.get("data") or {}
    extra = {"playerId": p}
    if kind == "say":
        text = row.get("text")
        if type(text) is not str or not SPEECH.fullmatch(text) or PRIVATE.search(text):
            return
        if position(data.get("x"), data.get("y")):
            extra.update(x=data["x"], y=data["y"])
        if type(data.get("heardBy")) is list:
            extra["heardBy"] = [a for a in data["heardBy"][:100] if type(a) is str and AGENT.fullmatch(a)]
    elif kind == "action":
        verb = (data.get("action") or {}).get("type")
        if verb not in PUBLIC_VERBS:
            return
        if verb == "emote":
            # Expose a gesture only after the game confirms it. Never publish its raw arguments.
            gesture = data["action"].get("name")
            if (
                type(gesture) is not str
                or gesture not in EMOTES
                or row.get("text") != f'emote {gesture} -> you made the "{gesture}" emote; people near you see it'
            ):
                return
            text = "emote " + gesture
            extra["emote"] = gesture
        else:
            text = action_result(verb, row.get("text"), data, names) or verb.replace("_", " ")
        extra["command"] = verb
    elif kind == "birth":
        text = (person["name"] or "A child") + " was born."
        extra.update(
            motherId=person["motherPlayerId"], eve=person["motherPlayerId"] is None, generation=person["generation"]
        )
    else:
        text = (person["name"] or "Someone") + " died."
        extra.update(reason=person["deathReason"], age=person["ageAtDeath"])
    return dict(
        seq=row["seq"],
        t=row["t"],
        kind=kind,
        playerId=p,
        agentId=person["agentId"],
        name=person["name"],
        text=text,
        data=extra,
    )


# Match the numeric fields from the last game observation, never text inside
# a JSON string. Do not derive food capacity from a displayed or rounded age.
METER = re.compile(
    rb'(?<!\\)"age":\d+,"cap":(\d{1,4}),"heat":-?\d+,"births":\d+,"kids":(?:null|\[[0-9,]*\]),"speech":(?:null|\d+),"food":(\d{1,4}),'
)


def recent_body(root, run, who, now):
    path = root / "agent-state" / (run + "-" + who["agentId"] + ".json")
    try:
        if regular(path).st_size > 2 * 1024**2:
            return None, None
        with path.open("rb") as f:
            header = f.read(512).split(b'"history"', 1)[0]
            saved = int(re.search(rb'"savedAt":(\d+)', header)[1])
            if abs(now - saved) > 30000 or int(re.search(rb'"playerId":(\d+)', header)[1]) != who["playerId"]:
                return None, None
            food = int(re.search(rb'"body":\{"x":-?\d+,"y":-?\d+,"food":(\d{1,4}),', header)[1])
            # The head and tail must come from one open file, even if the
            # game saves a newer snapshot in between. No private text decoded.
            f.seek(0)
            fields = METER.findall(f.read(2 * 1024**2))
        if len(fields) == 1:
            cap, seen = map(int, fields[0])
            if 0 < cap <= 999 and food <= cap and seen <= cap:
                return food, cap
        return food, None
    except (OSError, ValueError, TypeError):
        return None, None


BRIDGE = [
    "node",
    "--no-warnings",
    "--experimental-transform-types",
    str(Path(__file__).resolve().parent / "engine" / "bridge.mts"),
]
NODE_ENV = {"PATH": os.environ["PATH"], "OHOL_NO_DOTENV": "1"}


@functools.cache
def catalog():
    return json.loads(subprocess.check_output([*BRIDGE, "--catalog"], env=NODE_ENV, timeout=30))


def tiles(folder, turn, people):
    top = 0
    cells = {}
    for r in reverse_rows(folder, "tiles", 32 * 1024**2):
        n = r["turn"]
        if n > turn:
            continue
        if not top:
            top = n
        if n < top - top % 100 or n < turn - 100:
            break
        pid = r["playerId"]
        if pid not in people or r["agentId"] != people[pid]["agentId"] or not position(r["x"], r["y"]):
            continue
        for cell in r["tiles"]:
            x, y, biome, floor, obj = cell[:5]
            if not position(x, y) or any(integer(i) is None for i in (biome, floor, obj)):
                continue
            distance = max(abs(r["x"] - x), abs(r["y"] - y))
            if distance > 8:
                continue
            rank = (-n, distance, pid)
            if (x, y) not in cells or rank < cells[x, y][0]:
                cells[x, y] = (rank, [x, y, biome, floor, obj])
    return [row for _, row in cells.values()]


class Source:
    def __init__(self, root, resolved):
        self.root = Path(root).resolve()
        self.name = resolved["name"]
        self.public = "colony-" + self.name
        self.mock = resolved.get("mock", False)
        self.prefix = resolved["env"]["RUN_ID"]
        self.model = resolved["env"].get("LLM_MODEL_NAME") or resolved["env"]["LLM_MODEL"]
        self.count = int(resolved["env"]["AGENT_COUNT"])
        self.clock = {k: v for k, v in resolved["env"].items() if k in ("TURN_CLOCK", "TURN_GAME_S", "TIME_SCALE")}
        self.run = resolved["resume"]["runId"] if resolved.get("resume") else None
        self.objects = None
        self.names = catalog()
        self.labels = frozenset(self.names.values()) | {"nothing"}
        self.cached = None
        self.stamp = None

    def read(self):
        try:
            return self.frame()
        except (OSError, ValueError, KeyError, TypeError, IndexError, AttributeError):
            # A rotation, partial write or inconsistent roster delays one poll.
            return None

    def frame(self):
        d = self.root
        s = load(d / ("final.json" if (d / "final.json").exists() else "status.json"))
        if (
            s["id"] != self.name
            or s.get("mock", False) is not self.mock
            or s["phase"] not in ("playing", "stopped")
        ):
            return None
        run = s["runId"]
        if not re.fullmatch(re.escape(self.prefix) + r"-r[0-9]+-[a-z0-9]+", run) or (self.run and self.run != run):
            return None
        part = Path(s["eventsDir"]).name
        folder = d / "logs" / part
        if not is_segment(run, part) or folder.resolve() != folder:
            return None
        sample = next(
            (r for r in reverse_rows(folder, "positions", 1024**2) if r.get("turn") and "players" in r), None
        )
        if not sample:
            return None
        now, turn = integer(sample["t"]), integer(sample["turn"])
        if not now or not turn or turn <= (s.get("checkpoint") or {}).get("turn", 0):
            return None
        stamp = (part, now, turn, s["phase"])
        if self.stamp == stamp:
            return self.cached
        research = d / "logs/research"
        people = roster(research, run, now, self.public)
        recent = []
        for row in reverse_rows(folder, "events", 4 * 1024**2):
            if row.get("t", 0) > now:
                continue
            event = public_event(row, people, self.labels)
            if event:
                recent.append(event)
            if len(recent) >= 300:
                break
        recent.reverse()
        acts = {e["playerId"]: e["text"] for e in recent if e["kind"] == "action"}
        said = {e["playerId"]: e["text"] for e in recent if e["kind"] == "say"}
        players = []
        carried = {-r[4]: r[1:3] for r in sample["players"] if r[4] < 0 and position(*r[1:3])}
        living = [r for r in people.values() if r["status"] == "alive"]
        for pid, x, y, age, held, moving in sample["players"]:
            life = people.get(pid)
            if not life:
                return None
            if life["status"] != "alive":
                continue
            if pid in carried:
                x, y = carried[pid]
            if not position(x, y) or number(age) is None or integer(held) is None:
                continue
            label = None
            if held < 0:
                label = "baby: " + ((people.get(-held) or {}).get("name") or "unnamed")
            elif held > 0:
                label = self.names.get(str(held))
            st = (sample.get("states") or {}).get(str(pid))
            player = {
                k: life[k]
                for k in (
                    "playerId",
                    "name",
                    "agentId",
                    "generation",
                    "lineageId",
                    "lifeId",
                    "lifeIndex",
                    "status",
                    "female",
                    "displayId",
                )
            }
            food, capacity = recent_body(research, run, life, now)
            player.update(
                id=pid,
                x=x,
                y=y,
                age=age,
                heldId=held,
                held=label,
                moving=moving == 1,
                thinking=st == "thinking",
                motherId=life["motherPlayerId"],
                eveId=int(life["lineageId"].split(":")[-1]),
                family=(life["name"] or "Unknown").split()[-1],
                food=food,
                foodCapacity=capacity,
                heat=None,
                lastAction=acts.get(pid),
                lastSaid=said.get(pid),
            )
            if life.get("flower"):
                player["flower"] = life["flower"]
            players.append(player)
        cells = tiles(folder, turn, people)
        stats = dict(
            alive=len(living),
            totalBirths=len(people),
            totalDeaths=sum(r["status"] == "dead" for r in people.values()),
            maxGeneration=max(life["generation"] for life in people.values()),
            families=len({r["lineageId"] for r in living}),
        )
        out = dict(
            round=turn,
            now=now,
            startedAt=min(r["bornAt"] for r in people.values()),
            phase=s["phase"],
            runId=self.public,
            players=players,
            lives=list(people.values()),
            cells=cells,
            events=recent,
            stats=stats,
            model=("MOCK · " if self.mock else "") + self.model,
            targetPopulation=self.count,
            names=self.names,
            activeMs=max(0, now - s.get("startedAt", now)),
        )
        if self.objects is None:
            self.run = run
            self.objects = Objects(self.root, run, self.public)
        out["inventions"] = self.objects.inventions(out)
        self.cached = out
        self.stamp = stamp
        return out


class Objects:
    def __init__(self, root, run, public):
        self.run = run
        self.public = public
        self.names = catalog()
        self._file = Path(root).resolve() / "logs" / "inventions.jsonl"
        self._key = None
        self._entries = ()

    def _entry(self, row):
        if not isinstance(row, dict) or row.get("runId") != self.run:
            return None
        oid, t = row.get("objectId"), row.get("t")
        if type(oid) is not int or type(t) is not int or t <= 0:
            return None
        item = self.names.get(str(oid))
        if not item or row.get("item") != item:
            return None
        life = row.get("lifeId")
        if life is not None:
            if not isinstance(life, str) or not life.startswith(self.run + ":"):
                return None
            pid = life[len(self.run) + 1 :]
            if not re.fullmatch("[1-9][0-9]{0,8}", pid):
                return None
            life = self.public + ":" + pid
        name = row.get("name")
        if not isinstance(name, str) or not re.fullmatch("[A-Z][A-Z ]{0,39}", name):
            name = None
        return dict(item=item, objectId=oid, t=t, runId=self.public, name=name, lifeId=life)

    def _read(self):
        # The native log is append-only and at most one row per object. Never
        # publish a torn last row. Restrict this reader to one small file.
        path = self._file
        stat = regular(path)
        if stat.st_size > 8 * 1024**2:
            return ()
        key = (stat.st_ino, stat.st_size, stat.st_mtime_ns)
        if key != self._key:
            entries = {}
            with path.open("rb") as stream:
                for line in stream:
                    if not line.endswith(b"\n") or len(line) > 1024:
                        continue
                    try:
                        row = self._entry(json.loads(line))
                    except (ValueError, RecursionError):
                        continue
                    if row:
                        entries.setdefault(row["objectId"], row)
            self._entries = tuple(sorted(entries.values(), key=lambda x: x["t"], reverse=True))
            self._key = key
        return self._entries

    def inventions(self, frame):
        """Newest 200 real inventions at or before the latest position's ms time."""
        now = frame.get("now") if isinstance(frame, dict) else getattr(frame, "now", None)
        if type(now) not in (int, float) or not 0 < now < 2**53:
            return []
        try:
            rows = self._read()
        except (OSError, ValueError):
            return []
        return [row.copy() for row in rows if row["t"] <= now][:200]
