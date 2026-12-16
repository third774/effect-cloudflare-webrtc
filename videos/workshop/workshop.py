from PIL import Image,ImageFont,ImageDraw,ImageFilter
import sys, json,math,subprocess,wave,re
from functools import lru_cache
from math import sin,cos,pi
film=sys.argv[1]; mode=sys.argv[2] if len(sys.argv)>2 else 'movie'
def read(n):return json.load(open(n+'.json'))
order=read(film+'-order');script=read(film+'-script');sf=film=='SFU'
navy='#142845';cream='#fff4db';red='#a63621';gold='#ffc751';green='#126460'
bg=Image.open('assets/set.png').convert('RGB').resize((1600,900))
art={}
for name,keys in [('tools','push pull sfu cam tv mic'),('alice','a0 a1 a2 a3 a4 a5'),('bob','b0 b1 b2 b3 b4 b5'),('town','chi lon tok crane hook ticket')]:
 atlas=Image.open('assets/'+name+'.png').convert('RGBA')
 for j,key in enumerate(keys.split()):
  x=j%3*512;y=j//3*512
  a=atlas.crop((x,y,x+512,y+512))
  art[key]=a.crop(a.getchannel('A').point(lambda p:255 if p>36 else 0).getbbox())
for j in range(6):art['r'+str(j)]=art['b'+str(j)].transpose(Image.Transpose.FLIP_LEFT_RIGHT)
for key in ['board','stage']:
 a=Image.open('assets/'+key+'.png').convert('RGBA')
 mask=Image.new('L',a.size,0);ImageDraw.Draw(mask).rounded_rectangle((1,2,a.width-2,a.height-2),32 if key=='board' else 115,255)
 if key=='stage':ImageDraw.Draw(mask).rectangle((0,450,a.width,903),255)
 a.putalpha(mask);art[key]=a
@lru_cache(None)
def font(s,k):
 return ImageFont.truetype('/System/Library/Fonts/'+['Supplemental/Georgia Bold.ttf','Menlo.ttc','Supplemental/Arial Rounded Bold.ttf'][k],s,index=1 if k==1 else 0)
def text(x,y,v,s=32,c=navy,k=0,limit=1530,anchor='mm'):
 while font(s,k).getlength(v)>limit:s-=1
 d.text((int(x),int(y)),v,c,font=font(s,k),anchor=anchor)
def dot(x,y,r,c):d.ellipse((x-r,y-r,x+r,y+r),c)
def rect(x,y,w,h,r,c):d.rounded_rectangle((x-w/2,y-h/2,x+w/2,y+h/2),r,c)
def ease(q):
 q=min(1,max(0,q));return q*q*(3-2*q)
def drop(q,dist=400):
 if q<=0:return -dist
 if q>=1:return 0
 return -dist*(1-q*q/.49) if q<.7 else -dist*.037*sin((q-.7)*pi/.3)
@lru_cache(600)
def spr(key,h,w):
 a=art[key];return a.resize((w or round(h*a.width/a.height),h),Image.Resampling.LANCZOS)
@lru_cache(200)
def shade(w):
 a=Image.new('L',(w,66),0);ImageDraw.Draw(a).ellipse((w*.13,23,w*.87,42),122)
 return a.filter(ImageFilter.GaussianBlur(8))
def put(key,x,b,h,w=0,shadow=True):
 a=spr(key,int(h),int(w));l=round(x-a.width/2);b=round(b)
 if shadow:im.paste('#521f0c',(l+6,b-32,l+6+a.width,b+34),shade(a.width))
 im.paste(a,(l,b-a.height),a)
def stage(x,b,w,h,title):
 # Leave the top of the proscenium clear of the fixed scene heading.
 if lift and b-h<134:h=b-134
 put('stage',x,b,h,w);text(x,b-h*.897,title,round(min(39,h*.087)),limit=w*.77)
def board(x,y,w,h):
 put('board',x,y+h/2,h,w)
def pill(x,y,v,c=navy,w=0,s=25):
 w=w or round(font(s,2).getlength(v))+48
 rect(x,y+4,w,47,20,'#ad8055');rect(x,y,w,47,20,c);text(x,y,v,s,cream,2,w-20)
def ticket(x,y,w,label,sub=''):
 h=round(w*.46);put('ticket',x,y+h/2,h,w,False)
 text(x,y-(h*.115 if sub else 0),label,round(w*.098),navy,1,w*.81)
 if sub:text(x,y+h*.127,sub,round(w*.084),navy,1,w*.81)

# Live props, lights, yarn and stage cues
from pathlib import Path
from code_stage import PUBLISH, RECEIVE, PULL_BATCH, FIFTH_STATE
from code_stage import MEDIA, BOTH, DEVICES, MIC, CAMERA, PREVIEW, SHARE
import sfu_cues as route
import sfu_yarn
import puppet_parts
from device_cues import opening_marks, recovery_marks, FLIGHT, device_marks, video_marks, screen_turn, batch_arrival
from captions import INTRO_FRAMES, OUTRO_FRAMES, library_recap_cue
cues=read(film+'-cues')
if not sf:UNPLUG,OPEN_LOSS=opening_marks(cues['0'])
camera_settings=read('camera-settings') if not sf else None
for name,keys in [('props','laptop cog lever crate clock lock'), ('friends','v0 v1 v2 v3 v4 v5'), ('gestures','a6 a7 a8 b6 b7 b8')]:
 atlas=Image.open('assets/'+name+'.png').convert('RGBA')
 for j,key in enumerate(keys.split()):
  x=j%3*512;y=j//3*512
  a=atlas.crop((x,y,x+512,y+512))
  art[key]=a.crop(a.getchannel('A').point(lambda p:255 if p>28 else 0).getbbox())
for j in range(6,9):art['r'+str(j)]=art['b'+str(j)].transpose(Image.Transpose.FLIP_LEFT_RIGHT)
puppet_parts.mount(art)
def backdrop(key):return Image.open('assets/'+key+'.png').convert('RGB').resize((1600,900),Image.Resampling.LANCZOS)
hero=backdrop('hero')
studio=backdrop('studio') if Path('assets/studio.png').exists() else bg
if Path('assets/cutaway.png').exists():
 a=Image.open('assets/cutaway.png').convert('RGBA')
 art['cutaway']=a.crop(a.getchannel('A').point(lambda p:255 if p>100 else 0).getbbox())
def lerp(a,b,q):return a+(b-a)*q
def burst(x,y,q,r=49,c=red):
 if not 0<q<1:return
 for j in range(7):
  a=pi*2*j/7-.3
  r1=r*(.38+.61*q);r2=r*(.48+.52*q+.28*sin(pi*q))
  d.line((x+r1*cos(a),y+r1*sin(a),x+r2*cos(a),y+r2*sin(a)),c,max(1,int((1-q)*9)))
def ping(x,y,q,c=green):
 if 0<q<1:
  r=9+34*ease(q);d.ellipse((x-r,y-r,x+r,y+r),outline=c,width=round(1+5*(1-q)))
def label(x,y,s,sz=27,c=navy):
 text(x,y,s,sz,c,2)
def cue(k):return cues[str(I)][k]
def start(a,b):return ease((F-a)/(b-a))
def heading(s,tag='',size=53):
 if tag:
  text(800,30+lift,tag.upper(),27,red,1)
  text(800,79+lift,s,size,navy,0,1490)
 else:text(800,42+lift,s,size,navy)
def puppet(who,x,b,h,p=0,jump=0,wave_at=None):
 # The trim boxes vary with the hand poses. Register on the feet,
 # including when the actor checks a watch or leans over a monitor.
 anchor={'a':(.234,.146,.155,.2,.182,.13,.123,.178,.163),
         'b':(-.097,-.072,-.11,-.097,-.047,-.056,-.035,-.082,-.015)}
 if who=='a':x+=round((.173-anchor['a'][p])*h)
 if who in ('b','r'):x+=round((-.068-anchor['b'][p])*h)*(1 if who=='b' else -1)
 key=who+str(p)
 # Keep a contact shadow at the launch point even at the top of a leap.
 width=round(h*(.92 if who=='a' else .80 if who!='v' else .73)-jump*.72)
 l=round(x-width/2)+6
 base=round(b)
 im.paste('#521f0c',(l,base-32,l+width,base+34),shade(width))
 if wave_at is not None:key=puppet_parts.wave(key,F-wave_at)
 put(key,x,b-round(jump),h,0,False)
def bounce(at,h=18,span=13):
 f=(F-at)/span
 return h*4*f*(1-f) if 0<f<1 else 0
def tv(x,b,h,show=True,who='a',p=0,glitch=False,wave_at=None):
 put('tv',x,b,h)
 if show or glitch:
  hh=h*.355;ww=h*.49;cy=b-h*.528
  rect(x,cy,ww,hh,h*.049,'#343846' if glitch else '#fbe2b8' if who!='v' else ['#dfb982','#cef1e1','#f4d4b3','#f9df97','#ff9e7e','#a9e3f9'][p])
  if glitch:
   for j in range(7):rect(x,cy+(j-3)*hh/8,ww*(.85-.2*cos(T*38+j)),2,1,'#d9e4df')
  else:
   k=who+str(p)
   if wave_at is not None:k=puppet_parts.wave(k,F-wave_at)
   if who=='v':
    # The other five video feeds keep moving during the retry.
    put(k,x+6*sin(T*3+p*2),cy+h*.16-2*cos(T*4+p),h*.318,0,False)
   else:put(k,x,cy+h*.17,h*.344,0,False)
  d.arc((x-ww*.46,cy-hh*.44,x+ww*.26,cy+hh*.2),188,248,'#fff5da',2)
def led(x,y,r,on):
 dot(x,y,r+3,'#785838')
 dot(x,y,r,'#52d946' if on else '#46372f')
 if on:dot(x-1,y-2,r*.52,'#e6ffab')
def cam(x,b,h,on=True):
 put('cam',x,b,h);led(x-h*.111,b-h*.678,h*.041,on)
def camera_lamp(x,y,on):
 # A brass bezel and curved glass for the extreme close-up.
 for radius,c in [(27,'#643f21'),(25,'#f6c678'),(22,'#966127'),(20,'#27242b')]:
  dot(x,y,radius,c)
 d.arc((x-25,y-25,x+25,y+25),198,286,cream,3)
 if on:
  for r,c in [(19,'#31ae39'),(16,'#6fee47'),(12,'#caff74'),(8,'#f6ffbd')]:
   dot(x,y,r,c)
 else:dot(x,y,18,'#302f35')
 d.arc((x-15,y-15,x+15,y+15),202,265,'#fcffdc' if on else '#696263',3)
 dot(x-7,y-8,4,'white' if on else '#857d70')
def laptop(x,b,h,who,wave_at=None):
 put('laptop',x,b,h)
 if h>300:camera_lamp(x,b-h*.92,who is not None)
 else:led(x,b-h*.92,h*.045,who is not None)
 if who is not None:
  key='a'+str(who)
  if wave_at is not None:key=puppet_parts.wave(key,F-wave_at)
  put(key,x,b-h*.49,h*.38,0,False)
@lru_cache(220)
def cog(h,angle):
 return spr('cog',h,0).rotate(angle,Image.Resampling.BICUBIC)
def gear(x,y,h,speed):
 # The handmade teeth aren't exactly symmetric between spokes.
 z=cog(h,round(T*speed)%360);im.paste(z,(round(x-z.width/2),round(y-z.height/2)),z)
def machine(key,x,b,h,on=True):
 put(key,x,b,h)
 if key in ('push','pull'):
  gear(x-h*.067,b-h*.71,int(h*.238),76 if on else 0)
  gear(x+h*.102,b-h*.65,int(h*.133),-140 if on else 0)
  dot(x-h*.03,b-h*.175,h*.023,'#573716')
  dot(x-h*.03,b-h*.175,h*.016,'#52ecc9' if on else '#856448')
def cable(a,b,sag=35,q=1,g=False,run=True,w=18,idle=False):
 if q<=0:return
 x,y=a;dx=b[0]-x;dy=b[1]-y;q=min(1,q)
 def point(t):return (x+dx*t,y+dy*t+4*sag*t*(1-t))
 n=max(4,int(math.hypot(dx,dy)/5))
 pts=[point(q*j/n) for j in range(n+1)]
 colors=('#955314','#db8623','#ffbf36','#ffefb5') if g else ('#09565d','#118189','#29b9b3','#b8fff0')
 if idle:colors=("#746356","#9d8977","#cfb799","#fff0d0")
 for off,ww,c in [(4,w+2,'#a87954'),(0,w+2,colors[0]),(-1,w-2,colors[1]),(-3,w//2,colors[2])]:
  d.line([(xx,yy+off) for xx,yy in pts],fill=c,width=ww,joint='curve')
 for j in range(1,int(n*q),2):
  x1,y1=point(j/n)
  z=math.atan2(dy+4*sag*(1-2*j/n),dx)+pi*.31
  rx=w*.53*cos(z);ry=w*.53*sin(z)
  d.line((x1-rx,y1-ry,x1+rx,y1+ry),colors[0],2)
  d.line((x1-rx+2,y1-ry,x1+1,y1),colors[3],1)
 if run and not idle:
  count=max(1,round(n/25))
  for j in range(count):
   v=(j+(T*1.18)%1)/count
   if v>q:break
   xx,yy=point(v)
   dot(xx,yy,w*.55,colors[0]);dot(xx,yy-1,w*.45,colors[3]);dot(xx-2,yy-4,w*.2,'white')
def card_code(v,y=718,focus=None,size=31,height=98):
 while font(size,1).getlength(v)>1410:size-=1
 face=font(size,1)
 w=min(1480,max(550,int(face.getlength(v)+130)))
 board(800,y,w,height);text(800,y,v,size,cream,1,w-70)
 if focus:
  x=800-face.getlength(v)/2+face.getlength(v[:v.index(focus)])+face.getlength(focus)/2
  rect(x,y,face.getlength(focus)+(4 if size>31 else 8),size+16,6,gold)
  text(x,y,focus,size,navy,1)
def device_code(v,focus=None):
 # Keep two-line captions clear below the device bench.
 card_code(v,710,focus,size=40,height=84)
def iris(outside,inside,x,y,q,local=False):
 # Open the brass porthole directly onto the next set, never an empty frame.
 if q<=0:return outside
 if q>=1:return inside
 radius=round((math.hypot(max(x,1600-x),max(y,900-y))+20)*ease(q))
 mask=Image.new('L',outside.size,0)
 box=(x-radius,y-radius,x+radius,y+radius)
 ImageDraw.Draw(mask).ellipse(box,255)
 frame=Image.composite(inside,outside,mask)
 rim=ImageDraw.Draw(frame)
 for width,c in ((13,'#864821'),(10,gold),(7,cream),(5,'#d88b30'),(2,navy)):
  # Only the first opening is confined to the machine itself.
  stroke=round(width*(1-ease((radius-272)/127))) if local else width
  if stroke:rim.ellipse(box,outline=c,width=stroke)
 return frame
def masthead(y):
 text(800,y,'THE LITTLE SIGNAL WORKSHOP',30,red,1)
 for side in (-1,1):
  for j in range(4):
   x=800+side*(260+18*j)
   d.line((x-5,y,x+5,y),red,3)
  dot(800+side*336,y,6,red)
def poster_title(y,title,size):
 text(800,y+5,title,size,'#e6af7b')
 text(800,y-2,title,size,cream)
 text(800,y,title,size)
def poster(final=False):
 # The full title is already legible on the first exposure. Play the
 # five notes of the opening phrase on the props, leaving the type still.
 if sf:
  masthead(84)
  poster_title(192,'Five viewers. One upload.' if final else 'Five viewers. Five uploads?',88)
  label(800,288,'Cloudflare Realtime SFU',43,green)
  cable((358,649),(728,598),70,w=27)
  for j,(x,b,h) in enumerate([(1016,637,276),(1220,615,269),(1412,644,277),(1123,790,238),(1346,782,244)]):
   jump=bounce(cue(3)-OUTRO_FRAMES+2*j,19,12) if final else bounce(3+4.5*j,23,12)
   puppet('b' if j==0 else 'v',x,b,h,(5 if final else 1) if j==0 else j-1,jump)
  puppet('a',239,752,432,1,wave_at=cue(3)-OUTRO_FRAMES if final else 2)
  cam(413,763,244)
  machine('sfu',725,756,390)
  burst(726,380,(F-(cue(3)-OUTRO_FRAMES if final else 18))/16,58)
 else:
  im.paste(hero)
  masthead(118)
  if final:poster_title(238,'One push. One pull.',79)
  else:poster_title(238,'Push & Pull',115)
  label(800,366,'effect-cloudflare-webrtc',43,green)
  dot(807,685,72,navy)
  gear(807,685,161,90)
  burst(807,685,(F-(cue(3)-OUTRO_FRAMES if final else 14))/20,144,'#bc521b')
def counter(x,y,n,name,accent=False):
 board(x,y,338,92)
 plate=y-round(bounce(cue(2)+52,8)) if n=='?' else y
 rect(x-100,plate,73,54,7,gold if accent else cream)
 text(x-100,plate,str(n),43,navy,1)
 text(x+36,y,name,35,cream,2,186)
def packet(a,b,sag,t,r=19):
 # A distinctive bead can be followed even among the ordinary traffic.
 if not 0<t<1:return
 x=lerp(a[0],b[0],t);y=lerp(a[1],b[1],t)+4*sag*t*(1-t)
 dot(x,y,r,navy);dot(x,y,r*.79,cream);dot(x,y,r*.52,'#00aca3')
# One marked frame rides the yarn. Use the same portrait and the same
# five seats in both the wide shot and the view inside the network.
art['portrait']=sfu_yarn.medallion(art['a1'])
if sf:art['note']=sfu_yarn.medallion()

def thread(path,q=1,flight=None,audio=False,moving=True,width=18,reel=False):
 if q<=0:return
 sfu_yarn.lay(im,path,q,audio,moving and flight is None,width,T)
 if q<1 and (reel or flight is None):
  px,py=sfu_yarn.point(path,q);r=width*(.82 if reel else .65)
  dot(px,py,r,navy)
  dot(px,py,.76*r,gold if audio else '#36cfc6')
  dot(px-r*.25,py-r*.25,r*.24,cream)
 if flight and flight[0]<=F<=flight[1]:
  a,b=flight;t=(F-a)/(b-a)
  x,y=sfu_yarn.point(path,t)
  # Tuck the medallion under its source and destination at either end.
  radius=(25 if audio else 28)*max(1,width/18)
  r=round(min(radius,10+math.dist(*path[:2])*min(t,1-t)*.45))
  put('note' if audio else 'portrait',x,y+r*1.12,round(r*2.12),0,False)

def lamps(x,b,h,at,audio=False):
 # The three brass sockets illuminate together at a forwarding beat.
 t=(F-at)/14
 if not 0<=t<1:return
 for j in (-1,0,1):
  px=x+j*h*.235;py=b-h*.406
  r=h*.043
  dot(px,py,r,'#e67915' if audio else green)
  dot(px,py,r*.87*(1-t*t),gold if audio else '#59fff1')
  dot(px-2,py-2,r*.56*(1-t),cream)

def viewer_tv(x,y,h,live,screen,waiting,arrival):
 # Three moving dots distinguish a requested subscription from an idle
 # set. The light catches the edge of the glass when a sample arrives.
 tv(x,y+round(.528*h),h,live,'a',screen,wave_at=arrival)
 if not live and waiting:
  for j in range(3):
   dot(x+(j-1)*14,y,5 if int(T*6)%3==j else 3,cream)
 if live and 0<=F-arrival<16:
  r=round(5*(1-(F-arrival)/16))
  if r:
   w=h*.268;b=h*.202
   d.rounded_rectangle((x-w,y-b,x+w,y+b),10,outline='#008682',width=r)
   d.rounded_rectangle((x-w+1,y-b+1,x+w-1,y+b-1),9,outline='#9bfff1',width=1)

def fan(i):
 intro=i==60;end=i==61
 stage(263,639,470,447,'Alice’s browser')
 launch,receive,split,show=route.FAN_WAVE.get(i,(999,)*4)
 if intro:
  who=1 if F<cue(1)+9 else 0 if F<cue(2) else 3
  wave_at=34
 else:
  who=5 if end or F<68 else 0
  if F>=launch:who=1 if F<show+20 else 5
  wave_at=launch
 puppet('a',195,581,264,who,bounce(cue(2) if intro else launch,13),wave_at)
 cam(116,600,144)
 # The left cord stays in view, and only the right side multiplies.
 left=((432,528),(616,478),33)
 flight=None
 if launch<=F<=receive:flight=(launch,receive)
 if i==4 and F<=route.BOB_ONLY[1]:flight=route.BOB_ONLY[:2]
 if end and cue(2)+16<=F<=cue(2)+48:flight=(cue(2)+16,cue(2)+48)
 thread(left,flight=flight,width=23)
 # Keep the longer two threads in the clear gaps between three rows.
 seats=[(268,987,781,356,-10),(365,1334,801,391,-12),(463,1008,818,445,0),
        (560,1334,801,508,31),(667,987,781,536,9)]
 audience=[]
 count=0
 for j,(y,x,root,port,sag) in enumerate(seats):
  enter=cue(1)+11*(j-1) if j else 0
  if intro and F<enter:continue
  lit=route.FAN_ON[j]
  live=not j or end or i==4 and F>=lit
  q=1 if live else 0 if intro else start(lit-18,lit)
  path=((root,port),(x-35,y),sag)
  outgoing=(split,show) if split<=F<=show else None
  if i==4 and j==0 and route.BOB_ONLY[2]<=F<=route.BOB_ONLY[3]:
   outgoing=route.BOB_ONLY[2:]
  thread(path,q,outgoing)
  count+=live
  fall=drop((F-enter)/13,54) if intro and j else 0
  audience.append((j,x,y+fall,live,lit,enter))
 for j,x,y,live,lit,enter in audience:
  # Alice waves first. Hold the previous pose on the five televisions
  # until the marked image actually arrives.
  screen=(5 if end else 0) if launch<=F<show else who
  hit=show if F>=show else lit if i==4 and j else -30
  if intro and not j:
   hit=44
   screen=1 if F<cue(1)+19 else 0 if F<cue(2)+10 else 3
  if i==4 and j==0 and F<launch:
   hit=route.BOB_ONLY[-1]
   if F<hit:screen=3
  viewer_tv(x,y,140,live,screen,i==4 and F>=lit-18,hit)
  if j==0:
   # Bob waves back after he sees Alice. He looks down when the
   # other seats fill, then turns back to the arriving sample.
   wave=intro and 48<=F<66 or i==4 and route.BOB_ONLY[-1]<=F<76 or F>=show
   bob=1 if wave else 3 if intro and F>=66 else 4 if i==4 and F<54 else 0
   puppet('b',x+129,y+71,136,bob,bounce(hit,14),hit+4)
   label(x+251,y,'Bob',36)
  else:
   jump=bounce(enter+11,16) if intro else bounce(show,13)
   if i==4:jump+=bounce(lit,16)
   puppet('v',x+130,y+71,128,j-1,jump)
 if not intro:label(701,211,'Cloudflare',37,green)
 machine('sfu',701,581,323)
 lamps(701,581,323,receive)
 if i==4:lamps(701,581,323,route.BOB_ONLY[1])
 if end:lamps(701,581,323,cue(2)+48)
 machine('push',392,591,194)
 copies=end and cue(1)<=F<cue(2)
 upload=i==4 and F<route.FAN_ON[1]+18 or end and (36<=F<cue(1) or F>=cue(2))
 counter(263,706,'?' if intro else 1,'uploads' if intro else 'upload',upload or intro and F>=cue(2)+52)
 counter(701,706,count,'copies' if end and F>=cue(1) else 'watching',copies or end and F<36)
def inside(cut):
 if cut:
  put('cutaway',800,769,649)
  burst(1119,274,(F-75)/23,73)
 else:
  machine('sfu',800,753,597)
  burst(800,180,(F-25)/18,82)
 # The actors react to the opening lid independently of the iris.
 puppet('a',289,745,341,5 if F<74 else 3 if F<94 else 1,bounce(74,38),94)
 puppet('b',1327,743,310,4 if F<80 else 3 if F<90 else 5,bounce(80,37))
@lru_cache(48)
def speaker_sprite(live,pulse,side,h):
 # A little walnut radio with a brass dial and four slotted screws.
 # Work large so the rounded bezel also reads in the network wide shot.
 a=Image.new('RGBA',(360,340))
 pen=ImageDraw.Draw(a)
 for x,y,w,b,r,c in [(8,19,352,335,75,'#61351e'),(9,8,351,319,75,'#84401e'),
                     (14,10,346,313,71,'#f7c781'),(17,17,343,311,68,'#ce8246'),
                     (22,21,338,301,65,'#a85429'),(27,25,333,295,61,'#df9558')]:
  pen.rounded_rectangle((x,y,w,b),r,c)
 for j in range(15):
  u=45+16*j
  pen.arc((34,u-28,325,u+17),16,164,'#d18749',3)
 for x in [53,307]:
  for y in [55,265]:
   for r,c in [(16,'#804623'),(13,'#ffdf99'),(10,'#f5b748')]:
    pen.ellipse((x-r,y-r,x+r,y+r),c)
   pen.line((x-6,y+6,x+6,y-6),'#84401e',5)
 for r,c in [(138,'#733918'),(134,'#ffefa7'),(127,'#c5812a'),(120,'#663c1f'),
             (115,'#19263b'),(105,'#29364a')]:
  pen.ellipse((180-r,160-r,180+r,160+r),c)
 for y in range(-80,90,15):
  for x in range(-90,91,14):
   if x*x+y*y<97**2:pen.ellipse((177+x,157+y,183+x,163+y),'#19263b')
 pen.polygon([(106,138),(128,138),(165,106),(165,214),(128,182),(106,182)],gold if live else cream)
 if live:
  for r in (37,68):
   r+=pulse
   pen.arc((169-r,160-r,169+r,160+r),-53,53,gold,15)
 elif live is False:
  for j in (-1,1):pen.line((191,160+j*29,247,160-j*29),'#ff8057',18)
 if side<0:a=a.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
 return a.resize((round(h*360/340),h),Image.Resampling.LANCZOS)

def speaker(x,y,live,side=1,h=65):
 a=speaker_sprite(live,round(6*sin(13*T)) if live else 0,side,h)
 im.paste(a,(round(x-a.width/2),round(y-h/2)),a)

def listener_tag(x,y,live,close=False):
 # The same folded label points to the cat both before and after the cut.
 # Keep it above the elephant's aerial so the two seats read separately.
 for dy,c in ((4,'#b98454'),(0,cream)):
  rect(x,y+dy,159,89,18,c)
  if close:d.polygon([(x-58,y+40+dy),(x-78,y+63+dy),(x-26,y+40+dy)],c)
  else:d.polygon([(x-77,y-3+dy),(x-99,y+19+dy),(x-77,y+20+dy)],c)
 label(x,y-20,'Video',34,green)
 label(x,y+18,'+ audio' if live else 'only',33,'#873708' if live else green)

def listener():
 # A cut-in on the cat, keeping the two incoming threads in the same
 # vertical order as on the map. The controls select individual tracks.
 stop,reel,_,_=route.UNSUB
 off=start(stop-8,stop)
 live=F<stop
 put('tok',162,369,245)
 video=((312,366),(923,313),20)
 audio=((312,509),(966,601),30)
 wave,arrive=route.CLOSE_WAVE
 thread(video,flight=route.CLOSE_WAVE if wave<=F<=arrive else None,width=25)
 q=1-start(stop,reel)
 note=route.LAST_NOTE if F<=route.LAST_NOTE[1] else None
 thread(audio,q,note,audio=True,moving=live,width=24,reel=not live)
 machine('sfu',231,608,335)
 lamps(231,608,335,reel,True)
 pill(231,667,'Tokyo',navy,189,33)
 for y,caption,aud in [(258,'Alice’s video',False),(468,'Bob’s audio',True)]:
  label(600,y,caption,40,'#88400f' if aud else green)
 tv(1032,509,380,True,'a',int(F>=arrive),wave_at=arrive)
 speaker(1020,607,live,1,161)
 toggle(799,607,off)
 toggle(799,334,0)
 if F>=stop+20:pill(588,607,'Unsubscribed',navy,262,29)
 puppet('v',1357,687,431,2,bounce(arrive,18),arrive)
 listener_tag(1459,174,live,close=True)
 burst(799,607,(F-stop)/15,79,red)
 if F>=arrive:
  for x in (888,1176):
   for dy in (-1,1):
    t=start(arrive,route.WIDE)
    d.line((x,308+dy*80,x+(x-1032)*.23*t,308+dy*(80+25*t)),green,round(7*(1-t))+1)
def guide(a,b,q,color):
 n=round(math.dist(a,b)/13)
 for j in range(1,1+round(n*q)):
  dot(lerp(a[0],b[0],j/n),lerp(a[1],b[1],j/n),3.6,color)

def app_panel():
  reveal,push,bob,friends,launch,receive,split,show=route.panel_marks(cue(1),cue(2),cue(3))
  # Keep the live map behind the board. Both sides of the iris show
  # Alice's video only; the gold swatch stops at Bob's closed switch.
  q=min((F-reveal+4)/18,(cue(4)-F-2)/16)
  if q<1:
    net(10)
    if q<=0:return
    outside=im.copy()
  im.paste(studio)
  board(800,402,1520,554)
  for x,title,at in [(328,'Push a track',push),(1272,'Pull Alice’s video',bob)]:
    text(x,202,title,44,gold if at-18<=F<at+16 else cream)
    rect(x,251,412,4,2,'#b58b51')
  def slider(x,y,at):
    toggle(x,y,1-start(at-8,at) if at else 1)
    led(x,y+54,11,at and F>=at)
    if at:burst(x+26,y,(F-at)/14,73,gold)
  def wire(path,at,a,b):
    thread(path,start(at,at+12),(a,b) if a<=F<=b else None,width=24)
  wire(((530,353),(740,409),28),push,launch,receive)
  for y,at in [(353,bob),(539,friends)]:
    wire(((865,410),(1100,y),-24 if at==bob else 25),at,split,show)
    slider(1100,y,at)
  machine('sfu',800,559,323)
  lamps(800,559,323,receive)
  for y,title,at in [(353,'Alice’s video',push),(539,'Bob’s audio',None)]:
    label(346,y-25,title,36,cream)
    thread(((281,y+29),(411,y+29),5),audio=not at,moving=False,width=19)
    slider(530,y,at)
  puppet('a',148,419,132,int(F>=launch),bounce(push,12),launch)
  puppet('b',148,605,132,0)
  puppet('b',1264,426,146,int(F>=show),bounce(show,12),show)
  label(1400,353,'Bob',40,cream)
  for j in range(4):
    puppet('v',1225+j*80,583,98,j,bounce(show+2*j,12))
  label(1345,616,'Four friends',33,cream)
  if q<1:im.paste(iris(outside,im,800,515,q))

def net(i):
 if i==12 and F<route.WIDE:return listener()
 # Each yarn ends at a physical port. The microphone and speaker sit
 # between the video rows, leaving the London–Tokyo line unobstructed.
 C=(486,408);L=(948,262);J=(948,570)
 stations=[(C,'Chicago',510),(L,'London',116),(J,'Tokyo',661)]
 viewers=[(1222,160),(1413,288),(1192,397),(1235,540),(1427,632)]
 upload=((266,409),(444,408),14)
 atlantic=((528,377),(904,245),25)
 pacific=((528,447),(901,579),26)
 leaves=[((986,211),(1187,160),-28),((991,274),(1378,288),11),
         ((986,307),(1157,397),18),((990,534),(1200,540),-12),
         ((985,607),(1392,632),22)]
 # The gold path begins under Bob's microphone. It returns to Chicago
 # independently of the branch that goes south on this diagram.
 west=[((1148,228),(989,239),-4),((903,300),(527,419),25),
       ((448,441),(268,555),5)]
 south=[((948,310),(948,501),0),((991,574),(1132,581),3)]
 def growing(scene,a,b):
  # Advance the yarn tip with the marked sample, with no head start.
  if i!=scene:return float(i>scene)
  return min(1,max(0,(F-a)/(b-a)))
 def during(a,b):return (a,b) if a<=F<=b else None
 # Reveal alternatives only as the narrator introduces them. Dotted
 # connections recede as physical thread is drawn over the network.
 if i in (6,7):
  # Grow the dotted mesh outward from Chicago. Each new branch
  # starts at an existing junction instead of appearing in midair.
  north=(639,158);mid=(675,353)
  guides=[(C,L,0,28),(C,J,4,31),(C,north,6,23),(C,mid,8,22),
          (north,L,23,41),(mid,L,22,40),(mid,north,24,38),
          (mid,J,26,48),(L,J,35,56)]
  ink='#a57855' if i==6 else '#dcb68f'
  for a,b,left,right in guides:
   guide(a,b,start(cue(1)+left,cue(1)+right) if i==6 else 1,ink)
  for (x,y),z in [(north,23),(mid,22)]:
   if i==7 or F>=cue(1)+z:
    dot(x,y,10,ink);dot(x,y,5,cream)
 put('chi',413,361,222)
 put('lon',812,232,129)
 put('tok',836,516,147)

 # A wave from Alice is copied in Chicago, then fanned out at each
 # destination. The first crossing and the Tokyo join are shown alone.
 first=route.FIRST
 one,three,out,arrive=route.CROSS
 tree=route.TREE if I==10 else None
 incoming=across=over=onward=None
 if i==7:
  incoming=during(*first[:2]);across=during(*first[1:3]);onward=during(*first[2:])
 elif i==8:
  across=during(one,three);onward=during(out,arrive)
 elif i==9:over=during(*route.TOKYO)
 elif tree:
  incoming=during(*tree[:2]);across=over=during(*tree[2:4]);onward=during(*tree[4:])
 thread(upload,growing(7,*first[:2]),incoming)
 thread(atlantic,growing(7,*first[1:3]),across)
 thread(pacific,growing(9,*route.TOKYO),over)
 seats=[]
 for j,(x,y) in enumerate(viewers):
  if j:
   k=8 if j<3 else 9
   a,b=route.JOIN[j-1]
   enter=[0,0,12,8,18][j]
   if i<k or i==k and F<enter:continue
  else:k=7;a,b=first[2:];enter=-40
  q=growing(k,a,b)
  # The cat rises into place so its antenna clears the London set.
  z=drop((F-enter)/12,-19 if j==3 else 19) if i==k else 0
  # A viewer can join and receive the next shared frame in the
  # same scene. The join animation must not mask the later fan-out.
  flight=onward or (during(a,b) if i==k else None)
  if i==12 and j>=3:flight=during(*route.STILL_LIVE)
  thread(leaves[j],q,flight)
  seats.append((j,x,y+z,q==1,b if i==k else -50))

 # At unsubscribe, the last subscriber on this spur is gone. The
 # illustrated thread reels up in two stages. Traffic to Alice continues.
 west_marks=route.WEST;down=route.SOUTH
 _,_,stem,gone=route.UNSUB
 if i>=11:
  for j,(path,a,b) in enumerate(zip(west,west_marks,west_marks[1:])):
   flight=during(a,b) if i==11 else during(*route.STILL_AUDIO[j-1:j+1]) if j else None
   thread(path,growing(11,a,b),flight,True,width=16)
  if i==11:
   for path,a,b in zip(south,down,down[1:]):
    thread(path,growing(11,a,b),during(a,b),True,width=16)
  else:
   thread(south[0],1-start(stem,gone),audio=True,moving=False,width=16,reel=True)
  if i==12 or F>=west_marks[2]:
   thread(((194,556),(135,553),5),audio=True,moving=False,width=13)
   machine('pull',225,600,126)
   playing=i==12 or F>=west_marks[-1]
   hit=west_marks[-1] if i==11 else route.STILL_AUDIO[-1]
   speaker(110,552,playing or None,-1,65+round(bounce(hit,13,10)))
   if playing:
    for j in (0,1):
     z=(T*1.35+.5*j)%1
     x=67-36*z;y=541+10*j-34*z
     r=round(6*sin(z*pi))
     if r>0:
      dot(x,y,r,'#94420e')
      d.line((x+r-1,y,x+r-1,y-3*r,x+2*r,y-2*r),'#94420e',max(1,r-1))

 # Alice and Bob keep their names and seats while other viewers join.
 wave=first[0] if i==7 else one-12 if i==8 else tree[0] if tree else None
 shown=first[-1] if i==7 else arrive if i==8 else tree[-1] if tree else None
 who=1 if wave is not None and F>=wave else 0
 if i==6 and 6<=F<34 or I==62:who=1
 if i==11:who=1 if F<12 or F>=west_marks[-1] else 0
 if i==9 and F>=route.JOIN[-1][1]+4:who=5 if F<120 else 0
 if i==12:who=1 if F<104 or F>=116 else 0
 greeting={6:8,11:west_marks[-1],12:116}.get(i,wave)
 puppet('a',98,481,172,who,bounce(greeting if greeting is not None else -20,10),greeting)
 label(105,262,'Alice',38)
 machine('push',234,451,136)
 for p,name,y in stations:
  x,b=p
  machine('sfu',x,b+61,159)
  # Keep the London sign above the vertical audio trunk.
  lx=x+21 if p==L else x
  announced=i==6 and (p==C and 10<=F<36 or p==L and 38<=F<58)
  rect(lx,y,174,49,18,navy if announced else '#fff4db')
  label(lx,y,name,35,cream if announced else navy)
  if i==12 and p==J:lamps(x,b+61,159,route.STILL_LIVE[0]-6)
  if i==12 and p==C:lamps(x,b+61,159,route.STILL_AUDIO[1],True)
  if tree:lamps(x,b+61,159,tree[1 if p==C else 3])
  if i==7 and p!=J:lamps(x,b+61,159,first[1 if p==C else 2])
  if i==8 and p==L:
   lamps(x,b+61,159,cue(1)+12)
   lamps(x,b+61,159,three)
  if i==9 and p==J:lamps(x,b+61,159,route.TOKYO[-1])
  if i==11:
   lamps(x,b+61,159,west_marks[2] if p==C else west_marks[1] if p==L else down[1],True)
   if p==L:lamps(x,b+61,159,down[0],True)
 if i==8 and F>=cue(2):
  # A tiny embroidered ocean marker sits over the shared leg.
  label(625,214,'Atlantic',30,green)
  for yy in (244,256):
   pts=[(564+j,yy+4*sin(j*pi/15)) for j in range(121)]
   d.line(pts,green,4,joint='curve')

 for j,x,y,live,lit in seats:
  received=shown is not None and F>=shown
  screen=int(received) if shown is not None else who
  if i==12:
   received=j>=3 and F>=route.STILL_LIVE[-1]
   screen=1 if F<112 or F>=(route.STILL_LIVE[-1] if j>=3 else 144) else 0
  jump=bounce(lit,10)
  hit=route.STILL_LIVE[-1] if i==12 else shown
  waiting=j!=0 or i==7 and F>=route.SUBSCRIBE
  viewer_tv(x,y,129,live,screen,waiting,hit if received else lit)
  if received and i!=7:jump=bounce(hit,10)
  if j==0:
   singing=i==12 or i==11 and F>=route.MIC_ON
   greeting=i==6 and 34<=F<55 or received
   if i==7:jump+=bounce(route.SUBSCRIBE,10)
   if singing:jump+=bounce(route.MIC_ON if i==11 else -20,9)
   bob=8 if singing else 1 if greeting else 4 if i==7 and F>=route.SUBSCRIBE else 0
   puppet('b',1343,222,125,bob,jump,34 if i==6 else lit if i==7 else hit)
   label(1505,166,'Bob',38)
   if i>=11:
    z=0 if i==12 else drop((F-12)/12,45)
    if i==12 or F>=12:put('mic',1147,254,round(68-1.18*abs(z)),shadow=False)
  else:puppet('v',x+(111 if j%2 else 119),y+62,116,j-1,jump,hit if received else lit)
  if j==3 and (i==12 or i==11 and F>=down[1]):
   # A waiting speaker has no sound waves. Reserve the red cross
   # for the deliberate unsubscribe in the Tokyo close-up.
   listening=False if i==12 else True if F>=down[-1] else None
   speaker(1132,581,listening)
   if listening is not None:listener_tag(1481,504,listening)

 if i==6:label(406,655,'Illustrative routes',38)
 else:
  thread(((61,658),(147,658),3),moving=False,width=19)
  label(285,658,'Alice’s video',36)
  if i>=11:
   thread(((468,658),(554,658),3),audio=True,moving=False,width=19)
   label(682,658,'Bob’s audio',36)
  elif i>=8 or i==7 and F>=first[1]:
   if i==9 and F>=cue(1):pill(546,658,'1 upload',green,176,34)
   else:label(546,658,'1 upload',34,green)
   count=sum(live for _,_,_,live,_ in seats)
   if count:label(745,658,'1 viewer' if count==1 else f'{count} viewers',34)
def render(i,f,n,offset):
 global im,d
 # Keep each heading intact as the aperture travels between sets.
 if i in (0,60) and f<INTRO_FRAMES or i in (28,61) and f>=n-OUTRO_FRAMES:
  begin(i,f,n,offset)
  poster(i in (28,61))
  return im
 if not sf:return paint(i,f,n,offset)
 im=transition(i,f,n,offset)
 d=ImageDraw.Draw(im)
 if i==4:heading('One upload, many viewers','Selective Forwarding Unit')
 elif i==60:heading('Five viewers. Five uploads?', 'Cloudflare Realtime SFU',59)
 elif i==61:
  if f>=10:heading('Five viewers. One upload.', 'Cloudflare Realtime SFU',59)
 elif i==5:
  if f<n-2:heading('A network inside one SFU')
 elif i==6 and f<2:return im
 elif i==12 and f<route.WIDE:heading('One viewer’s subscriptions')
 elif i==62:
  title='Who decides?' if f<cue(1) else 'Your app decides' if f<cue(3) else 'The SFU delivers'
  text(800,55,title,54)
 else:text(800,49,{6:'Where does the track travel?',7:'Chicago to London',8:'Three viewers share one crossing',9:'A second branch reaches Tokyo',10:'Each track has its own tree',11:'Bob publishes his microphone',12:'Alice still hears Bob'}[i],50)
 return im

def transition(i,f,n,offset):
 if i==5 and 64<f<84:
  before=paint(i,f,n,offset,False)
  after=paint(i,f,n,offset,True)
  return iris(before,after,800,514,(f-64)/20,local=True)
 if i==5 and f>n-12:
  next_frame=paint(6,0,cues['6'][-1],offset+n)
  return iris(paint(i,f,n,offset),next_frame,800,438,(f-n+12)/24)
 if i==6 and f<12:
  prev=cues['5'][-1]
  prior=paint(5,prev-2,prev,offset-prev)
  return iris(prior,paint(i,f,n,offset),800,438,(f+12)/24)
 if i==61 and f<14:
  prev=cues['12'][-1]
  prior=paint(12,prev-2,prev,offset-prev)
  return iris(paint(i,f,n,offset),prior,701,451,1-(f+2)/16)
 return paint(i,f,n,offset)

def begin(i,f,n,offset):
 global im,d,T,F,I,U,lift
 I=i;F=f;U=f/n;T=(offset+f)/24
 lift=0
 im=(bg if 6<=i<=12 or i==62 else studio).copy();d=ImageDraw.Draw(im)

def paint(i,f,n,offset,cut=None):
 global im,d,lift
 begin(i,f,n,offset)
 # Keep a clean strip of worktop below the action for two-line subtitles.
 # Move the set in whole pixels without resampling the type or moving
 # the background. Posters and the network map use their own framing.
 if not sf or i in (60,4,61):
  if i in (22,27,32,33,55) or i==23 and f<24:lift=32
  elif i!=28:lift=56
 if lift:
  canvas=Image.new('RGB',(1600,900+lift))
  canvas.paste(im,(0,lift))
  im=canvas
  d=ImageDraw.Draw(im)
 if i in (60,4,61):fan(i)
 elif i==5:inside(f>=74 if cut is None else cut)
 elif i==62:app_panel()
 elif 6<=i<=12:net(i)
 else:library(i,U)
 if lift:
  im=im.crop((0,lift,1600,900+lift))
  lift=0
  d=ImageDraw.Draw(im)
 return im
def run():
 if mode in ['proof','checks']:
  shots=[(i,.65) for i in order] if mode=='proof' else [(int(pair.split(':')[0]),float(pair.split(':')[1])) for pair in sys.argv[3:]]
  if sf and mode=='proof':
   # Include both halves of the unsubscribe and expose the flying copies.
   samples={4:(.81,),8:(.81,),9:(.78,),62:(.86,),11:(.94,),12:(.32,.62),61:(.38,)}
   shots=[(i,t) for i in order for t in samples.get(i,(.65,))]
  out=Image.new('RGB',(1440,270*((len(shots)+2)//3)),'#ffdeae')
  for j,(i,u) in enumerate(shots):
   n=script[order.index(i)][0];offset=sum(v[0] for v in script[:order.index(i)])
   # The encoder exposes the even-numbered pose twice within each scene.
   # Sample the same exposure, including the hold at the end of the shot.
   f=min(n-1,max(0,int(n*u)))
   out.paste(render(i,f-f%2,n,offset).resize((480,270)),(j%3*480,j//3*270))
  out.save(film+'-'+mode+'.jpg',quality=95);return
 if mode=='still':
  i=int(sys.argv[3]);f=int(sys.argv[4]);n=script[order.index(i)][0]
  if not 0<=f<n:raise SystemExit(f'Scene {i} has frames 0 through {n-1}')
  render(i,f-f%2,n,sum(v[0] for v in script[:order.index(i)])).save(film+'-'+str(i)+'.png');return
 # Match RGB conversion to the HD matrix signaled in the picture.
 # Tagging an implicit SD conversion as HD would shift the wool colours.
 cmd=('ffmpeg -loglevel error -y -f rawvideo -pix_fmt rgb24 -s 1600x900 -r 24 -i - '
      '-vf scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,'
      'setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv '
      '-c:v libx264 -preset veryfast -crf 15 -pix_fmt yuv420p -an '+film+'-picture.mp4')
 p=subprocess.Popen(cmd.split(),stdin=subprocess.PIPE)
 offset=0
 for i,(n,_) in zip(order,script):
  print(film,i,flush=True)
  for j in range(0,n,2):
   a=render(i,j,n,offset).tobytes()
   p.stdin.write(a)
   if j+1<n:p.stdin.write(a)
  offset+=n
 p.stdin.close();sys.exit(p.wait())
def address_stub(session,x,y,w,highlight=False):
 put('ticket',x,y+w*.19,round(w*.38),w,False)
 address=session+' / cam'
 text(x,y,address,28,navy,1)
 if highlight:
  # Repeat the sessionId highlight when the new address reaches Bob.
  sx=x-(font(28,1).getlength(address)-font(28,1).getlength(session))/2
  rect(sx,y,33,38,6,green)
  text(sx,y,session,28,cream,1)
def gantry(i):
 q=start(60,106) if i==2 else start(2,46) if i==26 else 1
 x=lerp(468,1122,q)
 y=190+3*sin(6*q*pi)
 rect(800,106,952,66,23,'#81391f')
 rect(800,98,950,58,20,'#ba4529')
 label(800,96,'Bob’s existing pull gets a new track' if i==26 and F>=cue(1) else 'Your app sends track metadata',36,cream)
 for xx in [360,1240]:dot(xx,97,12,'#633826');dot(xx-1,95,8,gold)
 session='B' if i==26 else 'A'
 # The ticket slides under the frame into Bob's browser. Its short
 # address stays above the pull, even after the media starts flowing.
 delivery=start(11,29) if i==3 else start(52,66) if i==26 else 0
 if delivery<1:
  d.line((x,122,x,lerp(y,129,delivery)),navy,5)
  dot(x,129,16,navy);dot(x,129,11,gold);dot(x,129,5,red)
 if not delivery:
  put('ticket',x,y+48,96,288,False)
  text(x,y-13,'sessionId   '+session,27,navy,1)
  text(x,y+14,'trackName  cam',25,navy,1)
 else:
  top=(990,249,1260,333)
  header=im.crop(top)
  cy=lerp(y,373,delivery)
  w=round(lerp(270,176,delivery))
  address_stub(session,x,cy,w,i==26 and delivery==1 and F<video_marks(i,cues[str(i)])[-1])
  im.paste(header,top)
def media_path(at,relay,arrival):
 # Use the same portrait as the SFU film. The ticket stays at Bob's
 # receiver while the picture comes through the machine below it.
 inbound=(at,relay) if at<=F<relay else None
 outbound=(relay,arrival) if relay<=F<arrival else None
 thread(((532,541),(730,564),18),flight=inbound,width=21)
 thread(((870,564),(1068,554),16),start(at-5,relay),outbound,moving=F>=relay,width=21)
 if F>=at:pill(800,333,'Cloudflare forwards video',green,388,29)
 burst(1260,514,(F-arrival)/17,95,green)
PUSH_LINE=PUBLISH[0]
def loose_cord(dx,dy,length):
 # Match the arc length of cable() as the loose USB plug swings back.
 # Bisect on sag, using short chords along the quadratic yarn path.
 lo,hi=0,length/2
 for _ in range(12):
  mid=(lo+hi)/2
  arc=sum(math.hypot(dx,dy+4*mid*(1-(2*j+1)/20)) for j in range(20))/20
  if arc>length:hi=mid
  else:lo=mid
 return (lo+hi)/2
def usb_lead(a,b,q,scale=1,selector_end=False):
 # The same plug returns when the fallback is explained in scene 15.
 if selector_end:
  x=lerp(b[0]-29*scale,a[0]+101*scale,q)
  y=lerp(b[1],a[1]+45*scale,q)+15*scale*sin(q*pi)
  sag=loose_cord(x-a[0],y-a[1],200*scale)
 else:
  # In the close-up the plug springs free and the slack falls onto
  # the bench. Keep the lead the same length throughout the swing.
  x=lerp(b[0],a[0]+147*scale,q)
  y=lerp(b[1],a[1]-21*scale,q)-27*sin(pi*q)
  sag=loose_cord(x-a[0],y-a[1],260*scale)
 cable(a,(x,y),sag,run=q<.08,w=int(17*scale))
 def part(dx,dy,w,h,c):
  rect(x+dx*scale,y+dy*scale,w*scale,h*scale,3*scale,c)
 part(22,0,37,24,'#515867')
 part(23,-1,33,19,'#d9dbe0')
 for dx in (23,32):part(dx,0,4,6,navy)
 part(0,0,35,32,navy)
 for dx in (-10,-5,0):part(dx,0,2,23,'#576074')
def unplug():
 stage(800,654,1450,470,'Alice’s browser')
 out=F>=UNPLUG
 puppet('a',307,596,303,3 if out else 5,bounce(UNPLUG,31))
 q=start(UNPLUG-2,UNPLUG+17)
 settle=(F-UNPLUG-17)/19
 if 0<settle<1:q+=.13*sin(2*pi*settle)*(1-settle)
 usb_lead((705,444),(1105,489),q,1.6)
 cam(640,573,268,not out)
 machine('push',1256,586,306)
 pill(919,334,'Webcam unplugged' if out else 'USB webcam',red if out else green,315,29)
 burst(1130,489,(F-UNPLUG-1)/21,82)
 device_code('What if Alice changes cameras?')
def recovery_clock(lost,grace,attempts):
 # A red hand and seven brass lamps count out the compressed grace
 # period. Clear the lamps before the first fresh attempt.
 waiting=lost<=F<cue(2)
 ticks=sum(F>=z for z in grace)
 tick=sum(F>=z for z in attempts)
 put('clock',800,333,153)
 if F<lost:return
 cx,cy=788,272
 angle=2*pi*(ticks+tick)/12
 x=cx+31*sin(angle);y=cy-31*cos(angle)
 d.line((cx,cy,x,y),red,5)
 dot(x,y,4,red);dot(cx,cy,6,'#623416');dot(cx-1,cy-1,4,gold)
 if waiting:
  for j in range(7):
   px=800+(j-3)*31
   dot(px,364,12,'#875326')
   dot(px,364,9,gold if j<ticks else navy)
   if j<ticks:dot(px-2,361,4,cream)

def room(i,u):
 if i==0:
  if cue(3)<=F<cue(4):
   heading('A change of camera','Alice’s browser',59)
   return unplug()
  heading('Build a video calling app' if F<cue(1) else
          'Alice shares her camera with Bob' if F<cue(4) else
          'How do you keep the video playing?' if F<cue(6) else
          'effect-cloudflare-webrtc', 'Cloudflare Realtime' if F>=cue(6) else '',56)
 if i==24:heading('Alice’s WebRTC connection drops','One call to push')
 lost,grace,attempts=recovery_marks(cues["24"])
 if i==0:lost=OPEN_LOSS
 problem=i in (0,24) and F>=lost and (i!=0 or F<cue(6))
 show=(i in (0,24) and not problem) or i==26 and F>=68 or i==3 and F>=29
 stage(312,667,573,418,'Alice’s browser')
 stage(1288,667,573,418,'Bob’s browser')
 if i in (3,26):
  flight=video_marks(i,cues[str(i)])
  media_path(*flight)
 elif not problem:cable((526,541),(800,540),32)
 else:
  q=start(lost,lost+12)
  # A little kick in the loose end marks each attempt. Leave the
  # line broken until publication succeeds in the following scenes.
  kick=sum(bounce(z-2,16,6) for z in attempts) if i==24 else 0
  tip=(lerp(668,629,q)+kick,573+46*q+13*sin(q*pi)-kick)
  cable((532,538),tip,6,run=False)
  tx,ty=tip
  dot(tx,ty,14,navy);dot(tx,ty,9,gold);dot(tx,ty,5,'#744628')
  burst(671,581,(F-lost)/23,65)
  if i==0:pill(800,243,'Connection lost',red,303,30)
 if i in (3,26):
  ready=F>=flight[-1]
 else:
  if show:cable((800,540),(1106,550),38)
  ready=show
 if i in (0,24):
  poseA=3 if problem else 1
  if i==24 and F>=lost+30:poseA=8 if F<cue(2)+30 else 5
 elif i==2:poseA=4 if F<60 else 5
 else:poseA=1 if F>=flight[0] else 5
 wave_at=flight[0] if i in (3,26) else (cue(6) if F>=cue(6) else cue(1)) if i==0 else 6
 puppet('a',252,611,252,poseA,bounce(lost,20) if problem else 0,wave_at)
 if i in (0,24,26):laptop(118,617,139,poseA,wave_at)
 else:cam(104,617,140)
 machine('push',479,618,216,not problem)
 machine('sfu',800,635,236)
 if i in (3,26):lamps(800,635,236,flight[1])
 # Alice's session can fail while Bob's app still holds her old
 # address. Only the WebSocket update changes his writable.
 if i==24 or i==26 and F<60:
  # Slide the old address out of the same narrow slot that B enters.
  # Clip at the slot edge so no bits of type peek out behind the gears.
  if i==26:
   edge=(1028,410,1216,486)
   below=im.crop(edge)
  address_stub('A',1122,373+(72*start(50,60) if i==26 else 0),176)
  if i==26:im.paste(below,edge)
 machine('pull',1106,618,200,show)
 hit=flight[-1] if i in (3,26) else -40
 tv(1260,616,198,ready,'a',poseA,problem,hit)
 if problem:bob=3 if F<lost+24 else 4 if i==24 else 6
 elif i in (3,26):bob=4 if not ready else 5 if i==26 and F<hit+16 else 1
 else:bob=0 if ready else 4
 puppet('b',1432,612,241,bob,bounce(lost+5,15) if problem else bounce(hit+3,15),
        hit+(16 if i==26 else 4))
 if i==24:
  pill(459,358,('Reconnecting' if F>=cue(2) else 'ICE disconnected') if problem else 'Published',red if problem else green,247,26)
  recovery_clock(lost,grace,attempts)
 elif i==0:
  if F>=cue(6):burst(800,406,(F-cue(6))/24,116,green)
  device_code('Camera changes   •   Reconnection' if F>=cue(6) else
              'Bob’s video stops' if problem else 'Alice   →   Cloudflare   →   Bob')
  return
 else:gantry(i)
 if i==2:device_code('published.metadata   →   your app   →   Bob')
 elif i==3:device_code(RECEIVE[0][-1],focus='remoteCamera')
 elif i==24:
  if F<cue(2):
   device_code('Default ICE disconnect timeout   7 s (sped up)',focus='7 s' if problem else None)
  else:
   delay=next((name for a,b,name in zip(attempts,attempts[1:],('250 ms','500 ms','1 s')) if a<=F<b),None)
   device_code('Retry delays   250 ms → 500 ms → 1 s → … → 10 s max',focus=delay)
 else:
  # The existing message handler runs first. The video changes only
  # after the pull sees the new address and delivers a fresh track.
  if F<flight[1]:device_code(RECEIVE[1][2].strip(),focus='remoteCamera' if F>=50 else None)
  else:device_code('video.srcObject = track ? new MediaStream([track]) : null;',focus='track' if ready else None)
def publication_ticket(x,y,w,session,highlight=None):
 # Include the complete payload here, abbreviating the address only
 # when the ticket is reduced for its trip along the overhead rail.
 h=round(w*.55)
 put('ticket',x,y+h/2,h,w,False)
 for row,(name,value) in enumerate((('sessionId',session),('trackName','cam'),('location','remote'))):
  cy=y+(row-1)*w*.118
  size=round(w*.071)
  text(x-w*.365,cy,name,size,navy,1,anchor='lm')
  marked=name==highlight
  if marked:rect(x+w*.234,cy,30+font(size,1).getlength(value),51,9,green)
  text(x+w*.234,cy,value,size,cream if marked else navy,1)
def publish(i):
 again=i==25
 if not again and F<cue(1):
  heading('Push and pull','Two operations')
  stage(396,654,690,487,'Alice sends')
  stage(1204,654,690,487,'Bob receives')
  puppet('a',229,596,282,1,wave_at=6)
  machine('push',528,595,301)
  machine('pull',1072,595,301)
  puppet('b',1371,596,282,1,wave_at=cue(1)-20)
  device_code('client.push()     →     client.pull()')
  return
 heading(('A new input' if F<cue(1) else 'A new session') if again else 'Push publishes a track', 'Alice’s browser')
 arrival=178 if again else cue(2)+18
 who=4 if F>arrival else 5 if F>=cue(1) else 0 if again else 1
 puppet('a',335,655,434,who,bounce(0,23) if not again else 0,4)
 if again:laptop(168,663,195,who)
 else:cam(162,660,221)
 q=start(cue(2) if again else cue(2)-22,arrival)
 if not again and F>=cue(1):text(1214,219,'published.metadata.get()',35,navy,1)
 if not again and cue(1)<=F<cue(2)-22:
  board(1214,412,465,158)
  text(1214,412,'undefined',41,cream,1)
  pill(1214,603,'Waiting to publish',navy,345,30)
 if again and q<1:publication_ticket(1214+675*q,413,518,'A')
 if q>0:
  # Hold cam through "same track name", then land on B at the pause
  # before "new session ID". The first publication stays unmarked.
  focus=('trackName' if F<224 else 'sessionId') if again and F>=190 else None
  publication_ticket(733+481*q,500-87*q-77*sin(pi*q),round(190+328*q),'B' if again else 'A',focus)
  burst(1482,287,(F-arrival)/18,43,green)
 machine('push',733,635,432,not again or not cue(1)<=F<cue(2))
 if q==1 or again:
  if again:
   caption='Previous address' if F<cue(2) else 'Publishing again' if q<1 else 'published.metadata.get()'
   text(1214,219,caption,35,navy,1)
  detail='Example IDs'
  if again and q==1:detail='Same track name' if F<224 else 'New session ID'
  pill(1214,603,detail,green if again and q==1 else navy,312,30)
 if again:
  device_code('Same push   •   Session A → Session B' if F>=cue(2) else 'One push   •   USB webcam → laptop camera' if F<cue(1) else 'published.metadata.get()   // undefined')
 else:device_code(PUSH_LINE,focus='client.push' if F<cue(2) else 'published')
@lru_cache(None)
def knob(size):
 # Reuse the workshop lever's lacquered handle, including the highlight.
 a=art['lever'].crop((120,19,206,105))
 mask=Image.new('L',a.size,0)
 ImageDraw.Draw(mask).ellipse((1,1,84,84),255)
 a.putalpha(mask)
 return a.resize((size,size),Image.Resampling.LANCZOS)
def handle(x,y,size):
 a=knob(size);r=size/2
 dot(x+1,y+3,r,'#72331a')
 im.paste(a,(round(x-r),round(y-r)),a)
def toggle(x,y,off):
 # A recessed brass slide. The handle throws left on mute.
 rect(x,y+4,112,62,18,'#713d24');rect(x,y,112,62,18,'#b6732c')
 rect(x,y-1,106,55,15,'#ffe3a0');rect(x,y+1,104,51,15,'#e6ac52')
 rect(x,y,86,29,14,'#744016');rect(x,y+2,79,22,11,'#31201b')
 for side in (-1,1):
  for k in (-1,1):dot(x+side*45,y+k*19,3,'#945127')
 handle(x+26-52*off,y-2,46)
def scope(x,y,title,t,audible):
 # Match both oscilloscope traces, offset by the travel time to Bob.
 board(x,y,248,108)
 label(x,y-23,title,28,cream)
 trace(x,y+19,t,audible)
def trace(x,y,t,audible,scale=1):
 color='#85f6e1' if audible else cream
 d.line((x-99*scale,y,x+99*scale,y),color,round(4*scale))
 if audible:
  for j in range(25):
   h=scale*(3+abs(sin(t*.23+.25*j)*cos(j*.89+t*.34))*18)
   rect(x+(8*j-96)*scale,y,5*scale,2*h,2*scale,color)
def greeting(x,y):
 rect(x,y+4,166,56,20,'#ab6941');rect(x,y,166,56,20,green)
 d.polygon(((x-22,y+25),(x-7,y+38),(x+7,y+25)),green)
 label(x,y,'Hello!',33,cream)
def signal_bead(x,y,mic,off):
 # These are samples of the media itself. The yarn and gears keep
 # running even when the samples are a flat line or a black image.
 if mic:
  rect(x,y,42,32,13,navy);rect(x,y,38,28,11,cream)
  if off:rect(x,y,28,5,2,navy)
  else:
   for j,h in enumerate([4,8,12,6,3]):
    rect(x+6*(j-2),y,4,2*h,2,green)
 else:
  rect(x,y+1,44,35,6,navy);rect(x,y,40,31,5,cream)
  rect(x,y,32,23,3,'#0f0d12' if off else '#48bdb1')
  if not off:
   dot(x-7,y-5,3,cream)
   d.polygon(((x-14,y+9),(x-4,y),(x+1,y+4),(x+7,y-3),(x+14,y+9)),green)
def feed(mic,stop,restart):
 # A new sample leaves the source every ten frames. Its three visible
 # crossings overlap inside the machines, then the same state reaches Bob.
 for k,(a,b) in enumerate(((350,494),(586,742),(856,1010))):
  cable((a,530),(b,530),18,run=False,w=21)
  age=(F-stop-4*k)%10
  q=age/8
  sent=F-age-4*k
  signal_bead(lerp(a,b,q),530+72*q*(1-q),mic,stop<=sent<restart)
def local_monitor(warning,stop,code):
 # The upper cable never leaves Alice's browser. Her app reads it
 # while the lower, silent track still feeds the running sender.
 heading('Alice’s mic stays live locally')
 stage(800,664,1480,550,'Alice’s browser')
 alert=F>=warning
 who=3 if alert else 6
 puppet('a',271,569,296,who,bounce(warning,27))
 cable((516,367),(801,365),35,w=22)
 put('mic',501,486,227)
 board(915,355,545,220)
 if not alert:label(915,304,'Local mic',40,cream)
 else:
  y=304+drop((F-warning)/9,18)
  rect(915,y+4,499,70,15,'#792121')
  rect(915,y,499,70,15,red)
  label(915,y,'You’re speaking while muted',32,cream)
  burst(1160,283,(F-warning)/17,54,red)
 trace(915,393,F,True,2.18)
 cable((700,544),(1298,507),29,run=False,w=22)
 for j in range(4):
  q=((F-stop)%10+j*10)/40
  signal_bead(lerp(700,1298,q),lerp(544,507,q)+116*q*(1-q),True,True)
 toggle(500,545,1)
 pill(691,545,'Silent track',navy,232,31)
 machine('push',1310,564,290)
 label(1310,588,'Still open',30)
 device_code(code)
def switches(i):
 mic=i==16
 marks=device_marks(i,cues[str(i)])
 if mic:
  stop,restart=marks['mute'],marks['unmute']
  warning,hello=marks['warning'],marks['hello']
  code=('client.push(mic.broadcastTrack)' if F<stop else
        'mic.stopBroadcasting()' if F<cue(3) else
        'mic.localMonitorTrack' if F<restart else 'await mic.startBroadcasting()')
  if cue(3)<=F<cue(5):return local_monitor(warning,stop,code)
  heading('Mute without closing the mic' if F<cue(5) else 'Unmute without reopening the mic')
 else:
  stop,restart=marks['dark'],marks['lit']
  opts=camera_settings
  code=('client.push(camera.broadcastTrack)' if F<marks['release'] else
        opts['code'] if F<marks['resume'] else opts['resume_code'])
  closeup=cue(2)-8<=F<cue(4)
  heading('Nothing else is using the camera' if closeup else
          'Alice’s browser sends black frames' if cue(4)<=F<marks['resume'] else
          'The library reacquires the camera' if F>=marks['resume'] else
          'Release the camera, keep the push open')
 off=stop<=F<restart
 heard=not (stop+FLIGHT<=F<restart+FLIGHT)
 who=6 if mic else 1 if F>=restart or F<24 else 5 if F<stop else 0
 if not mic and closeup:
  # The USB webcam is back. Show the same indicator in both shots.
  puppet('a',357,644,398,who,bounce(stop,19))
  cam(913,653,488,not off)
  camera_lamp(859,322,not off)
  pill(1323,194,'Light off' if off else 'Light on',navy if off else green,214,34)
  d.line((859,289,859,194,1200,194),navy,5)
  burst(859,322,(F-stop)/18,79,red)
  device_code(code)
  return
 stage(345,664,646,540,'Alice’s browser')
 stage(1255,664,646,540,'Bob’s browser')
 feed(mic,stop,restart)
 engage=restart if mic else marks['resume']
 slide=start(stop-6,stop+2)-start(engage-6,engage+2)
 if mic:
  if stop<=F<stop+38:who=7
  elif warning<=F<cue(5)+12:who=3
  elif cue(5)+12<=F<restart-8:who=5
  elif F>=hello+14:who=1
  cable((304,401),(449,294),-18,w=13)
  cable((1070,443),(1106,306),0,w=13)
  scope(491,293,'Local mic',F,True)
  scope(1110,293,'Hello!' if F>=hello else 'Speech' if heard else 'Silence',F-FLIGHT,heard)
  if F>=restart:greeting(181,270)
  if not off:cable((304,438),(304,551),0,w=14)
  put('mic',304,499,151)
  puppet('a',164,503,183,who,bounce(restart,10))
  bob=5 if F>=hello else 0 if heard else 3 if F<stop+34 else 4 if F<cue(2) else 6
  puppet('b',1383,582,246,bob,bounce(stop+FLIGHT,13)+bounce(hello,27))
  trigger=stop if F<restart-5 else restart
  burst(120,545,(F-trigger)/16,75,red if off else green)
  burst(1217,256,(F-hello)/16,55,green)
 else:
  if not off:cable((310,463),(310,551),0,w=14)
  cam(319,502,164,not off)
  puppet('a',144,504,182,who,bounce(restart,15),restart)
  pill(487,273,'Light off' if off else 'Light on',navy if off else green,196,29)
  d.line((301,378,355,273,376,273),navy,4)
  burst(301,391,(F-restart)/16,61,green)
  cable((1088,514),(1222,500),11,w=14,run=False)
  tv(1240,573,282,heard,'a',1 if F>=restart+FLIGHT or F<24+FLIGHT else 5,wave_at=restart+FLIGHT)
  if not heard:rect(1240,424,137,99,13,'#100e12')
  bob=1 if F>=restart+FLIGHT else 4 if not heard and F<engage else 0
  puppet('b',1450,584,211,bob,bounce(restart+FLIGHT,16),restart+FLIGHT+4)
  burst(120,545,(F-engage)/16,70,green)
  burst(1240,314,(F-restart-FLIGHT)/16,80,green)
 toggle(120,549,slide)
 pill(275,548,('Silent track' if mic else 'Black frames') if off else ('Mic audio' if mic else 'Camera'),navy if off else green,186,26)
 machine('push',544,584,212)
 machine('sfu',800,583,226)
 machine('pull',1056,584,212)
 label(345,626,'Push stays open',31)
 label(1255,626,'Still subscribed',31)
 device_code(code)
def recap():
 # Keep all three responsibilities readable through the closing chord.
 # The ticket travels between people. Only the media crosses the SFU.
 text(800,45,'effect-cloudflare-webrtc',31,green,1)
 poster_title(129,'One push. One pull.',68)
 app=cue(1);cloud=cue(2);library_at=library_recap_cue(cues["28"])
 active=0 if F<cloud else 1 if F<library_at else 2
 panels=[('Your app','Chooses who subscribes',red),
         ('Cloudflare','Forwards the media',navy),
         ('The library','Negotiates, swaps tracks, retries',green)]
 for j,(title,detail,color) in enumerate(panels):
  x=290+510*j
  stage(x,628,470,405,title)
  if j==0:
   q=start(app,cloud-6)
   puppet('a',x-94,590,178,4 if F<app else 5 if q<1 else 1,bounce(app,8),cloud-6)
   puppet('b',x+107,590,164,4 if q<1 else 1,bounce(cloud-6,9),cloud+5)
   ticket(x-59+118*q,360-6*sin(pi*q),196,'Metadata')
  elif j==1:
   left=((x-149,513),(x,513),20)
   right=((x,513),(x+148,513),20)
   cable(*left,w=13);cable(*right,w=13)
   packet(*left,(F-cloud)/17,16)
   packet(*right,(F-cloud-17)/17,16)
   cam(x-148,572,122)
   tv(x+148,577,148,True,'a',1)
   machine('sfu',x,579,216)
  else:
   machine('push',x-95,575-bounce(6,21),199)
   machine('pull',x+95,575-bounce(21,21),199)
   gear(x,382,111,80)
   burst(x,382,(F-library_at)/22,89,green)
  drop_at=app+5*j
  if F>=drop_at:
   pill(x,665+drop((F-drop_at)/14,46),detail,color,465,29)
  if active==j and app<=F<cue(3)-35:
   for dx in (-25,0,25):dot(x+dx,200-6*sin(T*7+dx/19),7,color)
def syntax_row(row,y,size,active):
 while font(size,1).getlength(row)>1158:size-=1
 face=font(size,1)
 for token in re.finditer(r'"[^"]*"|\w+|[^\w\s]+',row):
  word=token.group()
  color=('#ffaca3' if word in ('const','if','return','new') else
         '#a0f3df' if word.startswith('"') or word in ('null','undefined','TrackMetadata') else
         '#a8d7ff' if word in ('WebSocket','JSON','MediaStream') else
         gold if active or row[token.end():].startswith('(') else cream)
  d.text((369+face.getlength(row[:token.start()]),y),word,color,font=face,anchor='lm')

def code_stage(i):
 sender=i!=33
 phase=0 if F<cue(1) else 1 if sender or F<cue(2) else 2
 session='B' if i==55 else 'A'
 title={32:'Send metadata to Bob',33:'Keep one pull open',55:'Same callback, new session'}[i]
 heading(title,'Alice’s browser' if sender else 'Bob’s browser')
 board(932,433,1288,566)
 if sender:
  # Resume after the push in scene 1. On reconnect only the callback
  # runs again. Keep the lines in their original places for that replay.
  rows=PUBLISH[2:]
  # When publication produces a ticket, let the viewer read the
  # readyState guard before the callback sends anything.
  print_at=80 if i==32 else cue(1)
  send_at=114 if i==32 else 62
  focus=1 if F<print_at else 3 if F<send_at else 4
  if i==32 and 38<=F<print_at:focus=2
  label(606,223,'WebSocket still open' if i==55 else 'Your app’s open WebSocket',31,'#a3eee0')
  text(1340,223,'Session '+session,34,gold,1)
  y0=282;dy=51
  footer=('If the socket changes, rebind the callback.' if i==55 else
          'Until publication, m is undefined.' if F<print_at else
          'Your app manages the WebSocket.')
 else:
  rows=RECEIVE[phase]
  focus=(3 if F<40 else 1,0 if F<cue(1)+49 else 2,1 if F<cue(2)+40 else 2)[phase]
  y0=(328,328,298)[phase];dy=55
  for k,name in enumerate(('Create the pull','Update metadata','Display the track')):
   x=555+375*k
   rect(x,229,352,62,19,gold if k==phase else '#234369')
   label(x,229,name,30,navy if k==phase else cream)
  footer=('The pull waits for metadata.','This channel carries validated camera metadata.','Each new track replaces the one on screen.')[phase]
 for j,row in enumerate(rows):
  y=y0+dy*j
  if j==focus:
   rect(931,y,1196,51,9,'#303e52')
   dot(351,y,6,gold)
  syntax_row(row,y,39 if sender or not phase else 41,j==focus)
 label(932,656,footer,34,'#a3eee0')
 if sender:
  puppet('a',144,450,244,4 if print_at<=F<send_at else 5,bounce(print_at,12))
  machine('push',155,719,222)
  if phase:
   q=start(print_at,print_at+12)
   burst(155,504,(F-print_at-12)/20,90)
   if F>=print_at:ticket(155,636-117*q,244,'Session '+session,'cam')
 else:
  puppet('r',153,452,248,4 if phase==0 else 3 if phase==1 else 5,bounce(cue(phase)))
  if phase==2:
   tv(155,718,261,True,'a',1,wave_at=cue(2)+4)
   burst(155,570,(F-cue(2))/20,108)
  else:
   machine('pull',155,715,224,phase>0)
   if phase==1:ticket(155,525-32*sin(pi*start(cue(1),cue(1)+19)),248,'Session A','cam')

def socket(x,y,live):
 for r,c in ((25,'#894e21'),(22,'#f5bc60'),(17,'#ffedb1'),(14,'#8d5028'),(11,green if live else '#271c18')):
  dot(x,y,r,c)
 if live:dot(x-2,y-2,6,'#9cffe7')
def selector(turn):
 # The two contacts are on a circular arc about the same brass pivot.
 # Keep the output physically fixed as the arm sweeps between inputs.
 x,y=988,414
 a=math.atan2(101,137)*(2*turn-1)
 r=math.hypot(137,101)
 xx=x-r*cos(a);yy=y+r*sin(a)
 for offset,width,c in ((6,36,'#9e602a'),(0,36,'#885027'),(0,30,'#e49b34'),(-5,13,'#ffdf89'),(-8,4,'#fff1c2')):
  d.line((x,y+offset,xx,yy+offset),c,width)
 socket(x,y,True)
 handle(xx,yy,54)
def sender():
 machine('push',1310,564,290)
 label(1310,588,'One push',30)
def fallback():
 marks=device_marks(15,cues['15'])
 unplug,latched=marks['unplug'],marks['laptop']
 replug,restored=marks['replug'],marks['restored']
 t=F
 usb=t<unplug or t>=restored
 ready=latched<=t<restored
 heading('One push, even when the camera changes' if t>=cue(5) else
         'Back to the USB webcam' if t>=replug else
         'Switch to the laptop camera' if t>=unplug else 'Alice prefers her USB webcam')
 stage(800,664,1480,550,'Alice’s browser')
 who=1 if ready else 3 if not usb else 5 if t>=cue(1) else 0
 puppet('a',247,577,291,1 if t>=restored else who,bounce(unplug,29)+bounce(latched,17)+bounce(restored,17),restored if t>=restored else latched+3)
 # An unplugged webcam hangs by its own lead. Its plug never touches
 # the lower cable. The built-in camera has a separate contact.
 q=ease((t-unplug+4)/21)-ease((t-replug+21)/21)
 settle=(t-unplug-17)/16
 if 0<settle<1:q+=.12*sin(2*pi*settle)*(1-settle)
 usb_lead((548,294),(841,313),q,1.34,selector_end=True)
 cable((559,513),(851,515),17,w=19,idle=not ready)
 cable((988,414),(1308,449),32)
 for j in range(-4,5):
  a=j*.112
  dot(988-170*cos(a),414+170*sin(a),4,'#b77b47')
 socket(851,313,t<unplug or t>=replug);socket(851,515,ready)
 turn=ease((t-latched+24)/24)-ease((t-restored+24)/24)
 if latched<=t<latched+8:turn+=.029*sin(pi*(t-latched)/8)
 selector(turn)
 cam(509,399,148,usb)
 laptop(508,598,164,who if ready else None,latched+3)
 label(681,269,'USB webcam',31,green if usb else navy)
 label(707,588,'Laptop camera',31,green if ready else navy)
 pill(1068,276,'broadcastTrack',navy,298,32)
 sender()
 burst(491,299,(t-restored)/19,48,green)
 burst(851,313,(t-unplug)/18,59)
 burst(508,448,(t-latched)/18,60,green)
 device_code(PUSH_LINE,focus='client.push' if t>=cue(5) else None)
def track_slot(change):
 # Two painted slats pass behind one fixed aperture. Keep both lines
 # of TypeScript motionless and use teal exclusively for the media.
 x,y=766,485
 rect(x,y+4,612,131,23,'#86502c')
 rect(x,y,612,131,23,'#e9a449')
 rect(x,y-2,604,123,21,'#ffda86')
 rect(x,y,580,110,13,'#57351f')
 box=(x-285,y-51,x+285,y+51)
 # Each slat is its own piece so neither can paint over the brass lip.
 track=Image.new('RGB',(570,102),'#57351f')
 for j,name in enumerate(('USB webcam track','Laptop camera track')):
  cy=round(111*(j-change))
  if abs(cy)>101:continue
  slat=Image.new('RGB',(570,102),green)
  ink=ImageDraw.Draw(slat)
  ink.line((8,4,562,4),'#59b5a5',4)
  icon=spr('laptop' if j else 'cam',84,0)
  slat.paste(icon,(76-icon.width//2,10),icon)
  ink.text((342,51),name,cream,font=font(32,1),anchor='mm')
  track.paste(slat,(0,cy))
 im.paste(track,box)
 for dx in (-297,297):dot(x+dx,y,5,'#99541e')
def readable():
 marks=device_marks(45,cues['45'])
 take,swap=marks['takeover'],marks['swap']
 heading('Bob keeps watching' if F>=cue(3) else 'Same sender, new track' if F>=cue(1) else 'The broadcast track can change')
 stage(800,664,1480,550,'Alice’s camera swap, replayed' if F<swap else 'One push, one pull')
 puppet('a',216,577,246,5 if cue(1)<=F<swap else 1 if F>=swap else 0,bounce(swap,19),swap)
 path=((988,414),(1308,449),32)
 cable(*path)
 # Follow the new source through to the original, still turning sender.
 packet(*path,(F-swap+16)/21,24)
 sender()
 board(766,416,805,353)
 text(766,311,'camera.broadcastTrack',42,cream,1)
 text(766,375,'Readable<MediaStreamTrack | undefined>',31,'#a0f3df',1,725)
 track_slot(start(take-8,take+10))
 burst(1072,481,(F-take-6)/18,52,gold)
 burst(1221,458,(F-swap)/19,76,green)
 device_code(PUSH_LINE,focus='camera.broadcastTrack' if F<cue(2) else 'client.push')

def preview():
 share=device_marks(14,cues['14'])['share']
 live=F>=share
 who=5 if not live else 2 if share+10<=F<share+14 else 1
 heading('Send the camera track' if live else 'Only the broadcast track can be pushed' if F>=cue(11) else 'Preview before sharing')
 stage(800,664,1480,550,'Alice’s browser')
 puppet('a',247,577,291,who,bounce(share,22),share+14)
 # The preview is a continuous local branch. Only the feed below the
 # monitor changes. It starts with the same black frames seen in 17.
 cable((509,366),(927,362),32)
 if live:cable((512,381),(728,548),22,start(share,share+10))
 cam(509,522,219)
 tv(930,469,240,True,'a',who,wave_at=share+14)
 label(709,287,'Local preview',30)
 label(508,572,'USB webcam',29)
 out=((921,544),(1298,501),27)
 cable(*out,run=False,w=21)
 for j in range(3):
  age=(F-share)%10+j*10
  q=age/30
  signal_bead(lerp(921,1298,q),lerp(544,501,q)+108*q*(1-q),False,F-age<share+10)
 toggle(724,545,1-start(share-6,share+2))
 connected=F>=share+10
 pill(893,545,'Camera' if connected else 'Black frames',green if connected else navy,190,27)
 sender()
 burst(718,545,(F-share)/16,72,green)
 device_code(SHARE if live else PUSH_LINE if F>=cue(11) else
             PREVIEW+'   •   camera.broadcastTrack' if F>=cue(9) else PREVIEW)

def library(i,u):
 f=F
 if i==28:return recap()
 if i in (0,2,3,24,26):return room(i,u)
 if i in (1,25):return publish(i)
 if i in (16,17):return switches(i)
 # Carry the queue through the pause after “waits”. The batch has
 # finished when the next narration turns to each pull’s own state.
 if i==22 or i==23 and f<24:return queue()
 if i in (20,21,23):return batch(i)

 if i in (32,33,55):return code_stage(i)
 if i==14:
  step=sum(f>=v for v in cues["14"][1:])
  if step>=8:return preview()
  heading(['Before Alice shares her camera','Alice grants permission in the browser',
           'Your app chooses when to ask','Request both devices together',
           'Or ask separately','Acquire the camera',
           'The library monitors available cameras','Keep a working video track ready'][step],
          'Camera and microphone access')
  stage(800,660,1290,480,'Alice’s browser')
  puppet('a',394,590,314,5 if step in (1,3,4) else 1 if step>=5 else 0,bounce(cue(step),14))
  for x,device,active in [(837,'Microphone',3<=step<6),(1186,'Camera',step==3 or step>=5)]:
   if x==837 and step>=6:
    laptop(x,520,219,None)
    pill(x,564,'Laptop camera',navy,257,30)
    continue
   if x==837:put('mic',x,520,219)
   else:cam(x,520,210,active)
   pill(x,564,device,green if active else navy,239,30)
   led(x+143,564,13,active)
   if step==3 or step==(4 if x==837 else 5):
    burst(x+143,564,(f-cue(step))/21,42,green)
  device_code([MEDIA,'Camera permission',DEVICES,BOTH,MIC,CAMERA,
               'Laptop camera   •   USB webcam','USB webcam ready'][step])
 if i==15:return fallback()
 if i==45:return readable()
 if i in (18,19):return negotiate(i)
 if i==27:
  heading('Leave the call','Alice’s app')
  board(960,411,1164,494)
  puppet('a',190,626,318,1 if f>=118 else 0,wave_at=121)
  for j,(name,end) in enumerate([('await published.close()',cue(1)),('await media.dispose()',cue(2)),('await client.dispose()',cue(3)-9)]):
   y=318+j*135
   if not j:
    text(474,y-57,'unsubscribe();',36,gold if F<33 else '#a3eee0',1,747,'lm')
   waiting=j>0 and f<cue(j)
   active=not waiting and f<end and (j or F>=33)
   text(474,y,name,38,gold if active else cream,1,747,'lm')
   pill(1325,y-25 if not j else y,'Done' if f>=end else 'Next' if waiting else 'Active',green if f>=end else '#425674' if waiting else red,211)
  if f>116:burst(205,253,(f-116)/21,48)
  text(800,694,'Your app owns the lifetime of the call.',31)

def setup_note(x,y,back):
 # Blue folded stationery for the WebRTC exchange. Yellow perforated
 # tickets are reserved for the app's track metadata.
 x,y=round(x),round(y)
 for delta,col in [(6,'#835536'),(0,navy)]:
  rect(x,y+delta,243,100,13,col)
 rect(x,y,235,92,10,'#bedff0')
 rect(x,y-6,235,79,9,'#e7f6fb')
 d.polygon([(x+87,y-46),(x+117,y-16),(x+87,y-16)],'#88b9d1')
 d.line((x+87,y-46,x+87,y-16,x+117,y-16),'#457492',2)
 text(x,y-9,'Answer' if back else 'Offer',37,navy,1)
 side=-1 if back else 1
 d.line((x-side*76,y+25,x+side*68,y+25),green,6)
 d.polygon([(x+side*78,y+25),(x+side*56,y+14),(x+side*56,y+36)],green)

def negotiate(i):
 local=i==18
 back=not local and F>=cue(2)
 forwarding=not local and F>=cue(1)
 heading('The library creates an offer' if local else 'The library applies the answer' if back else
         'The server helper adds the token' if forwarding else 'Your server checks permissions','Negotiating a push')
 stage(278,662,490,483,'Alice’s browser')
 stage(1322,662,490,483,'Cloudflare')
 put('crane',800,618,410,482)
 puppet('a',193,600,253,5 if local and F>=cue(1) or not local and not back else 1 if F>=226 else 0,wave_at=226)
 machine('push',407,600,222);machine('sfu',1322,611,230)
 label(800,564,'Your server',31,red)
 if not local:put('lock',800,529,61,0,False)
 if local:
  x=399+401*start(80,139)
  code='const offer = await pc.createOffer();' if F<92 else 'await pc.setLocalDescription(offer);'
 else:
  x=800+524*start(90,142)-925*start(cue(2),226)
  code='await pc.setRemoteDescription(answer);' if back else 'return routeRealtimeRequest({ request, appId, token });' if forwarding else 'Can Alice publish in this room?'
 if not local or F>=cue(1):
  # Guide the folded note beneath the lettering on the server arch.
  setup_note(x,316+92*ease((x-416)/150)*ease((1308-x)/172),back)
  if back:burst(396,316,(F-226)/20,111,green)
 device_code(code,focus='token' if forwarding and not back else None)

def batch_crate(x,b,h,count):
 # Slide six numbered dividers behind the lip of the crate. The same
 # crate appears next to the active exchange on the negotiation board.
 box=spr('crate',h,0)
 x=round(x);y=round(b-h)
 put('crate',x,b,h)
 for j in range(count):
  cx=x+round((j-2.5)*h*.167)
  rect(cx,y,h*.163,h*.42,6,navy)
  rect(cx,y,h*.15,h*.39,5,'#d8eff5')
  text(cx,y-h*.095,str(j+1),round(h*.114),navy,1)
 top=round(h*.27)
 front=box.crop((0,top,box.width,h))
 im.paste(front,(round(x-box.width/2),y+top),front)
 text(x,y+h*.59,str(count)+(' pull' if count==1 else ' pulls'),round(h*.117),navy,1)

def pull_slip(j,cx):
 # Gather all six at once. Keep the slips in order as the typesetter
 # narrows the spaces, then seat each tab on its woodblock beat.
 at=batch_arrival(j)
 if F>=at:return
 gather=start(12,39)
 seat=start(at-8,at)
 tx=lerp(413+j*119,cx+(j-2.5)*36,gather)
 ty=lerp(310,276,gather)+81*seat
 w=lerp(110,34,gather)
 rect(tx,ty+4,w,51,8,'#71462e')
 rect(tx,ty,w,51,8,navy)
 rect(tx,ty,w-7,44,6,'#d8eff5')
 text(tx,ty,('pull ' if gather<.21 else '')+str(j+1),26,navy,1)

def capacity(x,y):
 # A two-row brass rack. All 32 positions belong to this one request.
 board(x,y,500,162)
 label(x,y-39,'6 of 32 tracks',32,cream)
 for j in range(32):
  cx=x+(j%16-7.5)*27
  cy=y+5+31*(j//16)
  dot(cx,cy,11,'#ad8854')
  dot(cx,cy,9,'#422f21')
  if j<6:
   dot(cx,cy,9,gold)
   dot(cx-2,cy-3,4,cream)

def batch(i):
 heading({20:'Six cameras at once',21:'Six pulls in one batch',23:'Each pull has its own state'}[i])
 stage(585,664,1100,542,'Bob’s browser')
 if i==20:bob=1 if F<cue(1) else 3 if F<cue(1)+38 else 4
 elif i==21:bob=4 if F<104 else 5 if F<cue(2) else 0
 else:bob=3 if cue(1)<=F<97 else 4 if F>=97 else 0
 puppet('r',207,587,283,bob,bounce(cue(1)) if i==23 else 0)
 if i==21:
  machine('sfu',1395,568,270)
  label(1395,610,'via your server',29,red)
  cx=950+172*start(98,144)
  batch_crate(cx,594,216,sum(F>=batch_arrival(j) for j in range(6)))
  for j in range(6):
   pull_slip(j,cx)
  if F>=cue(1):
   pill(602,370-40*start(cue(2)-10,cue(2)),'One request',green,304,34)
   burst(1124,322,(F-144)/22,57,green)
  if F>=cue(2):
   capacity(602,469)
  if F>=cue(2):
   device_code('Default limit   •   32 tracks per request',focus='32 tracks' if F>=cue(2)+30 else None)
  else:device_code('POST …/tracks/new' if F>=cue(1) else '6 calls to client.pull()')
  return
 machine('pull',1360,561,300)
 label(1360,608,'5 live, 1 retrying' if i==23 and F>=cue(1) else '6 pulls',32)
 for j in range(6):
  if i==20 and F<j*8:continue
  x=484+j%3*222;y=376+j//3*201
  waiting=i==23 and j==4
  fail=waiting and F>=cue(1)
  fall=drop((F-j*8)/13,49) if i==20 else 0
  # The incoming sets advance from the back of the shelf, keeping
  # their aerials clear of the browser label and the preceding row.
  tv(x,y+fall,round(140+fall),i==23 and not waiting,'v',j,fail)
  name='Retrying' if fail else 'Waiting' if waiting else 'Live' if i==23 else 'pull '+str(j+1)
  pill(x,y+23,name,red if fail else green if i==23 and not waiting else navy,160,27)
  if fail:burst(x,y-72,(F-cue(1))/19,92)
 if i==20:device_code(PULL_BATCH,focus='client.pull')
 else:
  device_code(FIFTH_STATE+'   // "Retrying"' if F>=cue(1) else '6 independent pulls',focus='pulls[4]' if F>=cue(1) else None)

def queue():
 heading('One negotiation at a time','Bob’s peer connection')
 board(962,410,1168,518)
 put('clock',218,278,138)
 marks=cues['22']
 offset=0 if I==22 else marks[-1]
 now=F+offset
 switch=screen_turn(marks)
 puppet('r',218,631,330,5 if now>=switch else 3 if now>=marks[1] else 0,bounce(switch-offset))
 for j,(name,begin,end) in enumerate([('Pull six cameras',0,switch),('Push screen video',switch,switch+52)]):
  if j and now<marks[1]:continue
  y=289+215*j
  if j:put('laptop',559,y+85,145,0,False)
  else:batch_crate(559,y+88,139,6)
  text(702,y-19,name,39,cream,2,508,'lm')
  state='Done' if now>=end else 'Queued' if now<begin else 'Active'
  rect(1362,y-19,216,62,19,{'Queued':gold,'Active':'#a3eee0','Done':'#354768'}[state])
  label(1362,y-19,state,32,cream if state=='Done' else navy)
  rect(1081,y+55,755,20,9,'#425674')
  w=min(1,max(0,(now-begin)/(end-begin)))*755
  if w>1:rect(704+w/2,y+55,w,20,9,'#70dcc8' if state=='Done' else gold)
  if state=='Active':gear(round(704+w),y+55,61,148)
 if now>=marks[1]:burst(559,506,(now-marks[1])/17,99,gold)
 label(800,697,'If Cloudflare makes an offer, the library answers it first.',33)
if __name__=='__main__':run()
