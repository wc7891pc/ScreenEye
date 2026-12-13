"""慧眼识别服务（本地）· 最小 HTTP 服务

被 escrcpy 的 preload 桥（middleware/screene）拉起，只监听 127.0.0.1。
能力来自 ScreenEye 的本地引擎：
- 文字识别：RapidOCR（onnx 离线模型），见 screen_ocr.py
- 找图：OpenCV 模板匹配，见 screen_vision.py
- 秒数：认「秒 / s / S」，见 screen_timer.py

接口
----
GET  /health                        → { ok, ocr, version }
POST /recognize  {device_id, image, mime, rules[]}  → { texts, rules[], w, h }
POST /ocr        {image, mime}                       → { texts[] }
POST /template   {image, template, threshold}        → { matches[] }
POST /reset      {device_id}                         → { ok }   清掉某设备的计数状态
POST /shutdown                                       → 退出进程

image / template 都是 base64（不带 data: 前缀也行）。
"""
from __future__ import annotations

import base64
import binascii
import json
import os
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Optional

HERE = os.path.dirname(os.path.abspath(__file__))

# 安装包里的 Python 可能是"嵌入式发行版"（目录下有 python3xx._pth）。
# 那种模式等于自带 -I（隔离模式），解释器不会把脚本所在目录放进 sys.path，
# 于是这里的 `from engine import ...` 就会报 ModuleNotFoundError: engine。
# 自己补一行，普通 Python 和嵌入式 Python 都能跑。
if HERE not in sys.path:
    sys.path.insert(0, HERE)


def _import_local():
    """导入同目录模块；失败时把诊断信息打出来（父进程会显示在面板日志里）。"""
    try:
        from engine import BridgeOcr
        from imageutil import decode_image as _decode
        from rules_engine import RuleRunner
        return BridgeOcr, _decode, RuleRunner
    except ModuleNotFoundError as exc:
        missing = getattr(exc, "name", "") or ""
        have = ""
        try:
            have = ", ".join(sorted(n for n in os.listdir(HERE) if n.endswith(".py")))
        except Exception:  # noqa: BLE001
            pass
        if missing in ("numpy", "cv2", "onnxruntime", "rapidocr_onnxruntime"):
            sys.stderr.write(
                "[screene] 缺少依赖 %s。请在 service 目录执行：python -m pip install -r requirements.txt\n" % missing
            )
        else:
            sys.stderr.write(
                "[screene] 找不到同目录模块 %s（service 目录：%s，现有 .py：%s）\n" % (missing, HERE, have)
            )
        raise


BridgeOcr, _decode_image, RuleRunner = _import_local()

SERVICE_VERSION = "1.1.0"

OCR = BridgeOcr()
RUNNER = RuleRunner(OCR)
_START = time.time()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = f"ScreenEyeBridge/{SERVICE_VERSION}"

    # ---- 基础 -------------------------------------------------------
    def log_message(self, fmt: str, *args: Any) -> None:  # noqa: A003
        sys.stderr.write("[screene] %s\n" % (fmt % args))

    def _send(self, code: int, data: dict) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _body(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0:
            return {}
        try:
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:  # noqa: BLE001
            return {}

    def do_GET(self) -> None:  # noqa: N802
        path = self.path.split("?")[0].rstrip("/") or "/"
        if path in ("/health", "/") :
            self._send(200, {
                "ok": True,
                "version": SERVICE_VERSION,
                "ocr": OCR.is_ready_lazy(),          # 不触发模型加载，只报告是否装了后端
                "backends": OCR.backends(),
                "uptime": round(time.time() - _START, 1),
                "python": sys.version.split()[0],
            })
            return
        self._send(404, {"ok": False, "error": "NO_ROUTE"})

    def do_POST(self) -> None:  # noqa: N802
        path = self.path.split("?")[0].rstrip("/") or "/"
        payload = self._body()
        try:
            if path == "/recognize":
                self._recognize(payload)
            elif path == "/ocr":
                img = _decode_image(payload)
                if img is None:
                    self._send(400, {"ok": False, "error": "BAD_IMAGE", "message": "图片解码失败"})
                    return
                items = OCR.recognize(img, minscore=float(payload.get("min_score") or 0.6))
                self._send(200, {"ok": True, "texts": [i.to_dict() for i in items]})
            elif path == "/template":
                self._template(payload)
            elif path == "/reset":
                RUNNER.reset(payload.get("device_id") or "")
                self._send(200, {"ok": True})
            elif path == "/shutdown":
                self._send(200, {"ok": True})
                threading.Timer(0.2, lambda: os._exit(0)).start()
            else:
                self._send(404, {"ok": False, "error": "NO_ROUTE"})
        except Exception as exc:  # noqa: BLE001
            sys.stderr.write(traceback.format_exc())
            self._send(500, {"ok": False, "error": "SERVER_ERROR", "message": str(exc)})

    # ---- 业务 -------------------------------------------------------
    def _recognize(self, payload: dict) -> None:
        img = _decode_image(payload)
        if img is None:
            self._send(400, {"ok": False, "error": "BAD_IMAGE", "message": "图片解码失败"})
            return
        result = RUNNER.run(
            device_id=payload.get("device_id") or "",
            img=img,
            rules=payload.get("rules") or [],
            min_score=float(payload.get("min_score") or 0.55),
            upscale=float(payload.get("upscale") or 1.0),
        )
        result["ok"] = True
        result["h"] = int(img.shape[0])
        result["w"] = int(img.shape[1])
        self._send(200, result)

    def _template(self, payload: dict) -> None:
        from screen_vision import find_template

        img = _decode_image(payload)
        tpl = _decode_image({"image": payload.get("template")})
        if img is None or tpl is None:
            self._send(400, {"ok": False, "error": "BAD_IMAGE", "message": "图片或模板解码失败"})
            return
        thr = float(payload.get("threshold") or 85)
        thr = thr / 100.0 if thr > 1 else thr
        matches = find_template(img, tpl, threshold=thr)
        self._send(200, {
            "ok": True,
            "matches": [
                {"score": round(float(m.score), 4), "rect": list(m.rect), "center": list(m.center)}
                for m in matches
            ],
        })


def main() -> int:
    port = 8731
    for i, arg in enumerate(sys.argv):
        if arg == "--port" and i + 1 < len(sys.argv):
            port = int(sys.argv[i + 1])
    bind = "127.0.0.1"
    httpd = ThreadingHTTPServer((bind, port), Handler)
    print(json.dumps({"ok": True, "port": port, "dir": HERE}, ensure_ascii=False), flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())