from pathlib import Path
import re,math,subprocess
for film in ['Library','SFU']:
 root=Path('dist')/film
 master=['#EXTM3U','#EXT-X-VERSION:7','#EXT-X-INDEPENDENT-SEGMENTS']
 for h,w in [(360,640),(540,960),(900,1600)]:
  d=root/str(h); index=d/'index.m3u8'
  segments=re.findall(r'#EXTINF:([\d.]+),\n([^\n]+)',index.read_text())
  sizes=[(d/f).stat().st_size*8 for t,f in segments]
  times=[float(t) for t,f in segments]
  peak=math.ceil(max(s/t for s,t in zip(sizes,times) if t>=2)*1.03)
  avg=round(sum(sizes)/sum(times))
  master.extend([f'#EXT-X-STREAM-INF:BANDWIDTH={peak},AVERAGE-BANDWIDTH={avg},RESOLUTION={w}x{h},FRAME-RATE=24.000,CODECS="avc1.640028,mp4a.40.2"',f'{h}/index.m3u8'])
  print(film,h,len(segments),sum(times),peak,avg,flush=True)
  subprocess.run(['ffmpeg','-v','error','-xerror','-i',str(index),'-f','null','-'],check=True)
 (root/'master.m3u8').write_text('\n'.join(master)+'\n')
