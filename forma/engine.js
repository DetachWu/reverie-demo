import {C,initial,create,size,library} from './catalog.js'
export const clone=o=>structuredClone(o)
export const get=(scene,id)=>scene.list.find(t=>t.id===id)
export const round=x=>Math.round(x*10000)/10000
const deg=Math.PI/180, eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
function check(test,msg){if(!test)throw Error(msg)}
export const uid=()=> 'o'+crypto.randomUUID().slice(0,8)
function rot(x,z,yaw){
 const c=Math.cos(yaw*deg),s=Math.sin(yaw*deg)
 return [c*x+s*z,-s*x+c*z]
}
function axes(o){return [rot(1,0,o.yaw),rot(0,1,o.yaw)]}
const dot=([x,z],[a,b])=>x*a+z*b
function extent(o,axis){
 const [w,,d]=size(o),[u,v]=axes(o),a=dot(u,axis)*w/2,b=dot(v,axis)*d/2
 return C[o.kind].oval||['lamp','plant','ottoman','cup','vase','deskLamp','smallPlant','bowl','candle'].includes(o.kind)?Math.hypot(a,b):Math.abs(a)+Math.abs(b)
}
function overlap(a,b){
 const dir=[b.x-a.x,b.z-a.z],len=Math.hypot(...dir)
 if(Math.min(a.y+size(a)[1],b.y+size(b)[1])-Math.max(a.y,b.y)<.007)return false
 return [...axes(a),...axes(b),...(len?[[dir[0]/len,dir[1]/len]]:[])].every(axis=>Math.abs(dot(dir,axis))<extent(a,axis)+extent(b,axis)-.006)
}
function descendant(o,id,list){
 const seen=new Set()
 while(o?.parent){if(o.parent===id)return true
 check(!seen.has(o.id),'支撑关系不能循环');seen.add(o.id);o=list.find(b=>b.id===o.parent)}
 return false
}
function fits(o,p){
 const [w,,d]=size(o),[W,,D]=size(p)
 if(!C[p.kind].top&&!(o.kind==='cushion'&&['bed','chair','sofa'].includes(p.kind)))return false
 for(const i of [-.5,.5])for(const j of [-.5,.5]){
  const [dx,dz]=rot(w*i,d*j,o.yaw),[x,z]=rot(o.x+dx-p.x,o.z+dz-p.z,-p.yaw)
  if(C[p.kind].oval?(2*x/W)**2+(2*z/D)**2>1.035:Math.abs(x)>W/2+.003||Math.abs(z)>D/2+.003)return false
 }
 return true
}
function problem(o,list){
 if(C[o.kind].fixed)return ''
 if(o.y<-.001||o.y+size(o)[1]>3.03)return o.name+' 超出房间高度'
 if(Math.abs(o.x)+extent(o,[1,0])>2.905||Math.abs(o.z)+extent(o,[0,1])>2.305)return o.name+' 将超出地板边界'
 if(o.parent){
  const p=list.find(a=>a.id===o.parent)
  if(!p||!fits(o,p))return o.name+' 超出了'+(p?.name||'支撑物')+'的可用范围'
  if(Math.abs(o.y-topY(p))>.008)return o.name+' 已离开承托面'
 }
 if(C[o.kind].flat||!o.visible)return ''
 for(const q of list){
  if(q.id===o.id||C[q.kind].fixed||C[q.kind].flat||!q.visible||descendant(q,o.id,list)||descendant(o,q.id,list))continue
  if(overlap(o,q))return o.name+' 会与'+q.name+'重叠'
 }
 return ''
}
const topY=o=>o.y+size(o)[1]*({bed:.58,sofa:.54,chair:.54}[o.kind]??1)
function transform(o,scene,data){
 const old={...o}
 Object.assign(o,data)
 for(const k of ['x','y','z','yaw','s'])o[k]=round(o[k])
 for(const q of scene.list.filter(q=>q.parent===o.id)){
  const [x,z]=rot(q.x-old.x,q.z-old.z,o.yaw-old.yaw)
  check(!q.locked,'联动的'+q.name+'已锁定')
  transform(q,scene,{x:o.x+x*o.s/old.s,z:o.z+z*o.s/old.s,y:topY(o),yaw:q.yaw+o.yaw-old.yaw})
 }
}
export function validate(scene,old=null){
 check(Array.isArray(scene?.list)&&scene.list.length>0&&scene.list.length<=100,'场景最多容纳 100 个物件')
 check(new Set(scene.list.map(o=>o.id)).size===scene.list.length,'物件编号重复')
 const validLight=value=>Number.isFinite(value)&&value>=0&&value<=2
 const validColor=value=>typeof value==='string'&&/^#[\da-f]{6}$/i.test(value)
 check(validColor(scene.env.color)&&validLight(scene.env.intensity),'灯光参数有误')
 for(const o of scene.list){
  check(C[o.kind]?.size&&/^[a-zA-Z][a-zA-Z0-9_-]{0,45}$/.test(o.id)&&typeof o.name==='string'&&o.name.length<60,'资产数据无效')
  check(['x','y','z','yaw','s'].every(k=>Number.isFinite(o[k]))&&o.s>=.1&&o.s<=5,'缩放需在 10% 到 500% 之间')
  check(validColor(o.color),'颜色格式有误')
  if(C[o.kind].light)check(validLight(o.intensity)&&validColor(o.glow),'灯光参数有误')
  if(o.kind==='custom')verifyShape(o.geometry)
  else check(!o.geometry,'资产格式不符')
  if(o.parent)check(get(scene,o.parent)&&!descendant(o,o.id,scene.list),'承托关系无效')
  check(o.parts&&typeof o.parts==='object'&&!Array.isArray(o.parts),'部件数据无效')
  for(const k of [...Object.keys(C[o.kind].parts),...Object.keys(o.parts)])check(validColor(o.parts[k]?.color),'部件颜色无效')
  if(old&&eq(get(old,o.id),o))continue
  const issue=problem(o,scene.list)
  check(!issue,issue+'，请调整位置或尺寸')
 }
 return scene
}
function place(o,scene,req,view){
 const {relation:rel}=req,ref=get(scene,req.ref),gap=Math.min(5,Math.max(0,req.gap||0))
 const right=[view.right[0],view.right[2]],ahead=[view.toward[0],view.toward[2]]
 const dir={left:right.map(x=>-x),right,front:ahead,behind:ahead.map(x=>-x)}[rel]
 check(!req.ref||ref,'找不到指定的参照物')
 check(!ref||ref.id!==o.id&&!descendant(ref,o.id,scene.list),'不能用物件自身作为参照')
 if(rel==='on')check(ref,'请指定承托物件')
 const p=ref&&rel==='on'&&!C[ref.kind].flat&&ref.kind!=='floor'?ref:(rel!=='under'&&ref?.parent&&(C[o.kind].small||o.kind==='custom'&&size(o)[1]<.55)?get(scene,ref.parent):null)
 const base={...o,parent:p?.id||'',y:p?topY(p):0}
 if(C[o.kind].art)base.y=1.15
 const x=ref?.x||0,z=ref?.z||0
 const test=(X,Z)=>{
  base.x=X;base.z=Z
  if(problem(base,scene.list))return false
  transform(o,scene,{x:X,z:Z,y:base.y,parent:base.parent});return true
 }
 if(C[o.kind].art&&rel==='free'){
  for(const off of [0,1.65,-1.65])if(test(off,-2.26))return
 }else if(rel==='center'||rel==='under'){
  if(test(x,z))return
 }else if(dir&&ref){
  const dist=extent(ref,dir)+extent(o,dir)+gap
  for(let j=0;j<16;j++){
   const shift=Math.ceil(j/2)*(j%2?1:-1)*(p?.032:.08)
   if(test(x+dist*dir[0]+shift*dir[1],z+dist*dir[1]-shift*dir[0]))return
  }
 }else{
  if(rel!=='near'&&test(x,z))return
  for(let i=0;i<(p?32:52);i++)for(let j=0;j<32;j++){
   const axis=rot(1,0,j*11.25)
   const r=(p?.035:.082)*i+(ref&&rel==='near'?extent(ref,axis)+extent(o,axis)+gap:0)
   if(test(x+axis[0]*r,z+axis[1]*r))return
  }
 }
 throw Error((ref?.name||'目标区域')+'附近没有足够的可用空间放置'+o.name+'。可以换个位置或先缩小物件。')
}
const normColor=c=>{check(/^#[0-9a-f]{6}$/i.test(c),'需要有效的颜色');return c.toLowerCase()}
function verifyShape(data){
 const triple=(a,lo,hi)=>Array.isArray(a)&&a.length===3&&a.every(n=>Number.isFinite(n)&&n>=lo&&n<=hi)
 check(triple(data?.size,.005,5)&&Array.isArray(data.components)&&data.components.length>=1&&data.components.length<=16,'生成模型的尺寸或结构超出支持范围')
 for(const p of data.components){
  check(['box','cylinder','cone','ellipsoid'].includes(p.primitive)&&typeof p.part==='string'&&p.part.length<32&&triple(p.size,.001,1.5)&&triple(p.center,-1,1.5),'模型构件异常，请更明确地描述形状')
  normColor(p.color)
 }
}
export const defaultView={right:[.845,0,-.535],toward:[.535,0,.845]}
export function execute(scene,actions,view=defaultView){
 const next=clone(scene),ids={}, touched=new Set()
 check(actions.length<=32,'本次修改过多，请分几次操作')
 let selection
 for(const a of actions){
  let id=Object.hasOwn(ids,a.id)?ids[a.id]:a.id
  if(a.op==='light'&&id==='environment'){
   next.env.intensity=Number(a.intensity)
   if(a.color)next.env.color=normColor(a.color)
   continue
  }
  const adding=['copy','add','design'].includes(a.op)
  let o=get(next,id)
  if(adding){
   const source=get(next,ids[a.source]||a.source)
   const custom=a.op==='design'
   check(a.op==='copy'?source&&!C[source.kind].fixed:custom||library().includes(a.kind),'资产库内没有这个模型')
   id=uid();ids[a.id]=id
   o=a.op==='copy'?{...clone(source),id,name:source.name+' 副本',locked:false,visible:true,parent:''}:create(custom?'custom':a.kind,id)
   if(custom){
    verifyShape(a.geometry)
    o.geometry=clone(a.geometry)
    const first=o.geometry.components[0]
    o.color=first.color;o.material=first.material
    for(const [j,p] of o.geometry.components.entries()){
     p.key=j===0||p.part===first.part?'':(j+' · '+p.part).slice(0,32)
     if(p.key)o.parts[p.key]={color:p.color,material:p.material}
    }
   }
   if(a.name)o.name=a.name.slice(0,40)
   if(a.color)o.color=normColor(a.color)
   next.list.push(o)
  }
  check(o,'场景中找不到这个物件，请在画面中点选后再试')
  selection=id;touched.add(id)
  if(a.op==='select')continue
  if(a.op==='lock'){o.locked=!!a.locked;continue}
  check(!o.locked,o.name+' 已锁定，请先解锁')
  if(C[o.kind].fixed)check(['show','finish','rename'].includes(a.op),'房间结构只支持显隐与材质调整')
  switch(a.op){
   case 'add':case 'copy':case 'design':case 'place':
    place(o,next,{...a,ref:ids[a.ref]||a.ref},view);break
   case 'move':{
    let [dx,dy,dz]=a.delta
    if(a.frame==='camera')[dx,dz]=[0,2].map(k=>view.right[k]*dx+view.toward[k]*dz)
    transform(o,next,{x:o.x+dx,y:o.y+dy,z:o.z+dz,parent:Math.abs(dy)>.002?'':o.parent});break
   }
   case 'rotate':transform(o,next,{yaw:o.yaw+a.degrees});break
   case 'scale':transform(o,next,{s:o.s*a.factor});break
   case 'pose':transform(o,next,a.data);break
   case 'rename':o.name=a.name.trim().slice(0, 40);break
   case 'show':o.visible=!!a.visible;break
   case 'finish':{
    let q=o
    const part=a.part?.trim()
    if(part&&!['整体','主体','全部','灯罩','主色','表面',''].includes(part)&&part!==o.name){
      const key=Object.keys(o.parts).find(k=>k===part||part.includes(k)||k.endsWith(' · '+part))
      check(key,o.name+' 没有独立的“'+part+'”部件');q=o.parts[key]
    }
    if(a.color)q.color=normColor(a.color)
    if(a.material)q.material=a.material
    break
   }
   case 'replace':{
    check(library().includes(a.kind),'没有可替换的资产')
    if(a.kind===o.kind)break
    const fresh=create(a.kind,id,o.x,o.z,o.yaw,o.parent,o.y)
    delete o.geometry;delete o.intensity;delete o.glow
    Object.assign(o,fresh)
    for(const child of next.list.filter(t=>t.parent===id))transform(child,next,{y:topY(o)})
    break
   }
   case 'light':check(C[o.kind].light,o.name+' 不是灯具');o.intensity=Math.max(0,Math.min(2,a.intensity));if(a.color)o.glow=normColor(a.color);break
   case 'remove':
    check(!next.list.some(t=>t.parent===id),'请先移动或删除'+o.name+'上的物品')
    next.list=next.list.filter(t=>t.id!==id);selection=null;break
   default:throw Error('暂不支持这类操作')
  }
 }
 return {scene:validate(next,scene),selection,touched:[...touched]}
}

// Serialize only compact, current object descriptions for the planner.
export function context(scene,selected,view,history,instruction,dialog=[]){
 const nodes=scene.list.map(o=>({
  id:o.id,name:o.name,kind:o.kind,p:[o.x,o.y,o.z].map(round),yaw:o.yaw,
  size:size(o).map(round),color:o.color,material:o.material,
  ...(o.parent?{on:o.parent}:{}),...(o.locked?{locked:true}:{}),...(!o.visible?{visible:false}:{}),
  ...(C[o.kind].light?{intensity:o.intensity}:{}),...(Object.keys(o.parts).length?{parts:[['lamp','deskLamp'].includes(o.kind)?'灯罩':'主体',...Object.keys(o.parts)]}:{})
 }))
 return {catalog:Object.fromEntries(library().map(k=>[k,C[k].label])),nodes,environment:scene.env,
  history:history.slice(-6).map(t=>({id:t.id,edit:t.title,objects:t.ids})),selected,view,dialog:dialog.slice(-2),instruction}
}
function fields(a,b,path,out){
 if(eq(a,b))return
 if(a&&b&&typeof a==='object'&&typeof b==='object'){
  for(const k of new Set([...Object.keys(a),...Object.keys(b)]))fields(a[k],b[k],[...path,k],out)
 }else out.push({path,before:a,after:b})
}
export function changes(before,after,title,origin='manual'){
 const diffs=[]
 const all=new Set([...before.list,...after.list].map(o=>o.id))
 for(const id of all){
  const a=get(before,id),b=get(after,id)
  if(a&&b&&a.kind===b.kind)fields(a,b,[id],diffs)
  else diffs.push({path:[id],before:a,after:b})
 }
 fields(before.env,after.env,['@env'],diffs)
 fields(before.title,after.title,['@title'],diffs)
 const ids=[...new Set(diffs.map(d=>d.path[0]))]
 return {id:uid(),origin,title,ids,diffs}
}
export function replay(state,record,reverse){
 const scene=clone(state)
 for(const d of record.diffs){
  const [id,...keys]=d.path
  const value=clone(reverse?d.before:d.after),want=reverse?d.after:d.before
  if(id==='@title'){scene.title=value;continue}
  const o=id==='@env'?scene.env:get(scene,id)
  const conflict='后续操作也改动了同一属性，请先撤销相关操作'
  if(!keys.length){
   check(eq(o,want),conflict)
   if(value&&o)scene.list[scene.list.indexOf(o)]=value
   else if(value)scene.list.push(value)
   else scene.list=scene.list.filter(t=>t.id!==id)
  }else{
   let parent=o
   while(keys.length>1)parent=parent?.[keys.shift()]
   const k=keys[0]
   check(parent&&eq(parent[k],want),conflict)
   if(value===undefined)delete parent[k];else parent[k]=value
  }
 }
 return validate(scene)
}
