import { ensureState, loadState } from '../shared/storage'
import type { PersistedState } from '../shared/types'
import { registerCdpListeners, syncCdpMode } from './cdp'
import { registerMessageRouter } from './router'
import { syncContentScripts } from './contentScripts'

registerCdpListeners()
registerMessageRouter()

function updateBadge(state: PersistedState): void {
  const on = state.settings.globalEnabled
  void chrome.action.setBadgeText({ text: on ? 'ON' : '' })
  void chrome.action.setBadgeBackgroundColor({ color: on ? '#4b6ef0' : '#9aa0aa' })
  void chrome.action.setTitle({
    title: on ? 'MockRoute：已启用' : 'MockRoute：已暂停'
  })
}

async function refresh(): Promise<void> {
  try {
    const state = await ensureState()
    updateBadge(state)
    await syncContentScripts(state)
    if (state.settings.globalEnabled && state.settings.interception.mode === 'cdp') {
      await syncCdpMode()
    }
  } catch (error) {
    console.warn('[MockRoute] background init failed', error)
  }
}

void refresh()

chrome.runtime.onInstalled.addListener(() => {
  void refresh()
})

chrome.runtime.onStartup.addListener(() => {
  void refresh()
})

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.mockupState) return
  const next = changes.mockupState.newValue as PersistedState | undefined
  if (next) updateBadge(next)
  void ensureState().then((state) => syncContentScripts(state)).catch(() => undefined)
})

chrome.tabs.onActivated.addListener(() => {
  void loadState().then((state) => {
    if (state) updateBadge(state)
  })
})
