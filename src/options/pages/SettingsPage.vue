<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { STORAGE_KEY } from '@/shared/defaults'
import { base64ToBytes } from '@/shared/base64'
import { putFile } from '@/shared/files'
import { useConfigStore } from '../stores/config'
import {
  buildEnvelope,
  downloadEnvelope,
  parseEnvelope
} from '../utils/exportImport'

const store = useConfigStore()

const includeFiles = ref(true)
const importMode = ref<'merge' | 'replace'>('merge')
const attachedTabs = ref<number | null>(null)
const storageUsage = ref('正在计算…')
const excludeText = ref('')

const version = chrome.runtime.getManifest().version

onMounted(async () => {
  await refreshCdpStatus()
  excludeText.value = (store.state.settings.interception.cdpExcludePatterns || []).join('\n')
  try {
    const estimate = await navigator.storage.estimate()
    const used = (estimate.usage ?? 0) / 1024 / 1024
    const quota = (estimate.quota ?? 0) / 1024 / 1024
    storageUsage.value = `${used.toFixed(1)} MB / ${quota.toFixed(0)} MB`
  } catch {
    storageUsage.value = '不可用'
  }
})

async function onModeChange(value: string | number | boolean | undefined): Promise<void> {
  const mode = value === 'cdp' ? 'cdp' : 'page'
  if (mode === 'page') {
    await store.updateInterception({ mode: 'page' })
    await refreshCdpStatus()
    ElMessage.success('已切换为页面注入模式')
    return
  }

  try {
    const granted = await chrome.permissions.request({ permissions: ['debugger'] })
    if (!granted) {
      ElMessage.warning('未授予 debugger 权限，保持页面注入模式')
      return
    }
    await store.updateInterception({ mode: 'cdp' })
    await refreshCdpStatus()
    ElMessage.success('已开启 CDP 全量拦截（浏览器会显示调试提示条）')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '权限申请失败')
  }
}

async function refreshCdpStatus(): Promise<void> {
  try {
    const response = (await chrome.runtime.sendMessage({ type: 'cdp:status' })) as {
      ok: boolean
      data?: { attachedTabs: number[] }
    }
    if (response?.ok && response.data) attachedTabs.value = response.data.attachedTabs.length
    else attachedTabs.value = null
  } catch {
    attachedTabs.value = null
  }
}

async function saveSettings(): Promise<void> {
  await store.updateSettings({
    forwardTimeoutMs: Math.max(1000, store.state.settings.forwardTimeoutMs),
    maxBodyBytes: Math.max(1024, store.state.settings.maxBodyBytes)
  })
  ElMessage.success('设置已保存')
}

async function saveExcludes(): Promise<void> {
  const patterns = excludeText.value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  await store.updateInterception({ cdpExcludePatterns: patterns })
  ElMessage.success('排除规则已保存')
}

async function exportAll(): Promise<void> {
  try {
    const envelope = await buildEnvelope(store.state.profiles, {
      includeFiles: includeFiles.value,
      state: store.state
    })
    const stamp = new Date().toISOString().slice(0, 10)
    downloadEnvelope(envelope, `mockroute-all-${stamp}.json`)
    ElMessage.success('已导出全部场景')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '导出失败')
  }
}

async function onImportFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  try {
    const envelope = parseEnvelope(await file.text())

    if (envelope.files) {
      for (const [id, payload] of Object.entries(envelope.files)) {
        const bytes = base64ToBytes(payload.base64)
        const blob = new Blob([bytes as unknown as BlobPart], { type: payload.mime })
        await putFile({
          id,
          name: payload.name,
          mime: payload.mime,
          size: blob.size,
          blob,
          createdAt: Date.now()
        })
      }
    }

    await store.importProfiles(envelope.profiles, importMode.value)
    ElMessage.success(
      importMode.value === 'replace' ? '已覆盖导入场景' : `已合并 ${envelope.profiles.length} 个场景`
    )
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '导入失败')
  } finally {
    input.value = ''
  }
}

async function resetAll(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      '将删除全部场景、规则、变量与本地文件，且不可恢复。确定继续吗？',
      '重置扩展数据',
      { type: 'warning', confirmButtonText: '全部删除', cancelButtonText: '取消' }
    )
    await chrome.storage.local.remove(STORAGE_KEY)
    await new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase('mockup-request')
      request.onsuccess = () => resolve()
      request.onerror = () => resolve()
      request.onblocked = () => resolve()
    })
    location.reload()
  } catch {
    // 取消
  }
}
</script>

<template>
  <div>
    <h2 class="mr-page-title">设置</h2>
    <p class="mr-page-desc">拦截方式、转发参数、数据导入导出与重置。</p>

    <div class="mr-card">
      <div class="mr-section-title" style="margin-top: 0">通用</div>
      <el-form label-width="160px" label-position="left">
        <el-form-item label="全局启用">
          <el-switch
            :model-value="store.state.settings.globalEnabled"
            @update:model-value="(value: string | number | boolean) => store.setGlobalEnabled(Boolean(value))"
          />
        </el-form-item>
        <el-form-item label="主题">
          <el-radio-group
            :model-value="store.state.settings.theme"
            @change="(value: string | number | boolean | undefined) => store.updateSettings({ theme: value as 'light' | 'dark' | 'system' })"
          >
            <el-radio-button value="system">跟随系统</el-radio-button>
            <el-radio-button value="light">浅色</el-radio-button>
            <el-radio-button value="dark">深色</el-radio-button>
          </el-radio-group>
        </el-form-item>
      </el-form>
    </div>

    <div class="mr-card">
      <div class="mr-section-title" style="margin-top: 0">拦截模式</div>
      <el-radio-group
        :model-value="store.state.settings.interception.mode"
        @change="onModeChange"
      >
        <el-radio-button value="page">页面注入（默认）</el-radio-button>
        <el-radio-button value="cdp">CDP 全量拦截</el-radio-button>
      </el-radio-group>

      <div class="mr-help" style="margin-top: 14px">
        <p style="margin: 0 0 8px">
          <b>页面注入</b>：在页面主世界劫持 fetch / XMLHttpRequest，无需额外权限，覆盖页面脚本发起的接口请求。
        </p>
        <p style="margin: 0 0 8px">
          <b>CDP 全量拦截</b>：使用 <code>chrome.debugger</code> 拦截浏览器全部 HTTP(S) 请求，
          可覆盖图片、iframe、页面导航、Worker 等；需要授予 debugger 权限，浏览器会显示
          “此浏览器正在被调试”提示条，且同一标签页打开 DevTools 时无法附加。
          只会附加到页面域名匹配某个场景的标签页。
        </p>
        <p style="margin: 0">
          当前已附加标签页：{{ attachedTabs === null ? '未知' : attachedTabs }}。
          <el-button link type="primary" size="small" @click="refreshCdpStatus">刷新</el-button>
        </p>
      </div>

      <el-form label-width="160px" label-position="left" style="margin-top: 16px">
        <el-form-item label="CDP 排除 URL（每行一个，支持 *）">
          <el-input
            v-model="excludeText"
            type="textarea"
            :rows="4"
            class="mr-mono"
            placeholder="https://example.com/*"
          />
        </el-form-item>
        <el-form-item>
          <el-button @click="saveExcludes">保存排除规则</el-button>
        </el-form-item>
      </el-form>
    </div>

    <div class="mr-card">
      <div class="mr-section-title" style="margin-top: 0">转发与体积</div>
      <el-form label-width="160px" label-position="left">
        <el-form-item label="转发超时（毫秒）">
          <el-input-number
            v-model="store.state.settings.forwardTimeoutMs"
            :min="1000"
            :max="120000"
            :step="1000"
          />
        </el-form-item>
        <el-form-item label="单响应体上限（字节）">
          <el-input-number
            v-model="store.state.settings.maxBodyBytes"
            :min="1024"
            :max="52428800"
            :step="1024"
          />
          <span class="mr-muted" style="margin-left: 10px">
            {{ (store.state.settings.maxBodyBytes / 1024 / 1024).toFixed(1) }} MB
          </span>
        </el-form-item>
        <el-form-item>
          <el-button type="primary" @click="saveSettings">保存</el-button>
        </el-form-item>
      </el-form>
    </div>

    <div class="mr-card">
      <div class="mr-section-title" style="margin-top: 0">导入 / 导出</div>
      <div class="mr-inline" style="margin-bottom: 12px">
        <el-checkbox v-model="includeFiles">导出时包含文件型响应</el-checkbox>
        <el-button type="primary" @click="exportAll">导出全部场景</el-button>
      </div>
      <div class="mr-inline">
        <el-radio-group v-model="importMode">
          <el-radio value="merge">合并到当前数据</el-radio>
          <el-radio value="replace">覆盖全部场景</el-radio>
        </el-radio-group>
        <input type="file" accept="application/json,.json" @change="onImportFile" />
      </div>
      <div class="mr-help" style="margin-top: 12px">
        导出文件包含版本号、场景与规则；勾选“包含文件型响应”会把文件以 Base64 内嵌。
        合并导入时会为冲突的场景/规则生成新 ID，不会覆盖现有规则。
      </div>
    </div>

    <div class="mr-card">
      <div class="mr-section-title" style="margin-top: 0">存储与重置</div>
      <p class="mr-muted">版本 {{ version }} · 存储占用：{{ storageUsage }}</p>
      <el-button type="danger" plain @click="resetAll">清除全部数据</el-button>
    </div>
  </div>
</template>
