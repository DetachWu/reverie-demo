"""Compose an Atlas environment with an independently movable object."""
import hashlib
import io
import math
import os
import shutil
import time
import zipfile

import cv2
import numpy as np
import trimesh
from PIL import Image, ImageOps
from scipy.spatial.transform import Rotation

from atlas import camera_grid, camera_matrix, environment
from cloud_io import ProviderError, fetch_file, request, setting
from provider import read_json, store
from vision import repair

RODIN = "https://api.hyper3d.com/api/v2/"


def rodin(route, **kwargs):
    return request("Rodin", "POST", RODIN + route,
                   headers={"Authorization": "Bearer " + setting("RODIN_API_KEY")}, **kwargs).json()


def make_object(job, photo, mask, description, progress, parameters=None):
    target = job / "object.glb"
    if target.exists():
        return target
    progress("Rodin 正在生成独立物件及 PBR 材质")
    statefile = job / "rodin-task.json"
    state = read_json(statefile) if statefile.exists() else {}
    if state.get("unknown"):
        raise ProviderError("Rodin 上次提交未返回任务编号。请在 Hyper3D 控制台核实是否已扣费，再恢复该任务。")
    if not state:
        crop = photo.crop(mask.getbbox()).convert("RGBA")
        crop.putalpha(mask.crop(mask.getbbox()))
        crop = ImageOps.expand(crop, border=max(4, round(max(crop.size)*.07)), fill=(0, 0, 0, 0))
        crop.thumbnail((2400, 2400), Image.Resampling.LANCZOS)
        image = io.BytesIO()
        crop.save(image, "PNG")
        fields = {"tier": "Gen-2.5-Extreme-High", "mesh_mode": "Raw", "quality": "high",
                  "geometry_file_format": "glb", "use_original_alpha": "true", "material": "PBR",
                  "texture_mode": "extreme-high", "prompt": description}
        if parameters:
            fields.update(parameters)
            fields["preview_render"] = "true"
        store(statefile, {"unknown": True})
        try:
            reply = rodin("rodin", files={"images": ("reference.png", image.getvalue(), "image/png")}, data=fields)
        except ProviderError as exc:
            if exc.status in (400, 401, 402, 403, 404, 413, 422, 429):
                store(statefile, {})
            raise
        if reply.get("error") or not reply.get("uuid") or not reply.get("jobs", {}).get("subscription_key"):
            store(statefile, {})
            raise ProviderError("Rodin 拒绝了生成请求，请检查账户权限与输入。")
        state = {"task": reply["uuid"], "subscription": reply["jobs"]["subscription_key"]}
        store(statefile, state)
    deadline, delay = time.monotonic() + 7200, 5
    while time.monotonic() < deadline:
        time.sleep(delay)
        delay = min(delay+5, 30)
        try:
            status = rodin("status", json={"subscription_key": state["subscription"]})
        except ProviderError as exc:
            if exc.status in (429, 502, 503, 504):
                continue
            raise
        states = [job["status"] for job in status.get("jobs", [])]
        if "Failed" in states:
            raise ProviderError("Rodin 生成失败，请在 Hyper3D 控制台检查任务 " + state["task"])
        if states and all(s == "Done" for s in states):
            break
    else:
        raise ProviderError("Rodin 尚在处理，重试可继续查询原任务。")
    files = rodin("download", json={"task_uuid": state["task"]})["list"]
    model = next((f for f in files if f["name"].lower().endswith(".glb")), None)
    if not model:
        raise ProviderError("Rodin 没有返回可独立下载的 GLB。")
    fetch_file("Rodin", model["url"], target)
    if parameters:
        preview = next((f for f in files if f["name"].lower() == "render.jpg"), None)
        preview = preview or next((f for f in files if f["name"].lower().endswith((".jpg", ".png", ".webp"))), None)
        if preview:
            try:
                fetch_file("Rodin", preview["url"], job / "preview.jpg")
            except ProviderError:
                pass  # A missing illustration must not discard a valid model.
    with target.open("rb") as stream:
        if stream.read(4) != b"glTF":
            target.unlink()
            raise ProviderError("Rodin 返回的文件不是有效的 GLB。")
    return target


def fit_object(path, selected, intr, depth):
    # Evaluate a small deterministic surface sample. The downloaded PBR mesh stays intact.
    mesh = trimesh.load_scene(path).to_geometry()
    points, _ = trimesh.sample.sample_surface(mesh, 28000, seed=42)
    ys, xs = np.nonzero(selected)
    x0, x1, y0, y1 = xs.min(), xs.max()+1, ys.min(), ys.max()+1
    width, height = x1-x0, y1-y0
    thumb = 96 / max(width, height)
    shape = (max(2, round(width*thumb)), max(2, round(height*thumb)))
    silhouette = cv2.resize(selected[y0:y1,x0:x1].astype(np.uint8), shape,
                            interpolation=cv2.INTER_NEAREST).astype(bool)
    fx, fy, cx, cy = (intr[k] for k in ("fx", "fy", "cx", "cy"))
    ray = np.array([((x0+x1)/2-cx)/fx, (cy-(y0+y1)/2)/fy, -1.])
    pivot = (points.max(0)+points.min(0))*.5
    centered = points-pivot
    best_score, best = -1, None
    for pitch in (-30, 0, 30):
        for yaw in range(0, 360, 15):
            rot = Rotation.from_euler("xy", [pitch, yaw], degrees=True).as_matrix()
            p = centered @ rot.T
            dims = np.maximum(np.ptp(p, axis=0), 1e-8)
            scale = min(width*depth/(fx*dims[0]), height*depth/(fy*dims[1]))
            center = ray * (depth + np.quantile(p[:,2], .80)*scale)
            # Match the actual perspective extents, including off-axis parallax.
            for _ in range(3):
                q = p*scale + center
                z = np.maximum(-q[:,2], depth*.01)
                u, v = fx*q[:,0]/z+cx, cy-fy*q[:,1]/z
                left, right = np.min(u), np.max(u)
                top, bottom = np.min(v), np.max(v)
                if _ < 2:
                    center[0] += ((x0+x1)-(left+right))*.5*depth/fx
                    center[1] -= ((y0+y1)-(top+bottom))*.5*depth/fy
                    scale *= math.sqrt(width*height/max((right-left)*(bottom-top), 1e-8))
            xx, yy = ((u-x0)*thumb).astype(int), ((v-y0)*thumb).astype(int)
            inside = (xx>=0)&(xx<shape[0])&(yy>=0)&(yy<shape[1])
            raster = np.zeros_like(silhouette, dtype=np.uint8)
            raster[yy[inside],xx[inside]] = 1
            raster = cv2.morphologyEx(raster, cv2.MORPH_CLOSE, np.ones((3,3),np.uint8)).astype(bool)
            intersection = np.count_nonzero(raster & silhouette)
            outside = np.count_nonzero(~inside)/len(points)
            score = intersection/max(1,np.count_nonzero(raster | silhouette)) - outside*.3
            if score > best_score:
                best_score = score
                best = np.eye(4)
                best[:3,:3] = rot*scale
                best[:3,3] = center - best[:3,:3] @ pivot
    return best.tolist()


def make_cube(job, selected, intr, depth):
    cube = trimesh.creation.box()
    cube.visual.face_colors = [84, 151, 193, 255]
    model = job / "object.glb"
    cube.export(model)

    x, y, width, height = cv2.boundingRect(selected.astype(np.uint8))
    fx, fy = intr["fx"], intr["fy"]
    ray = np.array([(x + width/2 - intr["cx"]) / fx, (intr["cy"] - y - height/2) / fy, -1.])
    # Show three faces from the photo viewpoint and fit a uniformly scaled cube to the selection.
    rotation = Rotation.from_euler("xy", [15, 25], degrees=True).as_matrix()
    vertices = cube.vertices @ rotation.T
    offsets = vertices[:, :2] + vertices[:, 2:3] * ray[:2]
    span_x, span_y = np.ptp(offsets, axis=0)
    edge = min(width * depth / (fx * span_x), height * depth / (fy * span_y))
    transform = np.eye(4)
    transform[:3, :3] = rotation * edge
    # Atlas measured visible surface depth. Put the nearest cube corner at that depth.
    transform[:3, 3] = ray * (depth + edge * vertices[:, 2].max())
    return model, transform.tolist()


def read_reference(folder, mask_path):
    source = folder / "source.png"
    with Image.open(source if source.is_file() else folder/"photo.png") as image:
        photo = image.convert("RGB")
    with Image.open(mask_path) as image:
        mask = image.convert("L").resize(photo.size, Image.Resampling.NEAREST)
    return photo, mask


def replace_cube(folder, mask_path, job, source_job, description, progress):
    original = read_json(source_job/"result.json")
    world = source_job/"environment.spz"
    if original["mode"] != "atlas_cube" or not world.is_file() or world.stat().st_size == 0:
        raise ProviderError("找不到已完成的立方体场景和本地环境文件。")
    photo, mask = read_reference(folder, mask_path)
    grid, crop = camera_grid(photo.size, mask.getbbox())
    intr = original["camera"]["intrinsics"]
    if grid != (intr["width"], intr["height"]):
        raise ProviderError("保存的拍摄视角与原照片尺寸不一致。")
    selected = np.asarray(mask.crop(crop).resize(grid, Image.Resampling.NEAREST)) > 127
    model = make_object(job, photo, mask, description, progress)
    progress("正在将 Rodin 模型对齐到原场景")
    transform = fit_object(model, selected, intr, original["distance"])
    manifest = dict(original, mode="premium", description=description, objectToCapture=transform,
                    sourceJob=source_job.name)
    return package_scene(job, world, model, manifest)


def build_premium(folder, mask_path, job, name, description, progress, *, mode="premium"):
    photo, mask = read_reference(folder, mask_path)
    cache = folder / ("atlas-" + hashlib.sha256(mask_path.read_bytes()).hexdigest()[:20])
    cache.mkdir(exist_ok=True)
    progress("正在从环境中移除选中的物件")
    clean_path = cache / "clean.png"
    if not clean_path.exists():
        radius = max(2, round(min(photo.size)*.007))
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2*radius+1, 2*radius+1))
        clean = repair(np.asarray(photo), cv2.dilate(np.asarray(mask), kernel))
        Image.fromarray(clean).save(clean_path)
    with Image.open(clean_path) as clean:
        camera, depth, selection = environment(cache, photo, clean, mask, progress)
    intr = camera["intrinsics"]
    if mode == "atlas_cube":
        progress("正在将占位立方体放回所选物件的位置")
        model, transform = make_cube(job, selection, intr, depth)
    elif mode == "premium":
        model = make_object(job, photo, mask, description, progress)
        progress("正在用原照轮廓校准物件的朝向、大小和位置")
        transform = fit_object(model, selection, intr, depth)
    else:
        raise ValueError("未知的 Atlas 生成方式。")
    manifest = {"version": 1, "mode": mode, "name": name, "description": description,
                "environment": "environment.spz", "object": model.name, "camera": camera,
                "worldToCapture": np.linalg.inv(camera_matrix(camera)).tolist(),
                "objectToCapture": transform, "distance": depth, "lift": depth*.4,
                "aspect": intr["width"]/intr["height"],
                "verticalFov": math.degrees(2*math.atan(intr["height"]/(2*intr["fy"])))}
    return package_scene(job, cache/"environment.spz", model, manifest)


def package_scene(job, world, model, manifest):
    spz = job/"environment.spz"
    if not spz.exists() or spz.stat().st_size != world.stat().st_size:
        try:
            os.link(world, spz)
        except OSError:
            part = job/"environment.spz.part"
            shutil.copyfile(world, part)
            part.replace(spz)
    store(job/"scene.json", manifest)
    with zipfile.ZipFile(job/"scene.zip", "w", allowZip64=True) as archive:
        for path in (spz, model, job/"scene.json"):
            archive.write(path, arcname=path.name)
    return manifest
