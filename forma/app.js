import {icons} from './vendor/icons.js'
import {initial,size,create,C,materials,library} from './catalog.js'
import {execute,get,clone,round,validate,uid,changes,replay,context} from './engine.js'
import {initView} from './view.js'
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)]
const icon=k=>'<svg class="ic" aria-hidden="true" viewBox="0 0 24 24">'+(icons[k]||icons.Box)+'</svg>'
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
$$('[data-i]').forEach(e=>e.outerHTML=icon(e.dataset.i))
const models={'gpt-4.1-mini':'OpenAI · GPT-4.1 mini','gpt-5.4-mini':'OpenAI · GPT-5.4 mini','gpt-4.1':'OpenAI · GPT-4.1'}
let scene=initial(),selected=null,historyList=[],redoList=[],pending=null,busy=false,view
const rememberedModel=localStorage.getItem('forma-model')
let model=Object.hasOwn(models,rememberedModel)?rememberedModel:'gpt-4.1-mini',apiKey=''
function error(msg){$('#loading').hidden=true;toast(msg)}
let toastTimeout
function toast(msg,time=3400){
 clearTimeout(toastTimeout);$('#toast').textContent=msg;$('#toast').hidden=false
 toastTimeout=setTimeout(()=>$('#toast').hidden=true,time)
}
try{
 view=await initView($('#viewport'),{select:id=>select(id),pose:(id,data)=>direct('调整物件变换',[{op:'pose',id,data}])})
 view.apply(scene,selected);$('#loading').hidden=true
}catch(e){console.error(e);error('3D 视图无法加载，请在启用 WebGL 2 的浏览器中打开。')}
const storage='forma.workspace.v1'
let tool='pick',dialogContext=[],part='',collapsed=new Set(['layout','cabinet']),controller,inspectorFold=false
const sayButton=(cmd,ic,title,cls='')=>'<button class="'+cls+'" data-cmd="'+cmd+'" title="'+title+'" aria-label="'+title+'">'+icon(ic)+'</button>'
function persist(){
 try{localStorage.setItem(storage,JSON.stringify({scene,historyList,redoList}));$('#saved').title='已保存到此浏览器'}
 catch{$('#saved').title='本地存储已满，请导出项目';toast('浏览器存储已满，请导出项目文件')}
}
function loadSession(){
 try{
  const saved=JSON.parse(localStorage.getItem(storage))
  if(saved){scene=validate(saved.scene);historyList=saved.historyList||[];redoList=saved.redoList||[]}
 }catch{toast('上次的场景无法恢复，已载入初始房间')}
}
function sync(refreshTree=true){
 const snap=pending?.scene||scene
 if(!get(snap,selected))selected=null
 view.apply(snap,selected);$('#projectName').textContent=snap.title
 if(refreshTree)renderTree()
 inspect();renderHistory()
 $('#undo').disabled=!historyList.length||!!pending||busy;$('#redo').disabled=!redoList.length||!!pending||busy
 $('#modelLabel').textContent=apiKey?model:'连接 OpenAI'
 $('#count').textContent=snap.list.length
}
function select(id,reveal=true){
 if(pending||busy){if(pending)toast('请先应用或取消预览');return}
 selected=id;part='';inspectorFold=false
 if(id){
   collapsed.delete('root')
   let current=get(scene,id)
   while(current.parent){collapsed.delete(current.parent);current=get(scene,current.parent)}
   collapsed.delete(groupFor(current))
 }
 sync()
 if(reveal)$('#tree .selected')?.scrollIntoView({block:'nearest'})
}
function commit(next,title,sel,origin='manual'){
 const c=changes(scene,next,title,origin)
 if(c.diffs.length){
  historyList.push(c);if(historyList.length>100)historyList.shift()
  redoList=[];scene=next;dialogContext=[];persist()
 }
 selected=sel===undefined?selected:sel;part='';sync()
}
function lockedUI(){
 if(pending||busy){toast(pending?'请先应用或取消预览':'正在分析指令，请稍候');return true}
 return false
}
function direct(title,actions,keep=false){
 if(lockedUI()){sync();return}
 try{const r=execute(scene,actions,view.view());commit(r.scene,title,keep?selected:r.selection);return true}
 catch(e){toast(e.message);sync();return false}
}
function undo(id){
 if(lockedUI())return
 const idx=id?historyList.findIndex(r=>r.id===id):historyList.length-1
 if(idx<0)return
 try{
  const record=historyList[idx]
  scene=replay(scene,record,true);historyList.splice(idx,1);redoList.push({...record,idx})
  part='';persist();sync();toast('已撤销 · '+record.title,1800)
 }catch(e){toast(e.message)}
}
function redo(){
 if(lockedUI()||!redoList.length)return
 try{
  const {idx,...r}=redoList.at(-1)
  scene=replay(scene,r,false);redoList.pop();historyList.splice(idx,0,r);part='';persist();sync();toast('已重做 · '+r.title,1800)
 }catch(e){toast(e.message)}
}
function renderHistory(){
 $('#histCount').textContent=historyList.length
 $('#history').innerHTML=historyList.length?[...historyList].reverse().map(r=>
  '<div class="historyItem" title="'+esc(r.title)+'">'+icon(r.origin==='ai'?'Sparkles':'Pencil')+'<span>'+esc(r.title)+'</span><button title="撤销这次编辑" data-hist="'+r.id+'">'+icon('Undo2')+'</button></div>').join(''):'<div class="empty">暂无编辑记录</div>'
}
$('#history').onclick=e=>{const b=e.target.closest('[data-hist]');if(b)undo(b.dataset.hist)}
$('#undo').onclick=()=>undo();$('#redo').onclick=redo
$('#historyHead').onclick=()=>$('#historyPanel').classList.toggle('fold')
const kindIcons={ottoman:'Box',smallPlant:'Leaf',vase:'Flower2',bed:'Sofa'}
const assetIcon=kind=>kindIcons[kind]||C[kind].icon
function groupFor(o){
 return C[o.kind].fixed?'layout':['sofa','table','chair','cabinet','ottoman','bench','desk','bed','stand','stool'].includes(o.kind)?'furniture':'decor'
}
function renderTree(){
 const tree=$('#tree'),snap=pending?.scene||scene
 const query=$('#query').value.trim().toLowerCase()
 function node(id,name,ic,depth,children,object=null){
  const folded=collapsed.has(id)&&!query, folder=!object
  const match=(!query||name.toLowerCase().includes(query)||object?.kind.toLowerCase().includes(query))
  const concat=children?.join('')||''
  if((!match&&!concat)||(query&&folder&&!concat))return ''
  const on=selected===id,chevron=concat?sayButton('fold',folded?'ChevronRight':'ChevronDown','展开 / 收起','twisty'):'<span class="twisty"></span>'
  return '<div class="node'+(on?' selected':'')+(folder?' folder':'')+(object&&!object.visible?' off':'')+(id==='root'?' root':'')+'" role="treeitem" aria-selected="'+on+'" data-id="'+id+'" style="--depth:'+depth+'">'+chevron+icon(ic)+'<span class="nodeName">'+esc(name)+'</span>'+
   (object?((object.locked?sayButton('lock','Lock','解锁'):'')+sayButton('eye',object.visible?'Eye':'EyeOff',object.visible?'隐藏':'显示','eye')):'')+'</div>'+(folded?'':concat)
 }
 function child(o,depth){return node(o.id,o.name,assetIcon(o.kind),depth,snap.list.filter(c=>c.parent===o.id).map(c=>child(c,depth+1)),o)}
 const groups=[['layout','房间结构'],['furniture','家具'],['decor','灯具与陈设']]
 const groupsHtml=groups.map(([id,name])=>{
  const objs=snap.list.filter(o=>!o.parent&&groupFor(o)===id)
  if(!objs.length)return ''
  return node(id,name,collapsed.has(id)?'Folder':'FolderOpen',1,objs.map(o=>child(o,2)))
 })
 tree.innerHTML=node('root',snap.title+'.glb','FileBox',0,groupsHtml)||'<div class="empty">未找到匹配的物件</div>'
}
$('#tree').onclick=e=>{
 const n=e.target.closest('[data-id]');if(!n)return
 const id=n.dataset.id,o=get(scene,id),cmd=e.target.closest('button')?.dataset.cmd
 if(!o||cmd==='fold'){
  if(collapsed.has(id))collapsed.delete(id);else collapsed.add(id)
  renderTree();return
 }
 if(cmd==='eye')direct((o.visible?'隐藏':'显示')+o.name,[{op:'show',id,visible:!o.visible}],true)
 else if(cmd==='lock')direct('解锁'+o.name,[{op:'lock',id,locked:false}],true)
 else select(id,false)
}
$('#tree').ondblclick=e=>{if(get(scene,e.target.closest('[data-id]')?.dataset.id))view.focus()}
$('#search').onclick=()=>{$('#filter').hidden=false;$('#query').focus()}
$('#cancelSearch').onclick=()=>{$('#filter').hidden=true;$('#query').value='';renderTree()}
$('#query').oninput=renderTree
function opts(entries,val){return Object.entries(entries).map(([k,v])=>'<option value="'+esc(k)+'" '+(k===val?'selected':'')+'>'+esc(v)+'</option>').join('')}
function colorInput(c,key='color'){return '<label class="swatch" style="--c:'+c+'"><input type="color" data-p="'+key+'" value="'+c+'"><span>'+c.toUpperCase()+'</span></label>'}
function range(value,key){return '<input data-p="'+key+'" type="range" min="0" max="2" step="0.05" value="'+value+'"><span class="read">'+Math.round(value*100)+'%</span>'}
function inspect(){
 const snap=pending?.scene||scene,o=get(snap,selected),t=o&&C[o.kind],box=$('#inspector')
 let body='',tools=''
 const bar=(title,tools)=>'<div class="bar">'+icon('SlidersHorizontal')+'<strong>'+title+'</strong><span class="grow"></span>'+tools+sayButton('fold',inspectorFold?'ChevronUp':'ChevronDown','收起 / 展开属性')+'</div>'
 if(!o){
  body='<div class="field"><label>光照强度</label>'+range(snap.env.intensity,'environment')+'</div><div class="field"><label>光照颜色</label>'+colorInput(snap.env.color,'envColor')+'<span class="grow"></span><span class="subtle">5.8 × 4.6 m</span></div>'
 }else{
  const disabled=o.locked?'disabled':''
  tools=sayButton('lock',o.locked?'Lock':'LockOpen',o.locked?'解锁':'锁定')+sayButton('more','Ellipsis','更多操作')
  const number=(key,label,value,unit='')=>'<label class="num">'+label+'<input '+disabled+' data-p="'+key+'" type="number" step="'+(key==='yaw'||key==='s'?1:.01)+'" value="'+Number(value.toFixed(3))+'">'+unit+'</label>'
  body='<div class="field name">'+icon(assetIcon(o.kind))+'<input data-p="name" aria-label="物件名称" maxlength="40" value="'+esc(o.name)+'" '+(o.locked||t.fixed?'disabled':'')+'><span class="subtle">'+size(o).map(n=>+n.toFixed(2)).join(' × ')+' m</span></div>'
  if(!t.fixed){
   body+='<div class="field"><label>位置 <small>m</small></label>'+['x','y','z'].map(k=>number(k,'<b class="'+k+'">'+k.toUpperCase()+'</b>',o[k])).join('')+'</div>'
   body+='<div class="field"><label>旋转</label>'+number('yaw','Y',o.yaw,'°')+'<span class="half">缩放</span>'+number('s','',o.s*100,'%')+'</div>'
  }
  const hasParts=Object.keys(o.parts).length
  if(hasParts)body+='<div class="field"><label>部件</label><select id="part">'+opts({'':o.kind==='lamp'||o.kind==='deskLamp'?'灯罩':'主体',...Object.fromEntries(Object.keys(o.parts).map(k=>[k,k]))},part)+'</select></div>'
  const finish=o.parts[part]||o
  body+='<div class="field"><label>材质</label><select data-p="material" '+disabled+'>'+opts(materials,finish.material)+'</select>'+colorInput(finish.color)+'</div>'
  if(t.light)body+='<div class="field"><label>亮度</label>'+range(o.intensity,'light')+'</div>'
 }
 box.innerHTML=bar(o?'物件属性':'场景属性',tools)+(inspectorFold?'':'<div class="fields scroller">'+body+'</div>')
 if(pending||busy)box.querySelectorAll('input,select').forEach(e=>e.disabled=true)
}
$('#inspector').oninput=e=>{
 const inp=e.target
 if(inp.type==='range')inp.nextElementSibling.textContent=Math.round(inp.value*100)+'%'
}
$('#inspector').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)e.target.blur()}
$('#inspector').onchange=e=>{
 const t=e.target,k=t.dataset.p,v=t.value,id=selected,o=get(scene,id)
 if(t.id==='part'){part=v;inspect();return}
 if(lockedUI())return
 if(k==='envColor'||k==='environment'){
  direct('调整环境光',[{op:'light',id:'environment',intensity:k==='environment'?+v:scene.env.intensity,color:k==='envColor'?v:''}]);return
 }
 if(!o)return
 if(k==='material'||k==='color')direct('修改'+o.name+(part||'')+(k==='color'?'颜色':'材质'),[{op:'finish',part,id,[k]:v}])
 else if(k==='name'){if(v.trim())direct('重命名'+o.name,[{op:'rename',id,name:v}]);else inspect()}
 else if(k==='light')direct('调整'+o.name+'亮度',[{op:'light',id,intensity:+v}])
 else if(k&&v!=='')direct('调整'+o.name+({yaw:'角度',s:'大小'}[k]||'位置'),[{op:'pose',id,data:{[k]:k==='s'?+v/100:+v}}])
 else inspect()
}
function duplicate(){
 const o=get(scene,selected)
 if(!o||C[o.kind].fixed)return
 direct('复制'+o.name,[{op:'copy',id:'dup',source:o.id,ref:o.id,relation:'near',gap:.08}])
}
function remove(){
 const o=get(scene,selected)
 if(o)direct('删除'+o.name,[{op:'remove',id:o.id}])
}
$('#inspector').onclick=e=>{
 const b=e.target.closest('button'),cmd=b?.dataset.cmd,o=get(scene,selected)
 if(cmd==='fold'){inspectorFold=!inspectorFold;inspect()}
 if(!o)return
 if(cmd==='lock')direct((o.locked?'解锁':'锁定')+o.name,[{op:'lock',id:o.id,locked:!o.locked}])
 if(cmd==='more')menu(b,[['Focus','聚焦物件',()=>view.focus()],['Copy','复制物件',duplicate],['Trash2','删除物件',remove]])
}
function mode(name){
 if(lockedUI())return
 tool=name;view.mode(name)
 $$('[data-tool]').forEach(b=>b.classList.toggle('active',name===b.dataset.tool))
 if(!get(scene,selected)&&!['pick','pan'].includes(tool))toast('请在画面中选择要操作的物件',1900)
}
$$('[data-tool]').forEach(b=>b.onclick=()=>mode(b.dataset.tool))
$('#home').onclick=()=>view.home();$('#top').onclick=()=>view.top()
$('#grid').onclick=()=>$('#grid').classList.toggle('dim',!view.grid())
$('#focus').onclick=()=>view.focus()
$('#panel').onclick=()=>document.body.classList.toggle('hiddenPanel')
const popup=$('#popup'),modal=$('#modal')
function menu(target,entries){
 popup.innerHTML=entries.map(([i,t],j)=>'<button data-m="'+j+'">'+icon(i)+esc(t)+'</button>').join('')
 popup.hidden=false
 const r=target.getBoundingClientRect()
 popup.style.left=Math.max(10,Math.min(innerWidth-popup.offsetWidth-10,r.left))+'px'
 popup.style.top=(r.bottom+popup.offsetHeight+14<innerHeight?r.bottom+6:r.top-popup.offsetHeight-6)+'px'
 popup.onclick=e=>{const b=e.target.closest('button');if(b){popup.hidden=true;entries[b.dataset.m][2]()}}
}
document.addEventListener('pointerdown',e=>{if(!popup.contains(e.target))popup.hidden=true})
function dialog(title,html){
 modal.innerHTML='<div class="bar major"><strong>'+esc(title)+'</strong><div class="grow"></div><button id="closeModal" title="关闭">'+icon('X')+'</button></div><div class="dialogBody">'+html+'</div>'
 $('#closeModal').onclick=()=>modal.close();modal.showModal()
}
function addAsset(){
 if(lockedUI())return
 const o=get(scene,selected),ref=o&&C[o.kind].top?o:null
 dialog('添加资产','<div class="explain">选择一个独立模型，随后可以继续用语言编辑。'+(ref?'小件会优先放在'+esc(o.name)+'上。':'')+'</div><div class="library">'+library().map(k=>'<button data-kind="'+k+'">'+icon(assetIcon(k))+'<span>'+C[k].label+'</span></button>').join('')+'</div>')
 modal.querySelectorAll('[data-kind]').forEach(b=>b.onclick=()=>{
  const kind=b.dataset.kind,top=C[kind].small&&ref?ref:null
  const action={op:'add',id:'added',kind,relation:top?'on':'free',ref:top?.id||''}
  try{
   const r=execute(scene,[action],view.view())
   modal.close()
   notePreview(r,'添加'+C[kind].label,'manual')
  }catch(e){modal.querySelector('.explain').textContent=e.message}
 })
}
$('#treeAdd').onclick=$('#add').onclick=addAsset
function settings(){
 dialog('连接 OpenAI','<p>手动编辑和导出无需密钥。文字指令和语音输入使用你自己的 OpenAI API 额度。</p>'+
 '<label for="chooseModel">语言模型</label><select id="chooseModel">'+opts(models,model)+'</select>'+
 '<div id="keyGroup"><label for="key">OpenAI API Key</label><input id="key" type="password" autocomplete="off" placeholder="sk-…" maxlength="512">'+
 '<p>密钥只在当前页面保留，刷新即清除。使用 AI 时，本站会将密钥和指令、物件属性、近期操作摘要或语音录音转发给 OpenAI。</p></div>'+
 '<div class="actions">'+(apiKey?'<button id="disconnect">断开连接</button>':'')+'<button id="settingsSave" class="primary">完成</button></div>')
 $('#key').value=apiKey
 const input=$('#key')
 input.oninput=()=>input.setCustomValidity('')
 input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)$('#settingsSave').click()}
 modal.addEventListener('close',()=>{input.value=''},{once:true})
 if(apiKey)$('#disconnect').onclick=()=>{apiKey='';modal.close();sync()}
 else input.focus()
 $('#settingsSave').onclick=()=>{
  if(input.value.trim()&&!/^sk-[!-~]+$/.test(input.value.trim())){input.setCustomValidity('请检查密钥格式，应以 sk- 开头');input.reportValidity();return}
  model=$('#chooseModel').value;apiKey=$('#key').value.trim()
  $('#key').value='';localStorage.setItem('forma-model',model);modal.close();sync()
  if(apiKey)prompt.focus()
 }
}
$('#settings').onclick=$('#engineBtn').onclick=settings
$('#help').onclick=()=>dialog('操作指南','<div class="guide">'+[['选择物件','单击画面或场景树'],['旋转视角','按住左键拖动'],['平移与缩放','右键拖动 · 滚轮'],['物件操作','W 移动 · E 旋转 · R 缩放'],['选择与聚焦','Q 选择 · F 聚焦 · H 还原视角'],['编辑','A 添加 · Ctrl+D 复制 · Delete 删除'],['历史','Ctrl+Z 撤销 · Ctrl+Shift+Z 重做']].map(([k,t])=>'<div><b>'+k+'</b><span>'+t+'</span></div>').join('')+'</div><p>试试“在茶几上加一盏白色台灯，别碰到杯子”。确认预览后，可以继续说“把它的灯罩换成深绿色”。</p><p>选择桌子时，其承托的物品会联动。请先将物件移开，再删除承托物。项目文件保留编辑历史，GLB 导出保留可见模型。</p>')
function save(data,name,type){
 const a=document.createElement('a')
 a.href=URL.createObjectURL(new Blob([data],{type}));a.download=name;a.click()
 setTimeout(()=>URL.revokeObjectURL(a.href),30000)
}
function saveProject(){save(JSON.stringify({format:'forma-1',scene,historyList}),scene.title+'.forma','application/json')}
async function saveGLB(){
 if(lockedUI())return
 toast('正在整理网格和材质…',60000)
 try{save(await view.export(),scene.title+'.glb','model/gltf-binary');toast('已导出 GLB 场景')}
 catch(e){console.error(e);toast('导出失败 · '+e.message)}
}
function projectModal(reset=false){
 if(lockedUI())return
 dialog(reset?'还原初始房间':'修改项目名称',(reset?'<p>还原后会清除本机当前项目的编辑历史。可以先将项目保存到文件。</p>':'<input id="newTitle" maxlength="28" value="'+esc(scene.title)+'">')+
 '<div class="actions">'+(reset?'<button id="backup">先保存副本</button>':'')+'<button id="confirm" class="primary">'+(reset?'还原':'完成')+'</button></div>')
 if(reset)$('#backup').onclick=saveProject
 $('#confirm').onclick=()=>{
  if(reset){scene=initial();historyList=[];redoList=[];selected=null;part='';dialogContext=[];view.home();persist();sync()}
  else{const title=$('#newTitle').value.trim();if(title)commit({...scene,title},'修改项目名称')}
  modal.close()
 }
}
$('#project').onclick=()=>menu($('#project'),[['Pencil','重命名',()=>projectModal()],['FolderOpen','打开 Forma 项目',()=>{if(!lockedUI())$('#fileOpen').click()}],['Save','保存项目副本',saveProject],['RotateCcw','还原初始房间',()=>projectModal(true)]])
$('#download').onclick=()=>menu($('#download'),[['FileBox','导出 GLB 模型',saveGLB],['Save','保存 Forma 项目',saveProject],['Image','导出 PNG 画面',()=>{const a=document.createElement('a');a.href=view.shot();a.download=scene.title+'.png';a.click()}]])
$('#fileOpen').onchange=async e=>{
 const f=e.target.files[0];if(!f)return
 try{
  if(f.size>2e6)throw Error()
  const d=JSON.parse(await f.text(),(k,v)=>{if(['__proto__','constructor','prototype'].includes(k))throw Error();return v})
  if(d.format!=='forma-1'||typeof d.scene.title!=='string'||!Array.isArray(d.historyList))throw Error()
  const loaded=validate(d.scene)
  if(!d.historyList.every(x=>/^o\w+$/.test(x.id)&&Array.isArray(x.diffs)&&x.diffs.every(d=>d.path.every(p=>typeof p==='string'&&!['__proto__','constructor','prototype'].includes(p)))))throw Error()
  scene=loaded;historyList=d.historyList;selected=null;redoList=[];dialogContext=[];view.home();persist();sync()
 }catch{toast('无法打开该文件，请选择有效的 Forma 项目')}
 finally{e.target.value=''}
}
const prompt=$('#prompt'),answer=$('#response')
function showAnswer(html){
 answer.hidden=!html;answer.innerHTML=html||''
 $('#historyPanel').classList.toggle('compact',!!html)
}
function finishPreview(apply=false){
 if(!pending)return
 const p=pending;pending=null;showAnswer('')
 selected=p.before;part=''
 if(apply){
  if(p.undo){undo(p.undo);return}
  commit(p.scene,p.title,p.selection,p.origin)
  if(p.selection)select(p.selection)
  toast('已应用 · '+p.title,1900)
 }else sync()
}
function notePreview(r,title,origin='ai',undoId=''){
 const record=changes(scene,r.scene,title)
 if(!record.diffs.length){showAnswer('');selected=r.selection||selected;part='';sync();toast('目标已选中，场景没有其他改动');return}
 pending={...r,title,origin,before:selected,undo:undoId}
 selected=r.selection||null;part=''
 const names=record.ids.map(id=>get(r.scene,id)?.name||get(scene,id)?.name||'环境光')
 const generated=record.ids.some(id=>get(r.scene,id)?.kind==='custom'&&!get(scene,id))
 showAnswer('<div class="previewTitle">'+icon('ScanEye')+'<b>预览 · '+esc(title)+'</b></div><p>'+esc(names.slice(0,4).join('、'))+(names.length>4?' 等 '+names.length+' 项':'')+(generated?' · 库外物件为近似建模，请检查比例和细节。':'')+'</p><div class="actions"><button id="discard">取消</button><button id="apply" class="primary">'+icon('Check')+'应用修改</button></div>')
 $('#apply').onclick=()=>finishPreview(true);$('#discard').onclick=()=>finishPreview(false)
 sync();refreshPrompt()
}
function feedback(msg){
 showAnswer('<div class="note"><span>'+esc(msg)+'</span><button id="dismiss">'+icon('X')+'</button></div>')
 $('#dismiss').onclick=()=>showAnswer('')
}
function waiting(msg){
 showAnswer('<div class="note"><i class="spinner"></i><span>'+esc(msg)+'</span><button title="取消" id="abort">'+icon('X')+'</button></div>')
 $('#abort').onclick=()=>controller?.abort()
}
async function api(path,data,signal){
 const audio=path==='voice'
 const r=await fetch('./api/'+path,{method:'POST',redirect:'error',credentials:'omit',
  headers:{'Content-Type':audio?'audio/wav':'application/json','X-Room-Key':apiKey},
  body:audio?data:JSON.stringify(data),signal})
 const body=await r.json().catch(()=>({error:'服务暂时不可用，请稍后重试。'}))
 if(body.error||!r.ok)throw Error(body.error||body.detail||'服务没有响应')
 return body
}
function refreshPrompt(){
 $('#send').disabled=busy||recording||!prompt.value.trim()&&!!pending
 $('#mic').disabled=busy
 prompt.disabled=busy
}
async function submit(){
 if(busy||recording)return
 const instruction=prompt.value.trim()
 if(!instruction){prompt.focus();return}
 if(!apiKey){settings();return}
 const basis=pending?.scene||scene,prev=pending
 const pos=view.view()
 const c=context(basis,selected,pos,historyList,instruction,dialogContext)
 if(prev)c.previousPreview=prev.title
 busy=true;controller=new AbortController();refreshPrompt();sync()
 waiting('正在理解指令…')
 const timer=setTimeout(()=>waiting('正在规划修改…'),4200)
 function restore(msg){
  if(prev){
   selected=prev.before
   notePreview(prev,prev.title,prev.origin,prev.undo)
   toast(msg,5600)
  }else feedback(msg)
 }
 try{
  let result
  const plan=await api('plan',{model,context:c},controller.signal)
  if(!plan.actions?.length){
   const t=plan.message||'请再描述一下想修改的物件。'
   dialogContext=[{instruction,question:t}];restore(t);prompt.value='';return
  }
  if(plan.actions[0].op==='undo'){
   const tx=historyList.find(t=>t.id===plan.actions[0].id)
   if(!tx||prev)throw Error('请在编辑历史中点选要撤销的那一项。')
   result={scene:replay(scene,tx,true),selection:tx.ids[0],undo:tx.id}
  }else result=execute(basis,plan.actions,pos)
  selected=prev?prev.before:selected;pending=null;prompt.value='';dialogContext=[]
  const title=(plan.title||instruction).slice(0,45)
  if(prev)result.selection??=prev.selection
  notePreview(result,prev?prev.title+' · '+title:title,'ai',result.undo)
 }catch(e){
  if(e.name==='AbortError'){if(prev)restore('已取消本次请求');else showAnswer('')}
  else restore(e.message==='Failed to fetch'?'连接中断，请检查网络后重试。':e.message)
 }finally{
  busy=false;controller=null;clearTimeout(timer);sync();refreshPrompt()
 }
}
$('#composer').onsubmit=e=>{e.preventDefault();submit()}
prompt.oninput=refreshPrompt
prompt.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229){e.preventDefault();submit()}}
let recording=false,stream,audio,worklet,source,chunks=[],voiceTimer
function wav(frames){
 const n=frames.reduce((t,b)=>t+b.length,0)
 const arr=new ArrayBuffer(44+2*n),v=new DataView(arr)
 const str=(p,s)=>[...s].forEach((c,i)=>v.setUint8(p+i,c.charCodeAt(0)))
 const w=(i,x)=>v.setUint32(i,x,true)
 str(0,'RIFF');w(4,36+n*2);str(8,'WAVEfmt ');w(16,16);w(20,65537);w(24,16000);w(28,32000);w(32,1048578);str(36,'data');w(40,n*2)
 let p=44
 for(const f of frames)for(const x of f){v.setInt16(p,Math.max(-1,Math.min(1,x))*32767,true);p+=2}
 return arr
}
function stopAudio(){
 clearInterval(voiceTimer);recording=false
 stream?.getTracks().forEach(t=>t.stop());worklet?.disconnect();source?.disconnect()
 if(audio&&audio.state!=='closed')audio.close()
 $('#mic').classList.remove('live');$('#mic').innerHTML=icon('Mic');$('#mic').title='语音输入'
 prompt.placeholder='描述你想对场景做的修改…'
}
async function toggleMic(){
 if(!recording){
  if(!apiKey){settings();return}
  try{
   stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,noiseSuppression:true}})
   audio=new AudioContext({sampleRate:16000})
   await audio.audioWorklet.addModule('./recorder.js')
   source=audio.createMediaStreamSource(stream);worklet=new AudioWorkletNode(audio,'pcm')
   chunks=[];worklet.port.onmessage=e=>chunks.push(e.data)
   source.connect(worklet);worklet.connect(audio.destination)
   await audio.resume();recording=true
   $('#mic').classList.add('live');$('#mic').innerHTML=icon('Square');$('#mic').title='停止并识别'
   let s=0
   const tick=()=>{prompt.placeholder='正在聆听 '+s+'s，点方块结束…';if(s++>=60)toggleMic()}
   tick();voiceTimer=setInterval(tick,1000)
   toast('正在录音，点击方块转为文字',2300);refreshPrompt()
  }catch{stopAudio();toast('麦克风不可用，请允许浏览器访问麦克风。')}
 }else{
  stopAudio();busy=true;refreshPrompt()
  try{
   const data=wav(chunks);chunks=[]
   if(data.byteLength<5000)throw Error('录音太短，请再说一次。')
   const res=await api('voice',data)
   if(!res.text)throw Error('没有听清，请重试。')
   prompt.value+=res.text;toast('语音已转为文字，按 Enter 发送。')
  }catch(e){toast(e.message)}
  finally{busy=false;refreshPrompt();prompt.focus()}
 }
}
$('#mic').onclick=toggleMic
document.addEventListener('keydown',e=>{
 if(modal.open||e.isComposing)return
 if(e.key==='Escape'){
  if(recording){stopAudio();refreshPrompt();return}
  if(busy){controller?.abort();return}
  if(pending){finishPreview(false);return}
  popup.hidden=true;showAnswer('');mode('pick');select(null);return
 }
 if(['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName))return
 const k=e.key.toLowerCase()
 if((e.ctrlKey||e.metaKey)&&['z','s','d','y'].includes(k)){
  e.preventDefault();if(k==='s')saveProject();else if(k==='d')duplicate();else if(e.shiftKey||k==='y')redo();else undo()
  return
 }
 if(e.altKey||e.ctrlKey||e.metaKey)return
 if(k==='enter'&&pending){finishPreview(true);return}
 const modes={q:'pick',w:'translate',e:'rotate',r:'scale',g:'pan'}
 if(modes[k])mode(modes[k])
 if(k==='h')view.home()
 if(k==='f')view.focus()
 if(k==='a')addAsset()
 if(k==='delete')remove()
 if(k==='tab'){e.preventDefault();$('#panel').click()}
})
loadSession()
if(view){sync();refreshPrompt()}
