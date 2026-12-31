"""Offline checks for West 89 epoch 3. No live state, deployment or submission."""
from copy import deepcopy
import json
import sys
import types
import unittest
from unittest.mock import Mock, patch

import test_patrol_s011_overlay as old

with patch.dict(sys.modules, patrol_s011_overlay=old.overlay):
    import monitor_after_iron as monitor

m, p, b = monitor.m, monitor.p, monitor.b


class TestIronMonitor(unittest.TestCase):
    def setUp(self):
        # Start from the prior observer deployment and renewal, never an empty store.
        old.TestFallback.setUp(self)
        c, d = self.c, self.d
        old.overlay.run(c, d, "deploy")
        self.image = self.deploy.call_args.args[0]
        self.deploy.reset_mock()
        self.spawn.return_value.object_id = monitor.OLD_JOB
        m.launch(c, d)
        self.spawn.reset_mock()
        self.spawn.return_value.object_id = "fc-monitor-3"
        d[m.EPOCH] = dict(job=monitor.OLD_JOB, at=1200)
        d["status"] = dict(slot="s010", state="credit stop", turn=62232, patrol=m.TOKEN)
        self.closed = dict(self.past, slot="s010", physical="s010", seam=61916, turn=62232,
                           exported=62232, alive=23, births=972, deaths=949, cumulativeMicro=1500000,
                           now=1798755189906, startedAt=1798754264803)
        c["latest"] = c["s010:status"] = self.closed
        self.live = dict(self.live, slot="s011", physical="s011", seam=62232, turn=62345)
        c["s011:status"] = self.live
        c["progress"] = dict(slot="s011", priorMicro=1500000)
        for key in ("claim", "dispatch", "claimed", "clothing-release", "early-clothing-release"):
            c["s011:"+key] = deepcopy(c["s010:"+key])
        c["s011:job"] = "fc-live"
        self.pause = c["iron89:pause"] = dict(slot="s010", job=c["s010:job"], turn=62230,
                                                version=self.child["version"])
        self.release = dict(parent=self.pause["version"], job=c["s010:job"], intent=self.pause,
                            source=self.closed["backup"]["sha"], receipt=b.digest(self.closed),
                            turn=62232, firstSlot=11, verified=True, cost=0, final=monitor.FINAL)
        self.release["version"] = b.digest(self.release)
        c["handoff89:iron-v1"] = self.release
        c["s011:iron-release"] = self.release["version"]
        local = {
            "pause.json": self.pause, "early-release.json": dict(release=self.release),
            "early-plan.json": self.release, "early-job.json": dict(job="fc-live", turn=62232),
        }
        files = {k:json.dumps(v) for k,v in local.items()}
        read = m.Path.read_text

        def load(path, *args, **kwargs):
            if path.parent == monitor.OUT:
                return files[path.name]
            return read(path, *args, **kwargs)

        self.enterContext(patch.object(m.Path, "read_text", load))

    def test_preserves_all_receipts_and_rearms_only_once(self):
        c, d = self.c, self.d
        original = deepcopy(c), deepcopy(d)
        data = monitor.prepare(c, d)[0]
        self.assertIn(b"def _early(c,b,prev)", data)
        self.assertIn(b"def _iron(c,b,prev)", data)
        self.assertEqual((c, d), original)
        with self.assertRaises(AssertionError):
            monitor.launch(c, d)
        monitor.deploy(c, d)
        self.deploy.assert_called_once_with(data)
        with self.assertRaises(AssertionError):
            monitor.deploy(c, d)
        monitor.launch(c, d)
        self.spawn.assert_called_once_with(3, m.TOKEN)
        self.assertEqual(d[monitor.JOB], "fc-monitor-3")
        self.assertEqual(original[0], c)
        self.assertTrue(all(d[k] == v for k, v in original[1].items()))
        with self.assertRaises(AssertionError):
            monitor.launch(c, d)
        self.spawn.assert_called_once()
        b.spawn.assert_not_called()
        self.counts[p.APP] = (1,0)
        d[monitor.EPOCH] = dict(job="fc-monitor-3", at=1999)
        p.sample(c, d, b, m.TOKEN)
        monitor.verify(c, d)

    def test_guards_before_deployment(self):
        c, d = self.c, self.d
        for obj, key, value in (
            (c, "STOP", True), (c, p.GAME+":stop", True), (d, "stop", True),
            (self.counts, p.APP, (1,0)), (self.counts, p.WRITER, (1,1)),
            (self.counts, p.WRITER, (0,0)), (d, m.JOB, "other"),
            (d, old.overlay.KEY+":done", {}), (d[m.RENEW], "writer", "other"),
            (d["status"], "state", "review failure"), (self.closed, "failed", True),
            (self.closed, "stopReason", "deadline"), (self.closed, "headroomStop", False),
            (self.closed, "used", 12), (self.live, "alive", 0), (self.live, "verified", 0),
            (self.live, "at", 1200), (self.live, "model", "other"),
            (self.live, "transfer", {"historyFailure":True}), (self.pause, "job", "other"),
            (self.release, "final", "bad"), (self.release, "source", "bad"),
            (c, "s011:iron-release", "bad"), (c, "s011:early-clothing-release", "bad"),
            (c, "s011:job", "other"), (d, monitor.RENEW, True), (d, monitor.JOB, "taken"),
            (c, "s012:dispatch", True), (c, "s012:iron-release", "bad"),
        ):
            with self.subTest(key=key), patch.dict(obj, {key:value}), self.assertRaises(AssertionError):
                monitor.deploy(c, d)
        self.old_result.return_value = "finished"
        with self.assertRaises(AssertionError):
            monitor.deploy(c, d)
        self.deploy.assert_not_called()
        self.spawn.assert_not_called()

    def test_deploy_ack_lost(self):
        self.deploy.side_effect = TimeoutError()
        with self.assertRaises(TimeoutError):
            monitor.deploy(self.c,self.d)
        with self.assertRaises(AssertionError):
            monitor.deploy(self.c,self.d)
        with self.assertRaises(AssertionError):
            monitor.launch(self.c,self.d)
        self.assertIn(monitor.KEY, self.d)
        self.assertNotIn(monitor.KEY+":done", self.d)
        self.deploy.assert_called_once()
        self.spawn.assert_not_called()

    def test_renewal_ack_lost(self):
        monitor.deploy(self.c, self.d)
        self.spawn.side_effect = TimeoutError()
        with self.assertRaises(TimeoutError):
            monitor.launch(self.c, self.d)
        with self.assertRaises(AssertionError):
            monitor.launch(self.c, self.d)
        self.spawn.assert_called_once()
        self.assertIn(monitor.RENEW, self.d)
        self.assertNotIn(monitor.JOB, self.d)

    def test_late_owner_stop(self):
        monitor.deploy(self.c, self.d)
        put = self.d.put
        def stopped(*a, **k):
            self.c["STOP"] = True
            return put(*a, **k)
        self.d.put = stopped
        with self.assertRaises(AssertionError):
            monitor.launch(self.c, self.d)
        self.spawn.assert_not_called()

    def seal(self):
        data = monitor.prepare(self.c, self.d)[0]
        self.new = types.ModuleType("observer")
        fake = types.SimpleNamespace(Volume=Mock())
        with patch.dict(sys.modules, modal=fake):
            exec(compile(data, "patrol.py", "exec"), self.new.__dict__)
        self.counts[p.WRITER] = (0,0)
        self.new.count = lambda app,*args:self.counts.get(app, (0,0))
        self.vol = fake.Volume.from_name.return_value
        self.vol.listdir.return_value = [types.SimpleNamespace(size=500)]
        self.vol.read_file.return_value = [b"e"*64+b"  complete.tar.gz"]
        self.enterContext(patch.object(b,"roster"))
        b.spawn.side_effect = None
        b.spawn.return_value = "fc-next"
        self.now = 3000
        self.new.time = types.SimpleNamespace(time=lambda:self.now)
        self.h = dict(self.c["s008:status"],slot="s011",physical="s011",seam=62232,
                      turn=67001,exported=67001,cumulativeMicro=2000000)
        self.c["latest"] = self.c["s011:status"] = self.h
        self.progress = self.c["progress"] = dict(slot="s011",at=2500,healthy=True,finished=False,micro=2000000)

    def recover(self):
        return self.new.recover(self.c,self.d,self.progress,self.h,self.now,b,m.TOKEN)

    def test_recover_only_s012_after_two_samples(self):
        self.seal()
        for i in range(3):
            self.new.sample(self.c, self.d, b, m.TOKEN)
            self.assertEqual(b.spawn.call_count, min(i,1))
            self.now += 121
        b.spawn.assert_called_once_with(self.c,12,{"stamp":b.STAMP})

    def test_retained_s011_fallback_still_needs_a_deadline(self):
        self.seal()
        for key in list(self.c):
            if key.startswith("s011:"):
                del self.c[key]
        self.h = self.c["latest"] = self.c["s010:status"] = self.closed
        self.progress.update(slot="s010", micro=1500000)
        self.assertFalse(self.recover())
        self.h.update(headroomStop=False, stopReason="deadline", more=True, complete=False)
        self.assertEqual(self.recover(), "fc-next")
        b.spawn.assert_called_once_with(self.c, 11, {"stamp": b.STAMP})

    def test_never_accept_changed_evidence(self):
        self.seal()
        for k in monitor.PINS:
            with patch.dict(self.c,{k:"changed"}):
                self.assertFalse(self.recover())
        for k in ("dispatch", "job", "claim", "dispatch-uncertain", *monitor.EXTRA):
            with patch.dict(self.c,{"s012:"+k:True}):
                self.assertFalse(self.recover())
        for obj, key, value in (
            (self.closed, "used", 0.1), (self.h, "stopReason", "budget-stop"),
            (self.h, "creditUSD", .2), (self.h, "headroomStop", True), (self.c, "STOP", True),
            (self.progress, "micro", 13), (self.counts, p.WRITER, (0,1)), (self.counts, b.LEGACY, (1,0)),
        ):
            with patch.dict(obj,{key:value}):
                self.assertFalse(self.recover())
        self.vol.read_file.return_value = [b"invalid"]
        self.assertFalse(self.recover())
        b.spawn.assert_not_called()

    def test_late_change_blocks_rescue(self):
        self.seal()
        def late(*args, **kwargs):
            self.c["s011:iron-release"] = "other"
            return True
        self.d.put = late
        self.assertFalse(self.recover())
        b.spawn.assert_not_called()

    def test_later_rescue_needs_deadline(self):
        self.seal()
        self.h.update(slot="s012",physical="s012")
        self.progress["slot"] = "s012"
        self.c["s012:status"] = self.h
        self.c["s011:status"] = dict(self.closed,slot="s011",physical="s011")
        for key in ("job","dispatch","claim","claimed"):
            self.c["s012:"+key] = self.c["s011:"+key]
        self.assertFalse(self.recover())
        self.c["s011:status"].update(headroomStop=False,stopReason="deadline",more=True,complete=False)
        self.assertEqual(self.recover(), "fc-next")
        b.spawn.assert_called_once_with(self.c,13,{"stamp":b.STAMP})


if __name__ == "__main__":
    unittest.main()
