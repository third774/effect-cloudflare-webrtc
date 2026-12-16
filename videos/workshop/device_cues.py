"""Local frame marks shared by the workshop props and the Foley track.

The phrase boundaries include lead-in and breath. Offsets below land on
individual words in the current Library takes. Picture is exposed on twos.
"""
FLIGHT = 14  # The illustrated journey across three stretches of yarn.

def device_marks(i, marks):
    if i == 14:
        return dict(both=marks[3], mic=marks[4], camera=marks[5], share=marks[-1]-31)
    if i == 15:
        return dict(unplug=marks[2]-17, laptop=marks[2]+27,
                    replug=marks[4]-12, restored=marks[4]+16)
    if i == 45:
        return dict(takeover=marks[2], swap=marks[2]+22)
    if i == 16:
        unmute=marks[5]+58
        return dict(mute=marks[1]-17, warning=marks[4]+21,
                    unmute=unmute, hello=unmute+FLIGHT)
    if i == 17:
        return dict(release=marks[1]+9, dark=marks[2]+15,
                    resume=marks[6]+12, lit=marks[7]+14)

def video_marks(i, marks):
    """Frames at Alice, Cloudflare and Bob for the illustrated video bead."""
    if i == 3:
        return marks[1]+9, marks[1]+33, marks[1]+49
    if i == 26:
        return marks[1]+18, marks[1]+39, marks[1]+67
    raise ValueError(i)

def screen_turn(marks):
    return marks[2]+36  # Let "waits" land before the screen share starts.

def batch_arrival(j):
    return 50+j*6

# The opening previews two details that return in scenes 15 and 24.
def opening_marks(marks):
    return marks[3]+31, marks[4]+8

def recovery_marks(marks):
    """Compress the seven-second grace period, then use real backoff gaps."""
    lost=marks[1]-28
    grace=tuple(marks[1]+9+10*j for j in range(7))
    begin=marks[2]+36
    attempts=(begin,begin+6,begin+18,begin+42)
    return lost,grace,attempts
