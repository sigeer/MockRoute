<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { STORAGE_KEY, normalizeState } from '@/shared/defaults'
import { profileIndexForHost } from '@/shared/domains'
import type { PersistedState } from '@/shared/types'

const state = ref<PersistedState | null>(null)
const loading = ref(true)
const hostReady = ref(false)
const currentHost = ref('')

const enabled = computed(() => state.value?.settings.globalEnabled ?? false)
const mode = computed(() => state.value?.settings.interception.mode ?? 'page')
const profiles = computed(() => state.value?.profiles ?? [])
const ready = computed(() => !loading.value && hostReady.value)
const effectiveProfile = computed(() => {
  if (!currentHost.value) return null
  const index = profileIndexForHost(profiles.value, currentHost.value)
  return index >= 0 ? profiles.value[index] : null
})
const effectiveName = computed(() => {
  if (!ready.value) return '读取中…'
  return effectiveProfile.value?.name ?? '未匹配任何场景'
})
const ruleCount = computed(() => effectiveProfile.value?.rules.length ?? 0)
const statusText = computed(() => {
  if (!ready.value) return '读取中…'
  if (!enabled.value) return '已暂停'
  if (!effectiveProfile.value) return '本页不拦截'
  return '拦截中'
})
const statusWarn = computed(
  () => ready.value && (!enabled.value || !effectiveProfile.value)
)

async function load(): Promise<void> {
  const result = await chrome.storage.local.get(STORAGE_KEY)
  const raw = result[STORAGE_KEY]
  state.value = raw ? normalizeState(raw) : null
  loading.value = false
}

async function save(): Promise<void> {
  if (!state.value) return
  state.value.schemaVersion = 1
  await chrome.storage.local.set({ [STORAGE_KEY]: JSON.parse(JSON.stringify(state.value)) })
}

async function toggleEnabled(): Promise<void> {
  if (!state.value) return
  state.value.settings.globalEnabled = !state.value.settings.globalEnabled
  await save()
}

async function openRules(): Promise<void> {
  if (state.value && effectiveProfile.value) {
    if (state.value.settings.activeProfileId !== effectiveProfile.value.id) {
      state.value.settings.activeProfileId = effectiveProfile.value.id
      await save()
    }
    void chrome.tabs.create({ url: chrome.runtime.getURL('options/index.html#/rules') })
  } else {
    void chrome.tabs.create({ url: chrome.runtime.getURL('options/index.html#/profiles') })
  }
  window.close()
}

function openSettings(): void {
  void chrome.runtime.openOptionsPage()
  window.close()
}

onMounted(() => {
  void load()
  void chrome.tabs
    .query({ active: true, currentWindow: true })
    .then(([tab]) => {
      if (!tab?.url) return
      try {
        currentHost.value = new URL(tab.url).hostname
      } catch {
        currentHost.value = ''
      }
    })
    .catch(() => undefined)
    .finally(() => {
      hostReady.value = true
    })
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[STORAGE_KEY]) void load()
  })
})
</script>

<template>
  <div class="mp-wrap">
    <div class="mp-head">
      <div>
        <div class="mp-title">MockRoute</div>
        <div class="mp-sub">接口模拟与转发</div>
      </div>
      <button
        class="mp-switch"
        :class="{ on: enabled }"
        :title="enabled ? '暂停全部拦截' : '启用拦截'"
        @click="toggleEnabled"
      />
    </div>

    <div class="mp-card">
      <div class="mp-label">本页生效场景</div>
      <div class="mp-profile-name">{{ effectiveName }}</div>
      <div class="mp-row">
        <span v-if="effectiveProfile">{{ ruleCount }} 条规则</span>
        <span v-else-if="ready">当前页面不会注入或拦截</span>
        <span v-else>—</span>
        <span class="mp-chip" :class="{ warn: mode === 'cdp' }">
          {{ mode === 'cdp' ? 'CDP 全量' : '页面注入' }}
        </span>
      </div>
      <div class="mp-row">
        <span>状态</span>
        <span class="mp-chip" :class="{ warn: statusWarn }">{{ statusText }}</span>
      </div>
    </div>

    <div class="mp-actions">
      <button class="mp-btn primary" @click="openRules">
        {{ effectiveProfile ? '管理本页规则' : '配置生效域名' }}
      </button>
      <button class="mp-btn" @click="openSettings">设置</button>
    </div>

    <div class="mp-foot">
      提示：页面注入模式覆盖 fetch / XMLHttpRequest；需要拦截图片、iframe 或页面导航时，请在设置中开启 CDP 全量拦截。
    </div>
  </div>
</template>
