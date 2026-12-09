import type { RequestLogEntry } from '../shared/types'

const MAX_ENTRIES = 200
const memory = new Map<number, RequestLogEntry[]>()

function storageKey(tabId: number): string {
  return `mockupLogs:${tabId}`
}

function persist(tabId: number, entries: RequestLogEntry[]): void {
  try {
    void chrome.storage.session
      .set({ [storageKey(tabId)]: entries })
      .catch(() => undefined)
  } catch {
    // session storage 不可用时仅保留内存记录
  }
}

export function pushRequestLog(tabId: number | undefined, entry: RequestLogEntry): void {
  if (tabId == null) return
  entry.tabId = tabId
  const entries = memory.get(tabId) ?? []
  entries.push(entry)
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES)
  memory.set(tabId, entries)
  persist(tabId, entries)
  try {
    void chrome.runtime
      .sendMessage({ type: 'mockup:devtools:event', tabId, entry })
      .catch(() => undefined)
  } catch {
    // 没有 DevTools 面板监听属于正常情况
  }
}

export async function getRequestLogs(tabId: number): Promise<RequestLogEntry[]> {
  const cached = memory.get(tabId)
  if (cached) return cached
  try {
    const key = storageKey(tabId)
    const result = await chrome.storage.session.get(key)
    const stored = result[key] as RequestLogEntry[] | undefined
    if (Array.isArray(stored)) {
      memory.set(tabId, stored)
      return stored
    }
  } catch {
    // ignore
  }
  return []
}

export function clearRequestLogs(tabId: number): void {
  memory.delete(tabId)
  try {
    void chrome.storage.session.remove(storageKey(tabId)).catch(() => undefined)
  } catch {
    // ignore
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  memory.delete(tabId)
  try {
    void chrome.storage.session.remove(storageKey(tabId)).catch(() => undefined)
  } catch {
    // ignore
  }
})
