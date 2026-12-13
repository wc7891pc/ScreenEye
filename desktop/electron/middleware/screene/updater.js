/**
 * 检查更新 · 下载安装包
 *
 * 跑在 preload（有 Node 能力，但没有 app / shell 这些主进程模块），所以：
 * - 网络只用 node:https / node:http，自己跟 302，不依赖第三方库；
 * - 下载写文件用 node:fs，落盘到系统临时目录；
 * - 打开浏览器 / 运行安装包用系统命令（start / open / xdg-open），不碰主进程。
 *
 * 设计上和 v2.0 的 Python 更新器保持一致：
 * - GitHub 优先用 REST API，被限流（403）时退化成「releases/latest 的 302 跳转」解析 tag；
 * - Gitee 用公开 API，不用令牌；
 * - 任何网络异常都收进 errors 数组，不往界面抛崩溃。
 */
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

import { APP_VERSION, GITEE_REPO, GITHUB_REPO, RELEASE_PAGE } from './version.js'

const TIMEOUT = 10000
const UA = `ScreenEye/${APP_VERSION} (+https://github.com/${GITHUB_REPO})`

function request(url, { headers = {}, timeout = TIMEOUT, redirect = 5 } = {}) {
  return new Promise((resolve, reject) => {
    let parsed
    try {
      parsed = new URL(url)
    }
    catch {
      reject(new Error(`地址不合法：${url}`))
      return
    }

    const client = parsed.protocol === 'http:' ? http : https
    const req = client.request(parsed, {
      method: 'GET',
      timeout,
      headers: {
        'User-Agent': UA,
        'Accept': 'application/vnd.github+json, application/json',
        ...headers,
      },
    }, (res) => {
      const status = res.statusCode || 0
      const location = res.headers.location

      if (status >= 300 && status < 400 && location && redirect > 0) {
        res.resume()
        const next = new URL(location, url).toString()
        resolve(request(next, { headers, timeout, redirect: redirect - 1 }))
        return
      }

      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({
        status,
        headers: res.headers,
        url: parsed.toString(),
        body: Buffer.concat(chunks),
      }))
    })

    req.on('timeout', () => req.destroy(new Error('连接超时')))
    req.on('error', reject)
    req.end()
  })
}

async function getJson(url) {
  const res = await request(url)
  if (res.status !== 200)
    throw new Error(`HTTP ${res.status}`)
  return JSON.parse(res.body.toString('utf8') || '{}')
}

export function parseVersion(text) {
  const found = String(text || '').match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/)
  if (!found)
    return [0, 0, 0]
  return [Number(found[1] || 0), Number(found[2] || 0), Number(found[3] || 0)]
}

export function compareVersion(a, b) {
  const left = Array.isArray(a) ? a : parseVersion(a)
  const right = Array.isArray(b) ? b : parseVersion(b)
  for (let i = 0; i < 3; i++) {
    if ((left[i] || 0) !== (right[i] || 0))
      return (left[i] || 0) > (right[i] || 0) ? 1 : -1
  }
  return 0
}

function pickInstaller(assets = []) {
  return assets.find(item => /setup.*\.exe$/i.test(item.name))
    || assets.find(item => /\.exe$/i.test(item.name))
    || assets.find(item => /\.apk$/i.test(item.name))
    || null
}

async function fetchGithub() {
  const api = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`
  try {
    const data = await getJson(api)
    const tag = String(data.tag_name || data.name || '')
    if (!tag)
      throw new Error('没有 tag')
    const assets = (data.assets || []).map(item => ({
      name: String(item.name || ''),
      size: Number(item.size || 0),
      url: String(item.browser_download_url || ''),
    }))
    return {
      source: 'GitHub',
      tag,
      version: parseVersion(tag),
      name: String(data.name || tag),
      notes: String(data.body || ''),
      pageUrl: String(data.html_url || RELEASE_PAGE.github),
      assets,
      installer: pickInstaller(assets),
    }
  }
  catch {
    // API 限流（403）或网络被拦：退回看 releases/latest 的跳转地址
    const res = await request(`https://github.com/${GITHUB_REPO}/releases/latest`)
    const final = res.url || ''
    const tag = final.includes('/tag/') ? final.split('/tag/').pop() : ''
    if (!tag)
      throw new Error(`GitHub 没返回版本号（HTTP ${res.status}）`)
    return {
      source: 'GitHub',
      tag,
      version: parseVersion(tag),
      name: tag,
      notes: '',
      pageUrl: final,
      assets: [],
      installer: null,
    }
  }
}

async function fetchGitee() {
  const data = await getJson(`https://gitee.com/api/v5/repos/${GITEE_REPO}/releases/latest`)
  const tag = String(data.tag_name || '')
  if (!tag)
    throw new Error('没有 tag')
  const assets = (data.assets || []).map(item => ({
    name: String(item.name || ''),
    size: Number(item.size || 0),
    url: String(item.browser_download_url || ''),
  }))
  return {
    source: 'Gitee',
    tag,
    version: parseVersion(tag),
    name: String(data.name || tag),
    notes: String(data.body || ''),
    pageUrl: String(data.html_url || `${RELEASE_PAGE.gitee}/tag/${tag}`),
    assets,
    installer: pickInstaller(assets),
  }
}

export async function checkUpdate(options = {}) {
  const source = String(options.source || 'auto').toLowerCase()
  const jobs = source === 'github'
    ? [['GitHub', fetchGithub]]
    : source === 'gitee'
      ? [['Gitee', fetchGitee]]
      : [['GitHub', fetchGithub], ['Gitee', fetchGitee]]

  const releases = {}
  const errors = []

  for (const [label, fn] of jobs) {
    try {
      releases[label] = await fn()
    }
    catch (error) {
      errors.push(`${label}：${error.message}`)
    }
  }

  let latest = null
  for (const release of Object.values(releases)) {
    if (!latest || compareVersion(release.version, latest.version) > 0)
      latest = release
  }

  return {
    ok: Boolean(latest),
    current: APP_VERSION,
    currentVersion: parseVersion(APP_VERSION),
    latest,
    releases,
    errors,
    hasUpdate: latest ? compareVersion(latest.version, parseVersion(APP_VERSION)) > 0 : false,
  }
}

function updateDir() {
  const dir = path.join(os.tmpdir(), 'screene-update')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** 流式下载安装包（不占内存）；onProgress(received, total) 会被高频调用 */
export async function downloadUpdate(url, name = '', onProgress) {
  if (!url)
    throw new Error('没有下载地址')

  const safeName = String(name || 'ScreenEye-Setup.exe').replace(/[\\/:*?"<>|]/g, '_')
  const target = path.join(updateDir(), safeName)
  const partial = `${target}.part`

  const res = await new Promise((resolve, reject) => {
    const follow = (current, left) => {
      let parsed
      try {
        parsed = new URL(current)
      }
      catch {
        reject(new Error(`下载地址不合法：${current}`))
        return
      }
      const client = parsed.protocol === 'http:' ? http : https
      const req = client.get(parsed, { timeout: 60000, headers: { 'User-Agent': UA } }, (response) => {
        const status = response.statusCode || 0
        if (status >= 300 && status < 400 && response.headers.location && left > 0) {
          response.resume()
          follow(new URL(response.headers.location, current).toString(), left - 1)
          return
        }
        if (status !== 200) {
          response.resume()
          reject(new Error(`下载失败：HTTP ${status}`))
          return
        }
        resolve(response)
      })
      req.on('timeout', () => req.destroy(new Error('下载超时')))
      req.on('error', reject)
    }
    follow(url, 5)
  })

  const total = Number(res.headers['content-length'] || 0)
  const file = fs.createWriteStream(partial)
  let received = 0
  let last = 0

  return new Promise((resolve, reject) => {
    res.on('data', (chunk) => {
      received += chunk.length
      file.write(chunk)
      const now = Date.now()
      if (onProgress && (now - last > 120)) {
        last = now
        try {
          onProgress(received, total)
        }
        catch {
          // 渲染端出错不影响下载
        }
      }
    })
    res.on('error', (error) => {
      file.destroy()
      reject(error)
    })
    res.on('end', () => {
      file.end(() => {
        if (onProgress) {
          try {
            onProgress(received, total || received)
          }
          catch {
            // 忽略
          }
        }
        let finalPath = partial
        try {
          fs.renameSync(partial, target)
          finalPath = target
        }
        catch {
          // 目标被占用时保留 .part
        }
        resolve({ ok: true, filePath: finalPath, size: received })
      })
    })
    file.on('error', reject)
  })
}

function systemOpen(target) {
  if (process.platform === 'win32')
    spawn('cmd', ['/c', 'start', '', target], { windowsHide: true, detached: true, stdio: 'ignore' }).unref()
  else if (process.platform === 'darwin')
    spawn('open', [target], { detached: true, stdio: 'ignore' }).unref()
  else
    spawn('xdg-open', [target], { detached: true, stdio: 'ignore' }).unref()
  return { ok: true }
}

export function openUrl(url) {
  if (!url)
    throw new Error('没有地址')
  return systemOpen(String(url))
}

export function openFolder(filePath) {
  if (!filePath)
    throw new Error('没有文件')
  systemOpen(process.platform === 'win32' ? `/select,"${filePath}"` : path.dirname(filePath))
  return { ok: true }
}

/** 运行下载好的安装包（NSIS setup 双击即装） */
export function runInstaller(filePath) {
  if (!filePath || !fs.existsSync(filePath))
    throw new Error('安装包不存在，先下载')
  if (process.platform === 'win32')
    spawn(filePath, [], { windowsHide: false, detached: true, stdio: 'ignore' }).unref()
  else
    systemOpen(filePath)
  return { ok: true }
}

export const meta = {
  name: '慧眼屏幕助手',
  version: APP_VERSION,
  github: GITHUB_REPO,
  gitee: GITEE_REPO,
}