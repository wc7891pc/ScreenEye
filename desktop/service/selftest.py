"""离线自检：不需要手机、不需要 Electron 就能验证识别链路。

用法：
    python selftest.py

覆盖：
1. 秒数解析（秒 / s / S / 全角 / OCR 断字）
2. 文字规则命中与去重
3. 秒数"停住"触发逻辑
4. 找图（模板匹配）坐标换算
5. HTTP 服务 /health、/template、/recognize
"""
from __future__ import annotations

import base64
import json
import os
import sys
import threading
import time
import urllib.request

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)


def _b64_png(img: np.ndarray) -> str:
    import cv2

    ok, buf = cv2.imencode(".png", img)
    assert ok
    return "data:image/png;base64," + base64.b64encode(buf.tobytes()).decode()


def test_parse_seconds() -> None:
    from screen_timer import parse_seconds_strict

    cases = {
        "30秒": 30,
        "30 s": 30,
        "30S": 30,
        "3 0 秒": 30,
        "１２Ｓ": 12,
        "剩余5秒": 5,
        "00:30": None,     # 冒号时间不算倒计时单位
        "第30关": None,     # 没有秒单位不认
        "": None,
    }
    bad = []
    for text, want in cases.items():
        got, _ = parse_seconds_strict(text)
        if got != want:
            bad.append(f"{text!r} → {got}，期望 {want}")
    assert not bad, "秒数解析不符：" + "；".join(bad)
    print("✓ 秒数解析：秒 / s / S / 全角 / 断字 全部通过")


def test_rules_logic() -> None:
    from screen_ocr import TextItem
    from rules_engine import RuleRunner

    class FakeOcr:
        def __init__(self, items):
            self.items = items

        def is_ready_lazy(self):
            return True

        def recognize(self, img, minscore=0.6, origin=(0, 0), scale=None):
            return self.items

    img = np.zeros((720, 1280, 3), dtype=np.uint8)

    # 文字规则
    items = [TextItem(text="开始挑战", score=0.95, box=[[10, 10], [90, 10], [90, 40], [10, 40]], rect=(10, 10, 80, 30))]
    runner = RuleRunner(FakeOcr(items))
    rule = {"id": "r1", "type": "text", "text": "开始", "once": True}
    first = runner.run("dev", img, [rule])["rules"][0]
    second = runner.run("dev", img, [rule])["rules"][0]
    assert first["hit"] and first["once"] is False, first
    assert second["hit"] and second["once"] is True, second
    assert first["point"] == [50, 25], first
    print("✓ 文字规则：命中、坐标、同类只触发一次 通过")

    # 秒数规则：读数不变 2 秒后触发
    items = [TextItem(text="30秒", score=0.93, box=[[600, 600], [660, 600], [660, 630], [600, 630]], rect=(600, 600, 60, 30))]
    runner = RuleRunner(FakeOcr(items))
    rule = {"id": "t1", "type": "timer", "still": 1.0}
    res = runner.run("dev", img, [rule])["rules"][0]
    assert res["hit"] is False and res["value"] == 30, res
    time.sleep(1.2)
    res2 = runner.run("dev", img, [rule])["rules"][0]
    assert res2["hit"] is True, res2
    res3 = runner.run("dev", img, [rule])["rules"][0]
    assert res3["hit"] is False, "同一次静止不应重复触发"
    print("✓ 秒数规则：停住 1 秒触发、只触发一次 通过")


def test_template() -> None:
    from screen_vision import find_template

    screen = np.zeros((400, 600, 3), dtype=np.uint8)
    tpl = np.zeros((30, 40, 3), dtype=np.uint8)
    tpl[:, :] = (30, 200, 255)
    tpl[10:20, 10:30] = (255, 255, 255)
    screen[150:180, 220:260] = tpl
    matches = find_template(screen, tpl, threshold=0.9)
    assert matches, "模板没有命中"
    m = matches[0]
    assert abs(m.rect[0] - 220) <= 2 and abs(m.rect[1] - 150) <= 2, m.rect
    print(f"✓ 找图：命中 ({m.rect[0]},{m.rect[1]}) 相似度 {m.score:.3f}")


def test_http() -> None:
    port = 8899
    env = dict(os.environ, SCREENE_SELFTEST="1")
    proc = None
    try:
        import subprocess

        proc = subprocess.Popen(
            [sys.executable, os.path.join(HERE, "server.py"), "--port", str(port)],
            cwd=HERE, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        base = f"http://127.0.0.1:{port}"
        health = None
        for _ in range(60):
            try:
                with urllib.request.urlopen(base + "/health", timeout=1) as resp:
                    health = json.loads(resp.read().decode())
                break
            except Exception:  # noqa: BLE001
                time.sleep(0.3)
        assert health and health.get("ok"), "服务没起来"
        print(f"✓ /health：ok，OCR 后端 = {health['backends'] or '无（只影响文字规则）'}")

        screen = np.zeros((300, 400, 3), dtype=np.uint8)
        tpl = np.zeros((24, 24, 3), dtype=np.uint8)
        tpl[:, :] = (10, 240, 120)
        tpl[6:12, 6:18] = (250, 250, 250)
        screen[100:124, 200:224] = tpl
        body = json.dumps({"image": _b64_png(screen), "template": _b64_png(tpl), "threshold": 90}).encode()
        req = urllib.request.Request(base + "/template", data=body, headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=10) as resp:
            data = json.loads(resp.read().decode())
        assert data["ok"] and data["matches"], data
        print(f"✓ /template：{len(data['matches'])} 处命中")

        body = json.dumps({
            "device_id": "selftest",
            "image": _b64_png(screen),
            "rules": [{"id": "x", "type": "text", "text": "不存在的字"}],
        }).encode()
        req = urllib.request.Request(base + "/recognize", data=body, headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.loads(resp.read().decode())
        assert data["ok"] and data["rules"][0]["hit"] is False, data
        print("✓ /recognize：规则返回结构正常")
    finally:
        if proc is not None:
            proc.terminate()


def main() -> int:
    test_parse_seconds()
    test_rules_logic()
    test_template()
    test_http()
    print("\n全部通过：识别服务可用。手机画面另需在 escrcpy 里连设备实测。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())