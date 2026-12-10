import { STORAGE_KEY, normalizeState } from '../shared/defaults'
import { profileIndexForHost } from '../shared/domains'
import type { BgRequest, BgResponse, PortFromPage, PortToPage, RuleSnapshot } from '../shared/messages'
import type { PersistedState } from '../shared/types'

let port: MessagePort | null = null
let cdpActive = false
let connectAttempts = 0

async function readState(): Promise<PersistedState | null> {
  try {
    const result = await chrome.storage.local.get(STORAGE_KEY)
    const raw = result[STORAGE_KEY]
    return raw ? normalizeState(raw) : null
  } catch {
    return null
  }
}

async function buildSnapshot(): Promise<RuleSnapshot> {
  const state = await readState()
  const disabled: RuleSnapshot = {
    enabled: false,
    rules: [],
    hostMappings: [],
    functions: [],
    cdpActive,
    forwardTimeoutMs: 30000,
    maxBodyBytes: 5 * 1024 * 1024
  }
  if (!state || !state.settings.globalEnabled) return disabled

  // 场景按页面域名自动匹配；没有场景匹配的页面不启用拦截。
  const profileIndex = profileIndexForHost(state.profiles, location.hostname)
  if (profileIndex < 0) return disabled
  const profile = state.profiles[profileIndex]
  if (!profile) return disabled

  return {
    enabled: true,
    rules: profile.rules,
    hostMappings: profile.hostMappings,
    functions: profile.functions ?? [],
    cdpActive,
    forwardTimeoutMs: state.settings.forwardTimeoutMs,
    maxBodyBytes: state.settings.maxBodyBytes
  }
}

async function sendSnapshot(): Promise<void> {
  if (!port) return
  const snapshot = await buildSnapshot()
  const message: PortToPage = { type: 'snapshot', snapshot }
  try {
    port.postMessage(message)
  } catch {
    port = null
  }
}

async function sendToBackground(message: BgRequest): Promise<BgResponse> {
  try {
    const response = (await chrome.runtime.sendMessage(message)) as BgResponse | undefined
    return response ?? { ok: false, error: 'no response from background' }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

function handlePortMessage(message: PortFromPage): void {
  if (!message || typeof message !== 'object') return

  if (message.type === 'log') {
    void chrome.runtime
      .sendMessage({ type: 'log', entry: message.entry })
      .catch(() => undefined)
    return
  }

  if (message.type === 'forward') {
    void sendToBackground({ type: 'forward', payload: message.payload }).then((result) => {
      if (!port) return
      if (result.ok) {
        port.postMessage({
          type: 'forward-result',
          id: message.id,
          response: result.data as never
        } satisfies PortToPage)
      } else {
        port.postMessage({
          type: 'forward-result',
          id: message.id,
          error: result.error
        } satisfies PortToPage)
      }
    })
    return
  }

  if (message.type === 'file') {
    void sendToBackground({ type: 'file:get', fileId: message.fileId }).then((result) => {
      if (!port) return
      if (result.ok) {
        port.postMessage({
          type: 'file-result',
          id: message.id,
          file: (result.data ?? undefined) as never
        } satisfies PortToPage)
      } else {
        port.postMessage({
          type: 'file-result',
          id: message.id,
          error: result.error
        } satisfies PortToPage)
      }
    })
  }
}

function adoptPort(next: MessagePort): void {
  port = next
  next.onmessage = (event: MessageEvent<PortFromPage>) => handlePortMessage(event.data)
  next.start()
  void sendSnapshot()
}

function connect(): void {
  if (port) return
  if (connectAttempts++ > 60) return

  const channel = new MessageChannel()
  let acknowledged = false
  const timer = setTimeout(() => {
    if (!acknowledged) {
      channel.port1.close()
      setTimeout(connect, 100)
    }
  }, 300)

  channel.port1.onmessage = (event: MessageEvent<PortFromPage>) => {
    if (event.data?.type === 'ready') {
      acknowledged = true
      clearTimeout(timer)
      adoptPort(channel.port1)
    }
  }
  channel.port1.start()
  window.postMessage({ __mockupInit__: true }, '*', [channel.port2])
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[STORAGE_KEY]) void sendSnapshot()
})

chrome.runtime.onMessage.addListener((message: { type?: string; attached?: boolean }) => {
  if (message && message.type === 'mockup:cdp-state') {
    cdpActive = !!message.attached
    void sendSnapshot()
  }
  return false
})

void sendToBackground({ type: 'cdp:tab-state' }).then((result) => {
  if (result.ok && result.data && 'attached' in result.data) {
    cdpActive = !!result.data.attached
    void sendSnapshot()
  }
})

connect()
