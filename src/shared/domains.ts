/**
 * 生效域名（场景级允许列表）。
 *
 * 支持：
 * - `example.com`：仅匹配该主机名
 * - `*.example.com`：匹配 example.com 及其子域名
 * - `*`：所有主机
 * - 也可直接粘贴 URL（https://example.com/api），只取 hostname
 * - 端口在匹配时忽略，`localhost` 可匹配 localhost 的所有端口
 * - 空数组表示该场景不在任何页面生效
 */

export function normalizeDomainPattern(input: string): string | null {
  let text = String(input ?? '')
    .trim()
    .toLowerCase()
  if (!text) return null

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    try {
      text = new URL(text).hostname
    } catch {
      return null
    }
  } else {
    const cut = text.search(/[/?#]/)
    if (cut >= 0) text = text.slice(0, cut)
    if (!text.startsWith('[')) {
      const colon = text.indexOf(':')
      if (colon >= 0) text = text.slice(0, colon)
    }
  }

  if (text === '*') return '*'

  if (text.startsWith('*.')) {
    const base = text.slice(2).replace(/\.+$/, '')
    if (!isValidHost(base)) return null
    return `*.${base}`
  }

  text = text.replace(/\.+$/, '')
  if (!text) return null
  if (!isValidHost(text)) return null
  return text
}

function isValidHost(host: string): boolean {
  if (!host) return false
  // IPv6 字面量
  if (/^\[[0-9a-f:.]+\]$/i.test(host)) return true
  return /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i.test(host)
}

export function normalizeDomainPatterns(inputs: string[]): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  for (const input of inputs) {
    const pattern = normalizeDomainPattern(input)
    if (!pattern || seen.has(pattern)) continue
    seen.add(pattern)
    result.push(pattern)
  }
  return result
}

/** 主机名是否在允许列表中；列表为空表示不匹配任何主机 */
export function isHostAllowed(hostname: string, patterns: string[]): boolean {
  const list = Array.isArray(patterns) ? patterns : []
  if (list.length === 0) return false

  const host = normalizeHostname(hostname)
  if (!host) return false

  for (const input of list) {
    const pattern = normalizeDomainPattern(input)
    if (!pattern) continue
    if (pattern === '*') return true
    if (pattern.startsWith('*.')) {
      const base = pattern.slice(2)
      if (host === base || host.endsWith(`.${base}`)) return true
      continue
    }
    if (host === pattern) return true
  }
  return false
}

function normalizeHostname(hostname: string): string {
  return String(hostname ?? '')
    .trim()
    .toLowerCase()
    .replace(/\.+$/, '')
}

/** 返回匹配得分；-1 表示不匹配。精确域名 > 通配后缀（后缀越长越具体）> '*' */
function hostMatchScore(host: string, patterns: string[]): number {
  let score = -1
  for (const input of patterns) {
    const pattern = normalizeDomainPattern(input)
    if (!pattern) continue
    if (pattern === '*') {
      score = Math.max(score, 1)
    } else if (pattern.startsWith('*.')) {
      const base = pattern.slice(2)
      if (host === base || host.endsWith(`.${base}`)) {
        score = Math.max(score, 1_000_000 + base.length)
      }
    } else if (host === pattern) {
      score = Math.max(score, 2_000_000 + pattern.length)
    }
  }
  return score
}

export interface DomainScoped {
  domains?: string[]
}

/**
 * 按页面主机名选择场景：
 * 1. 没有配置生效域名的场景不会在任何页面生效（跳过）
 * 2. 匹配的场景中，域名最具体者优先（精确 > 更长后缀 > 通配 > '*'）
 * 3. 同等具体程度按场景列表顺序取第一个
 * 4. 没有场景匹配则返回 -1（该页面不启用插件）
 */
export function profileIndexForHost(profiles: DomainScoped[], hostname: string): number {
  const host = normalizeHostname(hostname)
  if (!host) return -1

  let best = -1
  let bestScore = -1

  for (let index = 0; index < profiles.length; index += 1) {
    const domains = normalizeDomainPatterns(profiles[index]?.domains ?? [])
    if (domains.length === 0) continue
    const score = hostMatchScore(host, domains)
    if (score > bestScore) {
      best = index
      bestScore = score
    }
  }

  return best
}

/** 转为 chrome.scripting 内容脚本的 match patterns；空列表返回空数组 */
export function domainPatternsToMatches(patterns: string[]): string[] {
  const normalized = normalizeDomainPatterns(patterns)
  if (normalized.length === 0) return []

  const matches = new Set<string>()
  for (const pattern of normalized) {
    if (pattern === '*') {
      matches.add('*://*/*')
    } else {
      matches.add(`*://${pattern}/*`)
    }
  }
  return Array.from(matches)
}
