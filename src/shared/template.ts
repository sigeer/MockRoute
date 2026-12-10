import type { CustomFunction, ResponseBody } from './types'
import {
  ExpressionRuntime,
  validatePlaceholder,
  type ExpressionEnvironment
} from './expression'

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
  /** 当前场景启用的自定义函数 */
  functions?: CustomFunction[]
  ruleId: string
  counters: Map<string, number>
  now?: Date
  random?: () => number
  /** 表达式求值失败时的回调（用于规则测试器展示错误） */
  onExpressionError?: (source: string, error: Error) => void
}

interface TemplateText {
  kind: 'text'
  value: string
}

interface TemplateExpression {
  kind: 'expression'
  source: string
  /** 位于 JSON 字符串内部（仅 JSON 模式使用） */
  inString: boolean
}

type TemplatePart = TemplateText | TemplateExpression

/* ------------------------------------------------------------------ */
/* 旧版指令（保持兼容）                                                */
/* ------------------------------------------------------------------ */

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

function legacyCommand(token: string): string | null {
  const trimmed = token.trim()
  if (!trimmed) return null
  const match = /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)(\s+|$)/.exec(trimmed)
  if (!match) return null
  const command = match[1]
  const isKnown = LEGACY_COMMANDS.has(command) || command.startsWith('request.query.')
  if (!isKnown) return null
  // `randomInt (1, 100)` 这类写法按新表达式处理，而不是旧版空格分隔参数。
  if (trimmed.slice(command.length).trimStart().startsWith('(')) return null
  return command
}

const LEGACY_COMMANDS = new Set([
  'uuid',
  'timestamp',
  'timestampMs',
  'now',
  'randomInt',
  'randomFloat',
  'randomString',
  'randomBool',
  'pick',
  'json',
  'counter',
  'var',
  'request.method',
  'request.url',
  'request.path',
  'request.body',
  'request.header',
  'request.json'
])

function evalLegacyToken(token: string, ctx: TemplateContext): string {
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
    const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
    let out = ''
    for (let i = 0; i < len; i++) out += chars[Math.floor(rand() * chars.length)]
    return out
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

/** 旧版指令的结果如果本身是合法 JSON 字面量，则按原样插入 */
function isJsonLiteral(text: string): boolean {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

/* ------------------------------------------------------------------ */
/* 模板拆分：支持表达式中的花括号与字符串                              */
/* ------------------------------------------------------------------ */

function findPlaceholderEnd(text: string, start: number): number {
  let index = start + 2
  let quote: string | null = null
  let escaped = false
  let depth = 0

  while (index < text.length) {
    const ch = text[index]
    if (quote) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === quote) {
        quote = null
      }
      index++
      continue
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch
    } else if (ch === '{') {
      depth++
    } else if (ch === '}') {
      if (depth > 0) {
        depth--
      } else if (text[index + 1] === '}') {
        return index
      }
    }
    index++
  }
  return -1
}

/**
 * 把模板拆成文本与 {{ 表达式 }}。
 * trackJson 为 true 时会跟踪 JSON 字符串状态，供 JSON 安全的插值使用。
 */
function splitTemplate(text: string, trackJson: boolean): TemplatePart[] {
  const parts: TemplatePart[] = []
  let cursor = 0
  let plain = ''
  let inString = false
  let escaped = false

  const pushText = () => {
    if (plain) {
      parts.push({ kind: 'text', value: plain })
      plain = ''
    }
  }

  while (cursor < text.length) {
    if (text.startsWith('{{', cursor)) {
      const end = findPlaceholderEnd(text, cursor)
      if (end >= 0) {
        pushText()
        parts.push({
          kind: 'expression',
          source: text.slice(cursor + 2, end).trim(),
          inString
        })
        cursor = end + 2
        continue
      }
    }

    const ch = text[cursor]
    if (trackJson) {
      if (inString) {
        if (escaped) {
          escaped = false
        } else if (ch === '\\') {
          escaped = true
        } else if (ch === '"') {
          inString = false
        }
      } else if (ch === '"') {
        inString = true
      }
    }
    plain += ch
    cursor++
  }
  pushText()
  return parts
}

/* ------------------------------------------------------------------ */
/* 值转换                                                              */
/* ------------------------------------------------------------------ */

function textValue(value: unknown): string {
  if (value === undefined) return ''
  if (value === null) return 'null'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value)
  }
  if (typeof value === 'function') return ''
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return String(value)
  }
}

function jsonValueText(value: unknown): string {
  if (value === undefined || typeof value === 'function') return 'null'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null'
  if (typeof value === 'bigint') return JSON.stringify(String(value))
  if (value === null || typeof value === 'boolean') return String(value)
  if (typeof value === 'string') return JSON.stringify(value)
  try {
    return JSON.stringify(value) ?? 'null'
  } catch {
    return 'null'
  }
}

function jsonStringContent(value: unknown): string {
  const text = textValue(value)
  const quoted = JSON.stringify(text)
  return quoted ? quoted.slice(1, -1) : ''
}

/* ------------------------------------------------------------------ */
/* 对外 API                                                            */
/* ------------------------------------------------------------------ */

function expressionEnvironment(ctx: TemplateContext): ExpressionEnvironment {
  return {
    request: ctx.request,
    functions: ctx.functions ?? [],
    counters: ctx.counters,
    ruleId: ctx.ruleId,
    now: ctx.now,
    random: ctx.random
  }
}

function reportExpressionError(source: string, error: unknown, ctx: TemplateContext): void {
  ctx.onExpressionError?.(
    source,
    error instanceof Error ? error : new Error(String(error))
  )
}

/** 普通文本模板：{{ 表达式 }} 的结果按文本插入 */
export function evaluateTemplate(text: string, ctx: TemplateContext): string {
  if (!text || !text.includes('{{')) return text
  const runtime = new ExpressionRuntime(expressionEnvironment(ctx))
  const parts = splitTemplate(text, false)

  return parts
    .map((part) => {
      if (part.kind === 'text') return part.value
      if (!part.source) return ''
      const command = legacyCommand(part.source)
      if (command) return evalLegacyToken(part.source, ctx)
      try {
        return textValue(runtime.evaluatePlaceholder(part.source))
      } catch (error) {
        reportExpressionError(part.source, error, ctx)
        return ''
      }
    })
    .join('')
}

/**
 * JSON 模板：{{ 表达式 }} 会按 JSON 值插入。
 * - 位于 JSON 字符串内部时，按字符串内容转义后插入
 * - 位于值位置时，字符串会加上引号，对象/数组会序列化为 JSON
 */
export function evaluateJsonTemplate(text: string, ctx: TemplateContext): string {
  if (!text || !text.includes('{{')) return text
  const runtime = new ExpressionRuntime(expressionEnvironment(ctx))
  const parts = splitTemplate(text, true)

  let output = ''
  for (const part of parts) {
    if (part.kind === 'text') {
      output += part.value
      continue
    }
    if (!part.source) continue

    const command = legacyCommand(part.source)
    if (command) {
      const raw = evalLegacyToken(part.source, ctx)
      if (part.inString) {
        output += jsonStringContent(raw)
      } else if (command === 'json' || isJsonLiteral(raw)) {
        output += raw
      } else {
        output += jsonValueText(raw)
      }
      continue
    }

    let value: unknown
    try {
      value = runtime.evaluatePlaceholder(part.source)
    } catch (error) {
      reportExpressionError(part.source, error, ctx)
      output += part.inString ? '' : 'null'
      continue
    }
    output += part.inString ? jsonStringContent(value) : jsonValueText(value)
  }
  return output
}

/** 按响应体类型选择普通文本模板或 JSON 模板 */
export function evaluateBodyContent(
  type: ResponseBody['type'] | string,
  text: string,
  ctx: TemplateContext
): string {
  return type === 'json' ? evaluateJsonTemplate(text, ctx) : evaluateTemplate(text, ctx)
}

/**
 * 格式化包含 {{ 表达式 }} 的 JSON。
 * 先把表达式替换成唯一标记，格式化后再还原；返回 null 表示 JSON 无效。
 */
export function formatJsonTemplate(text: string): string | null {
  if (!text.trim()) return ''
  const parts = splitTemplate(text, true)
  const nonce = `__MOCKROUTE_TPL_${Math.random().toString(36).slice(2)}_`
  const markers: Array<{ marker: string; source: string; inString: boolean }> = []

  let replaced = ''
  let index = 0
  for (const part of parts) {
    if (part.kind === 'text') {
      replaced += part.value
      continue
    }
    const marker = `${nonce}${index++}__`
    markers.push({ marker, source: part.source, inString: part.inString })
    replaced += part.inString ? marker : JSON.stringify(marker)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(replaced)
  } catch {
    return null
  }

  let formatted = JSON.stringify(parsed, null, 2)

  // 先还原值位置的标记（带引号），再还原字符串内部的标记，避免交叉替换。
  for (const item of markers) {
    if (!item.inString) {
      formatted = formatted.split(JSON.stringify(item.marker)).join(`{{${item.source}}}`)
    }
  }
  for (const item of markers) {
    if (item.inString) {
      formatted = formatted.split(item.marker).join(`{{${item.source}}}`)
    }
  }
  return formatted
}

export function isValidJsonTemplate(text: string): boolean {
  return formatJsonTemplate(text) !== null
}

/** 校验文本中所有 {{ }} 占位符（旧版指令保持兼容） */
export function validateTemplateExpressions(text: string): string | null {
  if (!text || !text.includes('{{')) return null
  const parts = splitTemplate(text, false)
  for (const part of parts) {
    if (part.kind !== 'expression' || !part.source) continue
    if (legacyCommand(part.source)) continue
    const error = validatePlaceholder(part.source)
    if (error) return `{{${part.source}}}：${error}`
  }
  return null
}
