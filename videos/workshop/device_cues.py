"""Local frame marks shared by the workshop props and the Foley track.

The phrase boundaries include lead-in and breath. Offsets below land on
individual words in the current Library takes. Picture is exposed on twos.
"""
FLIGHT = 14  # The illustrated journey across three stretches of yarn.

def device_marks(i, marks):
    if i == 14:
        return dict(both=marks[1], mic=marks[3], camera=marks[4], share=marks[7])
    if i == 15:
        return dict(unplug=marks[2]+13, laptop=marks[2]+55)
    if i == 45:
        return dict(takeover=marks[4]+29, swap=marks[4]+65)
    if i == 16:
        unmute=marks[5]+55
        return dict(mute=marks[1]-14, warning=marks[4]+19,
                    unmute=unmute, hello=unmute+FLIGHT)
    if i == 17:
        return dict(release=marks[1]-28, dark=marks[1]+44,
                    resume=marks[3]+27, lit=marks[3]+57)

def video_marks(i, marks):
    """Frames at Alice, Cloudflare and Bob for the illustrated video bead."""
    if i == 3:
        return marks[1]-8, marks[1]+8, marks[1]+26
    if i == 26:
        return marks[1]+9, marks[1]+31, marks[1]+55
    raise ValueError(i)

def screen_turn(marks):
    return marks[2]+41  # Let "waits" land before the screen share starts.

def batch_arrival(j):
    return 36+j*6

# The opening previews two details that return in scenes 15 and 24.
UNPLUG=56
OPEN_LOSS=116

def recovery_marks(marks):
    """Compress the seven-second grace period, then use real backoff gaps."""
    lost=marks[1]
    grace=tuple(lost+9+10*j for j in range(7))
    begin=marks[2]+13
    attempts=(begin,begin+6,begin+18,begin+42)
    return lost,grace,attempts
