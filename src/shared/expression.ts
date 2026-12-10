import type { CustomFunction } from './types'
import type { TemplateRequest } from './template'

/**
 * 轻量、无 eval 的 JS 表达式解释器。
 *
 * 支持：
 * - 字面量：数字、字符串、true/false/null/undefined、数组、对象
 * - 运算：+ - * / % **、比较、==/===、&& || ??、!、三元、typeof
 * - 属性访问、下标、函数调用、箭头函数
 * - 自定义函数的函数体：表达式，或少量语句（const/let/var、return、if/else、块）
 *
 * 不支持：赋值、循环、类、new、async、正则字面量、任意全局对象。
 * 解释器只访问内置白名单运行时，因此可以在 MV3 Service Worker、设置页和页面主世界中安全运行。
 */

export interface ExpressionEnvironment {
  request?: TemplateRequest
  functions?: CustomFunction[]
  counters?: Map<string, number>
  ruleId?: string
  now?: Date
  random?: () => number
}

export class TemplateExpressionError extends Error {}

/* ------------------------------------------------------------------ */
/* Tokenizer                                                           */
/* ------------------------------------------------------------------ */

type TokenType = 'number' | 'string' | 'identifier' | 'punct' | 'eof'

interface Token {
  type: TokenType
  value: string
  start: number
  end: number
  line: number
}

const PUNCTUATORS = [
  '===',
  '!==',
  '**=',
  '=>',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '??',
  '?.',
  '**',
  '+',
  '-',
  '*',
  '/',
  '%',
  '!',
  '<',
  '>',
  '=',
  '?',
  ':',
  ',',
  '.',
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
  ';'
]

function isIdentifierStart(ch: string): boolean {
  return /[A-Za-z_$]/.test(ch)
}

function isIdentifierPart(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch)
}

function decodeEscape(source: string, index: number): { value: string; next: number } {
  const ch = source[index]
  switch (ch) {
    case 'n':
      return { value: '\n', next: index + 1 }
    case 'r':
      return { value: '\r', next: index + 1 }
    case 't':
      return { value: '\t', next: index + 1 }
    case 'b':
      return { value: '\b', next: index + 1 }
    case 'f':
      return { value: '\f', next: index + 1 }
    case 'v':
      return { value: '\v', next: index + 1 }
    case '0':
      return { value: '\0', next: index + 1 }
    case '\\':
    case "'":
    case '"':
    case '`':
      return { value: ch, next: index + 1 }
    case 'x': {
      const hex = source.slice(index + 1, index + 3)
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        return { value: String.fromCharCode(parseInt(hex, 16)), next: index + 3 }
      }
      return { value: 'x', next: index + 1 }
    }
    case 'u': {
      const hex = source.slice(index + 1, index + 5)
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        return { value: String.fromCharCode(parseInt(hex, 16)), next: index + 5 }
      }
      return { value: 'u', next: index + 1 }
    }
    case '\n':
      return { value: '', next: index + 1 }
    default:
      return { value: ch ?? '', next: index + 1 }
  }
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = []
  let pos = 0
  let line = 1

  while (pos < source.length) {
    const ch = source[pos]

    if (ch === '\n') {
      line++
      pos++
      continue
    }
    if (/\s/.test(ch)) {
      pos++
      continue
    }

    // 注释
    if (ch === '/' && source[pos + 1] === '/') {
      while (pos < source.length && source[pos] !== '\n') pos++
      continue
    }
    if (ch === '/' && source[pos + 1] === '*') {
      pos += 2
      while (pos < source.length && !(source[pos] === '*' && source[pos + 1] === '/')) {
        if (source[pos] === '\n') line++
        pos++
      }
      pos = Math.min(source.length, pos + 2)
      continue
    }

    const start = pos
    const startLine = line

    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      pos++
      let value = ''
      let closed = false
      while (pos < source.length) {
        const current = source[pos]
        if (current === '\\') {
          const decoded = decodeEscape(source, pos + 1)
          value += decoded.value
          pos = decoded.next
          continue
        }
        if (current === quote) {
          pos++
          closed = true
          break
        }
        if (current === '\n') line++
        value += current
        pos++
      }
      if (!closed) {
        throw new TemplateExpressionError(`字符串没有闭合（第 ${start + 1} 个字符）`)
      }
      tokens.push({ type: 'string', value, start, end: pos, line: startLine })
      continue
    }

    if (/\d/.test(ch) || (ch === '.' && /\d/.test(source[pos + 1] ?? ''))) {
      const match = /^(?:0[xX][0-9a-fA-F]+|0[bB][01]+|0[oO][0-7]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(
        source.slice(pos)
      )
      if (!match) {
        throw new TemplateExpressionError(`无法识别数字（第 ${start + 1} 个字符）`)
      }
      pos += match[0].length
      tokens.push({ type: 'number', value: match[0], start, end: pos, line: startLine })
      continue
    }

    if (isIdentifierStart(ch)) {
      pos++
      while (pos < source.length && isIdentifierPart(source[pos])) pos++
      tokens.push({
        type: 'identifier',
        value: source.slice(start, pos),
        start,
        end: pos,
        line: startLine
      })
      continue
    }

    let matched = ''
    for (const punctuator of PUNCTUATORS) {
      if (source.startsWith(punctuator, pos)) {
        matched = punctuator
        break
      }
    }
    if (!matched) {
      throw new TemplateExpressionError(
        `无法识别的字符“${ch}”（第 ${start + 1} 个字符）`
      )
    }
    pos += matched.length
    tokens.push({ type: 'punct', value: matched, start, end: pos, line: startLine })
  }

  tokens.push({ type: 'eof', value: '', start: source.length, end: source.length, line })
  return tokens
}

/* ------------------------------------------------------------------ */
/* AST                                                                 */
/* ------------------------------------------------------------------ */

interface LiteralNode {
  type: 'literal'
  value: unknown
}

interface IdentifierNode {
  type: 'identifier'
  name: string
}

interface ArrayNode {
  type: 'array'
  elements: ExpressionNode[]
}

interface ObjectNode {
  type: 'object'
  entries: Array<{ key: string; value: ExpressionNode }>
}

interface UnaryNode {
  type: 'unary'
  op: string
  argument: ExpressionNode
}

interface BinaryNode {
  type: 'binary'
  op: string
  left: ExpressionNode
  right: ExpressionNode
}

interface LogicalNode {
  type: 'logical'
  op: string
  left: ExpressionNode
  right: ExpressionNode
}

interface ConditionalNode {
  type: 'conditional'
  test: ExpressionNode
  consequent: ExpressionNode
  alternate: ExpressionNode
}

interface MemberNode {
  type: 'member'
  object: ExpressionNode
  property: ExpressionNode
  computed: boolean
  optional: boolean
}

interface CallNode {
  type: 'call'
  callee: ExpressionNode
  args: ExpressionNode[]
  optional: boolean
}

interface ArrowNode {
  type: 'arrow'
  params: string[]
  body: ExpressionNode
}

type ExpressionNode =
  | LiteralNode
  | IdentifierNode
  | ArrayNode
  | ObjectNode
  | UnaryNode
  | BinaryNode
  | LogicalNode
  | ConditionalNode
  | MemberNode
  | CallNode
  | ArrowNode

type StatementNode =
  | { type: 'variable'; name: string; value: ExpressionNode }
  | { type: 'return'; value: ExpressionNode | null }
  | { type: 'if'; test: ExpressionNode; consequent: StatementNode; alternate?: StatementNode }
  | { type: 'block'; body: StatementNode[] }
  | { type: 'expression'; expression: ExpressionNode }

export type ParsedFunctionBody =
  | { kind: 'expression'; expression: ExpressionNode }
  | { kind: 'statements'; statements: StatementNode[] }

function isGlobalPath(node: ExpressionNode): boolean {
  if (node.type === 'identifier') return true
  if (node.type === 'member') {
    if (node.optional) return false
    if (node.computed && node.property.type !== 'literal') return false
    return isGlobalPath(node.object)
  }
  return false
}

function isPlaceholderArgument(node: ExpressionNode): boolean {
  if (node.type === 'literal') return true
  if (isGlobalPath(node)) return true
  if (node.type === 'unary' && (node.op === '-' || node.op === '+')) {
    return node.argument.type === 'literal' && typeof node.argument.value === 'number'
  }
  if (node.type === 'call') return isPlaceholderCall(node)
  return false
}

function isPlaceholderCall(node: CallNode): boolean {
  if (node.optional) return false
  if (node.callee.type !== 'identifier' && !isGlobalPath(node.callee)) return false
  return node.args.every(isPlaceholderArgument)
}

function placeholderShapeError(node: ExpressionNode): string | null {
  if (node.type === 'call') {
    return isPlaceholderCall(node)
      ? null
      : '只能调用函数，参数只能使用字面量、全局变量或函数调用'
  }
  if (isGlobalPath(node)) return null
  return '只能写函数调用或全局变量，例如 randomInt(1, 100)、request.query.page、Math.PI'
}

/* ------------------------------------------------------------------ */
/* Parser                                                              */
/* ------------------------------------------------------------------ */

class Parser {
  private tokens: Token[]
  private index = 0
  private previous: Token

  constructor(source: string) {
    this.tokens = tokenize(source)
    this.previous = this.tokens[0]
  }

  private get current(): Token {
    return this.tokens[this.index]
  }

  private peek(offset: number): Token {
    return this.tokens[Math.min(this.tokens.length - 1, this.index + offset)]
  }

  private advance(): Token {
    const token = this.current
    if (token.type !== 'eof') this.index++
    this.previous = token
    return token
  }

  private checkValue(value: string): boolean {
    return this.current.value === value && this.current.type !== 'string'
  }

  private atEnd(): boolean {
    return this.current.type === 'eof'
  }

  private matchValue(value: string): boolean {
    if (!this.checkValue(value)) return false
    this.advance()
    return true
  }

  private expectValue(value: string): Token {
    if (!this.checkValue(value)) {
      throw this.error(`应为“${value}”`)
    }
    return this.advance()
  }

  private expectIdentifier(): string {
    if (this.current.type !== 'identifier') {
      throw this.error('应为标识符')
    }
    return this.advance().value
  }

  private error(message: string): TemplateExpressionError {
    return new TemplateExpressionError(`${message}（第 ${this.current.start + 1} 个字符）`)
  }

  parseExpressionOnly(): ExpressionNode {
    const expression = this.parseExpression()
    if (this.current.type !== 'eof') {
      throw this.error('表达式后存在多余内容')
    }
    return expression
  }

  parseFunctionBody(): ParsedFunctionBody {
    // 先尝试按单个表达式解析，这样 { id: 1 } 这类对象字面量不会被当成语句块。
    const expressionParser = new Parser(this.sourceSnapshot)
    try {
      const expression = expressionParser.parseExpressionOnly()
      return { kind: 'expression', expression }
    } catch {
      // 继续尝试语句
    }

    const statements: StatementNode[] = []
    while (this.current.type !== 'eof') {
      if (this.matchValue(';')) continue
      statements.push(this.parseStatement())
      this.consumeStatementEnd()
    }
    return { kind: 'statements', statements }
  }

  private sourceSnapshot = ''

  static fromSource(source: string): Parser {
    const parser = new Parser(source)
    parser.sourceSnapshot = source
    return parser
  }

  parseStatement(): StatementNode {
    if (this.current.type === 'identifier') {
      const keyword = this.current.value
      if (keyword === 'const' || keyword === 'let' || keyword === 'var') {
        this.advance()
        const name = this.expectIdentifier()
        this.expectValue('=')
        const value = this.parseExpression()
        return { type: 'variable', name, value }
      }
      if (keyword === 'return') {
        this.advance()
        if (
          this.atEnd() ||
          this.checkValue(';') ||
          this.checkValue('}')
        ) {
          return { type: 'return', value: null }
        }
        return { type: 'return', value: this.parseExpression() }
      }
      if (keyword === 'if') {
        this.advance()
        this.expectValue('(')
        const test = this.parseExpression()
        this.expectValue(')')
        const consequent = this.parseStatement()
        this.consumeStatementEnd()
        let alternate: StatementNode | undefined
        if (this.current.type === 'identifier' && this.current.value === 'else') {
          this.advance()
          alternate = this.parseStatement()
        }
        return { type: 'if', test, consequent, alternate }
      }
    }

    if (this.checkValue('{')) {
      return this.parseBlock()
    }

    return { type: 'expression', expression: this.parseExpression() }
  }

  private parseBlock(): StatementNode {
    this.expectValue('{')
    const body: StatementNode[] = []
    while (!this.checkValue('}') && this.current.type !== 'eof') {
      if (this.matchValue(';')) continue
      body.push(this.parseStatement())
      this.consumeStatementEnd()
    }
    this.expectValue('}')
    return { type: 'block', body }
  }

  private consumeStatementEnd(): void {
    if (this.matchValue(';')) return
    if (this.current.type === 'eof' || this.checkValue('}')) return
    if (this.current.type === 'identifier' && this.current.value === 'else') return
    if (this.current.line > this.previous.line) return
    throw this.error('语句之间需要分号或换行')
  }

  private parseExpression(): ExpressionNode {
    return this.parseConditional()
  }

  private parseConditional(): ExpressionNode {
    const test = this.parseLogicalOr()
    if (!this.matchValue('?')) return test
    const consequent = this.parseExpression()
    this.expectValue(':')
    const alternate = this.parseExpression()
    return { type: 'conditional', test, consequent, alternate }
  }

  private parseLogicalOr(): ExpressionNode {
    let left = this.parseNullish()
    while (this.checkValue('||')) {
      this.advance()
      left = { type: 'logical', op: '||', left, right: this.parseNullish() }
    }
    return left
  }

  private parseNullish(): ExpressionNode {
    let left = this.parseLogicalAnd()
    while (this.checkValue('??')) {
      this.advance()
      left = { type: 'logical', op: '??', left, right: this.parseLogicalAnd() }
    }
    return left
  }

  private parseLogicalAnd(): ExpressionNode {
    let left = this.parseEquality()
    while (this.checkValue('&&')) {
      this.advance()
      left = { type: 'logical', op: '&&', left, right: this.parseEquality() }
    }
    return left
  }

  private parseEquality(): ExpressionNode {
    let left = this.parseRelational()
    while (
      this.checkValue('==') ||
      this.checkValue('!=') ||
      this.checkValue('===') ||
      this.checkValue('!==')
    ) {
      const op = this.advance().value
      left = { type: 'binary', op, left, right: this.parseRelational() }
    }
    return left
  }

  private parseRelational(): ExpressionNode {
    let left = this.parseAdditive()
    while (
      this.checkValue('<') ||
      this.checkValue('>') ||
      this.checkValue('<=') ||
      this.checkValue('>=')
    ) {
      const op = this.advance().value
      left = { type: 'binary', op, left, right: this.parseAdditive() }
    }
    return left
  }

  private parseAdditive(): ExpressionNode {
    let left = this.parseMultiplicative()
    while (this.checkValue('+') || this.checkValue('-')) {
      const op = this.advance().value
      left = { type: 'binary', op, left, right: this.parseMultiplicative() }
    }
    return left
  }

  private parseMultiplicative(): ExpressionNode {
    let left = this.parseExponent()
    while (this.checkValue('*') || this.checkValue('/') || this.checkValue('%')) {
      const op = this.advance().value
      left = { type: 'binary', op, left, right: this.parseExponent() }
    }
    return left
  }

  private parseExponent(): ExpressionNode {
    const left = this.parseUnary()
    if (!this.matchValue('**')) return left
    return { type: 'binary', op: '**', left, right: this.parseExponent() }
  }

  private parseUnary(): ExpressionNode {
    if (
      this.checkValue('!') ||
      this.checkValue('-') ||
      this.checkValue('+') ||
      (this.current.type === 'identifier' && this.current.value === 'typeof')
    ) {
      const op = this.advance().value
      return { type: 'unary', op, argument: this.parseUnary() }
    }
    return this.parsePostfix()
  }

  private parsePostfix(): ExpressionNode {
    let node = this.parsePrimary()
    for (;;) {
      if (this.matchValue('.')) {
        const name = this.expectIdentifier()
        node = {
          type: 'member',
          object: node,
          property: { type: 'literal', value: name },
          computed: false,
          optional: false
        }
        continue
      }
      if (this.checkValue('?.')) {
        this.advance()
        if (this.matchValue('(')) {
          const args = this.parseArguments()
          node = { type: 'call', callee: node, args, optional: true }
          continue
        }
        if (this.matchValue('[')) {
          const property = this.parseExpression()
          this.expectValue(']')
          node = {
            type: 'member',
            object: node,
            property,
            computed: true,
            optional: true
          }
          continue
        }
        const name = this.expectIdentifier()
        node = {
          type: 'member',
          object: node,
          property: { type: 'literal', value: name },
          computed: false,
          optional: true
        }
        continue
      }
      if (this.matchValue('[')) {
        const property = this.parseExpression()
        this.expectValue(']')
        node = {
          type: 'member',
          object: node,
          property,
          computed: true,
          optional: false
        }
        continue
      }
      if (this.matchValue('(')) {
        const args = this.parseArguments()
        node = { type: 'call', callee: node, args, optional: false }
        continue
      }
      break
    }
    return node
  }

  private parseArguments(): ExpressionNode[] {
    const args: ExpressionNode[] = []
    if (this.matchValue(')')) return args
    for (;;) {
      args.push(this.parseExpression())
      if (this.matchValue(',')) {
        if (this.matchValue(')')) break
        continue
      }
      this.expectValue(')')
      break
    }
    return args
  }

  private parsePrimary(): ExpressionNode {
    const token = this.current
    if (token.type === 'number') {
      this.advance()
      const value = token.value
      if (/^0[xX]/.test(value)) {
        return { type: 'literal', value: parseInt(value.slice(2), 16) }
      }
      if (/^0[bB]/.test(value)) {
        return { type: 'literal', value: parseInt(value.slice(2), 2) }
      }
      if (/^0[oO]/.test(value)) {
        return { type: 'literal', value: parseInt(value.slice(2), 8) }
      }
      return { type: 'literal', value: Number(value) }
    }
    if (token.type === 'string') {
      this.advance()
      return { type: 'literal', value: token.value }
    }
    if (token.type === 'identifier') {
      if (token.value === 'true') {
        this.advance()
        return { type: 'literal', value: true }
      }
      if (token.value === 'false') {
        this.advance()
        return { type: 'literal', value: false }
      }
      if (token.value === 'null') {
        this.advance()
        return { type: 'literal', value: null }
      }
      if (token.value === 'undefined') {
        this.advance()
        return { type: 'literal', value: undefined }
      }
      if (this.peek(1).value === '=>') {
        const param = this.advance().value
        this.advance() // =>
        return { type: 'arrow', params: [param], body: this.parseExpression() }
      }
    }

    if (this.checkValue('(')) {
      const arrow = this.tryParseArrow()
      if (arrow) return arrow
      this.advance()
      const expression = this.parseExpression()
      this.expectValue(')')
      return expression
    }

    if (this.checkValue('[')) {
      this.advance()
      const elements: ExpressionNode[] = []
      if (this.matchValue(']')) return { type: 'array', elements }
      for (;;) {
        elements.push(this.parseExpression())
        if (this.matchValue(',')) {
          if (this.matchValue(']')) break
          continue
        }
        this.expectValue(']')
        break
      }
      return { type: 'array', elements }
    }

    if (this.checkValue('{')) {
      this.advance()
      const entries: Array<{ key: string; value: ExpressionNode }> = []
      if (this.matchValue('}')) return { type: 'object', entries }
      for (;;) {
        let key: string
        if (
          this.current.type === 'identifier' ||
          this.current.type === 'string' ||
          this.current.type === 'number'
        ) {
          key = this.advance().value
        } else {
          throw this.error('对象属性名无效')
        }
        let value: ExpressionNode
        if (this.matchValue(':')) {
          value = this.parseExpression()
        } else if (
          isValidIdentifier(key) &&
          (this.checkValue(',') || this.checkValue('}'))
        ) {
          // 简写属性 { id, name }
          value = { type: 'identifier', name: key }
        } else {
          throw this.error('对象属性后应为“:”')
        }
        entries.push({ key, value })
        if (this.matchValue(',')) {
          if (this.matchValue('}')) break
          continue
        }
        this.expectValue('}')
        break
      }
      return { type: 'object', entries }
    }

    if (token.type === 'identifier') {
      this.advance()
      return { type: 'identifier', name: token.value }
    }

    throw this.error('缺少表达式')
  }

  private tryParseArrow(): ExpressionNode | null {
    const saveIndex = this.index
    const savePrevious = this.previous

    if (this.current.type === 'identifier' && this.peek(1).value === '=>') {
      const param = this.advance().value
      this.advance() // =>
      return { type: 'arrow', params: [param], body: this.parseExpression() }
    }

    if (!this.checkValue('(')) return null
    this.advance()
    const params: string[] = []
    if (!this.checkValue(')')) {
      for (;;) {
        if (this.current.type !== 'identifier') {
          this.index = saveIndex
          this.previous = savePrevious
          return null
        }
        params.push(this.advance().value)
        if (this.matchValue(',')) continue
        break
      }
    }
    if (!this.checkValue(')') || this.peek(1).value !== '=>') {
      this.index = saveIndex
      this.previous = savePrevious
      return null
    }
    this.advance() // )
    this.advance() // =>
    return { type: 'arrow', params, body: this.parseExpression() }
  }
}

/* ------------------------------------------------------------------ */
/* Runtime                                                             */
/* ------------------------------------------------------------------ */

const DANGEROUS_PROPERTIES = new Set([
  '__proto__',
  'prototype',
  'constructor',
  'caller',
  'callee',
  'arguments'
])

const ARRAY_METHODS = new Set([
  'at',
  'concat',
  'every',
  'filter',
  'find',
  'findIndex',
  'flat',
  'forEach',
  'includes',
  'indexOf',
  'join',
  'map',
  'reduce',
  'reduceRight',
  'slice',
  'some'
])

const STRING_METHODS = new Set([
  'at',
  'charAt',
  'charCodeAt',
  'concat',
  'endsWith',
  'includes',
  'indexOf',
  'lastIndexOf',
  'padEnd',
  'padStart',
  'repeat',
  'replace',
  'replaceAll',
  'slice',
  'split',
  'startsWith',
  'substring',
  'toLowerCase',
  'toUpperCase',
  'trim',
  'trimEnd',
  'trimStart'
])

class Scope {
  private values = new Map<string, unknown>()

  constructor(private parent: Scope | null = null) {}

  get(name: string): { found: boolean; value: unknown } {
    if (this.values.has(name)) return { found: true, value: this.values.get(name) }
    if (this.parent) return this.parent.get(name)
    return { found: false, value: undefined }
  }

  set(name: string, value: unknown): void {
    this.values.set(name, value)
  }

  child(): Scope {
    return new Scope(this)
  }
}

interface InterpretedFunction {
  kind: 'interpreted'
  params: string[]
  bodySource?: string
  body?: ParsedFunctionBody
  closure: Scope
  name?: string
}

interface NativeFunction {
  kind: 'native'
  name: string
  fn: (...args: unknown[]) => unknown
}

class ReturnSignal {
  constructor(public value: unknown) {}
}

function isInterpretedFunction(value: unknown): value is InterpretedFunction {
  return !!value && typeof value === 'object' && (value as InterpretedFunction).kind === 'interpreted'
}

function isNativeFunction(value: unknown): value is NativeFunction {
  return !!value && typeof value === 'object' && (value as NativeFunction).kind === 'native'
}

function isCallable(value: unknown): value is InterpretedFunction | NativeFunction {
  return isInterpretedFunction(value) || isNativeFunction(value)
}

const expressionCache = new Map<string, ExpressionNode>()
const functionBodyCache = new Map<string, ParsedFunctionBody>()
const CACHE_LIMIT = 512

function cacheSet<T>(cache: Map<string, T>, key: string, value: T): T {
  if (cache.size >= CACHE_LIMIT) cache.clear()
  cache.set(key, value)
  return value
}

function parseExpression(source: string): ExpressionNode {
  const cached = expressionCache.get(source)
  if (cached) return cached
  const parser = Parser.fromSource(source)
  return cacheSet(expressionCache, source, parser.parseExpressionOnly())
}

function parseFunctionBody(source: string): ParsedFunctionBody {
  const cached = functionBodyCache.get(source)
  if (cached) return cached
  const parser = Parser.fromSource(source)
  return cacheSet(functionBodyCache, source, parser.parseFunctionBody())
}

function pad(n: number, size = 2): string {
  return String(n).padStart(size, '0')
}

export function formatDate(date: Date, format: string): string {
  return format
    .replace(/yyyy/g, String(date.getFullYear()))
    .replace(/MM/g, pad(date.getMonth() + 1))
    .replace(/dd/g, pad(date.getDate()))
    .replace(/HH/g, pad(date.getHours()))
    .replace(/mm/g, pad(date.getMinutes()))
    .replace(/ss/g, pad(date.getSeconds()))
    .replace(/SSS/g, pad(date.getMilliseconds(), 3))
}
export class ExpressionRuntime {
  private base = new Scope()
  private callDepth = 0
  private random: () => number
  private nowDate: Date

  constructor(private env: ExpressionEnvironment) {
    this.random = env.random ?? Math.random
    this.nowDate = env.now ?? new Date()
    this.installBuiltins()
    this.installCustomFunctions()
  }

  private installBuiltins(): void {
    const set = (name: string, value: unknown) => this.base.set(name, value)

    const helper = (name: string, fn: (...args: unknown[]) => unknown): NativeFunction => ({
      kind: 'native',
      name,
      fn
    })

    set(
      'Math',
      {
        E: Math.E,
        PI: Math.PI,
        abs: helper('Math.abs', (value: unknown) => Math.abs(Number(value))),
        ceil: helper('Math.ceil', (value: unknown) => Math.ceil(Number(value))),
        floor: helper('Math.floor', (value: unknown) => Math.floor(Number(value))),
        max: helper('Math.max', (...values: unknown[]) => Math.max(...values.map(Number))),
        min: helper('Math.min', (...values: unknown[]) => Math.min(...values.map(Number))),
        pow: helper('Math.pow', (base: unknown, exponent: unknown) =>
          Math.pow(Number(base), Number(exponent))
        ),
        random: helper('Math.random', (...args: unknown[]) => {
          if (args.length >= 2) {
            const min = Number(args[0])
            const max = Number(args[1])
            return this.random() * (max - min) + min
          }
          return this.random()
        }),
        randomInt: helper('Math.randomInt', (min: unknown, max: unknown) =>
          this.randomInt(Number(min), Number(max))
        ),
        round: helper('Math.round', (value: unknown) => Math.round(Number(value))),
        sign: helper('Math.sign', (value: unknown) => Math.sign(Number(value))),
        sqrt: helper('Math.sqrt', (value: unknown) => Math.sqrt(Number(value))),
        trunc: helper('Math.trunc', (value: unknown) => Math.trunc(Number(value)))
      }
    )

    set('JSON', {
      parse: helper('JSON.parse', (value: unknown) => JSON.parse(String(value))),
      stringify: helper('JSON.stringify', (value: unknown, replacer?: unknown, space?: unknown) =>
        JSON.stringify(value, replacer as never, space as never)
      )
    })

    set('Object', {
      keys: helper('Object.keys', (value: unknown) =>
        value && typeof value === 'object' ? Object.keys(value) : []
      ),
      values: helper('Object.values', (value: unknown) =>
        value && typeof value === 'object' ? Object.values(value) : []
      ),
      entries: helper('Object.entries', (value: unknown) =>
        value && typeof value === 'object' ? Object.entries(value) : []
      )
    })

    set('Array', {
      isArray: helper('Array.isArray', Array.isArray)
    })

    set('Date', {
      now: helper('Date.now', () => this.nowDate.getTime())
    })

    set('String', helper('String', (value: unknown) => String(value ?? '')))
    set('Number', helper('Number', (value: unknown) => Number(value)))
    set('Boolean', helper('Boolean', (value: unknown) => Boolean(value)))
    set('parseInt', helper('parseInt', (value: unknown, radix: unknown) => parseInt(String(value), Number(radix) || 10)))
    set('parseFloat', helper('parseFloat', (value: unknown) => parseFloat(String(value))))
    set('isNaN', helper('isNaN', (value: unknown) => Number.isNaN(Number(value))))

    set('uuid', helper('uuid', () => this.uuid()))
    set('timestamp', helper('timestamp', () => Math.floor(this.nowDate.getTime() / 1000)))
    set('timestampMs', helper('timestampMs', () => this.nowDate.getTime()))
    set('now', helper('now', (format?: unknown) =>
      formatDate(this.nowDate, typeof format === 'string' && format ? format : 'yyyy-MM-dd HH:mm:ss')
    ))
    set('randomInt', helper('randomInt', (min: unknown, max: unknown) =>
      this.randomInt(Number(min), Number(max))
    ))
    set('randomFloat', helper('randomFloat', (min: unknown, max: unknown, precision: unknown) => {
      const low = Number(min ?? 0)
      const high = Number(max ?? 1)
      const digits = Math.max(0, Math.min(10, Number(precision ?? 2)))
      return Number((this.random() * (high - low) + low).toFixed(digits))
    }))
    set('randomString', helper('randomString', (length: unknown) => {
      const size = Math.max(1, Math.min(4096, Number(length ?? 8)))
      const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
      let out = ''
      for (let i = 0; i < size; i++) out += chars[Math.floor(this.random() * chars.length)]
      return out
    }))
    set('randomBool', helper('randomBool', () => this.random() < 0.5))
    set('pick', helper('pick', (...args: unknown[]) =>
      args.length ? args[Math.floor(this.random() * args.length)] : ''
    ))
    set('counter', helper('counter', (name: unknown) => {
      const key = `${this.env.ruleId ?? 'global'}:${String(name ?? 'default')}`
      const counters = this.env.counters ?? new Map<string, number>()
      const next = (counters.get(key) ?? 0) + 1
      counters.set(key, next)
      return next
    }))
    set('json', helper('json', (value: unknown) => JSON.stringify(value)))
    set('header', helper('header', (name: unknown) => this.headerValue(String(name ?? ''))))
    set('query', helper('query', (name: unknown) => this.env.request?.query?.[String(name ?? '')] ?? ''))

    set('request', {
      method: this.env.request?.method ?? '',
      url: this.env.request?.url ?? '',
      path: this.env.request?.path ?? '',
      query: { ...(this.env.request?.query ?? {}) },
      headers: { ...(this.env.request?.headers ?? {}) },
      body: this.env.request?.body ?? '',
      json: this.env.request?.json
    })
  }

  private installCustomFunctions(): void {
    for (const fn of this.env.functions ?? []) {
      if (!fn.enabled || !fn.name || RESERVED_NAMES.has(fn.name)) continue
      this.base.set(fn.name, {
        kind: 'interpreted',
        name: fn.name,
        params: fn.params.filter((param) => /^[A-Za-z_$][\w$]*$/.test(param)),
        bodySource: fn.body,
        closure: this.base
      } satisfies InterpretedFunction)
    }
  }

  private randomInt(min: number, max: number): number {
    const low = Number.isFinite(min) ? Math.ceil(min) : 0
    const high = Number.isFinite(max) ? Math.floor(max) : low
    if (high < low) return low
    return Math.floor(this.random() * (high - low + 1)) + low
  }

  private uuid(): string {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (this.random() * 16) | 0
      const v = c === 'x' ? r : (r & 0x3) | 0x8
      return v.toString(16)
    })
  }

  private headerValue(name: string): string {
    const target = name.toLowerCase()
    for (const [key, value] of Object.entries(this.env.request?.headers ?? {})) {
      if (key.toLowerCase() === target) return value
    }
    return ''
  }

  evaluate(source: string): unknown {
    const expression = parseExpression(source)
    return this.evaluateNode(expression, this.base)
  }

  /** {{ }} 占位符：只允许函数调用、全局变量（含属性路径）和字面量参数 */
  evaluatePlaceholder(source: string): unknown {
    const expression = parseExpression(source)
    const error = placeholderShapeError(expression)
    if (error) throw new TemplateExpressionError(error)
    return this.evaluateNode(expression, this.base)
  }

  evaluateFunction(body: string, params: string[], args: unknown[]): unknown {
    return this.callValue(
      {
        kind: 'interpreted',
        params,
        bodySource: body,
        closure: this.base
      },
      args
    )
  }

  private evaluateNode(node: ExpressionNode, scope: Scope): unknown {
    switch (node.type) {
      case 'literal':
        return node.value
      case 'identifier': {
        const found = scope.get(node.name)
        if (!found.found) {
          throw new TemplateExpressionError(`未定义的标识符：${node.name}`)
        }
        return found.value
      }
      case 'array':
        return node.elements.map((element) => this.evaluateNode(element, scope))
      case 'object': {
        const result: Record<string, unknown> = {}
        for (const entry of node.entries) {
          if (DANGEROUS_PROPERTIES.has(entry.key)) continue
          Object.defineProperty(result, entry.key, {
            value: this.evaluateNode(entry.value, scope),
            enumerable: true,
            configurable: true,
            writable: true
          })
        }
        return result
      }
      case 'unary': {
        const value = this.evaluateNode(node.argument, scope)
        if (node.op === '!') return !value
        if (node.op === '-') return -Number(value)
        if (node.op === '+') return Number(value)
        return this.typeOf(value)
      }
      case 'binary':
        return this.evaluateBinary(node, scope)
      case 'logical': {
        const left = this.evaluateNode(node.left, scope)
        if (node.op === '&&') return left ? this.evaluateNode(node.right, scope) : left
        if (node.op === '||') return left ? left : this.evaluateNode(node.right, scope)
        return left === null || left === undefined ? this.evaluateNode(node.right, scope) : left
      }
      case 'conditional':
        return this.evaluateNode(node.test, scope)
          ? this.evaluateNode(node.consequent, scope)
          : this.evaluateNode(node.alternate, scope)
      case 'member': {
        const object = this.evaluateNode(node.object, scope)
        if (node.optional && (object === null || object === undefined)) return undefined
        const property = node.computed
          ? this.evaluateNode(node.property, scope)
          : (node.property as LiteralNode).value
        return this.getMember(object, property)
      }
      case 'call': {
        const callee = this.evaluateNode(node.callee, scope)
        if (node.optional && (callee === null || callee === undefined)) return undefined
        if (!isCallable(callee)) {
          throw new TemplateExpressionError('调用的目标不是函数')
        }
        const args = node.args.map((arg) => this.evaluateNode(arg, scope))
        return this.callValue(callee, args)
      }
      case 'arrow':
        return {
          kind: 'interpreted',
          params: node.params,
          body: { kind: 'expression', expression: node.body },
          closure: scope
        } satisfies InterpretedFunction
      default:
        return undefined
    }
  }

  private evaluateBinary(node: BinaryNode, scope: Scope): unknown {
    const left = this.evaluateNode(node.left, scope)
    const right = this.evaluateNode(node.right, scope)
    switch (node.op) {
      case '+':
        if (typeof left === 'string' || typeof right === 'string') {
          return String(left ?? '') + String(right ?? '')
        }
        return Number(left) + Number(right)
      case '-':
        return Number(left) - Number(right)
      case '*':
        return Number(left) * Number(right)
      case '/':
        return Number(left) / Number(right)
      case '%':
        return Number(left) % Number(right)
      case '**':
        return Number(left) ** Number(right)
      case '==':
        // eslint-disable-next-line eqeqeq
        return left == right
      case '!=':
        // eslint-disable-next-line eqeqeq
        return left != right
      case '===':
        return left === right
      case '!==':
        return left !== right
      case '<':
        return (left as never) < (right as never)
      case '>':
        return (left as never) > (right as never)
      case '<=':
        return (left as never) <= (right as never)
      case '>=':
        return (left as never) >= (right as never)
      default:
        throw new TemplateExpressionError(`不支持的运算符：${node.op}`)
    }
  }

  callValue(value: InterpretedFunction | NativeFunction, args: unknown[]): unknown {
    if (value.kind === 'native') {
      const nativeArgs = args.map((arg) => this.toNativeValue(arg))
      return value.fn(...nativeArgs)
    }

    if (this.callDepth >= 32) {
      throw new TemplateExpressionError('自定义函数调用层级过深（可能存在递归）')
    }
    this.callDepth++
    try {
      const body = this.resolveFunctionBody(value)
      const scope = value.closure.child()
      value.params.forEach((param, index) => scope.set(param, args[index]))
      scope.set('arguments', args)
      if (body.kind === 'expression') return this.evaluateNode(body.expression, scope)
      try {
        return this.executeStatements(body.statements, scope)
      } catch (error) {
        if (error instanceof ReturnSignal) return error.value
        throw error
      }
    } finally {
      this.callDepth--
    }
  }

  private resolveFunctionBody(fn: InterpretedFunction): ParsedFunctionBody {
    if (fn.body) return fn.body
    if (typeof fn.bodySource !== 'string') {
      throw new TemplateExpressionError('自定义函数缺少函数体')
    }
    fn.body = parseFunctionBody(fn.bodySource)
    return fn.body
  }

  private executeStatements(statements: StatementNode[], scope: Scope): unknown {
    let last: unknown = undefined
    for (const statement of statements) {
      switch (statement.type) {
        case 'variable':
          scope.set(statement.name, this.evaluateNode(statement.value, scope))
          break
        case 'return':
          throw new ReturnSignal(
            statement.value === null ? undefined : this.evaluateNode(statement.value, scope)
          )
        case 'if':
          if (this.evaluateNode(statement.test, scope)) {
            this.executeStatement(statement.consequent, scope)
          } else if (statement.alternate) {
            this.executeStatement(statement.alternate, scope)
          }
          break
        case 'block':
          this.executeStatements(statement.body, scope.child())
          break
        case 'expression':
          last = this.evaluateNode(statement.expression, scope)
          break
      }
    }
    return last
  }

  private executeStatement(statement: StatementNode, scope: Scope): unknown {
    if (statement.type === 'block') return this.executeStatements(statement.body, scope.child())
    return this.executeStatements([statement], scope)
  }

  private toNativeValue(value: unknown): unknown {
    if (isInterpretedFunction(value) || isNativeFunction(value)) {
      return (...args: unknown[]) => this.callValue(value, args)
    }
    return value
  }

  private getMember(object: unknown, rawKey: unknown): unknown {
    if (object === null || object === undefined) return undefined
    const key = String(rawKey)
    if (DANGEROUS_PROPERTIES.has(key)) return undefined

    if (typeof object === 'string') {
      if (key === 'length') return object.length
      if (/^\d+$/.test(key)) return object[Number(key)]
      if (STRING_METHODS.has(key)) {
        const method = (String.prototype as unknown as Record<string, unknown>)[key]
        if (typeof method === 'function') {
          return {
            kind: 'native',
            name: `String.${key}`,
            fn: (...args: unknown[]) =>
              (method as (...a: unknown[]) => unknown).apply(object, args)
          } satisfies NativeFunction
        }
      }
      return undefined
    }

    if (Array.isArray(object)) {
      if (key === 'length') return object.length
      if (/^\d+$/.test(key)) return object[Number(key)]
      if (ARRAY_METHODS.has(key)) {
        const method = (Array.prototype as unknown as Record<string, unknown>)[key]
        if (typeof method === 'function') {
          return {
            kind: 'native',
            name: `Array.${key}`,
            fn: (...args: unknown[]) =>
              (method as (...a: unknown[]) => unknown).apply(object, args)
          } satisfies NativeFunction
        }
      }
      return undefined
    }

    if (typeof object === 'number') {
      if (key === 'toFixed' || key === 'toString' || key === 'toPrecision') {
        return {
          kind: 'native',
          name: `Number.${key}`,
          fn: (...args: unknown[]) =>
            (Number.prototype as unknown as Record<string, (...a: unknown[]) => unknown>)[key].apply(
              object,
              args
            )
        } satisfies NativeFunction
      }
      return undefined
    }

    if (typeof object === 'boolean') {
      if (key === 'toString') {
        return {
          kind: 'native',
          name: 'Boolean.toString',
          fn: () => String(object)
        } satisfies NativeFunction
      }
      return undefined
    }

    if (isCallable(object)) return undefined

    if (typeof object === 'object') {
      if (Object.prototype.hasOwnProperty.call(object, key)) {
        return (object as Record<string, unknown>)[key]
      }
      return undefined
    }

    return undefined
  }

  private typeOf(value: unknown): string {
    if (value === null) return 'object'
    if (isCallable(value)) return 'function'
    return typeof value
  }
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

/** 内置名称，自定义函数不可使用这些名称 */
export const RESERVED_NAMES = new Set([
  'Math',
  'JSON',
  'Object',
  'Array',
  'Date',
  'String',
  'Number',
  'Boolean',
  'parseInt',
  'parseFloat',
  'isNaN',
  'request',
  'uuid',
  'timestamp',
  'timestampMs',
  'now',
  'randomInt',
  'randomFloat',
  'randomString',
  'randomBool',
  'pick',
  'counter',
  'json',
  'header',
  'query',
  'true',
  'false',
  'null',
  'undefined',
  'typeof',
  'const',
  'let',
  'var',
  'if',
  'else',
  'return',
  'arguments',
  'this',
  'new',
  'function',
  'class',
  'while',
  'for',
  'switch',
  'try',
  'catch',
  'throw',
  'delete',
  'in',
  'instanceof',
  'void',
  'yield',
  'await',
  'async',
  'import',
  'export',
  'with',
  'debugger',
  'default',
  'case',
  'break',
  'continue'
])

export function isReservedName(name: string): boolean {
  return RESERVED_NAMES.has(name)
}

export function isValidIdentifier(name: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)
}

export function evaluateExpression(source: string, env: ExpressionEnvironment = {}): unknown {
  return new ExpressionRuntime(env).evaluate(source)
}

export function evaluateFunctionBody(
  body: string,
  params: string[],
  args: unknown[],
  env: ExpressionEnvironment = {}
): unknown {
  return new ExpressionRuntime(env).evaluateFunction(body, params, args)
}

export function validateExpression(source: string): string | null {
  try {
    parseExpression(source)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** 校验 {{ }} 占位符：只允许函数调用与全局变量 */
export function validatePlaceholder(source: string): string | null {
  if (!source.trim()) return null
  try {
    const expression = parseExpression(source)
    return placeholderShapeError(expression)
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

export function validateFunctionBody(source: string): string | null {
  try {
    parseFunctionBody(source)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}
