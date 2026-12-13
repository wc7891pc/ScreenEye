"""图片解码小工具：base64（可带 data: 前缀）→ BGR ndarray。"""
from __future__ import annotations

import base64
import binascii
from typing import Optional

import numpy as np


def decode_image(payload: dict) -> Optional[np.ndarray]:
    import cv2

    raw = payload.get("image") or payload.get("template")
    if not raw:
        return None
    if isinstance(raw, str) and raw.startswith("data:"):
        raw = raw.split(",", 1)[-1]
    try:
        buf = base64.b64decode(raw, validate=False)
    except (binascii.Error, ValueError):
        return None
    arr = np.frombuffer(buf, dtype=np.uint8)
    if arr.size == 0:
        return None
    return cv2.imdecode(arr, cv2.IMREAD_COLOR)
