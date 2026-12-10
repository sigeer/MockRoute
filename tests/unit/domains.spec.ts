import { describe, expect, it } from 'vitest'
import {
  domainPatternsToMatches,
  isHostAllowed,
  normalizeDomainPattern,
  normalizeDomainPatterns,
  profileIndexForHost
} from '@/shared/domains'

describe('normalizeDomainPattern', () => {
  it('extracts hostname from URL and lowercases it', () => {
    expect(normalizeDomainPattern('https://API.Example.com:8443/path?x=1')).toBe('api.example.com')
    expect(normalizeDomainPattern('  EXAMPLE.com  ')).toBe('example.com')
    expect(normalizeDomainPattern('example.com:3000/path')).toBe('example.com')
    expect(normalizeDomainPattern('localhost:9555')).toBe('localhost')
  })

  it('keeps wildcard forms', () => {
    expect(normalizeDomainPattern('*.Example.com')).toBe('*.example.com')
    expect(normalizeDomainPattern('*')).toBe('*')
  })

  it('rejects invalid values', () => {
    expect(normalizeDomainPattern('')).toBeNull()
    expect(normalizeDomainPattern('http://')).toBeNull()
    expect(normalizeDomainPattern('bad host')).toBeNull()
    expect(normalizeDomainPattern('*.')).toBeNull()
  })
})

describe('normalizeDomainPatterns', () => {
  it('trims, normalizes and removes duplicates', () => {
    expect(
      normalizeDomainPatterns(['Example.com', ' example.com ', 'https://example.com/x', '*.test.dev'])
    ).toEqual(['example.com', '*.test.dev'])
  })
})

describe('isHostAllowed', () => {
  it('matches nothing when the list is empty', () => {
    expect(isHostAllowed('anything.example', [])).toBe(false)
  })

  it('matches exact hosts and wildcard suffix including apex', () => {
    expect(isHostAllowed('example.com', ['example.com'])).toBe(true)
    expect(isHostAllowed('api.example.com', ['example.com'])).toBe(false)
    expect(isHostAllowed('example.com', ['*.example.com'])).toBe(true)
    expect(isHostAllowed('api.example.com', ['*.example.com'])).toBe(true)
    expect(isHostAllowed('notexample.com', ['*.example.com'])).toBe(false)
    expect(isHostAllowed('example.com', ['*'])).toBe(true)
  })
})

describe('profileIndexForHost', () => {
  const profile = (domains: string[]) => ({ domains })

  it('returns -1 when no profile matches', () => {
    expect(profileIndexForHost([profile(['example.com']), profile(['*.test.dev'])], 'other.dev')).toBe(-1)
  })

  it('never uses profiles without domains', () => {
    const profiles = [profile([]), profile(['example.com'])]
    expect(profileIndexForHost(profiles, 'example.com')).toBe(1)
    expect(profileIndexForHost(profiles, 'other.dev')).toBe(-1)
    expect(profileIndexForHost([profile([])], 'example.com')).toBe(-1)
  })

  it('prefers an exact host over a wildcard suffix', () => {
    const profiles = [profile(['*.example.com']), profile(['api.example.com'])]
    expect(profileIndexForHost(profiles, 'api.example.com')).toBe(1)
    expect(profileIndexForHost(profiles, 'web.example.com')).toBe(0)
  })

  it('prefers the longer wildcard suffix and keeps order on ties', () => {
    const profiles = [profile(['*.example.com']), profile(['*.api.example.com']), profile(['*.test.dev'])]
    expect(profileIndexForHost(profiles, 'v1.api.example.com')).toBe(1)
    const tied = [profile(['*.example.com']), profile(['*.example.com'])]
    expect(profileIndexForHost(tied, 'a.example.com')).toBe(0)
  })

  it('treats * as the least specific matching pattern', () => {
    const profiles = [profile(['*']), profile(['example.com'])]
    expect(profileIndexForHost(profiles, 'example.com')).toBe(1)
    expect(profileIndexForHost(profiles, 'other.dev')).toBe(0)
  })

  it('matches localhost regardless of port', () => {
    const profiles = [profile(['localhost'])]
    expect(profileIndexForHost(profiles, 'localhost')).toBe(0)
    expect(normalizeDomainPattern('http://localhost:8080/api')).toBe('localhost')
  })

  it('returns -1 for an empty hostname', () => {
    expect(profileIndexForHost([profile(['example.com']), profile(['*'])], '')).toBe(-1)
  })
})

describe('domainPatternsToMatches', () => {
  it('returns no matches for an empty list', () => {
    expect(domainPatternsToMatches([])).toEqual([])
  })

  it('converts domain patterns into match patterns', () => {
    expect(domainPatternsToMatches(['example.com', '*.test.dev'])).toEqual([
      '*://example.com/*',
      '*://*.test.dev/*'
    ])
    expect(domainPatternsToMatches(['*'])).toEqual(['*://*/*'])
  })
})
