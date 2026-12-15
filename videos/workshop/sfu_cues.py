"""SFU picture and sound marks, in local frames at 24 fps.

The five seats always run from Bob to the elephant. Each flight marks one
sample of Alice's video. The gap at each machine is the copying beat.
"""
# In the wide view each newly subscribed screen has a click.
FAN_ON = (0, 72, 92, 112, 132)
# Launch, reach SFU, leave SFU, reach screens.
BOB_ONLY = (8, 34, 38, 60)
FAN_WAVE = {4: (134, 158, 166, 198), 61: (34, 60, 68, 104)}
# First camera route and the arrival frames of the four friends.
SUBSCRIBE = 12
FIRST = (28, 54, 88, 114)
JOIN = ((10, 30), (24, 44), (64, 82), (70, 94))
TOKYO = (34, 64)
# Follow one copy across the Atlantic, then three through London.
CROSS = (76, 116, 122, 148)
# Follow a wave all the way from Alice to all five screens.
TREE = (4, 22, 26, 54, 58, 84)
# A return call and an independent Tokyo branch.
MIC_ON = 28
WEST = (38, 56, 80, 96)
SOUTH = (98, 118, 136)
# Stop listening, reel the spur back to Tokyo, then the trunk to London.
UNSUB = (34, 64, 86, 118)
# The last audible note in the close-up, then a fresh video sample.
LAST_NOTE = (4, 24)
CLOSE_WAVE = (44, 66)
WIDE = 82
# A second note from London still reaches Alice as the Tokyo line reels in.
STILL_AUDIO = (WIDE, 104, 120)
STILL_LIVE = (122, 150)
