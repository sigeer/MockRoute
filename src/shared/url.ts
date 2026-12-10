import { normalizeUrl, type MappingMatch } from './matcher'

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

/**
 * 转发目标：
 * - 配置了 target（旧规则）时按原语义使用；
 * - 未配置时与“未命中规则的映射转发”一致：有域名映射则映射到目标域，无映射则使用原始 URL。
 */
export function resolveForwardTarget(
  target: string | undefined,
  preservePath: boolean | undefined,
  originalUrl: string,
  mapping: MappingMatch | null
): string {
  const configured = (target ?? '').trim()
  if (configured) return resolveForwardUrl(configured, originalUrl, preservePath ?? true)
  if (mapping) return joinBaseRest(mapping.to, mapping.rest)
  return originalUrl
}
