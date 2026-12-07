const $ = s => document.getElementById(s);
const ctx = $('overlay').getContext('2d');
let project, chosen, activeMask, viewer, drag, brush, stroke, drawing=false, busy=false, maskVersion=0;
const drafts = new Map();
const titles=['从一张照片开始','选出记忆里的物件','走进照片里的场景'];
const leads=['选出一个值得留下的物件，把它和原来的场景一起做成 3D。','检查轮廓，选中你想单独拿起来的那件东西。','拖动旋转，滚轮缩放。移开物件，看看照片中被遮住的位置。'];

function step(n){
  ['upload','select','result'].forEach((id,i)=>$(id).hidden=i!==n);
  $('photoFrame').hidden=n===2; $('viewer').hidden=n!==2;
  $('title').textContent=titles[n]; $('lead').textContent=leads[n];
  document.querySelectorAll('nav span').forEach((s,i)=>s.classList.toggle('current',i===n));
  if(n!==2 && viewer){viewer.close();viewer=null;}
}
function status(message='',working=false){
  $('status').textContent=message; $('status').classList.toggle('busy',working);
}
function block(value) {
  busy=value;
  document.querySelectorAll('aside button,aside input,aside select,aside textarea').forEach(el=>el.disabled=value);
  if(!value) $('generate').disabled=!chosen;
}
async function api(path,opts){
  const r=await fetch(path,opts);
  if(!r.ok){let e;try{e=await r.json();}catch{}throw Error(typeof e?.detail==='string'?e.detail:'操作失败，请重试。');}
  return r.json();
}
function post(data) {return {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)};}
function remember(job=''){
  const url=new URL(location.href); url.search=''; if(project)url.searchParams.set('photo',project.id);
  if(job)url.searchParams.set('job',job); history.replaceState(null,'',url);
}
function fitPhoto(){
  const frame=$('photoFrame'),img=$('photo');
  if(!img.naturalWidth || frame.hidden)return;
  const pad=parseFloat(getComputedStyle(frame).paddingTop)*2;
  const scale=Math.min((frame.clientWidth-pad)/img.naturalWidth,(frame.clientHeight-pad)/img.naturalHeight);
  $('imageWrap').style.width=Math.round(img.naturalWidth*scale)+'px';
  $('imageWrap').style.height=Math.round(img.naturalHeight*scale)+'px';
  img.style.width='100%';img.style.height='100%';
}
new ResizeObserver(fitPhoto).observe($('photoFrame'));$('photo').onload=fitPhoto;
function paint(){
  const c=$('overlay');
  if(!project){ctx.clearRect(0,0,c.width,c.height);return;}
  c.width=project.width;c.height=project.height;
  if(activeMask)ctx.drawImage(activeMask,0,0);
  if(chosen && !drawing){
    const [x,y,w,h]=chosen.box;ctx.lineWidth=Math.max(2,c.width/350);ctx.strokeStyle='#d9ef96';ctx.strokeRect(x,y,w,h);
  }
  if(drag){ctx.strokeStyle='#e5ff9c';ctx.lineWidth=3;ctx.strokeRect(drag.x,drag.y,drag.ex-drag.x,drag.ey-drag.y);}
  if(stroke){ctx.strokeStyle=brush==='add'?'#bcf188aa':'#ee937eaa';ctx.lineWidth=2*brushRadius();
    ctx.lineCap='round';ctx.lineJoin='round';ctx.beginPath();stroke.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));ctx.stroke();}
}
function options(){
  const superseded=new Set(project.candidates.map(c=>c.replaces));
  const items=project.candidates.filter(c=>!superseded.has(c.id));
  $('options').replaceChildren(...items.map(item=>{
    const b=document.createElement('button');b.className='option';b.textContent=item.name;
    b.setAttribute('aria-pressed',String(item.id===chosen?.id));b.onclick=()=>select(item);return b;
  }));
}
async function select(item){
  if(chosen)drafts.set(chosen.id,$('desc').value);
  const version=++maskVersion;
  chosen=item;activeMask=null;drawing=false;drag=null;brush=null;stroke=null;options();paint();
  $('draw').textContent='在照片上重新框选';$('overlay').style.cursor='default';
  $('desc').value=item?(drafts.get(item.id)??item.description):'';
  $('generate').disabled=!item;
  $('caption').textContent=item?'选中物件 · '+item.name:'请框选照片中的一个物件';
  if(!item)return;
  const img=new Image();img.src='/file/'+project.id+'/mask-'+item.id+'.png';
  await img.decode();if(version!==maskVersion)return;
  const off=document.createElement('canvas');off.width=img.width;off.height=img.height;
  const oc=off.getContext('2d');oc.drawImage(img,0,0);
  const d=oc.getImageData(0,0,off.width,off.height);
  for(let i=0;i<d.data.length;i+=4){d.data[i+3]=d.data[i]>.5?62:0;d.data[i]=190;d.data[i+1]=225;d.data[i+2]=108;}
  oc.putImageData(d,0,0);activeMask=off;paint();
}
async function showProject(data){
  project=data;chosen=null;activeMask=null;drafts.clear();step(1);
  $('photo').src='/file/'+data.id+'/photo.png';$('photo').alt='正在制作的照片';
  $('dims').textContent=data.width+' × '+data.height;remember();
  await select(data.candidates[0]??null);
  status(data.candidates.length?'':'没有识别出合适的物件，可以手动框选。');
}
async function upload(file){
  if(busy||!file)return;
  if(file.size>12*1024*1024){status('照片请小于 12 MB。');return;}
  const recognition=$('recognition').value;
  block(true);status(recognition==='openai'?'OpenAI 正在观察照片并推荐物件…':'正在本地识别照片中的物件…',true);
  try{await showProject(await api('/api/photos?recognition='+recognition,{method:'POST',body:file}));}
  catch(e){status(e.message);}finally{block(false);}
}
$('choose').onclick=()=>$('file').click();
$('file').onchange=e=>upload(e.target.files[0]);
$('example').onclick=async()=>{try{await upload(await (await fetch('/sample')).blob());}catch(e){status(e.message);}};
document.querySelectorAll('.reset').forEach(b=>b.onclick=()=>{location.href=location.pathname;});
$('draw').onclick=()=>{drawing=!drawing;drag=null;brush=null;stroke=null;$('overlay').style.cursor=drawing?'crosshair':'default';
  $('draw').textContent=drawing?'取消框选':'在照片上重新框选';status(drawing?'在照片上拖一个矩形，尽量贴近物件轮廓。':'');paint();};
function point(e){const r=$('overlay').getBoundingClientRect();
  return [Math.round(Math.max(0,Math.min(1,(e.clientX-r.left)/r.width))*project.width),
          Math.round(Math.max(0,Math.min(1,(e.clientY-r.top)/r.height))*project.height)];}
function brushRadius(){return Math.max(3,Math.round(Math.min(project.width,project.height)*.025));}
for(const tool of ['add','erase'])$(tool).onclick=()=>{
  if(!chosen)return;
  brush=brush===tool?null:tool;drawing=false;drag=null;stroke=null;
  $('draw').textContent='在照片上重新框选';$('overlay').style.cursor=brush?'crosshair':'default';
  status(brush?(brush==='add'?'在照片上涂过要补入的部分。':'在照片上涂过要排除的部分。'):'');paint();
};
$('overlay').onpointerdown=e=>{
  if(!project||busy)return;
  const [x,y]=point(e);
  if(brush){stroke=[[x,y]];e.target.setPointerCapture(e.pointerId);paint();return;}
  if(!drawing){const hit=project.candidates.filter(o=>{const [a,b,w,h]=o.box;return x>=a&&x<=a+w&&y>=b&&y<=b+h;}).sort((a,b)=>a.box[2]*a.box[3]-b.box[2]*b.box[3])[0];if(hit)select(hit);return;}
  drag={x,y,ex:x,ey:y};e.target.setPointerCapture(e.pointerId);paint();
};
$('overlay').onpointermove=e=>{if(stroke){if(stroke.length<4900)stroke.push(point(e));paint();}else if(drag){[drag.ex,drag.ey]=point(e);paint();}};
$('overlay').onpointercancel=()=>{drag=null;stroke=null;paint();};
$('overlay').onpointerup=async e=>{
  if(stroke){
    const points=stroke.concat([point(e)]),previous=chosen.id,tool=brush,desc=$('desc').value;
    stroke=null;block(true);
    try{project=await api('/api/photos/'+project.id+'/stroke',post({candidate:previous,points,radius:brushRadius(),include:tool==='add'}));
      const next=project.candidates.at(-1);drafts.set(next.id,desc);await select(next);status('轮廓已更新。');}
    catch(err){status(err.message);paint();}finally{block(false);}return;
  }
  if(!drag)return;
  const [x,y]=point(e),box=[Math.min(x,drag.x),Math.min(y,drag.y),Math.abs(x-drag.x),Math.abs(y-drag.y)];
  drag=null;block(true);status('正在提取轮廓…',true);
  try{project=await api('/api/photos/'+project.id+'/box',post({box}));await select(project.candidates.at(-1));status();}
  catch(e){status(e.message);paint();}finally{block(false);}
};
async function modeNote(){
  if($('mode').value==='local'){$('modeNote').textContent='本地重建可见表面，背面近似封闭。描述支持“改成蓝色”等改色指令。';return;}
  try{const c=await api('/api/config');
    if($('mode').value==='atlas_cube'){
      $('modeNote').textContent='Atlas 生成环境，所选物件用可移动的立方体占位。'+(c.atlas?'点击生成将提交 Atlas 付费任务。':'请配置 WLT_API_KEY。');
    }else if($('mode').value==='premium'){
      const missing=[!c.atlas&&'WLT_API_KEY',!c.rodin&&'RODIN_API_KEY'].filter(Boolean);
      $('modeNote').textContent='Atlas 使用原照和去物件背景生成多视角环境。Rodin 使用物件抠图和描述生成模型。'+(missing.length?'等待配置 '+missing.join('、')+'。':'点击生成将提交付费任务。');
    }else $('modeNote').textContent=c.cloud?'将选中物件和环境图发送到 fal 推理并计费。修改的描述会用于物件外观生成。':'此模式需配置 FAL_KEY。照片会发送到 fal，按模型调用计费。';}
  catch(e){status(e.message);}
}
$('mode').onchange=modeNote;modeNote();
async function view(job,info){
  if(viewer){viewer.close();viewer=null;}
  const base='/file/'+project.id+'/'+job+'/';
  const item=project.candidates.find(c=>c.id===info.candidate);
  if(item){
    await select(item);$('desc').value=info.description;drafts.set(item.id,info.description);
    $('mode').value=info.mode;await modeNote();
  }
  step(2);
  $('replacement').hidden=info.mode!=='atlas_cube';
  $('replaceCube').onclick=async()=>{
    if(busy)return;
    block(true);
    try{
      const next=await api('/api/photos/'+project.id+'/'+job+'/replace-cube',{method:'POST'});
      await poll(next.job);
    }catch(e){status(e.message);remember(job);}finally{block(false);}
  };
  $('objectName').textContent=info.name;$('resultDesc').textContent=info.description;
  const premium=Boolean(info.environment), bundle=premium?'scene.zip':'scene.glb';
  const captions={atlas_cube:'Atlas 多视角环境 · 占位立方体',premium:'Atlas 多视角环境 · Rodin 独立物件',local:'本地重建 · 单视角近似',cloud:'云端生成 · 独立网格与全景远景'};
  $('caption').textContent=captions[info.mode];
  $('dims').textContent=premium?'SPZ + GLB':'GLB';$('download').href=base+bundle;
  $('download').download='memory-'+bundle;$('download').textContent=premium?'下载场景包 .zip ↓':'下载完整场景 .glb ↓';
  $('objectDownload').href=base+'object.glb';
  $('showObject').checked=true;$('lift').textContent='移开物件 ↑';
  remember(job);
  status('加载 3D 模型…',true);
  try{const {openViewer}=await import('/static/viewer.js');viewer=await openViewer($('viewer'),base+(premium?'object.glb':'scene.glb'),info);status();}
  catch(e){status('场景已生成，可以下载。预览失败：'+e.message);}
}
async function poll(job){
  remember(job);
  for(;;){
    const s=await api('/api/photos/'+project.id+'/'+job+'/status');
    if(s.state==='ready'){await view(job,s.result);return;}
    if(s.state==='error')throw Error(s.message);
    status(s.message+'…',true);
    await new Promise(r=>setTimeout(r,1000));
  }
}
$('generate').onclick=async()=>{
  if(!chosen||busy)return;
  const description=$('desc').value.trim();if(!description){status('请填写物件描述。');return;}
  block(true);status('正在提交…',true);
  try{const {job}=await api('/api/photos/'+project.id+'/generate',post({candidate:chosen.id,description,mode:$('mode').value}));await poll(job);}
  catch(e){status(e.message);}finally{block(false);}
};
$('front').onclick=()=>viewer?.front();
$('lift').onclick=()=>{if(viewer)$('lift').textContent=viewer.lift()?'放回原处 ↓':'移开物件 ↑';};
$('showObject').onchange=e=>viewer?.visible(e.target.checked);
$('back').onclick=()=>{step(1);remember();$('dims').textContent=project.width+' × '+project.height;
  $('caption').textContent='选中物件 · '+(chosen?.name??'');status();fitPhoto();};
const query=new URLSearchParams(location.search);
if(query.has('photo')){
  block(true);
  try{await showProject(await api('/api/photos/'+encodeURIComponent(query.get('photo'))));
    if(query.get('job'))await poll(query.get('job'));}
  catch(e){status(e.message);}finally{block(false);}
}
