import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';

function baseViewer(host, background = '#17151b') {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(background);
  const camera = new THREE.PerspectiveCamera(42, 1, .001, 10000);
  const renderer = new THREE.WebGLRenderer({antialias:true, alpha:false});
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  // The drawing buffer includes devicePixelRatio; CSS must stay in layout pixels.
  // setSize(..., false) otherwise leaves the larger intrinsic canvas size visible.
  Object.assign(renderer.domElement.style,{display:'block',width:'100%',height:'100%'});
  host.replaceChildren(renderer.domElement);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = false;
  let closed = false, frame = null;
  const draw = () => {
    if(closed || frame !== null)return;
    frame = requestAnimationFrame(() => {frame = null;if(!closed)renderer.render(scene,camera);});
  };
  const resize = () => {
    if(!host.clientWidth || !host.clientHeight || closed)return;
    renderer.setSize(host.clientWidth,host.clientHeight,false);
    camera.aspect=host.clientWidth/host.clientHeight;camera.updateProjectionMatrix();draw();
  };
  const observer = new ResizeObserver(resize);observer.observe(host);
  controls.addEventListener('change',draw);
  let extraDispose = () => {};
  function dispose(){
    if(closed)return;closed=true;
    observer.disconnect();controls.dispose();if(frame!==null)cancelAnimationFrame(frame);
    extraDispose();
    const materials=new Set(),textures=new Set();
    scene.traverse(node=>{node.geometry?.dispose();if(node.material)(Array.isArray(node.material)?node.material:[node.material]).forEach(m=>materials.add(m));});
    for(const m of materials){Object.values(m).filter(v=>v?.isTexture).forEach(t=>textures.add(t));m.dispose();}
    for(const t of textures){t.dispose();t.source?.data?.close?.();}
    renderer.dispose();renderer.forceContextLoss();renderer.domElement.remove();
  }
  return {scene,camera,renderer,controls,draw,resize,dispose,setExtraDispose(fn){extraDispose=fn;}};
}

export async function openAsset(host,url){
  const v=baseViewer(host);
  try{
    const room=new RoomEnvironment();const pmrem=new THREE.PMREMGenerator(v.renderer);
    const environment=pmrem.fromScene(room);room.dispose();pmrem.dispose();
    v.scene.environment=environment.texture;v.setExtraDispose(()=>environment.dispose());
    v.scene.add(new THREE.HemisphereLight(0xffecda,0x747087,2));
    const light=new THREE.DirectionalLight(0xffecd6,3);light.position.set(3,5,4);v.scene.add(light);
    const gltf=await new GLTFLoader().loadAsync(url);
    const root=gltf.scene;v.scene.add(root);
    const bounds=new THREE.Box3().setFromObject(root),size=bounds.getSize(new THREE.Vector3()),center=bounds.getCenter(new THREE.Vector3());
    root.position.sub(center);
    const radius=Math.max(size.x,size.y,size.z)*.65;
    const distance=radius/Math.tan(THREE.MathUtils.degToRad(v.camera.fov/2));
    v.camera.near=Math.max(radius/1000,.0001);v.camera.far=Math.max(radius*1000,100);v.camera.updateProjectionMatrix();
    v.controls.minDistance=radius*.6;v.controls.maxDistance=distance*5;
    function reset(){v.camera.position.set(distance*.75,distance*.36,distance);v.controls.target.set(0,0,0);v.controls.update();v.resize();}
    reset();let faces=0;root.traverse(node=>{if(node.isMesh)faces+=(node.geometry.index?.count||node.geometry.attributes.position.count)/3;});
    function snapshot(){v.renderer.render(v.scene,v.camera);return v.renderer.domElement.toDataURL('image/jpeg',.85);}
    return {...v,reset,snapshot,faces:Math.round(faces)};
  }catch(e){v.dispose();throw e;}
}

export async function openPanorama(host,url){
  const v=baseViewer(host);
  try{
    const texture=await new THREE.TextureLoader().loadAsync(url);texture.colorSpace=THREE.SRGBColorSpace;
    texture.mapping=THREE.EquirectangularReflectionMapping;v.scene.background=texture;
    v.renderer.toneMapping=THREE.NoToneMapping;
    v.camera.fov=70;v.camera.position.set(.001,0,0);v.controls.target.set(0,0,0);
    v.controls.enablePan=false;v.controls.enableZoom=false;v.controls.rotateSpeed=-.4;
    v.controls.update();v.resize();v.setExtraDispose(()=>texture.dispose());
    return v;
  }catch(e){v.dispose();throw e;}
}

export async function openWorld(host,item){
  if(item.kind==='panorama')return openPanorama(host,item.panorama);
  if(item.kind==='marble')return openMarble(host,item);
  const v=baseViewer(host,'#111116');
  try{
    const info=item.result;
    if(!item.photo||!(item.world_id||item.id))throw Error('This memory is missing its photo or world record.');
    const prefix=item.kind==='legacy'?`/file/${item.photo}/${item.world_id||item.id}/`:`/api/studio/files/${item.photo}/worlds/${item.world_id||item.id}/`;
    const {SparkRenderer,SplatMesh}=await import('/spark/spark.module.min.js');
    const spark=new SparkRenderer({renderer:v.renderer,onDirty:v.draw});
    const splats=new SplatMesh({url:prefix+'environment.spz'});
    splats.applyMatrix4(new THREE.Matrix4().set(...info.worldToCapture.flat()));
    v.scene.add(spark,splats);
    const entries=info.objects||[{file:'object.glb',transform:info.objectToCapture}];
    const loader=new GLTFLoader();
    v.setExtraDispose(()=>{splats.dispose();spark.dispose();});
    await Promise.all([splats.initialized,...entries.map(async object=>{
      const root=(await loader.loadAsync(prefix+object.file)).scene;
      root.applyMatrix4(new THREE.Matrix4().set(...object.transform.flat()));v.scene.add(root);
    })]);
    v.renderer.toneMapping=THREE.NoToneMapping;
    v.scene.add(new THREE.HemisphereLight(0xfff4e9,0x777781,2.5));
    const light=new THREE.DirectionalLight(0xffffff,1.5);light.position.set(2,4,3);v.scene.add(light);
    const room=new RoomEnvironment(),pmrem=new THREE.PMREMGenerator(v.renderer),env=pmrem.fromScene(room);
    room.dispose();pmrem.dispose();v.scene.environment=env.texture;
    v.camera.fov=info.verticalFov;v.controls.minDistance=info.distance*.08;v.controls.maxDistance=info.distance*4;
    function reset(){v.camera.position.set(0,0,0);v.controls.target.set(0,0,-info.distance);v.controls.update();v.resize();}
    reset();v.setExtraDispose(()=>{splats.dispose();spark.dispose();env.dispose();});
    return {...v,reset};
  }catch(e){v.dispose();throw e;}
}

async function openMarble(host,item){
  const v=baseViewer(host,'#17171a');
  try{
    const {SparkRenderer,SplatMesh}=await import('/spark/spark.module.min.js');
    const spark=new SparkRenderer({renderer:v.renderer,onDirty:v.draw}),splats=new SplatMesh({url:item.environment});
    splats.rotation.x=Math.PI;
    v.scene.add(spark,splats);v.setExtraDispose(()=>{splats.dispose();spark.dispose();});
    await splats.initialized;v.renderer.toneMapping=THREE.NoToneMapping;
    const box=splats.getBoundingBox(),size=box.getSize(new THREE.Vector3());
    const radius=Math.max(2,Math.min(20,size.length()*.2));v.camera.fov=65;v.camera.near=.02;v.camera.far=2000;
    v.controls.minDistance=.1;v.controls.maxDistance=Math.max(15,radius*3);v.controls.enablePan=true;
    function reset(){v.camera.position.set(0,0,.05);v.controls.target.set(0,0,-Math.min(radius,4));v.controls.update();v.resize();}
    reset();return {...v,reset};
  }catch(error){v.dispose();throw error;}
}
