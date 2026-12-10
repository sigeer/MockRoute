import { describe, expect, it } from 'vitest'
import { resolveForwardTarget } from '@/shared/url'

describe('resolveForwardTarget', () => {
  const original = 'https://api.example.com/users/1?x=1'
  const mapping = {
    from: 'https://api.example.com/',
    to: 'http://localhost:3000',
    rest: 'users/1?x=1'
  }

  it('未配置目标时按域名映射转发，与未命中规则的映射转发一致', () => {
    expect(resolveForwardTarget('', false, original, mapping)).toBe(
      'http://localhost:3000/users/1?x=1'
    )
    expect(resolveForwardTarget(undefined, undefined, original, mapping)).toBe(
      'http://localhost:3000/users/1?x=1'
    )
  })

  it('未配置目标且没有映射时使用原始 URL', () => {
    expect(resolveForwardTarget('', false, original, null)).toBe(original)
  })

  it('保留旧版自定义目标与 preservePath 语义', () => {
    expect(resolveForwardTarget('http://127.0.0.1:9555', true, original, mapping)).toBe(
      'http://127.0.0.1:9555/users/1?x=1'
    )
    expect(resolveForwardTarget('http://127.0.0.1:9555/api', false, original, mapping)).toBe(
      'http://127.0.0.1:9555/api'
    )
  })
})
