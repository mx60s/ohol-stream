"""Offline West 89 s011 checks. No network, game calls, or writes to the release tree."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch
from modal._serialization import serialize

import roll_iron as i
import test_early_clothing as fixtures


def saved():
    h = fixtures.saved()
    return dict(h, slot="s010", physical="s010", seam=i.e.TURN, turn=i.TURN, exported=i.TURN,
                alive=23, births=972, deaths=949, now=1798755189906, startedAt=1798754264803,
                transfer=dict(hydrated=dict(files=2561)), cumulativeMicro=8000000,
                backup=dict(name="complete", bytes=110000, sha="d"*64))


class TestIron(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(folder.cleanup)
        cls.root = Path(folder.name).resolve()
        before = i.e.original_files()
        for name in i.REQUIRED:
            target = cls.root / "agents/src" / name
            target.parent.mkdir(parents=True, exist_ok=True)
            raw = before.get(i.r.ROOT+name) or (i.stage.checkpoint.C / "frozen/agents/src" / name).read_bytes()
            target.write_bytes(raw + b"\n// synthetic recipe for checks\n")
        cls.roster = b"simulated final roster"
        cls.digest = i.r.digest(cls.roster)
        cls.marker, cls.files = i.data_for(saved(), cls.digest, cls.root)
        cls.bridge = types.ModuleType("test_bridge")
        exec(compile(cls.files[i.e.BRIDGE],i.e.BRIDGE,"exec"),cls.bridge.__dict__)

    def test_manifest(self):
        patch_files = set(self.marker["files"])
        self.assertEqual(patch_files, {i.e.BRIDGE, i.e.CLONE,
            *(i.r.CLIENT+x for x in ("frozen.sha256","client.sha256","release.json")),
            *(i.r.ROOT+x for x in i.REQUIRED)})
        expected = {**i.e.CHILD["files"], **i.e.CHILD["spectator"], **self.marker["files"]}
        for target, raw in self.files.items():
            self.assertEqual(i.r.digest(raw),expected[target])
        manifest = self.files[i.r.CLIENT+"frozen.sha256"]
        for name in i.REQUIRED+i.OPTIONAL:
            self.assertIn((expected[i.r.ROOT+name]+"  ./agents/src/"+name+"\n").encode(),manifest)
        release = self.files[i.r.CLIENT+"release.json"]
        client = self.files[i.r.CLIENT+"client.sha256"]
        self.assertIn(i.r.digest(manifest).encode(),release)
        self.assertIn(i.r.digest(manifest).encode(),client)
        self.assertIn(i.r.digest(release).encode(),client)
        self.assertIn(i.FINAL.encode(),self.files[i.e.CLONE])
        self.assertIn(i.e.FINAL.encode(),self.files[i.e.CLONE])
        self.assertIn(b"else:\n        assert prior['stopReason']=='deadline'",self.files[i.e.CLONE])

    def test_bundle_binds_optional_source(self):
        p = self.root/"agents/src/agent/trace.ts"
        self.addCleanup(p.unlink)
        p.write_bytes(self.files[i.r.ROOT+"agent/trace.ts"]+b"\n// synthetic addition\n")
        _, other = i.package(self.root)
        self.assertNotEqual(other['version'],self.marker['bundle'])
        self.assertIn(i.r.ROOT+"agent/trace.ts",other["files"])

    def test_only_approved_status(self):
        for k,v in dict(turn=62233, alive=24, pending=1, committed=False, failed=True, transfer={},
                        stopReason='stop-request', more=True, startedAt=1, headroomStop=False).items():
            with self.subTest(k=k), self.assertRaises(AssertionError):
                i.verify_status(dict(saved(), **{k:v}))

    def control(self):
        c = fixtures.store()
        stamp = {"stamp":i.b.STAMP}
        h = saved()
        c.update({"s010:status":h, "latest":h, "s010:claim":stamp, "s010:job":i.JOB,
                  "s011:dispatch":stamp, i.PAUSE:i.INTENT})
        return c

    def attempt(self, c, n=11, raw=None):
        b = self.bridge
        with patch.object(b.modal.Dict, 'from_name', return_value=c), \
             patch.object(b,'registered',return_value={}), \
             patch.object(b,'roster',return_value=raw or self.roster), \
             patch.object(b,'error') as error, \
             patch.object(c,'put',side_effect=fixtures.StopAtClaim) as put:
            try:
                b.active(n,i.b.STAMP)
            except RuntimeError:
                exc = error.call_args.args[-1]
                if isinstance(exc,fixtures.StopAtClaim):
                    self.assertEqual(put.call_args.args[0],"s%03d:claim"%n)
                    return True
                self.assertIsInstance(exc, AssertionError)
            return False

    def test_one_authorized_handoff(self):
        self.assertTrue(self.attempt(self.control()))
        self.assertFalse(self.attempt(self.control(),raw=b"other"))
        for k in ("s010:job","s011:dispatch",i.PAUSE):
            c = self.control()
            c[k]={"stamp":"wrong"}
            self.assertFalse(self.attempt(c))
        c = self.control()
        c["STOP"] = True
        self.assertFalse(self.attempt(c))
        c = self.control()
        c["s011:claim"] = {"stamp":i.b.STAMP}
        self.assertFalse(self.attempt(c))
        c = self.control()
        c["s010:status"]["used"]=8
        c["s010:status"]["cumulativeMicro"]=12000000
        self.assertFalse(self.attempt(c))

    def test_later_deadlines_only(self):
        c = self.control()
        h = dict(saved(), slot="s011",physical="s011",turn=63000,exported=63000,seam=i.TURN,cumulativeMicro=12000000)
        c.update({"s011:status":h,"latest":h,"s011:claim":c["s010:claim"],"s012:dispatch":c["s011:dispatch"]})
        self.assertFalse(self.attempt(c,n=12))
        h.update(more=True,complete=False,headroomStop=False,stopReason="deadline")
        self.assertTrue(self.attempt(c,n=12))

    def test_idle_requires_exact_lineage_no_writer_no_duplicate(self):
        c = self.control()
        del c["s011:dispatch"]
        old = dict(parent=i.b.STAMP,verified=True,cost=0,source=i.b.SEALED,version=i.previous.ADMISSION)
        reader = dict(parent=old["version"],version=i.previous.READER)
        c.update({"handoff89:v2":old,"handoff89:reader-v1":reader,"handoff89:transfer-v1":i.stage.base,
                  "s008:admission-release":i.previous.ADMISSION,"s008:reader-release":i.previous.READER,
                  "s010:claimed":dict(hash=i.b.NATIVE),
                  "progress":dict(slot="s010",micro=8000000,healthy=True,finished=True,reason="budget-stop")})
        for name, key, record in i.layers(c,None)[:-1]:
            c[key] = record
            c["s010:"+name+"-release"] = record["version"]
        stats = types.SimpleNamespace(num_running_inputs=0,backlog=0)
        with patch.object(i.e,'data_for',return_value=(i.EARLY,{})), \
             patch.object(i.b,'registered',return_value=i.e.PREDECESSOR), \
             patch.object(i.b,'roster',return_value=self.roster), \
             patch.object(i.modal.App,'lookup') as lookup, patch.object(i.modal.Function,'from_name') as fn:
            lookup.return_value.app_id=i.e.PREDECESSOR["app"]
            fn.return_value.hydrate.return_value.object_id=i.e.PREDECESSOR["function"]
            fn.return_value.get_current_stats.return_value=stats
            self.assertEqual(i.idle(c,None)[2],self.digest)
            for changes in ({"s011:job":"other"},{"s011:dispatch":{}},{"s010:early-clothing-release":"wrong"},
                            {"STOP":True},{i.PAUSE:{}},{"s010:unverified":{}},{i.KEY:self.marker}):
                with self.subTest(keys=list(changes)), self.assertRaises(AssertionError):
                    i.idle({**c,**changes},None)
            for key in ("num_running_inputs","backlog"):
                setattr(stats,key,1)
                with self.assertRaises(AssertionError):
                    i.idle(c,None)
                setattr(stats,key,0)

    def test_archive_binding(self):
        c = {"archive-job":json.loads(i.e.STARTED.read_bytes())["archive"]}
        with self.assertRaises(AssertionError):
            i.archive_done(c,self.digest)
        c["archive-job"]="mock"
        with patch.object(i.modal.FunctionCall,'from_id') as call, patch.object(i.modal.Volume,'from_name') as volume:
            call.return_value.get.return_value=[]
            with self.assertRaises(AssertionError):
                i.archive_done(c,self.digest)
            call.return_value.get.return_value=[i.b.GAME]
            volume.return_value.read_file.return_value = [b'wrong']
            with self.assertRaises(AssertionError):
                i.archive_done(c,self.digest)
            volume.return_value.read_file.return_value = [self.roster]
            self.assertEqual('mock',i.archive_done(c,self.digest))

    def test_serialized_successor(self):
        c=self.control()
        old=dict(parent=i.b.STAMP,verified=True,cost=0,source=i.b.SEALED,version=i.previous.ADMISSION)
        reader=dict(parent=old['version'],version=i.previous.READER)
        early=i.e.data_for(c['s009:status'],'c'*64)[0]
        iron=dict(self.marker,parent=early['version'])
        iron.pop("version")
        iron["version"]=i.b.digest(iron)
        c.update({'handoff89:v2':old,'handoff89:reader-v1':reader,'handoff89:transfer-v1':i.stage.base,
                  's008:admission-release':i.previous.ADMISSION,'s008:reader-release':i.previous.READER})
        chain=i.layers(c,iron)
        chain=chain[:-2]+((chain[-2][0],chain[-2][1],early),chain[-1])
        c.update({k:m for _,k,m in chain})
        pins={**i.e.CHILD['files'],**i.e.CHILD['spectator'],**early['files'],**iron['files']}
        payload=self.root/"payload"
        payload.write_bytes(serialize((i.dispatcher(chain),dict(c),pins,i.b.STAMP)))
        subprocess.run([sys.executable,"-IB","-c", """
from pathlib import Path
import hashlib,json,pickle,sys,types,modal
from unittest.mock import patch
run,c,pins,stamp=pickle.loads(Path('payload').read_bytes())
class Store(dict):
    def put(self,key,value,skip_if_exists):
        assert skip_if_exists
        if key in self:return False
        self[key]=value
        return True
store=Store(c)
seen=[]
sha=hashlib.sha256
def digest(value):
    return sha(json.dumps(value,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest()
sys.modules['bridge']=types.SimpleNamespace(STAMP=stamp,SERIES='mock',digest=digest,
    SEALED=c['handoff89:v2']['source'],TRANSFER=c['handoff89:transfer-v1']['version'],
    error=lambda *args: seen.append('error'),active=lambda n,s:seen.append(n))
sys.modules['broadcaster89']=types.SimpleNamespace(observe=lambda n:seen.append('camera'))
with patch.object(modal.Dict,'from_name',return_value=store),patch.object(Path,'read_bytes',lambda p:str(p)),patch.object(hashlib,'sha256',lambda x:types.SimpleNamespace(hexdigest=lambda:pins[x])):
    run(11,stamp)
    assert seen==['camera',11]
    assert store['s011:iron-release']==store['handoff89:iron-v1']['version']
    assert store['s011:clothing-release']==store['handoff89:clothing-v1']['version']
    assert store['s011:early-clothing-release']==store['handoff89:early-clothing-v1']['version']
    run(12,stamp)
    assert seen[-2:]==['camera',12]
    pins['/opt/client/frozen/agents/src/game/search.ts']='wrong'
    try:run(13,stamp)
    except RuntimeError:pass
    else:raise AssertionError('wrong source allowed')
    assert seen[-1]=='error' and 's013:iron-release' not in store
"""],cwd=self.root,check=True)


# Optional one-shot offline image check. It is never run during unit-test discovery.
BOOK = r"""
import { GameData } from "./src/game/gameData.ts";
import { traceRig, call } from "./src/agent/trace-rig.ts";
import { recallTopic } from "./src/agent/traceview.ts";
import assert from "node:assert/strict";
const gd = new GameData();
const {A, game} = traceRig({ gd,
  players:[{id: 1, x:0, y:0, age:20, held:0, female:true}],
  over:{traceRecipeOnly:true,traceCraftingHelp:true}, decisions:[call("look")] });
const ctx=A.recallCtx(A.viewCtx(game.world));
assert.ok(ctx.traceRecipeOnly);
const pages=Object.fromEntries(["iron ore","well site","Ready Well Site"].map(t => [t,recallTopic(t,ctx,20)]));
console.log(JSON.stringify(pages));
"""


def image_probe():
    def run(pins, book, original):
        import hashlib, json, os, re, subprocess
        from pathlib import Path
        assert __debug__ and "OPENROUTER_API_KEY" not in os.environ
        for name, digest in pins.items():
            p=Path(name)
            assert p.resolve()==p and hashlib.sha256(p.read_bytes()).hexdigest()==digest, name
        check = subprocess.run(["/bin/bash","/opt/client/run.sh","v38-89-west","--check"],
                               capture_output=True, text=True, timeout=160, check=True)
        report, = [json.loads(x.split(" ",1)[1]) for x in check.stderr.splitlines()
                   if x.startswith("HARVEST_CHECK ")]
        assert report["mode"] == "offline-fixtures"
        tools = next(v["tools"] for v in json.loads(check.stdout).values() if v.get("tools"))
        assert {"wear","undress","recall"} <= {t["function"]["name"] for t in tools}
        assert original == dict(system=report["systemHash"], native=report["nativeHash"],
                                model=report["model"], tools=len(tools), offline=True, verified=True)
        reply = subprocess.run(["node","--import","tsx","--input-type=module","-e",book],
                               cwd="/opt/client/frozen/agents", capture_output=True, text=True,
                               env={"PATH":os.environ["PATH"],"OHOL_NO_DOTENV":"1"}, timeout=60,check=True)
        pages = json.loads(reply.stdout.splitlines()[-1])
        for topic, text in pages.items():
            print(topic,text,flush=True)
            assert not re.search(r"Ready Well Site\s+on\s+(?:a\s+)?Muddy Iron Vein",text,re.I)
            assert re.search(r"Natural Spring",text,re.I),topic
            assert re.search(r"\b(?:9|nine)\b",text,re.I),topic
        for topic in ("iron ore","Ready Well Site"):
            text=pages[topic].lower()
            assert "muddy iron vein" in text and ("row" in text or ("east" in text and "west" in text)),topic
            assert re.search(r"automat|itself|without|loosen|expose|unlock",text),topic
        assert "bare hands" in pages["iron ore"].lower()
        return dict(identity=original, pages=pages)
    return run


def check_image(bundle):
    import modal
    files, meta = i.package()
    assert meta["version"] == bundle
    output = i.OUT / ("tested-"+bundle+".json")
    assert not output.exists(), "Inspect existing signed input and test result before repeating"
    pins = {**i.e.CHILD["files"], **i.e.CHILD["spectator"], **i.EARLY["files"], **meta["files"]}
    prior = json.loads((i.e.OUT / "checked.json").read_bytes())["proof"]
    assert prior["native"] == i.b.NATIVE and prior["model"] == i.b.MODEL
    assert prior["system"] == json.loads(files[i.r.CLIENT+"release.json"])["systemHash"]
    # The candidate client and all manifests are final before the archive is
    # sealed. The s011-only bridge and clone receipt checks run in the separate
    # isolated tests above. No production key, world volume, or network.
    app = modal.App("ohol-west89-iron-check", include_source=False)
    with tempfile.TemporaryDirectory() as tmp:
        fn = app.function(image=i.r.image(tmp,files), serialized=True, name="check",
                          cpu=2, memory=4096, block_network=True, timeout=280, retries=0)(image_probe())
        with modal.enable_output(), app.run():
            job = fn.spawn(pins, BOOK, prior)
            proof = job.get(timeout=340)
            assert proof["identity"] == prior and (files,meta) == i.package()
            with output.open("x") as dst:
                json.dump(dict(worker=job.object_id, client=meta, proof=proof), dst, indent=2)
            print("Verified client",bundle,proof["identity"],flush=True)


if __name__=="__main__":
    if sys.argv[1:2] == ["--image"]:
        _,_,digest = sys.argv
        check_image(digest)
    else:
        unittest.main()
