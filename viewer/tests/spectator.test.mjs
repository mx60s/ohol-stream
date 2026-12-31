import test from 'node:test'
import assert from 'node:assert/strict'
import {normState,normMinimap} from '../src/data/normalize.ts'
import {resolveDataMode} from '../src/data/config.ts'

test('spectator state carries a paused snapshot and only elapsed play time', () => {
  const run = normState({run:{id:'test', round:84, activeMs:5200, label:'West', status:'paused', pauseReason:'Between sessions'}}).run
  assert.deepEqual([run.round,run.activeMs,run.label,run.status,run.pauseReason], [84,5200,'West','paused','Between sessions'])
  assert.equal(normState({run:{activeMs: 'a string'}}).run.activeMs,undefined)
})

test('a stream URL can still target the original service or a fixture', () => {
  assert.deepEqual(resolveDataMode('?api=https://elsewhere.example','https://stream.example'), {kind:'http',base:'https://elsewhere.example'})
  assert.deepEqual(resolveDataMode('?fixture=live1','https://stream.example'), {kind:'fixture',name:'live1'})
})

test('minimap preserves precise cells and a dropped connection cannot replace them with nearby tiles', async t => {
  // Use the same TypeScript and fixture import transforms as the viewer.
  const {createServer} = await import('vite')
  const vite = await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null}, optimizeDeps:{noDiscovery:true},logLevel:'error'})
  t.after(() => vite.close())
  const {HttpClient} = await vite.ssrLoadModule('/src/data/client.ts')
  const client = new HttpClient('https://spectator.example')
  const atlas = {runId:'pilot-v38-89-west', block:1, cells:[[-2,1,0,0,0],[-1,1,5,0,0]]}
  const replies = [atlas, atlas, 503, 404, {...atlas,cells:atlas.cells.slice(0,1)}]
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, 'https://spectator.example/api/minimap?format=rows')
    const r = replies.shift()
    return typeof r === 'number' ? new Response('',{status:r}) : Response.json(r)
  })
  const map = await client.minimap()
  assert.deepEqual(map,atlas)
  assert.equal(await client.minimap(),map)
  await assert.rejects(client.minimap())
  assert.equal(await client.minimap(),map)
  assert.equal(await client.minimap(),map)
  assert.equal(replies.length,0)
})

test('explored rows preserve gaps, negative positions and one-tile paths', () => {
  const runId = 'pilot-v38-89-west'
  const body = {runId,block:1,count:4,rows:[[-6,-5,0,2],[-3,-5,1,1],[2,12,4,1]]}
  assert.deepEqual(normMinimap(body),{...body,cells:[]})
  assert.throws(() => normMinimap({...body,count:3}))
  assert.throws(() => normMinimap({...body,rows:[[-6,-5,0,2],[-5,-5,1,2]]}))
  assert.throws(() => normMinimap({...body,rows:[[1,2,3,2_000_001]]}))
})

test('a local spectator stays on its own origin and has no West archive', async t => {
  const previous = globalThis.window
  t.after(() => {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  })
  globalThis.window = {location:{search:'?spectator=1'}}
  const {dataMode, west89, publicFeed, pageHref, isBroadcast} = await import('../src/data/config.ts?local-test')
  assert.deepEqual(dataMode, {kind:'http',base:''})
  assert.equal(publicFeed,true)
  assert.equal(west89,false)
  assert.equal(isBroadcast('colony-replication-2'),true)
  assert.equal(isBroadcast('study-1'),false)
  assert.equal(pageHref('stream'),'stream.html?spectator=1')
  const run = normState({run:{model:'new/model',narration:'A fresh start.'}}).run
  assert.equal(run.model,'new/model')
  assert.equal(run.narration,'A fresh start.')
})

test('local surnames and colours belong to one founding life within one run', async () => {
  const {familyFor} = await import('../src/stream/family.ts')
  const key = 'colony-r1:2'
  const color = familyFor(key).color
  assert.equal(familyFor(key,'ELM OAK').name,'Oak')
  assert.equal(familyFor(key,'RENAMED').color,color)
  assert.equal(familyFor('colony-r2:2','ELM PINE').name,'Pine')
  assert.equal(familyFor(key).name,'Oak')
})
