"""图案识别（完全本地）：OpenCV 模板匹配，支持多尺度与 Alpha 蒙版。"""
from __future__ import annotations

from dataclasses import dataclass
from typing import List, Optional, Sequence, Tuple

import cv2
import numpy as np


@dataclass
class Match:
    x: int
    y: int
    w: int
    h: int
    score: float

    @property
    def center(self) -> Tuple[int, int]:
        return (int(self.x + self.w / 2), int(self.y + self.h / 2))

    @property
    def rect(self) -> Tuple[int, int, int, int]:
        return (self.x, self.y, self.w, self.h)

    def to_dict(self) -> dict:
        return {"x": self.x, "y": self.y, "w": self.w, "h": self.h, "score": round(self.score, 4)}


def load_template(path) -> Tuple[np.ndarray, Optional[np.ndarray]]:
    """读取模板，返回 BGR 图与可选蒙版（来自 PNG alpha 通道）。"""
    data = np.fromfile(str(path), dtype=np.uint8)
    img = cv2.imdecode(data, cv2.IMREAD_UNCHANGED)
    if img is None:
        raise ValueError(f"无法读取模板图片: {path}")
    mask = None
    if img.ndim == 3 and img.shape[2] == 4:
        alpha = img[:, :, 3]
        mask = (alpha > 16).astype(np.uint8) * 255
        img = img[:, :, :3]
    elif img.ndim == 2:
        img = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
    return np.ascontiguousarray(img), mask


def _nms(matches: List[Match], overlap: float = 0.55) -> List[Match]:
    """按分数贪心抑制，避免同一目标被重复标注。"""
    if not matches:
        return []
    kept: List[Match] = []
    for m in sorted(matches, key=lambda x: -x.score):
        c = m.center
        if all(abs(c[0] - k.center[0]) > max(min(m.w, k.w) * overlap, 6) or
               abs(c[1] - k.center[1]) > max(min(m.h, k.h) * overlap, 6) for k in kept):
            kept.append(m)
    return kept


def _to_gray(img: np.ndarray) -> np.ndarray:
    """匹配用灰度：颜色数量对匹配帮助不大，灰度快 2~3 倍。"""
    if img.ndim == 3 and img.shape[2] >= 3:
        return cv2.cvtColor(img[:, :, :3], cv2.COLOR_BGR2GRAY)
    return img


def _resize(img: np.ndarray, w: int, h: int, shrink: bool) -> np.ndarray:
    interp = cv2.INTER_AREA if shrink else cv2.INTER_LINEAR
    return cv2.resize(img, (max(1, w), max(1, h)), interpolation=interp)


def find_template(
    screen_bgr: np.ndarray,
    template_bgr: np.ndarray,
    mask: Optional[np.ndarray] = None,
    threshold: float = 0.85,
    multi_scale: bool = True,
    max_results: int = 20,
    origin: Tuple[int, int] = (0, 0),
    scales: Optional[Sequence[float]] = None,
    max_side: int = 900,
) -> List[Match]:
    """在屏幕图中查找模板的所有出现位置。origin 为屏幕图左上角对应的屏幕坐标。

    做法：先灰度化，屏幕太大就先缩到 max_side 以内做多尺度粗搜（这一步最快），
    再把分数最高的那几个位置映射回原始分辨率做一次局部精定位，所以精度不丢。
    """
    if template_bgr is None or template_bgr.size == 0:
        return []
    th, tw = template_bgr.shape[:2]
    sh, sw = screen_bgr.shape[:2]
    if th > sh or tw > sw:
        return []

    gray_screen = _to_gray(screen_bgr)
    gray_tpl = _to_gray(template_bgr)

    work = 1.0
    if max_side and max(sw, sh) > max_side:
        work = float(max_side) / float(max(sw, sh))
    # 别把模板缩得太小：缩到 28px 以下，细节被抹平，相似度会假性下降
    min_side = min(tw, th)
    if min_side > 0:
        work = max(work, min(1.0, 28.0 / float(min_side)))
    if work < 0.999:
        gray_screen = _resize(gray_screen, int(sw * work), int(sh * work), True)
    else:
        work = 1.0

    sh2, sw2 = gray_screen.shape[:2]

    if scales is None:
        if not multi_scale:
            scales = [1.0]
        else:
            # 一定把 1.0 带上：模板和屏幕目标一样大时，缩放差 5% 就会把相似度打下去
            scales = sorted({round(float(v), 4) for v in
                             list(np.linspace(0.7, 1.35, 11)) + [0.9, 0.95, 1.0, 1.05, 1.1]})

    # 纯色模板在相关系数下是退化的（处处 1.0），改用平方差
    flat = float(np.std(gray_tpl)) < 2.0
    method = cv2.TM_SQDIFF_NORMED if flat else cv2.TM_CCOEFF_NORMED

    def score_of(res: np.ndarray) -> np.ndarray:
        res = np.nan_to_num(res, nan=0.0, posinf=0.0, neginf=0.0)
        return 1.0 - np.clip(res, 0.0, 1.0) if method == cv2.TM_SQDIFF_NORMED else res

    candidates: List[Match] = []
    ox, oy = origin
    m_s = None
    for s in scales:
        w, h = int(round(tw * float(s) * work)), int(round(th * float(s) * work))
        if w < 8 or h < 8 or w > sw2 or h > sh2:
            continue
        tpl_s = _resize(gray_tpl, w, h, shrink=float(s) * work < 1)
        if mask is not None:
            m_s = _resize(mask, w, h, shrink=float(s) * work < 1)
            try:
                res = cv2.matchTemplate(gray_screen, tpl_s, cv2.TM_CCORR_NORMED, mask=m_s)
                res = np.nan_to_num(res, nan=0.0, posinf=0.0, neginf=0.0)
            except cv2.error:
                continue
        else:
            try:
                res = score_of(cv2.matchTemplate(gray_screen, tpl_s, method))
            except cv2.error:
                continue

        # 缩过就先松一点收候选，最后在原分辨率上复核
        gate = threshold if work >= 0.999 else max(0.45, threshold - 0.15)
        loc = np.where(res >= gate)
        if len(loc[0]) == 0:
            continue
        scores = res[loc]
        order = np.argsort(-scores)[: max(80, max_results * 4)]
        for idx in order:
            y, x = int(loc[0][idx]), int(loc[1][idx])
            candidates.append(
                Match(int(round(x / work)), int(round(y / work)),
                      max(1, int(round(w / work))), max(1, int(round(h / work))),
                      float(scores[idx]))
            )

    if not candidates:
        return []

    kept = _nms(candidates)[:max_results]
    # 缩过的话，把最好的几个结果在原分辨率上再对一次：坐标更贴，也能把误命中筛掉
    if work < 1.0 and mask is None and kept:
        full_gray = _to_gray(screen_bgr)
        refined = []
        for idx, m in enumerate(kept):
            if idx < 3:
                got = _refine(full_gray, gray_tpl, m, threshold, flat)
                if got is not None:
                    refined.append(got)
                continue
            if m.score >= threshold:
                refined.append(m)
        kept = [m for m in refined if m.score + 1e-6 >= threshold]
        kept.sort(key=lambda m: -m.score)

    return [Match(m.x + ox, m.y + oy, m.w, m.h, m.score) for m in kept]

def _refine(gray_full: np.ndarray, gray_tpl: np.ndarray, m: Match,
            threshold: float, flat: bool) -> Optional[Match]:
    sh, sw = gray_full.shape[:2]
    margin = max(10, int(max(m.w, m.h) * 0.2))
    x0 = max(0, m.x - margin)
    y0 = max(0, m.y - margin)
    x1 = min(sw, m.x + m.w + margin)
    y1 = min(sh, m.y + m.h + margin)
    sub = gray_full[y0:y1, x0:x1]
    if sub.shape[0] < m.h or sub.shape[1] < m.w:
        return m
    tpl = _resize(gray_tpl, m.w, m.h, shrink=False)
    method = cv2.TM_SQDIFF_NORMED if flat else cv2.TM_CCOEFF_NORMED
    try:
        res = cv2.matchTemplate(sub, tpl, method)
    except cv2.error:
        return m
    res = np.nan_to_num(res, nan=0.0, posinf=0.0, neginf=0.0)
    if method == cv2.TM_SQDIFF_NORMED:
        res = 1.0 - np.clip(res, 0.0, 1.0)
    _min, maxv, _minloc, maxloc = cv2.minMaxLoc(res)
    if maxv + 1e-6 < threshold:
        return m
    return Match(x0 + maxloc[0], y0 + maxloc[1], m.w, m.h, float(maxv))


def crop(img: np.ndarray, rect: Tuple[int, int, int, int]) -> np.ndarray:
    x, y, w, h = rect
    x = max(0, min(x, img.shape[1] - 1))
    y = max(0, min(y, img.shape[0] - 1))
    w = max(1, min(w, img.shape[1] - x))
    h = max(1, min(h, img.shape[0] - y))
    return img[y:y + h, x:x + w].copy()


def save_image(path, img_bgr: np.ndarray) -> None:
    import os

    ext = os.path.splitext(str(path))[1].lower() or ".png"
    ok, buf = cv2.imencode(ext, img_bgr)
    if not ok:
        raise ValueError("图片编码失败")
    with open(str(path), "wb") as f:
        f.write(buf.tobytes())
