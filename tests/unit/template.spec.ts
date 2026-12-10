import { describe, expect, it } from 'vitest'
import {
  evaluateBodyContent,
  evaluateJsonTemplate,
  evaluateTemplate,
  formatJsonTemplate,
  validateTemplateExpressions,
  type TemplateContext
} from '@/shared/template'
import { buildTemplateRequest } from '@/shared/request'
import type { CustomFunction } from '@/shared/types'

function context(overrides: Partial<TemplateContext> = {}): TemplateContext {
  return {
    request: buildTemplateRequest(
      'https://api.example.com/users/1?page=2&q=abc',
      'POST',
      { 'Content-Type': 'application/json', Authorization: 'Bearer x' },
      JSON.stringify({ data: { id: 42, name: 'Alice' } })
    ),
    ruleId: 'rule-1',
    counters: new Map(),
    now: new Date('2026-12-09T08:05:06.007'),
    random: () => 0.5,
    ...overrides
  }
}

describe('evaluateTemplate', () => {
  it('replaces uuid with a uuid', () => {
    expect(evaluateTemplate('{{uuid}}', context())).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    )
  })

  it('formats now with the given pattern', () => {
    expect(evaluateTemplate('{{now "yyyy-MM-dd HH:mm:ss"}}', context())).toBe(
      '2026-12-09 08:05:06'
    )
  })

  it('generates random integers in range', () => {
    const value = Number(evaluateTemplate('{{randomInt 10 20}}', context({ random: () => 0 })))
    expect(value).toBe(10)
  })

  it('generates random strings with requested length', () => {
    expect(evaluateTemplate('{{randomString 12}}', context())).toHaveLength(12)
  })

  it('picks from arguments using the random source', () => {
    expect(evaluateTemplate('{{pick "a" "b" "c"}}', context({ random: () => 0.99 }))).toBe('c')
  })

  it('reads request query, header and json values', () => {
    const ctx = context()
    expect(evaluateTemplate('{{request.method}} {{request.query.page}}', ctx)).toBe('POST 2')
    expect(evaluateTemplate('{{request.header "authorization"}}', ctx)).toBe('Bearer x')
    expect(evaluateTemplate('{{request.json "data.name"}}', ctx)).toBe('Alice')
    expect(evaluateTemplate('{{request.path}}', ctx)).toBe('/users/1?page=2&q=abc')
  })

  it('increments counters per key', () => {
    const ctx = context()
    const template = '{{counter}}/{{counter "other"}}'
    expect(evaluateTemplate(template, ctx)).toBe('1/1')
    expect(evaluateTemplate(template, ctx)).toBe('2/2')
  })

  it('leaves unknown tokens empty', () => {
    expect(evaluateTemplate('a{{unknown}}b', context())).toBe('ab')
  })

  it('does not touch text without templates', () => {
    expect(evaluateTemplate('plain text', context())).toBe('plain text')
  })
})

function customFunction(overrides: Partial<CustomFunction>): CustomFunction {
  return {
    id: 'fn-1',
    name: 'randomUser',
    params: [],
    body: '',
    description: '',
    enabled: true,
    ...overrides
  }
}

describe('JS expressions in templates', () => {
  it('evaluates function calls and global variables', () => {
    expect(evaluateTemplate('{{randomInt(2, 2)}}', context())).toBe('2')
    expect(evaluateTemplate('{{Math.randomInt(1, 100)}}', context({ random: () => 0 }))).toBe('1')
    expect(evaluateTemplate('{{request.query.page}} {{request.method}}', context())).toBe('2 POST')
  })

  it('rejects complex expressions in placeholders', () => {
    const errors: string[] = []
    expect(
      evaluateTemplate('{{1 + 2}}', context({
        onExpressionError: (source, error) => errors.push(`${source}:${error.message}`)
      }))
    ).toBe('')
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatch(/只能写函数调用或全局变量/)
  })

  it('serializes object results as JSON in text bodies', () => {
    const functions = [
      customFunction({
        name: 'makeUser',
        body: 'return { id: 1, name: "Alice" }'
      })
    ]
    expect(evaluateTemplate('{{makeUser()}}', context({ functions }))).toBe(
      JSON.stringify({ id: 1, name: 'Alice' })
    )
  })

  it('evaluates JSON values with correct types', () => {
    const output = evaluateJsonTemplate(
      '{"code": {{randomInt(1, 10)}}, "user": {{makeUser()}}, "name": "{{pick("A", "B")}}"}',
      context({
        random: () => 0,
        functions: [
          customFunction({ name: 'makeUser', body: 'return { id: 1 }' })
        ]
      })
    )
    expect(JSON.parse(output)).toEqual({
      code: 1,
      user: { id: 1 },
      name: 'A'
    })
  })

  it('escapes string values inserted inside JSON strings', () => {
    const functions = [
      customFunction({
        name: 'quoted',
        body: 'return "a\\"b\\nc"'
      })
    ]
    const output = evaluateJsonTemplate('{"text": "{{quoted()}}"}', context({ functions }))
    expect(JSON.parse(output)).toEqual({ text: 'a"b\nc' })
  })

  it('keeps legacy numeric commands unquoted in JSON', () => {
    const output = evaluateJsonTemplate(
      '{"age": {{randomInt 1 100}}, "flag": {{randomBool}}, "id": "{{uuid}}"}',
      context({ random: () => 0 })
    )
    const parsed = JSON.parse(output) as { age: number; flag: boolean; id: string }
    expect(parsed.age).toBe(1)
    expect(parsed.flag).toBe(true)
    expect(parsed.id).toMatch(/^[0-9a-f-]{36}$/i)
  })

  it('evaluates expression results as strings when inside JSON strings', () => {
    const output = evaluateJsonTemplate('{"name": "hello {{randomString(4)}}"}', context())
    expect(JSON.parse(output).name).toMatch(/^hello [A-Za-z0-9]{4}$/)
  })

  it('selects the JSON evaluator for json bodies', () => {
    expect(
      evaluateBodyContent('json', '{"n": {{randomInt(2, 2)}}}', context())
    ).toBe('{"n": 2}')
    expect(evaluateBodyContent('text', '{{randomInt(2, 2)}}', context())).toBe('2')
  })

  it('reports expression errors without breaking the template', () => {
    const errors: string[] = []
    const output = evaluateTemplate('a{{unknown}}b', context({
      onExpressionError: (source, error) => errors.push(`${source}:${error.message}`)
    }))
    expect(output).toBe('ab')
    expect(errors).toHaveLength(1)
  })

  it('validates placeholders before saving', () => {
    expect(validateTemplateExpressions('{{randomUser()}}')).toBeNull()
    expect(validateTemplateExpressions('{{request.query.page}}')).toBeNull()
    expect(validateTemplateExpressions('{{1 + 2}}')).toMatch(/只能写函数调用或全局变量/)
  })
})

describe('formatJsonTemplate', () => {
  it('formats JSON while preserving placeholders', () => {
    const formatted = formatJsonTemplate('{"a":{{1+2}},"b":"{{name}}"}')
    expect(formatted).toBe('{\n  "a": {{1+2}},\n  "b": "{{name}}"\n}')
  })

  it('returns null for invalid JSON', () => {
    expect(formatJsonTemplate('{"a": }')).toBeNull()
  })

  it('keeps placeholders containing braces or quotes', () => {
    const formatted = formatJsonTemplate('{"user":{{makeUser({ id: 1 })}}}')
    expect(formatted).toContain('{{makeUser({ id: 1 })}}')
    expect(() => JSON.parse(formatted!.replace('{{makeUser({ id: 1 })}}', 'null'))).not.toThrow()
  })
})
