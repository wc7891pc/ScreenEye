"""OCR 适配层：把 ScreenEye 的 RapidOCR 引擎包装成服务可用形态，并给出可用的后端列表。

优先级：
1. rapidocr_onnxruntime（和桌面版完全一致的模型，推荐）
2. pytesseract（装了 Tesseract 也能用，精度差一些）
3. 都没有 → 返回空结果，/health 里 ocr=false，界面提示装依赖
"""
from __future__ import annotations

import importlib.util
from typing import List

import numpy as np

from screen_ocr import OcrEngine as _ScreenOcr, TextItem


def _has(module: str) -> bool:
    try:
        return importlib.util.find_spec(module) is not None
    except (ImportError, ValueError):
        return False


class BridgeOcr:
    def __init__(self) -> None:
        self._ocr = _ScreenOcr()
        self._tess = None

    # ---- 能力探测 ---------------------------------------------------
    def backends(self) -> List[str]:
        out = []
        if _has("rapidocr_onnxruntime"):
            out.append("rapidocr")
        if _has("pytesseract"):
            out.append("tesseract")
        return out

    def is_ready_lazy(self) -> bool:
        """不加载模型，只回答"有没有可用后端"。"""
        return bool(self.backends())

    @property
    def ready(self) -> bool:
        return self._ocr.is_ready or bool(self._tess)

    def warmup(self) -> None:
        self._ocr.warmup()

    # ---- 识别 -------------------------------------------------------
    def recognize(self, img_bgr: np.ndarray, minscore: float = 0.5,
                  origin: tuple = (0, 0), scale: float = 1.0) -> List[TextItem]:
        if _has("rapidocr_onnxruntime"):
            # 显式传 scale / origin，避免 screen_ocr 去 import 桌面版的 config
            return self._ocr.recognize(img_bgr, min_score=minscore, origin=origin, scale=scale)
        if _has("pytesseract"):
            return self._recognize_tesseract(img_bgr, minscore)
        return []

    def _recognize_tesseract(self, img_bgr: np.ndarray, minscore: float) -> List[TextItem]:
        import cv2
        import pytesseract

        if self._tess is None:
            self._tess = True
        # pytesseract 认中文需要 chi_sim 语言包
        data = pytesseract.image_to_data(
            cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB),
            lang="chi_sim+eng",
            output_type=pytesseract.Output.DICT,
        )
        items: List[TextItem] = []
        n = len(data.get("text", []))
        for i in range(n):
            text = (data["text"][i] or "").strip()
            if not text:
                continue
            try:
                conf = float(data["conf"][i]) / 100.0
            except (TypeError, ValueError):
                conf = 0.0
            if conf < minscore:
                continue
            x, y, w, h = (data["left"][i], data["top"][i], data["width"][i], data["height"][i])
            box = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
            items.append(TextItem(text=text, score=conf, box=box, rect=(x, y, w, h)))
        return items