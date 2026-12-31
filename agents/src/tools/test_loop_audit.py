import json
import unittest
from loop_audit import audit, cycle, signature


def step(tool, target, receipt):
    return signature(dict(name=tool, arguments=dict(target=target)), receipt)


class LoopAudit(unittest.TestCase):
    def test_reversible_handling(self):
        a = step("use", "Basket", "You put the Seed into the Basket.")
        b = step("use", "Basket", "You took the Seed out of the Basket.")
        self.assertIsNone(cycle([a, b] * 2))
        self.assertEqual(cycle([a, b] * 3), (2, "handling"))
        self.assertEqual(b, step("use", "Basket", "You walked 1 tile and took the Seed out of the Basket."))
        self.assertIsNone(cycle([a, b] * 2 + [a, step("use", "Basket", "You took the Leaf out of the Basket.")]))

    def test_changes_and_boundaries(self):
        go = step("go", "Tree", "You walked 1 tile.")
        look = step("look", "", "You are at (1, 2).")
        self.assertEqual(cycle([go, look] * 3), (2, "survey"))
        for tool in ["eat", "say", "pick_up_baby", "recall", "wait", "set_goal"]:
            self.assertIsNone(cycle([go, look] * 2 + [go, step(tool, "", "You are at (1, 2).")]))
        self.assertIsNone(cycle([go] * 12))
        self.assertIsNone(cycle([step("use", "Fruit", "You picked up the Fruit.")] * 12))

    def test_linkage_across_planning_and_lives(self):
        def row(r, tool="use", life=1):
            call = dict(name=tool, arguments=dict(target="Basket"))
            return dict(type="decision", playerId=1, agentId="a", lifeIndex=life, accepted=True,
                        round=r, content="<tool_call>"+json.dumps(call)+"</tool_call>",
                        observation="Nothing happened: no match.")
        rows = [row(1), row(2), row(3, "think"), row(4), row(5), row(6)]
        self.assertEqual(audit(rows, 4), [])
        self.assertEqual(audit(rows, 6), [dict(player=1,life="a.1",kind="failed",period=1,start=1,detected=5,end=5)])
        rows[1]["lifeIndex"] = 2
        self.assertEqual(audit(rows, 5), [])
        rows[1].update(lifeIndex=1,accepted=False)
        self.assertEqual(audit(rows, 6), [])

    def test_return_to_same_landmarks_not_progressive_travel(self):
        paths = [step("go", "Tree", f"You walked to ({i}, 0).") for i in range(6)]
        view = step("look", "", "You are on grassland.")
        self.assertIsNone(cycle([item for dest in paths for item in [dest, view]]))
        self.assertEqual(cycle([paths[0], view, paths[1], view] * 3), (4, "survey"))

    def test_walking_to_a_failure_keeps_the_failure_reason(self):
        a = step("use", "Basket", "You walked 1 tile. Nothing happened: empty.")
        b = step("use", "Basket", "Nothing happened: empty.")
        self.assertEqual(cycle([a, b, b]), (1, "failed"))
        self.assertIsNone(cycle([a, b, step("use", "Basket", "Nothing happened: full.")]))
