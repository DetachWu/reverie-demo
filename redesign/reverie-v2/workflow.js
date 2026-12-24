import {$,state,api,post,toast,escape as h,saveDraft,fileUrl,attachViewer,invalidateViewer,dialogClose} from './shared.js';
import {openAsset,openWorld} from './viewer.js';
import {openObjectPicker} from './object-picker.js';

let polling=null,worldPolling=null,worldPollBusy=false,pollBusy=false;
export function resetWorkflow(){clearInterval(polling);clearInterval(worldPolling);polling=null;worldPolling=null;}
export function initWorkflow(){
  $('generate').onclick=begin;
  $('flowBack').onclick=flowBack;
  $('flowForward').onclick=flowForward;
  $('useSavedAssets').onclick=flowForward;
  $('flowClose').onclick=()=>dialogClose('flowDialog');
  $('flowNext').onclick=next;
  $('assetBack').onclick=$('assetClose').onclick=()=>dialogClose('assetDialog');
  $('assetDialog').addEventListener('close',()=>invalidateViewer('asset',$('assetViewer')));
  $('resetAsset').onclick=()=>state.viewers.get('asset')?.reset?.();
  $('editWorld').onclick=editWorld;
  $('leaveWorld').onclick=()=>{state.flow='assets';renderFlow();$('flowDialog').showModal();};
  window.addEventListener('objects-updated',()=>{saveDraft();if($('flowDialog').open)renderFlow();});
}

export function rememberSavedAssets(){state.assetSnapshot=structuredClone(state.candidates);saveDraft();}
function restoreSavedSelection(){
  if(state.assetSnapshot){state.candidates=state.candidates.map(c=>{const saved=state.assetSnapshot.find(s=>s.id===c.id);return saved?{...c,...structuredClone(saved)}:{...c,selected:false};});}
  else state.candidates.forEach(c=>{const job=state.jobs.find(j=>j.candidate===c.id);c.selected=!!job;if(job?.result){c.description=job.result.description;c.parameters=job.result.parameters;}});
  saveDraft();
}
function flowForward(){
  if(state.flow==='objects'&&state.jobs.length){restoreSavedSelection();state.flow='assets';renderFlow();}
  else if(state.flow==='assets'&&(state.world||state.worldJob)){dialogClose('flowDialog');if(!state.world)showWorldBusy();else if(!state.viewers.has('world')&&$('worldLoading').hidden)showCompletedWorld(state.world);}
}

export async function begin(){
  if(!state.blob&&!state.project){toast('Add a photograph first.');return;}
  if(state.world){editWorld();return;}
  if(state.project){if(!['objects','assets'].includes(state.flow))state.flow=state.jobs.length?'assets':'objects';renderFlow();$('flowDialog').showModal();return;}
  if(!state.keys.openai?.configured){toast('Add your OpenAI key to recognize the objects in this photograph.');$('apiPanel').showPopover();return;}
  state.flow='recognizing';renderFlow();$('flowDialog').showModal();
  try{
    const project=await api('/api/studio/analyze',{method:'POST',headers:{'Content-Type':state.blob.type},body:state.blob});
    state.project=project;state.candidates=project.candidates.map(c=>({...c,selected:true}));state.flow='objects';$('generate').textContent='Continue editing';saveDraft();
    if($('flowDialog').open)renderFlow();
  }catch(error){state.flow='recognition-error';state.flowError=error.message;if($('flowDialog').open)renderFlow();toast(error.message);}
}

export function renderFlow(){
  const f=state.flow;
  $('flowForward').disabled=!(f==='objects'&&state.jobs.length||f==='assets'&&(state.world||state.worldJob));
  $('useSavedAssets').hidden=!(f==='objects'&&state.jobs.length||f==='assets'&&(state.world||state.worldJob));
  $('useSavedAssets').textContent=f==='objects'?'Use saved assets':'Return to saved world';
  $('flowHeading').textContent=f==='assets'?'Your objects, becoming real':f==='recognizing'?'Reading your photograph':'What would you like to keep?';
  $('flowNext').hidden=f==='recognizing'||f==='recognition-error';
  if(f==='recognizing'||f==='recognition-error'||f==='objects'){
    $('flowContent').innerHTML=`<div class="recognition-layout"><div class="recognition-image"><img src="${h(state.url||`/file/${state.project?.id}/photo.png`)}" alt="Your photograph">${f==='recognizing'?'<div class="recognition-loading"><div class="recognition-loader"></div><p>Finding the things worth keeping.</p></div>':''}</div><aside class="object-list">${f==='recognizing'?'<h2>A closer look.</h2><p>OpenAI is finding the individual objects in your photograph.</p>':f==='recognition-error'?`<h2>A pause, for now.</h2><p>${h(state.flowError)}</p><button id="retryRecognition" class="secondary">Try again</button>`:objectsMarkup()}</aside></div>`;
    $('flowNext').textContent=state.jobs.length?'Generate updated assets':'Generate assets';
    $('flowNext').disabled=!state.candidates.some(c=>c.selected&&c.description.trim());
    $('flowStatus').textContent=f==='recognizing'?'Your photo is being sent to OpenAI.':f==='objects'?`${state.candidates.filter(c=>c.selected).length} selected. Add, adjust, or describe your objects.`:'';
    $('retryRecognition')?.addEventListener('click',()=>{dialogClose('flowDialog');begin();});
    document.querySelectorAll('.object-row').forEach(row=>{
      const candidate=state.candidates.find(c=>c.id===Number(row.dataset.candidate));
      row.querySelector('input').onchange=e=>{candidate.selected=e.target.checked;row.classList.toggle('excluded',!candidate.selected);$('flowNext').disabled=!state.candidates.some(c=>c.selected&&c.description.trim());$('flowStatus').textContent=`${state.candidates.filter(c=>c.selected).length} objects selected.`;};
      row.querySelector('textarea').oninput=e=>{candidate.description=e.target.value;$('flowNext').disabled=state.candidates.some(c=>c.selected&&!c.description.trim())||!state.candidates.some(c=>c.selected);saveDraft();};
      row.querySelector('[data-adjust]')?.addEventListener('click',()=>openObjectPicker(candidate));
    });
    $('addObjectButton')?.addEventListener('click',()=>openObjectPicker());
    $('flowContent').querySelectorAll('[data-object-focus]').forEach(button=>button.onclick=()=>openObjectPicker(state.candidates.find(c=>c.id===Number(button.dataset.objectFocus))));
  }else if(f==='assets'){
    renderGallery();$('flowNext').hidden=false;$('flowNext').textContent=state.world?'Build updated world':'Confirm & build world';
    const selected=state.candidates.filter(c=>c.selected);
    $('flowNext').disabled=!selected.length||selected.some(c=>!state.jobs.some(j=>j.candidate===c.id&&j.state==='ready'));
    $('flowStatus').textContent=state.jobs.some(j=>['queued','running'].includes(j.state))?'Rodin is creating your objects. You can return here at any time.':'Open an object to rotate it or refine its generation settings.';
  }
}

function objectsMarkup(){
  return '<div class="object-list-heading"><h2>Keep what matters.</h2><button id="addObjectButton" class="object-add" aria-label="Add another object" title="Add object">+</button></div><p>Choose an object, draw a selection, or add one by description.</p>'+(!state.candidates.length?'<p>No objects were found automatically. Add one to begin.</p>':'')+state.candidates.map(c=>`<div class="object-row ${c.selected?'':'excluded'}" data-candidate="${c.id}"><label for="object-${c.id}">${h(c.name)}<input id="object-${c.id}" type="checkbox" ${c.selected?'checked':''}></label><textarea aria-label="Description of ${h(c.name)}" maxlength="1024">${h(c.description)}</textarea><button type="button" class="text-button adjust-selection" data-adjust="${c.id}">Adjust selection</button></div>`).join('');
}

async function next(){
  if(state.flow==='objects'){
    if(!state.keys.rodin?.configured){toast('Add your Rodin key in API before generating assets.');return;}
    $('flowNext').disabled=true;
    try{
      const objects=state.candidates.filter(c=>c.selected).map(c=>({candidate:c.id,description:c.description,parameters:c.parameters||undefined}));
      const result=await api(`/api/studio/photos/${state.project.id}/assets`,post({objects}));
      state.jobs=result.jobs.map(job=>{const old=state.jobs.find(j=>j.candidate===job.candidate);return old&&old.id!==job.id?{...job,versions:allVersions([old]).map(v=>({...v,versions:[]}))}:old?.id===job.id?{...job,versions:old.versions||[]}:job;});rememberSavedAssets();state.flow='assets';saveDraft();renderFlow();startAssetPolling();
    }catch(error){toast(error.message);$('flowNext').disabled=false;}
  }else if(state.flow==='assets'){
    if(!state.keys.atlas?.configured){toast('Add your Atlas key in API before building this world.');return;}
    $('flowNext').disabled=true;
    try{
      const title=state.name.replace(/\.[^.]+$/,'')||'A memory, returned';
      const description=state.candidates.filter(c=>c.selected).map(c=>c.description).join(' ');
      const assets=state.candidates.filter(c=>c.selected).map(c=>state.jobs.find(j=>j.candidate===c.id&&j.state==='ready').id);
      const result=await api(`/api/studio/photos/${state.project.id}/worlds`,post({assets,title,description}));
      state.worldJob=result.id;state.world=null;saveDraft();dialogClose('flowDialog');showWorldBusy();
      if(result.state==='ready'){await finishWorld(result.result);}else startWorldPolling();
    }catch(error){toast(error.message);$('flowNext').disabled=false;}
  }
}

function flowBack(){
  if(state.flow==='assets'){state.flow='objects';renderFlow();}
  else dialogClose('flowDialog');
}

function renderGallery(){
  $('flowContent').innerHTML=`<div class="asset-gallery"><p class="preset-steps">✓ Photo & selections <span>→</span> ✓ 3D assets <span>→</span> <strong>${state.world?'✓ World ready':'Step 3 · Generate world'}</strong></p><div class="asset-gallery-heading"><div><h2>A little collection of your world.</h2><p>Every object has a life beyond the photograph.</p></div></div><div class="asset-grid">${state.jobs.map(job=>{
    const c=state.candidates.find(c=>c.id===job.candidate),result=job.result;
    const ready=job.state==='ready';
    const photo=fileUrl(state.project.id,'assets',job.id,result?.preview?'preview.jpg':'reference.png');
    return `<article class="asset-card"><button class="asset-card-main" data-asset="${job.id}" ${ready?'':'disabled'}><div class="asset-card-image">${result||job.state==='running'?`<img src="${photo}" alt="${h(c?.name||'Object')} reference" onerror="this.style.visibility='hidden'">`:''}<span class="status-chip ${ready?'ready':''}">${ready?'Ready':job.state==='error'?'Needs attention':job.state==='interrupted'?'Paused':job.state==='queued'?'Queued':'Creating'}</span>${['running','queued'].includes(job.state)?'<span class="spinner"></span>':''}</div><div class="asset-card-text"><strong>${h(c?.name||result?.name||'Object')}</strong><span>${ready?`${Number(result.faces).toLocaleString()} faces · GLB`:'Rodin Gen-2.5'}</span></div></button>${job.versions?.some(v=>v.state==='ready')?`<button class="text-button previous-asset" data-previous="${job.id}">View previous version</button>`:''}${['error','interrupted'].includes(job.state)?`<div class="asset-card-error">${h(job.message)}<button class="text-button" data-retry="${job.id}">Resume task</button></div>`:''}</article>`;
  }).join('')}</div></div>`;
  for(const job of state.jobs.filter(j=>j.state==='ready')){
    const card=$('flowContent').querySelector(`[data-asset="${job.id}"]`).closest('article');
    const download=document.createElement('a');download.className='text-button asset-download';download.textContent='Download GLB';download.href=fileUrl(state.project.id,'assets',job.id,'object.glb');download.download=job.result.name+'.glb';card.append(download);
  }
  $('flowContent').querySelectorAll('[data-asset]').forEach(b=>b.onclick=()=>openAssetDetail(state.jobs.find(j=>j.id===b.dataset.asset)));
  $('flowContent').querySelectorAll('[data-retry]').forEach(b=>b.onclick=()=>retryAsset(state.jobs.find(j=>j.id===b.dataset.retry)));
  $('flowContent').querySelectorAll('[data-previous]').forEach(b=>b.onclick=()=>openAssetDetail(state.jobs.find(j=>j.id===b.dataset.previous).versions.find(v=>v.state==='ready')));
}

function startAssetPolling(){clearInterval(polling);polling=setInterval(pollAssets,3000);pollAssets();}
async function pollAssets(){
  if(pollBusy||!state.project)return;pollBusy=true;
  const projectId=state.project.id;
  try{
    const pending=allVersions(state.jobs).filter(j=>['queued','running'].includes(j.state));
    await Promise.all(pending.map(async job=>{try{Object.assign(job,await api(`/api/studio/photos/${projectId}/assets/${job.id}`));}catch(e){job.message=e.message;}}));
    if(state.project?.id!==projectId)return;
    saveDraft();if($('flowDialog').open&&state.flow==='assets')renderFlow();
    if(!allVersions(state.jobs).some(j=>['queued','running'].includes(j.state)))clearInterval(polling);
  }finally{pollBusy=false;}
}
async function retryAsset(job){
  try{
    const c=state.candidates.find(c=>c.id===job.candidate);
    const result=await api(`/api/studio/photos/${state.project.id}/assets`,post({objects:[{candidate:c.id,description:c.description,parameters:job.result?.parameters||c.parameters||undefined}]}));
    Object.assign(job,result.jobs[0]);renderFlow();startAssetPolling();
  }catch(e){toast(e.message);}
}

function options(values,current){return values.map(v=>`<option value="${v}" ${v===current?'selected':''}>${v.replace('Gen-2.5-','').replaceAll('-',' ')}</option>`).join('');}
function allVersions(jobs){const seen=new Set(),list=[];function visit(job){if(!job||seen.has(job.id))return;seen.add(job.id);list.push(job);(job.versions||[]).forEach(visit);}jobs.forEach(visit);return list;}
async function openAssetDetail(job){
  if(!job||job.state!=='ready')return;
  state.selectedAsset=job;
  const r=job.result,p=r.parameters;
  $('assetDialogTitle').textContent=r.name;
  $('assetSidebar').innerHTML=`<h2>${h(r.name)}</h2><p class="asset-meta">${Number(r.faces).toLocaleString()} faces <span> / </span> ${Number(r.vertices).toLocaleString()} vertices</p><form id="assetParameters"><label>Description<textarea name="description" maxlength="1024" required>${h(r.description)}</textarea></label><label>Target faces<input type="number" name="quality_override" value="${p.quality_override}" min="500" max="2000000" step="500" required></label><div class="parameter-row"><label>Quality<select name="tier">${options(['Gen-2.5-Extreme-Low','Gen-2.5-Low','Gen-2.5-Medium','Gen-2.5-High','Gen-2.5-Extreme-High'],p.tier)}</select></label><label>Topology<select name="mesh_mode">${options(['Raw','Quad'],p.mesh_mode)}</select></label></div><div class="parameter-row"><label>Material<select name="material">${options(['PBR','Shaded','All','Hybrid','None'],p.material)}</select></label><label>Texture<select name="texture_mode">${options(['legacy','extreme-low','low','medium','high','extreme-high'],p.texture_mode)}</select></label></div><label>Seed<input type="number" name="seed" value="${p.seed}" min="0" max="65535" required></label><button class="primary" type="submit">Generate a new version</button><p class="asset-state">Your current version stays safe. Regeneration submits a new Rodin task.</p></form>`;
  $('assetParameters').onsubmit=regenerate;
  const advanced=document.createElement('details'),summary=document.createElement('summary');summary.textContent='More controls';advanced.append(summary);
  const form=$('assetParameters'),rows=form.querySelectorAll('.parameter-row');
  advanced.append(rows[1],form.querySelector('[name="seed"]').closest('label'));form.insertBefore(advanced,form.querySelector('button'));
  const refinement=document.createElement('label');refinement.innerHTML='Describe your changes<textarea name="changes" maxlength="800" placeholder="For example: make the handle wider and give the ceramic a matte finish."></textarea>';
  form.insertBefore(refinement,form.querySelector('label:nth-child(2)'));
  const faces=form.querySelector('[name="quality_override"]').closest('label'),quality=form.querySelector('.parameter-row');summary.after(faces,quality);
  form.querySelector('button').textContent='Regenerate asset';
  const current=state.jobs.find(j=>j.candidate===job.candidate),versions=allVersions([current]).filter(j=>j.state==='ready');
  if(versions.length>1){const label=document.createElement('label');label.innerHTML='Saved version<select id="assetVersion">'+versions.map((v,i)=>`<option value="${v.id}" ${v.id===job.id?'selected':''}>Version ${versions.length-i}${v.id===current.id?' · current':''}</option>`).join('')+'</select>';$('assetSidebar').insertBefore(label,form);$('assetVersion').onchange=e=>openAssetDetail(versions.find(v=>v.id===e.target.value));}
  if(current&&current.id!==job.id){const use=document.createElement('button');use.className='secondary use-version';use.type='button';use.textContent='Use this saved version';use.onclick=()=>{const history=allVersions([current]).filter(v=>v.id!==job.id).map(v=>({...v,versions:[]}));state.jobs=state.jobs.map(j=>j.candidate===job.candidate?{...job,versions:history}:j);const candidate=state.candidates.find(c=>c.id===job.candidate);candidate.description=job.result.description;candidate.parameters=job.result.parameters;rememberSavedAssets();dialogClose('assetDialog');renderFlow();toast('Saved version restored. No new generation was submitted.');};$('assetSidebar').insertBefore(use,form);}
  const draft=state.assetEdits[job.id];if(draft)for(const [key,value] of Object.entries(draft)){const field=form.elements.namedItem(key);if(field)field.value=value;}
  form.addEventListener('input',()=>{state.assetEdits[job.id]=Object.fromEntries(new FormData(form));saveDraft();});
  $('assetViewer').innerHTML='<div class="viewer-loading"><span class="spinner"></span><span>Opening the model</span></div>';
  if(!$('assetDialog').open)$('assetDialog').showModal();
  try{
    const viewer=await attachViewer('asset',$('assetViewer'),()=>openAsset($('assetViewer'),fileUrl(state.project.id,'assets',job.id,'object.glb')));
    if(viewer&&!job.result.preview){
      const blob=await (await fetch(viewer.snapshot())).blob();
      try{await api(`/api/studio/photos/${state.project.id}/assets/${job.id}/preview`,{method:'POST',headers:{'Content-Type':'image/jpeg'},body:blob});job.result.preview=true;saveDraft();if(state.flow==='assets')renderFlow();}catch{}
    }
  }catch(e){toast('The model preview could not open. '+e.message);}
}

async function regenerate(event){
  event.preventDefault();const form=event.currentTarget,button=form.querySelector('button');button.disabled=true;
  try{
    const values=Object.fromEntries(new FormData(form));let description=values.description.trim();const changes=(values.changes||'').trim();delete values.description;delete values.changes;
    if(changes)description+='\n\nRequested refinement: '+changes;
    if(description.length>1024)throw Error('Keep the object description and changes under 1,024 characters in total.');
    values.quality_override=Number(values.quality_override);values.seed=Number(values.seed);
    const old=state.selectedAsset;
    if(JSON.stringify(values)===JSON.stringify(old.result.parameters)&&description===old.result.description)values.seed=(values.seed+1)%65536;
    // Explicitly changing a version with identical settings still requests a new variation.
    if(description===old.result.description&&Object.keys(values).every(k=>values[k]===old.result.parameters[k]))values.seed=(values.seed+1)%65536;
    const result=await api(`/api/studio/photos/${state.project.id}/assets`,post({objects:[{candidate:old.candidate,description,parameters:values}]}));
    const candidate=state.candidates.find(c=>c.id===old.candidate);candidate.description=description;candidate.parameters=values;
    const current=state.jobs.find(j=>j.candidate===old.candidate),nextId=result.jobs[0].id;
    const nextJob={...result.jobs[0],versions:allVersions([current,old]).filter(j=>j.id!==nextId).map(j=>({...j,versions:[]}))};state.jobs=state.jobs.map(j=>j.candidate===old.candidate?nextJob:j);
    rememberSavedAssets();saveDraft();dialogClose('assetDialog');state.flow='assets';renderFlow();startAssetPolling();toast('Your new version is on its way. The original remains saved.');
  }catch(e){toast(e.message);button.disabled=false;}
}

export function showWorldBusy(){
  $('worldBusy').hidden=false;$('worldViewer').hidden=true;$('sourcePhoto').hidden=false;$('generate').hidden=true;$('editWorld').hidden=true;$('downloadWorld').hidden=true;$('newTask').hidden=true;$('replacePhoto').hidden=true;
}
function startWorldPolling(){clearInterval(worldPolling);worldPolling=setInterval(pollWorld,4500);pollWorld();}
async function pollWorld(){
  if(worldPollBusy||!state.project||!state.worldJob)return;worldPollBusy=true;
  try{
    const projectId=state.project.id,worldId=state.worldJob;
    const result=await api(`/api/studio/photos/${projectId}/worlds/${worldId}`);
    if(state.project?.id!==projectId||state.worldJob!==worldId)return;
    $('worldMessage').textContent=result.message||'Your world is taking shape';
    if(result.state==='ready'){clearInterval(worldPolling);await finishWorld(result.result);}
    if(['error','interrupted'].includes(result.state)){
      clearInterval(worldPolling);$('worldMessage').textContent=result.message;toast(result.message);
      $('editWorld').hidden=false;$('editWorld').textContent='Back to assets';
    }
  }catch(e){$('worldMessage').textContent='Connection paused. We will check your saved task again.';}
  finally{worldPollBusy=false;}
}
async function finishWorld(result){
  state.world={id:state.worldJob,photo:state.project.id,kind:'worlds',result,title:result.title,description:result.description,image:`/file/${state.project.id}/photo.png`,created:result.created};saveDraft();
  await showCompletedWorld(state.world);window.dispatchEvent(new Event('memories-updated'));
}
export async function showCompletedWorld(item){
  state.world=item;$('worldBusy').hidden=true;$('worldViewer').hidden=false;$('generate').hidden=true;$('replacePhoto').hidden=true;$('editWorld').hidden=false;$('editWorld').textContent='Edit objects';$('downloadWorld').hidden=false;$('newTask').hidden=false;$('worldHint').hidden=false;
  if(item.kind==='marble')$('editWorld').hidden=true;
  const host=$('worldViewer');
  $('worldHint').hidden=true;
  $('worldLoading').lastElementChild.textContent=item.kind==='preset'?'Opening 3D scene · 85 MB':'Opening your world';
  $('worldLoading').hidden=false;$('sourcePhoto').hidden=false;host.style.visibility='hidden';
  try{
    const viewer=await attachViewer('world',host,()=>openWorld(host,item));
    if(viewer&&state.world===item){host.style.visibility='';$('sourcePhoto').hidden=true;$('worldHint').hidden=false;}
  }catch(e){
    if(state.world===item)toast('The 3D preview could not open. You can still download the world.');
  }finally{if(state.world===item)$('worldLoading').hidden=true;}
}

export async function editWorld(){
  // Opening a saved world is read-only. Create a visitor workspace only for edits.
  if(state.world?.kind==='preset'&&!state.project){
    const item=state.world;
    $('editWorld').disabled=true;
    try{
      const {project,jobs}=await api('/api/studio/presets/courtyard',post({}));
      if(state.world!==item)return;
      const selected=new Set(jobs.map(job=>job.candidate));
      state.project=project;state.jobs=jobs;
      state.candidates=project.candidates.map(c=>({...c,selected:selected.has(c.id)}));
      rememberSavedAssets();
    }catch(e){toast(e.message);return;}
    finally{$('editWorld').disabled=false;}
  }
  if(state.world?.kind==='legacy'){
    const item=state.world;
    try{
      toast('Opening the saved coffee assets. No new generation is being submitted.');
      const adopted=await api(`/api/studio/legacy/${item.photo}/${item.id}/adopt`,post({}));
      state.project=await api(`/api/photos/${item.photo}`);state.jobs=[adopted];
      state.candidates=state.project.candidates.map(c=>({...c,selected:c.id===adopted.candidate,name:c.id===adopted.candidate?adopted.result.name:c.name,description:c.id===adopted.candidate?adopted.result.description:c.description}));
      rememberSavedAssets();
    }catch(e){toast(e.message);return;}
  }
  state.flow=state.jobs.length?'assets':'objects';renderFlow();$('flowDialog').showModal();
}
export function resumePolling(){if(state.jobs.some(j=>['queued','running'].includes(j.state)))startAssetPolling();if(state.worldJob&&!state.world){showWorldBusy();startWorldPolling();}}
