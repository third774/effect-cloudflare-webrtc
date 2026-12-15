"""Keep changes to the release example in one place."""
import json,sys,subprocess
from pathlib import Path
s=json.load(open('camera-settings.json'))
assert len(s['narration'])==4
lines=json.load(open('Library-lines.json'))
lines['17']='|'.join(s['narration'])
Path('Library-lines.json').write_text(json.dumps(lines,indent=2,ensure_ascii=False))
subprocess.run([sys.executable,'voice.py','Library'],check=True)
