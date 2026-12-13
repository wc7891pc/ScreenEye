# 第三方组件与署名

ScreenEye v2.1 桌面端基于 [escrcpy](https://gitee.com/viarotel-org/escrcpy)（MIT，Copyright © viarotel）改造，合并时保留其 LICENSE 与署名：

- escrcpy：设备管理、ADB 适配、scrcpy 启动与录制等底座能力。
- scrcpy（Genymobile，Apache-2.0）：`resources/extra` 内的 scrcpy-server 与各平台可执行文件随上游一并分发。
- Electron / Vue / Element Plus：按各自许可证。
- RapidOCR（Apache-2.0）+ onnxruntime（MIT）：Python 识别服务里的文字识别。
- OpenCV（Apache-2.0）：模板匹配与图像处理。

本仓库自身新增代码（`desktop/electron/middleware/screene`、`desktop/src/views/screen-eye`、`desktop/service`、`install.mjs`）为 MIT，见 LICENSE。
