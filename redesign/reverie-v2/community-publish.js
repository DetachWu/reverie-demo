import {$,state,api,post,toast,escape as h,dialogClose} from './shared.js';

let works=[],selected=null;
const captions=new Map();
export function initCommunityPublish(){
  $('publishWork').onclick=openPublisher;
  $('publishDescription').oninput=()=>{if(selected)captions.set(selected.id,$('publishDescription').value);};
  $('publishForm').onsubmit=async event=>{
    event.preventDefault();if(!selected)return;
    const description=$('publishDescription').value.trim();if(!description){$('publishDescription').reportValidity();return;}
    $('publishSubmit').disabled=true;$('publishStatus').textContent='Sharing your world…';
    try{
      const published=await api('/api/studio/community',post({memory_id:selected.id,description}));
      state.community=[];captions.delete(selected.id);dialogClose('publishDialog');
      window.dispatchEvent(new CustomEvent('community-posted',{detail:published}));toast('Your world is now in Community.');
    }catch(error){$('publishStatus').textContent=error.message;}finally{$('publishSubmit').disabled=false;}
  };
}
async function openPublisher(){
  $('publishStatus').textContent='';$('publishLibrary').innerHTML='<p>Opening your library…</p>';$('publishSubmit').disabled=true;$('publishDialog').showModal();
  try{
    works=await api('/api/studio/memories');
    $('publishLibrary').innerHTML=works.length?works.map(item=>`<button type="button" class="publish-choice" data-id="${h(item.id)}" role="radio" aria-checked="false"><img src="${h(item.image)}" alt="${h(item.title)}"><strong>${h(item.title)}</strong><span>${item.kind==='marble'?'Marble reference':'Your world'}</span></button>`).join(''):'<p>Finish a world in Workbench to share it here.</p>';
    $('publishLibrary').querySelectorAll('button').forEach(button=>button.onclick=()=>selectWork(works.find(item=>item.id===button.dataset.id)));
    if(works.length)selectWork(works.find(item=>item.kind!=='marble')||works[0]);
  }catch(error){$('publishStatus').textContent=error.message;}
}
function selectWork(item){
  selected=item;$('publishPreview').src=item.image;$('publishTitle').textContent=item.title;
  $('publishCredit').textContent=item.kind==='marble'?`Original world by ${item.author} · Marble`:'From your world library';
  $('publishDescription').value=captions.get(item.id)||'';$('publishSubmit').disabled=false;
  $('publishLibrary').querySelectorAll('button').forEach(button=>{const checked=button.dataset.id===item.id;button.classList.toggle('selected',checked);button.setAttribute('aria-checked',String(checked));});
}
