import numpy as np, json,sys,wave,math
import sfu_cues as route
from device_cues import opening_marks, recovery_marks, device_marks, video_marks, screen_turn, batch_arrival
R=24000
def mix(film):
 rng=np.random.default_rng(77)
 with wave.open(film+'.wav') as f:v=np.frombuffer(f.readframes(f.getnframes()),dtype='<i2')/32768.
 order=json.load(open(film+'-order.json'));tim=json.load(open(film+'-script.json'))
 cues=json.load(open(film+'-cues.json'))
 n=len(v);dur=n/R
 snd=np.zeros((n,2),np.float32)
 def place(a,t,p):
  s=int(t*R);b=min(len(a),n-s)
  if b<=0:return
  snd[s:s+b,0]+=a[:b]*math.sqrt(1-p)
  snd[s:s+b,1]+=a[:b]*math.sqrt(1+p)
 def note(t,m,volume=.05,length=.6,p=0,instrument='pluck'):
  hz=440*2**((m-69)/12)
  x=np.arange(int(R*length))/R
  a=x*hz*2*np.pi
  if instrument=='pluck':
   y=np.sin(a+.22*np.sin(2*a)*np.exp(-30*x))+.35*np.sin(2*a)*np.exp(-15*x)+.18*np.sin(3*a)
   y+=.19*rng.normal(size=len(a))*np.exp(-160*x)
  elif instrument=='bell':y=np.sin(a)+.22*np.sin(2.005*a)+.21*np.sin(3.97*a)*np.exp(-7*x)
  elif instrument=='pad':y=np.sin(a)+.3*np.sin(a*2.002)
  else:y=.42*rng.normal(size=len(x))+np.sin(a+.5*np.sin(1.25*a))+.34*np.sin(a*2.53)
  env=(1-np.exp(-x*(8 if instrument=='pad' else 490)))*np.exp(-x*5/length)
  place(volume*y*env,t,p)
  if instrument in ('bell','pluck'):place(volume*y*env*.12,t+.13,-p)
 # A small ensemble in D major. Leave space between the melodic phrases.
 beat=60/(108 if film=='Library' else 116);bars=round((dur-1.6)/beat/4)
 for b in range(bars):
  root,third,fifth,extra=[(38,54,57,64),(35,50,54,57),(31,47,50,57),(33,49,52,59),(38,54,57,59),(30,50,54,57),(31,47,50,54),(33,52,55,59)][b%8]
  at=b*beat*4+.03
  note(at,root,.047,1.45,-.14);note(at+beat*2,root+7,.031,1.05,.1)
  for i,m in enumerate((third,fifth,extra)):
   note(at+.025*i,m,.018,2.25,.3*(i-1),'pad')
   if b%4!=3:note(at+beat*(.5+i*.048),m,.013,.72,.4-i*.45)
  if b%4 in [0,2]:
   seq=[fifth+12,extra+12,third+12] if b%4==0 else [third+12,fifth+12,extra+12]
   for j,m in enumerate(seq):note(at+beat*[2.04,2.54,3.25][j],m,.013,.82,[-.35,.1,.4][j],'bell')
  if b%4!=2:
   for j in [1,3]:note(at+j*beat,64,.016,.078,-.5,'wood')
 # Keep the music bed and the practical sounds on separate faders.
 # Pull back the ensemble for a quiet beat without ducking the props.
 bed=snd
 snd=np.zeros_like(bed)
 def hush(begin,end,depth,fade=.25):
  a,b=round((begin-fade)*R),round((end+fade)*R)
  envelope=np.interp(np.arange(a,b)/R,[begin-fade,begin,end,end+fade],[1,depth,depth,1])
  bed[a:b]*=envelope[:,None]
 def click(at,pan=0):
  note(at,65,.047,.096,pan,'wood');note(at+.048,55,.044,.095,pan,'wood')
 def switch(at,pan,opening):
  # A little brass catch above the wood. The lower click alone all but
  # disappears below 400 Hz. Let the return stroke ring a third higher.
  click(at,pan)
  note(at+.018,81 if opening else 77,.040,.135,pan,'bell')
 def chime(at,p=.1):
  note(at,78,.042,.76,p,'bell');note(at+.1,81,.030,.96,p,'bell')
 def printout(at,pan):
  for j in range(10):note(at+.034*j,60+j%3*4,.021,.061,pan,'wood')
  chime(at+.4,pan)
 def carriage(at,travel):
  # Individual teeth on the brass rail catch as the ticket rolls past.
  # The trolley eases at each end, just like the one in gantry().
  for j in range(11):
   s=j/10
   pos=.5-math.sin(math.asin(1-2*s)/3)
   note(at+pos*travel,70 if j%2 else 65,.024,.096,s-.5,'wood')
  note(at+travel,52,.055,.23,.43)
 def unplug(at,pan):
  # A bright pop from the connector, then the loose cord settles.
  x=np.arange(round(.25*R))/R
  a=2*np.pi*(214*x+4.5*(1-np.exp(-100*x)))
  place(.096*(np.sin(a)+.35*np.sin(2.4*a))*np.exp(-26*x)*(1-np.exp(-950*x)),at,pan)
  note(at+.046,75,.034,.085,pan,'wood')
  note(at+.66,54,.031,.20,pan-.12,'wood')
 def tune(at,pan):
  # A reedy two-note call for Bob, distinct from the glass video bells.
  for j,m in enumerate((66,69)):
   x=np.arange(round(.19*R))/R
   a=2*np.pi*440*2**((m-69)/12)*x+.10*np.sin(32*x)
   y=np.sin(a)+.43*np.sin(2*a)+.27*np.sin(3*a)
   place(.044*y*np.sin(np.pi*x/.19)**1.5,at+.118*j,pan)
 def wind(at):
  x=np.arange(12000)/R;z=rng.normal(size=len(x));z=np.convolve(z,np.ones(20)/20,'same');place(z*np.sin(x*2*np.pi)**2*.048,at,0)
 at=0
 for i,(frames,_) in zip(order,tim):
  l=frames/24
  if i in (0,60):
   for j,m in enumerate([62,66,69,76,74]):note(at+.12+.188*j,m,.066 if j<3 else .052,1.34,j*.26-.52,'bell' if j>=3 else 'pluck')
  if i==0:
   disconnect,lost=opening_marks(cues['0'])
   unplug(at+disconnect/24,.35)
   click(at+lost/24,-.19)
   hush(at+lost/24,at+cues['0'][6]/24,.45)
  if i in (1,32,55,25):
   printout(at+{1:cues['1'][2]-22,32:80,55:39,25:126}[i]/24,-.57 if i in (32,55) else -.06)
  if i in (2,26):
   a,b=(60,106) if i==2 else (2,46)
   carriage(at+a/24,(b-a)/24)
  if i==24:
   lost,grace,attempts=recovery_marks(cues['24'])
   click(at+lost/24,-.19)
   hush(at+lost/24,at+l-.36,.20,.32)
   for j,z in enumerate(grace):
    note(at+z/24,79 if j%2 else 73,.046,.093,0,'wood')
   for z in attempts:
    # Keep the low pluck, reinforce the octave on small speakers.
    note(at+z/24,59,.052,.23,-.26)
    note(at+z/24,71,.040,.19,-.26,'bell')
  if i==60:
   for j in range(4):
    note(at+(cues['60'][1]+11*j+9)/24,57+(0,5,9,12)[j],.038,.18,.55 if j%2==0 else .27,'wood')
  if i in (3,26):chime(at+video_marks(i,cues[str(i)])[-1]/24,.58)
  if i in (14,15,45,16,17):
   # Pan the existing Foley toward the object making the sound. The
   # alert is in Alice's browser and the answering bell is in Bob's.
   marks=device_marks(i,cues[str(i)])
   actions={14:[('both',.2),('mic',.03),('camera',.39),('share',-.1)],
            15:[('laptop',-.23),('replug',.02),('restored',-.23)],45:[('takeover',-.05)],
            16:[('mute',-.55),('unmute',-.55)],17:[('dark',.1),('resume',-.55)]}
   for event,pan in actions[i]:
    when=at+marks[event]/24
    if i in (16,17):switch(when,pan,event in ('unmute','resume'))
    else:click(when,pan)
   if i==15:unplug(at+marks['unplug']/24,.02)
   if i==16:
    hush(at+marks['mute']/24,at+cues['16'][3]/24,.08,.35)
    chime(at+marks['warning']/24,-.45)
    note(at+marks['hello']/24,69,.034,.52,.51,'bell')
   if i==17:note(at+marks['lit']/24,78,.027,.42,-.43,'bell')
   if i==45:note(at+marks['swap']/24,74,.024,.36,.44,'bell')
  if i==21:
   for j in range(6):
    note(at+batch_arrival(j)/24,53+3*j,.056,.136,.1,'wood')
   wind(at+104/24)
   click(at+144/24,.6)
  clicks={28:[57,62,67],25:[61],20:[9+j*8 for j in range(6)],27:[73,104,144],18:[60],19:[90,160],23:[64]}
  if i==22:click(at+screen_turn(cues[str(i)])/24,.35)
  for z in clicks.get(i,[]):click(at+z/24,.35)
  if i==5:
   wind(at+64/24);chime(at+82/24);wind(at+(frames-12)/24)
  # In the wide shot the sound travels left to right with the marked
  # image. Keep the chord softer than the narration, even at five TVs.
  if i==4:
   note(at+route.BOB_ONLY[-1]/24,74,.032,.54,.33,'bell')
   for z in route.FAN_ON[1:]:click(at+z/24,.49)
  if i in route.FAN_WAVE or i==10:
   marks=route.TREE if i==10 else route.FAN_WAVE[i]
   note(at+marks[0]/24,62,.033,.50,-.46)
   note(at+marks[1]/24,69,.025,.43,-.12)
   for j,m in enumerate([74,78,81]):
    note(at+(marks[-1]+j)/24,m,.022,.64,.28+j*.18,'bell')
  if i==7:
   click(at+route.SUBSCRIBE/24,.58)
   for z,m,pan in zip(route.FIRST[2:],[74,78],[.12,.54]):
    note(at+z/24,m,.042,.80,pan,'bell')
  if i in (8,9):
   for j,(_,z) in enumerate(route.JOIN[:2] if i==8 else route.JOIN[2:]):
    note(at+z/24,74+j*4,.038,.72,.54,'bell')
  if i==8:
   note(at+route.CROSS[1]/24,69,.039,.68,0,'bell')
   for j in range(3):note(at+(route.CROSS[-1]+j*2)/24,[74,78,81][j],.026,.63,.4+j*.16,'bell')
  if i==62:
   reveal,push,bob,friends,launch,receive,_,show=route.panel_marks(*cues['62'][1:4])
   hush(at+(reveal-14)/24,at+(reveal+10)/24,.46)
   wind(at+(reveal-4)/24)
   for z,pan in [(push,-.4),(bob,.36),(friends,.46)]:
    switch(at+z/24,pan,True)
   note(at+launch/24,62,.033,.50,-.4)
   note(at+receive/24,69,.025,.43)
   chime(at+show/24,.44)
  if i==11:
   click(at+route.MIC_ON/24,.5)
   # Bob, Alice and the Tokyo listener, in transmission order.
   for z,p in [(route.WEST[0],.49),(route.WEST[-1],-.63),(route.SOUTH[-1],.56)]:
    tune(at+z/24,p)
  if i==12:
   stop,reel,stem,gone=route.UNSUB
   tune(at+route.LAST_NOTE[-1]/24,.23)
   switch(at+stop/24,.06,False)
   hush(at+stop/24,at+gone/24,.39)
   note(at+route.CLOSE_WAVE[-1]/24,74,.038,.55,.27,'bell')
   # Back on the map, the tune remains audible at Alice’s speaker.
   tune(at+route.STILL_AUDIO[-1]/24,-.63)
   # Ratchet clicks speed up as each part of the yarn winds back.
   for z,p in [(reel,-.38),(gone,.17)]:
    for j,f in enumerate([15,8,3,0]):
     note(at+(z-f)/24,61-j*2,.023,.078,p,'wood')
   note(at+route.STILL_LIVE[-1]/24,78,.032,.55,.53,'bell')
  if i==25:chime(at+178/24)
  at+=l
 for j,m in enumerate([50,57,66,74]):note(dur-1.44+j*.115,m,.033,1.44-j*.115,.18*j-.3,'bell')
 # Slightly favour the short practical cues over the steady accompaniment.
 snd*=1.32
 snd+=bed
 snd[-12000:]*=np.linspace(1,0,12000)[:,None]
 def wav(name,buf):
  with wave.open(film+name+'.wav','w') as f:
   f.setparams((2,2,R,0,'NONE','NONE'));f.writeframes((np.clip(buf,-1,1)*32767).astype('<i2').tobytes())
 # Gentle compression on voice and speech-dependent underscoring
 chunk=240
 level=np.sqrt(np.mean(v.reshape(-1,chunk)**2,axis=1)) if n%chunk==0 else np.sqrt(np.mean(np.pad(v,(0,chunk-n%chunk)).reshape(-1,chunk)**2,axis=1))
 duck=np.minimum(1,np.convolve(level,np.ones(45)/45,'same')*18)
 gain=np.interp(np.arange(n)/chunk,np.arange(len(duck)),.66-.32*duck)
 voice=np.tanh(v*1.65)*.73
 snd*=gain[:,None]
 print(film,'voice,score RMS',np.mean(voice**2)**.5,np.mean(snd**2)**.5,flush=True)
 wav('-music',snd);wav('-mix',snd+voice[:,None])
if __name__=='__main__':
 for film in sys.argv[1:]:mix(film)
