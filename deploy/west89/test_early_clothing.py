"""Offline tests, with no storage access or actual controller dispatch."""
import copy
import json
from pathlib import Path
import sys
import types
import unittest
from unittest.mock import patch
import early_clothing as e

class StopAtClaim(Exception):
    pass


def saved():
    return dict(id=e.b.GAME,slot="s009",physical="s009",alive=24,births=967,deaths=943,
        model=e.b.MODEL,turn=e.TURN,exported=e.TURN,seam=60448,stopReason="budget-stop",
        headroomStop=True,complete=True,more=False,pending=0,committed=True,failed=False,
        phase="stopped",calls={"missingCost":0},startedAt=1798747412273,now=1798752778378,
        halt="finished",used=4,transfer={},cumulativeMicro=4000000,
        backup=dict(name="complete",bytes=110000,sha="f"*64))


def store():
    h=saved()
    class Control(dict):
        def put(self,key,*a,**kw):
            if key == "s010:claim":
                raise StopAtClaim()
            raise RuntimeError(key)
    stamp=dict(stamp=e.b.STAMP)
    return Control({"s009:status":h,"s009:claim":stamp,"s009:job":e.JOB,
        "s008:status":dict(turn=60448,cumulativeMicro=0),"latest":h,
        "ongoing:base":dict(stamp=e.b.ORIGINAL,turn=32105,slot='s006',source=e.b.SEALED),
        "s006:status":dict(backup=dict(sha=e.b.SEALED)), e.PAUSE:e.INTENT,
        "s010:dispatch":stamp})


class TestEarly(unittest.TestCase):
    def setUp(self):
        m, files=e.data_for(saved(),"c"*64)
        self.b=types.ModuleType("test_bridge")
        exec(compile(files[e.BRIDGE],e.BRIDGE,"exec"),self.b.__dict__)
        self.clone=files[e.CLONE].decode()

    def check(self,control):
        # Exercise the exact s010 admission code, until the first state change.
        with patch.object(self.b.modal.Dict,'from_name',return_value=control), \
             patch.object(self.b,'registered',return_value={}),patch.object(self.b,'roster',return_value=b''), \
             patch.object(self.b,'error') as error:
            try:
                self.b.active(10,e.b.STAMP)
            except RuntimeError:
                cause=error.call_args.args[-1]
                if isinstance(cause, StopAtClaim):
                    raise cause
                self.assertIsInstance(cause, AssertionError)
                raise
            return error.called

    def test_early(self):
        c=store()
        with self.assertRaises(StopAtClaim):self.check(c)
        self.assertFalse(self.b.successor(c['s009:status']))
        regular=dict(saved(),stopReason='deadline',headroomStop=False,more=True,complete=False)
        self.assertTrue(self.b.successor(regular))
        self.assertFalse(self.b.successor(dict(regular,stopReason='budget-stop')))

    def test_never_repeat(self):
        c=store()
        c["s010:claim"]={"stamp":e.b.STAMP}
        self.assertFalse(self.check(c))

    def test_owner_stop(self):
        c=store()
        c["STOP"]=True
        with patch.object(self.b,'stop_between',return_value="owner stop") as stop:
            self.assertFalse(self.check(c))
            stop.assert_called_once()

    def test_changed_save(self):
        for key,value in dict(used=5,seam=60447,phase='playing',headroomStop=False,complete=False,
                              more=True,alive=23,stopReason='stop-request',halt='disk',pending=1).items():
            with self.subTest(key=key):
                c=store()
                c['s009:status'][key]=value
                with self.assertRaises(RuntimeError):self.check(c)
        for k in (e.PAUSE,'s009:job','s010:dispatch'):
            c=copy.deepcopy(store())
            c[k]={"stamp":"other"}
            with self.assertRaises(RuntimeError):self.check(c)

    def test_native_pin(self):
        self.assertIn(e.FINAL,self.clone)
        self.assertIn("if sig=='"+"f"*64+"':",self.clone)
        self.assertIn("else:\n        assert prior['stopReason']=='deadline'",self.clone)
        self.assertEqual(len(e.original_files()),10)

if __name__=="__main__":unittest.main()
