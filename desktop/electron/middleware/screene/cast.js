/**
 * 高帧画面通道：直连 scrcpy 的 H.264 流
 *
 * 为什么不用截图轮询：adb screencap 一张 1080p 要 300~500ms，天花板就是 2~3 帧。
 * 想高帧只能走 scrcpy 自己的视频流（设备侧硬编码，30~60 帧，码率可调）。
 *
 * 这里做的是"客户端"那一半：
 *   1. 把 escrcpy 自带的 scrcpy-server 推到设备
 *   2. app_process 起 server，tunnel_forward 让它监听 localabstract:scrcpy_<scid>
 *   3. adb forward tcp:<port> 把这条 socket 拉到本机
 *   4. 读视频 socket：先 12 字节编解码信息（codec/宽/高），之后是定长包
 *        每包 = 8 字节 PTS(带 config/key 标志) + 4 字节长度 + H.264 数据
 *   5. 把每个 H.264 包（带 pts / 关键帧 / 配置帧标志）丢给渲染进程，
 *      渲染进程用 WebCodecs 的 VideoDecoder 直接解，解出来画到 canvas 上
 *
 * 全程不落盘、不转码：设备硬编码 → 直接进解码器 → canvas，30~60 帧很快，CPU 也低。
 */
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { sheller } from '$electron/helpers/shell/index.js'
import { getScrcpy, getScrcpyDir } from '$electron/configs/which/index.js'
import { createPacketReader } from './protocol.js'

const execFileAsync = promisify(execFile)

const SERVER_ARGS = {
  log_level: 'info',
  audio: 'false',
  video: 'true',
  control: 'false',           // 触控仍走 adb input tap，不必开控制通道
  tunnel_forward: 'true',
  cleanup: 'false',
  send_device_meta: 'false',  // 不要设备名，省得解析不定长字符串
  send_frame_meta: 'true',    // 要每包 12 字节包头，能干净切包
  send_dummy_byte: 'false',
  video_codec: 'h264',        // WebCodecs 走 H.264 最稳（H.265 看设备与内核支持）
  max_fps: '60',
  video_bit_rate: '8000000',  // 8 Mbps，1080p 60 帧够用；可被设置覆盖
}

/**
 * scrcpy 4.0 起把 send_codec_meta 改名成 send_stream_meta（同时管 codec 和会话/宽高）。
 * 名字传错 server 会直接退出，所以按探测到的版本挑。
 */
function streamMetaArg(version) {
  const major = Number(String(version).split('.')[0]) || 4
  return major >= 4 ? { send_stream_meta: 'true' } : { send_codec_meta: 'true' }
}

function randomScid() {
  return Math.random().toString(16).slice(2, 10).padEnd(8, '0')
}

function findServerJar() {
  if (process.env.SCRCPY_SERVER && fs.existsSync(process.env.SCRCPY_SERVER))
    return process.env.SCRCPY_SERVER

  const dirs = []
  try {
    dirs.push(getScrcpyDir())
  }
  catch {
    // 拿不到配置目录就退到下面
  }
  if (process.resourcesPath)
    dirs.push(path.join(process.resourcesPath, 'extra/common/scrcpy'))

  for (const dir of dirs) {
    try {
      const hit = fs.readdirSync(dir).find(name => name.startsWith('scrcpy-server'))
      if (hit)
        return path.join(dir, hit)
    }
    catch {
      // 目录不存在，继续找
    }
  }
  return ''
}

let cachedVersion = ''

async function scrcpyVersion() {
  if (cachedVersion)
    return cachedVersion
  let bin = 'scrcpy'
  try {
    bin = getScrcpy() || 'scrcpy'
  }
  catch {
    // 用 PATH 里的
  }
  try {
    const { stdout } = await execFileAsync(bin, ['--version'], { timeout: 8000 })
    const match = String(stdout).match(/scrcpy\s+(\d+\.\d+(?:\.\d+)?)/i)
    if (match) {
      cachedVersion = match[1]
      return cachedVersion
    }
  }
  catch {
    // 下面给个保守默认值
  }
  // 4.1 是 escrcpy 当前内置版本；版本号只影响 server 参数校验，猜错会报错并回退截图模式
  cachedVersion = '4.1'
  return cachedVersion
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.once('listening', () => server.close(() => resolve(true)))
    server.listen(port, '127.0.0.1')
  })
}

async function pickPort() {
  for (let i = 0; i < 40; i++) {
    const port = 28100 + Math.floor(Math.random() * 200)
    // eslint-disable-next-line no-await-in-loop
    if (await isPortFree(port))
      return port
  }
  throw new Error('没有空闲端口给视频流用')
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

class CastSession {
  constructor(deviceId, options = {}) {
    this.deviceId = deviceId
    this.options = options
    this.scid = randomScid()
    this.port = 0
    this.socket = null
    this.serverProc = null
    this.width = 0
    this.height = 0
    this.codec = ''
    this.state = 'idle'          // idle → push → start → forward → connect → streaming
    this.error = ''
    this.frames = 0
    this.bytes = 0
    this.reader = createPacketReader()
    this.stopped = false
  }

  _emit(packet) {
    if (!packet?.data?.length)
      return
    this.bytes += packet.data.length
    // 多设备同屏：每个包都带上设备号，渲染层按设备分发
    fanout({ deviceId: this.deviceId, ...packet })
  }

  async start() {
    if (this.state !== 'idle')
      return this.info()

    this.state = 'push'
    const jar = findServerJar()
    if (!jar)
      throw new Error('没找到 scrcpy-server（应该在 escrcpy 的 extra/common/scrcpy 下）')

    const version = await scrcpyVersion()
    const remoteJar = `/data/local/tmp/scrcpy-server-${this.scid}.jar`

    await sheller(`adb -s ${this.deviceId} push "${jar}" ${remoteJar}`, { timeout: 60000 })

    // 设备端起 server（这一句会一直挂着，直到 stop）
    this.state = 'start'
    const merged = { ...SERVER_ARGS, ...streamMetaArg(version), ...(this.options.serverArgs || {}) }
    const args = Object.entries(merged)
      .map(([key, value]) => `${key}=${value}`)
      .join(' ')

    this.serverProc = sheller(
      `adb -s ${this.deviceId} shell CLASSPATH=${remoteJar} app_process / com.genymobile.scrcpy.Server ${version} ${args}`,
      {
        encoding: 'utf8',
        stdout: chunk => this._log(chunk),
        stderr: chunk => this._log(chunk),
      },
    )
    // server 正常时会一直挂着，退出说明参数被拒或设备不支持
    this.serverProc.catch(error => this._log(error?.stderr || error?.message || String(error)))

    this.state = 'forward'
    this.port = await pickPort()
    await sheller(`adb -s ${this.deviceId} forward tcp:${this.port} localabstract:scrcpy_${this.scid}`, { timeout: 15000 })

    this.state = 'connect'
    const socket = await this._connectWithRetry()
    this.socket = socket
    this._attach(socket)
    return this.info()
  }

  _log(line) {
    this.lastLog = String(line).trim().slice(0, 500)
  }

  async _connectWithRetry() {
    const deadline = Date.now() + 15000
    let lastError = null
    while (Date.now() < deadline) {
      // eslint-disable-next-line no-await-in-loop
      const socket = await new Promise((resolve, reject) => {
        const s = net.connect(this.port, '127.0.0.1')
        const fail = (error) => {
          s.destroy()
          reject(error)
        }
        s.once('error', fail)
        s.once('connect', () => {
          s.removeListener('error', fail)
          resolve(s)
        })
      }).catch((error) => {
        lastError = error
        return null
      })
      if (socket)
        return socket
      // eslint-disable-next-line no-await-in-loop
      await sleep(300)
    }
    throw new Error(`连不上视频流（${lastError?.message || '超时'}）。设备可能不支持 H.264 硬编码，或 scrcpy-server 版本不匹配`)
  }

  _attach(socket) {
    socket.setNoDelay(true)
    socket.on('data', chunk => this._onData(chunk))
    socket.on('close', () => {
      if (!this.stopped) {
        this.state = 'closed'
        this.error = '视频流断开了'
      }
    })
    socket.on('error', (error) => {
      this.error = error.message
      this.state = 'closed'
    })
  }

  _onData(chunk) {
    const result = this.reader.push(chunk)
    const info = this.reader.info

    if (info.codec) {
      this.codec = info.codec
      // 宽高来自"会话包"，横竖屏切换时 server 会再发一次，这里跟着更新
      if (info.width) {
        this.width = info.width
        this.height = info.height
        if (this.state !== 'streaming')
          this.state = 'streaming'
      }
      if (this.codec !== 'h264' && !this.error)
        this.error = `设备协商到了 ${this.codec}，本面板只支持 H.264`
    }

    if (result.error) {
      this.error = result.error
      this.state = 'closed'
      this.stop()
      return
    }

    for (const packet of result.packets) {
      this.frames += 1
      this._emit(packet)
    }
  }

  info() {
    return {
      deviceId: this.deviceId,
      ok: this.state === 'streaming' || this.state === 'connect' || this.state === 'forward',
      state: this.state,
      scid: this.scid,
      port: this.port,
      width: this.width,
      height: this.height,
      codec: this.codec,
      frames: this.frames,
      error: this.error,
      lastLog: this.lastLog || '',
    }
  }

  async stop() {
    this.stopped = true
    try {
      this.socket?.destroy()
    }
    catch {
      // 忽略
    }
    try {
      this.serverProc?.kill?.()
    }
    catch {
      // 忽略
    }
    try {
      if (this.port)
        await sheller(`adb -s ${this.deviceId} forward --remove tcp:${this.port}`, { timeout: 8000 })
    }
    catch {
      // 端口可能已经没了
    }
    try {
      await sheller(`adb -s ${this.deviceId} shell rm -f /data/local/tmp/scrcpy-server-${this.scid}.jar`, { timeout: 8000 })
    }
    catch {
      // 忽略
    }
    this.state = 'idle'
    return this.info()
  }
}

// 多设备：每台一个会话，各自独立端口 / scid / server 进程
const sessions = new Map()
const listeners = new Set()

function fanout(packet) {
  for (const cb of listeners) {
    try {
      cb(packet)
    }
    catch {
      // 渲染端出错不影响推流
    }
  }
}

export function onCastVideo(cb) {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export async function startCast(deviceId, options = {}) {
  if (!deviceId)
    throw new Error('没有选择设备')

  const existing = sessions.get(deviceId)
  if (existing)
    await existing.stop()

  const session = new CastSession(deviceId, options)
  sessions.set(deviceId, session)

  try {
    await session.start()
    return session.info()
  }
  catch (error) {
    const detail = session.info()
    await session.stop()
    sessions.delete(deviceId)
    const err = new Error(error.message)
    err.detail = detail
    throw err
  }
}

/** 不传 deviceId 就停全部 */
export async function stopCast(deviceId) {
  if (!deviceId) {
    const results = []
    for (const session of sessions.values())
      results.push(await session.stop())
    sessions.clear()
    return results
  }

  const session = sessions.get(deviceId)
  if (!session)
    return { ok: true, state: 'idle' }
  const info = await session.stop()
  sessions.delete(deviceId)
  return info
}

export function castStatus() {
  return {
    sessions: [...sessions.values()].map(session => ({
      ...session.info(),
      deviceId: session.deviceId,
      running: true,
    })),
  }
}
