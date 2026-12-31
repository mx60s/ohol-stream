// Per-observer map. Keep only the previous frame per living body. Each tile's
// nested contents use the native [id, ...subitemIds] representation. 0 means
// empty, -1 in the biome column means the object was seen without its terrain.
const stack=obj=>[obj.id,...obj.contained.map(c=>[c.id,...c.sub])];
export function recorder(log,radius=8){
  let previous=new Map();
  return function record(agents,turn,gameTime){
    const next=new Map(),t=Date.now();
    for(const a of agents){
      const w=a.world,me=w?.self;
      if(a.status!=='alive'||!me||w.dead||w.selfId!==me.id)continue;
      const [x,y]=w.posOf(me);
      const before=previous.get(me.id);
      const reset=!before||before.w!==w||before.turn!==turn-1||turn%100===0;
      const cells=new Map(),tiles=[];
      for(let j=y-radius;j<=y+radius;j++)for(let i=x-radius;i<=x+radius;i++){
        const c=w.cell(i,j);
        if(!c)continue;
        const key=i+','+j;
        cells.set(key,c);
        if(!reset){
          const old=before.cells.get(key);
          if(old===c)continue; // MC and MX replace entire cell records.
          if(old&&old.biome===c.biome&&old.floor===c.floor&&old.obj.id===c.obj.id&&
            JSON.stringify(old.obj.contained)===JSON.stringify(c.obj.contained))continue;
        }
        tiles.push([i,j,c.biome,c.floor,...stack(c.obj)]);
      }
      log.write('tiles.jsonl',{t,turn,gameTime,playerId:me.id,agentId:a.id,x,y,radius,reset,held:stack(me.held),tiles});
      next.set(me.id,{w,turn,cells});
    }
    previous=next;
  };
}
