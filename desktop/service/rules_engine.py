"""规则判定：把「识别到的画面」变成「这条规则要不要动手」。

三种规则（和桌面版同一套语义，方便直接搬已有规则）：
- text   ：区域内出现某段文字
- timer  ：区域内倒计时数字「停住 N 秒」不动（必须带「秒」或 S/s，避免把关卡号当倒计时）
- image  ：区域内出现某个小图（模板匹配，可调相似度）

每次 /recognize 都返回所有规则的状态，前端只负责显示与执行动作；
本模块不点屏幕，动作交给客户端（更安全，也方便 Dry Run）。
"""
from __future__ import annotations

import time
from typing import Any, Dict, List, Optional

import numpy as np

from screen_timer import TimerState, normalize_digits, parse_seconds_strict
from screen_vision import find_template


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


def _as_ratio(value, default: float) -> float:
    """相似度阈值两种写法都认：0.85（小数）或 85（百分数）。"""
    try:
        v = float(value)
    except (TypeError, ValueError):
        return default
    if v <= 0:
        return default
    return v / 100.0 if v > 1 else v


def _norm(text: str) -> str:
    return normalize_digits(text).replace(" ", "").lower()


class RuleRunner:
    def __init__(self, ocr) -> None:
        self._ocr = ocr
        self._timers: Dict[str, TimerState] = {}
        self._cache: Dict[str, Any] = {}

    def reset(self, device_id: str = "") -> None:
        if device_id:
            for key in list(self._timers):
                if key.startswith(f"{device_id}|"):
                    self._timers.pop(key, None)
            self._cache.pop(device_id, None)
        else:
            self._timers.clear()
            self._cache.clear()

    # ---------------------------------------------------------------- 主流程
    def run(self, device_id: str, img: np.ndarray, rules: List[dict],
            min_score: float = 0.55, upscale: float = 1.0) -> dict:
        now = time.monotonic()
        texts_out: List[dict] = []
        hits: List[dict] = []

        # 需要 OCR 的规则（文字 / 秒数）一次性识别整帧，再按区域过滤，比逐条识别快得多
        need_ocr = [r for r in rules if (r.get("type") or "text") in ("text", "timer")]
        ocr_items = []
        if need_ocr and self._ocr.is_ready_lazy():
            ocr_items = self._ocr.recognize(img, minscore=min_score, scale=upscale)
            texts_out = [i.to_dict() for i in ocr_items]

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
                    hits.append(self._check_image(rule, img, key, now))
                else:
                    hits.append({"id": rid, "hit": False, "reason": f"未知规则类型 {rtype}"})
            except Exception as exc:  # noqa: BLE001
                hits.append({"id": rid, "hit": False, "reason": f"判定出错：{exc}"})

        return {"texts": texts_out, "rules": hits, "ts": time.time()}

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
            if target in _norm(it.text):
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
        for it in items:
            if region and not _in_region(it.to_dict()["rect"], region):
                continue
            value, _unit = parse_seconds_strict(it.text)
            if value is not None:
                best_item, best_value = it, value
                break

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
    def _check_image(self, rule: dict, img: np.ndarray, key: str, now: float) -> dict:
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
        matches = find_template(sub, tpl, threshold=thr)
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


def _in_region(rect: list, region: list) -> bool:
    x, y, w, h = rect
    rx, ry, rw, rh = (int(v) for v in region)
    cx, cy = x + w / 2, y + h / 2
    return rx <= cx <= rx + rw and ry <= cy <= ry + rh