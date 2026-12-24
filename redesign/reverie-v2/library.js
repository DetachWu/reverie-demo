import {$,state,api,post,toast,escape as h,date,attachViewer,invalidateViewer,dialogClose} from './shared.js';
import {openWorld} from './viewer.js';

let memoryTimer,communityTimer,wheelLast=0,selectedCommunity=null,selectedDownload=null;
const courtyard={id:'courtyard',kind:'preset',title:'Osmanthus Courtyard',image:'/sample/courtyard',
  category:'Examples',author:'Reverie',description:'桂树院落 · Inspect the tree and worn basketball in 3D, download each model, or return to the original photograph.'};
export function initLibrary(){
  $('communityBack').onclick=$('communityClose').onclick=()=>dialogClose('communityDialog');
  $('communityDialog').addEventListener('close',()=>{clearTimeout(communityTimer);invalidateViewer('community',$('communityViewer'));});
  $('memoryWheel').addEventListener('wheel',event=>{event.preventDefault();if(Date.now()-wheelLast<350)return;wheelLast=Date.now();moveMemory(Math.sign(event.deltaY||event.deltaX));},{passive:false});
  $('memoryWheel').addEventListener('keydown',event=>{if(['ArrowDown','ArrowRight','ArrowUp','ArrowLeft'].includes(event.key)){event.preventDefault();moveMemory(['ArrowDown','ArrowRight'].includes(event.key)?1:-1);}});
  let touchY=null;$('memoryWheel').addEventListener('touchstart',e=>touchY=e.touches[0].clientY,{passive:true});
  $('memoryWheel').addEventListener('touchend',e=>{if(touchY!==null){const delta=touchY-e.changedTouches[0].clientY;if(Math.abs(delta)>20)moveMemory(Math.sign(delta));touchY=null;}});
  $('openMemory').onclick=()=>window.dispatchEvent(new CustomEvent('open-memory',{detail:state.memories[state.memoryIndex]}));
  $('memoryDownload').onclick=()=>openDownload(state.memories[state.memoryIndex]);
  $('downloadWorld').onclick=()=>openDownload(state.world);
  $('downloadOriginal').onclick=downloadOriginal;
  $('downloadUnity').onclick=downloadUnity;
  window.addEventListener('memories-updated',()=>refreshMemories().catch(e=>toast(e.message)));
  window.addEventListener('community-posted',()=>showCommunity().catch(e=>toast(e.message)));
}

export async function refreshMemories(){
  state.memories=await api('/api/studio/memories');
  const firstReference=state.memories.findIndex(m=>m.kind==='marble');
  state.memories.splice(firstReference<0?state.memories.length:firstReference,0,courtyard);
  state.memoryIndex=Math.min(state.memoryIndex,Math.max(0,state.memories.length-1));
  if(state.page==='memories')showMemories();
}
export function showMemories(){
  $('memoryStage').hidden=!state.memories.length;$('memoryEmpty').hidden=!!state.memories.length;
  if(!state.memories.length)return;
  $('wheelCards').innerHTML=state.memories.map((item,index)=>`<button class="wheel-card" data-index="${index}" aria-label="${h(item.title)}" aria-pressed="false"><img src="${h(item.image)}" alt="${h(item.title)}"></button>`).join('');
  $('wheelCards').querySelectorAll('button').forEach(b=>b.onclick=()=>selectMemory(Number(b.dataset.index)));
  selectMemory(state.memoryIndex);
}
function moveMemory(delta){if(state.memories.length<2)return;selectMemory((state.memoryIndex+delta+state.memories.length)%state.memories.length);}
function selectMemory(index){
  state.memoryIndex=index;const item=state.memories[index];if(!item)return;
  clearTimeout(memoryTimer);invalidateViewer('memory',$('memoryViewer'));$('memoryViewer').hidden=true;$('memoryLoading').hidden=true;
  const mobile=innerWidth<=760;
  $('wheelCards').querySelectorAll('button').forEach((button,i)=>{
    let delta=i-index;if(delta>state.memories.length/2)delta-=state.memories.length;if(delta<-state.memories.length/2)delta+=state.memories.length;
    const angle=delta*.46,x=mobile?delta*146:Math.cos(angle)*470-470+(delta===0?20:0),y=mobile?Math.abs(delta)*12:Math.sin(angle)*470+(delta?Math.sign(delta)*18:0);
    button.style.transform=`translate(${x}px,${y}px) rotate(${delta*(mobile?8:9)}deg) scale(${delta===0?1.06:.9})`;
    button.style.opacity=Math.abs(delta)>2?0:Math.max(.2,1-Math.abs(delta)*.28);
    button.style.pointerEvents=Math.abs(delta)>2?'none':'auto';button.classList.toggle('active',delta===0);button.setAttribute('aria-pressed',delta===0?'true':'false');
  });
  $('memoryPhoto').src=item.image;$('memoryPhoto').alt=item.title;$('memoryPhoto').hidden=false;
  $('memoryDownload').hidden=item.kind==='preset';
  $('memoryTitle').textContent=item.title;$('memoryDescription').textContent=item.kind==='marble'&&item.description.length>240?item.description.slice(0,240).trim()+'…':item.description;$('memoryDate').textContent=date(item.created);
  let source=$('memorySource');if(!source){source=document.createElement('a');source.id='memorySource';source.className='memory-source text-button';source.target='_blank';source.rel='noreferrer';$('memoryDescription').after(source);}source.hidden=item.kind!=='marble';source.textContent=`By ${item.author||''} · Marble`;source.href=item.source||'#';
  $('memoryFocus').style.animation='none';void $('memoryFocus').offsetWidth;$('memoryFocus').style.animation='';
  if(item.kind==='preset'){$('memoryDate').textContent='Example · Two 3D objects';return;}
  memoryTimer=setTimeout(async()=>{
    if(state.page!=='memories'||state.memoryIndex!==index)return;
    $('memoryViewer').hidden=false;$('memoryLoading').hidden=false;
    try{const viewer=await attachViewer('memory',$('memoryViewer'),()=>openWorld($('memoryViewer'),item));if(viewer&&state.page==='memories'&&state.memoryIndex===index){$('memoryLoading').hidden=true;$('memoryPhoto').hidden=true;}}
    catch(e){$('memoryLoading').hidden=true;}
  },1300);
}
export function leaveLibrary(){clearTimeout(memoryTimer);invalidateViewer('memory',$('memoryViewer'));}

export async function showCommunity(){
  if(!state.community.length)state.community=[courtyard,...await api('/api/studio/community')];
  const categories=['All',...new Set(state.community.map(w=>w.category))];
  $('communityFilters').innerHTML=categories.map((category,i)=>`<button data-category="${h(category)}" class="${i===0?'active':''}" aria-pressed="${i===0}">${h(category)}</button>`).join('');
  $('communityFilters').querySelectorAll('button').forEach(button=>button.onclick=()=>{
    $('communityFilters').querySelectorAll('button').forEach(b=>{b.classList.toggle('active',b===button);b.setAttribute('aria-pressed',String(b===button));});renderCommunity(button.dataset.category);
  });renderCommunity('All');
}
function renderCommunity(category){
  const worlds=state.community.filter(w=>category==='All'||w.category===category);
  if(!worlds.length){$('communityGallery').innerHTML='<div class="flow-empty"><h2>A world is still to come.</h2><p>There are no worlds in this collection yet.</p></div>';return;}
  if(worlds.length===1&&worlds[0]===courtyard){
    $('communityGallery').innerHTML=`<a class="world-card sample-card" href="/?preset=courtyard"><img src="${courtyard.image}" alt=""><span class="world-card-info"><strong>${courtyard.title}</strong><span>桂树院落 · Open in workbench →</span></span></a>`;
    return;
  }
  const rows=[worlds.filter((_,i)=>i%2===0),worlds.filter((_,i)=>i%2===1)];
  if(!rows[1].length)rows[1]=[...rows[0]].reverse();
  $('communityGallery').innerHTML=rows.map(row=>{
    let display=[...row];while(display.length<5)display.push(...row);display=[...display,...display];
    return `<div class="gallery-strip">${display.map((w,i)=>`<button class="world-card" data-world="${h(w.id)}" ${i>=display.length/2?'tabindex="-1" aria-hidden="true"':''}><img src="${h(w.image)}" alt="${h(w.title)}" loading="lazy"><span class="world-card-info"><strong>${h(w.title)}</strong><span>${h(w.author)}</span></span></button>`).join('')}</div>`;
  }).join('');
  $('communityGallery').querySelectorAll('[data-world]').forEach(button=>button.onclick=()=>openCommunity(state.community.find(w=>w.id===button.dataset.world)));
}
function openCommunity(item){
  if(item.kind==='preset'){location.assign('/?preset=courtyard');return;}
  selectedCommunity=item;$('communityPhoto').src=item.image;$('communityPhoto').hidden=false;$('communityViewer').hidden=true;$('communityLoading').hidden=true;
  $('communityTitle').textContent=item.title;$('communityDescription').textContent=item.description;$('communityAuthor').textContent=item.author;$('communityInitial').textContent=item.author.slice(0,1);
  $('communityType').textContent=item.kind==='panorama'?'360° environment':'Generated world';$('communityCredit').textContent=item.kind==='marble'?'Original Marble creator':item.license?`${item.license} · Poly Haven`:'Reverie community';
  $('communitySource').href=item.source||'#';$('communitySource').hidden=!item.source;$('communityDialog').showModal();
  clearTimeout(communityTimer);communityTimer=setTimeout(async()=>{
    if(!$('communityDialog').open||selectedCommunity!==item)return;$('communityViewer').hidden=false;$('communityLoading').hidden=false;
    try{const v=await attachViewer('community',$('communityViewer'),()=>openWorld($('communityViewer'),item));if(v){$('communityLoading').hidden=true;$('communityPhoto').hidden=true;}}
    catch(e){$('communityLoading').hidden=true;}
  },1100);
}

export function openDownload(item){if(!item){toast('Finish creating your world first.');return;}selectedDownload=item;$('downloadStatus').textContent='';$('downloadUnity').disabled=false;$('downloadDialog').showModal();}
function saveLink(url,name){const a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();}
async function downloadOriginal(){
  if(!selectedDownload)return;const item=selectedDownload;
  if(item.kind==='marble'){saveLink(`/api/studio/imports/marble/${item.world_id||item.id}/world.zip`,'Marble-World.zip');return;}
  const prefix=item.kind==='legacy'?`/file/${item.photo}/${item.world_id||item.id}/`:`/api/studio/files/${item.photo}/worlds/${item.world_id||item.id}/`;
  saveLink(prefix+'scene.zip','Reverie-World.zip');
}
async function downloadUnity(){
  if(!selectedDownload)return;const item=selectedDownload,button=$('downloadUnity');button.disabled=true;$('downloadStatus').textContent='Preparing meshes, materials and your world…';
  try{
    let url;
    if(item.kind==='marble'){url=(await api(`/api/studio/imports/marble/${item.world_id||item.id}/unity`,post({}))).url;}
    else if(item.kind==='legacy'){url=(await api(`/api/studio/legacy/${item.photo}/${item.world_id||item.id}/unity`,post({}))).url;}
    else{url=(await api(`/api/studio/photos/${item.photo}/worlds/${item.world_id||item.id}/unity`,post({}))).url;}
    saveLink(url,'Reverie-Unity-Project.zip');$('downloadStatus').textContent='Extract the ZIP. In Unity Hub, choose Add project from disk and select the ReverieWorld folder.';
  }catch(e){$('downloadStatus').textContent=e.message;}finally{button.disabled=false;}
}
