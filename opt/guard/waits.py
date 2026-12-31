"""Compact completed consecutive waits on provider-bound prompts only.

Keep game tools, raw histories, receipt details and decisions intact. The
event clock shows durations spent waiting, excluding decision overhead.
"""
import json,re
from structured import string
WAIT=re.compile(r'You waited ([0-4])(?: of ([1-4]))? turns?( and were woken)?\.')
WRAP='<tool_response>\n'
END='\n</tool_response>'
MINIMUM=3
def parse(q,i,rendered,kind):
    """Match one complete historical action/receipt pair. Fail open on unrecognized text."""
    if i+1>=len(rendered):return
    act,res=rendered[i:i+2]
    if act['role']!='assistant' or res['role']!='user':return
    if kind=='decision':
        aa,bb=q['messages'][i:i+2]
        c=aa.get('tool_calls') or []
        if len(c)!=1 or bb.get('role')!='tool' or not c[0].get('id') or c[0]['id']!=bb.get('tool_call_id'):return
        fn=c[0]['function']
        if fn['name']!='wait':return
        args=fn['arguments']
        receipt=string(res.get('content'))
    elif kind=='think':
        raw=string(act.get('content'))
        if raw.count('<tool_call>')!=1 or not raw.endswith('\n</tool_call>'):return
        fn=raw.partition('<tool_call>\n')[2].removesuffix('\n</tool_call>')
        if '"wait"' not in fn:return
        try:fn=json.loads(fn)
        except ValueError:return
        if not isinstance(fn,dict) or set(fn)!={'name','arguments'} or fn['name']!='wait':return
        args=fn['arguments']
        receipt=string(res.get('content'))
        if not (receipt.startswith(WRAP)and receipt.endswith(END)):return
        receipt=receipt[len(WRAP):-len(END)]
    else:return
    if isinstance(args,str):
        try:args=json.loads(args)
        except ValueError:return
    if not isinstance(args,dict) or set(args)!={'turns'} or type(args['turns'])is not int:return
    if '[Repeated failed action omitted.]' in receipt:return
    line,sep,rest=receipt.partition('\n')
    m=WAIT.fullmatch(line)
    if not m:return
    actual=int(m[1]);requested=int(m[2]or m[1])
    if requested!=args['turns']or not 0<=actual<=requested or not 1<=requested<=4:return
    return actual,requested,bool(m[3]),rest
def box(group):
    total=sum(r[0]for r in group)
    lines=[f"Wait ×{len(group)}. Time spent waiting: {total} turn{'s' if total!=1 else ''}."]
    for i,(actual,requested,woke,events)in enumerate(group,1):
        duration=str(actual)if actual==requested else f"{actual} of {requested}"
        label=f"[{i} · {duration} turn{'s' if requested!=1 else ''}{', woken early' if woke else ''}]"
        lines.append(label+('\n'+events if events else ''))
    return '\n'.join(lines)
def compact(q,kind,out):
    """Return just counters. No player text goes to the operational log."""
    if kind not in ('decision','think'):return []
    original=out['messages']
    if len(original)!=len(q['messages']):return []
    merged=[];counts=[]
    i=0
    while i<len(original):
        if not merged or merged[-1]['role']!='user' or original[i]['role']!='assistant':
            merged.append(original[i]);i+=1;continue
        j=i;group=[]
        while (pair:=parse(q,j,original,kind)) is not None:
            group.append(pair);j+=2
        if len(group)<MINIMUM:
            nxt=max(i+1,j)
            merged.extend(original[i:nxt]);i=nxt;continue
        # The preceding observation stays in its original user message.
        # Extend it rather than inventing a player thought or fake action.
        previous=merged[-1]
        combined=string(previous.get('content'))+'\n\n'+box(group)
        if len(combined)>sum(len(string(a.get('content')))for a in original[i:j])+len(string(previous.get('content'))):
            merged.extend(original[i:j]);i=j;continue
        merged[-1]={**previous,'content':combined}
        counts.append(len(group));i=j
    if counts:out['messages']=merged
    return counts
def install(relay,log):
    original=relay.prepare
    def prepare(q):
        kind,out=original(q)
        counts=compact(q,kind,out)
        if counts and log:
            log(kind,counts)
        return kind,out
    relay.prepare=prepare
