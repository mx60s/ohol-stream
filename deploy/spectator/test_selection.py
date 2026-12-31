import asyncio,time,unittest
from types import SimpleNamespace
from selection import Selection, accepted, RUN

class SelectionTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.now=t=int(time.time()*1000)
        self.main=dict(id=600,agentId='a06',lifeId=RUN+':600',name='Iris')
        self.other=dict(id=610,agentId='a07',lifeId=RUN+':610',name='Lila')
        self.view=SimpleNamespace(now=t,round=300,phase='playing',players=[self.main,self.other],lives=[])
        self.focus=dict(lifeId=self.main['lifeId'],agentId='a06',since=t-30000)
        self.reply=dict(runId=RUN,round=300,now=t,focus=self.focus)

    def test_exact_life(self):
        self.assertEqual(accepted(self.reply,self.view),dict(self.focus,reason=None))
        for changes in (dict(now=self.now+1000),dict(now=self.now-46000),dict(round=301),
                        dict(runId='other'),dict(focus=dict(self.focus,lifeId=RUN+':1'))):
            self.assertIsNone(accepted(dict(self.reply,**changes),self.view))

    def test_death(self):
        self.view.players=[self.other,dict(self.main,id=800,lifeId=RUN+':800')]
        self.assertIsNone(accepted(self.reply,self.view))
        self.view.lives=[dict(self.main,diedAt=self.now-150,status='dead')]
        self.assertEqual(accepted(self.reply,self.view)['lifeId'],self.main['lifeId'])
        self.view.now+=8000
        self.assertIsNone(accepted(self.reply,self.view))

    def test_cut(self):
        self.focus['private']='hidden'
        cut=self.focus['cutaway']=dict(kind='cutaway',since=self.now,until=self.now+10000,label='birth',
                reason='birth',returnTo='a06',target=dict(type='person',id='a07',lifeId=RUN+':610',
                playerId=610,private='hidden'),detail='hidden')
        self.assertEqual(accepted(self.reply,self.view)['cutaway']['target']['name'],'Lila')
        self.assertNotIn('hidden',str(accepted(self.reply,self.view)))
        cut['target']['playerId']=611
        self.assertNotIn('cutaway',accepted(self.reply,self.view))
        cut['target']=dict(type='animal',x=2,y=3,objectId=25,name='Wolf')
        self.assertEqual(accepted(self.reply,self.view)['cutaway']['target']['name'],'Wolf')
        self.view.now+=10000
        self.assertNotIn('cutaway',accepted(self.reply,self.view))

    async def test_frame_and_concurrency(self):
        count=0
        ready=asyncio.Event()
        async def decide():
            nonlocal count
            count+=1
            await ready.wait()
            return self.reply
        sel=Selection(decide)
        for _ in range(10):self.assertIsNone(sel(self.view))
        ready.set()
        await sel.pending
        self.assertEqual(sel(self.view)['agentId'],'a06')
        self.assertEqual(count,1)
        self.view.phase='stopped'
        self.view.round+=1
        self.assertIsNone(sel(self.view))
        self.assertEqual(count,1)

if __name__=='__main__':unittest.main()
