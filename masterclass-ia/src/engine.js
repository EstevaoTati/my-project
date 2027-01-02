const Q=new URLSearchParams(location.search),VIDEO=window.__VIDEO||Q.has('video'),FORCE=window.__VIEW||Q.get('view');
const stage=document.getElementById('stage'),orb=document.getElementById('orb'),ring=document.getElementById('ring');
const $=s=>document.querySelector(s),CALM=!VIDEO&&matchMedia('(prefers-reduced-motion: reduce)').matches;
let W=1920,H=1080,K=1,mob=false,idx=-1,cur=null,ctx=null,trans=null,enterTl=null;
const MOBILE=()=>mob;
document.body.classList.add(VIDEO?'video':'live');
function fit(){const w=innerWidth,was=mob;let h=innerHeight;mob=FORCE?FORCE==='mobile':h>w;
  if(mob){W=1080;H=Math.max(1800,Math.min(2340,Math.round(1080*h/w)))}else{W=1920;H=1080}
  document.body.classList.toggle('phoneui',mob);if(!VIDEO&&!mob&&w<1200&&h-w*.5625<140)h-=80;K=Math.min(w/W,h/H);stage.style.cssText=`width:${W}px;height:${H}px;transform:translate(${(w-W*K)/2}px,${(h-H*K)/2}px) scale(${K})`;stage.classList.toggle('m',mob);
  if(cur){if(was!==mob)show(idx,0);else{tighten(cur);orbTo(0)}}}
/* garantit qu'aucun contenu ne déborde */
function tighten(el){const i=el.querySelector(':scope>.in');if(!i)return;i.style.zoom='';const s=getComputedStyle(el),src=el.querySelector('.src');const room=H-parseFloat(s.paddingTop)-parseFloat(s.paddingBottom)-(src&&mob?src.offsetHeight*.7:0);if(i.offsetHeight>room)i.style.zoom=Math.max(.7,room/i.offsetHeight)}
function dotPos(el){const d=el.querySelector('.dot');if(!d)return null;const r=d.getBoundingClientRect(),s=stage.getBoundingClientRect();return{x:(r.left+r.width/2-s.left)/K,y:(r.top+r.height/2-s.top)/K,s:r.width/K/40}}
function orbTo(dur,at,tl){const p=cur&&dotPos(cur);if(!p)return;if(!dur){gsap.killTweensOf(orb);gsap.set(orb,{x:p.x,y:p.y,scaleX:p.s,scaleY:p.s});return}
  const ax=gsap.getProperty(orb,'x');
  tl.to(orb,{x:p.x,duration:dur,ease:'power2.inOut'},at).to(orb,{y:p.y,duration:dur,ease:'power4.in'},at).to(orb,{scaleX:p.s*.8,scaleY:p.s*1.25,duration:dur,ease:'power2.in'},at)
    .to(orb,{scaleX:p.s*1.45,scaleY:p.s*.68,duration:.09,ease:'power2.out'},at+dur).to(orb,{scaleX:p.s,scaleY:p.s,duration:.6,ease:'elastic.out(1,.5)'},at+dur+.09)}
function build(i){const s=S[i],el=document.createElement('section');el.className=`s ${s.bg} ${s.cls||''}`;el.setAttribute('aria-label',`Slide ${i+1} sur ${S.length}`);
  el.innerHTML=(s.sec?`<div class="k">${SEC[s.sec]}</div>`:'')+s.h(mob).replace(/ ([:?!;»])/g,'\u00a0$1').replace(/« /g,'«\u00a0');stage.insertBefore(el,ring);return el}
function animate(i,el,at){const s=S[i],tl=gsap.timeline({delay:at}),t0=s.tAt||.12;
  const words=el.querySelectorAll('h1 .wi'),cs=el.querySelectorAll('.c');
  if(words.length)tl.fromTo(words,{yPercent:125,rotation:4},{yPercent:0,rotation:0,duration:.95,stagger:.055,ease:'expo.out',transformOrigin:'0 100%'},t0);
  const land=Math.max(.55,t0+.2+words.length*.045);orbTo(.55,land,tl);
  const late=[...cs].filter(c=>!(c.compareDocumentPosition(el.querySelector('h1')||el)&Node.DOCUMENT_POSITION_FOLLOWING)),early=[...cs].filter(c=>!late.includes(c));
  if(early.length)tl.fromTo(early,{opacity:0,y:30},{opacity:1,y:0,duration:.7,stagger:.1,ease:'power3.out'},.05);
  if(late.length){tl.fromTo(late,{opacity:0,y:54},{opacity:1,y:0,duration:.8,stagger:.1,ease:'power3.out'},t0+.5);tl.fromTo([...late].filter(c=>c.parentNode.classList.contains('grid')),{'--l':0},{'--l':1,duration:.9,stagger:.1,ease:'expo.inOut'},t0+.6)}
  s.enter&&s.enter(tl,el);if(VIDEO&&s.demo)tl.add(()=>s.demo(el));s.on&&s.on(el);
  if(CALM)tl.progress(1);return tl}
function show(i,dir){if(i<0||i>=S.length)return;
  if(trans){trans.progress(1);trans=null}
  const old=cur,oldCtx=ctx,from=idx;idx=i;
  const ox=gsap.getProperty(orb,'x')||W/2,oy=gsap.getProperty(orb,'y')||H/2;
  if(enterTl)enterTl.kill();gsap.killTweensOf(orb);
  const el=build(i);cur=el;tighten(el);
  ctx=gsap.context(()=>{enterTl=animate(i,el,old&&dir&&!CALM?.42:.05)},el);
  const clean=()=>{if(old){old.remove();oldCtx&&oldCtx.kill()}};
  if(!old||!dir||CALM)clean();
  else{const t=gsap.timeline({onComplete(){clean();el.style.clipPath='';trans=null}});trans=t;
    const bloom=S[i].bg!==S[from].bg||S[i].sec!==S[from].sec;
    if(bloom){const R=Math.hypot(Math.max(ox,W-ox),Math.max(oy,H-oy))+20,o={r:0};
      const u=()=>{el.style.clipPath=`circle(${o.r}px at ${ox}px ${oy}px)`;gsap.set(ring,{left:ox-o.r,top:oy-o.r,width:o.r*2,height:o.r*2,opacity:o.r>2&&o.r<R*.98?1:0})};u();
      t.to(orb,{scale:.55*gsap.getProperty(orb,'scaleX'),duration:.16,ease:'power2.out'},0).to(o,{r:R,duration:.85,ease:'power3.inOut',onUpdate:u},.1).to(old.querySelector('.in'),{scale:1.06,duration:.85,ease:'power3.in'},.1)}
    else{t.fromTo(el,{clipPath:dir>0?'inset(0 0 0 100%)':'inset(0 100% 0 0)'},{clipPath:'inset(0 0 0 0%)',duration:.75,ease:'power4.inOut'},0).to(old.querySelector('.in'),{x:-dir*260,duration:.75,ease:'power4.inOut'},0)}}
  gsap.to('#bar i',{scaleX:(i+1)/S.length,duration:.6,ease:'power3.out'});
  gsap.to('#lite',{opacity:S[i].bg==='paper'||el.querySelector('.card')?0:1,duration:old?.5:0});$('#prev').disabled=i===0;$('#next').disabled=i===S.length-1;
  if(!VIDEO)try{history.replaceState(null,'','#'+(i+1))}catch(e){}}
const next=()=>show(idx+1,1),prev=()=>show(idx-1,-1);
$('#next').onclick=next;$('#prev').onclick=prev;
const fs=$('#fs');if(!document.fullscreenEnabled)fs.remove();else fs.onclick=()=>document.fullscreenElement?document.exitFullscreen():document.documentElement.requestFullscreen();
addEventListener('keydown',e=>{if(e.metaKey||e.ctrlKey||e.altKey)return;const k=e.key;
  if(k==='ArrowRight'||k==='PageDown'||k==='ArrowDown'){e.preventDefault();next()}else if(k==='ArrowLeft'||k==='PageUp'||k==='ArrowUp'){e.preventDefault();prev()}
  else if(k===' '&&e.target.tagName!=='BUTTON'){e.preventDefault();next()}else if(k==='Home')show(0,-1);else if(k==='End')show(S.length-1,1);else if(k==='f'||k==='F')fs.isConnected&&fs.click()});
let sx=null,sy=0;addEventListener('touchstart',e=>{sx=e.target.closest('[data-nos]')||e.touches.length>1?null:e.touches[0].clientX;sy=e.touches[0].clientY},{passive:true});
addEventListener('touchend',e=>{if(sx===null)return;const dx=e.changedTouches[0].clientX-sx,dy=e.changedTouches[0].clientY-sy;sx=null;if(Math.abs(dx)>45&&Math.abs(dx)>Math.abs(dy)*1.4)dx<0?next():prev()},{passive:true});
addEventListener('resize',fit);
addEventListener('hashchange',()=>{const n=parseInt(location.hash.slice(1))-1;if(n>=0&&n!==idx)show(n,n>idx?1:-1)});
(async()=>{await document.fonts.load('800 40px Mont');await document.fonts.ready;
  await Promise.all([...new Set((S[0].h(false)+S[1].h(false)).match(/src="[^"]+"/g))].map(s=>{const i=new Image;i.src=s.slice(5,-1);return i.decode().catch(()=>{})}));
  fit();gsap.set(orb,{x:W/2,y:-80});const lite=$('#lite');gsap.to({},{duration:36000,ease:'none',onUpdate(){const t=this.time();gsap.set(lite,{x:gsap.getProperty(orb,'x'),y:gsap.getProperty(orb,'y'),scale:1+.07*Math.sin(t*1.5)});orb.style.setProperty('--b',1+.12*Math.sin(t*2.1))}});
  if(VIDEO){gsap.ticker.remove(gsap.updateRoot);let t=0,at=0;const marks=S.map(s=>{const m=at;at+=s.d;return m});let n=0;
    gsap.updateRoot(0);window.DUR=at;window.tick=x=>{while(n<S.length&&x>=marks[n]-1e-6){show(n,n?1:0);n++}gsap.updateRoot(x)};tick(0)}
  else show(Math.min(S.length,Math.max(1,parseInt(location.hash.slice(1))||1))-1,0);
  window.READY=true})();
