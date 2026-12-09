export interface TemplateRequest {
  method: string
  url: string
  path: string
  query: Record<string, string>
  headers: Record<string, string>
  body?: string
  json?: unknown
}

export interface TemplateContext {
  request: TemplateRequest
  variables: Record<string, string>
  ruleId: string
  counters: Map<string, number>
  now?: Date
  random?: () => number
}

function splitArgs(input: string): string[] {
  const args: string[] = []
  let current = ''
  let quote: string | null = null
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (quote) {
      if (ch === quote) {
        quote = null
      } else if (ch === '\\' && i + 1 < input.length) {
        current += input[++i]
      } else {
        current += ch
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (/\s/.test(ch)) {
      if (current) {
        args.push(current)
        current = ''
      }
    } else {
      current += ch
    }
  }
  if (current) args.push(current)
  return args
}

function pad(n: number, size = 2): string {
  return String(n).padStart(size, '0')
}

function formatDate(date: Date, format: string): string {
  return format
    .replace(/yyyy/g, String(date.getFullYear()))
    .replace(/MM/g, pad(date.getMonth() + 1))
    .replace(/dd/g, pad(date.getDate()))
    .replace(/HH/g, pad(date.getHours()))
    .replace(/mm/g, pad(date.getMinutes()))
    .replace(/ss/g, pad(date.getSeconds()))
    .replace(/SSS/g, pad(date.getMilliseconds(), 3))
}

function randomString(length: number): string {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  let out = ''
  for (let i = 0; i < length; i++) out += chars[Math.floor(Math.random() * chars.length)]
  return out
}

function getByPath(value: unknown, path: string): unknown {
  if (value == null) return undefined
  const parts = path.split('.').filter(Boolean)
  let cur: unknown = value
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object') return undefined
    const idx = /^\d+$/.test(part) ? Number(part) : part
    cur = (cur as Record<string | number, unknown>)[idx]
  }
  return cur
}

function headerValue(headers: Record<string, string>, name: string): string {
  const target = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value
  }
  return ''
}

function evalToken(token: string, ctx: TemplateContext): string {
  const spaceIndex = token.indexOf(' ')
  const command = spaceIndex >= 0 ? token.slice(0, spaceIndex) : token
  const args = spaceIndex >= 0 ? splitArgs(token.slice(spaceIndex + 1)) : []
  const rand = ctx.random ?? Math.random
  const now = ctx.now ?? new Date()

  if (command === 'uuid') {
    return typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
          const r = (rand() * 16) | 0
          const v = c === 'x' ? r : (r & 0x3) | 0x8
          return v.toString(16)
        })
  }
  if (command === 'timestamp') return String(Math.floor(now.getTime() / 1000))
  if (command === 'timestampMs') return String(now.getTime())
  if (command === 'now') return formatDate(now, args[0] || 'yyyy-MM-dd HH:mm:ss')
  if (command === 'randomInt') {
    const min = Number(args[0] ?? 0)
    const max = Number(args[1] ?? 100)
    return String(Math.floor(rand() * (max - min + 1)) + min)
  }
  if (command === 'randomFloat') {
    const min = Number(args[0] ?? 0)
    const max = Number(args[1] ?? 1)
    const precision = Math.max(0, Math.min(10, Number(args[2] ?? 2)))
    return (rand() * (max - min) + min).toFixed(precision)
  }
  if (command === 'randomString') {
    const len = Math.max(1, Math.min(4096, Number(args[0] ?? 8)))
    return randomString(len)
  }
  if (command === 'randomBool') return String(rand() < 0.5)
  if (command === 'pick') return args.length ? args[Math.floor(rand() * args.length)] : ''
  if (command === 'json') return JSON.stringify(args.join(' '))
  if (command === 'counter') {
    const name = args[0] || 'default'
    const key = `${ctx.ruleId}:${name}`
    const next = (ctx.counters.get(key) ?? 0) + 1
    ctx.counters.set(key, next)
    return String(next)
  }
  if (command === 'var') return ctx.variables[args[0]] ?? ''
  if (command === 'request.method') return ctx.request.method
  if (command === 'request.url') return ctx.request.url
  if (command === 'request.path') return ctx.request.path
  if (command === 'request.body') return ctx.request.body ?? ''
  if (command === 'request.header') return headerValue(ctx.request.headers, args[0] || '')
  if (command === 'request.json') {
    const value = getByPath(ctx.request.json, args[0] || '')
    if (value == null) return ''
    return typeof value === 'string' ? value : JSON.stringify(value)
  }
  if (command.startsWith('request.query.')) {
    return ctx.request.query[command.slice('request.query.'.length)] ?? ''
  }
  return ''
}

export function evaluateTemplate(text: string, ctx: TemplateContext): string {
  if (!text || !text.includes('{{')) return text
  return text.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (_whole, token: string) => evalToken(token, ctx))
}
