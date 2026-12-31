"""Choose a living participant using the public, visible state alone."""
from collections import Counter
import re

# Public outcomes only. Never extend on a plan, an attempt, or a pickup.
SCENE=re.compile(r' -> [^;]*(?:kiln|forge|hot adobe oven|shot (?:goose|turkey|wolf|bison|bear)|snared rabbit|raw (?:rabbit|turkey|goose)|smelting|hot iron|steel ingot|cooked omelette|wet planted|harvested|shucked corn)\b',re.I)
def unfinished(text):
    if not text.startswith('use (') or ' -> use: ' not in text:return False
    parts=text.split(' -> use: ',1)[1].split('; ')
    for part in parts:
        before,_,after=part.partition(' -> ')
        if after and not before.endswith(' nothing') and after!='nothing' and SCENE.search(' -> '+after):
            return True
    return False

class Director:
    def __init__(self,ms=55_000):
        self.shot=ms
        self.focus=None
        self.family=None
        self.hold_until=0
        self.last={}
        self.last_family={}
    def choose(self,frame):
        now=frame['now']
        people=[p for p in frame['players'] if p.get('lifeId') and p.get('agentId')
                and p.get('x') is not None and p.get('y') is not None
                and (p['x'],p['y'])!=(1977,1977)]
        if self.focus and (current:=next((p for p in people if p['lifeId']==self.focus['lifeId']),None)):
            start=self.focus['since']
            end=start+self.shot
            # One short extension, capped even when the subject keeps crafting.
            if end-12_000<=now<=end+4_000 and self.hold_until<=end and any(
                  e.get('kind')=='action' and e.get('playerId')==current['id']
                  and end-12_000<=e['t']<=now and unfinished(e.get('text',''))
                  for e in frame.get('events',[])):
                self.hold_until=end+18_000
            if start<=now<self.hold_until:
                return self.focus
        if not people:
            self.focus=None
            return dict(agentId=None,lifeId=None,since=now,reason=None)
        def family(p):return str(p.get('lineageId') or p.get('family') or p.get('eveId') or 'unknown')
        recent=Counter()
        for e in frame.get('events',[]):
            if not now-30_000<=e['t']<=now:continue
            if e['kind']=='say': recent[e['playerId']]+=3
            if e['kind']=='action' and '->' in e['text'] and 'Nothing happened' not in e['text']:
                recent[e['playerId']]+=4 if unfinished(e['text']) else 1
        def score(p):
            group=sum(abs(p['x']-o['x'])<5 and abs(p['y']-o['y'])<4 and o['id']!=p['id'] for o in people)
            # Rotate families first. Inside each one, favour conversation and shared work.
            return (-self.last_family.get(family(p),0), (p.get('age') or 0)>=3,
                    self.focus is None or p['lifeId']!=self.focus['lifeId'],
                    min(group,3)*2+min(recent[p['id']],9)+bool(p.get('held'))*2
                    -8*(self.last.get(p['lifeId'],0)>now-300_000),
                    -self.last.get(p['lifeId'],0),-p['id'])
        p=max(people,key=score)
        self.hold_until=now+self.shot
        self.family=family(p)
        self.last_family[self.family]=now
        self.last[p['lifeId']]=now
        self.focus=dict(agentId=p['agentId'],lifeId=p['lifeId'],since=now,reason=None)
        return self.focus
