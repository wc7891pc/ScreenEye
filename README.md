# 慧眼屏幕助手 ScreenEye v2.1 · 投屏识别面板

从 v2.1 起，ScreenEye 桌面端换成「escrcpy 底座 + 慧眼面板」：设备连接、投屏、识别自动化在**同一块面板**里，不再另开窗口。老版本（v2.0 及以前，PySide6 单机版）留在 tag `v2.0`。

把 [escrcpy](https://gitee.com/viarotel-org/escrcpy) 的设备连接、投屏能力和 ScreenEye 的**画面识别自动化**合成**同一块面板**：不另开窗口，默认走 scrcpy 的 H.264 视频流，**30~60 帧**看屏；要最省资源时切「兼容 · 截图」，2~3 帧但零额外依赖。

v2.1 这块面板**同时盯多台设备**：多选几台就多开几路流，一屏网格里都看得到、都能单独配规则；还补回了**取坐标**和**录制动作**，看到的画面就是设备原生像素（不再缩成 1280 宽）。

底子是 escrcpy（ADB 适配、设备管理、scrcpy 录制都直接继承），本仓库只做加法：一个 preload 桥 + 一个 Vue 页面 + 一个本地 Python 识别服务。

## 里面有什么

```
desktop/electron/middleware/screene/index.js   preload 桥：抓帧 / 点击 / 管理识别服务 / 转发识别请求
desktop/electron/middleware/screene/cast.js    高帧通道：起 scrcpy-server，收 H.264 流
desktop/electron/middleware/screene/protocol.js 流切包（12 字节编解码信息 + 定长包）
desktop/electron/middleware/screene/avc.js     SPS 解析 → avc1.PPCCLL
desktop/electron/middleware/screene/version.js 版本号 + 更新源（唯一版本源头）
desktop/electron/middleware/screene/updater.js 检查更新 / 下载安装包 / 启动安装程序
desktop/src/views/screen-eye/index.vue         面板页面：多设备网格 + 取坐标 + 圈区域 + 录动作 + 规则 + 日志（路由 /screen-eye）
desktop/service/                               本地识别服务（HTTP，只监听 127.0.0.1）
  server.py        /health /recognize /ocr /template /reset /shutdown
  engine.py        OCR 适配层（RapidOCR 优先，Tesseract 兜底）
  rules_engine.py  文字 / 秒数 / 找图 三类规则判定
  screen_ocr.py    从 ScreenEye 搬过来的 OCR 引擎（原样复用）
  screen_timer.py  秒数解析（认「秒」「s」「S」，全角也认）
  screen_vision.py 模板匹配（多尺度 + 蒙版）
  selftest.py      离线自检，不用手机也能跑
test/protocol.test.mjs                          视频流协议自测（node 直接跑）
install.mjs                                    一键合并进 escrcpy 源码树
docs/对接说明.md                                数据流、坐标换算、打包细节
```

## 版本与更新

- 面板右上角显示当前版本（`v2.1.0`），点「检查更新」会去 GitHub / Gitee 查最新发行版；有新版能直接下载安装包并运行，装完重启即可。
- 启动后每 24 小时静默检查一次，有新版本时按钮上亮一个小红点，日志里也会写一行。
- 版本号只有一个源头：`desktop/electron/middleware/screene/version.js` 里的 `APP_VERSION`。合并脚本会把它同步进 `desktop/package.json`，`tag`、发行版标题、安装包文件名都要跟着它走。
- 更新器沿用 v2.0 的老逻辑：GitHub API 走 REST，被限流（403）时退回 `releases/latest` 的 302 跳转解析 tag；Gitee 走公开 API；任何网络异常都只写进弹窗的 errors，不会让面板崩。

## 合并

```bash
git clone https://gitee.com/viarotel-org/escrcpy
node install.mjs ./escrcpy            # 产品名默认 ScreenEye
cd escrcpy && pnpm install && pnpm dev
```

想换产品名：`node install.mjs ./escrcpy --name="你的名字"`。

合并脚本是**幂等**的（重复跑不会重复插入），会做 9 处改动：拷 3 个目录、注册 preload、加顶栏页签、补两个语言包、改打包配置（产品名 + 把 `service/` 带进安装包）、写版本号 2.1.0。想看它改什么先 `--dry`。

装识别服务依赖：

```bash
cd desktop/service
python -m pip install -r requirements.txt
python selftest.py
```

出安装包：`pnpm build && pnpm build:electron`，产物在 `desktop/dist-release`。

## 面板怎么用

1. 先在「设备」页把手机连上（USB 或无线都行，走 escrcpy 原有的连接流程）。
2. 切到「慧眼」页签，在上方**多选设备**（选几台就同屏几台），点「全部投屏」。每台一个格子，格子右上角能单独「开始 / 停止」。
3. 画面有两种走法：
   - **高帧 · 视频流**（默认）：每台起自己的 scrcpy-server，拿 H.264 流自己解，30~60 帧，码率 8 / 16 / 24 / 32 Mbps 可调，默认 **16 Mbps**。
   - **兼容 · 截图**：`adb screencap` 轮询，约 2~3 帧，视频流起不来时自动兜底。

   两种模式都按**设备原生分辨率**取帧，面板里看到的就是原画质（放大用顶栏「缩放」，不会为了省带宽偷偷降分辨率）。
4. 点哪一格，右侧规则面板就切到那台设备 —— **规则和动作都是按设备存的**（`screene.workspace.v2`），A 设备的规则不会跑到 B 设备上；要批量下发，用「同步到其它选中设备」。
5. 新增规则后，在画面上**拖一个框**圈范围（工具条切「圈选规则区域」），再填条件：

| 规则 | 判定 | 什么时候动手 |
| --- | --- | --- |
| 文字 | 区域里出现指定文字 | 第一次看到就动手（同类不重复） |
| 秒数 | 区域里读到「30秒」「30s」「30S」，且数字**停住 N 秒** | 停住超过阈值才动手，避免读到一半就点 |
| 找图 | 区域里出现指定小图，相似度 ≥ 阈值 | 命中即动手，模板直接在画面上框一下就截好了 |

6. 命中后三种收尾：「只提醒」只记日志；「点一下」自动 `input tap`（点位可以用「取点」在画面上指，不指就点命中位置）；「播放动作」跑一段录制好的点击/滑动序列。
7. **取坐标**：工具条切「取坐标」，在画面上点任意位置，设备物理像素坐标立刻显示在工具条并复制到剪贴板 —— 写规则、调坐标都靠它。
8. **录制动作**：点「录制动作」，然后在画面上点几下 / 拖几下，每步的坐标和间隔（80 ms ~ 8 s）都会记下来；停止后自动存进该设备的动作库，可以重命名、单独「播放」，也能挂到规则上。
9. 规则和动作都能按设备「导出 / 导入」JSON，和桌面版规则互转。
10. 「检查更新」在顶栏右侧，和版本号挨着；有新版时按钮上有红点。

## 多设备与清晰度是怎么做到的

- **一路设备一个会话**：`cast.js` 里是一张 `sessions` 表，每台设备自己的 scid、端口、scrcpy-server 进程和 socket，互不干扰；视频包带 `deviceId` 出来，页面按设备分发到各自的 `VideoDecoder` 和 canvas。
- **不降分辨率**：解码出来直接 `drawImage` 到 `canvas.width = frame.displayWidth`，CSS 只负责等比缩放到格子大小；截图兜底也传 `width: 0`（不缩放），所以"看到的"和"识别的"是同一张原生像素图。
- **识别串行跑**：多设备时一轮里逐台识别，避免同时压 RapidOCR；间隔可调 0.5~3 秒，单台时和单设备版行为一致。
- **动作在 preload 里执行**：`runActions` 用 Node 的定时器按时间轴发 `input tap/swipe`，窗口最小化也不会被 Chromium 节流打断。

## 几个实现取舍

- **画面不内嵌 scrcpy 窗口，也不靠截图轮询。** escrcpy 是 `spawn` 外部 scrcpy 进程，那个原生窗口塞不进 Electron 面板；截图轮询又卡在 2~3 帧。所以这里直接当 scrcpy 的客户端：`tunnel_forward` + `adb forward` 把视频 socket 拉到本机，按 scrcpy 的协议切包，交给 WebCodecs 的 `VideoDecoder` 硬解，解出来画 canvas。面板里的画面就是设备原生像素，帧率跟 scrcpy 自己看屏一样。
- **不引播放库。** H.264 走 WebCodecs（Electron 自带 Chromium 就支持），不装 jmuxer、不装 ffmpeg、不转码——省一个依赖，也省一次转封装延迟。
- **识别在 Python 侧做，不在渲染进程做。** RapidOCR 是 Python 生态，塞进 Electron 要重打包 onnx 运行时，不值。服务只监听 `127.0.0.1`，用的时候才拉起。
- **坐标只存百分比。** 规则跟着设备走：换分辨率、换缩放都不跑偏。

## 版本号同步清单（发版前对一遍）

| 位置 | 值 |
| --- | --- |
| `desktop/electron/middleware/screene/version.js` | `APP_VERSION = '2.1.0'` |
| `desktop/package.json` | `"version": "2.1.0"`（合并脚本自动写） |
| Git tag | `v2.1` |
| 发行版标题 | `ScreenEye v2.1` |
| 安装包文件名 | `ScreenEye-2.1.0-Setup.exe` |

## 已知限制

- 高帧模式依赖三件事：设备有 H.264 编码器、scrcpy-server 与 scrcpy 版本对得上、内核有 WebCodecs（Electron 30+ 都行，escrcpy 现在是 Electron 42）。任一条不满足，面板会打出具体原因并自动退回截图模式，不会白屏。
- 视频流是"看"的通道，触控仍走 `adb input tap`，所以点击有几十毫秒的 adb 往返；要极低延迟的连续手势，后续可以加 scrcpy 的 control socket。
- 多设备同屏会抢 USB 带宽和 CPU：两三台 16 Mbps 一般没问题，再往上建议降到 8 Mbps 或减少同时投屏的台数。
- 录制动作按画面上**框出的位移**记滑动，不是真实手势轨迹；弧形滑动会记成直线，够用但不等于原样回放。
- 文字识别要 Python 环境。装机没 Python 时，页面顶部会亮红点并给提示；把便携版 Python 解到 `desktop/service/python/` 就随包带走了。
- 找图模板建议 40~400 px，太小容易误匹配到相似色块。
- 秒数规则必须带单位（秒 / s / S），这是故意的：避免把「第30关」当成倒计时。

## 许可

- 本仓库代码：MIT。
- escrcpy 上游：MIT（Copyright © viarotel），合并后请保留其 LICENSE 与署名。
- RapidOCR / onnxruntime / OpenCV / NumPy 各自遵循其原许可。