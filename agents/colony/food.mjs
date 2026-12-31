import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  cpSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  realpathSync, symlinkSync, writeFileSync, unlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { gzipSync, gunzipSync, inflateSync, deflateSync } from 'node:zlib';

const hash = b => createHash('sha256').update(b).digest('hex');
const stockSha = 'b6240587abf5873f90f4da618d14dac29400b2c459ffa18268e04cadb8342960';


// Only these five transitions may differ. All durations are in game seconds.
// Full wild bushes and banana plants produce six and seven fruits respectively.
export function foodRules(timers) {
  const edits = [
    {id:279,  target:30,   before:null, seconds:timers.emptyWildBush}, // empty wild bush
    {id:761,  target:762,  before:300,  seconds:timers.cactusBare}, // bare cactus
    {id:762,  target:763,  before:300,  seconds:timers.cactusFlower}, // flowering cactus
    {id:2145, target:2142, before:null, seconds:timers.emptyBananaPlant}, // empty banana plant
    {id:3946, target:30,   before:600,  seconds:timers.wateredWildBush}, // watered wild bush
  ];
  const added = edits.filter(e=>e.before===null);
  const existing = edits.filter(e=>e.before!==null);
  const filename = ({id}) => '-1_'+id+'.txt';
  const fileText = ({target},seconds) =>
      '0 '+target+' '+seconds+' 0.000000 0.000000 0 0 0 1'+(target===762||target===763?'':' 0 0');
  const row = ({id,target},seconds) => [-1,id,0,target,seconds,0,0,0,0];
  const isFoodTimer = r => r[0] === -1 && edits.some(e=>r[1]===e.id);

  // The transition bank uses directory order as a tie breaker while generating
  // use dummies. Enumerating the files afresh can change unrelated transitions
  // (e.g. a dog ageing into a different state). Rebuild the private cache in
  // the exact order used by this server binary at the original launch.
  function populateTransitionDir(src,dest) {
    const cache = readFileSync(join(src,'cache.fcz'));
    const heading = /^(\d+) (\d+) /.exec(cache.subarray(0,40).toString('latin1'));
    assert(heading && +heading[2] === cache.length - heading[0].length);
    const raw = inflateSync(cache.subarray(heading[0].length), {maxOutputLength:2<<20});
    assert.equal(raw.length,+heading[1]);
    const marker=raw.indexOf(35);
    assert(marker>0);
    const [count,...rows]=raw.subarray(0,marker).toString('ascii').trim().split('\n');
    assert.equal(rows.length,+count);
    const data=raw.subarray(marker+1);
    const names=new Set(readdirSync(src));
    assert(names.delete('cache.fcz'));
    for (const e of edits) assert.equal(names.has(filename(e)),e.before!==null);
    const lines=[String(rows.length+added.length)], parts=[];
    let n=0, consumed=0;
    function append(name,bytes) {
      lines.push(name+' '+n+' '+bytes.length);
      parts.push(bytes);
      n+=bytes.length;
    }
    function write(e) {
      const name=filename(e), b=Buffer.from(fileText(e,e.seconds));
      writeFileSync(join(dest,name),b,{flag:'wx',mode:0o600});
      append(name,b);
    }
    for(const line of rows) {
      const [name,pos,len,...extra]=line.split(' ');
      assert(/^-?\d+_-?\d+(?:_[A-Z]+)?\.txt$/.test(name) && names.delete(name));
      assert(extra.length===0 && +pos===consumed && +len>0);
      const file=join(src,name);
      assert(lstatSync(file).isFile());
      const bytes=readFileSync(file);
      assert(bytes.length===+len && bytes.equals(data.subarray(consumed,consumed+bytes.length)));
      consumed+=bytes.length;
      const edit=existing.find(e=>name===filename(e));
      if(edit) {
        assert.equal(bytes.toString(),fileText(edit,edit.before));
        write(edit);
      } else {
        symlinkSync(file,join(dest,name));
        append(name,bytes);
      }
    }
    assert(names.size===0 && consumed===data.length);
    for(const e of added) write(e);
    const payload=Buffer.concat([Buffer.from(lines.join('\n')+'\n#'),...parts]);
    const compressed=deflateSync(payload,{level:1});
    const result=Buffer.concat([Buffer.from(payload.length+' '+compressed.length+' '),compressed]);
    writeFileSync(join(dest,'cache.fcz'),result,{flag:'wx',mode:0o600});
    return hash(result);
  }

  // Preserve both baselines. The pinned Mac client and Linux build may resolve
  // unrelated category conflicts differently. Compare server against its own
  // unchanged bank and edit only the five rows in the original client catalog.
  function verifyCatalog(client, native, changed) {
    const {transitions:before, ...b}=native, {transitions:after, ...a}=changed;
    const {transitions:rows, ...c}=client;
    assert.equal(before.length,53322);
    assert.equal(rows.length,before.length);
    assert.equal(after.length,before.length+added.length);
    assert.equal(hash(JSON.stringify(a)),hash(JSON.stringify(b)), 'native object table drift');
    assert.equal(hash(JSON.stringify(a)),hash(JSON.stringify(c)), 'client object table drift');
    const selected=bank=>bank.filter(isFoodTimer).sort((a,b)=>a[1]-b[1]);
    for (const bank of [rows,before]) assert.deepEqual(selected(bank),existing.map(e=>row(e,e.before)));
    assert.deepEqual(selected(after),edits.map(e=>row(e,e.seconds)));
    const oldRows=before.filter(t=>!isFoodTimer(t)), newRows=after.filter(t=>!isFoodTimer(t));
    assert.equal(oldRows.length,newRows.length);
    for (let i=0;i<oldRows.length;i++) assert.deepEqual(oldRows[i],newRows[i],'unrelated native change at '+i);
    // Preserve frozen client row order, including duplicate variants.
    for (const e of existing) rows.splice(rows.findIndex(r=>r[0]===-1 && r[1]===e.id),1,row(e,e.seconds));
    for (const e of added) {
      const j=rows.findIndex(t=>(t[0]>0?t[0]:t[1])>e.id);
      assert(j>0);
      rows.splice(j,0,row(e,e.seconds));
    }
    assert.deepEqual(selected(rows),selected(after));
    return Buffer.from(JSON.stringify(client));
  }

  // Call before creating GameData, once per launcher. install() then attaches
  // the verified native data to each freshly staged world before native spawn.
  function prepareFoodOverlay({build,root,patches,scratch}) {
    for (const d of [build,root]) assert.equal(realpathSync(d), d);
    const server = join(build, 'OneLife/server');
    const stamp = readFileSync(join(server, 'mtsPatches.txt'), 'utf8');
    assert.equal(/^digest ([a-f0-9]{64})$/m.exec(stamp)?.[1], patches);
    assert.equal(/^binary ([a-f0-9]{64})$/m.exec(stamp)?.[1], hash(readFileSync(join(server, 'OneLifeServer'))));
    const baseBytes = readFileSync(join(root,'data/game-data.json.gz'));
    assert.equal(hash(baseBytes), stockSha);
    const src = realpathSync(join(server, 'transitions'));
    assert.equal(src, join(build,'OneLifeData7/transitions'));
    const temp = scratch;
    mkdirSync(temp, {mode:0o700});
    const dest = join(temp,'verified-transitions');
    mkdirSync(dest, {mode:0o700});
    const cacheHash=populateTransitionDir(src,dest);
    // Load the new transition bank in dump-only mode in a scratch directory.
    // The dump uses *stock* settings. GameData and the live native server both
    // apply the study's independent work-window and ember overrides at startup.
    for (const name of ['objects','categories','tutorialMaps','contentSettings','dataVersionNumber.txt','isAHAP.txt']) {
      symlinkSync(join(server,name), join(temp,name));
    }
    cpSync(join(server,'settings'), join(temp,'settings'), {recursive:true});
    function readBank(folder, name) {
      const link=join(temp,'transitions'), path=join(temp,name);
      symlinkSync(folder,link);
      execFileSync(join(server,'OneLifeServer'), [], {
        cwd:temp,env:{PATH:'/usr/bin:/bin',HOME:temp,LANG:'C',TMPDIR:temp,OHOL_DUMP_GAME_DATA:path},
        timeout:30000,stdio:['ignore','ignore','pipe'],maxBuffer:1<<20,
      });
      unlinkSync(link);
      return readFileSync(path);
    }
    const stock=readBank(src,'stock.json'), bytes=readBank(dest,'wild-food.json');
    assert.equal(hash(readFileSync(join(dest,'cache.fcz'))),cacheHash,'native transition enumeration changed');
    const changed=JSON.parse(bytes);
    const client=verifyCatalog(JSON.parse(gunzipSync(baseBytes)),JSON.parse(stock),changed);
    const encoded = gzipSync(client, {level:3});
    const gameDataPath = join(temp,'game-data.json.gz');
    writeFileSync(gameDataPath,encoded,{flag:'wx',mode:0o600});
    const identity = Object.freeze({
      version:1, rule:'west88-wild-food', activatedAfterTurn:0,
      timers:edits.map(e=>({...e})),
      baseGameDataSha256:stockSha, gameDataSha256:hash(encoded),
      baseNativeCatalogSha256:hash(stock), nativeCatalogSha256:hash(bytes), transitions:changed.transitions.length,
    });
    process.env.GAME_DATA_PATH=gameDataPath;
    // Run directory must be isolated on each attempt. The launcher preserves a
    // real transitions directory instead of linking it to the stock content.
    function install(world) {
      assert(world.endsWith('/world'));
      mkdirSync(world,{recursive:true,mode:0o700});
      assert.equal(realpathSync(world),world);
      const folder=join(world,'transitions');
      mkdirSync(folder,{mode:0o700});
      for (const name of readdirSync(dest)) {
        const from=join(dest,name), to=join(folder,name);
        if(lstatSync(from).isSymbolicLink()) symlinkSync(join(src,name),to);
        else cpSync(from,to,{force:false,errorOnExist:true});
      }
      assert.equal(hash(readFileSync(join(folder,'cache.fcz'))),cacheHash);
      for (const e of edits) assert.equal(readFileSync(join(folder,filename(e)),'utf8'),fileText(e,e.seconds));
    }
    return {gameDataPath,identity,install};
  }

  function assertFoodGameData(gd) {
    assert.equal(gd.allTransitions().length,53322+added.length);
    assert.equal(gd.get(30).numUses,6);
    assert.equal(gd.get(2142).numUses,7);
    assert.equal(gd.transition(0,5023).newTarget,279);
    assert.equal(gd.transition(0,6953).newTarget,2145);
    for (const actor of [210,382]) assert.equal(gd.transition(actor,279).newTarget,3946);
    for (const [id, target, seconds] of [
      ...edits.map(e => [e.id, e.target, e.seconds]), [763, 761, 300 * gd.timerScale(763)],
    ]) {
      const t = gd.transition(-1,id);
      assert.deepEqual([t.newTarget,t.autoDecaySeconds,t.move],[target,seconds,0],'invalid timer '+id);
    }
    for (const id of [30,2142,5023,5024,5025,5026,5027,6953,6954,6955,6956,6957,6958]) {
      assert.equal(gd.transition(-1,id),undefined);
    }
  }
  return {prepareFoodOverlay,assertFoodGameData};
}
