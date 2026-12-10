import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import {
  STORAGE_KEY,
  createDefaultState,
  createProfile,
  newId,
  normalizeState
} from '@/shared/defaults'
import { ensureState, saveState } from '@/shared/storage'
import { normalizeDomainPatterns } from '@/shared/domains'
import type {
  CustomFunction,
  HostMapping,
  MockRule,
  PersistedState,
  Profile,
  Settings
} from '@/shared/types'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export const useConfigStore = defineStore('config', () => {
  const state = ref<PersistedState>(createDefaultState())
  const loaded = ref(false)
  let listening = false
  let lastSaved = ''

  const activeProfile = computed<Profile | null>(() => {
    return (
      state.value.profiles.find((p) => p.id === state.value.settings.activeProfileId) ??
      state.value.profiles[0] ??
      null
    )
  })

  function applyTheme(): void {
    const theme = state.value.settings.theme
    const dark =
      theme === 'dark' ||
      (theme === 'system' &&
        typeof matchMedia !== 'undefined' &&
        matchMedia('(prefers-color-scheme: dark)').matches)
    document.documentElement.classList.toggle('dark', dark)
  }

  watch(() => state.value.settings.theme, applyTheme)

  async function persist(): Promise<void> {
    state.value.schemaVersion = 1
    if (!state.value.settings.activeProfileId && state.value.profiles[0]) {
      state.value.settings.activeProfileId = state.value.profiles[0].id
    }
    const plain = clone(state.value)
    lastSaved = JSON.stringify(plain)
    await saveState(plain)
  }

  async function init(): Promise<void> {
    const loadedState = await ensureState()
    state.value = loadedState
    applyTheme()
    loaded.value = true

    if (!listening) {
      listening = true
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes[STORAGE_KEY]) return
        const raw = changes[STORAGE_KEY].newValue
        if (!raw) return
        const normalized = normalizeState(raw)
        const serialized = JSON.stringify(normalized)
        if (serialized === lastSaved) return
        state.value = normalized
        applyTheme()
      })
    }
  }

  function touch(profile: Profile | null = activeProfile.value): void {
    if (profile) profile.updatedAt = Date.now()
  }

  async function setGlobalEnabled(enabled: boolean): Promise<void> {
    state.value.settings.globalEnabled = enabled
    await persist()
  }

  async function setActiveProfile(id: string): Promise<void> {
    state.value.settings.activeProfileId = id
    await persist()
  }

  async function addProfile(name: string): Promise<Profile> {
    const profile = createProfile(name || '新场景')
    state.value.profiles.push(profile)
    state.value.settings.activeProfileId = profile.id
    await persist()
    return profile
  }

  async function renameProfile(id: string, name: string): Promise<void> {
    const profile = state.value.profiles.find((p) => p.id === id)
    if (!profile) return
    profile.name = name || profile.name
    touch(profile)
    await persist()
  }

  async function duplicateProfile(id: string): Promise<void> {
    const profile = state.value.profiles.find((p) => p.id === id)
    if (!profile) return
    const copy: Profile = clone(profile)
    copy.id = newId('profile-')
    copy.name = `${profile.name} 副本`
    copy.createdAt = Date.now()
    copy.updatedAt = Date.now()
    copy.rules = copy.rules.map((rule) => ({ ...rule, id: newId('rule-') }))
    copy.hostMappings = copy.hostMappings.map((mapping) => ({ ...mapping, id: newId('host-') }))
    copy.functions = (copy.functions ?? []).map((fn) => ({ ...fn, id: newId('fn-') }))
    state.value.profiles.push(copy)
    await persist()
  }

  async function deleteProfile(id: string): Promise<boolean> {
    if (state.value.profiles.length <= 1) return false
    const index = state.value.profiles.findIndex((p) => p.id === id)
    if (index < 0) return false
    state.value.profiles.splice(index, 1)
    if (state.value.settings.activeProfileId === id) {
      state.value.settings.activeProfileId = state.value.profiles[0]?.id ?? null
    }
    await persist()
    return true
  }

  async function updateProfileMeta(id: string, patch: Partial<Pick<Profile, 'name' | 'description'>>): Promise<void> {
    const profile = state.value.profiles.find((p) => p.id === id)
    if (!profile) return
    Object.assign(profile, patch)
    touch(profile)
    await persist()
  }

  async function addFunction(fn: CustomFunction): Promise<void> {
    const profile = activeProfile.value
    if (!profile) return
    if (!profile.functions) profile.functions = []
    profile.functions.push(fn)
    touch(profile)
    await persist()
  }

  async function updateFunction(fn: CustomFunction): Promise<void> {
    const profile = activeProfile.value
    if (!profile) return
    const index = (profile.functions ?? []).findIndex((item) => item.id === fn.id)
    if (index < 0) return
    profile.functions[index] = fn
    touch(profile)
    await persist()
  }

  async function deleteFunction(id: string): Promise<void> {
    const profile = activeProfile.value
    if (!profile) return
    profile.functions = (profile.functions ?? []).filter((fn) => fn.id !== id)
    touch(profile)
    await persist()
  }

  async function setProfileDomains(profileId: string, domains: string[]): Promise<void> {
    const profile = state.value.profiles.find((p) => p.id === profileId)
    if (!profile) return
    profile.domains = normalizeDomainPatterns(domains)
    touch(profile)
    await persist()
  }

  async function addRule(rule: MockRule): Promise<void> {
    const profile = activeProfile.value
    if (!profile) return
    // 存储按插入顺序追加；查询（列表展示与匹配）时统一倒序。
    profile.rules.push(rule)
    touch(profile)
    await persist()
  }

  async function updateRule(rule: MockRule): Promise<void> {
    const profile = activeProfile.value
    if (!profile) return
    const index = profile.rules.findIndex((r) => r.id === rule.id)
    if (index < 0) return
    profile.rules[index] = rule
    touch(profile)
    await persist()
  }

  async function deleteRule(id: string): Promise<void> {
    const profile = activeProfile.value
    if (!profile) return
    profile.rules = profile.rules.filter((r) => r.id !== id)
    touch(profile)
    await persist()
  }

  async function duplicateRule(id: string): Promise<void> {
    const profile = activeProfile.value
    if (!profile) return
    const source = profile.rules.find((r) => r.id === id)
    if (!source) return
    const copy: MockRule = clone(source)
    copy.id = newId('rule-')
    copy.name = `${source.name} 副本`
    profile.rules.push(copy)
    touch(profile)
    await persist()
  }

  async function moveRule(id: string, delta: number): Promise<void> {
    const profile = activeProfile.value
    if (!profile) return
    const index = profile.rules.findIndex((r) => r.id === id)
    const next = index + delta
    if (index < 0 || next < 0 || next >= profile.rules.length) return
    const [rule] = profile.rules.splice(index, 1)
    profile.rules.splice(next, 0, rule)
    touch(profile)
    await persist()
  }

  async function addHostMapping(mapping: HostMapping): Promise<void> {
    const profile = activeProfile.value
    if (!profile) return
    profile.hostMappings.push(mapping)
    touch(profile)
    await persist()
  }

  async function updateHostMapping(mapping: HostMapping): Promise<void> {
    const profile = activeProfile.value
    if (!profile) return
    const index = profile.hostMappings.findIndex((m) => m.id === mapping.id)
    if (index < 0) return
    profile.hostMappings[index] = mapping
    touch(profile)
    await persist()
  }

  async function deleteHostMapping(id: string): Promise<void> {
    const profile = activeProfile.value
    if (!profile) return
    profile.hostMappings = profile.hostMappings.filter((m) => m.id !== id)
    touch(profile)
    await persist()
  }

  async function updateSettings(patch: Partial<Settings>): Promise<void> {
    state.value.settings = { ...state.value.settings, ...patch }
    await persist()
  }

  async function updateInterception(patch: Partial<Settings['interception']>): Promise<void> {
    state.value.settings.interception = { ...state.value.settings.interception, ...patch }
    await persist()
    try {
      await chrome.runtime.sendMessage({ type: 'cdp:sync' })
    } catch {
      // ignore
    }
  }

  async function importProfiles(profiles: Profile[], mode: 'replace' | 'merge'): Promise<void> {
    const imported: Profile[] = []
    for (const source of profiles) {
      if (!source || typeof source !== 'object' || typeof source.id !== 'string') continue
      const base = createDefaultState()
      base.profiles = [clone(source)]
      imported.push(normalizeState(base).profiles[0])
    }
    if (imported.length === 0) throw new Error('导入文件中没有有效的场景')

    if (mode === 'replace') {
      state.value.profiles = imported
      state.value.settings.activeProfileId = imported[0]?.id ?? null
    } else {
      for (const profile of imported) {
        profile.id = newId('profile-')
        profile.rules = profile.rules.map((rule) => ({ ...rule, id: newId('rule-') }))
        profile.hostMappings = profile.hostMappings.map((mapping) => ({
          ...mapping,
          id: newId('host-')
        }))
        profile.functions = (profile.functions ?? []).map((fn) => ({ ...fn, id: newId('fn-') }))
        state.value.profiles.push(profile)
      }
    }
    await persist()
  }

  async function resetAll(): Promise<void> {
    state.value = createDefaultState()
    await persist()
    applyTheme()
  }

  return {
    state,
    loaded,
    activeProfile,
    init,
    persist,
    setGlobalEnabled,
    setActiveProfile,
    addProfile,
    renameProfile,
    duplicateProfile,
    deleteProfile,
    updateProfileMeta,
    setProfileDomains,
    addFunction,
    updateFunction,
    deleteFunction,
    addRule,
    updateRule,
    deleteRule,
    duplicateRule,
    moveRule,
    addHostMapping,
    updateHostMapping,
    deleteHostMapping,
    updateSettings,
    updateInterception,
    importProfiles,
    resetAll
  }
})
