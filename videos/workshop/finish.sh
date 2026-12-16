#!/bin/sh
set -eu
for f in "$@"; do
 case "$f" in
  Library) title="Push & Pull · effect-cloudflare-webrtc" ;;
  SFU) title="Five viewers. Five uploads? · Cloudflare Realtime SFU" ;;
 esac
 samples=$(ffprobe -v error -select_streams a:0 -show_entries stream=duration_ts -of csv=p=0 "$f-mix.wav")
 duration=$(ffprobe -v error -select_streams v:0 -show_entries stream=duration -of csv=p=0 "$f-picture.mp4")
 # The 24 kHz mix has exactly 1,000 samples per frame. Retain that time
 # base for the movie edit list, including a final single-frame exposure.
 ffmpeg -hide_banner -loglevel error -y \
  -i "$f-picture.mp4" -i "$f-mix.wav" -i "$f.srt" -i "$f-chapters.txt" \
  -map_chapters 3 -map 0:v -map 1:a -map 2:s -c:v copy -c:a aac -b:a 192k \
  -af "loudnorm=I=-16:TP=-1.5:LRA=9,aresample=48000,atrim=end_sample=$((samples * 2)),asetpts=N/SR/TB" \
  -t "$duration" -ar 48000 -c:s mov_text -disposition:s:0 0 \
  -metadata title="$title" -metadata album="The Little Signal Workshop" \
  -metadata:s:a:0 language=eng -metadata:s:a:0 handler_name="English narration and score" \
  -metadata:s:s:0 language=eng -metadata:s:s:0 handler_name="English subtitles" \
  -video_track_timescale 24000 -movie_timescale 24000 -movflags +faststart "Workshop-4-$f.mp4"
done
