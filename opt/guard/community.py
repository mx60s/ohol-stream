"""Player-facing edits to compiled game status lines. Never change other players' speech or the assistant's history."""
import re
PRIOR_COMMUNITY="Over generations, a community may need to store food, organize supply routes, develop tools and new ways of working, raise children, pass on skills, hunt, or defend itself. People can share these tasks."
SHARING='Consider sharing what you discover with others, including younger generations.'
COMMUNITY=PRIOR_COMMUNITY+" "+SHARING
HOME="When you find a good place to live, consider making it a home base. Bring useful supplies back there to share. Communities may run out of nearby food if other methods besides foraging aren't established, and you'll need to migrate."
PREVIOUS_HOME="When you find a good place to live, consider making it a home base. Bring useful supplies back there to share, and move on if food runs short."
RETIRED="Establishing different roles can get more done."
TEMP={'comfortable':'comfortable','very cold':'cold','cold':'cool','hot':'warm','very hot':'hot'}
STATUS=re.compile(r'^(Hands: [^\n]+?\. Food: -?\d+ of \d+\. )Heat: (comfortable|very cold|cold|hot|very hot)\.(?=\r?$)',re.M)
NOTICE=re.compile(r"^((?:- )?)You are (cold|hot)\. You will get hungrier a little faster until you're not anymore\.(?=(?: You will remember this\.)?\r?$)",re.M)
def change(s,counts):
    def label(m):
        counts[1]+=1
        return m[1]+'Weather: '+TEMP[m[2]]+'.'
    def notice(m):
        counts[2]+=1
        return m[1]+('Cold'if m[2]=='cold'else 'Heat')+' makes your food meter drop faster. It does no direct harm.'
    return NOTICE.sub(notice,STATUS.sub(label,s))
def apply(kind,out):
    if kind not in ('decision','think'):return
    counts=[0,0,0]
    def transform(role,s):
        if role=='system':
            # The new client emits both blocks and Weather itself. Older test fixtures
            # can still pass through this adapter without duplicating either paragraph.
            if HOME+'\n'+RETIRED in s:
                s=s.replace(HOME+'\n'+RETIRED,HOME)
            marker = HOME if HOME in s else PREVIOUS_HOME
            if marker in s:
                assert s.count(HOME) + s.count(PREVIOUS_HOME) == 1
                counts[0] += 1
                assert RETIRED not in s
                assert s.count('your food and the heat.')+s.count('your food and the local weather.') == 1
                s = s.replace('your food and the heat.', 'your food and the local weather.')
                if PRIOR_COMMUNITY in s:
                    assert s.count(PRIOR_COMMUNITY)==1
                    if COMMUNITY not in s:
                        assert SHARING not in s and PRIOR_COMMUNITY+'\n\n'+marker in s
                        s=s.replace(PRIOR_COMMUNITY,COMMUNITY)
                    assert s.count(SHARING)==1 and COMMUNITY+'\n\n'+marker in s
                    return s.replace(marker,HOME)
                assert SHARING not in s
                return s.replace(marker,COMMUNITY+'\n\n'+HOME)
            return s
        return change(s,counts)
    msgs=[]
    for msg in out['messages']:
        role=msg['role']
        if role not in ('user','system','tool'):
            msgs.append(msg);continue
        c=msg['content']
        if isinstance(c,str):
            c=transform(role,c)
        else:
            c=[dict(chunk,text=transform(role,chunk['text']))if chunk.get('type')=='text' else chunk for chunk in c]
        msgs.append(dict(msg,content=c))
    assert counts[0]==1
    out['messages']=msgs
    return counts
def install(relay,log):
    orig=relay.prepare
    def prepare(q):
        kind,out=orig(q)
        counts=apply(kind,out)
        if counts and log:log(kind,counts)
        return kind,out
    relay.prepare=prepare
