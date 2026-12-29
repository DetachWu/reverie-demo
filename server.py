import io
import json
import re
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.responses import JSONResponse
from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import BaseModel, Field

from provider import fal_key, store, read_json
from cloud_io import ProviderError, setting
from recommend import recommend
from reconstruct import build
from vision import ROOT, bbox, detect, manual_mask, read_rgb

from public_sessions import install_sessions, workspace
from preset_library import COURTYARD, COURTYARD_PHOTO, courtyard_file, import_courtyard

app=FastAPI(docs_url=None,redoc_url=None,openapi_url=None)
install_sessions(app)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost","127.0.0.1","testserver","*.trycloudflare.com","*.onrender.com"] + __import__("os").environ.get("REVERIE_HOSTS", "").split(","))


@app.middleware("http")
async def same_origin_posts(request, call_next):
    origin=request.headers.get("origin")
    if request.method in ("POST","PUT","DELETE","PATCH") and origin and origin!=str(request.base_url).rstrip("/"):
        return JSONResponse({"detail":"请在本机工作室页面操作。"},status_code=403)
    return await call_next(request)
def data_dir():
    path = workspace()/"projects"
    path.mkdir(parents=True, exist_ok=True)
    return path
executor=ThreadPoolExecutor(max_workers=1)
lock=threading.Lock()
active=set()
MAX_UPLOAD=12*1024*1024


read=read_json


def project(pid):
    if pid == COURTYARD_PHOTO and not (data_dir()/pid/"project.json").is_file():
        # Opening a saved memory in the editor gets a private, editable copy.
        import_courtyard(data_dir())
    if not re.fullmatch("[a-f0-9]{32}",pid) or not (data_dir()/pid/"project.json").is_file():
        raise HTTPException(404,"照片项目不存在。")
    return data_dir()/pid


def new_candidate(folder, index, label, mask, confidence):
    Image.fromarray(mask).save(folder/f"mask-{index}.png")
    return {"id":index,"name":label,"description":label,"box":bbox(mask),"confidence":confidence}


def analyze(raw, recognition="local", language="zh"):
    try:
        with Image.open(io.BytesIO(raw)) as img:
            if img.format not in ("JPEG","PNG","WEBP") or img.width*img.height>30_000_000:
                raise ValueError()
            img=ImageOps.exif_transpose(img).convert("RGB")
            original=img.copy()
            img.thumbnail((1200,1200),Image.Resampling.LANCZOS)
            if min(img.size)<32:
                raise ValueError()
    except (ValueError,OSError,Image.DecompressionBombError,UnidentifiedImageError):
        raise HTTPException(400,"请使用有效的 JPG、PNG 或 WebP 照片，至少 32 像素且不超过 3000 万像素。")
    rgb=np.asarray(img)
    found=[] if recognition=="openai" else detect(rgb)
    if recognition=="openai":
        try:
            proposals=recommend(rgb,found,language=language)
        except ProviderError as exc:
            raise HTTPException(502,str(exc)) from None
    pid=uuid.uuid4().hex
    folder=data_dir()/pid
    folder.mkdir()
    img.save(folder/"photo.png")
    if img.size!=original.size:
        original.save(folder/"source.png")
    if recognition=="openai":
        candidates=[]
        for i,(label,description,mask) in enumerate(proposals):
            item=new_candidate(folder,i,label,mask,None)
            item["description"]=description
            candidates.append(item)
    else:
        candidates=[new_candidate(folder,i,label,mask,round(conf,3)) for i,(_,label,mask,conf) in enumerate(found)]
    state={"id":pid,"width":img.width,"height":img.height,"candidates":candidates,"recognition":recognition}
    store(folder/"project.json",state)
    return state


@app.post("/api/photos")
async def upload(request:Request, recognition:str="local"):
    if recognition not in ("openai","local"):
        raise HTTPException(400,"请选择有效的识别方式。")
    chunks=bytearray()
    async for piece in request.stream():
        if len(chunks)+len(piece)>MAX_UPLOAD:
            raise HTTPException(413,"照片请小于 12 MB。")
        chunks.extend(piece)
    from starlette.concurrency import run_in_threadpool
    return await run_in_threadpool(analyze,bytes(chunks),recognition)


class Box(BaseModel):
    box:tuple[int,int,int,int]


@app.post("/api/photos/{pid}/box")
def draw_box(pid:str, data:Box):
    path=project(pid)
    try:
        mask=manual_mask(read_rgb(path/"photo.png"),data.box)
    except ValueError as exc:
        raise HTTPException(400,str(exc))
    with lock:
        state=read(path/"project.json")
        i=len(state["candidates"])
        state["candidates"].append(new_candidate(path,i,"自选物件",mask,None))
        store(path/"project.json",state)
    return state


class Selection(BaseModel):
    candidate:int=Field(ge=0)
    description:str=Field(min_length=1,max_length=300)
    mode:str="local"


class Stroke(BaseModel):
    candidate:int=Field(ge=0)
    points:list[tuple[int,int]]=Field(min_length=1,max_length=5000)
    radius:int=Field(ge=1,le=80)
    include:bool=False


@app.post("/api/photos/{pid}/stroke")
def correct_mask(pid:str, data:Stroke):
    import cv2
    folder=project(pid)
    with lock:
        state=read(folder/"project.json")
        if data.candidate>=len(state["candidates"]):
            raise HTTPException(400,"请选择物件。")
        current=state["candidates"][data.candidate]
        mask=np.array(Image.open(folder/f"mask-{data.candidate}.png").convert("L"))
        if any(not (0<=x<=mask.shape[1] and 0<=y<=mask.shape[0]) for x,y in data.points):
            raise HTTPException(400,"笔触在照片范围之外。")
        pts=np.asarray(data.points,np.int32)
        value=255 if data.include else 0
        cv2.polylines(mask,[pts],False,value,thickness=2*data.radius)
        for point in (pts[0],pts[-1]):
            cv2.circle(mask,tuple(point),data.radius,value,-1)
        if np.count_nonzero(mask)<24:
            raise HTTPException(400,"请保留一部分物件轮廓。")
        i=len(state["candidates"])
        # Previous generations keep their original masks and can still be reopened.
        entry=new_candidate(folder,i,current["name"],mask,None)
        entry["description"]=current["description"]
        entry["replaces"]=data.candidate
        state["candidates"].append(entry)
        store(folder/"project.json",state)
    return state


def work(folder, job, item, desc, mode, source_job=None):
    def progress(message):
        store(job/"status.json",{"state":"running","message":message})
    try:
        mask_path=folder/f"mask-{item['id']}.png"
        if source_job is not None:
            from premium import replace_cube
            result=replace_cube(folder,mask_path,job,source_job,desc,progress)
        elif mode in ("atlas_cube","premium"):
            from premium import build_premium
            result=build_premium(folder,mask_path,job,item["name"],desc,progress,mode=mode)
        else:
            result=build(folder/"photo.png",mask_path,job,item["name"],desc,mode,
                         desc!=item["description"],progress)
        result["candidate"]=item["id"]
        store(job/"result.json",result)
        store(job/"status.json",{"state":"ready","result":result})
    except Exception as exc:
        store(job/"status.json",{"state":"error","message":str(exc)[:500]})
    finally:
        with lock:
            active.discard(job)


@app.post("/api/photos/{pid}/generate")
def generate(pid:str, data:Selection):
    folder=project(pid)
    options=read(folder/"project.json")["candidates"]
    if data.candidate>=len(options) or data.mode not in ("local","cloud","atlas_cube","premium") or not data.description.strip():
        raise HTTPException(400,"请选择有效的物件、描述和模式。")
    if data.mode=="cloud" and not fal_key():
        raise HTTPException(409,"请先在 memory-studio/.env 中配置 FAL_KEY。")
    if data.mode in ("atlas_cube","premium"):
        keys=("WLT_API_KEY",) if data.mode=="atlas_cube" else ("WLT_API_KEY","RODIN_API_KEY")
        missing=[key for key in keys if not setting(key)]
        if missing:
            raise HTTPException(409,"请先在 memory-studio/.env 中配置 "+"、".join(missing)+"。")
    return start_job(folder,options[data.candidate],data.description.strip(),data.mode)


def start_job(folder,item,desc,mode,source_job=None):
    import hashlib
    identity=["v2",item["id"],desc,mode]
    if source_job:
        identity.append(source_job.name)
    jid=hashlib.sha256(json.dumps(identity).encode()).hexdigest()[:24]
    job=folder/jid
    with lock:
        job.mkdir(exist_ok=True)
        if job not in active and not (job/"result.json").exists():
            store(job/"status.json",{"state":"running","message":"等待生成"})
            active.add(job)
            executor.submit(__import__("contextvars").copy_context().run, work,folder,job,item,desc,mode,source_job)
    return {"job":jid}


def job_folder(pid,jid):
    folder=project(pid)
    if not re.fullmatch("[a-f0-9]{24}",jid) or not (folder/jid/"status.json").exists():
        raise HTTPException(404,"生成任务不存在。")
    return folder/jid


@app.post("/api/photos/{pid}/{jid}/replace-cube")
def replace_scene_cube(pid:str,jid:str):
    source_job=job_folder(pid,jid)
    if not (source_job/"result.json").is_file():
        raise HTTPException(409,"请选择已经完成的立方体场景。")
    original=read(source_job/"result.json")
    if original["mode"]!="atlas_cube" or not (source_job/"environment.spz").is_file():
        raise HTTPException(409,"替换需要原立方体场景和它的 environment.spz 文件。")
    if not setting("RODIN_API_KEY"):
        raise HTTPException(409,"请先在 memory-studio/.env 中配置 RODIN_API_KEY。")
    item={"id":original["candidate"],"name":original["name"]}
    return start_job(source_job.parent,item,original["description"],"premium",source_job)


@app.get("/api/photos/{pid}/{jid}/status")
def status(pid:str,jid:str):
    job=job_folder(pid,jid)
    with lock:
        result=read(job/"status.json")
        if result["state"]=="running" and job not in active:
            return {"state":"error","message":"服务已重新启动，请重新点击生成以继续。"}
    return result


@app.get("/file/{pid}/{jid}/{name}")
def artifact(pid:str,jid:str,name:str):
    job=job_folder(pid,jid)
    if name not in ("scene.glb","object.glb","background.jpg","result.json","environment.spz","scene.json","scene.zip") or not (job/name).exists():
        raise HTTPException(404)
    return FileResponse(job/name)


@app.get("/file/{pid}/{name}")
def source(pid:str,name:str):
    if pid == COURTYARD_PHOTO and name == "photo.png":
        return FileResponse(COURTYARD / "photo.png", headers={"Cache-Control": "private, max-age=86400"})
    if name!="photo.png" and not re.fullmatch(r"mask-\d+\.png",name):
        raise HTTPException(404)
    path=project(pid)/name
    if not path.exists(): raise HTTPException(404)
    return FileResponse(path)


@app.get("/api/config")
def config():
    return {"cloud":bool(fal_key()),"atlas":bool(setting("WLT_API_KEY")),
            "rodin":bool(setting("RODIN_API_KEY")),"openai":bool(setting("OPENAI_API_KEY"))}


@app.get("/api/photos/{pid}")
def reopen(pid:str):
    return read(project(pid)/"project.json")


@app.get("/sample")
def sample():
    return FileResponse(ROOT/"assets/coffee.png")


@app.get("/sample/courtyard")
def courtyard_sample():
    return FileResponse(COURTYARD / "photo.png")


@app.get("/sample/courtyard/{name}")
def courtyard_download(name: str):
    path = courtyard_file(name)
    return FileResponse(path, filename=name if name.endswith(".zip") else None,
                        headers={"Cache-Control": "public, max-age=86400"})


@app.get("/")
def home(preset: str = ""):
    if preset == "courtyard":
        return RedirectResponse("/#memories", status_code=302)
    return FileResponse(ROOT/"redesign/reverie-v2/index.html", headers={"Cache-Control": "no-cache"})


@app.get("/classic")
def classic():
    return FileResponse(ROOT/"static/index.html")


from studio_api import make_router
from forma_api import router as forma_router
app.include_router(make_router(project, analyze))
app.include_router(forma_router)
app.mount("/forma", StaticFiles(directory=ROOT/"forma", html=True), name="forma")

@app.get("/health")
def health():
    return {"status":"ok","mode":"visitor-keys"}

# A versioned module path keeps the page and its relative imports in sync.
studio_files = StaticFiles(directory=ROOT/"redesign/reverie-v2")
app.mount("/reverie/v3", studio_files)
app.mount("/reverie", studio_files)


app.mount("/static",StaticFiles(directory=ROOT/"static"))
app.mount("/three",StaticFiles(directory=ROOT/"node_modules/three"))
app.mount("/spark",StaticFiles(directory=ROOT/"node_modules/@sparkjsdev/spark/dist"))
