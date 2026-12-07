import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';

export async function openViewer(host, url, info) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xeae9df);
  const premium = Boolean(info.environment);
  const renderer = new THREE.WebGLRenderer({antialias:!premium, preserveDrawingBuffer:false});
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  host.replaceChildren(renderer.domElement);
  const camera = new THREE.PerspectiveCamera(info.verticalFov, 1, premium?info.distance/1000:.025, premium?info.distance*1000:120);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.minDistance = premium?info.distance*.025:.12;
  controls.maxDistance = premium?info.distance*8:12;
  let pendingFrame = null, closed = false;
  const render = () => {
    if (closed || pendingFrame !== null) return;
    pendingFrame = requestAnimationFrame(() => {
      pendingFrame = null;
      renderer.render(scene,camera);
    });
  };
  controls.addEventListener('change', render);
  scene.add(new THREE.HemisphereLight(0xfffdf3,0xcac6b5,2.5));
  const light = new THREE.DirectionalLight(0xffffff,1.1);
  light.position.set(-3,5,4);
  scene.add(light);
  let root, object, splats, spark, lighting, lifted = false;
  function size() {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w,h,false);
    camera.aspect = w/h;
    const halfAngle = THREE.MathUtils.degToRad(info.verticalFov/2);
    camera.fov = THREE.MathUtils.radToDeg(2*Math.atan(Math.tan(halfAngle)*Math.max(1,info.aspect/camera.aspect)));
    camera.updateProjectionMatrix();
    if (premium) {
      const k=info.camera.intrinsics, scale=Math.min(w/k.width,h/k.height);
      const p=camera.projectionMatrix.elements;
      p[0]=2*k.fx*scale/w;
      p[5]=2*k.fy*scale/h;
      p[8]=(k.width-2*k.cx)*scale/w;
      p[9]=(2*k.cy-k.height)*scale/h;
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    }
    render();
  }
  const observer = new ResizeObserver(size);
  observer.observe(host);
  function front() {
    camera.position.set(0,0,0);
    controls.target.set(0,0,-info.distance);
    controls.update();
    size();
  }
  function close() {
    observer.disconnect();
    controls.dispose();
    closed = true;
    if (pendingFrame !== null) cancelAnimationFrame(pendingFrame);
    splats?.dispose();
    spark?.dispose();
    lighting?.dispose();
    const materials = new Set(), textures = new Set();
    root?.traverse(n => {
      n.geometry?.dispose();
      if (n.material) (Array.isArray(n.material)?n.material:[n.material]).forEach(m=>materials.add(m));
    });
    for (const m of materials) {
      Object.values(m).filter(v=>v?.isTexture).forEach(t=>textures.add(t));
      m.dispose();
    }
    for(const t of textures){t.dispose();t.source?.data?.close?.();}
    renderer.dispose();
    renderer.forceContextLoss();
    renderer.domElement.remove();
  }
  try {
    root = (await new GLTFLoader().loadAsync(url)).scene;
    if (premium) {
      const {SparkRenderer,SplatMesh}=await import('/spark/spark.module.min.js');
      spark=new SparkRenderer({renderer,onDirty:render});
      splats=new SplatMesh({url:new URL(info.environment,new URL(url,location.href)).href});
      splats.applyMatrix4(new THREE.Matrix4().set(...info.worldToCapture.flat()));
      scene.add(spark,splats);
      await splats.initialized;
      const lightRoom=new RoomEnvironment();
      const generator=new THREE.PMREMGenerator(renderer);
      lighting=generator.fromScene(lightRoom);
      lightRoom.dispose();generator.dispose();
      scene.environment=lighting.texture;
      object=new THREE.Group();
      root.applyMatrix4(new THREE.Matrix4().set(...info.objectToCapture.flat()));
      object.add(root);scene.add(object);
    } else {
      scene.add(root);
      object = root.getObjectByName(info.objectNode);
      if (!object) throw new Error('场景中缺少独立的物件节点。');
    // Photographic surfaces already contain lighting captured in the image.
    root.traverse(node=>{
      if (!node.isMesh || !node.material?.map) return;
      const old=node.material;
      node.material=new THREE.MeshBasicMaterial({map:old.map,side:THREE.DoubleSide});
      old.dispose();
    });
    }
    front();
  } catch (e) { close(); throw e; }
  return {front, close, visible(value){object.visible=value;render();},
    lift() {
      lifted=!lifted;
      object.position.set(lifted?info.lift*.85:0,lifted?info.lift*.045:0,0);
      render();
      return lifted;
    }};
}
