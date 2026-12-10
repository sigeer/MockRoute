import type { MatchCondition, MockRule } from './types'

export interface CompiledRule {
  rule: MockRule
  test: (url: string) => boolean
}

export interface MappingMatch {
  from: string
  to: string
  rest: string
}

/**
 * 规则唯一键：目标域 + 相对路径 + 请求方法。
 * 用于阻止重复规则，以及在 DevTools 中重复点击同一请求时定位已新建的规则。
 */
export function matchKey(match: MatchCondition): string {
  return [
    (match.target ?? '').trim(),
    match.url.trim(),
    [...match.methods].sort().join(',')
  ].join('\u0000')
}

const patternCache = new Map<string, RegExp | null>()

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 去掉 hash，保留 path/query 的原始大小写 */
export function normalizeUrl(raw: string): string {
  try {
    const url = new URL(raw)
    url.hash = ''
    return url.href
  } catch {
    return raw.split('#')[0]
  }
}

export function compilePattern(match: MatchCondition): RegExp | null {
  const key = `${match.type}\u0000${match.caseSensitive ? '1' : '0'}\u0000${match.url}`
  if (patternCache.has(key)) return patternCache.get(key) ?? null

  let compiled: RegExp | null = null
  try {
    if (match.type === 'regex') {
      compiled = new RegExp(match.url, match.caseSensitive ? '' : 'i')
    } else if (match.type === 'wildcard') {
      const source = '^' + escapeRegExp(match.url).replace(/\\\*/g, '.*') + '$'
      compiled = new RegExp(source, match.caseSensitive ? '' : 'i')
    } else {
      compiled = null
    }
  } catch {
    compiled = null
  }
  patternCache.set(key, compiled)
  return compiled
}

export function isValidPattern(match: MatchCondition): boolean {
  if (!match.url.trim()) return false
  if (match.type === 'regex' || match.type === 'wildcard') {
    return compilePattern(match) !== null
  }
  return true
}

export function matchesCondition(
  match: MatchCondition,
  rawUrl: string,
  method: string,
  mapping?: MappingMatch | null
): boolean {
  if (!match.url) return false
  if (match.methods.length > 0 && !(match.methods as string[]).includes(method.toUpperCase())) {
    return false
  }

  const caseSensitive = !!match.caseSensitive

  // “目标域 + 相对路径”模式：只有请求能解析出域名映射，且映射目标与规则目标一致时才匹配
  if (match.target) {
    if (!mapping) return false
    if (normalizeTarget(mapping.to) !== normalizeTarget(match.target)) return false

    const subject = relativeSubject(mapping.rest)
    const a = caseSensitive ? subject : subject.toLowerCase()

    switch (match.type) {
      case 'exact': {
        const pattern = withLeadingSlash(match.url)
        return a === (caseSensitive ? pattern : pattern.toLowerCase())
      }
      case 'prefix': {
        const pattern = withLeadingSlash(match.url)
        return a.startsWith(caseSensitive ? pattern : pattern.toLowerCase())
      }
      case 'wildcard':
      case 'regex': {
        const re = compilePattern(match)
        return !!re && re.test(subject)
      }
      default:
        return false
    }
  }

  const url = normalizeUrl(rawUrl)
  const a = caseSensitive ? url : url.toLowerCase()
  const b = caseSensitive ? match.url : match.url.toLowerCase()

  switch (match.type) {
    case 'exact':
      return a === b
    case 'prefix':
      return a.startsWith(b)
    case 'wildcard':
    case 'regex': {
      const re = compilePattern(match)
      return !!re && re.test(url)
    }
    default:
      return false
  }
}

/** 统一目标域写法：忽略协议/主机大小写与尾部斜杠 */
export function normalizeTarget(value: string): string {
  const text = (value || '').trim()
  if (!text) return ''
  try {
    const url = new URL(text)
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}${url.search}`
  } catch {
    return text.replace(/\/+$/, '').toLowerCase()
  }
}

function relativeSubject(rest: string): string {
  if (!rest) return '/'
  return rest.startsWith('/') ? rest : '/' + rest
}

function withLeadingSlash(value: string): string {
  return value.startsWith('/') ? value : '/' + value
}

export function matchRequest(
  url: string,
  method: string,
  rules: MockRule[],
  mapping?: MappingMatch | null
): MockRule | null {
  // 规则存储按插入顺序追加；查询时倒序，后插入的规则优先生效。
  for (let index = rules.length - 1; index >= 0; index -= 1) {
    const rule = rules[index]
    if (!rule.enabled) continue
    if (matchesCondition(rule.match, url, method, mapping)) return rule
  }
  return null
}

export function matchHostMapping(
  url: string,
  mappings: { enabled: boolean; from: string; to: string }[]
): MappingMatch | null {
  const normalized = normalizeUrl(url)
  const lower = normalized.toLowerCase()

  const candidates = mappings
    .filter((m) => m.enabled && m.from && m.to)
    .map((m) => ({ ...m, fromNormalized: normalizeUrl(m.from).toLowerCase() }))
    .filter((m) => lower.startsWith(m.fromNormalized))
    .sort((a, b) => b.fromNormalized.length - a.fromNormalized.length)

  if (candidates.length === 0) return null
  const best = candidates[0]
  return {
    from: best.from,
    to: best.to,
    rest: normalized.slice(best.fromNormalized.length)
  }
}
