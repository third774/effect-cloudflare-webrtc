"""Generate speech a phrase at a time, keeping exact cue marks for picture and captions."""
import json, wave, sys, hashlib
from pathlib import Path
import numpy as np
from kokoro_onnx import Kokoro
base=Path('.') if Path('kokoro.onnx').exists() else Path('..')
k=Kokoro(str(base/'kokoro.onnx'),str(base/'voices.bin'))
cache=Path('takes');cache.mkdir(exist_ok=True)
def read(n): return json.load(open(n+'.json'))
def write(n,v):Path(n+'.json').write_text(json.dumps(v,indent=2,ensure_ascii=False))
def say(phrase):
 phrase=phrase.replace('WebRTC','Web R T C').replace('SFU','S F U').replace('32 tracks','thirty two tracks')
 key=hashlib.sha256(phrase.encode()).hexdigest()[:16];file=cache/(key+'.npy')
 if file.exists():return np.load(file)
 a,r=k.create(phrase,voice='af_heart',speed=1.045,lang='en-us')
 assert r==24000
 hits=np.where(abs(a)>.004)[0]
 a=a[max(0,hits[0]-450):hits[-1]+400]
 a[:120]*=np.linspace(0,1,120);a[-120:]*=np.linspace(1,0,120)
 a=np.clip(a,-1,1);np.save(file,a);return a
for name in sys.argv[1:]:
 s=read(name+'-lines')
 order=read(name+'-order');script=[];cues={};audio=[]
 for i in order:
  parts=s[str(i)].split('|');marks=[0]
  for j,phrase in enumerate(parts):
   a=say(phrase)
   pre=32 if i==order[0] and j==0 else 5 if j==0 else 3
   post=35 if i==order[-1] and j==len(parts)-1 else 8 if j==len(parts)-1 else 4
   size=pre+post+(len(a)+999)//1000
   marks.append(marks[-1]+size)
   audio.append(np.pad(a,(pre*1000,size*1000-len(a)-pre*1000)))
  script.append([marks[-1],s[str(i)]]);cues[i]=marks
  print(name,i,marks,flush=True)
 write(name+'-script',script);write(name+'-cues',cues)
 with wave.open(name+'.wav','w') as w:
  w.setparams((1,2,24000,0,'NONE','NONE'));w.writeframes((30000*np.concatenate(audio)).astype('<i2').tobytes())
 print(name, sum(n for n,_ in script)/24)
