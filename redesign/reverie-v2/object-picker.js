import {$,state,api,post,toast,dialogClose} from './shared.js';

let selection=null,drag=null,editing=null,drawMode=false,busy=false;
const canvas=()=>$('selectionCanvas');
export function initObjectPicker(){
  $('addObjectForm').onsubmit=saveObject;
  $('drawObjectBox').onclick=()=>{drawMode=true;$('selectionImageWrap').classList.add('drawing');$('selectionHint').textContent='Drag around the object in the photograph.';};
  $('autoObjectBox').onclick=()=>{selection=null;drawMode=false;paint();$('selectionImageWrap').classList.remove('drawing');$('selectionHint').textContent='OpenAI will locate the object from your description when you save.';$('clearObjectBox').hidden=true;};
  $('clearObjectBox').onclick=()=>{selection=null;paint();$('clearObjectBox').hidden=true;};
  canvas().addEventListener('pointerdown',event=>{
    if(!drawMode||busy)return;event.preventDefault();const point=photoPoint(event);drag={...point,endX:point.x,endY:point.y};canvas().setPointerCapture(event.pointerId);paint();
  });
  canvas().addEventListener('pointermove',event=>{if(!drag)return;const point=photoPoint(event);drag.endX=point.x;drag.endY=point.y;paint();});
  canvas().addEventListener('pointerup',event=>{
    if(!drag)return;const p=photoPoint(event);drag.endX=p.x;drag.endY=p.y;
    const x=Math.min(drag.x,drag.endX),y=Math.min(drag.y,drag.endY),w=Math.abs(drag.endX-drag.x),h=Math.abs(drag.endY-drag.y);
    selection=w>=6&&h>=6?[x,y,w,h]:null;drag=null;paint();$('clearObjectBox').hidden=!selection;
    $('selectionHint').textContent=selection?'Selection saved. Describe the object and continue.':'Draw a slightly larger box.';
  });
  canvas().addEventListener('pointercancel',()=>{drag=null;paint();});
  new ResizeObserver(fit).observe($('selectionImageWrap'));
}
export function openObjectPicker(candidate=null){
  editing=candidate;selection=candidate?.box?[...candidate.box]:null;drag=null;drawMode=!!candidate;busy=false;
  $('newObjectName').value=candidate?.name||'';$('newObjectDescription').value=candidate?.description||'';
  $('addObjectTitle').textContent=candidate?'Adjust object selection':'Add an object';$('saveObject').textContent=candidate?'Save selection':'Add object';
  $('objectSelectionStatus').textContent='';$('saveObject').disabled=false;$('clearObjectBox').hidden=!selection;
  $('selectionHint').textContent=candidate?'Draw a new box, or let OpenAI locate this object.':'Draw a box, or let OpenAI find the object.';
  $('selectionPhoto').onload=fit;$('selectionPhoto').src=`/file/${state.project.id}/photo.png`;
  $('selectionImageWrap').classList.toggle('drawing',drawMode);$('addObjectDialog').showModal();requestAnimationFrame(fit);
}
function fit(){const image=$('selectionPhoto');if(!image.naturalWidth)return;const stage=$('selectionImageWrap').parentElement;const maxW=Math.max(180,stage.clientWidth-48),maxH=innerWidth<760?260:440,scale=Math.min(maxW/image.naturalWidth,maxH/image.naturalHeight);$('selectionImageWrap').style.width=Math.round(image.naturalWidth*scale)+'px';$('selectionImageWrap').style.height=Math.round(image.naturalHeight*scale)+'px';canvas().width=state.project?.width||image.naturalWidth;canvas().height=state.project?.height||image.naturalHeight;paint();}
function photoPoint(event){const r=canvas().getBoundingClientRect();return {x:Math.round(Math.max(0,Math.min(canvas().width-1,(event.clientX-r.left)/r.width*canvas().width))),y:Math.round(Math.max(0,Math.min(canvas().height-1,(event.clientY-r.top)/r.height*canvas().height)))};}
function paint(){const ctx=canvas().getContext('2d');ctx.clearRect(0,0,canvas().width,canvas().height);const box=drag?[Math.min(drag.x,drag.endX),Math.min(drag.y,drag.endY),Math.abs(drag.endX-drag.x),Math.abs(drag.endY-drag.y)]:selection;if(!box)return;ctx.fillStyle='#fff6db24';ctx.fillRect(...box);ctx.lineWidth=Math.max(2,canvas().width/350);ctx.strokeStyle='#fff6d9';ctx.strokeRect(...box);}
async function saveObject(event){
  event.preventDefault();if(busy)return;
  if(drawMode&&!selection){$('objectSelectionStatus').textContent='Draw a box, or choose Locate with OpenAI.';return;}
  if(!selection&&!state.keys.openai?.configured){$('objectSelectionStatus').textContent='Add your OpenAI key in API, or draw a box manually.';return;}
  const description=$('newObjectDescription').value.trim();if(!description)return;
  busy=true;$('saveObject').disabled=true;$('objectSelectionStatus').textContent=selection?'Separating your selection…':'OpenAI is locating the object…';
  const projectId=state.project.id;
  try{
    const path=`/api/studio/photos/${projectId}/objects${editing?'/'+editing.id:''}`;
    const result=await api(path,{...post({name:$('newObjectName').value.trim(),description,box:selection}),method:editing?'PUT':'POST'});
    if(state.project?.id!==projectId)return;
    const candidate={...result.candidate,selected:true};state.project=result.project;
    state.candidates=editing?state.candidates.map(c=>c.id===candidate.id?candidate:c):[...state.candidates,candidate];
    dialogClose('addObjectDialog');window.dispatchEvent(new CustomEvent('objects-updated',{detail:candidate}));toast(editing?'Object selection updated.':'A new object has been added.');
  }catch(error){$('objectSelectionStatus').textContent=error.message;}finally{busy=false;$('saveObject').disabled=false;}
}
