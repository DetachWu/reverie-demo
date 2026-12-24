export const $=id=>document.getElementById(id);
export const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const state={page:'workbench',blob:null,url:null,name:'',project:null,candidates:[],jobs:[],world:null,worldJob:null,flow:'objects',keys:{},memories:[],community:[],memoryIndex:0,selectedAsset:null,assetSnapshot:null,assetEdits:{},profile:{name:'Your studio'},viewers:new Map(),busy:false};
export async function api(path,options={}){
  const response=await fetch(path,options);
  let data;try{data=await response.json();}catch{throw Error('The server returned an unreadable response.');}
  if(!response.ok){
    let message=typeof data.detail==='string'?data.detail:Array.isArray(data.detail)?data.detail.map(x=>x.msg).join(' '):'Something went wrong. Please try again.';
    throw Error(message);
  }
  return data;
}
export const post=data=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
let toastTimer;
export function toast(message){clearTimeout(toastTimer);$('toast').textContent=message;$('toast').hidden=false;toastTimer=setTimeout(()=>$('toast').hidden=true,6000);}
export function date(value){return value?new Date(value).toLocaleDateString('en-US',{month:'long',day:'numeric',year:'numeric'}):'A memory worth keeping';}
export function closeViewer(name){const v=state.viewers.get(name);v?.dispose();state.viewers.delete(name);}
export async function attachViewer(name,host,loader){
  closeViewer(name);const token=Symbol(name);host._viewerToken=token;
  try{const viewer=await loader();if(host._viewerToken!==token||!host.isConnected||host.closest('dialog')&&!host.closest('dialog').open){viewer.dispose();return null;}state.viewers.set(name,viewer);return viewer;}
  catch(error){if(host._viewerToken===token){host.innerHTML='';const message=document.createElement('div');message.className='viewer-error';message.textContent='This preview could not open. '+error.message;host.append(message);}throw error;}
}
export function invalidateViewer(name,host){host._viewerToken=null;closeViewer(name);}
export const isCourtyard=()=>new URLSearchParams(location.search).get('preset')==='courtyard';
export const draftKey=()=>isCourtyard()?'reverie-courtyard-draft':'reverie-draft';
export function saveDraft(){if(state.project)sessionStorage.setItem(draftKey(),JSON.stringify({project:state.project.id,candidates:state.candidates,jobs:state.jobs,assetSnapshot:state.assetSnapshot,assetEdits:state.assetEdits,worldJob:state.worldJob,world:state.world,name:state.name}));else if(state.world?.kind==='marble')sessionStorage.setItem(draftKey(),JSON.stringify({imported:state.world.world_id||state.world.id}));}
export function dialogClose(id){const d=$(id);if(d.open)d.close();}
export function fileUrl(pid,kind,id,name){return `/api/studio/files/${pid}/${kind}/${id}/${name}`;}
