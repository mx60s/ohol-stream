import assert from 'node:assert/strict';

// The clock in West 38 advances 2.4 seconds per round. Both prompts last one game year.
const year=25;
export const prompts=Object.freeze({
  founder:"\n\nTalk with the other founders and agree on a role for each of you. A role is a major part of community life that you take responsibility for throughout your life. Give your role a name and tell the others what they can count on you for. You can help with other things too.",
  parent:"\n\nYour child is old enough to talk with you. Give them a role based on what the community needs and what you’ve learned. Name the role and explain what part of community life they’ll take responsibility for throughout their life. Tell them why it matters, how to get started, and that they can help with other things too."
});
export function validSystem(text,hash,base) {
  return typeof text==='string' && (hash(text)===base || Object.values(prompts).some(s=>text.endsWith(s)&&hash(text.slice(0,-s.length))===base));
}
export function assignments(founders,round){
  const roster=new Map(),seen=new Set();
  const windows=[];
  function birth({playerId,generation,x,y,eve,motherId}){
    assert(!roster.has(playerId));
    const now=round();
    if(eve)assert(founders.includes(x+','+y));
    else assert(roster.has(motherId));
    roster.set(playerId,{alive:true,generation});
    const start=now+(eve?0:5*year);
    windows.push({player:eve?playerId:motherId,child:eve?null:playerId,kind:eve?'founder':'parent',start,end:start+year,shown:0});
  }
  function death(id){const p=roster.get(id); if(p)p.alive=false;}
  function prompt(player){
    if(!roster.get(player)?.alive)return '';
    const t=round();
    const w=windows.find(w=>w.player===player && t>=w.start && t<w.end && (w.child===null||roster.get(w.child)?.alive));
    if(!w)return '';
    const key=player+'/'+t;
    if(!seen.has(key)){seen.add(key);w.shown++;}
    return prompts[w.kind];
  }
  return {birth,death,prompt,report:()=>windows.map(w=>({...w}))};
}
