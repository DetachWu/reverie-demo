import {$,state,api,post,toast,saveDraft,invalidateViewer,dialogClose,isCourtyard,draftKey} from './shared.js';
import {initWorkflow,showCompletedWorld,resumePolling,rememberSavedAssets,resetWorkflow,begin} from './workflow.js';
import {initLibrary,refreshMemories,showMemories,showCommunity,leaveLibrary} from './library.js';
import {initPointerScene} from './pointer-scene.js';
import {initObjectPicker} from './object-picker.js';
import {initCommunityPublish} from './community-publish.js';

let uploadToken=0;
function leavePreset(){
  const url=new URL(location.href);
  url.searchParams.delete('preset');
  history.replaceState(null,'',url);
}
initWorkflow();initLibrary();initObjectPicker();initCommunityPublish();
document.querySelectorAll('[data-page]').forEach(button=>button.addEventListener('click',()=>navigate(button.dataset.page)));
$('homeButton').onclick=()=>{if(isCourtyard())location.assign('/');else navigate('workbench');};
$('addPhoto').onclick=$('replacePhoto').onclick=()=>$('photoFile').click();
$('newTask').onclick=async()=>{
  if(isCourtyard()&&!state.worldJob){location.assign('/');return;}
  if(!state.world){toast('Wait for your world to finish before starting a new task.');return;}
  ++uploadToken;resetWorkflow();
  document.querySelectorAll('dialog[open]').forEach(dialog=>dialog.close());
  invalidateViewer('world',$('worldViewer'));invalidateViewer('asset',$('assetViewer'));
  if(state.url?.startsWith('blob:'))URL.revokeObjectURL(state.url);
  Object.assign(state,{blob:null,url:null,name:'',project:null,candidates:[],jobs:[],world:null,worldJob:null,flow:'objects',selectedAsset:null,assetSnapshot:null,assetEdits:{},flowError:null});
  sessionStorage.removeItem(draftKey());leavePreset();
  $('photoFile').value='';$('sourcePhoto').removeAttribute('src');$('sourcePhoto').hidden=false;
  $('photoLabel').textContent='';$('worldViewer').replaceChildren();$('assetViewer').replaceChildren();
  $('workbench').classList.remove('has-photo','dragging');$('emptyUpload').hidden=false;$('photoWorkspace').hidden=true;
  $('worldBusy').hidden=true;$('worldViewer').hidden=true;$('worldHint').hidden=true;
  $('generate').hidden=false;$('generate').textContent='Generate';$('replacePhoto').hidden=false;
  $('editWorld').hidden=true;$('downloadWorld').hidden=true;$('newTask').hidden=true;
  await navigate('workbench');$('addPhoto').focus();
};
$('photoFile').onchange=async event=>{const file=event.target.files?.[0];if(file)await loadPhoto(file);event.target.value='';};
document.addEventListener('dragover',event=>{if(event.dataTransfer.types.includes('Files')){event.preventDefault();if(state.page==='workbench')$('workbench').classList.add('dragging');}});
document.addEventListener('dragleave',event=>{if(!event.relatedTarget)$('workbench').classList.remove('dragging');});
document.addEventListener('drop',event=>{if(!event.dataTransfer.files.length)return;event.preventDefault();$('workbench').classList.remove('dragging');if(state.page!=='workbench'){toast('Open Workbench to add a photograph.');return;}loadPhoto(event.dataTransfer.files[0]);});

async function loadPhoto(file){
  const token=++uploadToken;
  if(state.worldJob&&!state.world){toast('Your world is still building. You can return to its assets while it finishes.');return;}
  if(!['image/png','image/jpeg','image/webp'].includes(file.type)){toast('Choose a JPG, PNG or WebP photograph.');return;}
  if(file.size>12*1024*1024){toast('Choose a photograph smaller than 12 MB.');return;}
  const url=URL.createObjectURL(file),image=new Image();image.src=url;
  try{
    await image.decode();if(token!==uploadToken){URL.revokeObjectURL(url);return;}
    if(Math.min(image.naturalWidth,image.naturalHeight)<32||image.naturalWidth*image.naturalHeight>30000000)throw Error('Use a photograph at least 32 pixels wide and under 30 megapixels.');
    if(state.url?.startsWith('blob:'))URL.revokeObjectURL(state.url);
    invalidateViewer('world',$('worldViewer'));state.blob=file;state.url=url;state.name=file.name;state.project=null;state.candidates=[];state.jobs=[];state.assetSnapshot=null;state.assetEdits={};state.world=null;state.worldJob=null;state.flow='objects';
    leavePreset();sessionStorage.removeItem(draftKey());$('workbench').classList.add('has-photo');$('emptyUpload').hidden=true;$('photoWorkspace').hidden=false;
    $('sourcePhoto').src=url;$('sourcePhoto').hidden=false;$('photoLabel').textContent=file.name;$('worldBusy').hidden=true;$('worldViewer').hidden=true;$('worldHint').hidden=true;
    $('generate').hidden=false;$('generate').textContent='Generate';$('editWorld').hidden=true;$('downloadWorld').hidden=true;$('newTask').hidden=true;$('replacePhoto').hidden=false;
  }catch(e){URL.revokeObjectURL(url);toast(e.message.startsWith('Use a photograph')?e.message:'This image could not be opened. Try another photograph.');}
}

async function navigate(page){
  if(!['workbench','community','memories'].includes(page))return;
  if(state.page==='memories'&&page!=='memories')leaveLibrary();
  state.page=page;for(const id of ['workbench','community','memories'])$(id).hidden=id!==page;
  document.querySelectorAll('nav [data-page]').forEach(button=>{const active=button.dataset.page===page;button.classList.toggle('active',active);if(active)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');});
  if(location.hash!==`#${page}`)history.replaceState(null,'',`#${page}`);
  window.scrollTo({top:0,behavior:'instant'});
  try{if(page==='community')await showCommunity();if(page==='memories'){await refreshMemories();showMemories();}}catch(e){toast(e.message);}
}
window.addEventListener('hashchange',()=>{const page=location.hash.slice(1);if(page!==state.page)navigate(page);});

window.addEventListener('open-memory',async event=>{
  const item=event.detail;if(!item)return;
  if(item.kind==='preset'){location.assign('/?preset=courtyard');return;}
  leavePreset();
  try{
  if(state.url?.startsWith('blob:'))URL.revokeObjectURL(state.url);
  state.url=item.image;state.blob=null;state.name=item.title;state.world=item;state.worldJob=null;
  state.assetSnapshot=null;state.assetEdits={};
  if(item.kind==='marble'){state.project=null;state.candidates=[];state.jobs=[];}
  else{state.project=await api(`/api/photos/${item.photo}`);state.candidates=state.project.candidates.map(c=>({...c,selected:true}));state.jobs=[];}
  if(item.kind==='worlds'){
    state.worldJob=item.id;
    state.jobs=await Promise.all(item.result.objects.map(async object=>({id:object.asset,candidate:object.candidate,...await api(`/api/studio/photos/${item.photo}/assets/${object.asset}`)})));
    const selected=new Set(state.jobs.map(j=>j.candidate));state.candidates.forEach(c=>c.selected=selected.has(c.id));
    rememberSavedAssets();
  }
  navigate('workbench');$('workbench').classList.add('has-photo');$('emptyUpload').hidden=true;$('photoWorkspace').hidden=false;$('sourcePhoto').src=item.image;$('photoLabel').textContent=item.title;saveDraft();await showCompletedWorld(item);
  }catch(e){toast(e.message);}
});

async function refreshKeys(){
  state.keys=await api('/api/studio/keys');
  for(const name of ['openai','atlas','rodin']){$(name+'Key').value='';$(name+'Key').type='text';$(name+'Key').placeholder=state.keys[name].masked||'Add your key';}
  const ready=Object.values(state.keys).every(k=>k.configured);$('keyIndicator').classList.toggle('ready',ready);$('keyIndicator').setAttribute('aria-label',ready?'All providers configured':'Some providers need keys');
}
for(const name of ['openai','atlas','rodin']){
  const field=$(name+'Key');field.addEventListener('focus',()=>{field.type='password';});field.addEventListener('blur',()=>{if(!field.value)field.type='text';});
}
$('keyForm').onsubmit=async event=>{
  event.preventDefault();const button=event.currentTarget.querySelector('button');button.disabled=true;
  try{await api('/api/studio/keys',post(Object.fromEntries(new FormData(event.currentTarget))));await refreshKeys();$('keyStatus').textContent='Connections saved for this private session. Sign out to clear your keys.';}
  catch(e){$('keyStatus').textContent=e.message;}finally{button.disabled=false;}
};

function renderProfile(){const name=state.profile.name;$('accountName').textContent=name;$('avatarLetter').textContent=$('accountInitial').textContent=name.charAt(0).toUpperCase();$('profileName').value=name;}
$('settingsButton').onclick=()=>{$('accountPanel').hidePopover();renderProfile();$('settingsDialog').showModal();};
$('profileForm').onsubmit=async event=>{event.preventDefault();try{state.profile=await api('/api/studio/profile',post({name:$('profileName').value}));renderProfile();localStorage.setItem('reverie-reduce-motion',String($('reduceMotion').checked));document.documentElement.classList.toggle('reduce-motion',$('reduceMotion').checked);dialogClose('settingsDialog');toast('Your studio settings are saved.');}catch(e){toast(e.message);}};
$('signOut').onclick=async()=>{try{await api('/api/studio/keys',{method:'DELETE'});await refreshKeys();}catch(e){toast('Could not clear keys. Please try signing out again.');return;}$('accountPanel').hidePopover();sessionStorage.setItem('reverie-locked','true');$('signedOut').hidden=false;$('returnStudio').focus();};
$('returnStudio').onclick=()=>{sessionStorage.removeItem('reverie-locked');$('signedOut').hidden=true;$('accountButton').focus();};
document.querySelectorAll('[data-close]').forEach(button=>button.onclick=()=>dialogClose(button.dataset.close));
document.querySelectorAll('dialog').forEach(dialog=>dialog.addEventListener('click',event=>{if(event.target!==dialog)return;const r=dialog.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)dialog.close();}));
const reduced=localStorage.getItem('reverie-reduce-motion')==='true';$('reduceMotion').checked=reduced;document.documentElement.classList.toggle('reduce-motion',reduced);
initPointerScene();
$('signedOut').hidden=sessionStorage.getItem('reverie-locked')!=='true';

async function restoreDraft(){
  try{
    const draft=JSON.parse(sessionStorage.getItem(draftKey())||'null');if(!draft)return;
    if(draft.imported){const item=state.memories.find(m=>m.id===draft.imported);if(!item)return;state.world=item;state.url=item.image;state.name=item.title;$('workbench').classList.add('has-photo');$('emptyUpload').hidden=true;$('photoWorkspace').hidden=false;$('sourcePhoto').src=item.image;$('photoLabel').textContent=item.title;await showCompletedWorld(item);return;}
    state.project=await api(`/api/photos/${draft.project}`);state.url=`/file/${draft.project}/photo.png`;state.name=draft.name||'Your photograph';state.jobs=draft.jobs||[];state.worldJob=draft.worldJob||null;
    state.assetSnapshot=draft.assetSnapshot||null;state.assetEdits=draft.assetEdits||{};$('generate').textContent='Continue editing';state.flow=state.jobs.length?'assets':'objects';
    state.candidates=state.project.candidates.map(c=>({...c,...draft.candidates?.find(d=>d.id===c.id),selected:draft.candidates?.find(d=>d.id===c.id)?.selected??(!state.jobs.length||state.jobs.some(j=>j.candidate===c.id))}));
    $('workbench').classList.add('has-photo');$('emptyUpload').hidden=true;$('photoWorkspace').hidden=false;$('sourcePhoto').src=state.url;$('photoLabel').textContent=state.name;
    if(state.worldJob){const status=await api(`/api/studio/photos/${state.project.id}/worlds/${state.worldJob}`);if(status.state==='ready'){state.world={id:state.worldJob,photo:state.project.id,kind:'worlds',result:status.result,title:status.result.title,description:status.result.description,image:state.url};await showCompletedWorld(state.world);}}
    else if(draft.world){await showCompletedWorld(draft.world);}
    resumePolling();
  }catch(e){sessionStorage.removeItem(draftKey());}
}

async function openCourtyard(){
  if(!state.project){
    const token=uploadToken;
    const {project,jobs,title}=await api('/api/studio/presets/courtyard',post({}));
    if(token!==uploadToken)return;
    const selected=new Set(jobs.map(job=>job.candidate));
    Object.assign(state,{project,jobs,name:title,url:`/file/${project.id}/photo.png`,flow:'assets',
      candidates:project.candidates.map(candidate=>({...candidate,selected:selected.has(candidate.id)}))});
    rememberSavedAssets();
    $('workbench').classList.add('has-photo');$('emptyUpload').hidden=true;$('photoWorkspace').hidden=false;
    $('sourcePhoto').src=state.url;$('photoLabel').textContent=title;
  }
  if(state.world||state.worldJob)return;
  $('generate').textContent='View 3D objects';
  $('newTask').hidden=false;
  if(state.page==='workbench')await begin();
}

try{
  // Establish one visitor session before importing the preset or restoring edits.
  await refreshKeys();
  await Promise.all([api('/api/studio/profile').then(profile=>{state.profile=profile;renderProfile();}),refreshMemories()]);
  await navigate(location.hash.slice(1)||'workbench');
  await restoreDraft();
  if(isCourtyard()&&!state.blob)await openCourtyard();
}
catch(e){toast('The studio could not connect. '+e.message);}
