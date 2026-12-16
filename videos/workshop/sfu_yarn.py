"""Small transparent set pieces for the SFU film, drawn at 3x.

The finished lengths of yarn are static. Only the tips, stitches and
samples need to move on each exposure. Paths are (start, end, sag).
"""
from functools import lru_cache
from math import atan2, cos, sin, degrees, dist, ceil
from PIL import Image, ImageDraw, ImageFilter

VIDEO = ('#073f52','#006c83','#038fa0','#22bbc0','#bcfff5')
AUDIO = ('#7d3a0a','#ba580c','#e99215','#ffbf2f','#fff3ad')
INK = '#142845'
PAPER = '#fff4db'

def point(path,t):
    (x,y),(u,v),sag = path
    return x+(u-x)*t, y+(v-y)*t+4*sag*t*(1-t)

def tangent(path,t):
    (x,y),(u,v),sag = path
    return atan2(v-y+4*sag*(1-2*t),u-x)

def yarn(path,width,audio,q=1):
    # The light falls across the cord rather than along its length,
    # even where the audio turns back or runs vertically down the set.
    (x,y),(u,v),sag=path
    length=dist((x,y),(u,v))
    light=-1 if u>=x else 1
    c=AUDIO if audio else VIDEO
    scale=3
    n=max(2,ceil(length*q/4))
    curve=[point(path,q*j/n) for j in range(n+1)]
    pad=width//2+9
    left=int(min(a for a,b in curve))-pad
    top=int(min(b for a,b in curve))-pad
    w=ceil(max(a for a,b in curve))-left+pad
    h=ceil(max(b for a,b in curve))-top+pad
    tile=Image.new('RGBA',(w*scale,h*scale))
    pen=ImageDraw.Draw(tile)
    def xy(t,offset,along=0):
        xx,yy=point(path,t)
        a=tangent(path,t)
        return (round((xx-left+along*cos(a)-offset*sin(a))*scale),
                round((yy-top+along*sin(a)+offset*cos(a))*scale))
    # Offset contiguous strips give the wool a rounded section. Follow
    # the curve with a second, lighter twist and a narrow rim of light.
    for f,size,color in [(0,width+2,c[0]),(0,width-2,c[1]),
                         (.07,width-5,c[2]),(.16,width-9,c[3])]:
        pen.line([xy(q*j/n,light*f*width) for j in range(n+1)],
                 color,size*scale,joint='curve')
    for i in range(5,round(length*q),11):
        t=i/length
        r=width*.43
        for shift,stroke,color in [(0,5,c[0]),(1.9,3,c[3])]:
            pen.line([xy(t,light*z*r,light*(z*5+2*(1-z*z))+shift)
                      for z in (-1,-.5,0,.5,1)],color,stroke,joint='curve')
        pen.line([xy(t,light*r,light*5+2),xy(t,light*.2*r,light*3+2)],c[4],3)
    tile=tile.resize((w,h),Image.Resampling.LANCZOS)
    shade=Image.new('RGBA',(w,h),'#89512a')
    shade.putalpha(tile.getchannel('A').filter(ImageFilter.GaussianBlur(1.5)).point(lambda a:a*.55))
    result=Image.new('RGBA',(w,h))
    result.paste(shade,(1,4))
    result.alpha_composite(tile)
    return result,left,top

# Do not cache the hundreds of partial lengths during a join or retraction.
spool=lru_cache(64)(yarn)

@lru_cache(256)
def stitch(angle,audio):
    tile=Image.new('RGBA',(60,60))
    pen=ImageDraw.Draw(tile)
    c=AUDIO if audio else VIDEO
    pen.polygon([(5,6),(28,6),(54,30),(28,54),(5,54),(27,30)],c[0])
    pen.polygon([(11,10),(26,10),(47,30),(26,50),(11,50),(32,30)],PAPER)
    return tile.rotate(-angle,Image.Resampling.BICUBIC).resize((20,20),Image.Resampling.LANCZOS)

def lay(im,path,q,audio,moving,width,seconds):
    tile,left,top=(spool if q==1 else yarn)(path,width,audio,q)
    im.paste(tile,(left,top),tile)
    if moving and q==1:
        length=dist(*path[:2])
        count=max(1,round(length/142))
        for j in range(count):
            t=(j+(seconds*91*count/length)%1)/count
            if min(t,1-t)*length<10:continue
            x,y=point(path,t)
            tip=stitch(3*round(degrees(tangent(path,t))/3),audio)
            im.paste(tip,(round(x)-10,round(y)-10),tip)

def medallion(face=None):
    # Use the same crop as Alice's waving pose on the little screens.
    a=Image.new('RGBA',(320,340))
    pen=ImageDraw.Draw(a)
    for r,offset,color in [(156,17,'#9f6e43'),(158,0,INK),(143,0,PAPER),
                           (128,0,'#009aa7' if face else '#ffca4d')]:
        pen.ellipse((160-r,160-r+offset,160+r,160+r+offset),color)
    if face:
        crop=face.crop((170,0,409,239)).resize((211,211),Image.Resampling.LANCZOS)
        mask=Image.new('L',crop.size)
        ImageDraw.Draw(mask).ellipse((0,0,210,210),255)
        crop.putalpha(Image.composite(crop.getchannel('A'),Image.new('L',crop.size),mask))
        a.alpha_composite(crop,(55,55))
    else:
        pen.ellipse((88,168,185,245),INK)
        pen.polygon([(155,202),(155,72),(232,108),(232,148),(185,124),(185,202)],INK)
    pen.arc((20,20,300,300),202,262,'white',8)
    return a
