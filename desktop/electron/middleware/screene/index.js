/**
 * 慧眼 · 投屏识别桥（运行在 preload，拥有完整 Node 能力）
 *
 * 给渲染层的 window.$preload.screene：
 *   capture(deviceId, opts)   抓一帧 → { dataUrl, width, height, ts, mime }（预览用，可缩放）
 *   shot(deviceId, opts)      抓一帧原画质 → 同上（不缩放，PNG）
 *   tap(deviceId, x, y)       点屏幕（坐标是设备物理像素）
 *   swipe(deviceId, x1,y1,x2,y2,ms)
 *   service.start()/stop()/status()   管理本地 Python 识别服务
 *   recognize({ deviceId, image, mime, rules })  → 识别结果
 *
 * 画面来源只有一个：adb screencap。所以"缩小预览"和"原画质"永远是同一帧，
 * 不存在两路不同步的问题。
 */
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { spawn } from 'node:child_process'

import adb from '$electron/middleware/adb/index.js'
import electronStore from '$electron/helpers/store/index.js'
import { castStatus, onCastVideo, startCast, stopCast } from './cast.js'
import { APP_VERSION } from './version.js'
import {
  checkUpdate,
  downloadUpdate,
  meta as updateMeta,
  openFolder,
  openUrl,
  runInstaller,
} from './updater.js'

const DEFAULT_PORT = 8731
const PORT_RANGE = 24

let sharpModule
let sharpTried = false

// 高帧视频流的订阅者（渲染进程通过 onVideo 注册，包里有 deviceId 区分设备）
const videoListeners = new Set()

onCastVideo((packet) => {
  for (const listener of videoListeners) {
    try {
      listener(packet)
    }
    catch {
      // 渲染端出错不影响推流
    }
  }
})

function castStart(deviceId, options = {}) {
  return startCast(deviceId, options)
}

function castStop(deviceId) {
  return stopCast(deviceId)
}

function castStopAll() {
  return stopCast()
}

function onVideo(listener) {
  videoListeners.add(listener)
  return () => videoListeners.delete(listener)
}

// ---------------------------------------------------------------- 录制动作回放
// 动作在 preload 里按时间轴执行，窗口最小化/被遮挡也不会被浏览器节流打断。
const actionTokens = new Map()

async function runActions(deviceId, actions = [], options = {}) {
  if (!deviceId)
    throw new Error('没有选择设备')
  if (!Array.isArray(actions) || !actions.length)
    return { ok: true, count: 0 }

  const token = Symbol('run')
  actionTokens.set(deviceId, token)
  let done = 0

  for (const action of actions) {
    if (actionTokens.get(deviceId) !== token)
      return { ok: false, cancelled: true, done }

    const delay = Number(action.delay || 0)
    if (delay > 0)
      await new Promise(resolve => setTimeout(resolve, Math.min(delay, 60000)))

    const type = action.type || 'tap'
    try {
      if (type === 'tap') {
        await tap(deviceId, Number(action.x) || 0, Number(action.y) || 0)
      }
      else if (type === 'swipe') {
        await swipe(deviceId, Number(action.x1) || 0, Number(action.y1) || 0, Number(action.x2) || 0, Number(action.y2) || 0, Number(action.ms) || 300)
      }
      else if (type === 'key') {
        await adb.deviceShell(deviceId, `input keyevent ${Number(action.code) || 4}`)
      }
      done += 1
    }
    catch (error) {
      if (options.stopOnError) {
        actionTokens.delete(deviceId)
        throw error
      }
    }
  }

  if (actionTokens.get(deviceId) === token)
    actionTokens.delete(deviceId)
  return { ok: true, done }
}

function stopActions(deviceId) {
  if (!deviceId)
    actionTokens.clear()
  else
    actionTokens.delete(deviceId)
  return { ok: true }
}

const service = {
  proc: null,
  port: 0,
  ready: false,
  error: '',
  python: '',
  startedAt: 0,
  logs: [],
}

function pushLog(line) {
  const text = String(line || '').trimEnd()
  if (!text)
    return
  service.logs.push(text)
  if (service.logs.length > 300)
    service.logs.splice(0, service.logs.length - 300)
}

// ---------------------------------------------------------------- 图像
async function loadSharp() {
  if (sharpTried)
    return sharpModule
  sharpTried = true
  try {
    const mod = await import('sharp')
    sharpModule = mod?.default || mod
  }
  catch {
    sharpModule = null
  }
  return sharpModule
}

async function encodeFrame(buffer, { width = 0, quality = 82 } = {}) {
  const sharp = await loadSharp()
  if (sharp) {
    try {
      let pipeline = sharp(buffer)
      const meta = await pipeline.metadata()
      if (width && meta.width && meta.width > width)
        pipeline = pipeline.resize({ width })
      const out = await pipeline.jpeg({ quality, mozjpeg: true }).toBuffer()
      return { dataUrl: `data:image/jpeg;base64,${out.toString('base64')}`, mime: 'image/jpeg', width: meta.width, height: meta.height }
    }
    catch {
      // sharp 不可用时退回原图，功能不受影响，只是流量大一点
    }
  }
  return { dataUrl: `data:image/png;base64,${buffer.toString('base64')}`, mime: 'image/png' }
}

async function grab(deviceId) {
  const raw = await adb.screencap(deviceId, { returnBase64: true })
  if (!raw)
    throw new Error('抓帧失败：设备没有返回画面')
  return Buffer.from(raw, 'base64')
}

async function capture(deviceId, options = {}) {
  if (!deviceId)
    throw new Error('没有选择设备')
  const buffer = await grab(deviceId)
  const { width = 960, quality = 80 } = options
  const frame = await encodeFrame(buffer, { width, quality })
  return { ...frame, ts: Date.now() }
}

async function shot(deviceId) {
  if (!deviceId)
    throw new Error('没有选择设备')
  const buffer = await grab(deviceId)
  return { dataUrl: `data:image/png;base64,${buffer.toString('base64')}`, mime: 'image/png', ts: Date.now(), bytes: buffer.length }
}

// ---------------------------------------------------------------- 触控
async function tap(deviceId, x, y) {
  if (!deviceId)
    throw new Error('没有选择设备')
  const cmd = `input tap ${Math.round(x)} ${Math.round(y)}`
  const res = await adb.deviceShell(deviceId, cmd)
  return { ok: true, cmd, stdout: String(res?.stdout || '').trim() }
}

async function keyEvent(deviceId, code) {
  if (!deviceId)
    throw new Error('没有选择设备')
  const key = Math.round(Number(code) || 0)
  if (!key)
    throw new Error('按键码不对')
  const cmd = `input keyevent ${key}`
  const res = await adb.deviceShell(deviceId, cmd)
  return { ok: true, cmd, stdout: String(res?.stdout || '').trim() }
}

async function swipe(deviceId, x1, y1, x2, y2, duration = 300) {
  if (!deviceId)
    throw new Error('没有选择设备')
  const cmd = `input swipe ${Math.round(x1)} ${Math.round(y1)} ${Math.round(x2)} ${Math.round(y2)} ${Math.round(duration)}`
  const res = await adb.deviceShell(deviceId, cmd)
  return { ok: true, cmd, stdout: String(res?.stdout || '').trim() }
}

// ---------------------------------------------------------------- Python 服务
function serviceDirCandidates() {
  const list = []
  if (process.env.SCREENE_SERVICE_DIR)
    list.push(process.env.SCREENE_SERVICE_DIR)
  const resourcesPath = process.resourcesPath || ''
  if (resourcesPath)
    list.push(path.join(resourcesPath, 'service'))
  list.push(path.join(process.cwd(), 'service'))
  list.push(path.join(process.cwd(), 'desktop', 'service'))
  try {
    list.push(path.resolve(__dirname, '../../service'))
    list.push(path.resolve(__dirname, '../../../service'))
  }
  catch {
    // ESM 下没有 __dirname，忽略
  }
  return [...new Set(list)]
}

function locateServiceDir() {
  for (const dir of serviceDirCandidates()) {
    try {
      if (fs.existsSync(path.join(dir, 'server.py')))
        return dir
    }
    catch {
      // 权限问题直接跳过
    }
  }
  return ''
}

function pythonCandidates(serviceDir) {
  const out = []
  const configured = electronStore.get('screene.pythonPath')
  if (configured)
    out.push(configured)
  if (serviceDir) {
    out.push(path.join(serviceDir, 'python', 'python.exe'))
    out.push(path.join(serviceDir, 'python', 'bin', 'python3'))
  }
  if (process.platform === 'win32')
    out.push('python.exe', 'python', 'py')
  else
    out.push('python3', 'python')
  return [...new Set(out)]
}

function probePython(bin) {
  return new Promise((resolve) => {
    let done = false
    const finish = value => {
      if (!done) {
        done = true
        resolve(value)
      }
    }
    try {
      const args = bin === 'py' ? ['-3', '-c', 'import sys;print(sys.version_info[0])'] : ['-c', 'import sys;print(sys.version_info[0])']
      const child = spawn(bin, args, { windowsHide: true })
      let out = ''
      const timer = setTimeout(() => {
        try {
          child.kill()
        }
        catch {
          // 忽略
        }
        finish('')
      }, 6000)
      child.stdout.on('data', chunk => (out += chunk))
      child.on('error', () => {
        clearTimeout(timer)
        finish('')
      })
      child.on('exit', code => {
        clearTimeout(timer)
        finish(code === 0 && out.trim().startsWith('3') ? bin : '')
      })
    }
    catch {
      finish('')
    }
  })
}

async function resolvePython(serviceDir) {
  for (const bin of pythonCandidates(serviceDir)) {
    if (!bin)
      continue
    if (bin.includes('/') || bin.includes('\\')) {
      if (!fs.existsSync(bin))
        continue
    }
    // eslint-disable-next-line no-await-in-loop
    const ok = await probePython(bin)
    if (ok)
      return ok
  }
  return ''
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
  const base = Number(electronStore.get('screene.port')) || DEFAULT_PORT
  for (let i = 0; i < PORT_RANGE; i++) {
    // eslint-disable-next-line no-await-in-loop
    if (await isPortFree(base + i))
      return base + i
  }
  throw new Error('找不到空闲端口，识别服务起不来')
}

function httpRequest(method, port, urlPath, body, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const payload = body ? Buffer.from(JSON.stringify(body)) : null
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: urlPath,
      method,
      timeout,
      headers: payload
        ? { 'Content-Type': 'application/json', 'Content-Length': payload.length }
        : {},
    }, (res) => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        try {
          resolve({ status: res.statusCode, data: JSON.parse(text || '{}') })
        }
        catch {
          resolve({ status: res.statusCode, data: { ok: false, error: 'BAD_JSON', raw: text } })
        }
      })
    })
    req.on('timeout', () => req.destroy(new Error('识别服务响应超时')))
    req.on('error', reject)
    if (payload)
      req.write(payload)
    req.end()
  })
}

async function ping(port) {
  const { data } = await httpRequest('GET', port, '/health', null, 2500)
  return data
}

async function startService() {
  if (service.ready && service.proc)
    return status()

  const serviceDir = locateServiceDir()
  if (!serviceDir)
    throw new Error('找不到识别服务目录（service/server.py），请确认安装包完整')

  const python = await resolvePython(serviceDir)
  if (!python)
    throw new Error('没有找到 Python 3。文字识别和找图需要它：可装 Python 3.10+，或在设置里指定 python.exe 路径')

  const port = await pickPort()
  const proc = spawn(python, [path.join(serviceDir, 'server.py'), '--port', String(port)], {
    cwd: serviceDir,
    windowsHide: true,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
  })

  service.proc = proc
  service.port = port
  service.python = python
  service.ready = false
  service.error = ''
  service.startedAt = Date.now()

  proc.stdout.on('data', chunk => pushLog(chunk.toString('utf8')))
  proc.stderr.on('data', chunk => pushLog(chunk.toString('utf8')))
  proc.on('exit', (code) => {
    service.ready = false
    service.proc = null
    if (code !== 0)
      service.error = `识别服务退出了（code ${code}）`
  })

  // 首次要加载 OCR 模型，慢机器上 20 秒不够，给到 60 秒
  const deadline = Date.now() + 60000
  while (Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise(resolve => setTimeout(resolve, 300))
    try {
      // eslint-disable-next-line no-await-in-loop
      const info = await ping(port)
      if (info?.ok) {
        service.ready = true
        service.backends = info.backends || []
        return status()
      }
    }
    catch {
      // 还没起来，继续等
    }
  }

  throw new Error(`识别服务 60 秒内没有就绪：${service.logs.slice(-6).join(' ').slice(-600)}`)
}

async function stopService() {
  const proc = service.proc
  service.ready = false
  service.proc = null
  if (!proc)
    return status()
  try {
    await httpRequest('POST', service.port, '/shutdown', {}, 2000)
  }
  catch {
    // 服务没响应就直接杀
  }
  setTimeout(() => {
    try {
      proc.kill()
    }
    catch {
      // 忽略
    }
  }, 600)
  return status()
}

function status() {
  return {
    ready: service.ready,
    running: Boolean(service.proc),
    port: service.port,
    python: service.python,
    serviceDir: locateServiceDir(),
    backends: service.backends || [],
    error: service.error,
    logs: service.logs.slice(-60),
  }
}

async function recognize(payload = {}) {
  const { deviceId = '', image = '', mime = 'image/png', rules = [], minScore = 0.55, upscale = 1 } = payload
  if (!service.ready) {
    const st = await startService()
    if (!st.ready)
      throw new Error('识别服务没起来')
  }
  const body = {
    device_id: deviceId,
    image: String(image).replace(/^data:[^;]+;base64,/, ''),
    mime,
    rules,
    min_score: minScore,
    upscale,
  }
  const { data } = await httpRequest('POST', service.port, '/recognize', body, 60000)
  if (!data?.ok)
    throw new Error(data?.message || data?.error || '识别失败')
  return data
}

async function resetState(deviceId) {
  if (!service.ready)
    return { ok: true }
  const { data } = await httpRequest('POST', service.port, '/reset', { device_id: deviceId }, 5000)
  return data
}

export default {
  checkUpdate,
  downloadUpdate,
  openFolder,
  openUrl,
  runInstaller,
  version: APP_VERSION,
  meta: updateMeta,
  capture,
  castStart,
  castStop,
  castStopAll,
  castStatus,
  onVideo,
  runActions,
  stopActions,
  shot,
  tap,
  swipe,
  keyEvent,
  recognize,
  resetState,
  startService,
  stopService,
  status,
  locateServiceDir,
  resolvePython,
}