import * as T from 'three'
import {OrbitControls} from './vendor/OrbitControls.js'
import {TransformControls} from './vendor/TransformControls.js'
import {HDRLoader} from './vendor/HDRLoader.js'
import {GLTFExporter} from './vendor/GLTFExporter.js'
import {C} from './catalog.js'
import {get} from './engine.js'
import {build,release,loadMaterials} from './models.js'
const v=(...x)=>new T.Vector3(...x),deg=Math.PI/180
const axisColors=['#fc7b71','#94d49b','#85aeff']
const bgShader={
 vertexShader:'varying vec2 vUv; void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}',
 fragmentShader:`uniform sampler2D tDepth; uniform sampler2D tColor; uniform sampler2D tPick; uniform float highlight; uniform vec2 texel; uniform float metre; uniform float range;
 varying vec2 vUv;
 float D(vec2 off){return texture2D(tDepth,vUv+off*texel).x*range;}
 void main(){
 vec4 base=texture2D(tColor,vUv);
 if(base.a<.001)discard;
 float z=D(vec2(0.)),occ=0.;
 if(z<range-.01){
  vec2 dir=vec2(.798,.603);
  for(int i=0;i<12;i++){
    dir=mat2(.36236,.93204,-.93204,.36236)*dir;
    float radius=1.5+float(i*i)*.00175*metre;
    vec2 s=round(dir*radius);
    float a=(z-D(s))*metre/radius, b=(z-D(-s))*metre/radius;
    float slope=(a+b)*.5;
    float fall=1.-smoothstep(1.,5.,max(abs(a),abs(b)));
    occ+=smoothstep(.04,1.,slope)*fall*(1.-.49*float(i)/12.);
  }
 }
 vec3 rgb=base.rgb/max(base.a,.0001);
 rgb *= exp(-occ*vec3(.11,.129,.154));
 rgb=rgb*(2.51*rgb+.03)/(rgb*(2.43*rgb+.59)+.14);
 if(highlight>0.){
   float mask=texture2D(tPick,vUv).r;
   float edge=0.;
   for(int i=0;i<8;i++){
    vec2 offset=vec2(cos(float(i)*.7854),sin(float(i)*.7854))*texel*highlight;
    edge=max(edge,texture2D(tPick,vUv+offset).r-mask);
   }
   rgb=mix(rgb,vec3(1.,.277,.035),smoothstep(.08,.83,edge));
 }
 gl_FragColor=vec4(clamp(rgb,0.,1.),base.a);
 #include <colorspace_fragment>
 }`
}
export async function initView(container,handlers){
 const renderer=new T.WebGLRenderer({alpha:true,antialias:true,premultipliedAlpha:false,preserveDrawingBuffer:true,powerPreference:'high-performance'})
 const el=renderer.domElement;container.prepend(el);el.id='world'
 renderer.setClearColor(0,0)
 renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFShadowMap
 const scene=new T.Scene(),root=new T.Group(),overlay=new T.Scene()
 const [hdr]=await Promise.all([new HDRLoader().loadAsync('./assets/studio_garden_hdri.hdr'),loadMaterials()])
 hdr.mapping=T.EquirectangularReflectionMapping
 scene.environment=hdr;scene.environmentIntensity=.29;scene.add(root)
 const cam=new T.OrthographicCamera(-4,4,4,-4,.1,80)
 const orbit=new OrbitControls(cam,el); orbit.enableDamping=false
 orbit.minZoom=.39;orbit.maxZoom=6
 orbit.maxPolarAngle=Math.PI/2-.011
 const target=v(0,1.32,0),home=v(.65,.719,1).normalize()
 const go=(direction,zoom=1,center=target)=>{cam.position.copy(center).addScaledVector(direction.clone().normalize(),18);orbit.target.copy(center);cam.zoom=zoom;cam.updateProjectionMatrix();orbit.update()}
 go(home)
 const sun=new T.DirectionalLight('#fff0de',2.45)
 sun.position.set(-6,4.75,2.7);sun.castShadow=true
 Object.assign(sun.shadow.camera,{left:-4.6,right:4.6,top:4.7,bottom:-4.7,near:.25,far:18})
 sun.shadow.camera.updateProjectionMatrix()
 sun.shadow.mapSize.set(2048,2048);sun.shadow.bias=-.0002;sun.shadow.normalBias=.015;sun.shadow.radius=3.1
 const fill=new T.DirectionalLight('#fff4df',.66);fill.position.set(3,7,5)
 const hemi=new T.HemisphereLight('#fff7ed','#e0a777',.83)
 scene.add(sun,fill,hemi)
 const grid=new T.Mesh(new T.PlaneGeometry(160,160),new T.ShaderMaterial({
   transparent:true,depthWrite:false,uniforms:{uAlpha:{value:1}},
   vertexShader:'varying vec2 p;void main(){p=position.xy;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
   fragmentShader:`varying vec2 p;uniform float uAlpha;
   void main(){vec2 v=p*2.;vec2 f=abs(fract(v-.5)-.5)/fwidth(v);
   float lines=1.-min(min(f.x,f.y),1.);float fade=1.-smoothstep(3.7,11.,length(p));
   float dist=length(max(abs(p)-vec2(2.73,2.11),0.));float sh=.36*exp(-4.5*dist);
   float lineAlpha=lines*.095*fade*uAlpha;
   vec3 ink=mix(vec3(.118,.089,.061),vec3(.03,.017,.008),smoothstep(0.,.08,sh));
   gl_FragColor=vec4(ink,max(lineAlpha,sh));
   }`
 }))
 grid.rotation.x=-Math.PI/2;grid.position.y=-.238;scene.add(grid)
 const targetRT=new T.WebGLRenderTarget(2,2,{samples:4,type:T.HalfFloatType})
 const mask=new T.WebGLRenderTarget(2,2,{samples:2})
 const solid=new T.MeshBasicMaterial({color:0xffffff,side:T.DoubleSide})
 targetRT.depthTexture=new T.DepthTexture(2,2,T.UnsignedIntType)
 const uniforms={tPick:{value:mask.texture},highlight:{value:0},tDepth:{value:targetRT.depthTexture},tColor:{value:targetRT.texture},texel:{value:new T.Vector2()},metre:{value:1},range:{value:79.9}}
 const pass=new T.Mesh(new T.PlaneGeometry(2,2),new T.ShaderMaterial({...bgShader,uniforms,depthTest:false,depthWrite:false}))
 pass.frustumCulled=false
 const quadCam=new T.Camera()
 const axis=document.querySelector('#axes')
 const transform=new TransformControls(cam,el)
 transform.setSize(.72);overlay.add(transform.getHelper())
 let nodes=new Map(),selected=null,tool='pick',state,drag=null,gridVisible=true,drawPending=0,highlight=false
 function updateBox(){
  const obj=nodes.get(selected)
  const item=get(state,selected)
  const enabled=obj?.visible&&item&&!C[item.kind].fixed
  highlight=!!(enabled&&tool!=='pan')
  for(const n of nodes.values())n.traverse(t=>{
   if(n===obj&&!t.userData.decor)t.layers.enable(4)
   else t.layers.disable(4)
  })
  if(enabled&&!item.locked&&['translate','scale','rotate'].includes(tool)){
   if(transform.object!==obj)transform.attach(obj)
   transform.setMode(tool)
   transform.showX=tool!=='rotate';transform.showY=tool!=='translate';transform.showZ=tool!=='rotate'
  }else transform.detach()
 }
 function resize(){
  const w=container.clientWidth,h=container.clientHeight
  if(!w||!h)return
  const ratio=Math.min(1.65,devicePixelRatio,Math.sqrt(2650000/(w*h)))
  renderer.setPixelRatio(ratio);renderer.setSize(w,h,false)
  targetRT.setSize(el.width,el.height);mask.setSize(el.width,el.height);uniforms.texel.value.set(1/el.width,1/el.height)
  // Fit the room inside the mobile layout while keeping the grid edge-to-edge.
  const roomScale=Number(getComputedStyle(container).getPropertyValue('--room-scale'))||1
  const width=Math.max(8.94,8.4*w/h)/roomScale
  cam.left=-width*.5;cam.right=width*.5;cam.top=width*.5*h/w;cam.bottom=-cam.top;cam.updateProjectionMatrix();draw()
 }
 function axes(){
  const q=cam.quaternion.clone().invert()
  const a=[v(1,0,0),v(0,1,0),v(0,0,1)].flatMap((p,i)=>[1,-1].map(sign=>({i,sign,dir:p.clone().multiplyScalar(sign).applyQuaternion(q)})))
  const pts=a.sort((a,b)=>a.dir.z-b.dir.z).map(({dir,i,sign})=>{
   const x=42+dir.x*31,y=42-dir.y*31,color=axisColors[i]
   return '<g data-axis="'+i+'" data-sign="'+sign+'"><path d="M42 42 L'+x+' '+y+'" stroke="'+color+'" stroke-opacity="'+(sign<0?.35:.9)+'" stroke-width="1.5"/><circle cx="'+x+'" cy="'+y+'" r="'+(sign<0?3.2:8.5)+'" fill="'+color+'" opacity="'+(sign<0?.55:1)+'"/>'+(sign===1?'<text x="'+x+'" y="'+(y+3.3)+'" text-anchor="middle" font-size="10" fill="#1a1c20" font-weight="700">'+'XYZ'[i]+'</text>':'')+'</g>'
  });axis.innerHTML=pts.join('')
 }
 function render(){
  drawPending=0
  container.classList.toggle('closeup',cam.zoom>1.16)
  uniforms.highlight.value=highlight?1.7*renderer.getPixelRatio():0
  if(highlight){
   renderer.setRenderTarget(mask);renderer.autoClear=true
   cam.layers.set(4);scene.overrideMaterial=solid;renderer.shadowMap.enabled=false
   renderer.render(scene,cam)
   cam.layers.set(0);scene.overrideMaterial=null;renderer.shadowMap.enabled=true
  }
  uniforms.metre.value=el.width*cam.zoom/(cam.right-cam.left)
  renderer.autoClear=true;renderer.setRenderTarget(targetRT);renderer.render(scene,cam)
  renderer.setRenderTarget(null);renderer.render(pass,quadCam)
  renderer.autoClear=false;renderer.clearDepth();renderer.render(overlay,cam)
  axes()
 }
 function draw(){if(!drawPending)drawPending=requestAnimationFrame(render)}
 function apply(snapshot,id){
  state=snapshot;selected=id
  for(const [key,obj] of nodes)if(!get(snapshot,key)){
   root.remove(obj);release(obj);nodes.delete(key)
  }
  for(const o of snapshot.list){
   const sig=JSON.stringify([o.kind,o.color,o.material,o.parts,o.intensity,o.glow,o.geometry])
   let obj=nodes.get(o.id)
   if(!obj||obj.signature!==sig){
    if(obj){root.remove(obj);release(obj)}
    obj=build(o);obj.signature=sig;nodes.set(o.id,obj);root.add(obj)
   }
   obj.name=o.name;obj.visible=o.visible
   let ancestor=get(state,o.parent)
   while(ancestor){obj.visible&&=ancestor.visible;ancestor=get(state,ancestor.parent)}
   obj.position.set(o.x,o.y,o.z);obj.scale.setScalar(o.s);obj.rotation.set(0,o.yaw*deg,0)
  }
  const k=snapshot.env.intensity
  sun.intensity=2.38*k;fill.intensity=.51*k;hemi.intensity=.6*k;scene.environmentIntensity=.23*k
  sun.color.set(snapshot.env.color);fill.color.set(snapshot.env.color)
  root.updateMatrixWorld(true);updateBox();draw()
 }
 const ray=new T.Raycaster()
 function hit(e){
  const r=el.getBoundingClientRect()
  ray.setFromCamera(new T.Vector2((e.clientX-r.left)/r.width*2-1,1-(e.clientY-r.top)/r.height*2),cam)
  const results=ray.intersectObjects([...nodes.values()].filter(n=>n.visible),true)
  for(const it of results){
   let n=it.object;if(n.userData.decor)continue
   while(n&&n.parent!==root)n=n.parent
   if(n?.visible)return n.userData.id
  }
  return null
 }
 transform.addEventListener('dragging-changed',e=>{
  orbit.enabled=!e.value
  if(e.value){drag=true;return}
  if(!transform.object||!drag)return
  const a=transform.object, o=get(state,selected)
  const data={x:a.position.x,y:a.position.y,z:a.position.z}
  if(tool==='rotate'){const front=v(0,0,1).applyQuaternion(a.quaternion);data.yaw=Math.atan2(front.x,front.z)/deg}
  if(tool==='scale')data.s=a.scale.toArray().sort((a,b)=>Math.abs(b-o.s)-Math.abs(a-o.s))[0]
  handlers.pose(selected,data)
  setTimeout(()=>drag=false,0)
 })
 transform.addEventListener('change',draw)
 let start
 el.addEventListener('pointerdown',e=>{if(e.button===0)start=[e.clientX,e.clientY]})
 el.addEventListener('pointerup',e=>{
  if(start&&!drag&&e.button===0&&Math.hypot(e.clientX-start[0],e.clientY-start[1])<4&&tool!=='pan')handlers.select(hit(e))
  start=null
 })
 el.addEventListener('dblclick',()=>focus())
 function focus(){
  const o=nodes.get(selected);if(!o){go(home);return}
  const bounds=new T.Box3().setFromObject(o),center=bounds.getCenter(v())
  const zoom=Math.min(5,(cam.top-cam.bottom)*.65/Math.max(...bounds.getSize(v()).toArray()))
  go(cam.position.clone().sub(orbit.target),zoom,center);draw()
 }
 axis.addEventListener('click',e=>{
  const a=e.target.closest('[data-axis]');if(!a)return
  const direction=v();direction.setComponent(+a.dataset.axis,+a.dataset.sign)
  if(direction.y<0)direction.y=1
  go(direction,cam.zoom,orbit.target.clone());draw()
 })
 orbit.addEventListener('change',draw)
 new ResizeObserver(resize).observe(container);resize()
 return {
  apply,focus,
  home(){go(home);draw()},
  top(){go(v(0,1,.001));draw()},
  grid(){gridVisible=!gridVisible;grid.material.uniforms.uAlpha.value=+gridVisible;draw();return gridVisible},
  view(){const p=cam.position.clone().sub(orbit.target);p.y=0;p.normalize();return {right:[p.z,0,-p.x],toward:p.toArray()}},
  mode(m){
   tool=m;el.style.cursor=tool==='pan'?'grab':'default'
   orbit.mouseButtons.LEFT=m==='pan'?T.MOUSE.PAN:T.MOUSE.ROTATE;updateBox();draw()
  },
  shot(){render();return el.toDataURL('image/png')},
  async export(){
   const out=new T.Group(), exported=new Map()
   for(const o of state.list){
    const src=nodes.get(o.id)
    if(!src?.visible)continue
    const cp=src.clone(),decor=[]
    cp.traverse(x=>{if(x.userData.decor)decor.push(x)});decor.forEach(x=>x.removeFromParent())
    cp.userData={id:o.id,kind:o.kind,parent:o.parent};out.add(cp);exported.set(o.id,cp)
   }
   for(const o of state.list)if(o.parent){
    const parent=exported.get(o.parent),child=exported.get(o.id)
    if(parent&&child)parent.attach(child)
   }
   return await new GLTFExporter().parseAsync(out,{binary:true,trs:true,maxTextureSize:1024})
  }
 }
}
