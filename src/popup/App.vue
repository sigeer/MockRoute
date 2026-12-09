<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { STORAGE_KEY, normalizeState } from '@/shared/defaults'
import type { PersistedState } from '@/shared/types'

const state = ref<PersistedState | null>(null)
const loading = ref(true)

const enabled = computed(() => state.value?.settings.globalEnabled ?? false)
const mode = computed(() => state.value?.settings.interception.mode ?? 'page')
const profiles = computed(() => state.value?.profiles ?? [])
const activeProfileId = computed(() => state.value?.settings.activeProfileId ?? '')
const activeProfileName = computed(
  () => profiles.value.find((profile) => profile.id === activeProfileId.value)?.name ?? '无'
)
const ruleCount = computed(
  () => profiles.value.find((profile) => profile.id === activeProfileId.value)?.rules.length ?? 0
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

async function changeProfile(event: Event): Promise<void> {
  if (!state.value) return
  state.value.settings.activeProfileId = (event.target as HTMLSelectElement).value
  await save()
}

function openRules(): void {
  void chrome.tabs.create({ url: chrome.runtime.getURL('options/index.html#/rules') })
  window.close()
}

function openSettings(): void {
  void chrome.runtime.openOptionsPage()
  window.close()
}

onMounted(() => {
  void load()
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
      <div class="mp-label">当前场景</div>
      <select class="mp-select" :value="activeProfileId" :disabled="loading" @change="changeProfile">
        <option v-for="profile in profiles" :key="profile.id" :value="profile.id">
          {{ profile.name }}
        </option>
      </select>
      <div class="mp-row">
        <span>{{ activeProfileName }} · {{ ruleCount }} 条规则</span>
        <span class="mp-chip" :class="{ warn: mode === 'cdp' }">
          {{ mode === 'cdp' ? 'CDP 全量' : '页面注入' }}
        </span>
      </div>
      <div class="mp-row">
        <span>状态</span>
        <span class="mp-chip" :class="{ warn: !enabled }">{{ enabled ? '拦截中' : '已暂停' }}</span>
      </div>
    </div>

    <div class="mp-actions">
      <button class="mp-btn primary" @click="openRules">管理规则</button>
      <button class="mp-btn" @click="openSettings">设置</button>
    </div>

    <div class="mp-foot">
      提示：页面注入模式覆盖 fetch / XMLHttpRequest；需要拦截图片、iframe 或页面导航时，请在设置中开启 CDP 全量拦截。
    </div>
  </div>
</template>
