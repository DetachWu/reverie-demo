"""Optional fal calls. Persist queue URLs and successful responses for safe retries."""
import base64
import io
import json
import os
import time
import threading
from urllib.parse import urlparse

import numpy as np
import requests
from dotenv import dotenv_values
from PIL import Image

from vision import ROOT, bbox


def fal_key():
    return None  # Public demo supports visitor OpenAI, Atlas and Rodin keys only.


def data_url(image):
    buffer = io.BytesIO()
    Image.fromarray(image).save(buffer,format="PNG")
    return "data:image/png;base64,"+base64.b64encode(buffer.getvalue()).decode("ascii")


io_lock = threading.RLock()


def read_json(path):
    with io_lock:
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (FileNotFoundError,json.JSONDecodeError):
            return json.loads(path.with_suffix(".tmp").read_text(encoding="utf-8"))


def store(path,value):
    with io_lock:
        tmp=path.with_suffix(".tmp")
        payload=json.dumps(value,ensure_ascii=False)
        tmp.write_text(payload,encoding="utf-8")
        try:
            tmp.replace(path)
        except PermissionError:
            # Some Windows workspace volumes permit editing but deny replacement.
            # Keep the complete shadow copy if a write is interrupted.
            path.write_text(payload,encoding="utf-8")


def queued(dest,stage,model,payload):
    cache=dest/(stage+".json")
    if cache.exists():
        state=read_json(cache)
        if "result" in state:
            return state["result"]
    else:
        state={}
    key=fal_key()
    if not key:
        raise ValueError("云端模式需要 FAL_KEY，请在 memory-studio/.env 中配置。")
    headers={"Authorization":"Key "+key}
    if not state:
        reply=requests.post("https://queue.fal.run/"+model,json=payload,headers=headers,timeout=60)
        reply.raise_for_status()
        state=reply.json()
        store(cache,state)
    for field in ("status_url","response_url"):
        url=urlparse(state[field])
        if url.scheme!="https" or url.hostname!="queue.fal.run":
            raise ValueError("生成服务返回的任务地址无效。")
    deadline=time.monotonic()+1500
    while time.monotonic()<deadline:
        poll=requests.get(state["status_url"],headers=headers,timeout=30)
        poll.raise_for_status()
        status=poll.json()["status"]
        if status=="COMPLETED":
            result=requests.get(state["response_url"],headers=headers,timeout=60)
            if 400<=result.status_code<500 and result.status_code not in (401,403,429):
                cache.unlink(missing_ok=True)
            result.raise_for_status()
            output=result.json()
            store(cache,{"result":output})
            return output
        if status not in ("IN_PROGRESS","IN_QUEUE"):
            raise ValueError("云端任务停止，状态为 "+status)
        time.sleep(3)
    raise ValueError("云端尚未完成。重试可继续查询同一个任务。")


def download(file):
    url=file["url"]
    if not url.startswith("https://"):
        raise ValueError("模型资产下载地址无效。")
    response=requests.get(url,timeout=120)
    response.raise_for_status()
    return response.content


def cloud_assets(photo,mask,clean,description,edited,dest,progress):
    progress("云端正在重建所选物件")
    if edited:
        x,y,w,h=bbox(mask)
        isolated=np.where(mask[:,:,None]>0,photo,255)[y:y+h,x:x+w]
        margin=max(8,round(.12*max(w,h)))
        isolated=np.pad(isolated,((margin,margin),(margin,margin),(0,0)),constant_values=255)
        change=queued(dest,"appearance","fal-ai/flux-pro/kontext",{
            "image_url":data_url(isolated),"prompt":
            "Render this same single item against plain white. Preserve viewpoint and identity. "
            "Apply visible details from this user description: "+description})
        obj=queued(dest,"mesh","fal-ai/trellis",{"image_url":change["images"][0]["url"]})
        model=obj["model_mesh"]
    else:
        obj=queued(dest,"mesh","fal-ai/sam-3/3d-objects",{
            "image_url":data_url(photo),"mask_urls":[data_url(mask)],"export_textured_glb":True})
        model=obj.get("model_glb") or (obj.get("individual_glbs") or [None])[0]
        if not model:
            raise ValueError("物件生成服务没有返回 GLB 模型。")
    progress("云端正在从修补后的背景延展四周环境")
    pano=queued(dest,"panorama","fal-ai/hunyuan_world",{
        "image_url":data_url(clean),"prompt":"Extend this exact place around the camera. Preserve its photographic era, lighting and layout. Keep the foreground empty."})
    panorama=Image.open(io.BytesIO(download(pano["image"]))).convert("RGB")
    return download(model),np.asarray(panorama)
