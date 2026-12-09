import { normalizeUrl } from './matcher'

/** target 作为基础地址，追加相对路径 rest（不保留前导 /） */
export function joinBaseRest(target: string, rest: string): string {
  const base = target.endsWith('/') ? target : target + '/'
  try {
    return new URL(rest.replace(/^\/+/, ''), base).href
  } catch {
    return target.replace(/\/+$/, '') + '/' + rest.replace(/^\/+/, '')
  }
}

/** forward 动作：保留原 path+query，或使用模板解析后的完整 URL */
export function resolveForwardUrl(
  target: string,
  originalUrl: string,
  preservePath: boolean
): string {
  if (!preservePath) return target
  try {
    const url = new URL(normalizeUrl(originalUrl))
    return joinBaseRest(target, url.pathname + url.search)
  } catch {
    return target
  }
}
