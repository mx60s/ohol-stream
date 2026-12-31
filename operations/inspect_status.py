import modal,json,re
v=modal.Volume.from_name('ohol-turn-inspector89-cache')
d=json.loads(b''.join(v.read_file('latest.json')))
print({k:d.get(k) for k in ['turn','round','feedRound','complete','saved']})
fields=json.dumps(d['meta'],ensure_ascii=False)
print('Settings include 1214', '1214' in fields,'transition round', '11,028' in fields or '11028' in fields)
def fields_of_interest(x):
 if type(x) is list:
  for sub in x:yield from fields_of_interest(sub)
 if type(x) is dict:
  for sub in x.values():yield from fields_of_interest(sub)
 if type(x) is str and len(x)<=270 and ('1214'in x or '11,028'in x):yield x
print(list(fields_of_interest(d['meta']))[:3])
