import unittest
from .returns import estimate, rewards, sample


def game():
    lives = [dict(playerId=k, generation=1 if k != 4 else 2,
                  survival40='reached' if k == 2 else 'unresolved')
             for k in (2, 3, 4)]
    data = [[p, r, r, 14 + r if p != 4 else r - 3, 102, 12]
            for p in (2, 3, 4) for r in range(1, 10) if p != 4 or r >= 3]
    return dict(lives=lives, data=data, birth={2: 1, 3: 1, 4: 3}, death={},
                milestones=[dict(playerId=2, t=5, round=5, points=3, product='test')],
                children=[dict(mother=2, child=4, childEvidenceRound=8, outcome='reached')])


class TestCredit(unittest.TestCase):
    def test_causal(self):
        a = {(x['pid'], x['rnd']): x for x in rewards('a', game())}
        self.assertAlmostEqual(sum(a[k, 5]['progress'] for k in (2, 3)), 3.)
        self.assertEqual(a[2, 6]['progress'], 0.)
        self.assertGreater(a[2, 3]['progress'], a[3, 3]['progress'])
        self.assertEqual([a[2, k]['care'] for k in (2, 3, 7, 8)], [None, 10., 10., None])
        self.assertEqual(a[2, 3]['survival'], 2.)
        self.assertIsNone(a[3, 3]['survival'])

    def test_censor(self):
        d = game()
        d['children'][0]['outcome'] = 'unresolved'
        self.assertTrue(all(r['care'] is None for r in rewards('test', d)))
        d['children'][0].update(outcome='died_before', childEvidenceRound=None)
        d['milestones'] = []
        d['death'] = {4: 5, 2: 4}
        self.assertTrue(all(r['care'] is None for r in rewards('test', d)))
        del d['death'][2]
        self.assertTrue(any(r['care'] == 0 for r in rewards('test', d)))

    def test_contrast(self):
        d = game()
        d['milestones'] = []
        x = estimate({'a': game(), 'b': d})
        self.assertAlmostEqual(sum(r['adv'] for r in x), 0, places=5)
        a = sample(x, 256, 12)
        self.assertEqual(a, sample(x, 256, 12))
        self.assertEqual(sum(abs(r['credit']) for r in a), 256)
        self.assertTrue(all(r['adv'] * r['credit'] > 0 for r in a))
        with self.assertRaises(ValueError):
            sample(estimate({'a': d, 'b': d}), 32, 8)

    def test_duplicate(self):
        d = game()
        d['milestones'] *= 2
        with self.assertRaisesRegex(ValueError, "duplicate milestone"):
            rewards('a', d)
        d = game()
        d["data"].append(d["data"][0])
        with self.assertRaisesRegex(ValueError, "duplicate decision"):
            rewards("a", d)

    def test_require_contrasts_and_positive_draws(self):
        with self.assertRaisesRegex(ValueError, "at least two games"):
            estimate({"only": game()})
        for n in (0, -1, .5, True):
            with self.subTest(count=n), self.assertRaisesRegex(ValueError, "positive integer"):
                sample([], n, 123)

    def test_no_infant_craft_penalty(self):
        # The first event predates the child's eligibility. The next is later.
        d = game()
        d['milestones'].append(dict(playerId=4, t=7, round=7, points=1, product='other',
                                    information=dict(round=6, points=.05)))
        a = estimate({'a': d, 'b': game()})
        infant = [x for x in a if x['age'] < 3]
        self.assertTrue(infant and all(x['progress'] is None and x['information'] is None
                                       and x['adv'] == 0 for x in infant))
        self.assertTrue(any(x['age'] == 3 and x['adv'] > 0 for x in a))
        self.assertFalse(any(x['age'] < 3 for x in sample(a, 512, 79)))

    def test_care_cutoff_and_late_success(self):
        d = game()
        d['death'] = {2: 7}
        d['data'] = [x for x in d['data'] if x[0] != 2 or x[1] <= 7]
        self.assertTrue(all(x['care'] is None for x in rewards('g', d)))

    def test_equal_round(self):
        d = game()
        for x in d['data']:
            if x[:2] == [3, 5]:
                x[2] = 5.9
        a = {(x['pid'], x['rnd']): x for x in rewards('g', d)}
        self.assertAlmostEqual(a[3, 5]['progress'], .3)

    def test_age_three_still_carried(self):
        d = game()
        d['cannotCraft'] = {(4, 6)}
        d['milestones'].append(dict(playerId=4, t=7, round=7, points=1, product='other'))
        a = {(x['pid'], x['rnd']): x for x in rewards('g', d)}
        self.assertIsNone(a[4, 6]['progress'])
        self.assertGreater(a[4, 7]['progress'], 0.)

    def test_recent_preserves_credit(self):
        db = game()
        uniform = rewards('a', db)
        recent = rewards('a', db, recent=True)
        self.assertEqual(len(uniform), len(recent))
        for pid in (2, 3, 4):
            before = [x['progress'] for x in uniform if x['pid'] == pid and x['progress'] is not None]
            after = [x['progress'] for x in recent if x['pid'] == pid and x['progress'] is not None]
            self.assertAlmostEqual(sum(before), sum(after))
            if pid != 2:
                self.assertEqual(before, after)
            else:
                self.assertGreater(after[4], before[4])
                self.assertLess(after[0], before[0])
                self.assertEqual(after[5:], before[5:])
        for x, y in zip(uniform, recent, strict=True):
            for key in ('care', 'survival', 'information'):
                self.assertEqual(x[key], y[key])
