"""CPU inference for selecting objects and reconstructing a shared camera view."""
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image

ROOT = Path(__file__).resolve().parent
LABELS = """人 自行车 汽车 摩托车 飞机 公交车 火车 卡车 船 信号灯 消防栓 停车标志 停车计时器 长椅 鸟 猫 狗 马 羊 牛 大象 熊 斑马 长颈鹿 背包 雨伞 手提包 领带 行李箱 飞盘 滑雪板 单板滑雪板 球 风筝 球棒 棒球手套 滑板 冲浪板 网球拍 瓶子 酒杯 杯子 叉子 刀 勺子 碗 香蕉 苹果 三明治 橙子 西兰花 胡萝卜 热狗 披萨 甜甜圈 蛋糕 椅子 沙发 盆栽 床 餐桌 马桶 电视 笔记本电脑 鼠标 遥控器 键盘 手机 微波炉 烤箱 烤面包机 水槽 冰箱 书 钟表 花瓶 剪刀 玩具熊 吹风机 牙刷""".split()


@lru_cache(maxsize=3)
def session(name):
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    return ort.InferenceSession(str(ROOT / "models" / (name + ".onnx")),
                                options, providers=["CPUExecutionProvider"])


def infer(name, data):
    model = session(name)
    return model.run(None, {model.get_inputs()[0].name: np.ascontiguousarray(data[None], dtype=np.float32)})


def bbox(mask):
    x, y, w, h = cv2.boundingRect(np.uint8(mask))
    return [x, y, w, h]


def detect(image):
    h, w = image.shape[:2]
    scale = min(640 / w, 640 / h)
    sw, sh = round(w * scale), round(h * scale)
    left, top = (640 - sw) // 2, (640 - sh) // 2
    canvas = np.full((640, 640, 3), 114, np.uint8)
    canvas[top:top+sh, left:left+sw] = cv2.resize(image, (sw, sh))
    prediction, proto = infer("detector", canvas.transpose(2, 0, 1) / 255.)
    rows = prediction[0].T
    probs = rows[:, 4:84]
    scores = probs.max(axis=1)
    rows, probs, scores = rows[scores > .23], probs[scores > .23], scores[scores > .23]
    if not len(rows):
        return []
    boxes = rows[:, :4].copy()
    boxes[:, :2] -= boxes[:, 2:] / 2
    ids = np.asarray(cv2.dnn.NMSBoxes(boxes.tolist(), scores.tolist(), .23, .55)).ravel()
    objects = []
    for i in ids:
        category = int(np.argmax(probs[i]))
        if category == 0:  # Recommend manipulable objects rather than people.
            continue
        x, y, bw, bh = boxes[i]
        x0, y0 = max(0, int((x-left)/scale)), max(0, int((y-top)/scale))
        x1, y1 = min(w, int(np.ceil((x+bw-left)/scale))), min(h, int(np.ceil((y+bh-top)/scale)))
        logits = (rows[i, 84:] @ proto[0].reshape(32, -1)).reshape(160, 160)
        logits = cv2.resize(logits, (640, 640))[top:top+sh, left:left+sw]
        region = cv2.resize(logits, (w, h)) > 0
        mask = np.zeros((h, w), dtype=np.uint8)
        mask[y0:y1, x0:x1] = region[y0:y1, x0:x1] * 255
        fraction = np.mean(mask > 0)
        if fraction < .001 or fraction > .87:
            continue
        portable = category in set(range(24, 56)) | {63,64,65,66,67,73,74,75,76,77,78,79}
        rank = scores[i] * (1.45 if portable else .75) * min(1, fraction/.02)
        objects.append((rank, LABELS[category], mask, float(scores[i])))
    return sorted(objects, key=lambda obj: obj[0], reverse=True)[:6]


def manual_mask(image, box):
    h, w = image.shape[:2]
    x, y, bw, bh = box
    if min(bw,bh) < 6 or x < 0 or y < 0 or x+bw > w or y+bh > h or bw*bh > w*h*.94:
        raise ValueError("请在物件周围画一个较紧的框，保留一些背景。")
    mask = np.zeros((h, w), np.uint8)
    cv2.grabCut(image, mask, (x,y,bw,bh), None, None, 5, cv2.GC_INIT_WITH_RECT)
    result = np.uint8((mask == 1) | (mask == 3))*255
    if np.count_nonzero(result) < 24:
        raise ValueError("这个框没有分出物件，请调整边界。")
    return result


def inverse_depth(image):
    h, w = image.shape[:2]
    ratio = 518 / max(h, w)
    shape = (max(28, round(w*ratio/14)*14), max(28, round(h*ratio/14)*14))
    small = cv2.resize(image, shape, interpolation=cv2.INTER_CUBIC) / 255.
    data = (small - [.485,.456,.406]) / [.229,.224,.225]
    raw = infer("depth", data.transpose(2,0,1))[0][0]
    return cv2.resize(raw, (w, h), interpolation=cv2.INTER_CUBIC)


def read_rgb(path):
    with Image.open(path) as img:
        return np.array(img.convert("RGB"))


def repair(photo,mask):
    if not (ROOT/"models/inpaint.onnx").exists():
        return cv2.inpaint(photo,mask,5,cv2.INPAINT_TELEA)
    h,w=mask.shape
    rgb=cv2.resize(photo,(512,512),interpolation=cv2.INTER_AREA)
    small_mask=cv2.resize(mask,(512,512),interpolation=cv2.INTER_NEAREST)
    out=session("inpaint").run(None,{
        "image":np.ascontiguousarray(rgb.transpose(2,0,1)[None],dtype=np.float32)/255,
        "mask":(small_mask[None,None]>0).astype(np.float32)
    })[0][0].transpose(1,2,0)
    filled=cv2.resize(np.clip(out,0,255).astype(np.uint8),(w,h),interpolation=cv2.INTER_CUBIC)
    return np.where(mask[:,:,None]>0,filled,photo)
