"""Build the dry tracks from complete Aura-2 scenes. Only --generate uses Workers AI."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile
import wave

import numpy as np

RATE = 24000
FRAME = 1000
CACHE = Path("takes/aura")
MODEL = "@cf/deepgram/aura-2-en"
SPEAKER = "thalia"
# Each take that Whisper mishears costs another request.
TAKES = 4


def read(name):
    return json.loads(Path(name + ".json").read_text())


def request(line):
    text = line.replace("|", " ").replace("WebRTC", "Web R T C").replace("SFU", "S F U")
    # Thalia says "poll" here unless the word is quoted.
    text = text.replace("calls pull", 'calls "pull"').replace("each pull", 'each "pull"')
    # Aura cuts off a final /sh/. Read a guide word after it and cut in the pause.
    guide = " Next." if re.search(r"push[.?]$", text) else ""
    body = json.dumps(dict(text=text + guide, speaker=SPEAKER, encoding="linear16",
                           container="none", sample_rate=RATE), sort_keys=True)
    return body, guide


def take(body, number):
    # Aura gives a different reading each time. Later takes get their own cache entries.
    key = body if number == 1 else f"{body}\ntake {number}"
    return CACHE / (hashlib.sha256(key.encode()).hexdigest() + ".pcm")


def generate_take(body, path):
    CACHE.mkdir(parents=True, exist_ok=True)
    # This official cf version uses /ai/run/<model> for binary responses.
    pcm = subprocess.check_output(["npx", "--yes", "cf@1.0.0-beta.5", "ai", "run",
                                   MODEL, "--body", body])
    if len(pcm) < RATE or len(pcm) % 2 or pcm.startswith(b"RIFF"):
        raise ValueError("Expected raw linear16 audio from cf")
    path.write_bytes(pcm)


def transcribe(path):
    flac = subprocess.check_output(["ffmpeg", "-v", "error", "-f", "s16le", "-ar", str(RATE),
                                    "-ac", "1", "-i", "-", "-ar", "16000", "-f", "flac", "-"],
                                   input=path.read_bytes())
    with tempfile.TemporaryDirectory(dir=CACHE) as directory:
        payload = Path(directory) / "input.json"
        payload.write_text(json.dumps(dict(audio=base64.b64encode(flac).decode(), language="en")))
        result = subprocess.check_output(["cf", "ai", "run", "@cf/openai/whisper-large-v3-turbo",
                                          "--body", "@" + str(payload)])
    words = [w for segment in json.loads(result)["segments"] for w in segment["words"]]
    path.with_suffix(".json").write_text(json.dumps(words))


def recording(line, generate):
    """Return the first take whose Whisper transcript matches the script."""
    body, guide = request(line)
    heard = []
    for number in range(1, TAKES + 1):
        path = take(body, number)
        transcript = path.with_suffix(".json")
        if generate and not path.exists():
            generate_take(body, path)
        if generate and not transcript.exists():
            transcribe(path)
        if not (path.exists() and transcript.exists()):
            break
        words = json.loads(transcript.read_text())
        # Match across differences in capitalization, punctuation and acronym spacing.
        if "".join(letters(w["word"]) for w in words) == letters(line + guide):
            return np.frombuffer(path.read_bytes(), "<i2") / 32768, words, guide
        heard.append(" ".join(w["word"].strip() for w in words))
    if not generate and len(heard) < TAKES:
        raise SystemExit(f"Missing a matching cached take for {line!r}. "
                         "Use --generate to incur Workers AI charges.")
    raise ValueError(f"Review the reading of {line!r}. Whisper heard:\n" + "\n".join(heard))


def letters(text):
    return re.sub("[^a-z0-9]", "", text.lower())


def scene(line, first, last, generate):
    audio, words, guide = recording(line, generate)
    starts = {}
    position = 0
    for word in words:
        starts[position] = word["start"]
        position += len(letters(word["word"]))
    windows = audio[:len(audio) // 240 * 240].reshape(-1, 240)
    level = np.std(windows, axis=1)
    active = np.flatnonzero(level > .003)
    gaps = [(a, b) for a, b in zip(active, active[1:]) if b - a >= 10]

    def boundary(offset, cutting=False):
        # Whisper often places the next word at the start of the pause.
        # Prefer a long nearby pause; otherwise retain its word timestamp.
        target = starts[offset] * 100
        choices = [(a, b) for a, b in gaps if a - 25 <= target <= b + 12]
        if choices:
            a, b = min(choices, key=lambda gap: abs(sum(gap) / 2 - target) - .65 * (gap[1] - gap[0]))
            return int((a + b) * 120)
        if cutting:
            raise ValueError(f"No safe pause before guide word in {line}")
        return round(target * 240)

    if guide:
        audio = audio[:boundary(len(letters(line)), cutting=True)]
    # Retain natural breaths. Allow for short start-up noise before the first word.
    onset = next(i for i in active if i >= 18 or level[i] > .015)
    start = max(0, (onset - 10) * 240)
    audio = audio[start:]
    audio[:120] *= np.linspace(0, 1, 120)
    audio[-120:] *= np.linspace(1, 0, 120)
    # Match the score's reference narration level without clipping peaks.
    audio *= min(.113 / np.percentile(level, 90), .95 / np.max(np.abs(audio)))
    lead = (32 if first else 5) * FRAME
    tail = (35 if last else 8) * FRAME
    size = (lead + len(audio) + tail + FRAME - 1) // FRAME
    marks = [0]
    for bar in re.finditer(r"\|", line):
        sample = boundary(len(letters(line[:bar.start()])))
        marks.append(round((lead + sample - start) / FRAME))
    marks.append(size)
    if min(np.diff(marks)) <= 0:
        raise ValueError(f"Invalid phrase times for {line}: {marks}")
    return np.pad(audio, (lead, size * FRAME - lead - len(audio))), marks


def build(name, generate):
    lines = read(name + "-lines")
    order = read(name + "-order")
    script, cues, audio = [], {}, []
    for key in order:
        line = lines[str(key)]
        samples, marks = scene(line, key == order[0], key == order[-1], generate)
        audio.append(samples)
        script.append([marks[-1], line])
        cues[key] = marks
        print(name, key, marks, flush=True)
    for suffix, data in (("-script", script), ("-cues", cues)):
        Path(name + suffix + ".json").write_text(json.dumps(data, indent=2, ensure_ascii=False))
    with wave.open(name + ".wav", "wb") as out:
        out.setparams((1, 2, RATE, 0, "NONE", "NONE"))
        out.writeframes(np.rint(np.concatenate(audio) * 32768).astype("<i2").tobytes())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--generate", action="store_true",
                        help="Pay for missing Aura audio ($0.03/1k characters) and Whisper timestamps "
                             f"($0.000513/minute) with authenticated cf. Records up to {TAKES} takes "
                             "of a scene until Whisper hears the script. Requires npx and ffmpeg.")
    parser.add_argument("films", nargs="+", choices=["Library", "SFU"])
    args = parser.parse_args()
    for film in args.films:
        build(film, args.generate)
