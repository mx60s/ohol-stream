"""Finite-horizon Monte Carlo advantages, with no dependence on the chosen tool or text."""
import math
import random
from collections import Counter, defaultdict

from .ledger import CARE_AGE, SURVIVAL_AGE, CHILD_POINTS, check

CRAFT_AGE = 3.
TECH_SHARE = .2
SURVIVAL_POINTS = 2.


def rewards(name, db, *, recent=False):
    """Compute decision credits through the end of observation. None marks an ineligible or unresolved metric."""
    lives = {life['playerId']: life for life in db['lives']}
    acts = defaultdict(list)
    for pid, rnd, t, age, n, k in db['data']:
        eligible = age >= CRAFT_AGE and (pid, rnd) not in db.get("cannotCraft", ())
        acts[pid].append(dict(game=name, pid=pid, generation=lives[pid]['generation'], rnd=rnd, t=t, age=age, n=n, k=k,
                              progress=0. if eligible else None,
                              information=0. if eligible else None, care=None, survival=None))
    timeline = {(x['pid'], x['rnd']): x for a in acts.values() for x in a}
    check(len(timeline) == len(db['data']), "duplicate decision")
    for a in acts.values():
        a.sort(key=lambda x: x['rnd'])
    # A first is paid once per world. Split a small portion among contemporaries
    # without claiming causal attribution for unverified helpers.
    seen = set()
    for event in db['milestones']:
        pid, t = event['playerId'], event['t']
        check(event['product'] not in seen, "duplicate milestone")
        seen.add(event['product'])

        def prior(x):
            # The game resolves simultaneous decisions in the same round.
            return x['rnd'] <= event['round'] if event['round'] is not None else x['t'] <= t
        alive = [p for p, b in db['birth'].items() if b <= t <= db['death'].get(p, t)
                 and any(prior(x) and x['progress'] is not None for x in acts[p])]
        if pid not in alive:
            # A world event without a recorded eligible actor cannot be trained.
            continue
        for p in alive:
            eligible = [x for x in acts[p] if prior(x) and x['progress'] is not None]
            # Keep the colony share uniform. For a verified maker decision,
            # optionally move half its personal credit toward the event.
            # The multiplier averages one over the maker's eligible decisions.
            shared = TECH_SHARE / len(alive)
            personal = 1 - TECH_SHARE if p == pid else 0.
            local = recent and personal and event['round'] == eligible[-1]['rnd']
            n = len(eligible)
            scale = n * (1 - 2**(-1/8)) / (1 - 2**(-n/8)) if local else 1.
            for lag, x in enumerate(reversed(eligible)):
                weight = .5 + .5 * scale * 2**(-lag/8) if local else 1.
                x['progress'] += event['points'] * (shared + personal * weight)
        ref = event.get('information')
        if ref:
            for x in acts[pid]:
                if x['information'] is not None and x['rnd'] <= ref['round']:
                    x['information'] += ref['points']
    for p, a in acts.items():
        outcome = lives[p]['survival40']
        for x in a:
            if CARE_AGE <= x['age'] < SURVIVAL_AGE and outcome in ('reached', 'died_before'):
                x['survival'] = SURVIVAL_POINTS if outcome == 'reached' else 0.
    for child in db['children']:
        if child['outcome'] == 'unresolved':
            continue
        mother, c = child['mother'], child['child']
        evidence = child['childEvidenceRound']
        end = timeline[c, evidence]['t'] if evidence is not None else db['death'][c]
        # Apply the same censoring rule to both outcomes.
        if db['death'].get(mother, end) < end:
            continue
        for x in acts[mother]:
            before = x['rnd'] < evidence if evidence is not None else x['t'] <= end
            if db['birth'][c] <= x['t'] and before:
                x['care'] = (x['care'] or 0.) + (CHILD_POINTS if child['outcome'] == 'reached' else 0.)
    return [x for a in acts.values() for x in a]


def estimate(games, *, recent=False):
    """Subtract the mean of other lives in the same generation and five-year age band."""
    check(len(games) >= 2, "at least two games required")
    xs = [x for name, db in games.items() for x in rewards(name, db, recent=recent)]
    # Compare only within a generation and age band. Equal weighting per life
    # in each baseline prevents a fast-acting player setting the whole baseline.
    for x in xs:
        x['adv'] = 0.
    for metric in ('progress', 'information', 'survival', 'care'):
        groups = defaultdict(lambda: defaultdict(list))
        for x in xs:
            if x[metric] is not None:
                band = (x['generation'], int(x['age'] // 5))
                groups[band][x['game'], x['pid']].append(x)
        for group in groups.values():
            if len(group) < 2:
                continue
            means = {pid: sum(x[metric] for x in a) / len(a) for pid, a in group.items()}
            total = sum(means.values())
            for pid, decisions in group.items():
                baseline = (total - means[pid]) / (len(group) - 1)
                for x in decisions:
                    x['adv'] += x[metric] - baseline
    return xs


def sample(xs, count, seed):
    """Stratified probability proportional to absolute advantage, preserving its sign.

    Each colony contributes an equal share of the rollout objective. Sampling
    with replacement and collapsing duplicates avoids redundant forward passes.
    """
    check(type(count) is int and count > 0, "positive integer sample count required")
    rng = random.Random(seed)
    sizes = Counter(x['game'] for x in xs)
    xs = [x for x in xs if abs(x['adv']) > 1e-10]
    if not xs:
        raise ValueError('no outcome contrasts')
    rng.shuffle(xs)
    weights = [abs(x['adv']) / sizes[x['game']] for x in xs]
    stride = sum(weights) / count
    start = rng.random()
    draws = Counter()
    j = 0
    bound = weights[0]
    for i in range(count):
        while (i + start) * stride > bound and j < len(xs) - 1:
            j += 1
            bound += weights[j]
        draws[j] += 1
    return [dict(xs[i], multiplicity=k, credit=math.copysign(k, xs[i]['adv'])) for i, k in draws.items()]
