import type { BgRequest, BgResponse, ForwardRequest } from '../shared/messages'
import { deleteFile, getFileBase64 } from '../shared/files'
import type { RequestLogEntry } from '../shared/types'
import { forwardRequest } from './forwarder'
import { attachedTabIds, isTabAttached, syncCdpMode } from './cdp'
import { clearRequestLogs, getRequestLogs, pushRequestLog } from './requestLog'

function isForwardRequest(value: unknown): value is ForwardRequest {
  if (!value || typeof value !== 'object') return false
  const req = value as ForwardRequest
  return typeof req.url === 'string' && typeof req.method === 'string'
}

function isLogEntry(value: unknown): value is RequestLogEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as RequestLogEntry
  return (
    typeof entry.url === 'string' &&
    typeof entry.method === 'string' &&
    typeof entry.action === 'string' &&
    typeof entry.status === 'number'
  )
}

async function handle(message: BgRequest, sender: chrome.runtime.MessageSender): Promise<BgResponse> {
  switch (message.type) {
    case 'forward': {
      if (!isForwardRequest(message.payload)) {
        return { ok: false, error: 'invalid forward payload' }
      }
      const forwarded = await forwardRequest(message.payload)
      return { ok: true, data: forwarded }
    }
    case 'file:get': {
      return { ok: true, data: await getFileBase64(message.fileId) }
    }
    case 'file:delete': {
      await deleteFile(message.fileId)
      return { ok: true, data: null }
    }
    case 'cdp:sync': {
      await syncCdpMode()
      return { ok: true, data: { attachedTabs: attachedTabIds() } }
    }
    case 'cdp:status': {
      return { ok: true, data: { attachedTabs: attachedTabIds() } }
    }
    case 'cdp:tab-state': {
      const tabId = sender.tab?.id
      return { ok: true, data: { attached: tabId != null && isTabAttached(tabId) } }
    }
    case 'log': {
      if (isLogEntry(message.entry)) pushRequestLog(sender.tab?.id, message.entry)
      return { ok: true, data: null }
    }
    case 'devtools:init': {
      if (typeof message.tabId !== 'number') {
        return { ok: false, error: 'invalid tab id' }
      }
      return { ok: true, data: { entries: await getRequestLogs(message.tabId) } }
    }
    case 'devtools:clear': {
      if (typeof message.tabId !== 'number') {
        return { ok: false, error: 'invalid tab id' }
      }
      clearRequestLogs(message.tabId)
      return { ok: true, data: null }
    }
    default:
      return { ok: false, error: 'unknown message type' }
  }
}

export function registerMessageRouter(): void {
  chrome.runtime.onMessage.addListener((message: BgRequest, sender, sendResponse) => {
    if (!message || typeof message !== 'object' || !('type' in message)) return false
    if (sender.id !== chrome.runtime.id) {
      sendResponse({ ok: false, error: 'unauthorized sender' } satisfies BgResponse)
      return false
    }
    handle(message, sender)
      .then(sendResponse)
      .catch((error: unknown) => {
        sendResponse({
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        } satisfies BgResponse)
      })
    return true
  })
}
