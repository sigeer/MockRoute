import type {
  CustomFunction,
  HostMapping,
  MockResponse,
  MockRule,
  PersistedState,
  Profile,
  Settings
} from './types'
import { normalizeDomainPatterns } from './domains'

export const STORAGE_KEY = 'mockupState'
export const SCHEMA_VERSION = 1
export const PROFILE_ID_PREFIX = 'profile-'
export const FUNCTION_ID_PREFIX = 'fn-'

export function newId(prefix: string): string {
  const uuid =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  return `${prefix}${uuid}`
}

export function defaultSettings(): Settings {
  return {
    globalEnabled: true,
    activeProfileId: null,
    interception: {
      mode: 'page',
      cdpAutoAttach: true,
      cdpExcludePatterns: []
    },
    theme: 'system',
    forwardTimeoutMs: 30000,
    maxBodyBytes: 5 * 1024 * 1024
  }
}

export function defaultResponse(): MockResponse {
  return {
    status: 200,
    statusText: 'OK',
    headers: [{ name: 'Content-Type', value: 'application/json; charset=utf-8', enabled: true }],
    body: {
      type: 'json',
      content: '{\n  "code": 0,\n  "message": "ok",\n  "data": null\n}'
    },
    delay: { mode: 'none' },
    failure: 'none',
    autoCors: true
  }
}

export function createProfile(name = '默认场景'): Profile {
  const now = Date.now()
  return {
    id: newId(PROFILE_ID_PREFIX),
    name,
    domains: [],
    rules: [],
    hostMappings: [],
    functions: [],
    createdAt: now,
    updatedAt: now
  }
}

export function createRule(): MockRule {
  return {
    id: newId('rule-'),
    name: '新规则',
    enabled: true,
    match: {
      type: 'wildcard',
      url: 'https://api.example.com/*',
      methods: ['GET'],
      caseSensitive: false
    },
    action: {
      kind: 'mock',
      response: defaultResponse()
    }
  }
}

export function createHostMapping(): HostMapping {
  return {
    id: newId('host-'),
    enabled: true,
    from: 'https://api.example.com/',
    to: 'http://localhost:3000'
  }
}

export function createCustomFunction(): CustomFunction {
  return {
    id: newId(FUNCTION_ID_PREFIX),
    name: '',
    params: [],
    body: '',
    description: '',
    enabled: true
  }
}

function normalizeCustomFunction(raw: unknown): CustomFunction | null {
  if (!raw || typeof raw !== 'object') return null
  const input = raw as Partial<CustomFunction>
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name) return null
  return {
    id: typeof input.id === 'string' && input.id ? input.id : newId(FUNCTION_ID_PREFIX),
    name,
    params: Array.isArray(input.params)
      ? input.params.filter((param): param is string => typeof param === 'string')
      : [],
    body: typeof input.body === 'string' ? input.body : '',
    description: typeof input.description === 'string' ? input.description : '',
    enabled: input.enabled !== false
  }
}

export function createDefaultState(): PersistedState {
  const profile = createProfile()
  const settings = defaultSettings()
  settings.activeProfileId = profile.id
  return {
    schemaVersion: 1,
    profiles: [profile],
    settings
  }
}

/**
 * 容错归一化：用于读取旧数据/导入文件，补齐缺失字段。
 */
export function normalizeState(input: unknown): PersistedState {
  const fallback = createDefaultState()
  if (!input || typeof input !== 'object') return fallback

  const raw = input as Partial<PersistedState> & { profiles?: unknown; settings?: unknown }
  const profiles: Profile[] = Array.isArray(raw.profiles)
    ? raw.profiles.filter((p): p is Profile => !!p && typeof p === 'object' && typeof (p as Profile).id === 'string')
    : []

  if (profiles.length === 0) {
    return fallback
  }

  for (const profile of profiles) {
    profile.domains = normalizeDomainPatterns(
      Array.isArray(profile.domains) ? profile.domains : []
    )
    profile.rules = Array.isArray(profile.rules)
      ? profile.rules.filter((r) => !!r && typeof r === 'object' && typeof r.id === 'string')
      : []
    profile.hostMappings = Array.isArray(profile.hostMappings) ? profile.hostMappings : []
    profile.functions = (Array.isArray(profile.functions) ? profile.functions : [])
      .map(normalizeCustomFunction)
      .filter((fn): fn is CustomFunction => fn !== null)
    // 旧版本场景变量已移除，忽略并清理遗留字段。
    delete (profile as unknown as Record<string, unknown>).variables
    profile.createdAt = profile.createdAt || Date.now()
    profile.updatedAt = profile.updatedAt || Date.now()
    profile.name = profile.name || '未命名场景'
  }

  const settings = { ...fallback.settings, ...(raw.settings as Partial<Settings> | undefined) }
  settings.interception = {
    ...fallback.settings.interception,
    ...(raw.settings as Partial<Settings> | undefined)?.interception
  }
  if (!profiles.some((p) => p.id === settings.activeProfileId)) {
    settings.activeProfileId = profiles[0].id
  }

  return {
    schemaVersion: 1,
    profiles,
    settings
  }
}
