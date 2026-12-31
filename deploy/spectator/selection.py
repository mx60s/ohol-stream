"""Carry the original director's public camera fields into the spectator response."""

import asyncio
import time

STALE = 45000


def person(players, agent, life):
    return next((p for p in players if p.get("agentId") == agent and p.get("lifeId") == life), None)


def cutaway(raw, now, players, agent, duration):
    if not isinstance(raw, dict) or raw.get("kind") != "cutaway" or raw.get("returnTo") != agent:
        return None
    start, until = raw.get("since"), raw.get("until")
    if type(start) != int or type(until) != int or not (start <= now < until <= start + duration):
        return None
    target = raw.get("target")
    if not isinstance(target, dict):
        return None
    kind = target.get("type")
    if kind == "person":
        p = person(players, target.get("id"), target.get("lifeId"))
        if not p or p.get("id") != target.get("playerId"):
            return None
        dest = dict(type=kind, id=p["agentId"], lifeId=p["lifeId"], playerId=p["id"], name=p.get("name"))
    elif kind in ("animal", "tile"):
        if any(type(target.get(k)) != int for k in ("x", "y")):
            return None
        dest = dict(type=kind, x=target["x"], y=target["y"])
        if kind == "animal":
            if type(target.get("objectId")) != int or target["objectId"] <= 0:
                return None
            dest.update(objectId=target["objectId"], name=str(target.get("name") or "")[:60])
    else:
        return None
    label, reason = raw.get("label"), raw.get("reason")
    if type(label) != str or type(reason) != str:
        return None
    return dict(
        kind="cutaway", since=start, until=until, returnTo=agent, target=dest, label=label[:180], reason=reason[:32]
    )


def accepted(result, view, settings):
    if not isinstance(result, dict) or result.get("runId") != view.run:
        return None
    t, round_no = result.get("now"), result.get("round")
    if type(t) != int or type(round_no) != int or not (0 <= view.now - t < STALE and 0 <= round_no <= view.round):
        return None
    f = result.get("focus")
    if not isinstance(f, dict):
        return None
    agent, life, since = f.get("agentId"), f.get("lifeId"), f.get("since")
    if type(agent) != str or type(life) != str or type(since) != int or since > t:
        return None
    focus = dict(agentId=agent, lifeId=life, since=since, reason=None)
    if not person(view.players, agent, life):
        # Death hold is for that exact life. Its slot may already belong to a newborn.
        if any(
            l.get("lifeId") == life
            and l.get("agentId") == agent
            and l.get("status") == "dead"
            and type(l.get("diedAt")) == int
            and 0 <= view.now - l["diedAt"] < settings["deathHoldMs"]
            for l in reversed(view.lives)
        ):
            return focus
        return None
    shot = cutaway(f.get("cutaway"), view.now, view.players, agent, settings["cutawayMs"])
    if shot:
        focus["cutaway"] = shot
    return focus


class Selection:
    """One request per frame, shared across viewers. Camera latency cannot block rendering."""

    def __init__(self, decide, settings):
        self.decide = decide
        self.settings = settings
        self.pending = self.latest = None
        self.narration = None
        self.last_requested = -1
        self.retry_at = 0

    async def fetch(self, view):
        try:
            answer = await asyncio.wait_for(self.decide(view.frame), timeout=52)
            if answer is not None:
                self.latest = answer
        except Exception as e:
            self.retry_at = time.monotonic() + 5
            print("Camera temporarily unavailable", type(e).__name__, flush=True)

    def __call__(self, view, running=True):
        active = (
            running and view.phase == "playing" and view.players and -3000 <= time.time() * 1000 - view.now < STALE
        )
        if (
            active
            and (self.pending is None or self.pending.done())
            and view.round > self.last_requested
            and time.monotonic() >= self.retry_at
        ):
            self.last_requested = view.round
            self.pending = asyncio.create_task(self.fetch(view))
        focus = accepted(self.latest, view, self.settings)
        self.narration = self.latest.get("narration") if focus and running else None
        if focus or not view.players or view.focus.get("lifeId"):
            return focus
        first = view.players[0]
        return dict(agentId=first["agentId"], lifeId=first["lifeId"], since=view.now, reason=None)
