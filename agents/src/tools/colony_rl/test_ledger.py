import collections
import copy
import unittest
from .ledger import (N, OTHER, PATH, assign_credit, classify, information, ledger,
                     outcome, transition)


def use(before="Kindling", tile="Burning Tinder", after=N, result="Fire", seq=4, target=None):
    target = tile if target is None else target
    action = dict(type="use", target=target, x=1, y=2)
    hand = "" if before == after else f"; holding {before} -> {after}"
    return dict(seq=seq, kind="action", playerId=2, agentId="a", t=seq * 10 + 1,
                text=f'use "{target}" -> use: tile (1,2) {tile} -> {result}{hand}',
                data=dict(action=action, heldBefore=before, heldAfter=after))


def make_run(age=5.1, phase="finished"):
    # Two people. The child does the crafting.
    meta = dict(runId="example", round=5, phase=phase, accepted=1, sha256="fixture")
    mother = dict(type="life", lifeId="example:1", playerId=1, agentId="m",
                  generation=1, bornAt=10, lifeIndex=1, motherLifeId=None,
                  motherPlayerId=None, diedAt=None, ageAtDeath=None, lostAt=55)
    child = dict(mother, lifeId="example:2", playerId=2, agentId="a", generation=2,
                 bornAt=20, motherLifeId="example:1", motherPlayerId=1)

    def birth(v):
        founder = v["generation"] == 1
        return dict(type="worldEvent", event=dict(kind="birth", t=v["bornAt"],
                    playerId=v["playerId"], agentId=v["agentId"],
                    data=dict(playerId=v["playerId"], motherId=v["motherPlayerId"],
                              lifeIndex=1, generation=v["generation"], female=True,
                              eve=founder, age=14 if founder else 0)))
    d = dict(type="decision", t=40, round=4, accepted=True, decisionAge=age,
             playerId=2, agentId="a", lifeIndex=1,
             content='<tool_call>{"name":"use"}</tool_call>')
    rows = [mother, child, birth(mother), birth(child), d, dict(type="worldEvent", event=use()),
            dict(type="ledger", runId="example", accepted=1), dict(type="clock", turn=5, t=50)]
    return meta, rows


class Evidence(unittest.TestCase):
    def test_allowlist(self):
        for change, (name, amount) in PATH.items():
            if change[1]:
                self.assertEqual(classify(transition(use(*change)))[1:], (name, amount))
        for change, name in OTHER.items():
            self.assertEqual(classify(transition(use(*change))), ("innovation", name, 110))
        self.assertEqual(sum(v for n, v in PATH.values() if n != "Fire") + 550, 8085)
        self.assertEqual(sum(110 for n in set(OTHER.values())), 990)

    def test_all_first_products_scale_but_information_does_not(self):
        old = {"Sharp Stone": 10, "Long Straight Shaft": 10, "Short Shaft": 10, "Small Curved Shaft": 10,
               "Thread": 15, "Rope": 20, "Bow Drill Bow": 30, "Fire Bow Drill": 50, "Tied Short Shaft": 20,
               "Stone Hatchet": 50, "Ember Shaft": 60, "Ember Leaf": 150, "Smoldering Tinder": 250,
               "Fire": 800, "Kindling": 50}
        updated = {n: v for n, v in PATH.values()}
        updated["Kindling"] = classify(("Stone Hatchet", "Short Shaft", "Stone Hatchet", "Kindling"))[2]
        self.assertEqual(updated, {n: v * 11 for n, v in old.items()})
        ev = {"product": "Fire"}
        rec = dict(playerId=1, seq=2, step=1, round=19, topics={"fire"},
                   kind="recall", source="recall", used=False)
        self.assertEqual(assign_credit([rec], 1, ev, 2, collections.Counter())["points"], .05)

    def test_real_ignition_only(self):
        self.assertEqual(classify(transition(use())), ("ignition", "Fire", 8800))
        self.assertIsNone(classify(transition(use(tile="Hot Coals"))))
        self.assertIsNone(classify(transition(use(tile="Fire"))))
        self.assertIsNone(classify(transition(use(tile="Smoldering Tinder"))))
        e = use(target="Smoldering Tinder")
        e["text"] = e["text"].replace(
            "use: tile", "(the Smoldering Tinder at (1,2) had become Burning Tinder) use: tile")
        self.assertEqual(classify(transition(e))[1], "Fire")

    def test_creative_language_cannot_create_fire(self):
        e = use()
        e["text"] = 'use "Burning Tinder" -> nothing happened (Kindling on Burning Tinder makes Fire)'
        self.assertIsNone(transition(e))
        e = use()
        e["text"] = e["text"].replace("use: tile", "Another player changed this tile. use: tile")
        self.assertIsNone(transition(e))
        e = use()
        e["data"]["action"]["target"] += '" -> use: tile (1,2) Burning Tinder -> Fire'
        self.assertIsNone(transition(e))
        e = use()
        e["data"]["heldAfter"] = "Kindling"
        self.assertIsNone(transition(e))
        e = use()
        e["data"]["action"]["x"] = 3
        self.assertIsNone(transition(e))
        e = use()
        e["data"]["action"]["type"] = "say"
        self.assertIsNone(transition(e))

    def test_cannot_farm_reversible_branches(self):
        self.assertIsNone(
            classify(transition(use(N, "Bow Drill with Removed Tip", "Flint Arrowhead", "Fire Bow Drill"))))
        self.assertIsNone(
            classify(transition(use("Basket of Soil", "Fertile Soil Pit", "Basket", "Fertile Soil Deposit"))))
        self.assertIsNone(
            classify(transition(use(N, "Two Curved Shafts", "Small Curved Shaft", "Small Curved Shaft"))))
        meta, rows = make_run()
        rows.append(dict(type="worldEvent", event=use(seq=5)))
        result = ledger(meta, rows)
        self.assertEqual(result["summary"]["occurrences"], {"Fire": 2})
        self.assertEqual(result["lives"][1]["points"]["observed"], 8.8)
        self.assertEqual(len(result["milestones"]), 1)

    def test_mother_and_actor_are_different_people(self):
        result = ledger(*make_run())
        self.assertEqual(result["lives"][0]["points"]["observed"], 10)
        self.assertEqual(result["lives"][1]["points"]["observed"], 8.8)
        self.assertEqual(result["children"][0]["childEvidenceRound"], 4)

    def test_bad_mother_identity(self):
        for k, value in (("motherLifeId", "another-run:1"), ("motherPlayerId", 2), ("generation", 3)):
            meta, rows = make_run()
            rows[1][k] = value
            with self.assertRaises(ValueError):
                ledger(meta, rows)
        meta, rows = make_run()
        rows[0]["bornAt"] = 30
        rows[2]["event"]["t"] = 30
        with self.assertRaises(ValueError):
            ledger(meta, rows)

    def test_censoring_and_age_bounds(self):
        self.assertEqual(outcome(4.99, 5.0, 5), "unresolved")
        self.assertEqual(outcome(4.99, 5.01, 5), "reached")
        self.assertEqual(outcome(5, None, 5), "reached")
        self.assertEqual(outcome(4.7, 4.81, 5), "died_before")
        result = ledger(*make_run(4.99))
        self.assertEqual(result["children"][0]["outcome"], "unresolved")
        self.assertEqual(result["lives"][0]["points"]["observed"], 0)
        self.assertTrue(result["lives"][0]["incomplete"])
        self.assertEqual(result["summary"]["deaths"], 0)

    def test_generation_reuse_does_not_cross_lives(self):
        meta, rows = make_run()
        rows[4]["lifeIndex"] = 2
        with self.assertRaises(ValueError):
            ledger(meta, rows)
        meta, rows = make_run()
        rows.append(copy.deepcopy(rows[5]))
        with self.assertRaises(ValueError):
            ledger(meta, rows)

    def test_trim_live_snapshot_and_reject_unmatched_death(self):
        meta, rows = make_run(4, phase="started")
        rows[1].update(ageAtDeath=6, diedAt=53)
        rows.append(dict(type="worldEvent", event=dict(kind="death", t=53, playerId=2, agentId="a",
                         seq=6, data=dict(age=6, playerId=2, reason="age"))))
        rows[5]["event"]["t"] = 51
        result = ledger(meta, rows)
        self.assertEqual(result["summary"]["childrenUnresolved"], 1)
        self.assertEqual(result["summary"]["deaths"], 0)
        self.assertFalse(result["milestones"])
        rows[-1]["event"]["t"] = 48
        rows[1]["diedAt"] = 48
        rows[1]["ageAtDeath"] = 4
        with self.assertRaises(ValueError):
            ledger(meta, rows)


class Information(unittest.TestCase):
    @staticmethod
    def evidence(**overrides):
        return dict(dict(playerId=1, seq=2, step=1, round=19, topics={"fire"},
                         kind="recall", source="recall", used=False), **overrides)

    def test_exact_topic_and_decision_window(self):
        for bad, step in ((dict(playerId=2), 2), (dict(topics={"fire bow drill"}), 2), ({}, 10), ({}, 1),
                          (dict(source="nudge"), 2), (dict(source="repeat"), 2), (dict(used=True), 2)):
            self.assertIsNone(assign_credit([self.evidence(**bad)], 1,
                              {"product": "Fire"}, step, collections.Counter()))
        cap = collections.Counter()
        rows = [self.evidence(), self.evidence(step=2)]
        ev = {"product": "Fire"}
        self.assertEqual(assign_credit(rows, 1, ev, 9, cap)["distance"], 7)
        self.assertEqual(cap[1], 50)
        self.assertTrue(rows[-1]["used"])

    def test_one_use_and_lifetime_cap(self):
        cap = collections.Counter()
        for i in range(5):
            record = self.evidence()
            credit = assign_credit([record], 1, {"product": "Fire"}, 9, cap)
            self.assertEqual(credit is not None, i < 4)
            self.assertIsNone(assign_credit([record], 1, {"product": "Fire"}, 9, cap))
        self.assertEqual(cap[1], 200)

    def test_only_kept_named_goals(self):
        info = dict(startRound=5, endRound=11, outcome="kept", trigger="voluntary")
        e = dict(t=130, data=dict(action={"type": "think"}, think=info))
        side = dict(info, t=129, agentId="a", lifeIndex=1, goal="I will make a Fire Bow Drill.")
        decision = dict(agentId="a", lifeIndex=1, t=31, round=5)
        self.assertEqual(information(e, side, decision), ({"fire bow drill"}, "voluntary"))
        self.assertEqual(information(e, dict(side, outcome="interrupted"), decision), (set(), None))
        self.assertEqual(information(e, dict(side, lifeIndex=2), decision), (set(), None))

    def test_no_guessed_recall(self):
        e = dict(
            text='recall "Fire" -> recalled "Fire"',
            data=dict(
                action=dict(
                    type="recall",
                    what="Fire")))
        self.assertEqual(information(e, None, None), ({"fire"}, "recall"))
        e["text"] = 'recall "Fire" -> search failed'
        self.assertEqual(information(e, None, None), (set(), None))


if __name__ == "__main__":
    unittest.main()
