import { domainPatternsToMatches, normalizeDomainPatterns } from '../shared/domains'
import type { PersistedState } from '../shared/types'

const SCRIPT_IDS = ['mockroute-bridge', 'mockroute-interceptor']

let lastKey = ''
let queue: Promise<void> = Promise.resolve()

/** 所有场景生效域名的并集；没有任何域名时不注入任何页面 */
export function contentScriptMatches(state: PersistedState): string[] {
  const patterns = (state.profiles ?? []).flatMap((profile) =>
    normalizeDomainPatterns(profile.domains ?? [])
  )
  return domainPatternsToMatches(patterns)
}

function sameMatches(a: string[] | undefined, b: string[]): boolean {
  const left = [...(a ?? [])].sort()
  const right = [...b].sort()
  return left.length === right.length && left.every((value, index) => value === right[index])
}

async function isCurrent(matches: string[]): Promise<boolean> {
  try {
    const registered = await chrome.scripting.getRegisteredContentScripts({ ids: SCRIPT_IDS })
    if (matches.length === 0) return registered.length === 0
    if (registered.length !== SCRIPT_IDS.length) return false
    return registered.every((script) => sameMatches(script.matches, matches))
  } catch {
    return false
  }
}

async function apply(matches: string[]): Promise<void> {
  try {
    await chrome.scripting.unregisterContentScripts({ ids: SCRIPT_IDS })
  } catch {
    // 尚未注册
  }
  if (matches.length === 0) return
  await chrome.scripting.registerContentScripts([
    {
      id: SCRIPT_IDS[0],
      matches,
      js: ['bridge.js'],
      runAt: 'document_start',
      allFrames: true,
      matchOriginAsFallback: true,
      persistAcrossSessions: true
    },
    {
      id: SCRIPT_IDS[1],
      matches,
      js: ['interceptor.js'],
      runAt: 'document_start',
      allFrames: true,
      world: 'MAIN',
      matchOriginAsFallback: true,
      persistAcrossSessions: true
    }
  ])
}

/**
 * 根据场景的生效域名动态注册内容脚本：未匹配任何场景的页面完全不注入。
 * 已打开的页面由 bridge 读取快照后自行卸载/恢复拦截。
 */
export async function syncContentScripts(state: PersistedState): Promise<void> {
  const matches = contentScriptMatches(state)
  const key = matches.length === 0 ? '(none)' : matches.join('|')
  if (key === lastKey) return queue

  queue = queue.then(async () => {
    if (key === lastKey) return
    try {
      if (!(await isCurrent(matches))) await apply(matches)
      lastKey = key
    } catch (error) {
      console.warn('[MockRoute] register content scripts failed', error)
    }
  })
  return queue
}
