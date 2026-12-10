import { arrayBufferToBase64, base64ToBytes } from '../shared/base64'
import type { ForwardRequest, SerializedResponse } from '../shared/messages'

// 请求体按原始字节转发。以下头不能/不应透传：
// - host / content-length：必须按目标地址和实际 body 由 fetch 重新生成；
// - connection / keep-alive / transfer-encoding 等：逐跳头，不属于跨域请求；
// - accept-encoding / cookie / referer：浏览器禁止脚本设置，由浏览器按目标域决定。
const SKIP_REQUEST_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
  'accept-encoding',
  'cookie',
  'referer'
])

const SKIP_RESPONSE_HEADERS = new Set([
  'content-length',
  'content-encoding',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'proxy-connection',
  'upgrade',
  'set-cookie',
  'access-control-allow-origin',
  'access-control-allow-credentials',
  'access-control-expose-headers',
  'access-control-allow-methods',
  'access-control-allow-headers'
])

export async function forwardRequest(req: ForwardRequest): Promise<SerializedResponse> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(1000, req.timeoutMs))

  try {
    const headers = new Headers()
    for (const [name, value] of Object.entries(req.headers || {})) {
      if (!name || SKIP_REQUEST_HEADERS.has(name.toLowerCase())) continue
      try {
        headers.set(name, value)
      } catch {
        // 忽略浏览器禁止设置的请求头
      }
    }

    const method = req.method.toUpperCase()
    const hasBody = method !== 'GET' && method !== 'HEAD' && !!req.bodyBase64
    const body = hasBody ? base64ToBytes(req.bodyBase64!) : undefined

    const response = await fetch(req.url, {
      method,
      headers,
      body: body ? (body as unknown as BodyInit) : undefined,
      credentials: 'include',
      redirect: 'follow',
      signal: controller.signal
    })

    const responseHeaders: Record<string, string> = {}
    response.headers.forEach((value, name) => {
      if (!SKIP_RESPONSE_HEADERS.has(name.toLowerCase())) responseHeaders[name] = value
    })

    const noBody = response.status === 204 || response.status === 205 || response.status === 304
    let buffer = noBody ? new ArrayBuffer(0) : await response.arrayBuffer()
    let truncated = false
    if (buffer.byteLength > req.maxBytes) {
      buffer = buffer.slice(0, req.maxBytes)
      truncated = true
    }

    return {
      ok: true,
      status: response.status,
      statusText: response.statusText,
      url: response.url || req.url,
      headers: responseHeaders,
      bodyBase64: arrayBufferToBase64(buffer),
      truncated
    }
  } catch (error) {
    return {
      ok: false,
      status: 0,
      statusText: '',
      url: req.url,
      headers: {},
      bodyBase64: '',
      truncated: false,
      error: error instanceof Error ? error.message : String(error)
    }
  } finally {
    clearTimeout(timer)
  }
}
