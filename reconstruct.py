"""Convert one registered RGB/depth pair to background and removable GLB nodes."""
from io import BytesIO
import re

import cv2
import numpy as np
from PIL import Image
import trimesh
from trimesh.visual.material import PBRMaterial
from trimesh.visual.texture import TextureVisuals

from vision import inverse_depth, bbox, read_rgb, repair


def material(rgb):
    return PBRMaterial(baseColorTexture=Image.fromarray(rgb), metallicFactor=0,
                       roughnessFactor=1, doubleSided=True)


def surface(rgb, z, mask=None):
    h, w = z.shape
    # Use extra samples on small objects while keeping the background inexpensive.
    x,y,bw,bh = bbox(mask) if mask is not None else (0,0,w,h)
    nx, ny = min(bw, 250), min(bh, 250)
    px, py = np.meshgrid(np.linspace(x, x+bw-1, nx).round().astype(int),
                         np.linspace(y, y+bh-1, ny).round().astype(int))
    depths = z[py, px]
    focal = max(w,h)*.9
    verts = np.stack(((px-(w-1)/2)*depths/focal, ((h-1)/2-py)*depths/focal, -depths), axis=-1).reshape(-1,3)
    uv = np.stack(((px+.5)/w, 1-(py+.5)/h), axis=-1).reshape(-1,2)
    valid = mask[py,px].ravel()>0 if mask is not None else np.ones(nx*ny, dtype=bool)
    grid = np.arange(nx*ny).reshape(ny,nx)
    a,b,c,d = [part.ravel() for part in (grid[:-1,:-1],grid[:-1,1:],grid[1:,:-1],grid[1:,1:])]
    faces = np.vstack((np.column_stack((a,c,b)),np.column_stack((b,c,d))))
    faces = faces[valid[faces].all(axis=1)]
    if mask is not None and len(faces):
        # Close the observed surface. Its reverse is an approximation from one view.
        thickness = np.clip(min(bw,bh)*np.median(depths.ravel()[valid])/focal*.28, .015, .55)
        back = verts.copy()
        back[:,2] = min(verts[valid,2]) - thickness
        edges = np.concatenate([faces[:,[0,1]], faces[:,[1,2]], faces[:,[2,0]]])
        _, first, counts = np.unique(np.sort(edges,axis=1),axis=0,return_index=True,return_counts=True)
        u,v = edges[first[counts==1]].T
        off = len(verts)
        faces = np.vstack((faces, faces[:,::-1]+off, np.column_stack((v,u,u+off)), np.column_stack((v,u+off,v+off))))
        verts = np.vstack((verts,back))
        uv = np.vstack((uv,uv))
    if not len(faces):
        raise ValueError("轮廓过细，无法生成网格。请重新选择或放大目标物件。")
    mesh = trimesh.Trimesh(vertices=verts,faces=faces,process=False,
                           visual=TextureVisuals(uv=uv,material=material(rgb)))
    mesh.remove_unreferenced_vertices()
    return mesh


def object_surface(photo,depth,mask):
    # A few background pixels along a segmentation edge can otherwise pull a
    # vertex metres behind its neighbour when the object is lifted sideways.
    counts,labels,stats,_=cv2.connectedComponentsWithStats(mask)
    kept=np.flatnonzero(stats[1:,cv2.CC_STAT_AREA]>=max(4,np.count_nonzero(mask)*.003))+1
    selected=(np.isin(labels,kept)*255).astype(np.uint8) if len(kept) else mask
    x,y,w,h=bbox(selected)
    interior=cv2.erode(selected,np.ones((5,5),np.uint8))>0
    if not interior.any(): interior=selected>0
    weight=interior.astype(np.float32)
    blurred=cv2.GaussianBlur(weight,(0,0),3)
    smoothed=cv2.GaussianBlur(depth*weight,(0,0),3)/np.maximum(blurred,.0001)
    median=np.median(depth[interior])
    low,high=np.percentile(depth[interior],[5,95])
    span=max(w,h)*median/(.9*max(photo.shape[:2]))
    lo=min(median,max(low,median-span*.32))
    hi=max(median,min(high,median+span*.32))
    z=np.clip(np.where(blurred>.001,smoothed,median),lo,hi)
    return surface(photo,z,selected)


def background_and_depth(photo, mask):
    h,w = mask.shape
    # Repair soft mask edges, leaving all unmasked source pixels intact.
    radius = max(2,round(min(h,w)*.009))
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(radius*2+1,radius*2+1))
    removed = cv2.dilate(mask,kernel)
    clean = repair(photo, removed)
    raw = inverse_depth(photo)
    bg_raw = inverse_depth(clean)
    stable = removed==0
    anchors = np.percentile(raw[stable], [10,90])
    bg_anchors = np.percentile(bg_raw[stable], [10,90])
    align = (anchors[1]-anchors[0]) / max(.001,bg_anchors[1]-bg_anchors[0])
    bg_raw = (bg_raw-bg_anchors[0])*align + anchors[0]
    lo,hi = np.percentile(raw,[2,98])
    def to_z(d):
        return 1 / (.20 + .80*np.clip((d-lo)/max(.001,hi-lo),0,1))
    object_z, background_z = to_z(raw), to_z(bg_raw)
    # A repaired background must sit beyond the object in the capture view.
    background_z=np.where(mask>0,np.maximum(background_z,object_z+.04),background_z)
    return clean, object_z, background_z


COLORS = {"红":(190,54,47),"蓝":(57,103,169),"绿":(80,135,88),
          "黄":(219,180,69),"紫":(137,85,146),"橙":(216,123,56),"粉":(212,145,162)}


def local_appearance(photo, description):
    match = re.search(r"(?:改成|换成|改为|变成|设为|颜色为)\s*([红蓝绿黄紫橙粉])",description)
    if not match:
        return photo
    lum = cv2.cvtColor(photo,cv2.COLOR_RGB2GRAY)[:,:,None]/255.
    return np.uint8(np.clip(np.asarray(COLORS[match[1]])*(.25+lum*1.05),0,255))


def place_generated(glb, source_proxy):
    imported = trimesh.load(BytesIO(glb),file_type="glb",force="scene",process=False)
    # Flatten node transforms individually, retaining each mesh's material and UVs.
    parts = list(imported.dump())
    if not parts:
        raise ValueError("云端返回了没有网格的物件。")
    bounds = np.array([m.bounds for m in parts])
    low, high = bounds[:,0].min(axis=0), bounds[:,1].max(axis=0)
    size = high-low
    target = source_proxy.bounds
    scale = min((target[1,0]-target[0,0])/max(1e-6,size[0]),
                (target[1,1]-target[0,1])/max(1e-6,size[1]))
    for m in parts:
        m.apply_translation(-(low+high)/2)
        m.apply_scale(scale)
        m.apply_translation(target.mean(axis=0))
    return parts


def pano_sphere(image):
    # Hunyuan's generated panorama supplies the distant surroundings only.
    uu,vv = np.meshgrid(np.linspace(0,1,97),np.linspace(.0001,.9999,49))
    lon, lat = (uu-.5)*2*np.pi,(vv-.5)*np.pi
    verts = 30*np.stack((np.sin(lon)*np.cos(lat),np.sin(lat),-np.cos(lon)*np.cos(lat)),axis=-1).reshape(-1,3)
    g = np.arange(uu.size).reshape(uu.shape)
    faces=np.vstack([np.column_stack([s.ravel() for s in tri]) for tri in
                     ((g[:-1,:-1],g[1:,:-1],g[:-1,1:]),(g[:-1,1:],g[1:,:-1],g[1:,1:]))])
    return trimesh.Trimesh(vertices=verts,faces=faces,process=False,
                           visual=TextureVisuals(uv=np.column_stack((uu.ravel(),vv.ravel())),material=material(image)))


def build(photo_path, mask_path, dest, name, description, mode, edited, progress):
    photo, mask = read_rgb(photo_path), np.array(Image.open(mask_path).convert("L"))
    progress("估计照片深度，修补物件后方的背景")
    clean, z, bg_z = background_and_depth(photo,mask)
    Image.fromarray(clean).save(dest/"background.jpg", quality=93)
    bg = surface(clean,bg_z)
    proxy = object_surface(local_appearance(photo,description),z,mask)
    world = trimesh.Scene()
    world.add_geometry(bg,node_name="environment",geom_name="environment")
    parts = [proxy]
    if mode == "cloud":
        from provider import cloud_assets
        model, panorama = cloud_assets(photo,mask,clean,description,edited,dest,progress)
        parts = place_generated(model,proxy)
        world.add_geometry(pano_sphere(panorama),node_name="surroundings",geom_name="surroundings")
    progress("对齐物件与原始视角，导出组合场景")
    item = trimesh.Scene()
    world.graph.update(frame_to="memory-object",matrix=np.eye(4))
    for index,part in enumerate(parts):
        node = f"piece-{index}"
        world.add_geometry(part,node_name=node,geom_name=node,parent_node_name="memory-object")
        item.add_geometry(part,node_name=node)
    world.metadata.update({"objectName":name,"description":description,"method":mode})
    world.export(dest/"scene.glb")
    item.export(dest/"object.glb")
    h,w = mask.shape
    bounds = proxy.bounds
    return {"name":name, "description":description, "mode":mode, "aspect":w/h,
            "verticalFov":float(np.rad2deg(2*np.arctan(h/(2*.9*max(w,h))))),
            "distance":float(-bounds.mean(axis=0)[2]), "lift":float(np.ptp(bounds[:,1])*.55),
            "origin":[0,0,0],"objectNode":"memory-object"}
