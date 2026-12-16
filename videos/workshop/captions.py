"""Selectable captions. Use speech pauses and keep related words together."""
import sys,json,textwrap,wave
from pathlib import Path
# Shared with the picture edit. Leave the two title cards clear.
INTRO_FRAMES=32
OUTRO_FRAMES=27
def library_recap_cue(marks):
 # The pause between "the media" and "The library" in scene 28.
 return marks[2]+45

# The first displayed line of a two-line caption. Keep the script as
# the source of truth. A changed take can fall back to balanced wrapping.
FIRST_LINES = (
 "Imagine you're building",
 "It's a library that helps you build",
 "Her app decides",
 "this callback sends its details",
 "The video itself",
 "The subscription puts",
 "Your app decides",
 "By default, it sends black frames",
 "The broadcast track is a value",
 "the library replaces the track",
 "Alice's microphone",
 "so her app can warn her",
 "And there's no wait to reopen the mic",
 "If nothing else is using it,",
 "The library's server helper adds",
 "The library applies",
 "Now Bob opens",
 "Does his browser",
 "The library batches",
 "Negotiations on the same connection",
 "If Bob starts sharing his screen",
 "But each pull",
 "The library gives",
 "The library publishes",
 "Bob's app updates the same value",
 "His existing call to pull delivers",
 "The library handles negotiation,",
 "Alice sends her camera track once",
 "These faint lines show possible routes",
 "Follow the blue thread from Chicago",
 "Alice still sends",
 "That branching shape",
 "But who decides",
 "Your app decides who pushes tracks",
 "The SFU takes care",
 "Five viewers.",
 "Cloudflare handles the fan-out,",
)
def read(n):return json.load(open(n+'.json'))
def stamp(n):
 ms=round(n*1000/24);return f'00:{ms//60000:02}:{ms//1000%60:02},{ms%1000:03}'
def divide(s):
 cuts=[k for k,c in enumerate(s) if c==' ']
 return min(cuts,key=lambda j: abs(j-len(s)/2)-(5 if s[j-1] in '.,!?' else 0))
def wrap(t):
 if len(t)<=36:return t
 k=next((len(line) for line in FIRST_LINES
         if t.startswith(line+' ') and len(t)-len(line)-1<=41),None)
 if k is None:k=divide(t)
 return t[:k]+'\n'+t[k+1:]
def split_take(scene,j,s,start,stop,base,marks):
 # Split long takes inside the actual pause. Offsets are
 # local to the spoken phrase, in 24 fps frames, including its lead.
 cut={(32,1):('published,',41),
      (25,2):('automatically.',67)}.get((scene,j))
 if scene==28 and j==2:cut=('the media.',library_recap_cue(marks)-marks[2])
 if cut and cut[0]+' ' in s:
  k=s.index(cut[0]+' ')+len(cut[0])
  mid=base+marks[j]+cut[1]
 elif len(textwrap.wrap(s,39))>2:
  k=divide(s);mid=round(start+(stop-start)*k/len(s))
 else:return [(start,stop,s)]
 return [(start,mid,s[:k]),(mid,stop,s[k+1:])]
def captions(film):
 order=read(film+'-order');tim=read(film+'-script');cues=read(film+'-cues')
 lines=read(film+'-lines')
 assert len(tim)==len(order) and all(t[1]==lines[str(i)] for i,t in zip(order,tim)),f'Regenerate the narration with python voice.py {film}'
 if film=='Library':
  assert '|'.join(read('camera-settings')['narration'])==lines['17'],'Use python update_camera.py to apply changed camera narration'
 n=0;out=[];chapters=[';FFMETADATA1']
 titles={0:'Build a video calling app',1:'Push, pull and track metadata',32:'Send updates',33:'Receive updates',14:'Device access',15:'Webcam fallback and return',45:'Same sender, new track',16:'Mute',17:'Release the camera',18:'Negotiation',20:'Batching',22:'The queue',24:'Recovery',27:'Cleanup',28:'Who does what?',60:'Five uploads?',4:'Five viewers',5:'Inside the SFU',7:'First subscriber',8:'Sharing a route',9:'Tokyo joins',62:'Your app decides',11:'A second track',12:'Audio off, video on',61:'One upload, many viewers'}
 starts=[]
 for scene,(size,line) in zip(order,tim):
  if scene in titles:starts.append((n,titles[scene]))
  marks=cues[str(scene)];parts=line.split('|')
  assert marks[-1]==size and len(marks)==len(parts)+1
  # Continuous cues avoid a one-frame flash between phrases.
  bounds=[n+m for m in marks]
  if scene==14:starts.append((bounds[8],'Preview and broadcast'))
  if scene==order[0]:bounds[0]+=INTRO_FRAMES
  if scene==order[-1]:bounds[-1]-=OUTRO_FRAMES
  for j,s in enumerate(parts):
   for a,b,t in split_take(scene,j,s,bounds[j],bounds[j+1],n,marks):
    t=wrap(t)
    assert b>a and max(map(len,t.splitlines()))<=43,t
    out.append(f'{len(out)+1}\n{stamp(a)} --> {stamp(b)}\n{t}\n')
  n+=size
 with wave.open(film+'.wav') as r:assert r.getnframes()==1000*n
 for (a,t),(b,_) in zip(starts,starts[1:]+[(n,'')]):
  chapters.append(f'[CHAPTER]\nTIMEBASE=1/1000\nSTART={round(a*1000/24)}\nEND={round(b*1000/24)}\ntitle={t}')
 Path(film+'.srt').write_text('\n'.join(out))
 Path(film+'-chapters.txt').write_text('\n'.join(chapters)+'\n')
 print(film,n/24,len(out),'captions',len(starts),'chapters')
if __name__=='__main__':
 for name in sys.argv[1:]:captions(name)
