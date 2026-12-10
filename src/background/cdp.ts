import { base64ToBytes, bytesToBase64 } from '../shared/base64'
import { getFileBase64 } from '../shared/files'
import { createLogEntry, previewBytes } from '../shared/log'
import { matchHostMapping, matchRequest } from '../shared/matcher'
import { profileIndexForHost } from '../shared/domains'
import type {
  HeaderEntry,
  HostMapping,
  MockResponse,
  MockRule,
  PersistedState,
  Profile,
  RequestLogAction,
  RuleAction
} from '../shared/types'
import { contentTypeForBodyType } from '../shared/mime'
import { evaluateBodyContent, evaluateTemplate, type TemplateContext } from '../shared/template'
import { buildTemplateRequest } from '../shared/request'
import { ensureState } from '../shared/storage'
import type { ForwardRequest } from '../shared/messages'
import { forwardRequest } from './forwarder'
import { pushRequestLog } from './requestLog'
import { joinBaseRest, resolveForwardTarget } from '../shared/url'

interface PausedRequest {
  requestId: string
  request: {
    url: string
    method: string
    headers?: Record<string, string>
    postData?: string
    hasPostData?: boolean
    postDataEntries?: Array<{ bytes?: string }>
  }
  resourceType?: string
}

const attachedTabs = new Set<number>()
let initialized = false
let debuggerBound = false

function hasDebuggerApi(): boolean {
  return typeof chrome.debugger !== 'undefined'
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function lowerHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers || {})) out[key.toLowerCase()] = value
  return out
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

// CDP 的 postData 是普通字符串；二进制/多段请求体应优先使用 postDataEntries 的 base64 原始字节，
// 否则 multipart 中的文件内容会在字符串转换时损坏。
function requestBodyBytes(request: PausedRequest['request']): Uint8Array | undefined {
  const entries = request.postDataEntries
  if (entries?.length) {
    const chunks = entries
      .map((entry) => (entry.bytes ? base64ToBytes(entry.bytes) : new Uint8Array()))
      .filter((chunk) => chunk.length > 0)
    if (chunks.length > 0) return concatBytes(chunks)
  }
  if (request.postData) return new TextEncoder().encode(request.postData)
  return undefined
}

function requestBodyBase64(request: PausedRequest['request']): string | undefined {
  const bytes = requestBodyBytes(request)
  return bytes && bytes.length > 0 ? bytesToBase64(bytes) : undefined
}

function requestBodyText(request: PausedRequest['request']): string | undefined {
  if (request.postData) return request.postData.slice(0, 1_000_000)
  const bytes = requestBodyBytes(request)
  return bytes ? new TextDecoder().decode(bytes.subarray(0, 1_000_000)) : undefined
}

function hostnameOf(url: string | undefined): string {
  if (!url) return ''
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

function isEligibleUrl(url: string | undefined, state: PersistedState): boolean {
  if (!url || !/^https?:\/\//i.test(url)) return false
  const exclude = state.settings.interception.cdpExcludePatterns
  if (exclude.some((pattern) => wildcardMatch(pattern, url))) return false
  return profileIndexForHost(state.profiles, hostnameOf(url)) >= 0
}

function wildcardMatch(pattern: string, value: string): boolean {
  try {
    const source = pattern
      .split('*')
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')
    return new RegExp(`^${source}$`, 'i').test(value)
  } catch {
    return false
  }
}

async function hasDebuggerPermission(): Promise<boolean> {
  try {
    return await chrome.permissions.contains({ permissions: ['debugger'] })
  } catch {
    return false
  }
}

function notifyTab(tabId: number, state: boolean, attempt = 0): void {
  chrome.tabs
    .sendMessage(tabId, { type: 'mockup:cdp-state', attached: state })
    .catch(() => {
      if (attempt < 5) setTimeout(() => notifyTab(tabId, state, attempt + 1), 300)
    })
}

async function enableFetch(tabId: number): Promise<void> {
  if (!hasDebuggerApi()) throw new Error('debugger permission unavailable')
  await chrome.debugger.sendCommand(
    { tabId },
    'Fetch.enable',
    {
      patterns: [
        { urlPattern: 'http://*/*', requestStage: 'Request' },
        { urlPattern: 'https://*/*', requestStage: 'Request' }
      ]
    } as never
  )
}

export async function attachTab(tabId: number): Promise<void> {
  if (attachedTabs.has(tabId)) {
    return
  }
  const state = await ensureState()
  if (state.settings.interception.mode !== 'cdp') return
  if (!(await hasDebuggerPermission())) return
  if (!hasDebuggerApi()) return
  bindDebuggerListeners()

  let tab: chrome.tabs.Tab
  try {
    tab = await chrome.tabs.get(tabId)
  } catch {
    return
  }
  if (!isEligibleUrl(tab.url, state)) return

  try {
    try {
      await chrome.debugger.attach({ tabId }, '1.3')
    } catch {
      // 可能本扩展已经附加（Service Worker 重启后），或目标被其他调试器占用。
      // 下面通过启用 Fetch 判断当前会话是否可由本扩展使用。
    }
    await enableFetch(tabId)
    attachedTabs.add(tabId)
    notifyTab(tabId, true)
  } catch (error) {
    console.warn('[MockRoute] CDP attach failed', tabId, error)
    attachedTabs.delete(tabId)
    notifyTab(tabId, false)
  }
}

export async function detachTab(tabId: number): Promise<void> {
  attachedTabs.delete(tabId)
  if (hasDebuggerApi()) {
    try {
      await chrome.debugger.detach({ tabId })
    } catch {
      // 未附加或已分离
    }
  }
  notifyTab(tabId, false)
}

export async function detachAll(): Promise<void> {
  const tabs = Array.from(attachedTabs)
  attachedTabs.clear()
  for (const tabId of tabs) {
    if (hasDebuggerApi()) {
      try {
        await chrome.debugger.detach({ tabId })
      } catch {
        // ignore
      }
    }
    notifyTab(tabId, false)
  }
}

export async function syncCdpMode(): Promise<void> {
  const state = await ensureState()
  const wanted = state.settings.globalEnabled && state.settings.interception.mode === 'cdp'
  if (!wanted || !(await hasDebuggerPermission())) {
    await detachAll()
    return
  }

  const tabs = await chrome.tabs.query({})
  for (const tab of tabs) {
    if (tab.id == null) continue
    const eligible = isEligibleUrl(tab.url, state)
    if (eligible) {
      await attachTab(tab.id)
    } else if (attachedTabs.has(tab.id)) {
      await detachTab(tab.id)
    }
  }
}

export function isTabAttached(tabId: number): boolean {
  return attachedTabs.has(tabId)
}

export function attachedTabIds(): number[] {
  return Array.from(attachedTabs)
}

function computeDelay(response: MockResponse): number {
  if (response.delay.mode === 'fixed') return Math.max(0, Math.min(60000, response.delay.fixedMs))
  if (response.delay.mode === 'range') {
    const min = Math.max(0, Math.min(response.delay.minMs, response.delay.maxMs))
    const max = Math.max(min, response.delay.maxMs)
    return Math.round(min + Math.random() * (max - min))
  }
  return 0
}

function logCdpRequest(params: {
  tabId: number
  started: number
  url: string
  method: string
  rule: MockRule | null
  action: RequestLogAction
  status: number
  statusText?: string
  headers: Array<{ name: string; value: string }>
  body: Uint8Array
  target?: string
  error?: string
}): void {
  const contentType =
    params.headers.find((header) => header.name.toLowerCase() === 'content-type')?.value || ''
  pushRequestLog(
    params.tabId,
    createLogEntry({
      url: params.url,
      method: params.method,
      action: params.action,
      status: params.status,
      statusText: params.statusText,
      durationMs: Math.round(performance.now() - params.started),
      source: 'cdp',
      ruleId: params.rule?.id,
      ruleName: params.rule?.name,
      target: params.target,
      headers: params.headers,
      ...previewBytes(params.body, contentType),
      error: params.error
    })
  )
}

function corsHeaders(origin: string | undefined): Array<{ name: string; value: string }> {
  if (origin) {
    return [
      { name: 'access-control-allow-origin', value: origin },
      { name: 'access-control-allow-credentials', value: 'true' },
      { name: 'vary', value: 'Origin' }
    ]
  }
  return [{ name: 'access-control-allow-origin', value: '*' }]
}

function toHeaderList(
  entries: HeaderEntry[],
  origin: string | undefined,
  autoCors: boolean
): Array<{ name: string; value: string }> {
  const result: Array<{ name: string; value: string }> = []
  for (const entry of entries) {
    if (!entry.enabled || !entry.name) continue
    const lower = entry.name.toLowerCase()
    if (['content-length', 'content-encoding', 'transfer-encoding', 'connection'].includes(lower)) {
      continue
    }
    result.push({ name: entry.name, value: entry.value })
  }
  if (autoCors) {
    for (const header of corsHeaders(origin)) {
      if (!result.some((h) => h.name.toLowerCase() === header.name)) result.push(header)
    }
  }
  return result
}

async function command(tabId: number, method: string, params: unknown): Promise<void> {
  if (!hasDebuggerApi()) return
  try {
    await chrome.debugger.sendCommand({ tabId }, method, params as never)
  } catch (error) {
    console.warn('[MockRoute] CDP command failed', method, error)
  }
}

async function handlePaused(tabId: number, params: PausedRequest): Promise<void> {
  const started = performance.now()
  const requestId = params.requestId
  const request = params.request
  const method = (request.method || 'GET').toUpperCase()
  const headers = lowerHeaders(request.headers)
  const origin = headers['origin']
  let settled = false

  const continueRequest = () => {
    if (settled) return
    settled = true
    void command(tabId, 'Fetch.continueRequest', { requestId })
  }

  const fulfill = async (responseCode: number, responseHeaders: Array<{ name: string; value: string }>, body: Uint8Array, responsePhrase?: string) => {
    if (settled) return
    settled = true
    await command(tabId, 'Fetch.fulfillRequest', {
      requestId,
      responseCode,
      responsePhrase,
      responseHeaders,
      body: body.length ? bytesToBase64(body) : undefined
    })
  }

  const fail = (errorReason: string) => {
    if (settled) return
    settled = true
    void command(tabId, 'Fetch.failRequest', { requestId, errorReason })
  }

  try {
    const state = await ensureState()
    if (!state.settings.globalEnabled || state.settings.interception.mode !== 'cdp') {
      return continueRequest()
    }
    // 按标签页页面的域名选择场景；没有场景匹配则不拦截。
    let tab: chrome.tabs.Tab | null = null
    try {
      tab = await chrome.tabs.get(tabId)
    } catch {
      return continueRequest()
    }
    const profileIndex = profileIndexForHost(state.profiles, hostnameOf(tab?.url))
    const profile = profileIndex >= 0 ? state.profiles[profileIndex] : undefined
    if (!profile) return continueRequest()

    // CORS 预检：若“预期方法 + URL”能命中规则，直接放行预检
    if (method === 'OPTIONS' && headers['access-control-request-method']) {
      const intendedMethod = headers['access-control-request-method'].toUpperCase()
      const intendedMapping = matchHostMapping(request.url, profile.hostMappings)
      const intendedRule = matchRequest(request.url, intendedMethod, profile.rules, intendedMapping)
      if (intendedRule) {
        const requestHeaders = headers['access-control-request-headers'] || ''
        const preflightHeaders = corsHeaders(origin)
        preflightHeaders.push(
          { name: 'access-control-allow-methods', value: headers['access-control-request-method'] },
          {
            name: 'access-control-allow-headers',
            value: requestHeaders || 'Content-Type, Authorization'
          },
          { name: 'access-control-max-age', value: '86400' }
        )
        logCdpRequest({
          tabId,
          started,
          url: request.url,
          method,
          rule: intendedRule,
          action: 'mock',
          status: 204,
          headers: preflightHeaders,
          body: new Uint8Array()
        })
        return fulfill(204, preflightHeaders, new Uint8Array())
      }
    }

    const mapping = matchHostMapping(request.url, profile.hostMappings)
    const rule = matchRequest(request.url, method, profile.rules, mapping)
    const action: RuleAction | null = rule ? rule.action : null

    const bodyText = requestBodyText(request)
    const templateRequest = buildTemplateRequest(request.url, method, headers, bodyText)
    const ctx = makeContext(profile, rule?.id ?? 'host-mapping', templateRequest)

    if (!action && mapping) {
      const target = joinBaseRest(mapping.to, mapping.rest)
      const forwarded = await forwardRequest({
        url: target,
        method,
        headers: request.headers || {},
        bodyBase64: requestBodyBase64(request),
        timeoutMs: state.settings.forwardTimeoutMs,
        maxBytes: state.settings.maxBodyBytes
      })
      if (!forwarded.ok) {
        const failHeaders = [
          { name: 'content-type', value: 'text/plain; charset=utf-8' },
          ...corsHeaders(origin)
        ]
        const failBody = new TextEncoder().encode(
          `转发失败：${forwarded.error ?? 'unknown error'}`
        )
        logCdpRequest({
          tabId,
          started,
          url: request.url,
          method,
          rule: null,
          action: 'mapping-forward',
          status: 502,
          statusText: 'Bad Gateway',
          headers: failHeaders,
          body: failBody,
          target,
          error: forwarded.error ?? 'unknown error'
        })
        return fulfill(502, failHeaders, failBody, 'Bad Gateway')
      }
      const resultHeaders = Object.entries(forwarded.headers).map(([name, value]) => ({ name, value }))
      resultHeaders.push(...corsHeaders(origin))
      const resultBody = base64ToBytes(forwarded.bodyBase64)
      logCdpRequest({
        tabId,
        started,
        url: request.url,
        method,
        rule: null,
        action: 'mapping-forward',
        status: forwarded.status,
        statusText: forwarded.statusText,
        headers: resultHeaders,
        body: resultBody,
        target
      })
      return fulfill(
        forwarded.status,
        resultHeaders,
        resultBody,
        forwarded.statusText
      )
    }

    if (!action) return continueRequest()

    const applyDelay = async () => {
      const ms = computeDelay(action.kind === 'mock' ? action.response : ({ delay: { mode: 'none' } } as MockResponse))
      if (ms > 0) await sleep(ms)
    }

    if (action.kind === 'block') {
      const timeout = action.reason === 'timeout'
      logCdpRequest({
        tabId,
        started,
        url: request.url,
        method,
        rule,
        action: 'block',
        status: 0,
        headers: [],
        body: new Uint8Array(),
        error: timeout ? '模拟超时' : '模拟网络错误'
      })
      return fail(timeout ? 'TimedOut' : 'Failed')
    }

    if (action.kind === 'redirect') {
      const location = evaluateTemplate(action.location, ctx)
      if (!action.follow) {
        const redirectHeaders = [
          { name: 'location', value: location },
          ...corsHeaders(origin)
        ]
        logCdpRequest({
          tabId,
          started,
          url: request.url,
          method,
          rule,
          action: 'redirect',
          status: 302,
          statusText: 'Found',
          headers: redirectHeaders,
          body: new Uint8Array(),
          target: location
        })
        return fulfill(302, redirectHeaders, new Uint8Array(), 'Found')
      }
      const redirected = await forwardRequest({
        url: location,
        method: 'GET',
        headers: request.headers || {},
        bodyBase64: undefined,
        timeoutMs: state.settings.forwardTimeoutMs,
        maxBytes: state.settings.maxBodyBytes
      })
      if (!redirected.ok) {
        logCdpRequest({
          tabId,
          started,
          url: request.url,
          method,
          rule,
          action: 'redirect',
          status: 0,
          headers: [],
          body: new Uint8Array(),
          target: location,
          error: redirected.error ?? '重定向请求失败'
        })
        return fail('Failed')
      }
      const headersOut = Object.entries(redirected.headers).map(([name, value]) => ({ name, value }))
      headersOut.push(...corsHeaders(origin))
      const redirectedBody = base64ToBytes(redirected.bodyBase64)
      logCdpRequest({
        tabId,
        started,
        url: request.url,
        method,
        rule,
        action: 'redirect',
        status: redirected.status,
        statusText: redirected.statusText,
        headers: headersOut,
        body: redirectedBody,
        target: location
      })
      return fulfill(
        redirected.status,
        headersOut,
        redirectedBody,
        redirected.statusText
      )
    }

    if (action.kind === 'forward') {
      const targetUrl = resolveForwardTarget(
        evaluateTemplate(action.target ?? '', ctx),
        action.preservePath,
        request.url,
        mapping
      )
      await applyDelay()
      const forwarded = await forwardRequest({
        url: targetUrl,
        method,
        headers: request.headers || {},
        bodyBase64: requestBodyBase64(request),
        timeoutMs: state.settings.forwardTimeoutMs,
        maxBytes: state.settings.maxBodyBytes
      })
      if (!forwarded.ok) {
        const failHeaders = [
          { name: 'content-type', value: 'text/plain; charset=utf-8' },
          ...corsHeaders(origin)
        ]
        const failBody = new TextEncoder().encode(
          `转发失败：${forwarded.error ?? 'unknown error'}`
        )
        logCdpRequest({
          tabId,
          started,
          url: request.url,
          method,
          rule,
          action: 'forward',
          status: 502,
          statusText: 'Bad Gateway',
          headers: failHeaders,
          body: failBody,
          target: targetUrl,
          error: forwarded.error ?? 'unknown error'
        })
        return fulfill(502, failHeaders, failBody, 'Bad Gateway')
      }
      const headersOut = Object.entries(forwarded.headers).map(([name, value]) => ({ name, value }))
      headersOut.push(...corsHeaders(origin))
      const forwardedBody = base64ToBytes(forwarded.bodyBase64)
      logCdpRequest({
        tabId,
        started,
        url: request.url,
        method,
        rule,
        action: 'forward',
        status: forwarded.status,
        statusText: forwarded.statusText,
        headers: headersOut,
        body: forwardedBody,
        target: targetUrl
      })
      return fulfill(
        forwarded.status,
        headersOut,
        forwardedBody,
        forwarded.statusText
      )
    }

    // mock
    const response = action.response
    if (response.failure === 'timeout') {
      await sleep(response.timeoutMs ?? 1000)
      logCdpRequest({
        tabId,
        started,
        url: request.url,
        method,
        rule,
        action: 'mock',
        status: 0,
        headers: [],
        body: new Uint8Array(),
        error: '模拟超时'
      })
      return fail('TimedOut')
    }
    await applyDelay()
    if (response.failure === 'network-error') {
      logCdpRequest({
        tabId,
        started,
        url: request.url,
        method,
        rule,
        action: 'mock',
        status: 0,
        headers: [],
        body: new Uint8Array(),
        error: '模拟网络错误'
      })
      return fail('Failed')
    }

    const built = await buildMockBody(response, ctx, request.url, origin)
    const status = Math.max(200, Math.min(599, Math.round(response.status || 200)))
    const noBody = status === 204 || status === 205 || status === 304
    const body = noBody ? new Uint8Array() : built.body
    logCdpRequest({
      tabId,
      started,
      url: request.url,
      method,
      rule,
      action: 'mock',
      status,
      statusText: response.statusText,
      headers: built.headers,
      body
    })
    return fulfill(
      status,
      built.headers,
      body,
      response.statusText
    )
  } catch (error) {
    console.warn('[MockRoute] CDP handler error', error)
    continueRequest()
  }
}

function makeContext(
  profile: Profile,
  ruleId: string,
  templateRequest: ReturnType<typeof buildTemplateRequest>
): TemplateContext {
  return {
    request: templateRequest,
    functions: profile.functions || [],
    ruleId,
    counters: cdpCounters
  }
}

const cdpCounters = new Map<string, number>()

async function buildMockBody(
  response: MockResponse,
  ctx: TemplateContext,
  requestUrl: string,
  origin: string | undefined
): Promise<{ body: Uint8Array; headers: Array<{ name: string; value: string }> }> {
  const body = response.body
  let bytes: Uint8Array = new Uint8Array()
  let contentType = ''

  if (body.type === 'file') {
    const file = await getFileBase64(body.fileId)
    if (!file) {
      const headers = toHeaderList(response.headers, origin, response.autoCors)
      headers.push({ name: 'content-type', value: 'text/plain; charset=utf-8' })
      return {
        body: new TextEncoder().encode(`Mock 文件不存在：${body.fileName || body.fileId}`),
        headers
      }
    }
    bytes = base64ToBytes(file.base64)
    contentType = body.mime || file.mime
  } else if (body.type === 'base64') {
    bytes = base64ToBytes(body.content)
    contentType = body.mime
  } else if (body.type !== 'empty') {
    const text = evaluateBodyContent(body.type, body.content, ctx)
    bytes = new TextEncoder().encode(text)
    contentType = contentTypeForBodyType(body.type)
  }

  const headers = toHeaderList(response.headers, origin, response.autoCors)
  if (contentType && !headers.some((h) => h.name.toLowerCase() === 'content-type')) {
    headers.push({ name: 'content-type', value: contentType })
  }
  return { body: bytes, headers }
}

export function registerCdpListeners(): void {
  if (initialized) return
  initialized = true

  // debugger 是可选权限：未授权时 chrome.debugger 可能不存在，
  // 此时仍必须保证消息路由等其他监听正常注册。
  bindDebuggerListeners()

  if (chrome.permissions?.onAdded) {
    chrome.permissions.onAdded.addListener((permissions) => {
      if (permissions.permissions?.includes('debugger')) {
        bindDebuggerListeners()
        void syncCdpMode()
      }
    })
  }

  if (chrome.permissions?.onRemoved) {
    chrome.permissions.onRemoved.addListener((permissions) => {
      if (permissions.permissions?.includes('debugger')) {
        void detachAll()
      }
    })
  }

  chrome.tabs.onRemoved.addListener((tabId) => {
    attachedTabs.delete(tabId)
  })

  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.url || changeInfo.status === 'complete') {
      void ensureState().then(async (state) => {
        if (state.settings.interception.mode !== 'cdp') return
        if (isEligibleUrl(tab.url, state)) {
          await attachTab(tabId)
        } else if (attachedTabs.has(tabId)) {
          await detachTab(tabId)
        }
      })
    }
  })

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.mockupState) return
    void syncCdpMode()
  })
}

function bindDebuggerListeners(): void {
  if (debuggerBound || !hasDebuggerApi()) return
  debuggerBound = true

  chrome.debugger.onEvent.addListener((source, method, params) => {
    if (method === 'Fetch.requestPaused' && source.tabId != null) {
      void handlePaused(source.tabId, params as unknown as PausedRequest)
    }
  })

  chrome.debugger.onDetach.addListener((source) => {
    if (source.tabId != null) {
      attachedTabs.delete(source.tabId)
      notifyTab(source.tabId, false)
    }
  })
}
