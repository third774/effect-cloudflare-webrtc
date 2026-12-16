"""A searchable edit list with timings, narration and matching renderer sections."""
from pathlib import Path
import json
def at(n):
 s=n//24
 return f'{s//60:02}:{s%60:02}.{n%24:02}'
def read(n):return json.load(open(n+'.json'))
def section(i):
 if i==62:return 'app_panel'
 if i in (14,15,45,23,12):
  return {14:'library / preview',15:'fallback',45:'readable',23:'queue / batch',12:'listener / net'}[i]
 for name,ids in [('code_stage',[32,33,55]),('room / gantry',[0,2,3,24,26]),('publish',[1,25]),('switches',[16,17]),('negotiate',[18,19]),('batch',[20,21,23]),('queue',[22]),('recap',[28]),('fan',[60,4,61]),('inside',[5]),('net',range(6,13))]:
  if i in ids:return name
 return 'library'
out=['# The Little Signal Workshop · Edit list','','Times give minutes, seconds and frames at 24 fps. The end is the first frame of the next scene. Use the scene ID with `python workshop.py Library still 17 160` or `python workshop.py SFU still 12 100`. The last argument counts frames from the start of that scene.','']
for film in ['Library','SFU']:
 out += ['## '+film,'','| Start | End | Scene | Function | Narration |','|---|---|---|---|---|']
 n=0
 for i,(size,line) in zip(read(film+'-order'),read(film+'-script')):
  out.append(f'| {at(n)} | {at(n+size)} | {i} | {section(i)} | {line.replace("|"," ")} |')
  n+=size
 out.append('')
Path('Edit-list.md').write_text('\n'.join(out))
