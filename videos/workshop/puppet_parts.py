"""Hinged cutouts from the existing trimmed felt puppet sheets.

Keep the registration of the eyes, feet and cuffs fixed. The little paws
pivot underneath their knitted sleeves. Positive angles turn left.
"""
from PIL import Image, ImageDraw

def hinge(pic,angle,pivot,outline,overlap):
    if not angle:return pic
    def mask(poly):
        m=Image.new('L',pic.size)
        ImageDraw.Draw(m).polygon(poly,255)
        return m
    # The two templates share a small strip inside the wrist. Put the
    # stationary part on top so the join is hidden under the seam.
    fixed=pic.copy()
    fixed.paste((0,0,0,0),(0,0,*pic.size),mask(outline))
    moving=Image.new('RGBA',pic.size)
    moving.paste(pic,(0,0),mask(overlap))
    moving=moving.rotate(angle,Image.Resampling.BICUBIC,center=pivot)
    return Image.alpha_composite(moving,fixed)

def mount(art):
    # A symmetric bleed keeps the sprite centred when a paw swings out.
    padded={}
    for k in ('a1','b1','v2'):
        src=art[k]
        sheet=Image.new('RGBA',(src.width+96,src.height))
        sheet.paste(src,(48,0))
        padded[k]=sheet
    for j in (1,2,3,4):
        # Rabbit, hedgehog and elephant keep their original poses. Only
        # the Tokyo cat gets an answering wave in the isolation shot.
        art['paw'+str(j)]=hinge(padded['a1'],-7*j,(455,157),
            [(431,105),(501,105),(501,167),(468,167),(431,144)],
            [(431,103),(505,103),(505,177),(470,171),(441,151),(431,135)])
        art['web'+str(j)]=hinge(padded['b1'],7*j,(103,146),
            [(46,61),(125,61),(125,127),(122,153),(83,166),(40,149)],
            [(46,61),(125,61),(125,127),(125,160),(88,172),(40,149)])
        cat=hinge(padded['v2'],6*j,(92,187),
            [(42,122),(111,122),(111,167),(102,183),(78,202),(42,195)],
            [(42,122),(112,122),(112,174),(104,192),(82,209),(42,192)])
        art['purr'+str(j)]=hinge(cat,3*j,(291,371),
            [(288,288),(303,197),(391,197),(391,385),(288,385),(291,328)],
            [(287,286),(301,197),(391,197),(391,385),(286,385),(283,324)])

def wave(key,age):
    # Animate on twos with long holds at the end of each swing.
    poses=(0,1,3,4,4,2,0,0,1,3,3,2,1,0)
    if not 0<=age<len(poses)*2:return key
    n=poses[age//2]
    if n and key in ('a1','b1','v2'):
        return {'a1':'paw','b1':'web','v2':'purr'}[key]+str(n)
    return key
