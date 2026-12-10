import { base64ToBytes, bytesToBase64 } from '../shared/base64'
import { contentTypeForBodyType } from '../shared/mime'
import { isTextContentType, LOG_BODY_LIMIT, createLogEntry, previewBytes } from '../shared/log'
import { matchHostMapping, matchRequest } from '../shared/matcher'
import type { FilePayload, PortToPage, RuleSnapshot, SerializedResponse } from '../shared/messages'
import { buildTemplateRequest } from '../shared/request'
import { evaluateBodyContent, evaluateTemplate, type TemplateContext } from '../shared/template'
import type {
  MockResponse,
  MockRule,
  RequestLogAction,
  RequestLogEntry,
  ResponseBody
} from '../shared/types'
import { joinBaseRest, resolveForwardTarget } from '../shared/url'

const INSTALL_FLAG = '__mockupRequestInstalled__'

const DISABLED_SNAPSHOT: RuleSnapshot = {
  enabled: false,
  rules: [],
  hostMappings: [],
  functions: [],
  cdpActive: false,
  forwardTimeoutMs: 30000,
  maxBodyBytes: 5 * 1024 * 1024
}

let snapshot: RuleSnapshot = DISABLED_SNAPSHOT
let snapshotReceived = false
let channel: MessagePort | null = null
let interceptionInstalled = false
const uninstallHooks: Array<() => void> = []
const counters = new Map<string, number>()
let readyWaiters: Array<() => void> = []
let rpcSeq = 0

interface RequestMeta {
  url: string
  method: string
  headers: Record<string, string>
  bodyText?: string
  bodyBase64?: string
  bodySource?: RequestBodySource
  signal?: AbortSignal
}

// 原始请求体的引用：命中规则后才序列化，未命中时完全不触碰 body。
type RequestBodySource =
  | { kind: 'init'; body: BodyInit }
  | { kind: 'request'; request: Request }

interface BuiltPayload {
  status: number
  statusText: string
  headers: Array<[string, string]>
  bytes: Uint8Array
  text: string
  noBody: boolean
}

class NetworkError extends Error {}
class TimeoutError extends Error {}

function headersToRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {}
  headers.forEach((value, name) => {
    out[name] = value
  })
  return out
}

function headerValue(headers: Array<[string, string]>, name: string): string {
  const target = name.toLowerCase()
  for (const [key, value] of headers) if (key.toLowerCase() === target) return value
  return ''
}

const BODY_PREVIEW_LIMIT = 1_000_000

function applyBodyBytes(info: RequestMeta, bytes: Uint8Array): void {
  if (bytes.byteLength === 0) return
  info.bodyBase64 = bytesToBase64(bytes)
  info.bodyText = new TextDecoder().decode(bytes.subarray(0, BODY_PREVIEW_LIMIT))
}

// 用 Request 做一次“本地序列化”，得到浏览器实际会发送的字节与自动生成的请求头
// （例如 FormData 的 multipart boundary、Blob 的 MIME、URLSearchParams 的编码类型）。
async function serializeRequestBody(
  body: BodyInit | Document | null | undefined,
  method: string,
  headers: Headers
): Promise<{ bodyBase64?: string; bodyText?: string }> {
  if (body == null || method === 'GET' || method === 'HEAD') return {}
  if (typeof ReadableStream !== 'undefined' && body instanceof ReadableStream) return {}

  let payload: BodyInit
  if (typeof Document !== 'undefined' && body instanceof Document) {
    payload = new XMLSerializer().serializeToString(body)
  } else {
    payload = body as BodyInit
  }

  try {
    const probe = new Request('http://localhost/', { method: 'POST', headers, body: payload })
    const buffer = await probe.clone().arrayBuffer()
    probe.headers.forEach((value, name) => {
      if (!headers.has(name)) headers.set(name, value)
    })
    if (buffer.byteLength === 0) return {}
    const bytes = new Uint8Array(buffer)
    return {
      bodyBase64: bytesToBase64(bytes),
      bodyText: new TextDecoder().decode(bytes.subarray(0, BODY_PREVIEW_LIMIT))
    }
  } catch {
    return {}
  }
}

async function ensureRequestBody(info: RequestMeta): Promise<void> {
  const source = info.bodySource
  if (!source) return
  info.bodySource = undefined

  try {
    if (source.kind === 'request') {
      // Request 的 headers 已经包含浏览器生成的 multipart boundary。
      const buffer = await source.request.clone().arrayBuffer()
      applyBodyBytes(info, new Uint8Array(buffer))
      return
    }
    const headers = new Headers(info.headers)
    const captured = await serializeRequestBody(source.body, info.method, headers)
    info.headers = headersToRecord(headers)
    if (captured.bodyBase64) info.bodyBase64 = captured.bodyBase64
    if (captured.bodyText !== undefined) info.bodyText = captured.bodyText
  } catch {
    // 无法读取的请求体按空 body 处理，避免影响规则匹配本身。
  }
}

function hasHeader(headers: Array<[string, string]>, name: string): boolean {
  const target = name.toLowerCase()
  return headers.some(([key]) => key.toLowerCase() === target)
}

function notifySnapshotReady(): void {
  const waiters = readyWaiters
  readyWaiters = []
  for (const resolve of waiters) resolve()
}

function waitForSnapshot(ms: number): Promise<void> {
  if (snapshotReceived) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      readyWaiters = readyWaiters.filter((w) => w !== done)
      resolve()
    }, ms)
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    readyWaiters.push(done)
  })
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('The operation was aborted.', 'AbortError'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('The operation was aborted.', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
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

function buildContext(ruleId: string, info: RequestMeta): TemplateContext {
  return {
    request: buildTemplateRequest(info.url, info.method, info.headers, info.bodyText),
    functions: snapshot.functions,
    ruleId,
    counters
  }
}

async function rpc(message: Record<string, unknown>, timeoutMs = 35000): Promise<unknown> {
  if (!channel) throw new Error('MockRoute 通道未就绪')
  const id = `${Date.now()}-${++rpcSeq}`
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRpc.delete(id)
      reject(new Error('MockRoute RPC 超时'))
    }, timeoutMs)
    pendingRpc.set(id, {
      resolve: (value) => {
        clearTimeout(timer)
        pendingRpc.delete(id)
        resolve(value)
      },
      reject: (error) => {
        clearTimeout(timer)
        pendingRpc.delete(id)
        reject(error)
      }
    })
    channel!.postMessage({ ...message, id })
  })
}

const pendingRpc = new Map<
  string,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>()

function handlePageMessage(message: PortToPage): void {
  if (!message || typeof message !== 'object') return

  if (message.type === 'snapshot') {
    snapshot = message.snapshot
    snapshotReceived = true
    syncInterception()
    notifySnapshotReady()
    return
  }

  if (message.type === 'forward-result') {
    const pending = pendingRpc.get(message.id)
    if (!pending) return
    if (message.error) pending.reject(new Error(message.error))
    else pending.resolve(message.response)
    return
  }

  if (message.type === 'file-result') {
    const pending = pendingRpc.get(message.id)
    if (!pending) return
    if (message.error) pending.reject(new Error(message.error))
    else pending.resolve(message.file)
  }
}

function emitLog(entry: Omit<RequestLogEntry, 'id' | 'time' | 'tabId'>): void {
  if (!channel) return
  try {
    channel.postMessage({ type: 'log', entry: createLogEntry(entry) } satisfies PortToPage)
  } catch {
    // 通道已关闭时丢弃日志
  }
}

function logAction(rule: MockRule | null): RequestLogAction {
  return rule ? rule.action.kind : 'mapping-forward'
}

function mappingTarget(mapping: { to: string; rest: string } | null): string | undefined {
  return mapping ? joinBaseRest(mapping.to, mapping.rest) : undefined
}

async function previewResponseBody(response: Response): Promise<{
  bodyPreview: string
  bodySize: number
  bodyTruncated: boolean
}> {
  const contentType = response.headers.get('content-type') || ''
  const declared = Number(response.headers.get('content-length') || '') || 0
  const chunks: Uint8Array[] = []
  let kept = 0
  let complete = false

  try {
    const reader = response.clone().body?.getReader()
    if (!reader) {
      complete = true
    } else {
      while (kept < LOG_BODY_LIMIT) {
        const { done, value } = await reader.read()
        if (done) {
          complete = true
          break
        }
        if (!value || value.byteLength === 0) continue
        const room = LOG_BODY_LIMIT - kept
        chunks.push(value.byteLength <= room ? value : value.subarray(0, room))
        kept += Math.min(room, value.byteLength)
      }
      if (!complete) await reader.cancel().catch(() => undefined)
    }
  } catch {
    // 无法读取响应体时只记录元信息
  }

  const bytes = new Uint8Array(kept)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  const bodySize = complete ? bytes.byteLength : Math.max(declared, bytes.byteLength)
  return {
    bodyPreview: isTextContentType(contentType)
      ? new TextDecoder().decode(bytes)
      : `[${contentType || 'binary'}] ${bodySize} bytes`,
    bodySize,
    bodyTruncated: !complete || bodySize > bytes.byteLength
  }
}

function logFetchResult(
  info: RequestMeta,
  rule: MockRule | null,
  mapping: { to: string; rest: string } | null,
  response: Response,
  started: number
): void {
  void (async () => {
    const preview = await previewResponseBody(response)
    emitLog({
      url: info.url,
      method: info.method,
      action: logAction(rule),
      status: response.status,
      statusText: response.statusText,
      durationMs: Math.round(performance.now() - started),
      source: 'page',
      ruleId: rule?.id,
      ruleName: rule?.name,
      target: mappingTarget(mapping),
      headers: Array.from(response.headers.entries()).map(([name, value]) => ({ name, value })),
      ...preview
    })
  })()
}

function logFetchFailure(
  info: RequestMeta,
  rule: MockRule | null,
  mapping: { to: string; rest: string } | null,
  error: unknown,
  started: number
): void {
  const timeout = error instanceof TimeoutError
  emitLog({
    url: info.url,
    method: info.method,
    action: logAction(rule),
    status: 0,
    statusText: '',
    durationMs: Math.round(performance.now() - started),
    source: 'page',
    ruleId: rule?.id,
    ruleName: rule?.name,
    target: mappingTarget(mapping),
    headers: [],
    bodyPreview: '',
    bodySize: 0,
    bodyTruncated: false,
    error: timeout
      ? '模拟超时'
      : error instanceof NetworkError
        ? '模拟网络错误'
        : error instanceof Error
          ? error.message
          : String(error)
  })
}

function connectInterceptor(): void {
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window) return
    const data = event.data as { __mockupInit__?: boolean } | undefined
    if (!data || data.__mockupInit__ !== true) return
    const next = event.ports?.[0]
    if (!next) return
    if (channel && snapshotReceived) return

    if (channel) {
      try {
        channel.close()
      } catch {
        // ignore
      }
    }
    channel = next
    snapshotReceived = false
    next.onmessage = (e: MessageEvent<PortToPage>) => handlePageMessage(e.data)
    next.start()
    next.postMessage({ type: 'ready' })
  })
}

async function bodyFromResponse(
  body: ResponseBody,
  ctx: TemplateContext
): Promise<{ bytes: Uint8Array; contentType: string }> {
  if (body.type === 'empty') return { bytes: new Uint8Array(), contentType: '' }

  if (body.type === 'file') {
    try {
      const file = (await rpc({ type: 'file', fileId: body.fileId })) as FilePayload | null
      if (!file) {
        return {
          bytes: new TextEncoder().encode(`Mock 文件不存在：${body.fileName || body.fileId}`),
          contentType: 'text/plain; charset=utf-8'
        }
      }
      return { bytes: base64ToBytes(file.base64), contentType: body.mime || file.mime }
    } catch {
      return {
        bytes: new TextEncoder().encode('Mock 文件读取失败'),
        contentType: 'text/plain; charset=utf-8'
      }
    }
  }

  if (body.type === 'base64') {
    return { bytes: base64ToBytes(body.content), contentType: body.mime }
  }

  const text = evaluateBodyContent(body.type, body.content, ctx)
  return { bytes: new TextEncoder().encode(text), contentType: contentTypeForBodyType(body.type) }
}

function buildResponseHeaders(
  response: MockResponse,
  ctx: TemplateContext,
  contentType: string
): Array<[string, string]> {
  const headers: Array<[string, string]> = []
  for (const entry of response.headers) {
    if (!entry.enabled || !entry.name) continue
    const lower = entry.name.toLowerCase()
    if (
      lower === 'content-length' ||
      lower === 'content-encoding' ||
      lower === 'transfer-encoding' ||
      lower === 'connection'
    ) {
      continue
    }
    headers.push([entry.name, evaluateTemplate(entry.value, ctx)])
  }
  if (contentType && !hasHeader(headers, 'content-type')) headers.push(['content-type', contentType])
  if (response.autoCors && !hasHeader(headers, 'access-control-allow-origin')) {
    headers.push(['access-control-allow-origin', '*'])
  }
  return headers
}

async function applyMockTiming(response: MockResponse, signal?: AbortSignal): Promise<void> {
  if (response.failure === 'timeout') {
    await sleep(response.timeoutMs ?? 1000, signal)
    throw new TimeoutError('The operation timed out.')
  }
  await sleep(computeDelay(response), signal)
  if (response.failure === 'network-error') throw new NetworkError('Failed to fetch')
}

async function createMockPayload(
  response: MockResponse,
  ruleId: string,
  info: RequestMeta
): Promise<BuiltPayload> {
  await applyMockTiming(response, info.signal)
  const ctx = buildContext(ruleId, info)
  const { bytes, contentType } = await bodyFromResponse(response.body, ctx)
  const headers = buildResponseHeaders(response, ctx, contentType)
  const status = Math.max(200, Math.min(599, Math.round(response.status || 200)))
  const noBody =
    info.method === 'HEAD' || status === 204 || status === 205 || status === 304
  return {
    status,
    statusText: noBody ? '' : response.statusText || '',
    headers,
    bytes: noBody ? new Uint8Array() : bytes,
    text: noBody ? '' : new TextDecoder().decode(bytes),
    noBody
  }
}

async function forwardPayload(
  targetUrl: string,
  info: RequestMeta,
  methodOverride?: string
): Promise<SerializedResponse> {
  try {
    await ensureRequestBody(info)
    return (await rpc({
      type: 'forward',
      payload: {
        url: targetUrl,
        method: methodOverride ?? info.method,
        headers: info.headers,
        bodyBase64: info.bodyBase64,
        timeoutMs: snapshot.forwardTimeoutMs,
        maxBytes: snapshot.maxBodyBytes
      }
    })) as SerializedResponse
  } catch (error) {
    return {
      ok: false,
      status: 0,
      statusText: '',
      url: targetUrl,
      headers: {},
      bodyBase64: '',
      truncated: false,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

function payloadFromForward(res: SerializedResponse): BuiltPayload {
  if (!res.ok) {
    const text = `转发失败：${res.error ?? 'unknown error'}`
    return {
      status: 502,
      statusText: 'Bad Gateway',
      headers: [['content-type', 'text/plain; charset=utf-8']],
      bytes: new TextEncoder().encode(text),
      text,
      noBody: false
    }
  }
  const bytes = res.bodyBase64 ? base64ToBytes(res.bodyBase64) : new Uint8Array()
  const noBody = res.status === 204 || res.status === 205 || res.status === 304
  const headers = Object.entries(res.headers) as Array<[string, string]>
  return {
    status: res.status,
    statusText: res.statusText,
    headers,
    bytes: noBody ? new Uint8Array() : bytes,
    text: noBody ? '' : new TextDecoder().decode(bytes),
    noBody
  }
}

function responseFromPayload(payload: BuiltPayload, requestUrl: string): Response {
  const response = new Response(
    payload.noBody ? null : (payload.bytes as unknown as BodyInit),
    {
      status: payload.status,
      statusText: payload.statusText,
      headers: new Headers(payload.headers)
    }
  )
  try {
    Object.defineProperty(response, 'url', { value: requestUrl, configurable: true })
  } catch {
    // ignore
  }
  try {
    Object.defineProperty(response, 'redirected', { value: false, configurable: true })
  } catch {
    // ignore
  }
  return response
}

async function describeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<RequestMeta> {
  const isRequest = typeof Request !== 'undefined' && input instanceof Request
  const rawUrl = isRequest ? (input as Request).url : String(input)
  const url = new URL(rawUrl, location.href).href
  const method = (
    init?.method || (isRequest ? (input as Request).method : 'GET')
  ).toUpperCase()

  const headers = new Headers(isRequest ? (input as Request).headers : undefined)
  if (init?.headers) {
    new Headers(init.headers).forEach((value, name) => headers.set(name, value))
  }

  // 延迟到命中规则后再读取请求体：FormData / Blob 等序列化成本较高，
  // 未命中的请求应保持零开销地交给原生 fetch。
  let bodySource: RequestBodySource | undefined
  if (method !== 'GET' && method !== 'HEAD') {
    const initHasBody = !!init && 'body' in init && init.body !== undefined
    if (initHasBody) {
      if (init!.body !== null) bodySource = { kind: 'init', body: init!.body as BodyInit }
    } else if (isRequest) {
      bodySource = { kind: 'request', request: input as Request }
    }
  }

  const signal = init?.signal ?? (isRequest ? (input as Request).signal : undefined) ?? undefined
  return { url, method, headers: headersToRecord(headers), bodySource, signal }
}

function decideNow(info: RequestMeta): {
  rule: MockRule | null
  mapping: { to: string; rest: string } | null
} {
  const mapping = matchHostMapping(info.url, snapshot.hostMappings)
  const rule = matchRequest(info.url, info.method, snapshot.rules, mapping)
  if (rule) return { rule, mapping: null }
  return { rule: null, mapping: mapping ? { to: mapping.to, rest: mapping.rest } : null }
}

async function decide(info: RequestMeta): Promise<{ rule: MockRule | null; mapping: { to: string; rest: string } | null }> {
  await waitForSnapshot(800)
  if (!snapshot.enabled || snapshot.cdpActive) return { rule: null, mapping: null }
  return decideNow(info)
}

async function executeFetch(
  rule: MockRule | null,
  mapping: { to: string; rest: string } | null,
  info: RequestMeta
): Promise<Response> {
  if (!rule && mapping) {
    const target = joinBaseRest(mapping.to, mapping.rest)
    return responseFromPayload(payloadFromForward(await forwardPayload(target, info)), info.url)
  }
  if (!rule) {
    throw new NetworkError('no rule')
  }

  const action = rule.action
  if (action.kind === 'block') {
    if (action.reason === 'timeout') {
      await sleep(1000, info.signal)
      throw new TimeoutError()
    }
    throw new NetworkError()
  }

  // 转发目标、重定向地址和 Mock 模板都可能引用请求体，命中后再序列化。
  await ensureRequestBody(info)

  if (action.kind === 'forward') {
    const ctx = buildContext(rule.id, info)
    const target = resolveForwardTarget(
      evaluateTemplate(action.target ?? '', ctx),
      action.preservePath,
      info.url,
      matchHostMapping(info.url, snapshot.hostMappings)
    )
    return responseFromPayload(payloadFromForward(await forwardPayload(target, info)), info.url)
  }

  if (action.kind === 'redirect') {
    const ctx = buildContext(rule.id, info)
    const location = evaluateTemplate(action.location, ctx)
    if (!action.follow) {
      return responseFromPayload(
        {
          status: 302,
          statusText: 'Found',
          headers: [
            ['location', location],
            ['access-control-allow-origin', '*']
          ],
          bytes: new Uint8Array(),
          text: '',
          noBody: true
        },
        info.url
      )
    }
    return responseFromPayload(
      payloadFromForward(await forwardPayload(location, info, 'GET')),
      info.url
    )
  }

  const payload = await createMockPayload(action.response, rule.id, info)
  return responseFromPayload(payload, info.url)
}

function installFetch(): void {
  const originalFetch = window.fetch
  const patchedFetch = function patchedFetch(
    this: unknown,
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> {
    const self = this
    const args = arguments
    return (async () => {
      let info: RequestMeta | null = null
      try {
        info = await describeFetch(input, init)
      } catch {
        info = null
      }

      if (!info) return originalFetch.apply(self, args as never)

      let decision: { rule: MockRule | null; mapping: { to: string; rest: string } | null }
      try {
        if (snapshotReceived) {
          // 规则已就绪时同步判断：暂停或未命中直接走原生 fetch，不引入等待和时序变化。
          if (!snapshot.enabled || snapshot.cdpActive) {
            return originalFetch.apply(self, args as never)
          }
          decision = decideNow(info)
          if (!decision.rule && !decision.mapping) {
            return originalFetch.apply(self, args as never)
          }
        } else {
          decision = await decide(info)
          if (!decision.rule && !decision.mapping) {
            return originalFetch.apply(self, args as never)
          }
        }
      } catch {
        return originalFetch.apply(self, args as never)
      }

      const started = performance.now()
      try {
        const response = await executeFetch(decision.rule, decision.mapping, info)
        logFetchResult(info, decision.rule, decision.mapping, response, started)
        return response
      } catch (error) {
        logFetchFailure(info, decision.rule, decision.mapping, error, started)
        if (error instanceof NetworkError) throw new TypeError('Failed to fetch')
        if (error instanceof TimeoutError) {
          throw new DOMException('The operation timed out.', 'TimeoutError')
        }
        throw error
      }
    })()
  }

  window.fetch = patchedFetch
  uninstallHooks.push(() => {
    if (window.fetch === patchedFetch) window.fetch = originalFetch
  })
}

interface XhrState {
  method: string
  url: string
  async: boolean
  headers: Record<string, string>
  body?: Document | XMLHttpRequestBodyInit | null
  mode: 'pending' | 'native' | 'mock'
  aborted: boolean
  readyState: number
  status: number
  statusText: string
  responseText: string
  response: unknown
  responseHeaders: Array<[string, string]>
  responseURL: string
}

const xhrStates = new WeakMap<XMLHttpRequest, XhrState>()

function shadowXhr(xhr: XMLHttpRequest, state: XhrState): void {
  const define = (name: string, getter: () => unknown) => {
    try {
      Object.defineProperty(xhr, name, { configurable: true, get: getter })
    } catch {
      // ignore
    }
  }
  define('readyState', () => state.readyState)
  define('status', () => state.status)
  define('statusText', () => state.statusText)
  define('responseText', () => state.responseText)
  define('response', () => state.response)
  define('responseURL', () => state.responseURL)
}

function xhrHeadersString(headers: Array<[string, string]>): string {
  return headers.map(([name, value]) => `${name}: ${value}\r\n`).join('')
}

function xhrFail(xhr: XMLHttpRequest, state: XhrState, kind: 'error' | 'timeout'): void {
  if (state.aborted) return
  state.status = 0
  state.statusText = ''
  state.readyState = 4
  state.responseText = ''
  state.response = null
  xhr.dispatchEvent(new Event('readystatechange'))
  xhr.dispatchEvent(new ProgressEvent(kind))
  xhr.dispatchEvent(new ProgressEvent('loadend'))
}

function logXhrSuccess(
  state: XhrState,
  rule: MockRule | null,
  mapping: { to: string; rest: string } | null,
  payload: BuiltPayload,
  started: number
): void {
  emitLog({
    url: state.url,
    method: state.method,
    action: logAction(rule),
    status: payload.status,
    statusText: payload.statusText,
    durationMs: Math.round(performance.now() - started),
    source: 'page',
    ruleId: rule?.id,
    ruleName: rule?.name,
    target: mappingTarget(mapping),
    headers: payload.headers.map(([name, value]) => ({ name, value })),
    ...previewBytes(payload.bytes, headerValue(payload.headers, 'content-type'))
  })
}

function logXhrFailure(
  state: XhrState,
  rule: MockRule | null,
  mapping: { to: string; rest: string } | null,
  kind: 'error' | 'timeout',
  started: number
): void {
  emitLog({
    url: state.url,
    method: state.method,
    action: logAction(rule),
    status: 0,
    statusText: '',
    durationMs: Math.round(performance.now() - started),
    source: 'page',
    ruleId: rule?.id,
    ruleName: rule?.name,
    target: mappingTarget(mapping),
    headers: [],
    bodyPreview: '',
    bodySize: 0,
    bodyTruncated: false,
    error: kind === 'timeout' ? '模拟超时' : '模拟网络错误'
  })
}

async function runXhrMock(
  xhr: XMLHttpRequest,
  state: XhrState,
  rule: MockRule | null,
  mapping: { to: string; rest: string } | null
): Promise<void> {
  if (state.aborted) return
  const started = performance.now()

  // 命中规则后才序列化请求体，支持 FormData 文件上传等二进制/多段 body。
  const headers = new Headers(state.headers)
  const captured = await serializeRequestBody(state.body, state.method, headers)
  if (state.aborted) return
  state.headers = headersToRecord(headers)

  // 只有确定要走 Mock 时才接管原生属性；原生放行的 XHR 不受影响。
  shadowXhr(xhr, state)
  state.mode = 'mock'
  state.readyState = 1
  xhr.dispatchEvent(new Event('readystatechange'))
  xhr.dispatchEvent(new ProgressEvent('loadstart'))

  const info: RequestMeta = {
    url: state.url,
    method: state.method,
    headers: state.headers,
    bodyBase64: captured.bodyBase64,
    bodyText: captured.bodyText
  }

  let payload: BuiltPayload
  try {
    if (!rule && mapping) {
      payload = payloadFromForward(
        await forwardPayload(joinBaseRest(mapping.to, mapping.rest), info)
      )
    } else if (!rule) {
      throw new NetworkError()
    } else {
      const action = rule.action
      if (action.kind === 'block') {
        if (action.reason === 'timeout') throw new TimeoutError()
        throw new NetworkError()
      }
      if (action.kind === 'forward') {
        const ctx = buildContext(rule.id, info)
        const target = resolveForwardTarget(
          evaluateTemplate(action.target ?? '', ctx),
          action.preservePath,
          info.url,
          matchHostMapping(info.url, snapshot.hostMappings)
        )
        payload = payloadFromForward(await forwardPayload(target, info))
      } else if (action.kind === 'redirect') {
        const ctx = buildContext(rule.id, info)
        const location = evaluateTemplate(action.location, ctx)
        if (!action.follow) {
          payload = {
            status: 302,
            statusText: 'Found',
            headers: [['location', location]],
            bytes: new Uint8Array(),
            text: '',
            noBody: true
          }
        } else {
          payload = payloadFromForward(await forwardPayload(location, info, 'GET'))
        }
      } else {
        payload = await createMockPayload(action.response, rule.id, info)
      }
    }
  } catch (error) {
    if (state.aborted) return
    const kind = error instanceof TimeoutError ? 'timeout' : 'error'
    logXhrFailure(state, rule, mapping, kind, started)
    if (kind === 'timeout') return xhrFail(xhr, state, 'timeout')
    return xhrFail(xhr, state, 'error')
  }

  if (state.aborted) return
  logXhrSuccess(state, rule, mapping, payload, started)

  state.status = payload.status
  state.statusText = payload.statusText
  state.responseHeaders = payload.headers
  state.responseURL = state.url
  state.readyState = 2
  xhr.dispatchEvent(new Event('readystatechange'))
  state.readyState = 3
  xhr.dispatchEvent(new ProgressEvent('progress', {
    lengthComputable: true,
    loaded: payload.bytes.length,
    total: payload.bytes.length
  }))
  xhr.dispatchEvent(new Event('readystatechange'))

  const responseType = (xhr as unknown as { responseType: string }).responseType || ''
  state.responseText = payload.text
  if (responseType === 'json') {
    try {
      state.response = JSON.parse(payload.text)
    } catch {
      state.response = null
    }
  } else if (responseType === 'arraybuffer') {
    state.response = payload.bytes.buffer.slice(
      payload.bytes.byteOffset,
      payload.bytes.byteOffset + payload.bytes.byteLength
    )
  } else if (responseType === 'blob') {
    state.response = new Blob([payload.bytes as unknown as BlobPart], {
      type: headerValue(payload.headers, 'content-type') || 'application/octet-stream'
    })
  } else if (responseType === 'document') {
    state.response = null
  } else {
    state.response = payload.text
  }

  state.readyState = 4
  xhr.dispatchEvent(new Event('readystatechange'))
  xhr.dispatchEvent(new ProgressEvent('load', {
    lengthComputable: true,
    loaded: payload.bytes.length,
    total: payload.bytes.length
  }))
  xhr.dispatchEvent(new ProgressEvent('loadend'))
}

function installXhr(): void {
  const proto = XMLHttpRequest.prototype
  const originalOpen = proto.open
  const originalSend = proto.send
  const originalAbort = proto.abort
  const originalSetHeader = proto.setRequestHeader
  const originalGetAll = proto.getAllResponseHeaders
  const originalGetHeader = proto.getResponseHeader

  proto.open = function (
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    isAsync = true,
    user?: string | null,
    password?: string | null
  ) {
    let href = String(url)
    try {
      href = new URL(href, location.href).href
    } catch {
      // 交给原生 open 抛错或处理
    }
    const state: XhrState = {
      method: method.toUpperCase(),
      url: href,
      async: isAsync !== false,
      headers: {},
      mode: 'pending',
      aborted: false,
      readyState: 1,
      status: 0,
      statusText: '',
      responseText: '',
      response: null,
      responseHeaders: [],
      responseURL: ''
    }
    xhrStates.set(this, state)
    // 不在这里 shadow 原生属性：未命中规则的 XHR 必须完全保持原生行为。
    return (originalOpen as unknown as (...args: unknown[]) => void).apply(
      this,
      arguments as unknown as unknown[]
    )
  }

  proto.setRequestHeader = function (this: XMLHttpRequest, name: string, value: string) {
    const state = xhrStates.get(this)
    if (state) state.headers[name] = value
    return originalSetHeader.call(this, name, value)
  }

  proto.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
    const xhr = this
    const state = xhrStates.get(xhr)
    if (!state) return originalSend.call(xhr, body)
    if (!state.async) return originalSend.call(xhr, body)

    state.body = body ?? null

    const sendOriginal = () => {
      if (state.aborted || xhrStates.get(xhr) !== state) return
      state.mode = 'native'
      originalSend.call(xhr, body)
    }

    // 规则就绪后同步判断，原生放行的 XHR 保持与未安装插件时一致的调用时序。
    if (snapshotReceived) {
      if (!snapshot.enabled || snapshot.cdpActive) return sendOriginal()
      const mapping = matchHostMapping(state.url, snapshot.hostMappings)
      const rule = matchRequest(state.url, state.method, snapshot.rules, mapping)
      if (!rule && !mapping) return sendOriginal()
      void runXhrMock(
        xhr,
        state,
        rule,
        mapping ? { to: mapping.to, rest: mapping.rest } : null
      )
      return
    }

    void (async () => {
      await waitForSnapshot(600)
      if (state.aborted || xhrStates.get(xhr) !== state) return
      if (!snapshot.enabled || snapshot.cdpActive) return sendOriginal()

      const mapping = matchHostMapping(state.url, snapshot.hostMappings)
      const rule = matchRequest(state.url, state.method, snapshot.rules, mapping)
      if (!rule && !mapping) return sendOriginal()

      await runXhrMock(
        xhr,
        state,
        rule,
        mapping ? { to: mapping.to, rest: mapping.rest } : null
      )
    })()
  }

  proto.abort = function (this: XMLHttpRequest) {
    const state = xhrStates.get(this)
    if (!state) return originalAbort.call(this)

    if (state.mode === 'native') return originalAbort.call(this)
    if (state.readyState === 4) return
    if (state.mode === 'pending') {
      state.aborted = true
      return originalAbort.call(this)
    }

    state.aborted = true
    state.status = 0
    state.readyState = 0
    this.dispatchEvent(new Event('readystatechange'))
    this.dispatchEvent(new ProgressEvent('abort'))
    this.dispatchEvent(new ProgressEvent('loadend'))
  }

  proto.getAllResponseHeaders = function (this: XMLHttpRequest) {
    const state = xhrStates.get(this)
    if (state && state.mode === 'mock') return xhrHeadersString(state.responseHeaders)
    return originalGetAll.call(this)
  }

  proto.getResponseHeader = function (this: XMLHttpRequest, name: string) {
    const state = xhrStates.get(this)
    if (state && state.mode === 'mock') return headerValue(state.responseHeaders, name) || null
    return originalGetHeader.call(this, name)
  }

  uninstallHooks.push(() => {
    const target = proto as unknown as Record<string, unknown>
    const patched: Record<string, unknown> = {
      open: proto.open,
      send: proto.send,
      abort: proto.abort,
      setRequestHeader: proto.setRequestHeader,
      getAllResponseHeaders: proto.getAllResponseHeaders,
      getResponseHeader: proto.getResponseHeader
    }
    const originals: Record<string, unknown> = {
      open: originalOpen,
      send: originalSend,
      abort: originalAbort,
      setRequestHeader: originalSetHeader,
      getAllResponseHeaders: originalGetAll,
      getResponseHeader: originalGetHeader
    }
    for (const key of Object.keys(patched)) {
      // 只在方法仍是我们安装的版本时恢复，避免覆盖页面后来自己的补丁。
      if (target[key] === patched[key]) target[key] = originals[key]
    }
  })
}

function installInterception(): void {
  if (interceptionInstalled) return
  interceptionInstalled = true
  ;(window as unknown as Record<string, unknown>)[INSTALL_FLAG] = true
  installFetch()
  installXhr()
}

function uninstallInterception(): void {
  if (!interceptionInstalled) return
  interceptionInstalled = false
  ;(window as unknown as Record<string, unknown>)[INSTALL_FLAG] = false
  for (const hook of uninstallHooks.splice(0)) hook()
}

function syncInterception(): void {
  if (snapshot.enabled && !snapshot.cdpActive) installInterception()
  else uninstallInterception()
}

function install(): void {
  connectInterceptor()
  // 规则快照到达前先安装以捕获首屏请求；若随后发现已暂停或 CDP 已接管，会立即恢复原生实现。
  installInterception()
}

install()
