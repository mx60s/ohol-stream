"""Isolated checks with the deployed patrol's validation logic and no cloud access."""
from contextlib import redirect_stdout
from copy import deepcopy
import io
import json
import sys
import types
import unittest
from unittest.mock import Mock, patch

fake = types.SimpleNamespace(Function=Mock(), FunctionCall=Mock())
with patch.dict(sys.modules, modal=fake):
    import monitor_after_clothing as m
    import test_patrol as original

p, b = m.p, m.b


class TestObserverRearm(unittest.TestCase):
    def setUp(self):
        self.c, self.d = original.records()
        for fn in (fake.Function, fake.FunctionCall):
            fn.reset_mock(return_value=True, side_effect=True)
        self.spawn = fake.Function.from_name.return_value.hydrate.return_value.spawn
        self.spawn.return_value.object_id = "fc-patrol-2"
        self.old_result = fake.FunctionCall.from_id.return_value.get
        self.old_result.return_value = "credit stop"
        self.counts = {p.APP: (0,0), p.WRITER: (1,0)}
        for ctx in (patch.object(p, "count", side_effect=lambda app,*args:self.counts[app]),
                    patch.object(b, "_ancestry", return_value={"stamp": b.STAMP}),
                    patch.object(b, "spawn", side_effect=AssertionError("Game spawn forbidden")),
                    patch.object(m.time, "time", return_value=2000),
                    redirect_stdout(io.StringIO())):
            ctx.__enter__()
            self.addCleanup(ctx.__exit__, None, None, None)

        parent = json.loads((m.WEST / "wardrobe/rolled.json").read_bytes())["release"]
        self.pause = dict(at=900,slot="s009",job="fc-s009",turn=62000,version=parent["version"])
        self.live = dict(self.c["s009:status"],slot="s010",physical="s010",at=1996,turn=62004,seam=62002)
        self.past = dict(self.c["s008:status"],slot="s009",physical="s009",turn=62002,
                         seam=60448,exported=62002,headroomStop=True,complete=True,more=False,
                         stopReason="budget-stop")
        self.child = dict(parent=parent["version"],source=self.past["backup"]["sha"])
        self.child["version"] = b.digest(self.child)
        self.c.update({
            "progress":dict(slot="s010",priorMicro=self.past["cumulativeMicro"]),
            "s009:status":self.past, "s010:status":self.live,
            "s010:job":"fc-active", "s010:claim":{"stamp": b.STAMP},
            "s010:dispatch":{"stamp": b.STAMP}, "s010:claimed":{"hash": b.NATIVE},
            "clothing89:pause":self.pause, "handoff89:clothing-v1":parent,
            "handoff89:early-clothing-v1":self.child,
            "s010:clothing-release":parent["version"],
            "s010:early-clothing-release":self.child["version"],
        })
        self.c[b.RELEASE]["version"] = parent["parent"]
        self.c[b.PLAN]["version"] = parent["parent"]
        self.c[b.RESOLVED] = b.digest(self.c[b.PLAN])
        self.d.update({
            m.deployed.DEPLOY:{"token":m.TOKEN},m.deployed.DISPATCH:m.TOKEN,
            m.deployed.JOB:"fc-patrol-1",m.deployed.EPOCH:{"job":"fc-patrol-1"},
            "status":dict(slot="s009",state="credit stop",turn=62001,patrol=m.TOKEN),
        })
        self.pause_file = patch.object(m.Path, "read_bytes", return_value=json.dumps(self.pause).encode())
        self.pause_file.start()
        self.addCleanup(self.pause_file.stop)

    def test_rearm_and_verify_without_changing_any_existing_entry(self):
        before, observer = deepcopy(self.c), deepcopy(self.d)
        m.launch(self.c,self.d)
        self.assertEqual(self.c,before)
        self.assertTrue(all(self.d[key] == val for key,val in observer.items()))
        self.assertEqual(self.d[m.RENEW]["previous"], observer["status"])
        self.assertEqual(self.d[m.JOB],"fc-patrol-2")
        self.spawn.assert_called_once_with(2,m.TOKEN)
        fake.Function.from_name.assert_called_once_with(p.APP,"observe")
        with self.assertRaises(AssertionError):
            m.launch(self.c,self.d)
        self.spawn.assert_called_once()
        self.counts[p.APP] = (1,0)
        self.d[m.EPOCH] = dict(job="fc-patrol-2",at=1999)
        p.sample(self.c,self.d,b,m.TOKEN)
        m.verify(self.c,self.d)
        b.spawn.assert_not_called()

    def test_writer_or_observer_ambiguous(self):
        for name, counts in ((p.APP,(1,0)), (p.APP,(0,1)), (p.WRITER,(0,0)),
                             (p.WRITER,(1,1)), (p.WRITER,(2,0))):
            with patch.dict(self.counts,{name:counts}),self.assertRaises(AssertionError):
                m.launch(self.c,self.d)
        self.spawn.assert_not_called()

    def test_wrong_stop_or_release_or_job(self):
        for record,key,value in [
            (self.c,"STOP",True),(self.c,p.GAME+":stop",True),(self.d,"stop",True),
            (self.d,m.deployed.DISPATCH,"wrong"),(self.d,m.deployed.JOB,"other"),
            (self.d,m.EPOCH,{"job":"taken"}),(self.d,m.JOB,"fc-queued"),
            (self.c,"s009:job","other"),(self.c,"s010:unverified",True),
            (self.d["status"],"state","review failure"),(self.past,"headroomStop",False),
            (self.past,"stopReason","stop-request"),(self.past,"complete",False),
            (self.past,"committed",False),(self.past,"failed",True),
            (self.live,"phase","loading"),(self.live,"alive",0),(self.live,"verified",0),
            (self.live,"seam",62003),(self.live,"at",123),
            (self.child,"source","0"*64),(self.child,"parent","bad"),
            (self.c,"s010:early-clothing-release","bad"),
            (self.c,"s010:clothing-release","bad"),
        ]:
            with self.subTest(key=key,value=value),patch.dict(record,{key:value}),self.assertRaises(AssertionError):
                m.launch(self.c,self.d)
        self.old_result.return_value = "review failure"
        with self.assertRaises(AssertionError):
            m.launch(self.c,self.d)
        self.spawn.assert_not_called()
        self.assertNotIn(m.RENEW,self.d)

    def test_lost_ack_is_not_replayed(self):
        self.spawn.side_effect = TimeoutError
        with self.assertRaises(TimeoutError):
            m.launch(self.c,self.d)
        with self.assertRaises(AssertionError):
            m.launch(self.c,self.d)
        self.assertIn(m.RENEW,self.d)
        self.assertNotIn(m.JOB,self.d)
        self.spawn.assert_called_once()

    def test_concurrent_reservation_and_last_moment_stop(self):
        with patch.object(self.d,"put",return_value=False),self.assertRaises(AssertionError):
            m.launch(self.c,self.d)
        put = self.d.put
        def stopping(*args,**kwargs):
            self.c["STOP"] = True
            return put(*args,**kwargs)
        with patch.object(self.d,"put",side_effect=stopping),self.assertRaises(AssertionError):
            m.launch(self.c,self.d)
        self.spawn.assert_not_called()


if __name__ == "__main__":
    unittest.main()
