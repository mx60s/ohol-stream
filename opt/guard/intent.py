"""Adapter for the required public action note. Only ordinary decisions use format_actions."""
import relay
from structured import format_actions,unpack
OLD="You may write one short thought before the call."
NEW="Before the call, write one short sentence about what you intend this action to accomplish."
OLD_FORMAT='If you include the optional short note, put it in "note" before the call.'
NEW_FORMAT='Put that sentence in "note" before the call. Both "note" and "choice" are required.'
def required(q,out):
    format_actions(q,out)
    system=out['messages'][0]
    assert system['role']=='system'
    text=system['content']
    assert text.count(OLD)==1 and text.count(OLD_FORMAT)==1
    system['content']=text.replace(OLD,NEW).replace(OLD_FORMAT,NEW_FORMAT)
    schema=out['response_format']['json_schema']['schema']
    assert schema['required']==['choice']
    schema['properties']['note'].update(minLength=1)
    schema['required']=['note','choice']
def ok(m):
    t=m.get('content')
    return isinstance(t,str) and 0<len(t)<=300 and bool(t.strip())
class IntentRelay(relay.Relay):
    async def send(self,q,life):
        k,r=await super().send(q,life)
        if k=='decision'and r['choices'][0]['finish_reason']=='tool_calls' and not ok(r['choices'][0]['message']):
            print('Missing intent, retrying once before execution',flush=True)
            k,r=await super().send(q,life)
            if not ok(r['choices'][0]['message']):raise relay.Busy(2)
        return k,r
def install():
    assert relay.format_actions is format_actions
    relay.format_actions=required
    return IntentRelay
