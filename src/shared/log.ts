import type { RequestLogEntry } from './types'

/** 面板中单条响应体的最大展示字节数 */
export const LOG_BODY_LIMIT = 16 * 1024

export function createLogId(): string {
  try {
    return crypto.randomUUID()
  } catch {
    return `${Date.now()}-${Math.random().toString(16).slice(2)}`
  }
}

export function isTextContentType(contentType: string): boolean {
  if (!contentType) return true
  return /^(text\/|application\/(json|xml|javascript|x-www-form-urlencoded|graphql)|image\/svg\+xml)/i.test(
    contentType
  )
}

export interface BodyPreview {
  bodyPreview: string
  bodySize: number
  bodyTruncated: boolean
}

export function previewBytes(bytes: Uint8Array, contentType: string): BodyPreview {
  const truncated = bytes.byteLength > LOG_BODY_LIMIT
  const slice = bytes.subarray(0, LOG_BODY_LIMIT)
  return {
    bodyPreview: isTextContentType(contentType)
      ? new TextDecoder().decode(slice)
      : `[${contentType || 'binary'}] ${bytes.byteLength} bytes`,
    bodySize: bytes.byteLength,
    bodyTruncated: truncated
  }
}

export function createLogEntry(
  entry: Omit<RequestLogEntry, 'id' | 'time'>
): RequestLogEntry {
  return { ...entry, id: createLogId(), time: Date.now() }
}
