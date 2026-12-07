import {createMarbleSurface} from './marble-background.js';

/** Reveal a photographic marble bas-relief with grazing light; retain the independent title tilt. */
export function initPointerScene(){
  const canvas=document.getElementById('marbleSurface'),title=document.querySelector('.hero-heading h1'),heading=title?.parentElement;
  if(!canvas||!title||!heading)return;
  let surface;
  try{surface=createMarbleSurface(canvas);}catch{
    canvas.style.background='linear-gradient(#faf8f2e8,#faf8f2e8),url(/reverie/assets/marble-memory-relief-v1.png) center/cover';
    surface={ready:Promise.resolve(false),webgl:false,resize(){},render(){},dispose(){}};
  }
  canvas.dataset.renderer=surface.webgl?'webgl':'canvas';
  const fine=matchMedia('(hover: hover) and (pointer: fine)'),reduce=matchMedia('(prefers-reduced-motion: reduce)');
  const point={x:-1000,y:-1000,active:0},target={x:-1000,y:-1000,active:0};
  const tilt={x:0,y:0,lift:0};
  const traces=[];
  let previousTrace=null;
  let width=0,height=0,frame=null,disposed=false;
  const enabled=()=>fine.matches&&!reduce.matches&&!document.documentElement.classList.contains('reduce-motion');
  function requestFrame(){if(frame===null&&!disposed&&!document.hidden)frame=requestAnimationFrame(draw);}
  function resize(){
    width=innerWidth;height=innerHeight;
    surface.resize(width,height);requestFrame();
  }
  function leave(){target.active=0;requestFrame();}
  function move(event){
    if(!enabled()||event.pointerType==='touch')return;
    const now=performance.now();
    if(previousTrace&&Math.hypot(event.clientX-previousTrace.x,event.clientY-previousTrace.y)>38&&now-previousTrace.time>45){
      traces.unshift({...previousTrace,time:now});traces.length=Math.min(traces.length,5);previousTrace={x:event.clientX,y:event.clientY,time:now};
    }else if(!previousTrace){previousTrace={x:event.clientX,y:event.clientY,time:now};}
    target.x=event.clientX;target.y=event.clientY;target.active=1;
    if(point.active<.01){point.x=target.x;point.y=target.y;}
    requestFrame();
  }
  function draw(){
    frame=null;
    const motion=enabled();
    if(!motion)target.active=0;
    point.x+=(target.x-point.x)*.16;point.y+=(target.y-point.y)*.16;point.active+=(target.active-point.active)*.14;
    const now=performance.now();
    const visibleTraces=motion?traces.map(trace=>({...trace,strength:Math.exp(-(now-trace.time)/780)})).filter(trace=>trace.strength>.012):[];
    surface.render(point,visibleTraces,!motion);
    let rx=0,ry=0,lift=0;
    const workbench=document.getElementById('workbench');
    if(motion&&point.active>.001&&!workbench.hidden&&!document.querySelector('dialog[open]')){
      // The untransformed parent supplies a stable hit rectangle: tilt cannot feed back into hit testing.
      const box=heading.getBoundingClientRect(),titleHeight=title.offsetHeight;
      const cx=box.left+box.width/2,cy=box.top+titleHeight/2;
      const edgeX=Math.max(0,Math.abs(point.x-cx)-box.width/2),edgeY=Math.max(0,Math.abs(point.y-cy)-titleHeight/2);
      const proximity=Math.pow(Math.max(0,1-Math.hypot(edgeX,edgeY)/150),1.3)*point.active;
      rx=-Math.max(-1,Math.min(1,(point.y-cy)/(titleHeight/2+85)))*7*proximity;
      ry=Math.max(-1,Math.min(1,(point.x-cx)/(box.width/2+85)))*11*proximity;
      lift=-2.5*proximity;
    }
    tilt.x+=(rx-tilt.x)*.14;tilt.y+=(ry-tilt.y)*.14;tilt.lift+=(lift-tilt.lift)*.14;
    title.style.setProperty('--title-rx',tilt.x.toFixed(3)+'deg');
    title.style.setProperty('--title-ry',tilt.y.toFixed(3)+'deg');
    title.style.setProperty('--title-lift',tilt.lift.toFixed(3)+'px');
    title.style.setProperty('--title-shadow-y',Math.abs(tilt.lift*2).toFixed(2)+'px');
    title.style.setProperty('--title-shadow-blur',Math.abs(tilt.lift*5).toFixed(2)+'px');
    const unsettled=Math.abs(target.x-point.x)+Math.abs(target.y-point.y)+Math.abs(target.active-point.active)*100+Math.abs(rx-tilt.x)+Math.abs(ry-tilt.y)+Math.abs(lift-tilt.lift);
    if(unsettled>.03||visibleTraces.length)requestFrame();
  }
  document.addEventListener('pointermove',move,{passive:true});
  document.documentElement.addEventListener('pointerleave',leave);
  window.addEventListener('blur',leave);
  window.addEventListener('resize',resize,{passive:true});
  document.addEventListener('visibilitychange',()=>{if(document.hidden){target.active=0;if(frame!==null)cancelAnimationFrame(frame);frame=null;}else requestFrame();});
  fine.addEventListener('change',leave);reduce.addEventListener('change',leave);
  new MutationObserver(()=>{if(!enabled())leave();else requestFrame();}).observe(document.documentElement,{attributes:true,attributeFilter:['class']});
  document.querySelectorAll('dialog').forEach(dialog=>new MutationObserver(requestFrame).observe(dialog,{attributes:true,attributeFilter:['open']}));
  document.querySelectorAll('nav [data-page]').forEach(button=>button.addEventListener('click',()=>{leave();requestFrame();}));
  window.addEventListener('pagehide',()=>{disposed=true;if(frame!==null)cancelAnimationFrame(frame);});
  window.addEventListener('pageshow',()=>{disposed=false;resize();});
  surface.ready.then(ok=>{canvas.dataset.loaded=String(ok);requestFrame();});
  resize();
}
