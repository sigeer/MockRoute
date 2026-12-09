import type { TemplateRequest } from './template'

export function buildTemplateRequest(
  url: string,
  method: string,
  headers: Record<string, string>,
  body?: string
): TemplateRequest {
  let path = url
  const query: Record<string, string> = {}
  try {
    const parsed = new URL(url)
    path = parsed.pathname + parsed.search
    parsed.searchParams.forEach((value, key) => {
      query[key] = value
    })
  } catch {
    const idx = url.indexOf('?')
    path = idx >= 0 ? url.slice(idx) : url
  }

  let json: unknown = undefined
  if (body) {
    try {
      json = JSON.parse(body)
    } catch {
      json = undefined
    }
  }

  return { method, url, path, query, headers, body, json }
}
