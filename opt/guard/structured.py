"""Per-life JSON Schema transport. Only names, parameters and descriptions in the supplied menu."""
import json,hashlib
def dump(x):return json.dumps(x,ensure_ascii=False,allow_nan=False,separators=(',',':'))
def string(x):
 if type(x)is str:return x
 if x is None:return ''
 assert type(x)is list and all(m['type']=='text' for m in x)
 return ''.join(m['text']for m in x)
def obj(props,required=None):return dict(type='object',properties=props,required=list(props)if required is None else required,additionalProperties=False)
def spec(f):
 p=f['parameters'];name=f['name']
 fields={k:dict(v,minLength=1)if v['type']=='string'else v for k,v in p['properties'].items()}
 if name in ('go','use','drop'):
  assert set(fields)=={'x','y','target'}
  a=[obj(dict(target=fields['target'])),obj(dict(x=fields['x'],y=fields['y'])),obj(fields)]
  if name=='drop':a.append(obj({}))
  args={'anyOf':a}
 else:
  args=obj(fields,p.get('required',[]))
 return obj(dict(name=dict(type='string',enum=[name]),arguments=args))
def format_actions(q,out):
 tools=[t['function']for t in q['tools']]
 note='Return exactly one JSON object. Put your tool call in "choice", with "name" and an object of "arguments". If you include the optional short note, put it in "note" before the call. Available tools follow.\n'
 library='\n'.join(dump(f) for f in tools)
 out['messages']=[]
 for v in q['messages']:
  role=v['role'];text=string(v.get('content'))
  if role=='assistant'and v.get('tool_calls'):
   t,=v['tool_calls'];fn=t['function']
   old=dict(note=text) if text else {}
   old['choice']=dict(name=fn['name'],arguments=json.loads(fn['arguments']))
   text=dump(old)
  if role=='system':text+='\n\n'+note+library
  if role=='tool':role='user'
  out['messages'].append(dict(role=role,content=text))
 schema=obj(dict(note=dict(type='string',maxLength=300),choice=dict(anyOf=[spec(f)for f in tools])),['choice'])
 out['response_format']=dict(type='json_schema',json_schema=dict(name='turn',strict=True,schema=schema))
def unpack(r,q):
 ch=r['choices'][0];m=ch['message']
 if ch.get('finish_reason')!='stop':return
 try:
  x=json.loads(m['content'])
  assert x.keys()<= {'note','choice'}and isinstance(x.get('note',''),str)
  f=x['choice'];assert set(f)=={'name','arguments'}and type(f['arguments'])is dict
  assert f['name'] in [z['function']['name']for z in q['tools']]
  item=dict(type='function',id='call_'+hashlib.sha256(r['id'].encode()).hexdigest()[:23],function=dict(name=f['name'],arguments=dump(f['arguments'])))
 except (ValueError,TypeError,KeyError,AttributeError,AssertionError):
  ch['message']=dict(role='assistant',content=None);return
 ch['finish_reason']='tool_calls'
 ch['message']=dict(role='assistant',content=x.get('note')or None,tool_calls=[item])
