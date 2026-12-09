import { describe, expect, it } from 'vitest'
import { evaluateTemplate, type TemplateContext } from '@/shared/template'
import { buildTemplateRequest } from '@/shared/request'

function context(overrides: Partial<TemplateContext> = {}): TemplateContext {
  return {
    request: buildTemplateRequest(
      'https://api.example.com/users/1?page=2&q=abc',
      'POST',
      { 'Content-Type': 'application/json', Authorization: 'Bearer x' },
      JSON.stringify({ data: { id: 42, name: 'Alice' } })
    ),
    variables: { token: 'abc123' },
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

  it('reads scenario variables', () => {
    expect(evaluateTemplate('{{var "token"}}', context())).toBe('abc123')
    expect(evaluateTemplate('{{var "missing"}}', context())).toBe('')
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
