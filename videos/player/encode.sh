#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p dist
cp index.html player.js hls.js LICENSE.txt dist/

for film in Library SFU; do
 src="$PWD/../workshop/Workshop-4-$film.mp4"
 mkdir -p dist/$film
 (
 cd dist/$film
 ffmpeg -loglevel error -y -i "$src" -frames:v 1 -vf scale=960:540 -q:v 4 poster.jpg
 ffmpeg -loglevel error -y -i "$src" -map 0:s:0 -c:s webvtt en.vtt
 ffmpeg -loglevel error -y -ss 16 -i "$src" -frames:v 1 -vf scale=320:180 -q:v 4 mini.jpg
 ffprobe -v error -show_entries chapter=start_time:chapter_tags=title -of json "$src" > chapters.json
 for item in "360 170 27" "540 380 23" "900 1050 21"; do
 set -- $item
 mkdir -p "$1"
 ffmpeg -loglevel error -y -i "$src" -map 0:v:0 -map 0:a:0 -vf scale=-2:$1:flags=lanczos -c:v libx264 -preset veryfast -crf "$3" -maxrate "${2}k" -bufsize "$((2*$2))k" -profile:v high -level:v 4.0 -g 96 -keyint_min 96 -sc_threshold 0 -pix_fmt yuv420p -c:a aac -ac 2 -b:a 56k -ar 48000 -f hls -hls_time 4 -hls_segment_type fmp4 -hls_flags independent_segments -hls_playlist_type vod -hls_segment_filename "$1/%03d.m4s" "$1/index.m3u8"
 echo "$film $1"; du -sh "$1"
 done
 )
done
python3 master.py
