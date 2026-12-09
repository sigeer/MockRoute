import { getFileBase64 } from '@/shared/files'
import type { ExportEnvelope, PersistedState, Profile } from '@/shared/types'

function referencedFileIds(profiles: Profile[]): string[] {
  const ids = new Set<string>()
  for (const profile of profiles) {
    for (const rule of profile.rules) {
      if (rule.action.kind !== 'mock') continue
      const body = rule.action.response.body
      if (body.type === 'file' && body.fileId) ids.add(body.fileId)
    }
  }
  return Array.from(ids)
}

export async function buildEnvelope(
  profiles: Profile[],
  options: { includeFiles: boolean; state?: PersistedState }
): Promise<ExportEnvelope> {
  const envelope: ExportEnvelope = {
    app: 'mockup-request',
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    profiles: JSON.parse(JSON.stringify(profiles)) as Profile[]
  }

  if (options.state) {
    envelope.settings = {
      interception: options.state.settings.interception,
      forwardTimeoutMs: options.state.settings.forwardTimeoutMs,
      maxBodyBytes: options.state.settings.maxBodyBytes
    }
  }

  if (options.includeFiles) {
    const files: NonNullable<ExportEnvelope['files']> = {}
    for (const id of referencedFileIds(profiles)) {
      try {
        const file = await getFileBase64(id)
        if (file) {
          files[id] = { name: file.name, mime: file.mime, base64: file.base64 }
        }
      } catch {
        // 忽略读取失败的文件
      }
    }
    if (Object.keys(files).length > 0) envelope.files = files
  }

  return envelope
}

export function downloadEnvelope(envelope: ExportEnvelope, filename: string): void {
  const blob = new Blob([JSON.stringify(envelope, null, 2)], {
    type: 'application/json;charset=utf-8'
  })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

export function parseEnvelope(text: string): ExportEnvelope {
  const parsed = JSON.parse(text) as ExportEnvelope
  if (!parsed || parsed.app !== 'mockup-request' || !Array.isArray(parsed.profiles)) {
    throw new Error('不是有效的 MockRoute 配置文件')
  }
  if (parsed.profiles.length === 0) {
    throw new Error('配置文件中没有场景')
  }
  return parsed
}
