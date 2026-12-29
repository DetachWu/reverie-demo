import * as T from 'three'
import {RoundedBoxGeometry} from './vendor/RoundedBoxGeometry.js'
import {C} from './catalog.js'
const PI=Math.PI, V=(x,y,z)=>new T.Vector3(x,y,z)
let rng=31
const rand=()=>((rng=Math.imul(rng,1664525)+1013904223>>>0)/4294967296)
const textures={}, texInfo={
 parquet:['herringbone_parquet',2.45,1.95,.36], walnut:['american_walnut_veneer',1.4,1.5,.23],
 oak:['oak_veneer_01',1.5,1,.19],fabric:['rough_linen',1.3,1.45,.55],
 plaster:['clay_plaster',2,1,.35],leather:['rough_linen',6,5,.14]
}
function surface(w,h,draw){
 const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h
 draw(canvas.getContext('2d'),w,h)
 const t=new T.CanvasTexture(canvas); t.colorSpace=T.SRGBColorSpace;t.anisotropy=8;return t
}
export async function loadMaterials(){
 const l=new T.TextureLoader()
 await Promise.all(Object.entries(texInfo).map(async([key,[file,u,v,scale]])=>{
  const [tex,norm]=await Promise.all(['Diffuse','nor_gl'].map(f=>l.loadAsync('./assets/'+file+'_'+f+'.jpg')))
  // Treat the albedo map as a neutral grain; object tint remains editable.
  const map=surface(1024,1024,ctx=>{
   ctx.drawImage(tex.image,0,0);const img=ctx.getImageData(0,0,1024,1024),a=img.data
   const [avg,str]=({parquet:[118,1.6],walnut:[111,2.35],oak:[128,1.5],fabric:[174,1.2],plaster:[87,1],leather:[173,.55]})[key]
   for(let i=0;i<a.length;i+=4)a[i]=a[i+1]=a[i+2]=225+((a[i]+a[i+1]+a[i+2])/3-avg)*str
   ctx.putImageData(img,0,0)
  })
  for(const t of [map,norm]){t.wrapS=t.wrapT=T.RepeatWrapping;t.repeat.set(u,v);t.anisotropy=8}
  textures[key]={map,normalMap:norm,normalScale:new T.Vector2(scale,scale)};tex.dispose()
 }))
}
const common=new Map()
function mat(color,kind='matte',props){
 const k=color+kind
 if(!props&&common.has(k))return common.get(k)
 const m=new T.MeshStandardMaterial({color:new T.Color(color).multiplyScalar(textures[kind]?1.22:1),
  roughness:({metal:.34,ceramic:.27,oak:.53,leather:.49,walnut:.48,parquet:.55})[kind]??.88,
  metalness:kind==='metal'?.68:0,...textures[kind],...props})
 if(!props)common.set(k,m)
 return m
}
function group(g,x=0,y=0,z=0,rx=0,ry=0,rz=0){const t=new T.Group();g.add(t);t.position.set(x,y,z);t.rotation.set(rx,ry,rz);return t}
function mesh(g,geo,m,x,y,z,rx=0,ry=0,rz=0){
 const t=new T.Mesh(geo,m);g.add(t);t.position.set(x,y,z);t.rotation.set(rx,ry,rz)
 t.receiveShadow=true;t.castShadow=true;return t
}
function box(g,m,w,h,d,x,y,z,r=.012,rx=0,ry=0,rz=0){
 return mesh(g,r?new RoundedBoxGeometry(w,h,d,3,Math.min(w/2,h/2,d/2,r)):new T.BoxGeometry(w,h,d),m,x,y,z,rx,ry,rz)
}
function cyl(g,m,r,h,x,y,z,b=r,n=44){return mesh(g,new T.CylinderGeometry(r,b,h,n),m,x,y,z)}
function ball(g,m,w,h,d,x,y,z,rx=0,ry=0,rz=0){
 const o=mesh(g,new T.SphereGeometry(1,32,22),m,x,y,z,rx,ry,rz);o.scale.set(w/2,h/2,d/2);return o
}
function ring(g,m,r,th,x,y,z){return mesh(g,new T.TorusGeometry(r,th,7,60),m,x,y,z,PI/2)}
function rod(g,m,r,a,b,r2=r){
 const u=V(...a),v=V(...b),p=u.clone().lerp(v,.5)
 const t=cyl(g,m,r2,u.distanceTo(v),...p.toArray(),r,14)
 t.quaternion.setFromUnitVectors(V(0,1,0),v.sub(u).normalize());return t
}
function line(g,m,r,pts,closed=false){
 const path=new T.CatmullRomCurve3(pts.map(a=>V(...a)),closed)
 return mesh(g,new T.TubeGeometry(path,Math.max(18,pts.length*2),r,6,closed),m,0,0,0)
}
function lathe(g,m,points,x=0,y=0,z=0){
 const geo=new T.LatheGeometry(points.map(([a,b])=>new T.Vector2(a,b)),52)
 return mesh(g,geo,m,x,y,z)
}
const aoTex=surface(128,128,ctx=>{
 const gradient=ctx.createRadialGradient(64,64,0,64,64,64)
 for(const [p,a] of [[0,.95],[.42,.64],[.8,.14],[1,0]])gradient.addColorStop(p,'rgba(33,17,9,'+a+')')
 ctx.fillStyle=gradient;ctx.fillRect(0,0,128,128)
})
function shade(g,w,d,x=0,z=0,y=.003,opacity=.59){
 const s=mesh(g,new T.PlaneGeometry(w,d),new T.MeshBasicMaterial({map:aoTex,transparent:true,opacity,depthWrite:false}),x,y,z,-PI/2)
 s.castShadow=s.receiveShadow=false;s.userData.decor=true;return s
}
// Rounded boxes have separate vertices along UV islands. Keep the UVs while
// sharing a smooth surface normal between coincident upholstery vertices.
function smoothFabric(geo){
 geo.computeVertexNormals()
 const p=geo.attributes.position,n=geo.attributes.normal
 const shared=new Map(),slots=[]
 for(let i=0;i<p.count;i++){
  const key=[p.getX(i),p.getY(i),p.getZ(i)].map(q=>Math.round(q*1e5)).join(',')
  if(!shared.has(key))shared.set(key,new T.Vector3())
  const value=shared.get(key)
  value.x+=n.getX(i);value.y+=n.getY(i);value.z+=n.getZ(i);slots.push(value)
 }
 shared.forEach(value=>value.normalize())
 slots.forEach((v,i)=>n.setXYZ(i,v.x,v.y,v.z))
}
function cushion(g,m,w,h,d,x,y,z,rx=0,ry=0,rz=0,round=.11){
 const a=group(g,x,y,z,rx,ry,rz)
 const geo=new RoundedBoxGeometry(w,h,d,9,Math.min(w/2,h/2,d/2,round))
 const vert=geo.attributes.position
 for(let i=0;i<vert.count;i++){
  let xx=vert.getX(i),yy=vert.getY(i),zz=vert.getZ(i)
  let u=xx*2/w,v=yy*2/h,t=zz*2/d, warps=(1-u*u)*(1-v*v)
  vert.setXYZ(i,xx+u*.013*(1-v*v)*(1-t*t),yy+v*.027*(1-u*u)*(1-t*t),
    zz+t*(.031*warps+.004*Math.sin(u*11+2*v)*(1-u*u)+.003*Math.cos(u*32+v)*v*v))
 }
 smoothFabric(geo);mesh(a,geo,m,0,0,0)
 // Upholstery welt around the outer edge.
 const seam=[], horizontal=h<d, b=horizontal?d:h, rad=Math.min(round,w*.25,b*.25)
 for(let i=0;i<4;i++){
  const sx=i===0||i===3?1:-1, sy=i<2?1:-1
  for(let j=0;j<=7;j++){
   const angle=(i+j/7)*PI/2
   const X=sx*(w/2-rad)+rad*Math.cos(angle),Y=sy*(b/2-rad)+rad*Math.sin(angle)
   seam.push(horizontal?[X,0,Y]:[X,Y,0])
  }
 }
 line(a,m,.0048,seam,true);return a
}
function art(g,m,frame,color){
 const w=1.53,h=1.22
 box(g,frame,w,h,.05,0,h/2,0,.009)
 const t=surface(900,710,(c,W,H)=>{
  c.fillStyle='#f8efdf';c.fillRect(0,0,W,H);c.beginPath();c.rect(54,54,792,602);c.clip()
  c.fillStyle='#efe1cc';c.fillRect(0,0,W,H)
  function disk(x,y,r,col){c.fillStyle=col;c.beginPath();c.arc(x,y,r,0,PI*2);c.fill()}
  disk(557,275,175,color);disk(117,410,222,'#c6aa80')
  c.fillStyle='#8b8863';c.beginPath();c.moveTo(856,210);c.bezierCurveTo(581,280,650,552,310,665);c.lineTo(880,705);c.fill()
  c.fillStyle='#283633';c.beginPath();c.moveTo(54,320);c.bezierCurveTo(227,519,365,317,560,557);c.bezierCurveTo(680,710,718,622,854,690);c.lineTo(0,710);c.fill()
  c.lineWidth=3;c.strokeStyle='#f8e5c4'
  for(let i=0;i<6;i++){c.beginPath();c.moveTo(100,660-i*17);c.bezierCurveTo(350,439-i*20,450,780-i*27,819,325-i*27);c.stroke()}
  for(let i=0;i<65000;i++){c.fillStyle=rand()>.5?'#fffaea21':'#221c1114';c.fillRect(rand()*W,rand()*H,2,2)}
 })
 mesh(g,new T.PlaneGeometry(w-.049,h-.049),new T.MeshStandardMaterial({map:t,roughness:.93}),0,h/2,.026)
}
function drapes(g,m){
 const pole=mat('#836246','metal')
 rod(g,pole,.018,[0,2.86,-1.95],[0,2.86,1.95])
 for(const sign of [-1,1]){
  const cloth=new T.PlaneGeometry(1,1,96,22),p=cloth.attributes.position
  for(let i=0;i<p.count;i++){
   let u=p.getX(i)+.5,v=p.getY(i)+.5,t=u*PI*13+.25*Math.cos(v*6+u*8)
   p.setXYZ(i,.078*Math.sin(t)+.022*Math.sin(u*14)+.03*(1-v),.036+2.788*v+.023*Math.cos(t)*(1-v)**4,sign*(1.88-u*(.62+.16*(1-v)**2)))
  }
  cloth.computeVertexNormals()
  const fabric=m.clone();fabric.side=T.DoubleSide
  mesh(g,cloth,fabric,0,0,0)
  for(let i=0;i<9;i++)ring(g,pole,.027,.004,0,2.84,sign*(1.29+i*.074)).rotation.x=0
 }
}
function makeWindow(g,m,trim){
 const w=3.38, y0=.71,y1=2.72
 for(const s of [-1,1])box(g,m,.14,2.98,(4.6-w)/2,0,1.49,s*(w/2+(4.6-w)/4),0)
 box(g,m,.14,y0,w,0,y0/2,0,0);box(g,m,.14,2.98-y1,w,0,(2.98+y1)/2,0,0)
 for(const y of [y0,y1])box(g,trim,.235,.084,w+.16,.03,y,0)
 for(const z of [-w/2,-w/4,0,w/4,w/2])box(g,trim,.14,y1-y0,.066,0,(y0+y1)/2,z,.005)
 for(const y of [1.48,2.24])box(g,trim,.1,.046,w,0,y,0,.004)
 const sky=surface(640,480,(c,w,h)=>{
  let grad=c.createLinearGradient(0,0,0,h);grad.addColorStop(0,'#deefff');grad.addColorStop(.53,'#fffee6');grad.addColorStop(1,'#bec59a');c.fillStyle=grad;c.fillRect(0,0,w,h)
  c.filter='blur(9px)'
  for(let i=0;i<380;i++){
   const x=rand()*w,y=h*(.76+.42*rand()-.25*Math.cos(x/90))
   c.fillStyle=['#96b3696a','#6a885982','#d5d985ad','#fdfac9a1'][i%4]
   c.beginPath();c.arc(x,y,12+rand()*53,0,PI*2);c.fill()
  }
 })
 const skyM=new T.MeshBasicMaterial({map:sky,side:T.DoubleSide,color:new T.Color(1.7,1.65,1.52)})
 const win=mesh(g,new T.PlaneGeometry(w,y1-y0),skyM,-.07,(y0+y1)/2,0,0,PI/2)
 win.castShadow=false
 const glass=mesh(g,new T.PlaneGeometry(w,y1-y0),new T.MeshStandardMaterial({roughness:.21,transparent:true,opacity:.11}),.027,1.715,0,0,PI/2);glass.castShadow=false
 box(g,mat('#eee5d5'),.038,.096,4.6,.074,.049,0)
}
function tree(g,m,pot){
 lathe(g,pot,[[0,0],[.174,0],[.195,.034],[.232,.372],[.23,.403],[.21,.405],[.207,.37],[0,.347]])
 ring(g,pot,.22,.012,0,.398,0)
 cyl(g,mat('#392a20'),.206,.016,0,.37,0)
 const wood=mat('#694833','walnut')
 const leaves=[],stems=[]
 function twig(a,b,r){
  const from=V(...a),to=V(...b),mid=from.clone().lerp(to,.5)
  const matrix=new T.Matrix4().compose(mid,new T.Quaternion().setFromUnitVectors(V(0,1,0),to.clone().sub(from).normalize()),V(r,to.distanceTo(from),r));stems.push(matrix)
 }
 let p0=[0,.36,0]
 for(let i=0;i<8;i++){
  const p1=[.034*Math.sin(i*1.4),.52+i*.182,.042*Math.cos(i*1.3)]
  twig(p0,p1,.027-i*.0027)
  if(i>0)for(let b=0;b<4;b++){
   const a=i*2.4+b*1.6, length=.18+rand()*.32*(1-.07*i)
   const end=[p1[0]+Math.sin(a)*length,p1[1]+.05+rand()*.29,p1[2]+Math.cos(a)*length]
   twig(p0,end,.009)
   for(let j=0;j<8;j++){
    const start=V(...p0).lerp(V(...end),.32+rand()*.68)
    const tip=start.clone().add(V(rand()*.26-.13,rand()*.24-.029,rand()*.26-.13))
    twig(start.toArray(),tip.toArray(),.0025)
    for(let n=0;n<7;n++){
     const f=rand(),rot=a+rand()*6.28
     const pos=start.clone().lerp(tip,f).add(V(.05*Math.sin(rot),.03*rand(),.043*Math.cos(rot)))
     const orient=new T.Quaternion().setFromEuler(new T.Euler(rand()*.9-.45,rot,rand()*2.1-1.1,'YXZ'))
     leaves.push(new T.Matrix4().compose(pos,orient,V(.018+rand()*.013,.003,.045+rand()*.051)))
    }
   }
  }
  p0=p1
 }
 function instances(geo,mat,arr,shade){
  const inst=new T.InstancedMesh(geo,mat,arr.length)
  arr.forEach((matrix,i)=>{inst.setMatrixAt(i,matrix);if(shade)inst.setColorAt(i,new T.Color(1,.94,.73).multiplyScalar(.52+rand()*1.28))})
  inst.castShadow=inst.receiveShadow=true;g.add(inst)
 }
 instances(new T.SphereGeometry(1,6,4),m,leaves,true)
 instances(new T.CylinderGeometry(.7,1,1,7),wood,stems,false)
}
function smallPlant(g,m,pot){
 cyl(g,pot,.113,.16,0,.08,0,.084);ring(g,pot,.11,.007,0,.155,0)
 cyl(g,mat('#392a21'),.105,.01,0,.154,0)
 for(let i=0;i<33;i++){
  let a=i*2.4,d=.032+rand()*.094
  ball(group(g,0,.163,0,0,a),m,.052,.19+rand()*.12,.018,0,.108-d*.32,d,d*7,0,0)
 }
}
function warm(g,o,y,str){
 const light=new T.PointLight(o.glow,o.intensity*str,2.4,2)
 light.position.set(0,y,0);g.add(light)
}
function carpet(g,m,accent){
 box(g,m,3.53,.021,2.57,0,.012,0,.012)
 const tex=surface(1216,884,(c,w,h)=>{
  c.clearRect(0,0,w,h);c.strokeStyle='#fff';c.globalAlpha=.8
  for(const [p,d] of [[13,3],[21,1],[29,2],[49,2]]){c.lineWidth=d;c.strokeRect(p,p,w-2*p,h-2*p)}
  c.lineWidth=2.8;c.globalAlpha=.49
  for(let i=0;i<6;i++)for(let j=0;j<4;j++){
   const x=93+i*206,y=85+j*234
   c.beginPath();c.moveTo(x,y-7);c.lineTo(x+6,y);c.lineTo(x,y+7);c.lineTo(x-6,y);c.closePath();c.stroke()
  }
  c.lineWidth=4
  for(const x of [80,w-152])for(let i=0;i<14;i++)for(let k=0;k<3;k++){
    c.beginPath();c.moveTo(x+8*k,65+i*55);c.lineTo(x+22+8*k,82+i*55);c.lineTo(x+8*k,103+i*55);c.stroke()
  }
 })
 mesh(g,new T.PlaneGeometry(3.53,2.57),new T.MeshStandardMaterial({map:tex,color:accent.color,transparent:true,depthWrite:false}),0,.0235,0,-PI/2).castShadow=false
 const fringe=new T.InstancedMesh(new T.BoxGeometry(1,1,1),m,560)
 for(let i=0;i<560;i++)fringe.setMatrixAt(i,new T.Matrix4().makeRotationY(rand()*.2-.1).scale(V(.035+rand()*.03,.007,.005)).setPosition(i<280?-1.78:1.78,.01,(i%280-140)*.009))
 g.add(fringe)
}
export function build(o){
 rng=183
 const g=new T.Group();g.name=o.name;g.userData.id=o.id
 const m=mat(o.color,o.material),part=n=>mat(o.parts[n].color,o.parts[n].material)
 const dark=mat('#30261e'),wood=mat('#a47247','walnut'),brass=mat('#d0a26c','metal'),white=mat('#f1e8d6')
 const t=C[o.kind], [w,h,d]=o.geometry?.size||t.size
 const signs=[-1,1]
 switch(o.kind){
 case 'custom':{
  const forms=group(g)
  for(const p of o.geometry.components){
   const skin=p.key?part(p.key):m
   const [x,y,z]=p.center,[a,b,c]=p.size
   if(p.primitive==='box')box(forms,skin,a,b,c,x,y,z,Math.min(a,b,c)*.045)
   else if(p.primitive==='ellipsoid')ball(forms,skin,a,b,c,x,y,z)
   else cyl(forms,skin,p.primitive==='cone'?.001:a/2,b,x,y,z,a/2).scale.z=c/a
  }
  const bb=new T.Box3().setFromObject(forms),mid=bb.getCenter(V(0,0,0))
  forms.scale.copy(V(w,h,d).divide(bb.getSize(V(0,0,0))))
  forms.position.copy(V(-mid.x,-bb.min.y,-mid.z).multiply(forms.scale))
  shade(g,w*1.42,d*1.48);break
 }
 case 'floor':
  box(g,mat('#805939','walnut'),5.96,.17,4.76,-.07,-.107,-.07,.014)
  box(g,mat('#442f23','walnut'),5.91,.048,4.71,-.07,-.206,-.07,.01)
  box(g,m,5.8,.038,4.6,0,-.019,0,.004);break
 case 'wall':
  box(g,m,5.94,2.98,.14,-.07,1.49,0,0)
  box(g,mat('#ece2d2'),5.8,.102,.035,0,.052,.084,.006)
  box(g,mat('#ede2d1'),5.83,.042,.166,-.009,2.983,.006,.006)
  break
 case 'window': makeWindow(g,m,part('窗框'));break
 case 'curtain': drapes(g,m);break
 case 'picture':art(g,m,part('画框'),o.color);break
 case 'rug':carpet(g,m,part('织纹'));break
 case 'sofa':{
  const base=part('底座')
  box(g,base,2.44,.115,.84,0,.105,-.025,.034)
  for(const i of signs)for(const j of signs)cyl(g,base,.053,.126,i*1.091,.067,j*.349,.043)
  cushion(g,m,2.61,.226,.956,0,.244,0,0,0,0,.1)
  cushion(g,m,2.49,.58,.23,0,.56,-.387,-.116,0,0,.112)
  for(const i of signs){
   cushion(g,m,1.04,.213,.81,i*.528,.387,.087,0,0,0,.101)
   cushion(g,m,1.04,.505,.244,i*.526,.655,-.249,-.207,0,.01*i,.119)
   cushion(g,m,.281,.505,.991,i*1.169,.408,.003,0,0,-.03*i,.128)
  }
  cushion(g,part('靠枕'),.45,.45,.164,-.819,.68,.013,-.322,.24,.22,.082)
  cushion(g,part('腰枕'),.48,.443,.169,.837,.673,-.003,-.327,-.24,-.188,.081)
  cushion(g,mat('#ebc390','fabric'),.465,.289,.178,-.553,.6,.156,-.477,.24,-.103,.08)
  shade(g,3.54,1.55,0,0,.005,.82);break
 }
 case 'chair':{
  const f=part('木架')
  for(const i of signs){
   rod(g,f,.034,[i*.388,.039,.395],[i*.378,.564,.248],.043)
   rod(g,f,.032,[i*.39,.04,-.426],[i*.377,.596,.145],.044)
   box(g,f,.089,.054,.75,i*.39,.586,-.025,.026,.042)
   rod(g,f,.033,[i*.381,.291,-.225],[i*.377,.857,-.411],.039)
  }
  box(g,f,.82,.075,.68,0,.289,0,.025,-.126)
  box(g,f,.8,.45,.062,0,.603,-.357,.03,-.34)
  cushion(g,m,.729,.172,.721,0,.391,.029,-.12,0,0,.084)
  cushion(g,m,.729,.515,.171,0,.63,-.241,-.325,0,0,.083)
  shade(g,1.22,1.19,0,0,.031);break
 }
 case 'table':{
  const f=part('桌腿')
  for(let i=0;i<2;i++){
   const x=i===0?-.346:.29
   cyl(g,f,.134,.342,x,.171,0,.146,60)
   for(let j=0;j<35;j++){
    const a=j/35*PI*2
    rod(g,f,.011,[x+.145*Math.cos(a),.008,.145*Math.sin(a)],[x+.134*Math.cos(a),.34,.134*Math.sin(a)])
   }
   shade(g,.62,.56,x,0,.032)
  }
  lathe(g,m,[[0,0],[.658,0],[.691,.005],[.707,.013],[.715,.026],[.714,.044],[.705,.052],[.689,.054],[0,.054]],0,.336).scale.z=.545
  // Planar top UVs keep wood grain continuous across the oval.
  const top=mesh(g,new T.CircleGeometry(.691,68),m,0,.3906,0,-PI/2);top.scale.y=.545
  shade(g,1.995,1.3,0,0,.031,.51);break
 }
 case 'cabinet':{
  for(const i of signs)for(const j of signs)cyl(g,dark,.025,.138,i*.801,.069,j*.165,.018)
  box(g,m,w,.469,d,0,.375,0,.018)
  for(const i of signs){
   box(g,part('柜门'),.544,.405,.034,i*.624,.37,.236,.008)
   for(let j=0;j<22;j++)box(g,m,.012,.395,.017,i*.624+(j-10.5)*.024,.37,.254,.005)
   ball(g,brass,.032,.032,.031,i*.433,.37,.277)
  }
  box(g,dark,.7,.403,.036,0,.37,.223,.001)
  const covers=['#bf6231','#e7d9bd','#b1a080','#39403b','#965025','#d2924b','#555842','#e1d4bb']
  for(let j=0;j<18;j++){
   const H=.235+rand()*.118,x=-.302+j*.031
   box(g,mat(covers[Math.floor(rand()*8)]),.028,H,.1,x,.17+H/2,.207,.002,0,0,-.034)
   box(g,brass,.019,.006,.005,x,.22,.259,0)
  }
  shade(g,2.48,1.03,0,0,.006,.77);break
 }
 case 'ottoman':
  cyl(g,wood,.223,.075,0,.039,0,.217)
  lathe(g,m,[[0,.06],[.27,.06],[.302,.075],[.324,.113],[.33,.2],[.328,.304],[.315,.351],[.285,.38],[.211,.39],[0,.4]])
  for(const y of [.122,.315])ring(g,m,.327,.005,0,y,0)
  shade(g,1.01,.98,0,0,.031,.8);break
 case 'plant':tree(g,m,part('花盆'));shade(g,.83,.83);break
 case 'smallPlant':smallPlant(g,m,part('花盆'));break
 case 'lamp':{
  const pole=part('支架')
  cyl(g,pole,.185,.035,0,.018,0,.19)
  cyl(g,pole,.014,1.48,0,.75,0);cyl(g,brass,.025,.14,0,1.106,0)
  const paper=m.clone();paper.emissive=new T.Color(o.glow).multiplyScalar(.46*o.intensity)
  ball(g,paper,.58,.585,.58,0,1.384,0)
  for(let i=0;i<31;i++){
   const a=PI*(i+1)/32
   ring(g,mat('#b48b5c'),.29*Math.sin(a),.00163,0,1.384+.292*Math.cos(a),0)
  }
  cyl(g,pole,.047,.022,0,1.671,0)
  warm(g,o,1.205,2.6);shade(g,.66,.72);break
 }
 case 'deskLamp': {
  lathe(g,part('底座'),[[0,0],[.088,0],[.09,.012],[.061,.03],[.044,.079],[.036,.246],[0,.256]])
  lathe(g,m,[[0,.241],[.166,.241],[.166,.251],[.158,.297],[.135,.343],[.097,.378],[.05,.396],[0,.4]])
  cyl(g,mat(o.glow,'matte',{emissive:o.glow,emissiveIntensity:o.intensity}),.154,.007,0,.239,0)
  warm(g,o,.209,.52);break
 }
 case 'books':{
  for(const [i,color] of [white,m,mat('#ded6c1')].entries()){
   const a=group(g,0,.013+i*.027,0,0,.123*(1-i))
   box(a,mat('#ded2b6'),.314,.02,.237,0,0,0,.002)
   for(const sign of signs)box(a,color,.326,.003,.245,0,.0115*sign,0,.001)
   box(a,color,.009,.024,.245,-.161,0,0,.003)
  }
  const t=surface(390,290,(c,w,h)=>{
   c.fillStyle='#c4af8a';c.fillRect(0,0,w,h);c.fillStyle='#34322c';c.font='78px Georgia';c.fillText('FORM',20,90)
   c.fillRect(24,139,200,132);c.fillStyle='#a65730';c.beginPath();c.arc(226,189,76,0,2*PI);c.fill()
  })
  mesh(g,new T.PlaneGeometry(.32,.24),new T.MeshBasicMaterial({map:t}),0,.082,0,-PI/2,0,-.123);break
 }
 case 'cup':
  lathe(g,m,[[0,0],[.037,0],[.048,.012],[.052,.097],[.05,.102],[.046,.101],[.042,.016],[0,.015]])
  cyl(g,mat('#421d0c','ceramic'),.047,.003,0,.087,0)
  line(g,m,.008,[[.047,.083,0],[.084,.086,0],[.087,.053,0],[.051,.031,0]])
  shade(g,.18,.15);break
 case 'vase':
  lathe(g,m,[[0,0],[.069,0],[.081,.01],[.109,.101],[.1,.151],[.083,.194],[.048,.234],[.041,.275],[.042,.31],[.038,.31],[.035,.255],[0,.22]])
  for(let i=0;i<8;i++){
   const x=rand()*.33-.165,z=rand()*.19-.095,b=.49+rand()*.19
   rod(g,wood,.002,[0,.213,0],[x,b,z])
   for(let k=0;k<6;k++)ball(g,mat('#7b7847'),.037,.071,.009,x*(.45+k*.11),.41+(b-.41)*k/5,z*(.45+k*.11),rand(),i*.8,k%2?1:-1)
  }break
 case 'player':
  box(g,m,.44,.064,.35,0,.037,0,.009)
  cyl(g,dark,.157,.016,-.034,.077,0)
  for(let i=0;i<11;i++)ring(g,mat('#4c4742','metal'),.067+i*.0077,.0011,-.034,.086,0)
  cyl(g,mat('#d79c59'),.053,.005,-.034,.085,0)
  cyl(g,brass,.017,.025,.171,.08,-.119)
  rod(g,brass,.006,[.171,.091,-.119],[.148,.096,.088])
  box(g,white,.024,.018,.041,.15,.091,.1);break
 case 'stand':case 'stool':
  cyl(g,m,w/2,.057,0,h-.0285,0)
  if(o.kind==='stand')lathe(g,m,[[0,0],[.174,0],[.184,.026],[.129,.044],[.07,.104],[.064,.434],[.165,.494],[0,.495]])
  else for(let j=0;j<3;j++){const a=j*2.094;rod(g,m,.023,[.192*Math.cos(a),.01,.192*Math.sin(a)],[.13*Math.cos(a),.435,.13*Math.sin(a)],.03)}
  shade(g,.75,.75);break
 case 'bench':case 'desk':
  box(g,m,w,.055,d,0,h-.0275,0,.025)
  for(const i of signs)for(const j of signs)rod(g,m,.025,[i*(w/2-.052),.01,j*(d/2-.052)],[i*(w/2-.09),h-.054,j*(d/2-.09)],.04)
  shade(g,w*1.36,d*1.6);break
 case 'bowl':
  lathe(g,m,[[0,0],[.083,0],[.084,.012],[.14,.052],[.16,.085],[.154,.09],[.13,.062],[.08,.025],[0,.025]])
  for(let i=0;i<5;i++)ball(g,mat(i%2?'#e89233':'#de973e'),.099,.094,.097,.08*Math.cos(i*1.26),.085,.08*Math.sin(i*1.26));break
 case 'candle':
  cyl(g,m,.057,.142,0,.071,0)
  cyl(g,dark,.002,.017,0,.15,0)
  if(o.intensity>0)ball(g,mat(o.glow,'matte',{emissive:o.glow,emissiveIntensity:2}),.013,.035,.013,0,.171,0)
  warm(g,o,.186,.17);break
 case 'monitor':
  box(g,m,.255,.016,.19,0,.008,0);box(g,m,.046,.28,.03,0,.146,-.035)
  box(g,m,.58,.341,.038,0,.286,0)
  box(g,mat('#1f2630','metal'),.555,.315,.012,0,.286,.018);break
 case 'speaker':
  box(g,m,w,h,d,0,h/2,0)
  for(const [y,r] of [[.113,.079],[.26,.036]]){
    cyl(g,dark,r,.018,0,y,.116).rotation.x=PI/2
    ring(g,brass,r,.003,0,y,.126).rotation.x=0
    ball(g,mat('#222322'),r,r,.04,0,y,.126)
  }break
 case 'cushion':cushion(g,m,w,h,d,0,h/2,0);break
 case 'bed':
  box(g,wood,w,.235,d,0,.155,0,.055)
  cushion(g,m,w,.727,.15,0,.612,-.974)
  cushion(g,white,w-.05,.233,d-.162,0,.383,.08)
  cushion(g,m,w,.15,1.44,0,.526,.338)
  for(const i of signs)cushion(g,part('靠枕'),.777,.16,.475,i*.428,.568,-.62,.19)
  shade(g,2.57,2.78);break
 default:throw Error('该资产还不能渲染')
 }
 if(t.small&&o.kind!=='cup')shade(g,w*1.45,d*1.42,0,0,.0018,.48)
 return g
}
export function release(g){
 g.traverse(o=>{
  o.geometry?.dispose()
  if(o.isInstancedMesh)o.dispose()
  if(o.material&&!Array.from(common.values()).includes(o.material)){
   const tx=o.material.map
   if(tx&&tx!==aoTex&&!Object.values(textures).find(v=>v.map===tx))tx.dispose()
   o.material.dispose()
  }
 })
}
