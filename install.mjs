#!/usr/bin/env node
/**
 * 把「慧眼投屏面板」合并进 escrcpy 源码树。
 *
 * 用法（在 escrcpy 源码根目录，或任意位置指定路径）：
 *   node install.mjs /path/to/escrcpy
 *   node install.mjs /path/to/escrcpy --name="ScreenEye Mirror"
 *   node install.mjs /path/to/escrcpy --dry      # 只看要改什么，不落盘
 *
 * 做的事：
 *   1. 拷 desktop/electron/middleware/screene  →  <escrcpy>/desktop/electron/middleware/screene
 *   2. 拷 desktop/service                      →  <escrcpy>/desktop/service
 *   3. 拷 desktop/src/views/screen-eye         →  <escrcpy>/desktop/src/views/screen-eye
 *   4. 在 preload 中间件里注册 screene
 *   5. 在顶栏加一个「慧眼」页签（路由 /screen-eye）
 *   6. 给 zh-CN / en-US 语言包补菜单名
 *   7. 打包配置：产品名、把 service 目录带进安装包
 *
 * 所有补丁都是"打标记再插入"，重复执行不会重复插入。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const target = path.resolve(args.find(a => !a.startsWith('--')) || process.cwd())
const dry = args.includes('--dry')
const nameArg = args.find(a => a.startsWith('--name='))
const APP_VERSION = '2.1.3'
const productName = nameArg ? nameArg.slice('--name='.length).replace(/^["']|["']$/g, '') : 'ScreenEye'

const changes = []

function must(cond, message) {
  if (!cond) {
    console.error(`✗ ${message}`)
    process.exit(1)
  }
}

function sameFile(a, b) {
  try {
    const sa = fs.statSync(a)
    const sb = fs.statSync(b)
    if (sa.size !== sb.size)
      return false
    return fs.readFileSync(a).equals(fs.readFileSync(b))
  }
  catch {
    return false
  }
}

/** 递归同步目录，返回真正被写入的文件数（内容相同就跳过，保证重复执行无副作用）。 */
function copyDir(from, to) {
  let written = 0
  fs.mkdirSync(to, { recursive: true })
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (entry.name === '__pycache__' || entry.name === 'python')
      continue
    const src = path.join(from, entry.name)
    const dest = path.join(to, entry.name)
    if (entry.isDirectory()) {
      written += copyDir(src, dest)
    }
    else if (!sameFile(src, dest)) {
      if (!dry)
        fs.copyFileSync(src, dest)
      written += 1
    }
  }
  return written
}

function writeIfChanged(file, next, label) {
  let prev = ''
  try {
    prev = fs.readFileSync(file, 'utf8')
  }
  catch {
    prev = ''
  }
  if (prev === next) {
    console.log(`· ${label}：已是最新，跳过`)
    return false
  }
  if (!dry)
    fs.writeFileSync(file, next, 'utf8')
  changes.push(label)
  return true
}

function patch(file, label, fn) {
  must(fs.existsSync(file), `找不到要打补丁的文件：${file}`)
  const before = fs.readFileSync(file, 'utf8')
  const after = fn(before)
  if (after === before) {
    console.log(`· ${label}：已打过，跳过`)
    return
  }
  if (!dry)
    fs.writeFileSync(file, after, 'utf8')
  changes.push(label)
  console.log(`+ ${label}`)
}

// ---------------------------------------------------------------- 0. 检查目标
must(fs.existsSync(path.join(target, 'desktop/electron/middleware/index.js')),
  `${target} 看起来不是 escrcpy 源码根目录（缺 desktop/electron/middleware/index.js）`)

console.log(`目标源码：${target}`)
console.log(`产品名　：${productName}`)
console.log(dry ? '模式　　：预演（不写文件）\n' : '模式　　：正式合并\n')

// ---------------------------------------------------------------- 1~3. 拷文件
const copies = [
  ['desktop/electron/middleware/screene', 'desktop/electron/middleware/screene', '桥接层 middleware/screene'],
  ['desktop/service', 'desktop/service', '识别服务 service/'],
  ['desktop/src/views/screen-eye', 'desktop/src/views/screen-eye', '面板页面 views/screen-eye'],
]

for (const [from, to, label] of copies) {
  const src = path.join(HERE, from)
  const dest = path.join(target, to)
  must(fs.existsSync(src), `补丁包缺文件：${src}`)
  const written = copyDir(src, dest)
  if (written) {
    changes.push(`${label}（${written} 个文件）`)
    console.log(`+ ${label}：${written} 个文件`)
  }
  else {
    console.log(`· ${label}：已是最新，跳过`)
  }
}

// ---------------------------------------------------------------- 4. 注册 preload
patch(
  path.join(target, 'desktop/electron/middleware/index.js'),
  'preload 注册 window.$preload.screene',
  (code) => {
    let out = code
    if (!out.includes(`from './screene/index.js'`)) {
      out = out.replace(
        "import terminal from './terminal/index.js'",
        "import terminal from './terminal/index.js'\nimport screene from './screene/index.js'",
      )
    }
    if (!/^\s{4}screene,\s*$/m.test(out)) {
      out = out.replace(/(\n\s{4}ipcxRenderer,)/, '\n    screene,$1')
    }
    return out
  },
)

// ---------------------------------------------------------------- 5. 顶栏页签
patch(
  path.join(target, 'desktop/src/layouts/default/index.vue'),
  '顶栏加「慧眼」页签',
  (code) => {
    if (code.includes(`'/screen-eye'`))
      return code
    const anchor = `  {
    label: 'menus.preference.name',
    value: '/preference',
  },`
    must(code.includes(anchor), 'layouts/default/index.vue 里没找到 preference 页签，版本可能不同，需要手动加')
    return code.replace(anchor, `  {
    label: 'menus.screene.name',
    value: '/screen-eye',
  },
${anchor}`)
  },
)

// ---------------------------------------------------------------- 6. 语言包
const localesDir = path.join(target, 'desktop/electron/resources/extra/common/locales')
const localeNames = { 'zh-CN.json': '慧眼', 'en-US.json': 'ScreenEye' }
for (const [file, word] of Object.entries(localeNames)) {
  const full = path.join(localesDir, file)
  if (!fs.existsSync(full)) {
    console.log(`· 语言包 ${file} 不存在，跳过`)
    continue
  }
  patch(full, `语言包 ${file} 加 menus.screene.name`, (text) => {
    // 语言包是扁平 key 风格：直接加一行 "menus.screene.name": "..."，不破坏原有结构
    if (text.includes('"menus.screene.name"'))
      return text
    let data
    try {
      data = JSON.parse(text)
    }
    catch {
      must(false, `${file} 不是合法 JSON，无法自动改，请手动加 menus.screene.name`)
    }
    if (!('menus.screene.name' in data))
      data['menus.screene.name'] = word
    return `${JSON.stringify(data, null, 2)}\n`
  })
}

// ---------------------------------------------------------------- 7. 打包配置
patch(
  path.join(target, 'desktop/electron-builder.config.js'),
  '打包配置：产品名 + 带上 service 目录',
  (code) => {
    let out = code
    // 无论上游原本叫什么，都改成我们的产品名（重跑也能改过来）
    out = out.replace(/productName:\s*'[^']*'/, `productName: '${productName}'`)
    if (!out.includes(`to: 'service'`)) {
      out = out.replace(
        'extraResources: [',
        `extraResources: [
    {
      from: 'service',
      to: 'service',
    },`,
      )
    }
    return out
  },
)

// ---------------------------------------------------------------- 8. 版本号
// 面板里的 APP_VERSION 是软件自己认的版本；这里同步到打包配置，
// 让安装包文件名、控制面板里的版本、更新检查用的版本三者一致。
patch(
  path.join(target, 'desktop/package.json'),
  '打包版本号：2.1.3',
  (code) => {
    const data = JSON.parse(code)
    if (data.version === APP_VERSION)
      return code
    data.version = APP_VERSION
    return `${JSON.stringify(data, null, 2)}\n`
  },
)

// ---------------------------------------------------------------- 9. 品牌图标
// 用仓库 assets/ 里的慧眼图标覆盖上游那一套（exe、安装器、任务栏、托盘、界面 logo）
const iconIco = path.join(HERE, 'assets/icon.ico')
const iconPng = path.join(HERE, 'assets/icon.png')
if (fs.existsSync(iconIco) && fs.existsSync(iconPng)) {
  const iconTargets = [
    ['desktop/electron/resources/build/logo.ico', iconIco],
    ['desktop/electron/resources/build/logo.png', iconPng],
    ['desktop/electron/resources/build/logo@1024x1024.png', iconPng],
    ['desktop/public/logo.ico', iconIco],
    ['desktop/electron/resources/extra/win/tray/icon.ico', iconIco],
    ['desktop/electron/resources/extra/win/tray/icon.png', iconPng],
  ]
  let n = 0
  for (const [rel, src] of iconTargets) {
    const dest = path.join(target, rel)
    if (!fs.existsSync(path.dirname(dest)))
      continue
    if (sameFile(src, dest))
      continue
    if (!dry)
      fs.copyFileSync(src, dest)
    n += 1
  }
  if (n) {
    changes.push(`品牌图标（${n} 个文件）`)
    console.log(`+ 品牌图标：${n} 个文件`)
  }
  else {
    console.log('· 品牌图标：已是最新，跳过')
  }
}
else {
  console.log('· 仓库里没找到 assets/icon.ico 或 assets/icon.png，跳过换图标')
}

// ---------------------------------------------------------------- 10. 更新页
const aboutSrc = path.join(HERE, 'desktop/src/views/about/index.vue')
if (fs.existsSync(aboutSrc)) {
  const aboutDest = path.join(target, 'desktop/src/views/about/index.vue')
  must(fs.existsSync(path.dirname(aboutDest)), '上游没有 desktop/src/views/about 目录，版本可能不同')
  if (!sameFile(aboutSrc, aboutDest)) {
    if (!dry)
      fs.copyFileSync(aboutSrc, aboutDest)
    changes.push('「关于」页改成「更新」页')
    console.log('+ 「关于」页改成「更新」页')
  }
  else {
    console.log('· 更新页：已是最新，跳过')
  }
}

// ---------------------------------------------------------------- 11. 去掉上游更新弹窗
patch(
  path.join(target, 'desktop/src/layouts/default/index.vue'),
  '去掉上游（escrcpy）自带的更新弹窗',
  (code) => {
    let out = code
    out = out.replace(/\n\s*<AppUpdateDialog \/>/, '')
    out = out.replace(/\nimport AppUpdateDialog from '\$\/hooks\/use-app-update\/dialog\.vue'/, '')
    return out
  },
)

// ---------------------------------------------------------------- 12. 窗口标题
patch(
  path.join(target, 'desktop/index.html'),
  '窗口标题改为 ScreenEye 慧眼屏幕助手',
  code => code.replace(/<title>[^<]*<\/title>/, '<title>ScreenEye 慧眼屏幕助手</title>'),
)

// ---------------------------------------------------------------- 13. 菜单名「关于」→「更新」
const aboutWords = { 'zh-CN.json': '更新', 'en-US.json': 'Updates' }
for (const [file, word] of Object.entries(aboutWords)) {
  const full = path.join(localesDir, file)
  if (!fs.existsSync(full))
    continue
  patch(full, `语言包 ${file} 菜单「关于」改成「更新」`, (text) => {
    let data
    try {
      data = JSON.parse(text)
    }
    catch {
      return text
    }
    if (data['menus.about.name'] === word)
      return text
    data['menus.about.name'] = word
    return `${JSON.stringify(data, null, 2)}\n`
  })
}

// ---------------------------------------------------------------- 14. 一键安装（NSIS）
patch(
  path.join(target, 'desktop/build/platform-win.js'),
  'Windows 只出 x64 一键安装包，快捷方式与卸载项叫「慧眼屏幕助手」',
  (code) => {
    let out = code
    if (!out.includes(`oneClick: true`)) {
      out = out.replace(
        /oneClick: false,\n(\s*)perMachine: false,\n\s*allowToChangeInstallationDirectory: true,/,
        `oneClick: true,\n$1perMachine: false,\n$1createDesktopShortcut: true,\n$1createStartMenuShortcut: true,\n$1runAfterFinish: true,`,
      )
    }
    // 桌面/开始菜单快捷方式名、卸载列表显示名固定为中文品牌名（exe 与安装目录不变）
    out = out.replace(/shortcutName:\s*'[^']*',/, `shortcutName: '慧眼屏幕助手',`)
    out = out.replace(/uninstallDisplayName:\s*'[^']*',/, `uninstallDisplayName: '慧眼屏幕助手',`)
    return out
  },
)

// ---------------------------------------------------------------- 收尾
console.log('')
if (!changes.length)
  console.log('没有需要改的地方，源码已经合并过了。')
else
  console.log(`${dry ? '将改动' : '已改动'} ${changes.length} 处：\n  - ${changes.join('\n  - ')}`)

console.log(`
下一步：
  cd ${target}
  pnpm install                # 首次
  pnpm dev                    # 开发模式看效果（顶栏会多一个「慧眼」）
  pnpm build && pnpm build:electron   # 出安装包

识别服务（Python）第一次用前先装依赖：
  cd ${path.join(target, 'desktop/service')}
  python -m pip install -r requirements.txt
  python selftest.py          # 自检，不用手机也能跑

想连 Python 一起打进安装包（离线可用）：把便携版 Python 解到
desktop/service/python/ 下（内含 python.exe），安装包会一起带上。
`)