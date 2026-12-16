const $=id=>document.getElementById(id),v=$('v'),play=$('play'),quality=$('quality'),msg=$('msg'),list=$('list')
const films=[...document.querySelectorAll('.film')],keys=['Library','SFU']
let id,folder,hls,chapters=[],pos=0,started=false,generation=0,library
const native=v.canPlayType('application/vnd.apple.mpegurl')
function loadHls(){
 return library ||= new Promise((resolve,reject)=>{
 const s=document.createElement('script');s.src='hls.js';s.onload=resolve;s.onerror=()=>{library=null;reject()};document.head.append(s)})
}
function size(){
 const mb=[{360:'3.8',540:'7',900:'16.3'},{360:'1.5',540:'2.8',900:'6.6'}][id][quality.value]
 $('size').textContent=mb?'About '+mb+' MB for the full film':'Adapts to your connection'
}
function clear(){
 generation++;v.pause();if(hls)hls.destroy();hls=null;v.onerror=v.onloadedmetadata=null;v.removeAttribute('src');v.load()
}
function choose(n){
 clear();started=false;id=n;folder=keys[n];pos=0
 films.forEach((b,j)=>b.setAttribute('aria-current',j===n))
 v.controls=false;play.hidden=false;msg.textContent='';v.poster=folder+'/poster.jpg'
 v.innerHTML='<track kind="captions" label="English" srclang="en" src="'+folder+'/en.vtt">'
 $('name').textContent=n?'One upload, many viewers':'Push & Pull'
 $('desc').textContent=n?'Follow Alice’s camera from Chicago to five viewers across Cloudflare’s network.':'See how effect-cloudflare-webrtc keeps a call going through a webcam swap and a lost connection.'
 size();chapters=[];list.replaceChildren()
 fetch(folder+'/chapters.json').then(r=>r.json()).then(data=>{
 if(n!==id)return
 chapters=data.chapters.map(c=>Number(c.start_time))
 data.chapters.forEach((c,i)=>{
 const b=document.createElement('button'),stamp=document.createElement('span'),t=Math.round(chapters[i])
 stamp.textContent=Math.floor(t/60)+':'+String(t%60).padStart(2,'0')
 b.append(stamp,c.tags.title);b.onclick=()=>{pos=chapters[i];if(started&&v.readyState){v.currentTime=pos;v.play().catch(()=>{})}else start(pos,true);$('screen').scrollIntoView({block:'nearest'})}
 list.append(b)
 });mark()
 }).catch(()=>{if(n===id)list.textContent='Chapters unavailable.'})
}
function mark(){let k=chapters.filter(t=>t<=pos+.03).length-1;[...list.children].forEach((b,i)=>b.setAttribute('aria-current',k===i))}
function fail(){msg.textContent='Connection interrupted. Press play to retry from here.';started=false;play.hidden=false;v.controls=false}
async function start(t,go){
 clear();let gen=generation
 started=true;play.hidden=true;v.controls=true;msg.textContent='Loading…'
 const url=folder+'/'+(quality.value==='auto'?'master.m3u8':quality.value+'/index.m3u8')
 function ready(){if(gen!==generation)return;if(t>0)v.currentTime=t;msg.textContent=''}
 v.onloadedmetadata=ready
 if(native){v.src=url;v.onerror=()=>{if(gen===generation)fail()};v.load()}
 else{
 try{await loadHls();if(gen!==generation)return;if(!Hls.isSupported())throw Error()
 hls=new Hls({startLevel:0,startPosition:t,maxBufferLength:16,maxMaxBufferLength:24,backBufferLength:16,enableWorker:false})
 hls.on(Hls.Events.ERROR,(_,e)=>{if(gen===generation&&e.fatal)fail()})
 hls.loadSource(url);hls.attachMedia(v)
 }catch{if(gen===generation)fail();return}
 }
 if(go)v.play().catch(e=>{if(gen===generation&&e.name==='NotAllowedError')msg.textContent='Press play to begin.'})
}
v.ontimeupdate=()=>{if(started&&v.readyState>0){pos=v.currentTime;mark()}}
v.onplaying=()=>msg.textContent=''
v.onwaiting=()=>{if(started)msg.textContent='Buffering…'}
play.onclick=()=>start(pos,true)
quality.onchange=()=>{size();if(started)start(pos,!v.paused)}
films.forEach((b,i)=>b.onclick=()=>{if(i!==id){location.hash=keys[i];choose(i)}})
function route(){const n=location.hash.toLowerCase()==='#sfu'?1:0;if(n!==id)choose(n)}
window.onhashchange=route;route()
