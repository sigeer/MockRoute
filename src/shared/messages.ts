import type {
  CustomFunction,
  HostMapping,
  MockRule,
  RequestLogEntry,
  ResponseBody,
  Settings
} from './types'

/** 由 bridge 下发给 MAIN world 的规则快照 */
export interface RuleSnapshot {
  enabled: boolean
  rules: MockRule[]
  hostMappings: HostMapping[]
  functions: CustomFunction[]
  cdpActive: boolean
  forwardTimeoutMs: number
  maxBodyBytes: number
}

/** MAIN world -> bridge -> service worker 的转发请求 */
export interface ForwardRequest {
  url: string
  method: string
  headers: Record<string, string>
  bodyBase64?: string
  timeoutMs: number
  maxBytes: number
}

export interface SerializedResponse {
  ok: boolean
  status: number
  statusText: string
  url: string
  headers: Record<string, string>
  bodyBase64: string
  truncated: boolean
  error?: string
}

export interface FilePayload {
  name: string
  mime: string
  base64: string
}

export type BgRequest =
  | { type: 'forward'; payload: ForwardRequest }
  | { type: 'file:get'; fileId: string }
  | { type: 'file:delete'; fileId: string }
  | { type: 'cdp:sync' }
  | { type: 'cdp:status' }
  | { type: 'cdp:tab-state' }
  | { type: 'log'; entry: RequestLogEntry }
  | { type: 'devtools:init'; tabId: number }
  | { type: 'devtools:clear'; tabId: number }
  | { type: 'options:open-rule'; ruleId: string }
  | { type: 'options:new-rule'; url: string; method: string; tabId?: number }

export type BgResponse =
  | {
      ok: true
      data:
        | SerializedResponse
        | FilePayload
        | null
        | { attachedTabs: number[] }
        | { attached: boolean }
        | { entries: RequestLogEntry[] }
    }
  | { ok: false; error: string }

/** 用于把 CDP 实际附加状态同步给页面 bridge */
export interface CdpStateMessage {
  type: 'mockup:cdp-state'
  attached: boolean
}

/** port 消息协议（MAIN <-> bridge） */
export type PortToPage =
  | { type: 'snapshot'; snapshot: RuleSnapshot }
  | { type: 'forward-result'; id: string; response?: SerializedResponse; error?: string }
  | { type: 'file-result'; id: string; file?: FilePayload; error?: string }
  | { type: 'log'; entry: RequestLogEntry }

export type PortFromPage =
  | { type: 'ready' }
  | { type: 'forward'; id: string; payload: ForwardRequest }
  | { type: 'file'; id: string; fileId: string }
  | { type: 'log'; entry: RequestLogEntry }

export type BodyKind = ResponseBody['type']

export type PublicSettings = Pick<Settings, 'forwardTimeoutMs' | 'maxBodyBytes'>
