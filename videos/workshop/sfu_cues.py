"""SFU picture and sound marks, in local frames at 24 fps.

The five seats always run from Bob to the elephant. Each flight marks one
sample of Alice's video. The gap at each machine is the copying beat.
"""
# In the wide view each newly subscribed screen has a click.
FAN_ON = (0, 70, 92, 114, 136)
# Launch, reach SFU, leave SFU, reach screens.
BOB_ONLY = (8, 30, 34, 54)
FAN_WAVE = {4: (142, 180, 190, 218), 61: (54, 90, 98, 144)}
# First camera route and the arrival frames of the four friends.
SUBSCRIBE = 12
FIRST = (40, 72, 98, 128)
JOIN = ((12, 34), (26, 48), (60, 86), (64, 90))
TOKYO = (34, 60)
# Follow one copy across the Atlantic, then three through London.
CROSS = (96, 146, 154, 180)
# Follow a wave all the way from Alice to all five screens.
TREE = (4, 24, 28, 56, 62, 84)
# The board opens on the answer. Snap the brass catches on exposures
# shared by the picture and Foley, then send one portrait to both rows.
def panel_marks(answer, choices, delivery):
    reveal, push, split = (f-f%2 for f in (answer, choices+34, delivery))
    return reveal, push, split-26, split-14, split+4, split+20, split+24, split+42

# A return call and an independent Tokyo branch.
MIC_ON = 22
WEST = (38, 52, 68, 84)
SOUTH = (90, 108, 126)
# Stop listening, reel the spur back to Tokyo, then the trunk to London.
UNSUB = (24, 68, 98, 122)
# The last audible note in the close-up, then a fresh video sample.
LAST_NOTE = (2, 20)
CLOSE_WAVE = (44, 66)
WIDE = 94
# A second note from London still reaches Alice as the Tokyo line reels in.
STILL_AUDIO = (WIDE, 108, 124)
STILL_LIVE = (128, 162)
