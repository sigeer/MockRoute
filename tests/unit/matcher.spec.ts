import { describe, expect, it } from 'vitest'
import { matchHostMapping, matchKey, matchRequest, normalizeUrl } from '@/shared/matcher'
import type { MockRule } from '@/shared/types'

function rule(overrides: Partial<MockRule> & {
  type?: MockRule['match']['type']
  url?: string
  target?: string
  methods?: MockRule['match']['methods']
  caseSensitive?: boolean
}): MockRule {
  return {
    id: overrides.id ?? 'r1',
    name: overrides.name ?? 'rule',
    enabled: overrides.enabled ?? true,
    match: {
      type: overrides.type ?? 'exact',
      url: overrides.url ?? 'https://api.example.com/users',
      ...(overrides.target !== undefined ? { target: overrides.target } : {}),
      methods: overrides.methods ?? [],
      caseSensitive: overrides.caseSensitive
    },
    action: overrides.action ?? {
      kind: 'mock',
      response: {
        status: 200,
        headers: [],
        body: { type: 'empty' },
        delay: { mode: 'none' },
        failure: 'none',
        autoCors: true
      }
    }
  }
}

describe('normalizeUrl', () => {
  it('removes hash and normalizes host', () => {
    expect(normalizeUrl('HTTPS://API.Example.com/Users#x')).toBe('https://api.example.com/Users')
  })

  it('keeps invalid input as-is minus hash', () => {
    expect(normalizeUrl('/relative/path#hash')).toBe('/relative/path')
  })
})

describe('matchRequest', () => {
  it('matches exact url case-insensitively by default', () => {
    const rules = [rule({ url: 'https://api.example.com/users?ID=1' })]
    expect(matchRequest('https://API.example.com/users?id=1', 'GET', rules)).not.toBeNull()
  })

  it('respects case sensitivity', () => {
    const rules = [rule({ url: 'https://api.example.com/Users', caseSensitive: true })]
    expect(matchRequest('https://api.example.com/users', 'GET', rules)).toBeNull()
  })

  it('matches prefix', () => {
    const rules = [rule({ type: 'prefix', url: 'https://api.example.com/users' })]
    expect(matchRequest('https://api.example.com/users/1?x=1', 'GET', rules)).not.toBeNull()
    expect(matchRequest('https://api.example.com/orders', 'GET', rules)).toBeNull()
  })

  it('matches wildcard across slashes and query', () => {
    const rules = [rule({ type: 'wildcard', url: 'https://api.example.com/users/*' })]
    expect(matchRequest('https://api.example.com/users/1/detail?x=1', 'GET', rules)).not.toBeNull()
    expect(matchRequest('https://api.example.com/orders/1', 'GET', rules)).toBeNull()
  })

  it('escapes regex characters in wildcard patterns', () => {
    const rules = [rule({ type: 'wildcard', url: 'https://api.example.com/a.b/*' })]
    expect(matchRequest('https://api.example.com/aXb/1', 'GET', rules)).toBeNull()
    expect(matchRequest('https://api.example.com/a.b/1', 'GET', rules)).not.toBeNull()
  })

  it('matches regex', () => {
    const rules = [rule({ type: 'regex', url: '^https://api\\.example\\.com/users/\\d+$' })]
    expect(matchRequest('https://api.example.com/users/42', 'GET', rules)).not.toBeNull()
    expect(matchRequest('https://api.example.com/users/abc', 'GET', rules)).toBeNull()
  })

  it('filters by method', () => {
    const rules = [rule({ methods: ['POST'] })]
    expect(matchRequest('https://api.example.com/users', 'GET', rules)).toBeNull()
    expect(matchRequest('https://api.example.com/users', 'POST', rules)).not.toBeNull()
  })

  it('uses the most recently inserted matching rule (reverse query order)', () => {
    const older = rule({ id: 'older', type: 'prefix', url: 'https://api.example.com/' })
    const newer = rule({ id: 'newer', type: 'exact', url: 'https://api.example.com/users' })
    const result = matchRequest('https://api.example.com/users', 'GET', [older, newer])
    expect(result?.id).toBe('newer')
  })

  it('falls back to earlier rules when newer matches are disabled', () => {
    const older = rule({ id: 'older', type: 'prefix', url: 'https://api.example.com/' })
    const newer = rule({
      id: 'newer',
      enabled: false,
      type: 'exact',
      url: 'https://api.example.com/users'
    })
    const result = matchRequest('https://api.example.com/users', 'GET', [older, newer])
    expect(result?.id).toBe('older')
  })

  it('skips disabled rules', () => {
    const disabled = rule({ enabled: false })
    expect(matchRequest('https://api.example.com/users', 'GET', [disabled])).toBeNull()
  })
})

describe('matchRequest · 目标域 + 相对路径', () => {
  const mapping = {
    from: 'https://api.example.com/',
    to: 'http://localhost:3000',
    rest: 'users/1?page=1'
  }

  it('requires a host mapping', () => {
    const rules = [rule({ url: '/users/1?page=1', target: 'http://localhost:3000' })]
    expect(
      matchRequest('https://api.example.com/users/1?page=1', 'GET', rules)
    ).toBeNull()
  })

  it('matches the relative path when the mapping target matches', () => {
    const rules = [rule({ url: '/users/1?page=1', target: 'http://localhost:3000' })]
    expect(
      matchRequest('https://api.example.com/users/1?page=1', 'GET', rules, mapping)
    ).not.toBeNull()
  })

  it('rejects a different mapping target', () => {
    const rules = [rule({ url: '/users/1?page=1', target: 'http://localhost:4000' })]
    expect(
      matchRequest('https://api.example.com/users/1?page=1', 'GET', rules, mapping)
    ).toBeNull()
  })

  it('ignores trailing slashes and host case in the target', () => {
    const rules = [
      rule({ url: '/users/1?page=1', target: 'HTTP://LOCALHOST:3000/' })
    ]
    expect(
      matchRequest('https://api.example.com/users/1?page=1', 'GET', rules, mapping)
    ).not.toBeNull()
  })

  it('preserves query when matching exactly', () => {
    const rules = [rule({ url: '/users/1', target: 'http://localhost:3000' })]
    expect(
      matchRequest('https://api.example.com/users/1?page=1', 'GET', rules, mapping)
    ).toBeNull()
  })

  it('supports prefix / wildcard / regex on the relative path', () => {
    const url = 'https://api.example.com/users/1?page=1'
    const prefix = rule({ type: 'prefix', url: '/users', target: 'http://localhost:3000' })
    const wildcard = rule({
      type: 'wildcard',
      url: '/users/*',
      target: 'http://localhost:3000'
    })
    const regex = rule({
      type: 'regex',
      url: '^/users/\\d+\\?page=1$',
      target: 'http://localhost:3000'
    })
    expect(matchRequest(url, 'GET', [prefix], mapping)).not.toBeNull()
    expect(matchRequest(url, 'GET', [wildcard], mapping)).not.toBeNull()
    expect(matchRequest(url, 'GET', [regex], mapping)).not.toBeNull()
  })

  it('still applies the method filter', () => {
    const rules = [
      rule({ url: '/users/1?page=1', target: 'http://localhost:3000', methods: ['POST'] })
    ]
    expect(
      matchRequest('https://api.example.com/users/1?page=1', 'GET', rules, mapping)
    ).toBeNull()
    expect(
      matchRequest('https://api.example.com/users/1?page=1', 'POST', rules, mapping)
    ).not.toBeNull()
  })

  it('keeps legacy full-URL rules working even when a mapping exists', () => {
    const legacy = rule({ url: 'https://api.example.com/users/*', type: 'wildcard' })
    expect(
      matchRequest('https://api.example.com/users/1?page=1', 'GET', [legacy], mapping)
    ).not.toBeNull()
  })

  it('matches the root path when the mapping leaves an empty rest', () => {
    const rootMapping = { from: 'https://api.example.com/', to: 'http://localhost:3000', rest: '' }
    const rules = [rule({ url: '/', target: 'http://localhost:3000' })]
    expect(
      matchRequest('https://api.example.com/', 'GET', rules, rootMapping)
    ).not.toBeNull()
  })
})

describe('matchHostMapping', () => {
  it('uses the longest prefix and returns the rest', () => {
    const result = matchHostMapping('https://api.example.com/auth/token/1?x=1', [
      { enabled: true, from: 'https://api.example.com/', to: 'http://a' },
      { enabled: true, from: 'https://api.example.com/auth/', to: 'http://b' },
      { enabled: true, from: 'https://api.example.com/auth/token/', to: 'http://c' }
    ])
    expect(result?.to).toBe('http://c')
    expect(result?.rest).toBe('1?x=1')
  })

  it('ignores disabled mappings', () => {
    expect(
      matchHostMapping('https://api.example.com/x', [
        { enabled: false, from: 'https://api.example.com/', to: 'http://a' }
      ])
    ).toBeNull()
  })
})

describe('matchKey', () => {
  const base = {
    type: 'exact' as const,
    url: '/users/1',
    target: 'http://localhost:3000',
    methods: ['GET' as const]
  }

  it('uses target, relative path and method as identity', () => {
    expect(matchKey(base)).toBe(matchKey({ ...base }))
    expect(matchKey(base)).not.toBe(matchKey({ ...base, target: 'http://localhost:3001' }))
    expect(matchKey(base)).not.toBe(matchKey({ ...base, url: '/users/2' }))
    expect(matchKey(base)).not.toBe(matchKey({ ...base, methods: ['POST'] }))
  })

  it('treats method order as irrelevant and trims surrounding spaces', () => {
    expect(matchKey({ ...base, methods: ['GET', 'POST'] })).toBe(
      matchKey({ ...base, methods: ['POST', 'GET'] })
    )
    expect(matchKey({ ...base, target: '  http://localhost:3000  ', url: ' /users/1 ' })).toBe(
      matchKey(base)
    )
  })
})
