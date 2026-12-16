#!/bin/sh
set -eu
for film in "$@"; do
 if [ "$film" = Library ]; then python snippets.py; fi
 python captions.py "$film"
 python workshop.py "$film" proof
 python workshop.py "$film"
 python music.py "$film"
 sh finish.sh "$film"
done
python notes.py
