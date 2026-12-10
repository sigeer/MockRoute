import { describe, expect, it } from 'vitest'
import {
  evaluateExpression,
  evaluateFunctionBody,
  validateExpression,
  validateFunctionBody,
  validatePlaceholder
} from '@/shared/expression'
import type { CustomFunction } from '@/shared/types'

function fn(overrides: Partial<CustomFunction>): CustomFunction {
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

describe('expression evaluator', () => {
  it('evaluates arithmetic and precedence', () => {
    expect(evaluateExpression('1 + 2 * 3')).toBe(7)
    expect(evaluateExpression('(1 + 2) * 3')).toBe(9)
    expect(evaluateExpression('2 ** 3 ** 2')).toBe(512)
  })

  it('supports literals, arrays, objects, ternary and optional chaining', () => {
    expect(evaluateExpression('[1, 2, 3]')).toEqual([1, 2, 3])
    expect(evaluateExpression('{ a: 1, b: [2, 3] }')).toEqual({ a: 1, b: [2, 3] })
    expect(evaluateExpression('1 > 0 ? "yes" : "no"')).toBe('yes')
    expect(evaluateExpression('null?.a')).toBeUndefined()
  })

  it('supports strings and escapes', () => {
    expect(evaluateExpression('"a\\n" + \'b\'')).toBe('a\nb')
    expect(evaluateExpression('`hello`')).toBe('hello')
  })

  it('supports arrow functions and array helpers', () => {
    expect(evaluateExpression('[1, 2, 3].map(x => x * 2)')).toEqual([2, 4, 6])
    expect(evaluateExpression('[1, 2, 3].filter(x => x > 1).join("-")')).toBe('2-3')
  })

  it('uses the injected random source', () => {
    expect(evaluateExpression('Math.random()', { random: () => 0.5 })).toBe(0.5)
    expect(evaluateExpression('Math.random(10, 20)', { random: () => 0.5 })).toBe(15)
    expect(evaluateExpression('randomInt(1, 10)', { random: () => 0 })).toBe(1)
    expect(evaluateExpression('randomInt(1, 10)', { random: () => 0.999 })).toBe(10)
    expect(evaluateExpression('Math.randomInt(1, 10)', { random: () => 0 })).toBe(1)
  })

  it('exposes request data', () => {
    const request = {
      method: 'POST',
      url: 'https://api.example.com/users?page=2',
      path: '/users?page=2',
      query: { page: '2' },
      headers: { Authorization: 'Bearer x' },
      body: '{"data":{"id":42}}',
      json: { data: { id: 42 } }
    }
    expect(evaluateExpression('request.method', { request })).toBe('POST')
    expect(evaluateExpression('request.query.page', { request })).toBe('2')
    expect(evaluateExpression('request.json.data.id', { request })).toBe(42)
    expect(evaluateExpression('header("authorization")', { request })).toBe('Bearer x')
  })

  it('calls enabled custom functions with parameters and statements', () => {
    const functions = [
      fn({
        name: 'makeUser',
        params: ['id'],
        body: 'const name = pick("A", "B"); return { id, name }'
      })
    ]
    expect(evaluateExpression('makeUser(7)', { functions, random: () => 0 })).toEqual({
      id: 7,
      name: 'A'
    })
  })

  it('lets custom functions call each other and use expression bodies', () => {
    const functions = [
      fn({ id: 'fn-a', name: 'double', params: ['n'], body: 'n * 2' }),
      fn({ id: 'fn-b', name: 'quad', params: ['n'], body: 'double(double(n))' })
    ]
    expect(evaluateExpression('quad(3)', { functions })).toBe(12)
  })

  it('ignores disabled custom functions', () => {
    const functions = [fn({ name: 'hidden', body: '1', enabled: false })]
    expect(() => evaluateExpression('hidden()', { functions })).toThrow(/未定义的标识符/)
  })

  it('blocks dangerous property access', () => {
    expect(evaluateExpression('({}).constructor')).toBeUndefined()
    expect(evaluateExpression('({}).__proto__')).toBeUndefined()
    expect(evaluateExpression('{ __proto__: { polluted: true } }')).toEqual({})
  })

  it('reports syntax errors', () => {
    expect(validateExpression('1 +')).toBeTruthy()
    expect(validateExpression('1 + 2')).toBeNull()
    expect(validateFunctionBody('const x = 1; return x')).toBeNull()
    expect(validateFunctionBody('const = 1')).toBeTruthy()
  })

  it('supports if / else in function bodies', () => {
    const functions = [
      fn({
        name: 'classify',
        params: ['n'],
        body: 'if (n > 0) { return "positive" } else { return "other" }'
      })
    ]
    expect(evaluateExpression('classify(1)', { functions })).toBe('positive')
    expect(evaluateExpression('classify(0)', { functions })).toBe('other')
  })

  it('evaluates a function body directly', () => {
    expect(evaluateFunctionBody('a + b', ['a', 'b'], [2, 3])).toBe(5)
    expect(evaluateFunctionBody('const x = a * 2\nreturn x', ['a'], [4])).toBe(8)
  })

  it('guards against recursive custom functions', () => {
    const functions = [fn({ name: 'loop', body: 'loop()' })]
    expect(() => evaluateExpression('loop()', { functions })).toThrow(/调用层级过深/)
  })
})

describe('placeholder validation', () => {
  it('allows function calls and global variables', () => {
    expect(validatePlaceholder('randomInt(1, 100)')).toBeNull()
    expect(validatePlaceholder('randomUser()')).toBeNull()
    expect(validatePlaceholder('Math.random(1, 100)')).toBeNull()
    expect(validatePlaceholder('request.query.page')).toBeNull()
    expect(validatePlaceholder('Math.PI')).toBeNull()
    expect(validatePlaceholder('token')).toBeNull()
    expect(validatePlaceholder('pick("a", "b")')).toBeNull()
    expect(validatePlaceholder('randomInt(-1, 10)')).toBeNull()
  })

  it('rejects arithmetic, objects, arrays and statements in placeholders', () => {
    expect(validatePlaceholder('1 + 2')).toMatch(/只能写函数调用或全局变量/)
    expect(validatePlaceholder('{ a: 1 }')).toMatch(/只能写函数调用或全局变量/)
    expect(validatePlaceholder('[1, 2]')).toMatch(/只能写函数调用或全局变量/)
    expect(validatePlaceholder('1 > 0 ? "a" : "b"')).toMatch(/只能写函数调用或全局变量/)
    expect(validatePlaceholder('randomInt(1 + 2, 10)')).toMatch(/参数只能使用/)
    expect(validatePlaceholder('foo().bar')).toMatch(/只能写函数调用或全局变量/)
  })

  it('does not expose scenario variables', () => {
    expect(() => evaluateExpression('token')).toThrow(/未定义的标识符/)
    expect(() => evaluateExpression('vars.token')).toThrow(/未定义的标识符/)
  })
})
