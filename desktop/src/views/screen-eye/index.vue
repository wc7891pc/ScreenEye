<template>
  <div class="screene-page">
    <!-- ── 顶栏 ─────────────────────────────────────────────── -->
    <div class="bar">
      <el-select
        v-model="picked"
        class="w-72"
        multiple
        collapse-tags
        collapse-tags-tooltip
        filterable
        placeholder="选择设备（可多选，同屏控制）"
        :max-collapse-tags="2"
      >
        <el-option
          v-for="item in devices"
          :key="item.id"
          :label="label(item)"
          :value="item.id"
        />
      </el-select>

      <el-button
        :type="loadingDevices ? 'warning' : 'default'"
        :plain="loadingDevices"
        @click="onRefreshClick"
      >
        {{ loadingDevices ? '取消刷新' : '刷新设备' }}
      </el-button>

      <el-button type="primary" @click="startAll">
        全部投屏
      </el-button>

      <el-button type="danger" plain @click="stopAll">
        全部停止
      </el-button>

      <el-button :type="rulesRunning ? 'primary' : 'default'" @click="runAllRules">
        {{ rulesRunning ? '运行所有规则 F7' : '运行所有规则 F7（已停）' }}
      </el-button>

      <el-button plain @click="stopAllRules">
        停止运行所有规则 F8
      </el-button>

      <el-radio-group v-model="ui.mode">
        <el-radio-button value="stream">
          高帧 · 视频流
        </el-radio-button>
        <el-radio-button value="shot">
          兼容 · 截图
        </el-radio-button>
      </el-radio-group>

      <template v-if="ui.mode === 'stream'">
        <span class="dim">码率</span>
        <el-select v-model="ui.bitrate" class="!w-28" @change="restartAll">
          <el-option :value="8" label="8 Mbps" />
          <el-option :value="16" label="16 Mbps · 高清" />
          <el-option :value="24" label="24 Mbps" />
          <el-option :value="32" label="32 Mbps · 原画" />
        </el-select>
      </template>

      <span class="dim">列数</span>
      <el-radio-group v-model="ui.columns">
        <el-radio-button :value="1">
          1
        </el-radio-button>
        <el-radio-button :value="2">
          2
        </el-radio-button>
        <el-radio-button :value="3">
          3
        </el-radio-button>
      </el-radio-group>

      <span class="dim">缩放</span>
      <el-slider v-model="ui.zoom" :min="0.5" :max="3" :step="0.1" class="!w-28" @change="refitAll" />

      <el-switch v-model="ui.autoTap" active-text="命中自动执行" />

      <span class="grow" />

      <el-tag v-if="rulesRunning" size="small" type="success" effect="plain">
        规则运行中
      </el-tag>
      <el-tag v-else size="small" type="info" effect="plain">
        规则已停
      </el-tag>
    </div>

    <!-- ── 工具条 ───────────────────────────────────────────── -->
    <div class="bar bar--tools">
      <el-radio-group v-model="ui.tool" size="small">
        <el-radio-button value="control">
          直控设备
        </el-radio-button>
        <el-radio-button value="coord">
          取坐标
        </el-radio-button>
      </el-radio-group>

      <el-button size="small" @click="addRule('image-hit')">
        看到图就动手
      </el-button>
      <el-button size="small" @click="addRule('text-hit')">
        看到文字就动手
      </el-button>
      <el-button size="small" :type="rec.on ? 'danger' : 'primary'" @click="toggleRec">
        {{ rec.on ? `停止录制（${rec.n} 步）` : '录制动作' }}
      </el-button>
      <el-button size="small" @click="addRule('timer-hit')">
        看到秒数就动手
      </el-button>
      <el-button size="small" @click="addRule('image-point')">
        看到图就点击指定某一处
      </el-button>
      <el-button size="small" @click="addRule('text-point')">
        看到文字就点击指定某一处
      </el-button>
      <el-button size="small" @click="addRule('timer-point')">
        看到秒数停就点击指定某一处
      </el-button>

      <el-tag
        v-if="['region', 'template', 'tap'].includes(ui.tool)"
        size="small"
        type="warning"
        effect="plain"
      >
        {{ { region: '圈选区域', template: '截模板', tap: '取点' }[ui.tool] }} 进行中
      </el-tag>
      <el-button
        v-if="['region', 'template', 'tap'].includes(ui.tool)"
        size="small"
        @click="ui.tool = 'control'"
      >
        退出
      </el-button>

      <template v-if="ui.tool === 'control'">
        <el-button size="small" :disabled="!activeId" @click="sendKey('back')">
          返回
        </el-button>
        <el-button size="small" :disabled="!activeId" @click="sendKey('home')">
          主页
        </el-button>
        <el-button size="small" :disabled="!activeId" @click="sendKey('recents')">
          多任务
        </el-button>
        <span class="dim">左键点/拖、右键返回、滚轮上下滑</span>
      </template>

      <span v-if="coord" class="coord">
        坐标 <b class="mono">{{ coord.x }}, {{ coord.y }}</b>
        <el-button size="small" text type="primary" @click="copyCoord">
          复制
        </el-button>
      </span>

      <span class="dim">
        当前操作设备：<b>{{ activeId ? labelOf(activeId) : '未选择' }}</b>
      </span>

      <span class="dim">识别间隔</span>
      <el-select v-model="ui.interval" class="!w-24" size="small">
        <el-option :value="300" label="0.3 秒" />
        <el-option :value="500" label="0.5 秒" />
        <el-option :value="900" label="0.9 秒" />
        <el-option :value="1500" label="1.5 秒" />
        <el-option :value="3000" label="3 秒" />
      </el-select>

      <el-switch v-model="ui.showOverlay" size="small" active-text="显示框线" />

      <span class="grow" />

      <span class="dot" :class="service.ready ? 'dot-ok' : 'dot-bad'" />
      <span class="dim">识别服务</span>
      <el-button size="small" :loading="serviceBusy" @click="toggleService">
        {{ service.ready ? '重启' : '启动' }}
      </el-button>
    </div>

    <!-- ── 主体：多设备画面 + 规则面板 ─────────────────────── -->
    <div class="body">
      <div ref="gridRef" class="grid-wrap">
        <div v-if="!tiles.length" class="empty">
          <p>先在「设备」页连上手机，然后在上方多选设备。</p>
          <p class="dim">
            选中几台就同屏几台；点任意画面即切换「当前操作设备」，右侧规则只作用于该设备。
          </p>
        </div>

        <div
          class="grid"
          :style="{ gridTemplateColumns: `repeat(${ui.columns}, minmax(0, 1fr))` }"
        >
          <div
            v-for="dev in tiles"
            :key="dev.id"
            class="tile"
            :class="{ 'tile--active': dev.id === activeId }"
            @click="activeId = dev.id"
          >
            <div class="tile-head">
              <span class="dot" :class="rtOf(dev.id).running ? (rtOf(dev.id).streaming ? 'dot-ok' : 'dot-warn') : 'dot-idle'" />
              <span class="tile-name">{{ label(dev) }}</span>
              <span class="dim">{{ rtOf(dev.id).status || '未投屏' }}</span>
              <span class="grow" />
              <span v-if="rtOf(dev.id).streaming" class="dim">{{ rtOf(dev.id).fps }} fps</span>
              <span v-if="rec.on && rec.id === dev.id" class="rec-dot">
                录制中 {{ rec.n }}
              </span>
              <el-button size="small" text @click.stop="toggleDevice(dev)">
                {{ rtOf(dev.id).running ? '停止' : '开始' }}
              </el-button>
            </div>

            <div :ref="el => setWrap(dev.id, el)" class="tile-stage">
              <div
                v-if="rtOf(dev.id).size"
                class="stage"
                :style="stageStyle(dev.id)"
                @mousedown.prevent="onDown($event, dev.id)"
                @mousemove="onMove($event, dev.id)"
                @mouseup="onUp($event, dev.id)"
                @mouseleave="onLeave(dev.id)"
                @contextmenu.prevent="onContext(dev.id)"
                @wheel.prevent="onWheel($event, dev.id)"
              >
                <canvas v-show="rtOf(dev.id).streaming" :ref="el => setCanvas(dev.id, el)" />

                <img
                  v-if="!rtOf(dev.id).streaming && rtOf(dev.id).shot"
                  :src="rtOf(dev.id).shot"
                  alt=""
                >

                <div class="overlay">
                  <div
                    v-for="rule in rulesOf(dev.id)"
                    v-show="ui.showOverlay && rule.region"
                    :key="`r-${rule.id}`"
                    class="region"
                    :class="{ 'region--on': rule.enabled }"
                    :style="regionStyle(rule.region)"
                  />

                  <div
                    v-for="(hit, i) in rtOf(dev.id).hits"
                    :key="`h-${i}`"
                    class="hit"
                    :style="hitStyle(hit, dev.id)"
                  />

                  <div
                    v-if="drag.id === dev.id && drag.moved"
                    class="dragrect"
                    :style="dragStyle(dev.id)"
                  />
                </div>
              </div>

              <div v-else class="stage-empty">
                <span class="dim">未投屏</span>
              </div>
            </div>

            <div class="tile-foot">
              <span class="mono ellipsis">{{ rtOf(dev.id).texts.join(' / ') || '—' }}</span>
              <span v-if="rtOf(dev.id).ocrMs" class="dim">{{ rtOf(dev.id).ocrMs }} ms</span>
            </div>
          </div>
        </div>
      </div>

      <!-- 规则面板：统一规则表，不再按设备分开 -->
      <div class="panel">
        <div class="panel-head">
          <b class="ellipsis">统一规则列表</b>
          <span class="dim">{{ store.rules.length }} 条 · {{ store.actions.length }} 段动作</span>
          <span class="grow" />
          <el-button size="small" @click="exportRules">
            导出规则
          </el-button>
          <el-button size="small" @click="importRules">
            导入规则
          </el-button>
        </div>

        <!-- 工具条的六个按钮是常用组合；这里只留一条空白规则入口 -->
        <div class="presets">
          <div class="presets-row">
            <el-button size="small" @click="addRule('blank')">
              空白规则（自己配）
            </el-button>
            <span class="dim">圈区域 / 截模板 / 取点，在下面卡片里点</span>
          </div>
        </div>

        <div class="panel-body">
          <div class="hint">
            所有规则都在这一张表里。每条规则勾上「适用设备」，就只在那几台上跑；一台都不勾＝所有设备都跑。
          </div>

          <div class="sub-head">
            <b>规则列表</b>
            <span class="dim">{{ store.rules.length }} 条</span>
            <span class="grow" />
          </div>

          <div
            v-for="rule in store.rules"
            :key="rule.id"
            class="rule"
            :class="{ 'rule--active': rule.id === currentRuleId }"
            @click="currentRuleId = rule.id"
          >
            <div class="rule-top">
              <el-switch v-model="rule.enabled" size="small" />
              <el-input v-model="rule.name" size="small" placeholder="规则名" class="flex-1" />
              <el-select
                v-model="rule.type"
                size="small"
                class="!w-24"
                @change="onRuleTypeChange(rule)"
              >
                <el-option value="text" label="看文字" />
                <el-option value="image" label="找图" />
                <el-option value="timer" label="看秒数" />
              </el-select>
              <el-button size="small" text type="danger" @click.stop="removeRule(rule)">
                删除
              </el-button>
            </div>

            <div v-if="rule.type === 'text'" class="rule-row">
              <span class="dim">出现文字</span>
              <el-input v-model="rule.text" size="small" placeholder="例如：开始挑战" class="flex-1" />
            </div>

            <div v-else-if="rule.type === 'timer'" class="rule-row">
              <span class="dim">数字停住</span>
              <el-select v-model="rule.still" size="small" class="!w-20">
                <el-option :value="1" label="1 秒" />
                <el-option :value="2" label="2 秒" />
                <el-option :value="3" label="3 秒" />
                <el-option :value="5" label="5 秒" />
              </el-select>
              <span class="dim">算读秒结束（认「秒 / S」）</span>
            </div>

            <div v-else class="rule-row">
              <span class="dim">模板</span>
              <span v-if="rule.template" class="dim">已截取</span>
              <span v-else class="dim">未截取（用上方「截取找图模板」框一下）</span>
              <el-input-number
                v-model="rule.threshold"
                :min="0.5"
                :max="0.99"
                :step="0.02"
                size="small"
                controls-position="right"
                class="!w-24"
              />
            </div>

            <div class="rule-row">
              <span class="dim">适用设备</span>
              <el-select
                v-model="rule.devices"
                multiple
                collapse-tags
                clearable
                size="small"
                class="flex-1"
                placeholder="不选＝所有设备"
              >
                <el-option
                  v-for="dev in devices"
                  :key="dev.id"
                  :label="dev.name || dev.id"
                  :value="dev.id"
                />
              </el-select>
            </div>

            <div class="rule-row">
              <span class="dim">区域</span>
              <span v-if="rule.region" class="mono dim">{{ rule.regionText }}</span>
              <span v-else class="dim">整屏</span>
              <el-button size="small" text :disabled="!activeId" @click.stop="pickRegion(rule)">
                圈选
              </el-button>
              <el-button v-if="rule.region" size="small" text @click.stop="rule.region = null">
                清除
              </el-button>
              <el-button size="small" text :disabled="!activeId" @click.stop="testRule(rule)">
                试一下
              </el-button>
            </div>

            <div class="rule-row">
              <span class="dim">命中后</span>
              <el-select v-model="rule.action" size="small" class="!w-32">
                <el-option value="notice" label="只提醒" />
                <el-option value="tap" label="点命中位置" />
                <el-option value="point" label="点指定某一处" />
                <el-option value="play" label="播放动作" />
              </el-select>

              <template v-if="rule.action === 'point'">
                <span v-if="rule.tapPoint" class="mono dim">
                  {{ Math.round(rule.tapPoint.x * 1000) / 10 }}%, {{ Math.round(rule.tapPoint.y * 1000) / 10 }}%
                </span>
                <span v-else class="dim">还没取点</span>
                <el-button size="small" text @click.stop="pickTapPoint(rule)">
                  取点
                </el-button>
                <el-button v-if="rule.tapPoint" size="small" text @click.stop="rule.tapPoint = null">
                  清除
                </el-button>
              </template>

              <template v-if="rule.action === 'play'">
                <el-select v-model="rule.scriptId" size="small" class="flex-1" placeholder="选一段录制好的动作">
                  <el-option
                    v-for="a in actionsOf(activeId)"
                    :key="a.id"
                    :label="`${a.name}（${a.actions.length} 步）`"
                    :value="a.id"
                  />
                </el-select>
              </template>
            </div>

            <div class="rule-row">
              <el-checkbox v-model="rule.once" size="small">
                只触发一次（去重）
              </el-checkbox>
              <span class="grow" />
              <span v-if="hitOf(rule.id)" class="dim">上次：{{ hitOf(rule.id) }}</span>
            </div>
          </div>

          <div v-if="!store.rules.length" class="panel-empty dim">
            还没有规则，用上面工具条的六个按钮加一条。
          </div>

          <!-- 动作库 -->
          <div class="sub-head">
            <b>动作库</b>
            <span class="dim">录制好的点击 / 滑动序列</span>
            <span class="grow" />
            <el-button size="small" @click="toggleRec">
              {{ rec.on ? '停止' : '录制' }}
            </el-button>
          </div>

          <div v-for="a in actionsOf(activeId)" :key="a.id" class="action">
            <el-input v-model="a.name" size="small" class="flex-1" />
            <span class="dim">{{ a.actions.length }} 步</span>
            <el-button size="small" text type="primary" @click="playAction(a)">
              播放
            </el-button>
            <el-button size="small" text type="danger" @click="removeAction(a)">
              删除
            </el-button>
          </div>

          <div v-if="!actionsOf(activeId).length" class="panel-empty dim">
            点「录制」，在画面上点几下，就会记成一段动作。
          </div>
        </div>
      </div>
    </div>

    <!-- ── 检查更新 ─────────────────────────────────────────── -->
    <el-dialog v-model="update.open" title="检查更新" width="540px" append-to-body>
      <div class="upd">
        <p>
          当前版本 <b>v{{ appVersion }}</b>
          <template v-if="update.info?.latest">
            · 线上最新 <b>{{ update.info.latest.tag }}</b>
            <span class="dim">（{{ update.info.latest.source }}）</span>
          </template>
        </p>

        <p v-if="update.checking" class="dim">
          正在连接 GitHub / Gitee 查询发行版…
        </p>
        <p v-else-if="update.error" class="upd-bad">
          {{ update.error }}
        </p>
        <template v-else-if="update.info">
          <p v-if="update.info.hasUpdate" class="upd-new">
            有新版本可用：{{ update.info.latest.tag }}
          </p>
          <p v-else class="upd-ok">
            已是最新版本。
          </p>

          <pre v-if="notesText" class="upd-notes">{{ notesText }}</pre>

          <p v-if="update.info.latest?.installer" class="dim">
            安装包：{{ update.info.latest.installer.name }} · {{ sizeText }}
          </p>
          <p v-else class="dim">
            这个发行版没有挂安装包，可以点「打开发行页」手动下载。
          </p>
        </template>

        <el-progress
          v-if="update.downloading || update.percent > 0"
          :percentage="update.percent"
          :stroke-width="12"
          class="upd-bar"
        />
        <p v-if="update.filePath" class="dim mono ellipsis">
          已下载：{{ update.filePath }}
        </p>

        <ul v-if="update.info?.errors?.length" class="upd-errors">
          <li v-for="(err, i) in update.info.errors" :key="i">
            {{ err }}
          </li>
        </ul>
      </div>

      <template #footer>
        <el-button @click="update.open = false">
          关闭
        </el-button>
        <el-button v-if="update.info?.latest?.pageUrl" @click="openReleasePage">
          打开发行页
        </el-button>
        <el-button v-if="canDownload" type="primary" :loading="update.downloading" @click="startDownload">
          下载安装包
        </el-button>
        <el-button v-if="update.filePath && isWindows" type="success" @click="installNow">
          运行安装程序
        </el-button>
      </template>
    </el-dialog>

    <!-- ── 日志 ─────────────────────────────────────────────── -->
    <div class="log">
      <div class="log-head">
        <span class="dim">日志</span>
        <span class="grow" />
        <el-button size="small" text @click="logs = []">
          清空
        </el-button>
      </div>
      <div class="log-body">
        <div v-for="(line, i) in logs" :key="i" class="log-line" :class="line.level">
          <span class="dim mono">{{ line.time }}</span>
          <span class="mono">{{ line.text }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useDeviceStore } from '$/store/device/index.js'
import { codecString, findSps } from '../../../electron/middleware/screene/avc.js'
import { APP_VERSION } from '../../../electron/middleware/screene/version.js'

const api = window.$preload?.screene
// 设备列表直接用「设备」页那份数据（pinia store），保证两边看到的设备、备注名、在线状态完全一致
const deviceStore = useDeviceStore()

// ── 基础状态 ────────────────────────────────────────────────
const devices = ref([])
const loadingDevices = ref(false)
const picked = ref([])
const activeId = ref('')
const currentRuleId = ref('')
const coord = ref(null)
const logs = ref([])
const serviceBusy = ref(false)
const gridRef = ref(null)

const service = reactive({ ready: false, running: false, port: 0, error: '', backends: [] })

const ui = reactive({
  mode: 'stream',
  bitrate: 16,
  columns: 2,
  zoom: 1,
  autoTap: true,
  interval: 900,
  tool: 'control',
  showOverlay: true,
})

const rec = reactive({ on: false, id: '', n: 0, last: 0, list: [] })

// 规则总闸：F7 打开、F8 关掉；关掉后不再抓帧识别，也不执行任何规则
const rulesRunning = ref(true)

const appVersion = APP_VERSION
const isWindows = (navigator.userAgent || '').includes('Windows')
const update = reactive({
  open: false,
  checking: false,
  info: null,
  error: '',
  hasUpdate: false,
  downloading: false,
  progress: 0,
  total: 0,
  percent: 0,
  filePath: '',
})

// 运行时状态（每台一份）
const rt = reactive({})
// 统一规则表：规则和动作只有一份，每条规则自己记「适用哪几台设备」
const store = reactive({ rules: [], actions: [] })

// 非响应式的大对象
const canvasEls = new Map()
const wrapEls = new Map()
const decoders = new Map()
const shotTimers = new Map()
const fpsCounter = new Map()
const recogBusy = ref(false)
let recogTimer = null
let fpsTimer = null
let offVideo = null
let ro = null
let ruleSeq = 0

// ── 小工具 ──────────────────────────────────────────────────
function nowText() {
  const d = new Date()
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}

function log(text, level = 'info') {
  logs.value.push({ time: nowText(), text, level })
  if (logs.value.length > 300)
    logs.value.splice(0, logs.value.length - 300)
}

function deviceById(id) {
  return devices.value.find(item => item.id === id) || { id }
}

function labelOf(id) {
  return deviceById(id).id
}

function label(dev) {
  const tag = dev.online ? '' : '（离线）'
  const size = dev.screenWidth ? ` · ${dev.screenWidth}×${dev.screenHeight}` : ''
  return `${dev.name || dev.id}${tag} · ${dev.id}${size}`
}

function deviceW(id) {
  return rt[id]?.dims?.w || deviceById(id).screenWidth || 1080
}

function deviceH(id) {
  return rt[id]?.dims?.h || deviceById(id).screenHeight || 1920
}

// 渲染期只读：模板里到处在调 rtOf()，绝对不能在这里往响应式对象里写东西，
// 否则「渲染 → 改状态 → 再渲染」会自己转起来，界面直接卡死（选中设备就卡就是这样来的）。
const EMPTY_RT = Object.freeze({
  running: false,
  streaming: false,
  fps: 0,
  ocrMs: 0,
  status: '',
  shot: '',
  dims: null,
  size: null,
  hits: [],
  texts: [],
})

function rtOf(id) {
  return rt[id] || EMPTY_RT
}

// 真正要改状态时才用这个，保证状态对象先建好
function ensureRt(id) {
  if (!rt[id])
    rt[id] = { ...EMPTY_RT, hits: [], texts: [] }
  return rt[id]
}

// devices 为空数组 = 所有设备都生效
function ruleDevices(rule) {
  if (!Array.isArray(rule.devices))
    rule.devices = []
  return rule.devices
}

// 某台设备实际要跑哪些规则
function rulesForDevice(id) {
  if (!id)
    return []
  return store.rules.filter(rule => !ruleDevices(rule).length || rule.devices.includes(id))
}

// 老代码里到处是 rulesOf(设备id)，统一成这个过滤器
function rulesOf(id) {
  return rulesForDevice(id)
}

function actionsOf() {
  return store.actions
}

// 给规则补上当前设备（取区域/截模板/取点时用）
function claimDevice(rule, id) {
  // devices 为空＝所有设备，不需要往里加；限了设备但当前这台不在里面时补进去
  if (!id || !rule)
    return
  const list = ruleDevices(rule)
  if (!list.length)
    return
  if (!list.includes(id))
    list.push(id)
}

function hitOf(ruleId) {
  const hits = rt[activeId.value]?.hits || []
  return hits.find(item => item.id === ruleId)?.reason || ''
}

const tiles = computed(() => devices.value.filter(item => picked.value.includes(item.id)))

// ── 持久化：每台设备的规则 / 动作 ────────────────────────────
const STORE_KEY = 'screene.workspace.v2'

function loadStore() {
  try {
    const raw = window.localStorage.getItem(STORE_KEY)
    if (!raw)
      return
    const data = JSON.parse(raw)
    if (Array.isArray(data.rules)) {
      store.rules = data.rules.map(normalizeRule)
      store.actions = Array.isArray(data.actions) ? data.actions : []
      return
    }
    // 老格式是按设备分开存的，合并成一张总表，规则里记下原来属于哪台设备
    for (const [id, value] of Object.entries(data.devices || {})) {
      for (const rule of (value.rules || [])) {
        const item = normalizeRule(rule)
        item.devices = Array.isArray(item.devices) && item.devices.length ? item.devices : [id]
        store.rules.push(item)
      }
      for (const action of (value.actions || []))
        store.actions.push(action)
    }
  }
  catch (error) {
    log(`规则读取失败：${error.message}`, 'bad')
  }
}

function saveStore() {
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify({ rules: store.rules, actions: store.actions }))
  }
  catch {
    // 超出配额就算了
  }
}

watch([() => store.rules, () => store.actions], saveStore, { deep: true })

watch(picked, (list) => {
  list.forEach((id) => {
    ensureRt(id)
  })
  if (!list.length) {
    activeId.value = ''
    return
  }
  if (!activeId.value || !list.includes(activeId.value))
    activeId.value = list[0]
  nextTick(refitAll)
}, { deep: true, immediate: true })

watch(activeId, (id) => {
  if (!id)
    return
  const first = store.rules[0]
  currentRuleId.value = first ? first.id : ''
  nextTick(refitAll)
})

// 「设备」页刷新 / 增删设备后，慧眼这边的下拉跟着变，不会两边对不上
watch(() => deviceStore.list, () => {
  const before = devices.value.length
  const total = syncFromStore()
  if (total !== before)
    log(`设备列表已同步：${total} 台`)
}, { deep: true })

// ── 设备列表 ────────────────────────────────────────────────
// 设备来源和「设备」页完全一致：都用 pinia 里的 device store（含备注名、离线状态），
// 不再自己单独去调 adb —— 以前两边各调一次 adb，未在线的设备会被 screene 这层过滤掉，
// 于是设备页勾了、慧眼里却是空的；两路 adb 并发也容易把主进程顶住，表现就是整个程序点不动。
let refreshToken = 0
let lastNoPickHint = 0

const REFRESH_TIMEOUT = 10000

const OFFLINE_STATUS = ['offline', 'unauthorized', 'unknown']

function normalizeDevice(item) {
  const status = item.status || item.type || ''
  return {
    id: item.id,
    name: item.remark || item.name || item.id,
    status,
    online: !OFFLINE_STATUS.includes(status),
    screenWidth: item.screenWidth || null,
    screenHeight: item.screenHeight || null,
  }
}

function syncFromStore() {
  const list = Array.isArray(deviceStore.list) ? deviceStore.list : []
  devices.value = list.map(normalizeDevice)
  return devices.value.length
}

function cancelRefresh(silent = false) {
  if (!loadingDevices.value)
    return false
  refreshToken += 1 // 让还在飞的请求结果作废
  loadingDevices.value = false
  if (!silent)
    log('已取消刷新')
  return true
}

function withTimeout(promise, ms, message) {
  let timer
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer))
}

async function loadDevices(options = {}) {
  const manual = options === true || Boolean(options?.manual)

  if (!api) {
    log('桥接没加载，先重启应用', 'bad')
    return
  }

  // 手动点击：正在刷新时这一下就是取消
  if (manual && loadingDevices.value) {
    cancelRefresh()
    return
  }

  // 已经在刷新（自动调用 / 连点）就不重复发起
  if (loadingDevices.value)
    return

  if (manual && !picked.value.length && Date.now() - lastNoPickHint > 15000) {
    lastNoPickHint = Date.now()
    ElMessage.warning('还没勾选设备：这次只刷新设备列表，勾选设备后刷新会顺带重连画面')
    log('未勾选设备，只刷新设备列表')
  }

  // 先把「设备」页已有的列表立刻镜像过来，刷新只是为了发现新设备，不会让列表先变空
  syncFromStore()

  // 上去就自动同步时，如果 store 里已经有设备，就不再额外打一次 adb，避免和「设备」页抢
  if (!manual && devices.value.length) {
    log(`设备 ${devices.value.length} 台（与「设备」页同步）`)
    return
  }

  const token = ++refreshToken
  loadingDevices.value = true

  try {
    await withTimeout(deviceStore.getList(), REFRESH_TIMEOUT, '读取设备列表超时（adb 可能没起来）')
    if (token !== refreshToken)
      return
    const total = syncFromStore()
    const online = devices.value.filter(item => item.online).length
    if (total && devices.value.length && !picked.value.length && devices.value.filter(item => item.online).length === 1)
      picked.value = [devices.value.find(item => item.online).id]
    log(`设备 ${total} 台（在线 ${online} 台）`)
  }
  catch (error) {
    if (token !== refreshToken)
      return
    log(`读取设备失败：${error.message}（可再点一次「取消刷新」退出，或检查数据线 / 无线调试）`, 'bad')
  }
  finally {
    if (token === refreshToken)
      loadingDevices.value = false
  }
}

function onRefreshClick() {
  loadDevices({ manual: true })
}

// ── 尺寸 / 布局 ─────────────────────────────────────────────
// 注意：这几个 :ref 是内联函数，Vue 每次渲染都会重新调一次。
// 所以这里必须是幂等的：元素没变就不做事，尺寸没变就不写状态，
// 否则「渲染 → 写 size → 再次渲染 → 再写 size」会自我循环，界面立刻卡死。
function setWrap(id, el) {
  if (el) {
    if (wrapEls.get(id) === el)
      return
    wrapEls.set(id, el)
    nextTick(() => fitTile(id))
  }
  else {
    wrapEls.delete(id)
  }
}

function setCanvas(id, el) {
  if (el) {
    if (canvasEls.get(id) !== el)
      canvasEls.set(id, el)
  }
  else {
    canvasEls.delete(id)
  }
}

function fitTile(id, force = false) {
  const wrap = wrapEls.get(id)
  const state = ensureRt(id)
  if (!wrap)
    return
  const cw = wrap.clientWidth
  const ch = wrap.clientHeight
  if (!cw || !ch)
    return

  const w = deviceW(id)
  const h = deviceH(id)
  const scale = Math.min(cw / w, ch / h) * ui.zoom
  const width = Math.max(72, Math.round(w * scale))
  const height = Math.max(72, Math.round(h * scale))
  const left = width > cw ? 0 : Math.round((cw - width) / 2)
  const top = height > ch ? 0 : Math.round((ch - height) / 2)

  const prev = state.size
  if (!force && prev && prev.w === width && prev.h === height && prev.left === left && prev.top === top)
    return

  state.size = { w: width, h: height, left, top }
}

function refitAll() {
  for (const id of picked.value)
    fitTile(id)
}

function stageStyle(id) {
  const size = rt[id]?.size
  if (!size)
    return { display: 'none' }
  return {
    width: `${size.w}px`,
    height: `${size.h}px`,
    left: `${size.left}px`,
    top: `${size.top}px`,
  }
}

function regionStyle(region) {
  if (!region)
    return { display: 'none' }
  return {
    left: `${region.x * 100}%`,
    top: `${region.y * 100}%`,
    width: `${region.w * 100}%`,
    height: `${region.h * 100}%`,
  }
}

function hitStyle(hit, id) {
  const rect = hit?.rect
  if (!Array.isArray(rect) || rect.length !== 4)
    return { display: 'none' }
  const w = rt[id]?.dims?.w || deviceW(id)
  const h = rt[id]?.dims?.h || deviceH(id)
  return {
    left: `${(rect[0] / w) * 100}%`,
    top: `${(rect[1] / h) * 100}%`,
    width: `${(rect[2] / w) * 100}%`,
    height: `${(rect[3] / h) * 100}%`,
  }
}

function dragStyle() {
  const box = dragBox()
  return {
    left: `${box.x * 100}%`,
    top: `${box.y * 100}%`,
    width: `${box.w * 100}%`,
    height: `${box.h * 100}%`,
  }
}

// ── 指针交互：取坐标 / 圈区域 / 截模板 / 取点 / 录制 ──────────
const drag = reactive({
  id: '',
  active: false,
  moved: false,
  x0: 0,
  y0: 0,
  x1: 0,
  y1: 0,
  t0: 0,          // 按下时间，用来区分点按 / 长按
  longFired: false, // 长按已经发出去，抬手时别再当单击
})

function posOf(event, id) {
  const el = event.currentTarget
  const rect = el.getBoundingClientRect()
  return {
    x: Math.min(1, Math.max(0, (event.clientX - rect.left) / (rect.width || 1))),
    y: Math.min(1, Math.max(0, (event.clientY - rect.top) / (rect.height || 1))),
    id,
  }
}

function dragBox() {
  const x = Math.min(drag.x0, drag.x1)
  const y = Math.min(drag.y0, drag.y1)
  return { x, y, w: Math.abs(drag.x1 - drag.x0), h: Math.abs(drag.y1 - drag.y0) }
}

// ── 鼠标直控：把画面上的点按 / 拖动 / 右键 / 滚轮翻译成 adb 指令 ──
const KEYCODES = { back: 4, home: 3, recents: 187 }

function devPoint(id, nx, ny) {
  return {
    x: Math.round(Math.min(1, Math.max(0, nx)) * deviceW(id)),
    y: Math.round(Math.min(1, Math.max(0, ny)) * deviceH(id)),
  }
}

function deviceTap(id, nx, ny) {
  if (!api?.tap)
    return
  const p = devPoint(id, nx, ny)
  api.tap(id, p.x, p.y).catch(error => log(`点击失败：${error.message}`, 'bad'))
}

function deviceSwipe(id, x0, y0, x1, y1, ms = 260) {
  if (!api?.swipe)
    return
  const a = devPoint(id, x0, y0)
  const b = devPoint(id, x1, y1)
  api.swipe(id, a.x, a.y, b.x, b.y, ms).catch(error => log(`滑动失败：${error.message}`, 'bad'))
}

function sendKey(key) {
  const id = activeId.value || picked.value[0]
  if (!id) {
    log('先点一台设备', 'warn')
    return
  }
  const code = KEYCODES[key] || 4
  api.keyEvent(id, code)
    .then(() => log(`${labelOf(id)} 发送${key === 'back' ? '返回' : key === 'home' ? '主页' : '多任务'}键`))
    .catch(error => log(`按键失败：${error.message}`, 'bad'))
}

// 长按：700ms 内没挪动就算长按（scrcpy/adb 用同点 swipe 模拟）
let longTimer = null
function clearLongTimer() {
  if (longTimer) {
    clearTimeout(longTimer)
    longTimer = null
  }
}

function armLongPress(id, nx, ny) {
  clearLongTimer()
  if (ui.tool !== 'control')
    return
  longTimer = setTimeout(() => {
    longTimer = null
    if (!drag.active || drag.moved || drag.id !== id)
      return
    drag.longFired = true
    const p = devPoint(id, nx, ny)
    if (!api?.swipe)
      return
    api.swipe(id, p.x, p.y, p.x, p.y, 800).catch(() => {})
    log(`${labelOf(id)} 长按 ${p.x}, ${p.y}`)
  }, 700)
}

function onDown(event, id) {
  activeId.value = id
  // 右键留给"返回"，别把它当成一次点按
  if (event.button !== 0)
    return
  const pos = posOf(event, id)
  drag.id = id
  drag.active = true
  drag.moved = false
  drag.longFired = false
  drag.t0 = Date.now()
  drag.x0 = pos.x
  drag.y0 = pos.y
  drag.x1 = pos.x
  drag.y1 = pos.y
  armLongPress(id, pos.x, pos.y)
}

function onContext(id) {
  // 右键 = 安卓返回键，直控时不用再去找按钮
  if (ui.tool !== 'control' || !api?.keyEvent)
    return
  activeId.value = id
  api.keyEvent(id, KEYCODES.back)
    .then(() => log(`${labelOf(id)} 返回`))
    .catch(error => log(`返回失败：${error.message}`, 'bad'))
}

function onWheel(event, id) {
  if (ui.tool !== 'control' || !api?.swipe)
    return
  // 滚轮向上 = 手指往下拉（页面往前翻）
  const dir = event.deltaY > 0 ? -1 : 1
  deviceSwipe(id, 0.5, 0.5, 0.5, 0.5 + dir * 0.22, 180)
}

function onMove(event, id) {
  if (!drag.active || drag.id !== id)
    return
  const pos = posOf(event, id)
  drag.x1 = pos.x
  drag.y1 = pos.y
  if (Math.abs(drag.x1 - drag.x0) > 0.01 || Math.abs(drag.y1 - drag.y0) > 0.01)
    drag.moved = true
}

function onLeave(id) {
  if (drag.active && drag.id === id && !drag.moved) {
    drag.active = false
    clearLongTimer()
  }
}

async function onUp(event, id) {
  if (!drag.active || drag.id !== id)
    return
  const pos = posOf(event, id)
  drag.x1 = pos.x
  drag.y1 = pos.y
  drag.active = false

  const deviceX = Math.round(pos.x * deviceW(id))
  const deviceY = Math.round(pos.y * deviceH(id))
  const box = dragBox()
  const moved = drag.moved
  const longFired = drag.longFired
  drag.moved = false
  drag.longFired = false
  clearLongTimer()

  // 录制优先：这次操作先记下来
  if (rec.on && rec.id === id) {
    if (moved && (box.w > 0.02 || box.h > 0.02)) {
      pushRec({
        deviceId: id,
        type: 'swipe',
        x1: Math.round(drag.x0 * deviceW(id)),
        y1: Math.round(drag.y0 * deviceH(id)),
        x2: Math.round(pos.x * deviceW(id)),
        y2: Math.round(pos.y * deviceH(id)),
        ms: 300,
      })
    }
    else {
      pushRec({ deviceId: id, type: 'tap', x: deviceX, y: deviceY })
    }
  }

  // 直控设备：鼠标怎么动，手机就怎么动
  if (ui.tool === 'control') {
    if (longFired)
      return
    if (moved && (box.w > 0.02 || box.h > 0.02))
      deviceSwipe(id, drag.x0, drag.y0, pos.x, pos.y, Math.min(1200, Math.max(120, Date.now() - drag.t0)))
    else
      deviceTap(id, pos.x, pos.y)
    return
  }

  if (!moved) {
    if (ui.tool === 'coord') {
      coord.value = { x: deviceX, y: deviceY }
      // 录制时只是记动作，别每次都往剪贴板塞坐标
      if (!rec.on)
        await copyCoord()
    }
    else if (ui.tool === 'tap') {
      applyTapPoint(box)
    }
    else {
      log('按住拖一个框才算数', 'warn')
    }
    return
  }

  if (ui.tool === 'region') {
    const rule = store.rules.find(item => item.id === currentRuleId.value)
    if (!rule) {
      log('先选一条规则再圈区域', 'warn')
    }
    else {
      rule.region = {
        x: Number(box.x.toFixed(4)),
        y: Number(box.y.toFixed(4)),
        w: Number(box.w.toFixed(4)),
        h: Number(box.h.toFixed(4)),
      }
      rule.regionText = `${Math.round(box.x * 100)}%, ${Math.round(box.y * 100)}% · ${Math.round(box.w * 100)}% × ${Math.round(box.h * 100)}%`
      claimDevice(rule, id)
      log(`「${rule.name}」区域已设置`)
    }
  }
  else if (ui.tool === 'template') {
    await cutTemplate(id, box)
  }
  else if (ui.tool === 'tap') {
    applyTapPoint(box)
  }
}

function applyTapPoint(box) {
  const rule = store.rules.find(item => item.id === currentRuleId.value)
  if (!rule) {
    log('先选一条规则再取点', 'warn')
    return
  }
  claimDevice(rule, activeId.value)
  rule.action = 'point'
  rule.tapPoint = {
    x: Number((box.x + box.w / 2).toFixed(4)),
    y: Number((box.y + box.h / 2).toFixed(4)),
  }
  log(`「${rule.name}」点击点已设置`)
}

async function copyCoord() {
  if (!coord.value)
    return
  const text = `${coord.value.x}, ${coord.value.y}`
  try {
    await navigator.clipboard.writeText(text)
    log(`坐标 ${text} 已复制`)
  }
  catch {
    log(`坐标 ${text}（剪贴板不可用，手抄一下）`, 'warn')
  }
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = reject
    img.src = src
  })
}

// 截模板：从当前画面裁一块存成 base64
async function cutTemplate(id, box) {
  const rule = store.rules.find(item => item.id === currentRuleId.value)
  if (!rule) {
    log('先选一条规则再截模板', 'warn')
    return
  }
  const dims = { w: deviceW(id), h: deviceH(id) }
  const sx = Math.round(box.x * dims.w)
  const sy = Math.round(box.y * dims.h)
  const sw = Math.max(8, Math.round(box.w * dims.w))
  const sh = Math.max(8, Math.round(box.h * dims.h))

  const out = document.createElement('canvas')
  out.width = sw
  out.height = sh
  const ctx = out.getContext('2d')

  try {
    const canvas = canvasEls.get(id)
    if (rt[id]?.streaming && canvas?.width) {
      ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh)
    }
    else if (rt[id]?.shot) {
      const img = await loadImage(rt[id].shot)
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh)
    }
    else {
      log('还没有画面，先投屏', 'warn')
      return
    }
  }
  catch (error) {
    log(`截模板失败：${error.message}`, 'bad')
    return
  }

  rule.type = 'image'
  rule.template = out.toDataURL('image/png')
  claimDevice(rule, id)
  log(`「${rule.name}」模板已截取 ${sw}×${sh}`)
}

// ── 录制动作 ────────────────────────────────────────────────
function toggleRec() {
  if (rec.on) {
    stopRec()
    return
  }
  if (!activeId.value) {
    log('先点一台设备再录', 'warn')
    return
  }
  rec.on = true
  rec.id = activeId.value
  rec.list = []
  rec.n = 0
  rec.last = Date.now()
  log(`开始录制「${labelOf(rec.id)}」的动作`)
}

function pushRec(action) {
  const gap = Date.now() - rec.last
  rec.last = Date.now()
  action.delay = Math.max(80, Math.min(gap, 8000))
  rec.list.push(action)
  rec.n = rec.list.length
}

function stopRec() {
  rec.on = false
  if (!rec.list.length) {
    log('没录到动作', 'warn')
    return
  }
  const lib = store.actions
  lib.push({
    id: `act-${Date.now()}`,
    name: `动作 ${lib.length + 1}`,
    actions: rec.list.slice(),
  })
  log(`已保存动作「${lib[lib.length - 1].name}」（${rec.list.length} 步）`)
  rec.list = []
  rec.n = 0
}

function playAction(action) {
  if (!activeId.value || !api?.runActions)
    return
  log(`播放「${action.name}」：${action.actions.length} 步`)
  api.runActions(activeId.value, action.actions)
    .then((res) => {
      if (res?.cancelled)
        log('动作被中断', 'warn')
      else
        log(`「${action.name}」播完`)
    })
    .catch(error => log(`播放失败：${error.message}`, 'bad'))
}

function removeAction(action) {
  const lib = store.actions
  const index = lib.indexOf(action)
  if (index >= 0)
    lib.splice(index, 1)
}

// ── 投屏 ────────────────────────────────────────────────────
async function toggleDevice(dev) {
  if (rtOf(dev.id).running)
    await stopDevice(dev.id)
  else
    await startDevice(dev.id)
}

async function startAll() {
  const list = picked.value.length ? picked.value : devices.value.map(item => item.id)
  if (!list.length) {
    ElMessage.warning('先在上面勾选要投屏的设备')
    return
  }
  for (const id of list)
    await startDevice(id)
}

// F7 运行所有规则 / F8 停止运行所有规则
async function runAllRules() {
  const list = picked.value.length ? picked.value : devices.value.map(item => item.id)
  if (!list.length) {
    ElMessage.warning('先在上面勾选要跑的设备')
    return
  }
  rulesRunning.value = true
  ui.autoTap = true
  for (const id of list) {
    if (!rtOf(id).running)
      await startDevice(id)
  }
  scheduleRecognition()
  log(`F7 运行所有规则：${list.length} 台设备开始跑「统一规则列表」`)
}

function stopAllRules() {
  rulesRunning.value = false
  for (const id of Object.keys(rt))
    rt[id].hits = []
  log('F8 已停止运行所有规则（画面继续投屏，不会再有识别和自动点击）', 'warn')
}

function onHotkey(event) {
  const tag = String(event.target?.tagName || '').toLowerCase()
  if (tag === 'input' || tag === 'textarea' || event.target?.isContentEditable)
    return
  if (event.key === 'F7') {
    event.preventDefault()
    runAllRules()
  }
  else if (event.key === 'F8') {
    event.preventDefault()
    stopAllRules()
  }
}

async function stopAll() {
  for (const id of Object.keys(rt))
    await stopDevice(id)
  if (api?.castStopAll)
    api.castStopAll().catch(() => {})
}

async function restartAll() {
  const running = Object.keys(rt).filter(id => rt[id].running)
  for (const id of running)
    await stopDevice(id)
  for (const id of running)
    await startDevice(id)
}

function prepareCanvas(id) {
  const canvas = canvasEls.get(id)
  if (!canvas)
    return
  const w = deviceW(id)
  const h = deviceH(id)
  if (canvas.width !== w)
    canvas.width = w
  if (canvas.height !== h)
    canvas.height = h
}

async function startDevice(id) {
  const state = ensureRt(id)
  if (state.running)
    return

  const dev = deviceById(id)
  if (dev.online === false) {
    ElMessage.warning(`「${dev.name || id}」当前离线，先连上数据线或无线调试再投屏`)
    log(`${labelOf(id)} 离线，跳过`, 'bad')
    return
  }

  state.running = true
  state.status = '连接中'

  if (ui.mode === 'stream') {
    try {
      resetDecoder(id)
      const info = await api.castStart(id, {
        serverArgs: { video_bit_rate: String(ui.bitrate * 1000 * 1000) },
      })
      state.streaming = true
      state.status = '高帧推流'
      if (info?.width && info?.height)
        state.dims = { w: info.width, h: info.height }
      state.dims = state.dims || { w: deviceW(id), h: deviceH(id) }
      prepareCanvas(id)
      fitTile(id)
      return
    }
    catch (error) {
      log(`${labelOf(id)} 视频流失败：${error.message}`, 'bad')
      state.streaming = false
      state.running = false
      state.status = '改用截图'
      await startShotLoop(id)
      return
    }
  }

  await startShotLoop(id)
}

async function startShotLoop(id) {
  const state = ensureRt(id)
  state.running = true
  state.streaming = false
  state.status = '截图模式'
  stopShotLoop(id)

  const tick = async () => {
    if (!state.running)
      return
    try {
      // width 传 0 = 不缩放，直接取设备原分辨率（高清）
      const frame = await api.capture(id, { width: 0, quality: 94 })
      if (!frame?.dataUrl)
        return
      state.shot = frame.dataUrl
      if (frame.width && frame.height)
        state.dims = { w: frame.width, h: frame.height }
      fitTile(id)
    }
    catch (error) {
      log(`${labelOf(id)} 截图失败：${error.message}`, 'bad')
    }
  }

  await tick()
  shotTimers.set(id, setInterval(tick, 380))
}

function stopShotLoop(id) {
  const timer = shotTimers.get(id)
  if (timer) {
    clearInterval(timer)
    shotTimers.delete(id)
  }
}

async function stopDevice(id) {
  const state = rt[id]
  if (!state)
    return
  state.running = false
  state.streaming = false
  state.status = ''
  state.hits = []
  state.texts = []
  state.fps = 0
  stopShotLoop(id)
  resetDecoder(id)
  if (api?.castStop)
    await api.castStop(id).catch(() => {})
}

// ── 视频流解码（每设备一路） ────────────────────────────────
function resetDecoder(id) {
  const state = decoders.get(id)
  if (state) {
    try {
      state.decoder?.close()
    }
    catch {
      // 忽略
    }
    decoders.delete(id)
  }
}

function handlePacket(packet) {
  const id = packet?.deviceId
  if (!id)
    return
  let state = decoders.get(id)
  if (!state) {
    state = { decoder: null, pending: null, dims: null }
    decoders.set(id, state)
  }

  const bytes = packet.data instanceof Uint8Array ? packet.data : new Uint8Array(packet.data || [])

  if (packet.config) {
    state.pending = bytes
    return
  }

  if (!state.decoder) {
    if (!state.pending)
      return
    try {
      createDecoder(id, state, state.pending)
    }
    catch (error) {
      log(`解码器起不来：${error.message}`, 'bad')
      return
    }
  }

  if (state.decoder.state !== 'configured')
    return

  try {
    state.decoder.decode(new EncodedVideoChunk({
      type: packet.key ? 'key' : 'delta',
      timestamp: Number(packet.pts) || 0,
      data: bytes,
    }))
  }
  catch (error) {
    log(`解码失败：${error.message}`, 'bad')
  }
}

function parseCodec(bytes) {
  const sps = findSps(bytes)
  return sps ? codecString(sps) : 'avc1.42E01E'
}

function createDecoder(id, state, configBytes) {
  const decoder = new VideoDecoder({
    output: (frame) => {
      const target = canvasEls.get(id)
      if (target) {
        if (target.width !== frame.displayWidth || target.height !== frame.displayHeight) {
          target.width = frame.displayWidth
          target.height = frame.displayHeight
          if (rt[id])
            rt[id].dims = { w: frame.displayWidth, h: frame.displayHeight }
          fitTile(id)
        }
        target.getContext('2d', { alpha: false }).drawImage(frame, 0, 0)
      }
      frame.close()
      fpsCounter.set(id, (fpsCounter.get(id) || 0) + 1)
    },
    error: error => log(`解码错误：${error.message}`, 'bad'),
  })

  decoder.configure({
    codec: parseCodec(configBytes),
    optimizeForLatency: true,
    avc: { format: 'annexb' },
  })

  state.decoder = decoder
}

// ── 识别 ────────────────────────────────────────────────────
function grabFrame(id) {
  const state = rt[id]
  if (!state)
    return null
  if (state.streaming) {
    const canvas = canvasEls.get(id)
    // 还没解出第一帧时 canvas 是默认 300×150，别拿它去识别
    if (!canvas?.width || canvas.width < 240)
      return null
    return { image: canvas.toDataURL('image/jpeg', 0.95), mime: 'image/jpeg' }
  }
  if (state.shot)
    return { image: state.shot, mime: 'image/jpeg' }
  return null
}

function payloadRules(id) {
  const dims = { w: deviceW(id), h: deviceH(id) }
  return rulesOf(id).filter(rule => rule.enabled).map((rule) => {
    const item = {
      id: rule.id,
      type: rule.type,
      enabled: true,
      once: rule.once !== false,
      threshold: rule.threshold,
      still: rule.still,
      text: rule.text,
    }
    if (rule.region) {
      item.region = [
        Math.round(rule.region.x * dims.w),
        Math.round(rule.region.y * dims.h),
        Math.max(4, Math.round(rule.region.w * dims.w)),
        Math.max(4, Math.round(rule.region.h * dims.h)),
      ]
    }
    if (rule.type === 'image')
      item.template = rule.template || ''
    return item
  })
}

function fireAction(id, rule, hit) {
  const dims = { w: deviceW(id), h: deviceH(id) }
  if (rule.action === 'tap' || rule.action === 'point') {
    let point = null
    if (rule.action === 'point')
      point = rule.tapPoint ? { x: rule.tapPoint.x * dims.w, y: rule.tapPoint.y * dims.h } : null
    else
      point = hit.point ? { x: hit.point[0], y: hit.point[1] } : null

    // 没取点就退到命中位置，总比什么都不干强
    if (!point && hit.point)
      point = { x: hit.point[0], y: hit.point[1] }
    if (!point) {
      log(`「${rule.name}」还没取点，先点规则里的「取点」`, 'warn')
      return
    }
    const x = Math.round(point.x)
    const y = Math.round(point.y)
    api.tap(id, x, y)
      .then(() => log(`${labelOf(id)} 点了 ${x}, ${y}`))
      .catch(error => log(`点击失败：${error.message}`, 'bad'))
  }
  else if (rule.action === 'play') {
    const action = store.actions.find(item => item.id === rule.scriptId)
    if (!action)
      return
    api.runActions(id, action.actions)
      .then(() => log(`${labelOf(id)} 播放「${action.name}」完成`))
      .catch(error => log(`动作失败：${error.message}`, 'bad'))
  }
}

async function recognizeDevice(id) {
  const state = rt[id]
  if (!state?.running)
    return
  const rules = payloadRules(id)
  if (!rules.length)
    return
  const frame = grabFrame(id)
  if (!frame)
    return

  const t0 = performance.now()
  try {
    const result = await api.recognize({ deviceId: id, image: frame.image, mime: frame.mime, rules })
    state.ocrMs = Math.round(performance.now() - t0)
    state.texts = (result.texts || []).slice(0, 6).map(item => item.text)
    state.hits = (result.rules || []).filter(item => item.hit)
    for (const hit of state.hits) {
      const rule = rulesOf(id).find(item => item.id === hit.id)
      if (!rule)
        continue
      log(`${labelOf(id)} 命中「${rule.name}」：${hit.reason}`, 'ok')
      if (hit.once || !ui.autoTap)
        continue
      fireAction(id, rule, hit)
    }
  }
  catch (error) {
    log(`${labelOf(id)} 识别失败：${error.message}`, 'bad')
  }
}

async function testRule(rule) {
  if (!activeId.value)
    return
  await recognizeDevice(activeId.value)
  const reason = hitOf(rule.id)
  log(reason ? `测试：${reason}` : '测试：没命中', reason ? 'ok' : 'warn')
}

function scheduleRecognition() {
  clearInterval(recogTimer)
  recogTimer = setInterval(async () => {
    if (recogBusy.value || !service.ready || !rulesRunning.value)
      return
    recogBusy.value = true
    try {
      // 多设备串行跑，避免同时压 OCR
      for (const id of Object.keys(rt)) {
        if (rt[id].running)
          await recognizeDevice(id)
      }
    }
    finally {
      recogBusy.value = false
    }
  }, ui.interval)
}

// ── 服务控制 ────────────────────────────────────────────────
async function refreshService() {
  try {
    const info = await api.status()
    Object.assign(service, {
      ready: !!info.ready,
      running: !!info.running,
      port: info.port || 0,
      error: info.error || '',
      backends: info.backends || [],
    })
  }
  catch {
    // 服务没起来很正常
  }
}

function noteServiceBackends() {
  if (service.ready && !service.backends.length) {
    log('识别服务起来了，但没装 OCR 后端（rapidocr_onnxruntime）。找图能用，认文字/秒数需要先在 service 目录跑 pip install -r requirements.txt', 'warn')
  }
}

async function toggleService() {
  serviceBusy.value = true
  try {
    if (service.ready)
      await api.stopService()
    await api.startService()
    await refreshService()
    log(service.ready ? `识别服务就绪 :${service.port}` : '识别服务没起来', service.ready ? 'ok' : 'bad')
    noteServiceBackends()
  }
  catch (error) {
    log(`服务启动失败：${error.message}`, 'bad')
  }
  finally {
    serviceBusy.value = false
  }
}

// ── 规则操作 ────────────────────────────────────────────────
// 工具条上的六种常用组合（老样式的按钮），选完就能直接跑
const RULE_PRESETS = {
  'text-hit': { type: 'text', action: 'tap', name: '看到文字就动手' },
  'image-hit': { type: 'image', action: 'tap', name: '看到图就动手' },
  'timer-hit': { type: 'timer', action: 'tap', name: '看到秒数就动手' },
  'text-point': { type: 'text', action: 'point', name: '看到文字点指定处' },
  'image-point': { type: 'image', action: 'point', name: '看到图点指定处' },
  'timer-point': { type: 'timer', action: 'point', name: '秒数停点指定处' },
  play: { type: 'text', action: 'play', name: '命中播放动作' },
  blank: { type: 'text', action: 'notice', name: '新规则' },
}

function addRule(presetKey = 'blank') {
  if (presetKey === 'record') {
    toggleRec()
    return
  }
  const preset = RULE_PRESETS[presetKey] || RULE_PRESETS.blank
  const rules = store.rules
  ruleSeq += 1
  const rule = {
    id: `rule-${Date.now()}-${ruleSeq}`,
    name: `${preset.name} ${rules.length + 1}`,
    devices: activeId.value ? [activeId.value] : [],
    enabled: true,
    type: preset.type,
    text: '',
    still: 2,
    threshold: 0.82,
    region: null,
    regionText: '',
    action: preset.action,
    tapPoint: null,
    scriptId: '',
    once: true,
  }
  rules.push(rule)
  currentRuleId.value = rule.id

  if (!activeId.value) {
    log(`「${rule.name}」已加进总表（未限设备＝所有设备），先点一台设备才能框区域 / 截模板 / 取点`, 'warn')
  }
  else if (rule.type === 'image') {
    ui.tool = 'template'
    log(`「${rule.name}」：在画面上框住要找的图案`)
  }
  else if (rule.type === 'timer') {
    log(`「${rule.name}」：框选倒计时所在的区域，数字停住就动手`)
  }
  else if (rule.action === 'point') {
    ui.tool = 'tap'
    log(`「${rule.name}」：在画面上点一下要点的地方`)
  }
  else if (rule.action === 'play') {
    log(`「${rule.name}」：先在下面动作库录一段，再在规则里选它`)
  }
  else {
    log(`「${rule.name}」：填上要等的文字`)
  }
}

function onRuleTypeChange(rule) {
  if (rule.type === 'image' && !rule.template) {
    ui.tool = 'template'
    currentRuleId.value = rule.id
    log('在画面上框住要找的图案')
  }
  if (rule.type !== 'image')
    rule.template = ''
}

// 老版本存下来的规则：action 只有 tap，用 tapPoint 区分是"点命中"还是"点指定"
function normalizeRule(rule) {
  if (!Array.isArray(rule.devices))
    rule.devices = []
  if (!rule.action)
    rule.action = 'notice'
  if (rule.action === 'tap' && rule.tapPoint)
    rule.action = 'point'
  return rule
}

function removeRule(rule) {
  const rules = store.rules
  const index = rules.indexOf(rule)
  if (index >= 0)
    rules.splice(index, 1)
}

function exportRules() {
  const data = JSON.stringify({
    version: 2,
    rules: store.rules,
    actions: store.actions,
  }, null, 2)
  const blob = new Blob([data], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'screene-rules.json'
  link.click()
  URL.revokeObjectURL(url)
}

function importRules() {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.json'
  input.onchange = async () => {
    const file = input.files?.[0]
    if (!file)
      return
    try {
      const data = JSON.parse(await file.text())
      let count = 0
      if (Array.isArray(data.rules)) {
        for (const rule of data.rules) {
          const item = normalizeRule(rule)
          item.id = `rule-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`
          if (!Array.isArray(item.devices))
            item.devices = []
          store.rules.push(item)
          count += 1
        }
      }
      if (Array.isArray(data.actions))
        store.actions.push(...data.actions)
      log(`规则已导入（${count} 条）`)
    }
    catch (error) {
      log(`导入失败：${error.message}`, 'bad')
    }
  }
  input.click()
}

function pickRegion(rule) {
  currentRuleId.value = rule.id
  ui.tool = 'region'
  log('在画面上拖一个框')
}

function pickTapPoint(rule) {
  currentRuleId.value = rule.id
  rule.action = 'point'
  ui.tool = 'tap'
  log('在画面上点一下要点的位置')
}

// ── 检查更新（v2.1 加回） ───────────────────────────────────
const UPDATE_LAST_KEY = 'screene.update.lastCheck'

const notesText = computed(() => {
  const text = String(update.info?.latest?.notes || '').trim()
  if (!text)
    return ''
  return text.length > 1200 ? `${text.slice(0, 1200)}…` : text
})

const canDownload = computed(() => Boolean(update.info?.latest?.installer?.url))

const sizeText = computed(() => {
  const size = Number(update.info?.latest?.installer?.size || 0)
  if (!size)
    return ''
  return size > 1048576 ? `${(size / 1048576).toFixed(1)} MB` : `${Math.round(size / 1024)} KB`
})

function openUpdate() {
  update.open = true
  checkUpd(false)
}

async function checkUpd(silent) {
  if (!api?.checkUpdate)
    return
  update.checking = true
  update.error = ''
  try {
    const info = await api.checkUpdate()
    update.info = info
    update.hasUpdate = Boolean(info?.hasUpdate)
    if (update.hasUpdate) {
      log(`发现新版本 ${info.latest.tag}（当前 v${appVersion}）`, 'ok')
    }
    else if (!silent) {
      log(`已是最新版本 v${appVersion}`)
    }
  }
  catch (error) {
    update.error = `检查更新失败：${error.message}`
    if (!silent)
      log(update.error, 'bad')
  }
  finally {
    update.checking = false
    try {
      window.localStorage.setItem(UPDATE_LAST_KEY, String(Date.now()))
    }
    catch {
      // 忽略
    }
  }
}

async function startDownload() {
  const asset = update.info?.latest?.installer
  if (!asset?.url)
    return
  update.downloading = true
  update.progress = 0
  update.percent = 0
  update.filePath = ''
  log(`开始下载 ${asset.name}`)
  try {
    const result = await api.downloadUpdate(asset.url, asset.name, (received, total) => {
      update.progress = received
      update.total = total || asset.size || received
      update.percent = update.total ? Math.min(100, Math.round((received / update.total) * 100)) : 0
    })
    update.filePath = result.filePath
    update.percent = 100
    log(`下载完成：${result.filePath}`, 'ok')
  }
  catch (error) {
    log(`下载失败：${error.message}`, 'bad')
  }
  finally {
    update.downloading = false
  }
}

function installNow() {
  try {
    api.runInstaller(update.filePath)
    log('已启动安装程序，按提示装完重启即可')
  }
  catch (error) {
    log(`启动安装程序失败：${error.message}`, 'bad')
  }
}

function openReleasePage() {
  const url = update.info?.latest?.pageUrl
  if (!url)
    return
  try {
    api.openUrl(url)
  }
  catch (error) {
    log(`打不开发行页：${error.message}`, 'bad')
  }
}

// ── 生命周期 ────────────────────────────────────────────────
onMounted(async () => {
  if (!api) {
    log('桥接没加载，先重启应用', 'bad')
    return
  }
  loadStore()
  await loadDevices()
  await refreshService()

  // 识别服务（OCR / 找图）后台拉起来：装好就能直接用，失败也不影响看画面
  if (!service.ready) {
    setTimeout(async () => {
      try {
        await api.startService()
        await refreshService()
        log(service.ready ? `识别服务就绪 :${service.port}` : '识别服务没起来，点「启动」看日志', service.ready ? 'ok' : 'warn')
        noteServiceBackends()
      }
      catch (error) {
        log(`识别服务启动失败：${error.message}`, 'bad')
      }
    }, 1500)
  }

  offVideo = api.onVideo(handlePacket)
  scheduleRecognition()

  fpsTimer = setInterval(() => {
    for (const [id, count] of fpsCounter) {
      if (rt[id])
        rt[id].fps = count
    }
    fpsCounter.clear()
  }, 1000)

  // 启动后静默检查一次（每天最多一次），有新版就在「检查更新」上亮个点
  try {
    const last = Number(window.localStorage.getItem(UPDATE_LAST_KEY) || 0)
    if (Date.now() - last > 86400000)
      setTimeout(() => checkUpd(true), 4000)
  }
  catch {
    // 忽略
  }

  ro = new ResizeObserver(() => refitAll())
  if (gridRef.value)
    ro.observe(gridRef.value)
  window.addEventListener('resize', refitAll)
  window.addEventListener('keydown', onHotkey)
})

onBeforeUnmount(() => {
  cancelRefresh(true)
  clearInterval(recogTimer)
  clearInterval(fpsTimer)
  for (const id of Object.keys(rt))
    stopDevice(id)
  for (const id of [...shotTimers.keys()])
    stopShotLoop(id)
  offVideo?.()
  ro?.disconnect()
  window.removeEventListener('resize', refitAll)
  window.removeEventListener('keydown', onHotkey)
  saveStore()
})
</script>

<style scoped>
.screene-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  gap: 8px;
  padding: 12px;
  box-sizing: border-box;
}

.bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.bar--tools {
  padding: 6px 8px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.03);
}

.coord {
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 6px;
  background: rgba(34, 197, 94, 0.12);
  color: #15803d;
}

.dim {
  font-size: 12px;
  opacity: 0.62;
}

.mono {
  font-family: ui-monospace, Menlo, Consolas, monospace;
  font-size: 12px;
}

.grow {
  flex: 1;
}

.flex-1 {
  flex: 1;
  min-width: 0;
}

.ellipsis {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  display: inline-block;
  flex: none;
}

.dot-ok { background: #22c55e; box-shadow: 0 0 6px #22c55e; }
.dot-warn { background: #f59e0b; }
.dot-bad { background: #ef4444; }
.dot-idle { background: #94a3b8; }

.body {
  flex: 1;
  min-height: 0;
  display: flex;
  gap: 10px;
}

.grid-wrap {
  flex: 1;
  min-width: 0;
  overflow: auto;
}

.empty {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font-size: 13px;
}

.grid {
  display: grid;
  gap: 10px;
  align-items: stretch;
}

.tile {
  display: flex;
  flex-direction: column;
  border: 1px solid rgba(0, 0, 0, 0.08);
  border-radius: 10px;
  overflow: hidden;
  background: #0b1220;
  min-height: 220px;
  transition: border-color 0.15s, box-shadow 0.15s;
}

.tile--active {
  border-color: #22c55e;
  box-shadow: 0 0 0 1px rgba(34, 197, 94, 0.4);
}

.tile-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  font-size: 12px;
  color: #e2e8f0;
  background: rgba(255, 255, 255, 0.04);
}

.tile-name {
  font-weight: 600;
}

.rec-dot {
  font-size: 11px;
  color: #fca5a5;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(239, 68, 68, 0.18);
}

.tile-stage {
  position: relative;
  flex: 1;
  min-height: 160px;
  overflow: auto;
}

.stage {
  position: absolute;
  background: #000;
  overflow: hidden;
  cursor: crosshair;
}

.stage canvas,
.stage img {
  display: block;
  width: 100%;
  height: 100%;
}

.stage-empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.region {
  position: absolute;
  border: 1px dashed rgba(148, 163, 184, 0.75);
  border-radius: 2px;
}

.region--on {
  border-color: rgba(56, 189, 248, 0.9);
}

.hit {
  position: absolute;
  border: 2px solid #22c55e;
  border-radius: 3px;
  box-shadow: 0 0 8px rgba(34, 197, 94, 0.6);
}

.dragrect {
  position: absolute;
  border: 1px solid #38bdf8;
  background: rgba(56, 189, 248, 0.18);
}

.tile-foot {
  padding: 4px 8px;
  font-size: 11px;
  color: #94a3b8;
  background: rgba(255, 255, 255, 0.04);
}

.panel {
  width: 380px;
  flex: none;
  display: flex;
  flex-direction: column;
  border: 1px solid rgba(0, 0, 0, 0.08);
  border-radius: 10px;
  overflow: hidden;
}

.panel-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border-bottom: 1px solid rgba(0, 0, 0, 0.06);
}

.panel-body {
  flex: 1;
  overflow: auto;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.presets {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-bottom: 1px solid rgba(0, 0, 0, 0.06);
  background: rgba(56, 189, 248, 0.06);
}

.presets-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.presets-row .el-button + .el-button {
  margin-left: 0;
}

.panel-empty {
  font-size: 12px;
  padding: 10px 0;
}

.hint {
  font-size: 11px;
  color: #64748b;
}

.rule {
  border: 1px solid rgba(0, 0, 0, 0.08);
  border-radius: 8px;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  cursor: pointer;
}

.rule--active {
  border-color: #38bdf8;
  box-shadow: 0 0 0 1px rgba(56, 189, 248, 0.35);
}

.rule-top {
  display: flex;
  align-items: center;
  gap: 6px;
}

.rule-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12px;
}

.panel-foot {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  padding-top: 4px;
  border-top: 1px dashed rgba(0, 0, 0, 0.08);
}

.sub-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
}

.action {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}

.log {
  height: 132px;
  flex: none;
  display: flex;
  flex-direction: column;
  border: 1px solid rgba(0, 0, 0, 0.08);
  border-radius: 10px;
  overflow: hidden;
}

.log-head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-bottom: 1px solid rgba(0, 0, 0, 0.06);
}

.log-body {
  flex: 1;
  overflow: auto;
  padding: 4px 8px;
  font-size: 12px;
  line-height: 1.6;
}

.log-line {
  display: flex;
  gap: 8px;
}

.ver {
  font-family: ui-monospace, Menlo, Consolas, monospace;
}

.upd {
  font-size: 13px;
  line-height: 1.7;
}

.upd-new {
  color: #15803d;
  font-weight: 600;
}

.upd-ok {
  color: #475569;
}

.upd-bad {
  color: #b91c1c;
}

.upd-notes {
  max-height: 220px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 12px;
  line-height: 1.6;
  padding: 8px 10px;
  border-radius: 8px;
  background: rgba(0, 0, 0, 0.04);
  font-family: inherit;
}

.upd-bar {
  margin: 6px 0 2px;
}

.upd-errors {
  margin: 6px 0 0;
  padding-left: 18px;
  font-size: 11px;
  color: #b45309;
}

.log-line.ok { color: #15803d; }
.log-line.warn { color: #b45309; }
.log-line.bad { color: #b91c1c; }
</style>