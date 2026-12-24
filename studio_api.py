"""Reverie's staged, resumable photo > objects > world workspace."""
import hashlib
import io
import json
import math
import re
import threading
import time
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

import cv2
import numpy as np
import trimesh
from public_sessions import current_session, workspace
from contextvars import copy_context
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from PIL import Image
from pydantic import BaseModel, Field, model_validator
from starlette.concurrency import run_in_threadpool

from cloud_io import ProviderError, setting
from provider import read_json, store
from preset_library import COURTYARD, COURTYARD_PHOTO, COURTYARD_WORLD, courtyard_file, import_courtyard
from vision import ROOT, repair

pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="reverie")
mutex = threading.RLock()
active = set()
KEYS = {"openai": "OPENAI_API_KEY", "atlas": "WLT_API_KEY", "rodin": "RODIN_API_KEY"}


class Parameters(BaseModel):
    tier: Literal["Gen-2.5-Extreme-Low", "Gen-2.5-Low", "Gen-2.5-Medium", "Gen-2.5-High", "Gen-2.5-Extreme-High"] = "Gen-2.5-Medium"
    mesh_mode: Literal["Raw", "Quad"] = "Raw"
    quality_override: int = Field(default=60000, ge=500, le=2000000)
    material: Literal["PBR", "Shaded", "All", "Hybrid", "None"] = "PBR"
    texture_mode: Literal["legacy", "extreme-low", "low", "medium", "high", "extreme-high"] = "medium"
    seed: int = Field(default=42, ge=0, le=65535)

    @model_validator(mode="after")
    def limits(self):
        limit = 200000 if self.mesh_mode == "Quad" else (2000000 if self.tier in ("Gen-2.5-High", "Gen-2.5-Extreme-High") else 1000000)
        if self.quality_override > limit:
            raise ValueError(f"This topology and tier support at most {limit:,} faces.")
        return self


class AssetInput(BaseModel):
    candidate: int = Field(ge=0)
    description: str = Field(min_length=1, max_length=1024)
    parameters: Parameters = Field(default_factory=Parameters)


class AssetBatch(BaseModel):
    objects: list[AssetInput] = Field(min_length=1, max_length=16)


class WorldInput(BaseModel):
    assets: list[str] = Field(min_length=1, max_length=16)
    title: str = Field(default="An untitled memory", min_length=1, max_length=100)
    description: str = Field(default="A place to return to.", max_length=1200)


class KeyInput(BaseModel):
    openai: str = Field(default="", max_length=4096)
    atlas: str = Field(default="", max_length=4096)
    rodin: str = Field(default="", max_length=4096)


class Profile(BaseModel):
    name: str = Field(min_length=1, max_length=60)


class ObjectInput(BaseModel):
    name: str = Field(default="", max_length=80)
    description: str = Field(min_length=1, max_length=1024)
    box: tuple[int, int, int, int] | None = None


class PublishInput(BaseModel):
    memory_id: str = Field(min_length=1, max_length=100)
    description: str = Field(min_length=1, max_length=1600)


def now():
    return datetime.now(timezone.utc).isoformat()


def safe_error(exc):
    message = str(exc)[:500]
    for key in KEYS.values():
        value = setting(key)
        if value:
            message = message.replace(value, "[redacted]")
    return message


def identifier(value):
    if not re.fullmatch(r"[a-f0-9]{24}", value):
        raise HTTPException(404, "This item could not be found.")
    return value


def job_path(folder, kind, aid):
    result = folder / "studio" / kind / identifier(aid)
    if not (result / "status.json").is_file():
        raise HTTPException(404, "This item could not be found.")
    return result


def job_status(job):
    state = read_json(job / "status.json")
    if state["state"] in ("queued", "running") and job not in active:
        state = dict(state, state="interrupted", message="The server restarted. Resume to continue this saved task.")
    return state


def schedule(job, callback, *args):
    with mutex:
        job.mkdir(parents=True, exist_ok=True)
        if job not in active and not (job / "result.json").exists():
            store(job / "status.json", {"state": "queued", "message": "Waiting for a worker"})
            active.add(job)
            pool.submit(copy_context().run, callback, job, *args)


def mesh_stats(model):
    scene = trimesh.load_scene(model)
    return {"faces": sum(len(m.faces) for m in scene.geometry.values()),
            "vertices": sum(len(m.vertices) for m in scene.geometry.values()),
            "bytes": model.stat().st_size}


def asset_worker(job, folder, item, request):
    def progress(message):
        if re.search(r"[\u4e00-\u9fff]", message):
            message = "Rodin is building the mesh and materials"
        store(job / "status.json", {"state": "running", "message": message})
    try:
        from premium import make_object, read_reference
        progress("Preparing the object reference")
        saved_mask = job / "selection.png"
        photo, mask = read_reference(folder, saved_mask if saved_mask.exists() else folder / f"mask-{item['id']}.png")
        crop = photo.crop(mask.getbbox()).convert("RGBA")
        crop.putalpha(mask.crop(mask.getbbox()))
        crop.thumbnail((640, 640))
        crop.save(job / "reference.png")
        progress("Rodin is building the mesh and materials")
        model = make_object(job, photo, mask, request["description"], progress, request["parameters"])
        result = {"id": job.name, "candidate": item["id"], "name": item["name"],
                  "description": request["description"], "parameters": request["parameters"],
                  "created": now(), "preview": (job / "preview.jpg").exists(), **mesh_stats(model)}
        store(job / "result.json", result)
        store(job / "status.json", {"state": "ready", "result": result})
    except Exception as exc:
        store(job / "status.json", {"state": "error", "message": safe_error(exc)})
    finally:
        with mutex:
            active.discard(job)


from unity_export import export_unity, ready as unity_ready


def world_worker(job, folder, assets, data):
    def progress(message):
        if re.search(r"[\u4e00-\u9fff]", message):
            message = ("Atlas is imagining 16 neighboring viewpoints" if "16" in message else
                       "Atlas is refining your spatial world" if "高斯" in message else
                       "Atlas is calibrating the camera and depth")
        store(job / "status.json", {"state": "running", "message": message})
    try:
        from atlas import camera_grid, camera_matrix, environment
        from premium import fit_object, read_reference
        first = read_json(assets[0] / "result.json")
        first_mask = assets[0] / "selection.png"
        photo, _ = read_reference(folder, first_mask if first_mask.exists() else folder / f"mask-{first['candidate']}.png")
        union = Image.new("L", photo.size)
        masks = []
        for asset in assets:
            result = read_json(asset / "result.json")
            saved_mask = asset / "selection.png"
            _, mask = read_reference(folder, saved_mask if saved_mask.exists() else folder / f"mask-{result['candidate']}.png")
            union = Image.fromarray(np.maximum(np.asarray(union), np.asarray(mask)))
            masks.append((asset, result, mask))
        cache = folder / ("atlas-" + hashlib.sha256(union.tobytes()).hexdigest()[:20])
        cache.mkdir(exist_ok=True)
        clean_path = cache / "clean.png"
        progress("Restoring the space behind your objects")
        if not clean_path.exists():
            radius = max(2, round(min(photo.size) * .007))
            kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (radius * 2 + 1, radius * 2 + 1))
            Image.fromarray(repair(np.asarray(photo), cv2.dilate(np.asarray(union), kernel))).save(clean_path)
        with Image.open(clean_path) as clean:
            camera, depth, _ = environment(cache, photo, clean, union, progress)
        progress("Placing your approved objects into the world")
        intr = camera["intrinsics"]
        grid, crop = camera_grid(photo.size, union.getbbox())
        from atlas import depth_image
        # Re-use the actual per-pixel calibration, not one depth for every object.
        background = read_json(cache / "background-pose.json")["result"]["frames"][0]
        clean_depth = depth_image(cache, "background", {"depth": background["depth"]}, (grid[1], grid[0]))
        original = read_json(cache / "original-pose.json")["result"]["frames"][0]
        original_depth = depth_image(cache, "original", {"depth": original["depth"]}, (grid[1], grid[0]))
        selected_union = np.asarray(union.crop(crop).resize(grid, Image.Resampling.NEAREST)) > 127
        stable = (~selected_union & np.isfinite(original_depth) & np.isfinite(clean_depth)
                  & (original_depth > 0) & (clean_depth > 0))
        relative_scale = float(np.median(clean_depth[stable] / original_depth[stable])) if stable.any() else 1.
        objects, exports = [], []
        for i, (asset, result, mask) in enumerate(masks):
            selected = np.asarray(mask.crop(crop).resize(grid, Image.Resampling.NEAREST)) > 127
            valid = selected & np.isfinite(original_depth) & (original_depth > 0)
            object_depth = float(np.median(original_depth[valid]) * relative_scale) if valid.any() else depth
            target = job / f"object-{i}.glb"
            if not target.exists():
                import shutil
                shutil.copyfile(asset / "object.glb", target)
            transform = fit_object(target, selected, intr, object_depth)
            objects.append({"file": target.name, "asset": asset.name, "candidate": result["candidate"],
                            "name": result["name"], "description": result["description"],
                            "parameters": result["parameters"], "transform": transform, "faces": result["faces"]})
            exports.append({"path": target, "transform": transform})
        import shutil
        shutil.copyfile(cache / "environment.spz", job / "environment.spz")
        manifest = {"version": 2, "mode": "reverie", "title": data["title"], "description": data["description"],
                    "created": now(), "environment": "environment.spz", "objects": objects, "camera": camera,
                    "worldToCapture": np.linalg.inv(camera_matrix(camera)).tolist(), "distance": depth,
                    "aspect": intr["width"] / intr["height"],
                    "verticalFov": math.degrees(2 * math.atan(intr["height"] / (2 * intr["fy"])))}
        store(job / "scene.json", manifest)
        progress("Preparing your world and Unity files")
        with zipfile.ZipFile(job / "scene.zip", "w", allowZip64=True) as archive:
            for file in [job / "environment.spz", job / "scene.json"] + [o["path"] for o in exports]:
                archive.write(file, file.name)
        export_unity(job, exports, manifest)
        store(job / "result.json", manifest)
        store(job / "status.json", {"state": "ready", "result": manifest})
    except Exception as exc:
        store(job / "status.json", {"state": "error", "message": safe_error(exc)})
    finally:
        with mutex:
            active.discard(job)


def world_record(photo, world, result):
    return {"id": world, "photo": photo, "title": result["title"],
            "description": result["description"], "created": result.get("created", ""),
            "image": f"/file/{photo}/photo.png", "kind": "worlds", "result": result}


def make_router(project, analyze):
    router = APIRouter(prefix="/api/studio")

    @router.post("/presets/courtyard")
    def courtyard_preset():
        with mutex:
            return import_courtyard(workspace() / 'projects')

    @router.get("/keys")
    def keys():
        return {name: {"configured": bool(setting(key)), "masked": (setting(key)[:4] + "••••••••" + setting(key)[-4:]) if len(setting(key)) >= 12 else ("••••••••" if setting(key) else "")} for name, key in KEYS.items()}

    @router.post("/keys")
    def save_keys(data: KeyInput):
        values = {name: value.strip() for name, value in data.model_dump().items() if value.strip()}
        if any(len(value) < 12 or any(ord(c) < 32 for c in value) or "•" in value for value in values.values()):
            raise HTTPException(400, "Enter a complete API key without spaces or line breaks.")
        with mutex:
            current_session().keys.update({KEYS[name]: value for name, value in values.items()})
        return keys()

    @router.delete("/keys")
    def clear_keys():
        current_session().keys.clear()
        return keys()

    @router.get("/profile")
    def profile():
        path = workspace() / "studio-profile.json"
        return read_json(path) if path.exists() else {"name": "Your studio", "local": True}

    @router.post("/profile")
    def save_profile(data: Profile):
        result = {"name": data.name.strip() or "Your studio", "local": True}
        store(workspace() / "studio-profile.json", result)
        return result

    @router.post("/analyze")
    async def analyze_photo(request: Request):
        if not setting("OPENAI_API_KEY"):
            raise HTTPException(409, "Add your OpenAI key in API to recognize the objects.")
        raw = bytearray()
        async for chunk in request.stream():
            raw.extend(chunk)
            if len(raw) > 12 * 1024 * 1024:
                raise HTTPException(413, "Choose a photo smaller than 12 MB.")
        result = await run_in_threadpool(analyze, bytes(raw), "openai", "en")
        result["created"] = now()
        store(project(result["id"]) / "project.json", result)
        return result

    @router.post("/photos/{pid}/assets")
    def create_assets(pid: str, data: AssetBatch):
        folder = project(pid)
        if not setting("RODIN_API_KEY"):
            raise HTTPException(409, "Add your Rodin key in API to generate objects.")
        candidates = {c["id"]: c for c in read_json(folder / "project.json")["candidates"]}
        if len({o.candidate for o in data.objects}) != len(data.objects) or any(o.candidate not in candidates for o in data.objects):
            raise HTTPException(400, "Select distinct objects from this photograph.")
        jobs = []
        for obj in data.objects:
            request = obj.model_dump()
            request["description"] = request["description"].strip()
            if not request["description"]:
                raise HTTPException(400, "Give each object a description.")
            mask = folder / f"mask-{obj.candidate}.png"
            identity = json.dumps(request, sort_keys=True).encode() + mask.read_bytes()
            aid = hashlib.sha256(identity).hexdigest()[:24]
            job = folder / "studio" / "assets" / aid
            job.mkdir(parents=True, exist_ok=True)
            store(job / "request.json", request)
            if not (job / "selection.png").exists():
                import shutil
                shutil.copyfile(mask, job / "selection.png")
            schedule(job, asset_worker, folder, candidates[obj.candidate], request)
            jobs.append({"id": aid, "candidate": obj.candidate, **job_status(job)})
        return {"jobs": jobs}

    def save_object(pid, data, candidate_id=None):
        from vision import read_rgb, manual_mask, bbox
        from recommend import locate_object
        folder = project(pid)
        description = data.description.strip()
        if not description:
            raise HTTPException(400, "Describe the object you want to add.")
        image = read_rgb(folder / "photo.png")
        name = data.name.strip()
        try:
            box = data.box
            if box is None:
                found_name, box = locate_object(image, description)
                name = name or found_name
            x, y, width, height = box
            if x < 0 or y < 0 or min(width, height) < 6 or x+width > image.shape[1] or y+height > image.shape[0]:
                raise ValueError("Draw a box inside the photograph, at least 6 pixels wide.")
            mask = manual_mask(image, box)
        except ProviderError as exc:
            raise HTTPException(502, safe_error(exc)) from None
        except (ValueError, cv2.error):
            raise HTTPException(400, "This selection could not be separated. Draw a tighter box around the object.") from None
        with mutex:
            state = read_json(folder / "project.json")
            existing = next((c for c in state["candidates"] if c["id"] == candidate_id), None)
            if candidate_id is not None and existing is None:
                raise HTTPException(404, "This object no longer exists.")
            cid = candidate_id if candidate_id is not None else max((c["id"] for c in state["candidates"]), default=-1)+1
            Image.fromarray(mask).save(folder / f"mask-{cid}.png")
            item = {"id": cid, "name": name or f"Object {cid+1}", "description": description,
                    "box": bbox(mask), "confidence": None, "user_added": True,
                    "selection_revision": hashlib.sha256(mask.tobytes()).hexdigest()[:16]}
            if existing is None:
                state["candidates"].append(item)
            else:
                state["candidates"] = [item if c["id"] == cid else c for c in state["candidates"]]
            store(folder / "project.json", state)
        return {"candidate": item, "project": state}

    @router.post("/photos/{pid}/objects")
    def add_object(pid: str, data: ObjectInput):
        return save_object(pid, data)

    @router.put("/photos/{pid}/objects/{cid}")
    def adjust_object(pid: str, cid: int, data: ObjectInput):
        return save_object(pid, data, cid)

    @router.get("/photos/{pid}/assets/{aid}")
    def asset_status(pid: str, aid: str):
        return job_status(job_path(project(pid), "assets", aid))

    @router.post("/photos/{pid}/worlds")
    def create_world(pid: str, data: WorldInput):
        folder = project(pid)
        if not setting("WLT_API_KEY"):
            raise HTTPException(409, "Add your Atlas key in API to build a world.")
        assets = [job_path(folder, "assets", aid) for aid in data.assets]
        if any(not (asset / "result.json").exists() for asset in assets):
            raise HTTPException(409, "Wait for every selected asset to finish.")
        candidates = [read_json(a / "result.json")["candidate"] for a in assets]
        if len(set(candidates)) != len(candidates):
            raise HTTPException(400, "Choose only one version of each object.")
        payload = data.model_dump()
        payload["assets"] = sorted(payload["assets"])
        wid = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()[:24]
        if (pid, wid) == (COURTYARD_PHOTO, COURTYARD_WORLD):
            return {"id": wid, **world_status(pid, wid)}
        job = folder / "studio" / "worlds" / wid
        job.mkdir(parents=True, exist_ok=True)
        store(job / "request.json", payload)
        schedule(job, world_worker, folder, assets, payload)
        return {"id": wid, **job_status(job)}

    @router.get("/photos/{pid}/worlds/{wid}")
    def world_status(pid: str, wid: str):
        if (pid, wid) == (COURTYARD_PHOTO, COURTYARD_WORLD):
            return {"state": "ready", "result": read_json(COURTYARD / "scene.json")}
        return job_status(job_path(project(pid), "worlds", wid))

    @router.post("/photos/{pid}/worlds/{wid}/unity")
    def world_unity(pid: str, wid: str):
        if (pid, wid) == (COURTYARD_PHOTO, COURTYARD_WORLD):
            courtyard_file("unity.zip")
            return {"url": f"/api/studio/files/{pid}/worlds/{wid}/unity.zip"}
        job = job_path(project(pid), "worlds", wid)
        if not (job / "result.json").exists() or not (job / "environment.spz").exists():
            raise HTTPException(404)
        if not unity_ready(job):
            manifest = read_json(job / "result.json")
            export_unity(job, [{"path": job / obj["file"], "transform": obj["transform"]} for obj in manifest["objects"]], manifest)
        return {"url": f"/api/studio/files/{pid}/worlds/{wid}/unity.zip"}

    @router.get("/files/{pid}/{kind}/{aid}/{name}")
    def file(pid: str, kind: Literal["assets", "worlds"], aid: str, name: str):
        # Older open tabs used a missing photo id. Only serve the same public files to them.
        if kind == "worlds" and (pid, aid) in ((COURTYARD_PHOTO, COURTYARD_WORLD), ("undefined", "courtyard")):
            return FileResponse(courtyard_file(name), filename=name if name.endswith(".zip") else None,
                                headers={"Cache-Control": "private, max-age=86400"})
        job = job_path(project(pid), kind, aid)
        if not re.fullmatch(r"(?:object(?:-\d+)?\.glb|reference\.png|preview\.jpg|environment\.spz|scene\.(?:zip|json)|unity\.zip)", name) or not (job / name).is_file():
            raise HTTPException(404)
        return FileResponse(job / name)

    @router.post("/photos/{pid}/assets/{aid}/preview")
    async def save_preview(pid: str, aid: str, request: Request):
        job = job_path(project(pid), "assets", aid)
        if not (job / "result.json").exists():
            raise HTTPException(409, "Wait for this asset to finish.")
        raw = bytearray()
        async for piece in request.stream():
            raw.extend(piece)
            if len(raw) > 3 * 1024 * 1024:
                raise HTTPException(413)
        try:
            with Image.open(io.BytesIO(raw)) as image:
                if image.width * image.height > 4_000_000:
                    raise ValueError()
                image = image.convert("RGB")
                image.thumbnail((640,640))
                image.save(job / "preview.jpg", quality=88)
        except (ValueError, OSError):
            raise HTTPException(400, "Use a valid preview image.") from None
        result = read_json(job / "result.json")
        result["preview"] = True
        store(job / "result.json", result)
        store(job / "status.json", {"state": "ready", "result": result})
        return {"saved": True}

    @router.get("/memories")
    def memories():
        saved = world_record(COURTYARD_PHOTO, COURTYARD_WORLD, read_json(COURTYARD / "scene.json"))
        items, legacy = [saved], {}
        for folder in (workspace() / "projects").iterdir():
            if not folder.is_dir() or not (folder / "project.json").exists():
                continue
            for file in folder.glob("studio/worlds/*/result.json"):
                if (folder.name, file.parent.name) != (saved["photo"], saved["id"]):
                    items.append(world_record(folder.name, file.parent.name, read_json(file)))
            for file in folder.glob("*/result.json"):
                result = read_json(file)
                if result.get("mode") not in ("premium", "atlas_cube") or not (file.parent / "environment.spz").exists():
                    continue
                signature = hashlib.sha256((folder / "photo.png").read_bytes()).hexdigest()
                rank = (result["mode"] == "premium", file.stat().st_mtime)
                if signature not in legacy or rank > legacy[signature][0]:
                    legacy[signature] = (rank, {"id": file.parent.name, "photo": folder.name,
                        "title": "Coffee, held in time", "description": "A quiet cup on a wooden table. The original Atlas world and its independently generated Rodin object.",
                        "created": datetime.fromtimestamp(file.stat().st_mtime, timezone.utc).isoformat(),
                        "image": f"/file/{folder.name}/photo.png", "kind": "legacy", "result": result})
        items.extend(value[1] for value in legacy.values())
        imported = ROOT / "imports/marble/index.json"
        if imported.exists():
            items.extend(read_json(imported))
        return sorted(items, key=lambda x: x["created"], reverse=True)

    @router.get("/community")
    def community():
        path = ROOT / "community.json"
        posts = workspace() / "community-posts.json"
        return (read_json(posts) if posts.exists() else []) + (read_json(path) if path.exists() else [])

    @router.post("/community")
    def publish(data: PublishInput):
        description = data.description.strip()
        if not description:
            raise HTTPException(400, "Add a description before sharing.")
        item = next((m for m in memories() if m["id"] == data.memory_id), None)
        if item is None:
            raise HTTPException(404, "Choose a completed work from your library.")
        import uuid
        result = dict(item)
        result.update(id="post-"+uuid.uuid4().hex[:24], world_id=item["id"], memory_id=item["id"],
                      description=description, shared_by=profile()["name"],
                      author=item.get("author") or profile()["name"],
                      category="Shared worlds", published=now())
        path = workspace() / "community-posts.json"
        with mutex:
            records = read_json(path) if path.exists() else []
            previous = next((r for r in records if r.get("memory_id") == item["id"]), None)
            if previous:
                result["id"] = previous["id"]
            records = [r for r in records if r.get("memory_id") != item["id"]]
            store(path, [result] + records)
        return result

    @router.get("/imports/marble/{wid}/{name}")
    def imported_file(wid: str, name: str):
        if not re.fullmatch(r"[a-f0-9-]{36}", wid) or name not in ("cover.jpg", "source.png", "environment.spz", "world.zip", "unity.zip"):
            raise HTTPException(404)
        file = ROOT / "imports/marble" / wid / name
        if not file.is_file():
            raise HTTPException(404)
        return FileResponse(file)

    @router.post("/imports/marble/{wid}/unity")
    def imported_unity(wid: str):
        if not re.fullmatch(r"[a-f0-9-]{36}", wid):
            raise HTTPException(404)
        job = ROOT / "imports/marble" / wid
        if not (job / "world.json").exists():
            raise HTTPException(404)
        if not unity_ready(job):
            export_unity(job, [], read_json(job / "world.json"))
        return {"url": f"/api/studio/imports/marble/{wid}/unity.zip"}

    @router.post("/legacy/{pid}/{jid}/adopt")
    def adopt_legacy(pid: str, jid: str):
        folder = project(pid)
        source = folder / identifier(jid)
        if not (source / "result.json").exists() or not (source / "object.glb").exists():
            raise HTTPException(404)
        original = read_json(source / "result.json")
        aid = hashlib.sha256(("imported:" + jid).encode()).hexdigest()[:24]
        job = folder / "studio" / "assets" / aid
        with mutex:
            job.mkdir(parents=True, exist_ok=True)
            if not (job / "selection.png").exists():
                import shutil
                shutil.copyfile(folder / f"mask-{original['candidate']}.png", job / "selection.png")
            if not (job / "result.json").exists():
                import shutil
                shutil.copyfile(source / "object.glb", job / "object.glb")
                from premium import read_reference
                photo, mask = read_reference(folder, folder / f"mask-{original['candidate']}.png")
                crop = photo.crop(mask.getbbox()).convert("RGBA")
                crop.putalpha(mask.crop(mask.getbbox()))
                crop.thumbnail((640, 640))
                crop.save(job / "reference.png")
                stats = mesh_stats(job / "object.glb")
                parameters = Parameters(tier="Gen-2.5-Extreme-High", texture_mode="extreme-high",
                                        quality_override=min(2000000, max(500, stats["faces"]))).model_dump()
                result = {"id": aid, "candidate": original["candidate"], "name": "Coffee cup",
                    "description": "A small ceramic coffee cup with a warm brown glazed exterior, a white interior, a curved handle, and a little espresso inside.",
                    "parameters": parameters, "created": now(), "imported": True, **stats}
                store(job / "request.json", {"candidate": result["candidate"], "description": result["description"], "parameters": parameters})
                store(job / "result.json", result)
                store(job / "status.json", {"state": "ready", "result": result})
        return {"id": aid, "candidate": original["candidate"], **job_status(job)}

    @router.post("/legacy/{pid}/{jid}/unity")
    def legacy_unity(pid: str, jid: str):
        folder = project(pid)
        job = folder / identifier(jid)
        if not (job / "result.json").exists() or not (job / "environment.spz").exists():
            raise HTTPException(404)
        if not unity_ready(job):
            manifest = read_json(job / "result.json")
            export_unity(job, [{"path": job / "object.glb", "transform": manifest["objectToCapture"]}], manifest)
        return {"url": f"/api/studio/legacy/{pid}/{jid}/unity.zip"}

    @router.get("/legacy/{pid}/{jid}/unity.zip")
    def legacy_unity_file(pid: str, jid: str):
        file = project(pid) / identifier(jid) / "unity.zip"
        if not file.is_file():
            raise HTTPException(404)
        return FileResponse(file, filename="Reverie-Unity-Project.zip")

    return router
