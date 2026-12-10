export type HttpMethod =
  | 'GET'
  | 'POST'
  | 'PUT'
  | 'DELETE'
  | 'PATCH'
  | 'HEAD'
  | 'OPTIONS'

export type MatchType = 'exact' | 'prefix' | 'wildcard' | 'regex'

export interface MatchCondition {
  type: MatchType
  /**
   * 匹配对象：
   * - 未设置 target：url 是完整 URL 模式（含 scheme/host/path/query）
   * - 设置了 target：先按域名映射解析请求，url 是相对路径模式（含 query），
   *   且仅当映射的目标（映射表中的“目标”列）与 target 一致时生效
   */
  url: string
  /** 目标域（域名映射的目标列）。设置后按“目标域 + 相对路径”匹配 */
  target?: string
  /** 空数组表示匹配所有方法 */
  methods: HttpMethod[]
  /** 默认 false（不区分大小写） */
  caseSensitive?: boolean
}

export interface HeaderEntry {
  name: string
  value: string
  enabled: boolean
}

export type DelayConfig =
  | { mode: 'none' }
  | { mode: 'fixed'; fixedMs: number }
  | { mode: 'range'; minMs: number; maxMs: number }

export type ResponseBody =
  | { type: 'empty' }
  | { type: 'json'; content: string }
  | { type: 'text'; content: string }
  | { type: 'xml'; content: string }
  | { type: 'html'; content: string }
  | { type: 'base64'; content: string; mime: string }
  | { type: 'file'; fileId: string; fileName: string; mime: string }

export interface MockResponse {
  status: number
  statusText?: string
  headers: HeaderEntry[]
  body: ResponseBody
  delay: DelayConfig
  failure: 'none' | 'network-error' | 'timeout'
  timeoutMs?: number
  autoCors: boolean
}

export interface MockAction {
  kind: 'mock'
  response: MockResponse
}

export interface ForwardAction {
  kind: 'forward'
  /**
   * 可选的目标地址（兼容旧规则）。留空时与“未命中规则的映射转发”完全一致：
   * 按域名映射转发到目标域；没有映射时按原始 URL 转发。
   */
  target?: string
  /** 仅在 target 非空时有效：true 时把原 path+query 追加到 target */
  preservePath?: boolean
}

export interface RedirectAction {
  kind: 'redirect'
  /** 跳转地址，支持 {{request.path}} 等模板 */
  location: string
  /** true：跟随并返回最终响应；false：返回 302 */
  follow: boolean
}

export interface BlockAction {
  kind: 'block'
  reason: 'network-error' | 'timeout'
}

export type RuleAction = MockAction | ForwardAction | RedirectAction | BlockAction

export interface MockRule {
  id: string
  name: string
  enabled: boolean
  match: MatchCondition
  action: RuleAction
}

export interface HostMapping {
  id: string
  enabled: boolean
  /** 完整 URL 前缀，如 https://api.example.com/ */
  from: string
  /** 目标基础地址，如 http://localhost:3000 */
  to: string
}

/**
 * 场景内可复用的自定义函数。
 * body 是受限制的 JS 表达式 / 少量语句（const、return、if），由扩展内置解释器执行，
 * 不使用 eval/new Function，因此在 MV3 Service Worker、设置页和页面主世界都能运行。
 */
export interface CustomFunction {
  id: string
  name: string
  params: string[]
  body: string
  description?: string
  enabled: boolean
}

export interface Profile {
  id: string
  name: string
  description?: string
  /**
   * 生效域名：只有页面主机名匹配时才使用该场景。
   * 支持 `example.com`、`*.example.com`、`*`；空数组表示不在任何页面生效。
   * 端口不参与匹配（`localhost` 匹配所有端口）。
   * 多个场景匹配时优先更具体的域名，同等具体程度按场景列表顺序。
   */
  domains: string[]
  rules: MockRule[]
  hostMappings: HostMapping[]
  /** 自定义函数：可在响应体/响应头的 {{ }} 表达式中调用 */
  functions: CustomFunction[]
  createdAt: number
  updatedAt: number
}

export interface InterceptionSettings {
  mode: 'page' | 'cdp'
  cdpAutoAttach: boolean
  cdpExcludePatterns: string[]
}

export interface Settings {
  globalEnabled: boolean
  activeProfileId: string | null
  interception: InterceptionSettings
  theme: 'light' | 'dark' | 'system'
  forwardTimeoutMs: number
  maxBodyBytes: number
}

export interface PersistedState {
  schemaVersion: 1
  profiles: Profile[]
  settings: Settings
}

/** 被插件处理（Mock / 转发 / 重定向 / 阻断）的请求记录，用于 DevTools 面板 */
export type RequestLogAction = 'mock' | 'forward' | 'redirect' | 'block' | 'mapping-forward'

export interface RequestLogEntry {
  id: string
  time: number
  /** 由后台根据消息来源补充 */
  tabId?: number
  url: string
  method: string
  action: RequestLogAction
  status: number
  statusText?: string
  durationMs: number
  source: 'page' | 'cdp'
  ruleId?: string
  ruleName?: string
  /** 转发 / 映射转发 / 重定向的实际目标地址 */
  target?: string
  headers: Array<{ name: string; value: string }>
  bodyPreview: string
  bodySize: number
  bodyTruncated: boolean
  error?: string
}

export interface ExportEnvelope {
  app: 'mockup-request'
  schemaVersion: 1
  exportedAt: string
  profiles: Profile[]
  settings?: Pick<Settings, 'interception' | 'forwardTimeoutMs' | 'maxBodyBytes'>
  files?: Record<string, { name: string; mime: string; base64: string }>
}
