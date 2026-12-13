<template>
  <div class="h-full overflow-y-auto">
    <div class="mx-auto flex max-w-[720px] flex-col items-center gap-6 px-6 py-10">
      <img
        src="$electron/resources/build/logo.png"
        class="h-24 w-24 rounded-2xl shadow-lg shadow-black/10"
        alt=""
      />

      <div class="text-center">
        <div class="text-xl font-semibold">ScreenEye 慧眼屏幕助手</div>
        <div class="mt-1 text-sm text-gray-500">当前版本 v{{ version }}</div>
      </div>

      <div class="flex flex-wrap items-center justify-center gap-3">
        <el-button type="primary" :loading="state.checking" @click="check">
          检查更新
        </el-button>
        <el-button @click="openUrl(githubPage)">
          GitHub 发行页
        </el-button>
        <el-button @click="openUrl(giteePage)">
          Gitee 发行页
        </el-button>
      </div>

      <div
        v-if="state.error"
        class="w-full rounded-xl bg-red-50 px-4 py-3 text-sm leading-6 text-red-600 dark:bg-red-500/10 dark:text-red-300"
      >
        {{ state.error }}
      </div>

      <div
        v-else-if="state.info"
        class="w-full rounded-xl border border-gray-200 px-4 py-4 text-sm dark:border-gray-700"
      >
        <div class="flex items-center justify-between">
          <span class="text-gray-500">最新发行版</span>
          <span class="font-medium">{{ latestTag }}</span>
        </div>
        <div class="mt-2 flex items-center justify-between">
          <span class="text-gray-500">状态</span>
          <span :class="state.hasUpdate ? 'text-emerald-600 dark:text-emerald-400' : 'text-gray-500'">
            {{ state.hasUpdate ? '有新版本可用' : '已是最新版本' }}
          </span>
        </div>

        <div
          v-if="state.hasUpdate && notes"
          class="mt-3 max-h-64 overflow-y-auto whitespace-pre-wrap rounded-lg bg-black/5 p-3 text-xs leading-6 text-gray-600 dark:bg-white/5 dark:text-gray-300"
        >
          {{ notes }}
        </div>

        <div v-if="state.hasUpdate" class="mt-4 flex flex-wrap items-center gap-3">
          <el-button
            type="primary"
            :loading="state.downloading"
            :disabled="!canDownload || state.downloading"
            @click="download"
          >
            {{ buttonText }}
          </el-button>
          <el-button v-if="state.percent >= 100 && state.filePath" type="success" @click="install">
            立即安装
          </el-button>
        </div>

        <div v-if="state.hasUpdate && !canDownload" class="mt-3 text-xs leading-6 text-amber-600">
          该版本还没挂可直接安装的 Setup.exe，先点上面「GitHub / Gitee 发行页」手动下载安装包。
        </div>

        <div class="mt-3 text-xs text-gray-400">
          已查到：GitHub {{ state.info.releases?.GitHub?.tag || '—' }} ｜ Gitee {{ state.info.releases?.Gitee?.tag || '—' }}
        </div>
      </div>

      <div class="text-center text-xs leading-6 text-gray-400">
        检查更新与下载都走本项目自己的仓库，不连其它项目：<br />
        github.com/wc7891pc/ScreenEye ｜ gitee.com/zhangjiahang7891/ScreenEye
      </div>
    </div>
  </div>
</template>

<script setup>
const api = window.$preload?.screene

const version = api?.version || '2.1.0'

// 更新一律走本项目仓库
const githubPage = 'https://github.com/wc7891pc/ScreenEye/releases/latest'
const giteePage = 'https://gitee.com/zhangjiahang7891/ScreenEye/releases'

const state = reactive({
  checking: false,
  info: null,
  hasUpdate: false,
  downloading: false,
  percent: 0,
  filePath: '',
  error: '',
})

const latestTag = computed(() => state.info?.latest?.tag || '—')

const notes = computed(() => {
  const text = String(state.info?.latest?.notes || '').trim()
  if (!text) {
    return ''
  }
  return text.length > 2000 ? `${text.slice(0, 2000)}…` : text
})

const sizeText = computed(() => {
  const size = Number(state.info?.latest?.installer?.size || 0)
  if (!size) {
    return ''
  }
  return size > 1048576 ? `${(size / 1048576).toFixed(1)} MB` : `${Math.round(size / 1024)} KB`
})

const canDownload = computed(() => Boolean(state.info?.latest?.installer?.url))

const buttonText = computed(() => {
  if (state.downloading) {
    return `正在下载 ${state.percent}%`
  }
  return sizeText.value ? `下载安装包（${sizeText.value}）` : '下载安装包'
})

async function check() {
  if (!api?.checkUpdate) {
    state.error = '桥接没加载，请重启应用后再试'
    return
  }

  state.checking = true
  state.error = ''

  try {
    const info = await api.checkUpdate()
    state.info = info
    state.hasUpdate = Boolean(info?.hasUpdate)
    if (!state.hasUpdate) {
      ElMessage.success(`已是最新版本 v${version}`)
    }
  }
  catch (error) {
    state.error = `检查更新失败：${error.message}`
  }
  finally {
    state.checking = false
  }
}

async function download() {
  const asset = state.info?.latest?.installer
  if (!asset?.url) {
    return
  }

  state.downloading = true
  state.percent = 0
  state.filePath = ''

  try {
    const result = await api.downloadUpdate(asset.url, asset.name, (received, total) => {
      const all = total || asset.size || received
      state.percent = all ? Math.min(100, Math.round((received / all) * 100)) : 0
    })
    state.filePath = result.filePath
    state.percent = 100
    ElMessage.success('下载完成，点「立即安装」即可升级')
  }
  catch (error) {
    state.error = `下载失败：${error.message}`
  }
  finally {
    state.downloading = false
  }
}

function install() {
  if (!state.filePath) {
    return
  }
  try {
    api.runInstaller(state.filePath)
    ElMessage.success('已启动安装程序，装完重新打开即可')
  }
  catch (error) {
    state.error = `启动安装程序失败：${error.message}`
  }
}

function openUrl(url) {
  try {
    api?.openUrl?.(url)
  }
  catch {
    // 忽略
  }
}

onMounted(() => {
  check()
})
</script>

<style></style>
