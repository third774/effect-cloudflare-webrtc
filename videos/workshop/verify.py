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
 print(film,len(offsets),'speech takes, largest offset',max(offsets)/24,'ms',flush=True)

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
 if f=='Library':
  times=[0,3.5,6.75,
         10.75,15.4,19.9,        # waiting, published, app relay
         23.6,26.7,28.7,         # callback, open socket check, send
         32.46,33.15,33.8,       # marked frame before and after the SFU
         37,39.9,42.9,            # writable, metadata update, track subscription
         45.5,47.8,49.65,51.8,53.75,55.6,58,59.5,61, # access and preview
         65.4,67.5,69.5,         # plugged in, detached, laptop engaged
         73.6,76,83,             # single input and both readable values
         85.4,91,96,             # live, silent at Bob, warning at Alice
         100.8,105.6,107.6,      # first word, camera light on and off
         111,114.7,118.3,
         124,127.3,130.5,        # permission check, server route, answer
         136,140.9,144.6,        # independent calls, gathering, one request
         153.7,155.17,159,         # queued, active, single retry
         165.7,166.8,167.8,       # ICE grace and two retry delays
         173,175.3,177.5,        # A, printing B, unchanged track name
         178.5,182,183,          # new session ID, socket guard and send
         186,                    # A still at Bob
         188.55,189.6,190.9,195, # B in the writable, fresh video, cleanup
         201,204,206.5,last]      # app, Cloudflare, library and closing card
 else:
  times=[0,2.7,7.8,              # Bob and the four waiting TVs
         9.7,15.08,16.45,         # left cable, one frame in, five out
         17.4,21,28.6,             # wave appears, cutaway and possible routes
         30.95,32.1,34.2,        # first subscription
         36.6,38.6,40.1,         # one crossing and the three London copies
         43.65,46.7,49.3,        # Tokyo branch and the distribution tree
         50.5,55.2,58.6,         # five copies, westbound audio and both listeners
         59.42,61.25,62.9,       # two switches, just video, trunk retracting
         63.55,63.96,64.58,      # Alice still hears Bob, Tokyo sees Alice
         64.95,67.75,69.35,      # Tokyo video continues, closing flight
         70.5,72,last]
 selected=({3.5,6.75,15.4,23.6,26.7,28.7,37,39.9,42.9,45.5,49.65,58,67.5,96,107.6,165.7,167.8,177.5,178.5,183,186,188.55,190.9,206.5}
           if f=='Library' else {2.7,7.8,15.08,16.45,17.4,28.6,32.1,40.1,43.65,50.5,55.2,58.6,59.42,61.25,62.9,63.55,63.96,64.58,64.95,67.75,69.35})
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
  contact('code-preview.jpg',[23.6,26.7,28.7,37,39.9,42.9,45.5,47.8,49.65,51.8,53.75,58,183,188.55,190.9])
for f in sys.argv[1:]:verify(f)
