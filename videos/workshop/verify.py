"""Check encoded streams and chapter boundaries, then sample final playback."""
import json, re, subprocess, sys, wave
import numpy as np
from pathlib import Path
from PIL import Image,ImageDraw,ImageFont
from captions import INTRO_FRAMES,OUTRO_FRAMES,stamp

def voice_sync(movie,film):
 # Equal durations alone would miss a slipped dub or the wrong take.
 # Find the best alignment with the original dry voice at each phrase.
 with wave.open(film+'.wav') as src:
  assert (src.getframerate(),src.getnchannels(),src.getsampwidth())==(24000,1,2)
  dry=np.frombuffer(src.readframes(src.getnframes()),'<i2').astype(float)/32768.
 raw=subprocess.check_output(['ffmpeg','-v','error','-i',movie,'-map','0:a:0',
                              '-ac','1','-ar','24000','-f','f32le','-'])
 mono=np.frombuffer(raw,'<f4')
 marks=json.load(open(film+'-cues.json'))
 start=0
 offsets=[]
 for i in json.load(open(film+'-order.json')):
  bounds=marks[str(i)]
  for j,(a,b) in enumerate(zip(bounds,bounds[1:])):
   middle=start+(a+b)*500
   # Just under a second, expanded to avoid circular correlation.
   x=dry[middle-10000:middle+10000]
   y=mono[middle-10000:middle+10000].astype(float)
   xy=np.fft.irfft(np.conj(np.fft.rfft(x,65536))*np.fft.rfft(y,65536))
   lag=(int(xy.argmax())+32768)%65536-32768
   similarity=xy.max()/np.sqrt((x@x)*(y@y))
   assert abs(lag)<=24 and similarity>.80,(film,i,j,lag,similarity)
   offsets.append(abs(lag))
  start+=bounds[-1]*1000
 assert start==len(dry)
 print(film,len(offsets),'speech phrases, largest offset',max(offsets)/24,'ms',flush=True)

def subtitles(movie,film,frames):
 # Check the *decoded* cues as well as the script. A transcript-only
 # comparison would miss lost line breaks, blank frames or a late start.
 decoded=subprocess.check_output(['ffmpeg','-v','error','-i',movie,'-map','0:s:0','-f','srt','-']).decode()
 expected=Path(film+'.srt').read_text()
 assert expected.strip()==decoded.replace('\r\n','\n').strip(),f'{film}: mux changed caption text or timing'
 def seconds(t):
  h,m,s=t.replace(',','.').split(':')
  return 3600*int(h)+60*int(m)+float(s)
 previous=stamp(INTRO_FRAMES)
 cues=[]
 for block in expected.strip().split('\n\n'):
  _,limits,*lines=block.splitlines()
  a,b=limits.split(' --> ')
  assert a==previous and a<b and 1<=len(lines)<=2,block
  previous=b
  cues.append((seconds(a),seconds(b),lines))
 assert previous==stamp(frames-OUTRO_FRAMES)
 script=json.load(open(film+'-script.json'))
 assert ' '.join(line for _,_,lines in cues for line in lines)==' '.join(t[1].replace('|',' ') for t in script)
 print(film,len(cues),'timed captions',flush=True)
 return cues

def sample_frames(movie,times):
 # Select exact presentation frames in one decode. Decode to full-size
 # RGB before scaling so the phone and desktop proofs both use the HD
 # matrix and neither is a resample of an already reduced image.
 frames=[int(t*24+1e-6) for t in times]
 assert frames==sorted(set(frames)),f'Check the sample times for {movie}'
 select='+'.join(f'eq(n\\,{n})' for n in frames)
 cmd=['ffmpeg','-v','error','-xerror','-i',movie,'-map','0:v:0','-vf','select='+select,
      '-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','-']
 with subprocess.Popen(cmd,stdout=subprocess.PIPE) as decoder:
  for t,n in zip(times,frames):
   buf=decoder.stdout.read(1600*900*3)
   assert len(buf)==1600*900*3,(movie,'missing frame',n)
   yield t,round(n/24,3),Image.frombytes('RGB',(1600,900),buf)
  assert decoder.wait()==0,movie

def phone_proof(film,cues,samples):
 # Simulate a large caption setting on a 384 px landscape screen.
 # This is a review aid only. Players style the selectable track.
 path=Path('/System/Library/Fonts/Supplemental/Arial Bold.ttf')
 if not path.exists():return
 face=ImageFont.truetype(str(path),16)
 sheet=Image.new('RGB',(1152,216*((len(samples)+2)//3)))
 for j,(t,thumb) in enumerate(samples):
  draw=ImageDraw.Draw(thumb)
  for a,b,lines in cues:
   if a<=t<b:
    for k,line in enumerate(reversed(lines)):
     half=face.getlength(line)/2+4
     y=195-18*k
     draw.rectangle((192-half,y-9,192+half,y+9),'#141414')
     draw.text((192,y),line,'white',font=face,anchor='mm')
    break
  sheet.paste(thumb,(384*(j%3),216*(j//3)))
 Path('direction').mkdir(exist_ok=True)
 sheet.save('direction/'+film+'-phone.jpg',quality=96)

def verify(f):
 name='Workshop-4-'+f+'.mp4'
 run=subprocess.check_output
 info=json.loads(run(['ffprobe','-v','error','-show_chapters','-show_streams','-of','json',name]))
 v,a,s,*_=info['streams']
 assert [v['codec_name'],a['codec_name'],s['codec_name']]==['h264','aac','mov_text']
 assert (v['width'],v['height'],v['r_frame_rate'])==(1600,900,'24/1')
 assert (v['pix_fmt'],v['color_range'])==('yuv420p','tv')
 assert all(v[k]=='bt709' for k in ('color_space','color_primaries','color_transfer'))
 assert (a['sample_rate'],a['channels'],a['tags']['language'])==('48000',2,'eng')
 assert float(v['start_time'])==float(a['start_time'])==0
 assert int(v['nb_frames'])==sum(x[0] for x in json.load(open(f+'-script.json')))
 assert abs(float(v['duration'])-float(a['duration']))<=.035
 chapters=info['chapters']
 expected=Path(f+'-chapters.txt').read_text().split('[CHAPTER]')[1:]
 assert len(chapters)==len(expected)
 for c,txt in zip(chapters,expected):
  fields=dict(t.split('=',1) for t in txt.strip().splitlines())
  assert fields['title']==c['tags']['title']
  assert abs(float(c['start_time'])-int(fields['START'])/1000)<.001
  assert abs(float(c['end_time'])-int(fields['END'])/1000)<.035
 assert s['tags']['language']=='eng' and not s['disposition']['forced']
 cues=subtitles(name,f,int(v['nb_frames']))
 voice_sync(name,f)
 print(f,len(chapters),'chapters',v['nb_frames'],'frames',float(v['duration']),'seconds',flush=True)
 result=subprocess.run(['ffmpeg','-nostats','-hide_banner','-xerror','-i',name,'-af','ebur128=peak=true','-f','null','-'],capture_output=True,check=True)
 summary=result.stderr.decode().split('Summary:')[-1]
 loudness=float(re.search(r'I:\s+(-?[\d.]+) LUFS',summary)[1])
 peak=float(re.search(r'Peak:\s+(-?[\d.]+) dBFS',summary)[1])
 assert -17<=loudness<=-15 and peak<=-1,(f,loudness,peak)
 print(f,loudness,'LUFS,',peak,'dBTP',flush=True)
 # Include the exact poster and final exposure, the opening question,
 # and the visible answer. Keep the contact sheet in complete rows.
 last=(int(v['nb_frames'])-1)/24
 # Use local frames so a changed scene cannot shift the rest of the proof.
 marks=json.load(open(f+'-cues.json'))
 start=0
 starts={}
 for scene in json.load(open(f+'-order.json')):
  starts[scene]=start
  start+=marks[str(scene)][-1]
 def local(scene,*frames):
  assert all(0<=n<marks[str(scene)][-1] for n in frames),(scene,frames)
  return [(starts[scene]+n)/24 for n in frames]
 if f=='Library':
  sender=local(32,28,104,136)
  receiver=local(33,54,148,232)
  devices=local(14,32,94,148,202,250,314,366,522,688,756,840,894)
  times=[*local(0,0,82,216,278,410),*local(1,60,182),*local(2,90),
         *sender,*local(3,84,100,112),*receiver,*devices,
         *local(15,80,132,168,270,310),*local(45,88,150,238),
         *local(16,22,168,294,424),*local(17,92,124,200,314,424),
         *local(18,98),*local(19,26,120,198),
         *local(20,86),*local(21,70,178),
         *local(22,176),*local(23,14,110),
         *local(24,110,168,190), # grace, 500 ms and 1 s delays
         *local(25,90,150,206,236),*local(55,52,78),
         *local(26,30,90,136,164),*local(27,86),
         *local(28,72,126,204),last]
  selected={*local(0,82,216,278,410),*local(1,182),*sender,*receiver,
            *local(14,32,148,366,688,840,894),*local(15,168,270),*local(16,294),*local(17,200,314,424),
            *local(24,110,190),*local(25,206,236),*local(55,78),
            *local(26,30,90,164),*local(28,204)}
  code=[*sender,*receiver,*devices[2:6],*devices[7:10],devices[-1],*local(17,314),*local(55,78),*local(26,90,164)]
 else:
  _,app,choices,delivery,end=marks['62']
  panel=local(62,(app+choices)//2,choices+3*(delivery-choices)//4,(delivery+end)//2)
  routes=[*local(11,62,136),             # westbound audio and both listeners
          *local(12,12,56,102),           # two switches, just video, trunk retracting
          *local(12,114,126,142,156),     # Alice still hears Bob, Tokyo sees Alice
          *local(61,72,120)]              # closing flight
  times=[*local(60,0,58,172),*local(4,18,160,204,226),
         *local(5,92),*local(6,144),*local(7,56,84,134),
         *local(8,54,130,168),*local(9,48,114),*local(10,40,76),
         *panel,*routes,*local(61,158,208),last]
  selected={*local(60,58,172),*local(4,160,204,226),*local(6,144),
            *local(7,84),*local(8,168),*local(9,48),*local(10,76),*panel,*routes}
 samples=[]
 pictures={}
 for t,at,pic in sample_frames(name,times):
  pictures[t]=pic.resize((480,270),Image.Resampling.LANCZOS)
  if t in selected:samples.append((at,pic.resize((384,216),Image.Resampling.LANCZOS)))
 phone_proof(f,cues,samples)
 def contact(path,positions):
  sheet=Image.new('RGB',(1440,270*((len(positions)+2)//3)),'#ffdeae')
  for i,t in enumerate(positions):
   sheet.paste(pictures[t],((i%3)*480,i//3*270))
  sheet.save(path,quality=95)
 contact(f+'-frames.jpg',times)
 if f=='Library':
  contact('review-opening.jpg',times[:12])
  contact('code-preview.jpg',code)
for f in sys.argv[1:]:verify(f)
