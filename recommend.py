import json

import cv2
import numpy as np

from cloud_io import ProviderError, request, setting
from provider import data_url
from vision import bbox, manual_mask


def overlap(a, b):
    x, y, w, h = a
    p, q, s, t = b
    area = max(0, min(x+w, p+s)-max(x, p)) * max(0, min(y+h, q+t)-max(y, q))
    return area / max(1, w*h + s*t - area)


def locate_object(image, description):
    """Locate one user-described object, without inventing an absent object."""
    key = setting("OPENAI_API_KEY")
    if not key:
        raise ProviderError("Add your OpenAI key in API to locate this object.")
    prompt = ('Locate the one object described by the user in this photograph. Do not invent objects. '
              'Return only JSON {"found":true,"name":"short English name",'
              '"box":[left,top,right,bottom]} with coordinates normalized from 0 to 1000. '
              'If the described object is not visibly present, return {"found":false}. '
              'The bounding box must tightly enclose the complete visible object. '
              'User description: ' + description)
    response = request("OpenAI", "POST", "https://api.openai.com/v1/chat/completions",
        headers={"Authorization": "Bearer " + key},
        json={"model": setting("OPENAI_VISION_MODEL", "gpt-5.4"),
              "response_format": {"type": "json_object"},
              "messages": [{"role": "user", "content": [{"type": "text", "text": prompt},
                  {"type": "image_url", "image_url": {"url": data_url(image), "detail": "high"}}]}]}).json()
    try:
        value = json.loads(response["choices"][0]["message"]["content"])
        if value.get("found") is not True:
            raise ProviderError("No matching object was found. Try a clearer description or draw a box.")
        bounds = np.asarray(value["box"], dtype=float)
        if bounds.shape != (4,) or not np.isfinite(bounds).all():
            raise ValueError()
        left, top, right, bottom = np.clip(bounds, 0, 1000)
        height, width = image.shape[:2]
        x0, y0, x1, y1 = np.rint([left*width/1000, top*height/1000, right*width/1000, bottom*height/1000]).astype(int)
        if x1-x0 < 6 or y1-y0 < 6:
            raise ValueError()
        return str(value.get("name") or description[:40])[:80], [int(x0), int(y0), int(x1-x0), int(y1-y0)]
    except (KeyError, IndexError, ValueError, TypeError):
        raise ProviderError("OpenAI did not return a valid selection. You can draw a box instead.") from None


def recommend(image, detections, language="zh"):
    key = setting("OPENAI_API_KEY")
    if not key:
        raise ProviderError("请先配置 OPENAI_API_KEY，或选择本地识别。")
    prompt = (
        "推荐图中最多五件值得在记忆场景中拿起观察的独立物件，按可辨识性、轮廓和叙事价值排序。"
        "排除人物和背景。仅描述可见的形状、颜色和材质线索，勿猜测经历。"
        '仅返回 JSON 对象 {"objects":[{"name":"中文短名","description":"中文外观描述",'
        '"box":[left,top,right,bottom]}]}。坐标相对整张照片归一化为 0 到 1000。'
    )
    if language == "en":
        prompt = ('Identify up to five distinct movable objects visible in this photograph, ordered by '
                  'recognizability and narrative interest. Exclude people, surfaces and background. '
                  'Describe only visible shape, color and material; do not invent a history. '
                  'Use short English names and English descriptions. Return only JSON: '
                  '{"objects":[{"name":"short name","description":"visual description",'
                  '"box":[left,top,right,bottom]}]}. Coordinates are normalized from 0 to 1000.')
    response = request("OpenAI", "POST", "https://api.openai.com/v1/chat/completions",
        headers={"Authorization": "Bearer " + key},
        json={"model": setting("OPENAI_VISION_MODEL", "gpt-5.4"),
              "response_format": {"type": "json_object"},
              "messages": [{"role": "user", "content": [{"type": "text", "text": prompt},
                  {"type": "image_url", "image_url": {"url": data_url(image), "detail": "high"}}]}]}).json()
    try:
        items = json.loads(response["choices"][0]["message"]["content"])["objects"]
        if not isinstance(items, list):
            raise ValueError()
    except (IndexError, KeyError, TypeError, ValueError):
        raise ProviderError("OpenAI 未返回有效的物件列表。") from None
    h, w = image.shape[:2]
    result = []
    for item in items[:5]:
        try:
            left, top, right, bottom = np.clip(np.array(item["box"], float), 0, 1000)
            x, y, end_x, end_y = np.rint(np.array([left*w, top*h, right*w, bottom*h])/1000).astype(int)
            box = [x, y, end_x-x, end_y-y]
            if min(box[2:]) < 6:
                continue
            match = max(detections, key=lambda d: overlap(bbox(d[2]), box), default=None)
            mask = match[2] if match and overlap(bbox(match[2]), box) >= .50 else manual_mask(image, box)
            if any(overlap(bbox(mask), bbox(m)) > .88 for _, _, m in result):
                continue
            name, desc = item["name"].strip()[:80], item["description"].strip()[:300]
            if name and desc:
                result.append((name, desc, mask))
        except (KeyError, ValueError, TypeError, AttributeError, cv2.error):
            continue
    return result
