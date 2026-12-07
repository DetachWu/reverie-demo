"""Generate and download a refined Atlas SPZ in the calibrated capture frame."""
import base64
import io
import math
import time
import uuid
from urllib.parse import quote

import numpy as np
import OpenEXR
from PIL import Image
from scipy.spatial.transform import Rotation

from cloud_io import ProviderError, fetch_file, request, setting
from provider import read_json, store

BASE = "https://api.atlas.worldlabs.ai/api/v2"
GRIDS = ((1280, 720), (960, 720), (528, 704), (720, 1280))


def atlas(method, route, token=None, **kwargs):
    headers = {"WLT-Api-Key": setting("WLT_API_KEY")}
    if token:
        headers["Idempotency-Key"] = token
    return request("Atlas", method, BASE + route, headers=headers, **kwargs).json()


def resource_id(value, prefix):
    return quote(value.removeprefix(prefix + "/"), safe="")


def task(folder, stage, endpoint, body):
    path = folder / (stage + ".json")
    state = read_json(path) if path.exists() else {"token": str(uuid.uuid4())}
    if "result" in state:
        return state["result"]
    if "operation" not in state:
        store(path, state)
        op = atlas("POST", "/tasks:" + endpoint, state["token"], json=body)
        state["operation"] = op["id"]
        store(path, state)
    else:
        op = {}
    deadline = time.monotonic() + 7200
    while not op.get("done"):
        if time.monotonic() >= deadline:
            raise ProviderError("Atlas 尚在处理，重试可以继续查询原任务。")
        try:
            op = atlas("GET", "/operations/" + resource_id(state["operation"], "operations"))
        except ProviderError as exc:
            if exc.status not in (404, 429, 502, 503, 504):
                raise
        if not op.get("done"):
            time.sleep(8)
    if op.get("error"):
        raise ProviderError(f"Atlas 的 {endpoint} 任务失败，请在控制台查看操作 {state['operation']}。")
    state["result"] = op["response"]
    store(path, state)
    return state["result"]


def pose(folder, name, image):
    upload = folder / (name + "-asset.json")
    if not upload.exists():
        data = io.BytesIO()
        image.convert("RGB").save(data, "JPEG", quality=96, subsampling=0)
        payload = {"displayName": name + ".jpg", "base64": base64.b64encode(data.getvalue()).decode("ascii")}
        asset = atlas("POST", "/assets", json={"asset": payload})
        store(upload, {"assetId": asset["id"]})
    posed = task(folder, name + "-pose", "images2PosedRGBD", {
        "frames": [{"imageAsset": read_json(upload)}], "targetResolution": list(image.size),
        "canonicalizeToFirstFrame": True})
    return frame(posed["frames"][0])


def frame(raw):
    return {"imageAsset": {"assetId": raw["imageAsset"]["assetId"]}, "camera": raw["camera"],
            "depth": {"depthAsset": {"assetId": raw["depth"]["depthAsset"]["assetId"]}}}


def retrieve(asset, target):
    if target.is_file():
        return
    url = atlas("POST", "/assets/" + resource_id(asset["assetId"], "assets") + ":createReadUrl")["readUrl"]
    fetch_file("Atlas", url, target)


def depth_image(folder, name, view, shape):
    path = folder / (name + ".exr")
    retrieve(view["depth"]["depthAsset"], path)
    with OpenEXR.File(str(path), separate_channels=True) as exr:
        channels = exr.channels()
        channel = next((channels[n] for n in ("Z", "Y", "R") if n in channels), next(iter(channels.values())))
        depth = channel.pixels.astype(np.float32)
    if depth.shape != shape:
        raise ProviderError("Atlas 深度图的尺寸与相机不一致。")
    return depth


def camera_matrix(camera):
    pose = camera["extrinsics"]
    rotation = Rotation.from_quat(pose["quaternion"]).as_matrix()
    if pose["coordinateSystem"] == "rdf":
        rotation = rotation @ np.diag([1., -1., -1.])
    elif pose["coordinateSystem"] != "rub":
        raise ProviderError("Atlas 返回了未知的相机坐标系。")
    transform = np.eye(4)
    transform[:3, :3], transform[:3, 3] = rotation, pose["position"]
    return transform


def camera_path(camera, distance):
    origin = camera_matrix(camera)
    intr = dict(camera["intrinsics"])
    intr.update(cx=intr["width"]/2, cy=intr["height"]/2)
    cameras = []
    for angle in np.linspace(-.48, .48, 16):
        pitch = .08 * math.cos(angle * math.pi / .96)
        rotation = Rotation.from_euler("yx", [angle, -pitch]).as_matrix()
        center = [0, 0, -distance] + rotation[:, 2] * distance
        pose = {"coordinateSystem": "rub",
                "position": (origin[:3, :3] @ center + origin[:3, 3]).tolist(),
                "quaternion": Rotation.from_matrix(origin[:3, :3] @ rotation).as_quat().tolist()}
        cameras.append({"intrinsics": intr, "extrinsics": pose})
    return cameras


def camera_grid(size, box):
    w, h = size
    gw, gh = min(GRIDS, key=lambda g: abs(math.log(g[0]*h/(g[1]*w))))
    scale = min(w/gw, h/gh)
    cw, ch = round(gw*scale), round(gh*scale)
    x, y, right, bottom = box
    if right-x > cw or bottom-y > ch:
        raise ProviderError("这张照片的长宽比超出了 Atlas 的画幅，所选物件会被裁切。请先调整照片裁幅。")
    # Keep the original center wherever the entire selected object still fits.
    x0 = int(np.clip((w-cw)//2, max(0, right-cw), min(x, w-cw)))
    y0 = int(np.clip((h-ch)//2, max(0, bottom-ch), min(y, h-ch)))
    return (gw, gh), (x0, y0, x0+cw, y0+ch)


def environment(folder, photo, clean, mask, progress):
    grid, crop = camera_grid(photo.size, mask.getbbox())
    def prepare(image, filter):
        return image.crop(crop).resize(grid, filter)
    selected = np.asarray(prepare(mask, Image.Resampling.NEAREST)) > 127
    progress("Atlas 正在估计原图和去物件背景的相机与深度")
    original = pose(folder, "original", prepare(photo, Image.Resampling.LANCZOS))
    background = pose(folder, "background", prepare(clean, Image.Resampling.LANCZOS))
    original_z = depth_image(folder, "original", original, selected.shape)
    clean_z = depth_image(folder, "background", background, selected.shape)
    valid = np.isfinite(original_z) & np.isfinite(clean_z) & (original_z > 0) & (clean_z > 0)
    stable = valid & ~selected
    if stable.sum() < 16 or (valid & selected).sum() < 8:
        raise ProviderError("Atlas 未能为物件或周围环境恢复足够的有效深度。")
    relative_scale = np.median(clean_z[stable] / original_z[stable])
    distance = float(np.median(original_z[valid & selected]) * relative_scale)
    camera = background["camera"]
    targets = camera_path(camera, distance)
    progress("Atlas 正在生成 16 个相邻机位的环境")
    views = task(folder, "trajectory", "atlasGenerate", {
        "contextFrames": [background], "targetCameras": targets, "returnDepth": True})["frames"]
    if len(views) != len(targets):
        raise ProviderError("Atlas 返回的视角数量不完整。")
    progress("Atlas 正在把多视角环境精修为高斯泼溅场景")
    splats = task(folder, "splats", "posedImages2Splats", {
        "posedFrames": [background] + [frame(v) for v in views], "refine": True})["refinedSplats"]
    if not splats:
        raise ProviderError("Atlas 没有返回精修后的 SPZ。")
    retrieve(splats[max(splats, key=int)], folder / "environment.spz")
    return camera, distance, selected
