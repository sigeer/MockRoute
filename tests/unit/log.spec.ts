import { describe, expect, it } from 'vitest'
import { createLogEntry, isTextContentType, LOG_BODY_LIMIT, previewBytes } from '@/shared/log'

describe('previewBytes', () => {
  it('decodes text bodies', () => {
    const bytes = new TextEncoder().encode('{"ok":true}')
    const preview = previewBytes(bytes, 'application/json; charset=utf-8')
    expect(preview.bodyPreview).toBe('{"ok":true}')
    expect(preview.bodySize).toBe(11)
    expect(preview.bodyTruncated).toBe(false)
  })

  it('truncates bodies over the limit', () => {
    const bytes = new Uint8Array(LOG_BODY_LIMIT + 10).fill(65)
    const preview = previewBytes(bytes, 'text/plain')
    expect(preview.bodyPreview).toHaveLength(LOG_BODY_LIMIT)
    expect(preview.bodySize).toBe(LOG_BODY_LIMIT + 10)
    expect(preview.bodyTruncated).toBe(true)
  })

  it('describes binary bodies without decoding', () => {
    const preview = previewBytes(new Uint8Array(4), 'image/png')
    expect(preview.bodyPreview).toBe('[image/png] 4 bytes')
    expect(preview.bodySize).toBe(4)
    expect(preview.bodyTruncated).toBe(false)
  })
})

describe('isTextContentType', () => {
  it('treats missing content type as text', () => {
    expect(isTextContentType('')).toBe(true)
  })

  it('recognizes json and xml', () => {
    expect(isTextContentType('application/json')).toBe(true)
    expect(isTextContentType('application/xml; charset=utf-8')).toBe(true)
  })

  it('recognizes binary types', () => {
    expect(isTextContentType('image/png')).toBe(false)
    expect(isTextContentType('application/octet-stream')).toBe(false)
  })
})

describe('createLogEntry', () => {
  it('adds id and time', () => {
    const entry = createLogEntry({
      url: 'https://example.com/api',
      method: 'GET',
      action: 'mock',
      status: 200,
      durationMs: 3,
      source: 'page',
      headers: [],
      bodyPreview: '',
      bodySize: 0,
      bodyTruncated: false
    })
    expect(entry.id).toBeTruthy()
    expect(entry.time).toBeGreaterThan(0)
  })
})
