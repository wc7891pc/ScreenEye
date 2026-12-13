"""规则判定：把「识别到的画面」变成「这条规则要不要动手」。

三种规则（和桌面版同一套语义，方便直接搬已有规则）：
- text   ：区域内出现某段文字
- timer  ：区域内倒计时数字「停住 N 秒」不动（必须带「秒」或 S/s，避免把关卡号当倒计时）
- image  ：区域内出现某个小图（模板匹配，可调相似度）

提准确率和提速的关键都在这里：
1. 有区域的规则只裁那一条区域去 OCR（像素少几倍 → 快；小字还能放大 → 准），
   没有区域的规则才整屏 OCR，且同一帧只做一次。
2. 同一块裁剪图内容没变（哈希相同）就直接复用上次识别结果，定时器照常计时。
3. 文字匹配先精确包含，再容忍 1~2 个字的 OCR 误识（相似度兜底），认得住的更多。
4. 秒数规则会把区域里的几段文字拼起来再解析，"12" 和 "S" 被切成两块的也能认。
5. 找图结果按「同一帧 + 同一阈值」缓存，画面不动时不重复算。

本模块不点屏幕，动作交给客户端（更安全，也方便 Dry Run）。
"""
from __future__ import annotations

import hashlib
import time
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

from screen_timer import TimerState, normalize_digits, parse_seconds_strict
from screen_vision import find_template

# 复用缓存的上限，防止长时间跑内存涨
_CROP_CACHE_MAX = 96
_FRAME_CACHE_MAX = 24


def _crop(img: np.ndarray, region: Optional[list]) -> tuple[np.ndarray, tuple[int, int]]:
    """region = [x, y, w, h]（相对整帧的像素）；返回裁剪图 + 偏移。"""
    if not region or len(region) != 4:
        return img, (0, 0)
    x, y, w, h = (int(v) for v in region)
    h_img, w_img = img.shape[:2]
    x = max(0, min(x, w_img - 1))
    y = max(0, min(y, h_img - 1))
    w = max(1, min(w, w_img - x))
    h = max(1, min(h, h_img - y))
    return img[y:y + h, x:x + w], (x, y)


def _norm(text: str) -> str:
    return normalize_digits(text).replace(" ", "").lower()


def _as_ratio(value, default: float) -> float:
    """相似度阈值两种写法都认：0.85（小数）或 85（百分数）。"""
    try:
        v = float(value)
    except (TypeError, ValueError):
        return default
    if v <= 0:
        return default
    return v / 100.0 if v > 1 else v


def _hash_bytes(arr: np.ndarray) -> str:
    """便宜的帧/裁剪哈希：缩到 48×48 灰度再算，几十微秒。"""
    import cv2

    try:
        small = cv2.resize(arr, (48, 48), interpolation=cv2.INTER_AREA)
    except cv2.error:
        small = arr
    return hashlib.blake2b(np.ascontiguousarray(small).tobytes(), digest_size=8).hexdigest()


def _edit_distance(a: str, b: str) -> int:
    if a == b:
        return 0
    if len(a) < len(b):
        a, b = b, a
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1]


def _text_match(hay: str, target: str) -> bool:
    """先精确包含；再按编辑距离给 OCR 误识留余量（"开始挑戦" 也认得出 "开始挑战"）。"""
    if not hay or not target:
        return False
    if target in hay:
        return True
    # 短词不做模糊：两三个字错一个就变意思了，容易误命中
    if len(target) < 4:
        return False
    if abs(len(hay) - len(target)) > max(1, len(target) // 3):
        return False
    allow = max(1, len(target) // 5)          # 5 个字容 1 个错，10 个字容 2 个
    return _edit_distance(hay, target) <= allow


class RuleRunner:
    def __init__(self, ocr) -> None:
        self._ocr = ocr
        self._timers: Dict[str, TimerState] = {}
        self._cache: Dict[str, Any] = {}
        self._crops: Dict[str, Any] = {}      # key -> {"hash": str, "items": [...]}
        self._frames: Dict[str, Any] = {}     # device -> {"hash": str, "hit": dict}

    def reset(self, device_id: str = "") -> None:
        if device_id:
            for key in list(self._timers):
                if key.startswith(f"{device_id}|"):
                    self._timers.pop(key, None)
            self._frames.pop(device_id, None)
            for key in list(self._crops):
                if key.startswith(f"{device_id}|"):
                    self._crops.pop(key, None)
            for key in list(self._cache):
                if key.startswith(f"{device_id}|"):
                    self._cache.pop(key, None)
        else:
            self._timers.clear()
            self._cache.clear()
            self._crops.clear()
            self._frames.clear()

    # ---------------------------------------------------------------- 主流程
    def run(self, device_id: str, img: np.ndarray, rules: List[dict],
            min_score: float = 0.5, upscale: float = 1.0) -> dict:
        now = time.monotonic()
        texts_out: List[dict] = []
        hits: List[dict] = []

        ocr_rules = [r for r in rules
                     if r.get("enabled") is not False
                     and (r.get("type") or "text").lower() in ("text", "timer")]
        ocr_items = []
        if ocr_rules and self._ocr.is_ready_lazy():
            ocr_items = self._ocr_items(device_id, img, ocr_rules, min_score, upscale)
            texts_out = [i.to_dict() for i in ocr_items]

        frame_hash = ""
        if any((r.get("type") or "").lower() == "image" for r in rules):
            frame_hash = _hash_bytes(img)

        for rule in rules:
            if rule.get("enabled") is False:
                continue
            rid = str(rule.get("id") or "")
            key = f"{device_id}|{rid}"
            rtype = (rule.get("type") or "text").lower()
            try:
                if rtype == "text":
                    hits.append(self._check_text(rule, ocr_items, key, now))
                elif rtype == "timer":
                    hits.append(self._check_timer(rule, ocr_items, key, now))
                elif rtype == "image":
                    hits.append(self._check_image(rule, img, key, now, frame_hash))
                else:
                    hits.append({"id": rid, "hit": False, "reason": f"未知规则类型 {rtype}"})
            except Exception as exc:  # noqa: BLE001
                hits.append({"id": rid, "hit": False, "reason": f"判定出错：{exc}"})

        return {"texts": texts_out, "rules": hits, "ts": time.time()}

    # ---------------------------------------------------------------- OCR 调度
    def _ocr_items(self, device_id: str, img: np.ndarray, rules: List[dict],
                   min_score: float, upscale: float):
        """一次识别搞定所有规则：能用区域就用区域的并集，省像素也省时间。

        经验：一次 OCR 的固定开销不小（检测模型会把图缩到固定尺寸），
        所以宁可识别一大块并集，也不要一条规则裁一刀。
        """
        regions = []
        for rule in rules:
            region = rule.get("region")
            if not region or len(region) != 4:
                return self._ocr_one(device_id, img, None, min_score, upscale)
            regions.append([int(round(float(v))) for v in region])

        h_img, w_img = img.shape[:2]
        x0 = min(r[0] for r in regions)
        y0 = min(r[1] for r in regions)
        x1 = max(r[0] + r[2] for r in regions)
        y1 = max(r[1] + r[3] for r in regions)
        x0, y0 = max(0, x0), max(0, y0)
        x1, y1 = min(w_img, x1), min(h_img, y1)
        union = [x0, y0, max(1, x1 - x0), max(1, y1 - y0)]

        # 并集占整屏太大（或太小可疑）就直接整屏，省得裁来裁去
        area = union[2] * union[3]
        if area > 0.35 * w_img * h_img or union[2] < 40 or union[3] < 24:
            return self._ocr_one(device_id, img, None, min_score, upscale)
        return self._ocr_one(device_id, img, union, min_score, upscale)

    def _ocr_one(self, device_id: str, img: np.ndarray, region: Optional[list],
                 min_score: float, upscale: float):
        sub, offset = _crop(img, region)
        if sub.size == 0:
            return []
        # 区域四周补一圈，文字贴着边也不会被切掉
        pad = 0
        if region:
            pad = max(8, int(round(max(sub.shape[:2]) * 0.06)))
            sub = _pad(sub, pad)

        cache_key = f"{device_id}|{region}"
        h = _hash_bytes(sub)
        cached = self._crops.get(cache_key)
        if cached and cached["hash"] == h:
            return cached["items"]

        ox, oy = offset
        items = self._ocr.recognize(sub, minscore=min_score, origin=(ox - pad, oy - pad),
                                    scale=upscale if upscale and upscale > 1 else None)
        if len(self._crops) > _CROP_CACHE_MAX:
            self._crops.clear()
        self._crops[cache_key] = {"hash": h, "items": items}
        return items

    # ---------------------------------------------------------------- 文字
    def _check_text(self, rule: dict, items, key: str, now: float) -> dict:
        rid = str(rule.get("id") or "")
        keyword = (rule.get("text") or "").strip()
        if not keyword:
            return {"id": rid, "hit": False, "reason": "规则没填文字"}
        region = rule.get("region")
        target = _norm(keyword)
        best = None
        for it in items:
            if region and not _in_region(it.to_dict()["rect"], region):
                continue
            if _text_match(_norm(it.text), target):
                best = it
                break
        if best is None:
            self._cache[key] = False
            return {"id": rid, "hit": False, "reason": f"没看到「{keyword}」"}
        rect = list(best.rect)
        point = [int(rect[0] + rect[2] / 2), int(rect[1] + rect[3] / 2)]
        first = not self._cache.get(key)
        self._cache[key] = True
        return {
            "id": rid,
            "hit": True,
            "once": bool(rule.get("once", True)) and not first,
            "reason": f"看到「{best.text}」",
            "text": best.text,
            "rect": rect,
            "point": point,
        }

    # ---------------------------------------------------------------- 秒数
    def _check_timer(self, rule: dict, items, key: str, now: float) -> dict:
        rid = str(rule.get("id") or "")
        region = rule.get("region")
        still = float(rule.get("still") or 2.0)     # 停住多少秒算触发
        best_item, best_value = None, None
        picked = []
        for it in items:
            if region and not _in_region(it.to_dict()["rect"], region):
                continue
            picked.append(it)
            value, _unit = parse_seconds_strict(it.text)
            if value is not None:
                best_item, best_value = it, value
                break

        # OCR 常把 "12" 和 "S" 拆成两块：拼起来再试一次
        if best_value is None and picked:
            joined = " ".join(t.text for t in sorted(picked, key=lambda t: (t.rect[1], t.rect[0])))
            value, _unit = parse_seconds_strict(joined)
            if value is not None:
                best_value = value
                best_item = picked[0]

        state = self._timers.setdefault(key, TimerState())
        state.update(best_value, now)
        idle = state.idle_seconds(now)
        if best_value is None:
            return {"id": rid, "hit": False, "reason": "区域内没读到带「秒 / S」的数字",
                    "value": None, "idle": 0}
        hit = idle >= still and not state.fired
        if hit:
            state.mark_fired()
        rect = list(best_item.rect) if best_item is not None else []
        point = [int(rect[0] + rect[2] / 2), int(rect[1] + rect[3] / 2)] if rect else None
        best_text = best_item.text if best_item is not None else ""
        reason = (f"「{best_text}」已经 {idle:.1f} 秒没变" if hit
                  else f"「{best_text}」已停 {idle:.1f} 秒（阈值 {still:.0f} 秒）")
        return {"id": rid, "hit": hit, "reason": reason, "value": best_value,
                "idle": round(idle, 2), "rect": rect, "point": point}

    # ---------------------------------------------------------------- 找图
    def _check_image(self, rule: dict, img: np.ndarray, key: str, now: float,
                     frame_hash: str = "") -> dict:
        rid = str(rule.get("id") or "")
        tpl_b64 = rule.get("template") or ""
        if not tpl_b64:
            return {"id": rid, "hit": False, "reason": "规则没有模板图"}
        from imageutil import decode_image

        tpl = decode_image({"image": tpl_b64})
        if tpl is None:
            return {"id": rid, "hit": False, "reason": "模板图解码失败"}
        sub, offset = _crop(img, rule.get("region"))
        thr = _as_ratio(rule.get("threshold"), 0.85)

        # 画面没变、阈值没变：直接复用上次的匹配结果
        cache_key = f"{key}|{frame_hash}|{thr:.3f}"
        cached = self._cache.get(f"img:{cache_key}")
        if cached is not None:
            matches = cached
        else:
            matches = find_template(sub, tpl, threshold=thr)
            if len(self._cache) > 512:
                self._cache.clear()
            self._cache[f"img:{cache_key}"] = matches

        if not matches:
            self._cache[key] = False
            return {"id": rid, "hit": False, "reason": "没找到这个图案"}
        m = matches[0]
        rect = [int(m.rect[0] + offset[0]), int(m.rect[1] + offset[1]), int(m.rect[2]), int(m.rect[3])]
        point = [int(rect[0] + rect[2] / 2), int(rect[1] + rect[3] / 2)]
        first = not self._cache.get(key)
        self._cache[key] = True
        return {"id": rid, "hit": True, "reason": f"找到图案（相似度 {m.score * 100:.0f}%）",
                "rect": rect, "point": point, "score": round(float(m.score), 4),
                "once": bool(rule.get("once", True)) and not first}


def _pad(img: np.ndarray, pad: int) -> np.ndarray:
    import cv2

    return cv2.copyMakeBorder(img, pad, pad, pad, pad, cv2.BORDER_REPLICATE)


def _in_region(rect: list, region: list) -> bool:
    x, y, w, h = rect
    rx, ry, rw, rh = (int(v) for v in region)
    cx, cy = x + w / 2, y + h / 2
    return rx <= cx <= rx + rw and ry <= cy <= ry + rh
