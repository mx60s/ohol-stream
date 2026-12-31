"""In-memory observer checks. No network activity, deployment or live state."""
import json
import sys
import types
import unittest
from unittest.mock import Mock, patch
import test_monitor_after_clothing as fixture
with patch.dict(sys.modules, monitor_after_clothing=fixture.m):
    import patrol_s011_overlay as overlay

m, p, b = fixture.m, fixture.p, fixture.b


class TestFallback(unittest.TestCase):
    def setUp(self):
        fixture.TestObserverRearm.setUp(self)
        self.pause_file.stop()
        self.pause = json.loads((m.WEST / "wardrobe/pause.json").read_text())
        self.c["clothing89:pause"] = self.pause
        self.c["s009:job"] = self.pause["job"]
        self.past.update(turn=61916, exported=61916)
        self.d["status"]["turn"] = 61916
        self.live.update(seam=61916, turn=61977)
        self.child.pop("version")
        self.child.update(intent=self.pause, receipt=b.digest(self.past), firstSlot=10, verified=True, turn=61916)
        self.child["version"] = self.c["s010:early-clothing-release"] = b.digest(self.child)
        real = m.Path.read_text
        def read(path, *args, **kwargs):
            if path.name == "early-release.json":
                return json.dumps(dict(release=self.child))
            if path.name == "early-job.json":
                return json.dumps(dict(job="fc-active"))
            return real(path, *args, **kwargs)
        self.enterContext(patch.object(m.Path, "read_text", read))
        self.deploy = self.enterContext(patch.object(overlay, "deploy_image"))

    def seal(self):
        data, _ = overlay.prepare(self.c, self.d)
        fake = types.SimpleNamespace(Volume=Mock())
        self.new = types.ModuleType("observer")
        with patch.dict(sys.modules, modal=fake):
            exec(compile(data, "patrol.py", "exec"), self.new.__dict__)
        self.new.count = lambda a,*args:self.counts.get(a,(0,0))
        self.counts[p.WRITER] = (0,0)
        self.vol = fake.Volume.from_name.return_value
        self.vol.listdir.return_value = [types.SimpleNamespace(size=500)]
        self.vol.read_file.return_value = [b"e"*64 + b"  complete.tar.gz"]
        self.enterContext(patch.object(b, "roster"))
        b.spawn.side_effect = None
        b.spawn.return_value = "fc-next"
        self.now = 3000
        self.new.time = types.SimpleNamespace(time=lambda:self.now)
        self.d[m.RENEW] = {"writer":"fc-active"}
        self.h = dict(self.c["s008:status"], slot="s010", physical="s010", seam=61916,
                      turn=71022, exported=71022, cumulativeMicro=1500000)
        self.c["latest"] = self.c["s010:status"] = self.h
        self.progress = self.c["progress"] = dict(slot="s010",at=2500,healthy=True,finished=False,micro=1500000)

    def recover(self, module=None):
        return (module or self.new).recover(self.c,self.d,self.progress,self.h,self.now,b,m.TOKEN)

    def test_deploy_once_never_spawns(self):
        before = self.d.copy()
        overlay.run(self.c,self.d,"ready")
        self.assertEqual(before,self.d)
        overlay.run(self.c,self.d,"deploy")
        self.assertEqual(set(self.d)-set(before),{overlay.KEY,overlay.KEY+":done"})
        self.assertTrue(all(self.d[k] == v for k,v in before.items()))
        with self.assertRaises(AssertionError):
            overlay.run(self.c,self.d,"deploy")
        self.deploy.assert_called_once()
        self.spawn.assert_not_called()
        b.spawn.assert_not_called()

    def test_no_live_update_or_retry_if_uncertain(self):
        for table,k,val in [(self.d,m.RENEW,True),(self.d,"stop",True),(self.counts,p.APP,(1,0)),
                            (self.c,"s011:dispatch",True),(self.c,"s010:job","other"),
                            (self.c,"STOP",True),(self.past,"used",.25)]:
            with patch.dict(table,{k:val}),self.assertRaises(AssertionError):
                overlay.run(self.c,self.d,"deploy")
        self.deploy.assert_not_called()
        self.deploy.side_effect = TimeoutError
        with self.assertRaises(TimeoutError):
            overlay.run(self.c,self.d,"deploy")
        with self.assertRaises(AssertionError):
            overlay.run(self.c,self.d,"deploy")
        self.deploy.assert_called_once()
        self.assertNotIn(overlay.KEY+":done",self.d)

    def test_gap_reproduced_and_only_rescued_once_after_two_samples(self):
        self.seal()
        with patch.object(p,"count",self.new.count):
            self.assertFalse(self.recover(p))
        for i in range(3):
            self.new.sample(self.c,self.d,b,m.TOKEN)
            self.assertEqual(b.spawn.call_count,min(1,i))
            self.now += 121
        b.spawn.assert_called_once_with(self.c,11,{"stamp":b.STAMP})

    def test_no_new_tolerance_for_other_slots(self):
        self.seal()
        self.h.update(slot="s011",physical="s011")
        self.progress["slot"] = "s011"
        self.c["s011:status"] = self.h
        self.c["s010:status"] = dict(self.past,slot="s010",physical="s010")
        self.assertFalse(self.recover())
        for suffix in ("job","claim","dispatch","claimed"):
            self.c["s011:"+suffix] = self.c["s010:"+suffix]
        self.c["s010:status"].update(headroomStop=False,stopReason="deadline",more=True,complete=False)
        self.assertEqual(self.recover(),"fc-next")
        b.spawn.assert_called_once_with(self.c,12,{"stamp":b.STAMP})

    def test_reject_changed_or_unsafe_evidence(self):
        self.seal()
        for k in overlay.PINS:
            with patch.dict(self.c,{k:"different"}):
                self.assertFalse(self.recover())
        for suffix in ("claim","dispatch","job","claimed","status","dispatch-uncertain",
                       "clothing-release","early-clothing-release","unverified","startup-failure"):
            with patch.dict(self.c,{"s011:"+suffix:True}):
                self.assertFalse(self.recover())
        for table,k,val in [(self.past,"used",.25),(self.h,"headroomStop",True),
                            (self.h,"creditUSD",0),(self.h,"stopReason","budget-stop"),
                            (self.progress,"micro",123),(self.c,"STOP",True),(self.d,"stop",True),
                            (self.counts,p.WRITER,(0,1)),(self.counts,b.LEGACY,(1,0))]:
            with patch.dict(table,{k:val}):
                self.assertFalse(self.recover())
        self.vol.read_file.return_value = [b"bad"]
        self.assertFalse(self.recover())
        self.assertNotIn("s011:rescue",self.d)
        b.spawn.assert_not_called()

    def test_change_after_reservation_is_caught(self):
        self.seal()
        def late(*args,**kwargs):
            self.c["s010:early-clothing-release"] = "changed"
            return True
        self.d.put = late
        self.assertFalse(self.recover())
        b.spawn.assert_not_called()


if __name__ == "__main__":
    unittest.main()
