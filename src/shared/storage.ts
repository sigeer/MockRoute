import type { PersistedState } from './types'
import { STORAGE_KEY, createDefaultState, normalizeState } from './defaults'

export async function loadState(): Promise<PersistedState | null> {
  const result = await chrome.storage.local.get(STORAGE_KEY)
  const raw = result[STORAGE_KEY]
  if (!raw) return null
  return normalizeState(raw)
}

export async function saveState(state: PersistedState): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEY]: state })
}

export async function ensureState(): Promise<PersistedState> {
  const existing = await loadState()
  if (existing) return existing
  const created = createDefaultState()
  await saveState(created)
  return created
}

export async function updateState(mutator: (state: PersistedState) => void): Promise<PersistedState> {
  const state = await ensureState()
  mutator(state)
  await saveState(state)
  return state
}
