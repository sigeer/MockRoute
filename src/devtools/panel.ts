import type { RequestLogEntry, RequestLogAction } from '../shared/types'
import './panel.css'

const tabId = chrome.devtools.inspectedWindow.tabId
const MAX_ENTRIES = 200

const ACTION_LABELS: Record<RequestLogAction, string> = {
  mock: 'Mock',
  forward: '转发',
  redirect: '重定向',
  block: '阻断',
  'mapping-forward': '映射转发'
}

let entries: RequestLogEntry[] = []
let selectedId: string | null = null
let keyword = ''
let timeOrder: 'asc' | 'desc' = 'desc'

const app = document.querySelector<HTMLDivElement>('#app')!

app.innerHTML = `
  <div class="toolbar">
    <input id="filter" class="filter" type="search" placeholder="筛选 URL / 方法 / 规则 / 状态" />
    <button id="clear" class="button" type="button">清空</button>
    <span id="count" class="count"></span>
    <span class="hint">被插件拦截的请求不会出现在原生 Network 面板，这里展示插件处理记录。</span>
  </div>
  <div class="content">
    <div class="list-wrap">
      <table class="list">
        <thead>
          <tr>
            <th id="sort-time" class="col-time sortable" aria-sort="descending">
              <button class="sort-btn" type="button" title="点击切换时间排序">
                时间<span id="sort-arrow" class="sort-arrow">▼</span>
              </button>
            </th>
            <th class="col-method">方法</th>
            <th class="col-status">状态</th>
            <th class="col-action">动作</th>
            <th class="col-rule">规则</th>
            <th class="col-url">URL</th>
            <th class="col-duration">耗时</th>
          </tr>
        </thead>
        <tbody id="rows"></tbody>
      </table>
      <div id="empty" class="empty">暂无拦截记录。刷新页面或触发请求后，这里会实时出现。</div>
    </div>
    <aside id="detail" class="detail">
      <div class="detail-placeholder">选择一条记录查看响应详情</div>
    </aside>
  </div>
`

const filterInput = document.querySelector<HTMLInputElement>('#filter')!
const clearButton = document.querySelector<HTMLButtonElement>('#clear')!
const countLabel = document.querySelector<HTMLSpanElement>('#count')!
const rowsBody = document.querySelector<HTMLTableSectionElement>('#rows')!
const emptyState = document.querySelector<HTMLDivElement>('#empty')!
const detailPane = document.querySelector<HTMLElement>('#detail')!
const timeHeader = document.querySelector<HTMLTableCellElement>('#sort-time')!
const sortButton = document.querySelector<HTMLButtonElement>('#sort-time .sort-btn')!
const sortArrow = document.querySelector<HTMLSpanElement>('#sort-arrow')!

function actionLabel(action: RequestLogAction): string {
  return ACTION_LABELS[action] ?? action
}

function statusClass(entry: RequestLogEntry): string {
  if (entry.status === 0) return 'status status-error'
  if (entry.status >= 500) return 'status status-error'
  if (entry.status >= 400) return 'status status-warning'
  if (entry.status >= 300) return 'status status-warning'
  return 'status status-success'
}

function formatTime(time: number): string {
  const date = new Date(time)
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const ss = String(date.getSeconds()).padStart(2, '0')
  const ms = String(date.getMilliseconds()).padStart(3, '0')
  return `${hh}:${mm}:${ss}.${ms}`
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

function matches(entry: RequestLogEntry): boolean {
  if (!keyword) return true
  const haystack = [
    entry.url,
    entry.method,
    entry.ruleName ?? '',
    entry.ruleId ?? '',
    actionLabel(entry.action),
    String(entry.status),
    entry.target ?? ''
  ]
    .join(' ')
    .toLowerCase()
  return haystack.includes(keyword)
}

function cell(text: string, className?: string): HTMLTableCellElement {
  const td = document.createElement('td')
  if (className) td.className = className
  td.textContent = text
  return td
}

function actionCell(entry: RequestLogEntry): HTMLTableCellElement {
  const td = cell(actionLabel(entry.action), 'action action-link')
  const hasRule = Boolean(entry.ruleId)
  td.title = hasRule
    ? '在 MockRoute 中编辑这条请求的规则'
    : '未命中规则，按域名映射转发；点击可基于这条请求新建规则'
  td.setAttribute('role', 'button')
  td.tabIndex = 0
  const open = (): void => {
    const message = hasRule
      ? { type: 'options:open-rule' as const, ruleId: entry.ruleId }
      : {
          type: 'options:new-rule' as const,
          url: entry.url,
          method: entry.method,
          tabId
        }
    void chrome.runtime.sendMessage(message).catch(() => undefined)
  }
  td.addEventListener('click', (event) => {
    event.stopPropagation()
    open()
  })
  td.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    event.stopPropagation()
    open()
  })
  return td
}

function updateSortUi(): void {
  const ascending = timeOrder === 'asc'
  sortArrow.textContent = ascending ? '▲' : '▼'
  timeHeader.setAttribute('aria-sort', ascending ? 'ascending' : 'descending')
}

function sortedEntries(list: RequestLogEntry[]): RequestLogEntry[] {
  const direction = timeOrder === 'asc' ? 1 : -1
  return [...list].sort((left, right) => (left.time - right.time) * direction)
}

function renderList(): void {
  const filtered = entries.filter(matches)
  rowsBody.replaceChildren()

  for (const entry of sortedEntries(filtered)) {
    const tr = document.createElement('tr')
    tr.className = entry.id === selectedId ? 'row selected' : 'row'
    tr.addEventListener('click', () => {
      selectedId = entry.id
      render()
    })

    tr.append(
      cell(formatTime(entry.time), 'mono time'),
      cell(entry.method, 'mono method'),
      (() => {
        const td = document.createElement('td')
        const span = document.createElement('span')
        span.className = statusClass(entry)
        span.textContent = entry.status === 0 ? '失败' : String(entry.status)
        td.append(span)
        return td
      })(),
      actionCell(entry),
      cell(entry.ruleName || (entry.action === 'mapping-forward' ? '(域名映射)' : '-'), 'rule'),
      cell(entry.url, 'mono url'),
      cell(`${Math.round(entry.durationMs)} ms`, 'mono duration')
    )
    rowsBody.append(tr)
  }

  countLabel.textContent = `${filtered.length} / ${entries.length}`
  emptyState.hidden = filtered.length > 0
}

function detailRow(label: string, value: string): HTMLElement {
  const row = document.createElement('div')
  row.className = 'kv'
  const key = document.createElement('span')
  key.className = 'kv-key'
  key.textContent = label
  const val = document.createElement('span')
  val.className = 'kv-value'
  val.textContent = value
  row.append(key, val)
  return row
}

function renderDetail(): void {
  const entry = entries.find((item) => item.id === selectedId)
  detailPane.replaceChildren()
  if (!entry) {
    const placeholder = document.createElement('div')
    placeholder.className = 'detail-placeholder'
    placeholder.textContent = '选择一条记录查看响应详情'
    detailPane.append(placeholder)
    return
  }

  const header = document.createElement('div')
  header.className = 'detail-header'
  const title = document.createElement('div')
  title.className = 'detail-title'
  title.textContent = `${entry.method} ${entry.url}`
  const meta = document.createElement('div')
  meta.className = 'detail-meta'
  meta.textContent = [
    actionLabel(entry.action),
    entry.status === 0 ? '失败' : `${entry.status} ${entry.statusText || ''}`.trim(),
    `${Math.round(entry.durationMs)} ms`,
    entry.source === 'cdp' ? 'CDP' : '页面注入'
  ].join(' · ')
  header.append(title, meta)
  detailPane.append(header)

  const summary = document.createElement('div')
  summary.className = 'summary'
  if (entry.ruleName) summary.append(detailRow('规则', entry.ruleName))
  if (entry.target) summary.append(detailRow('目标', entry.target))
  if (entry.error) summary.append(detailRow('错误', entry.error))
  summary.append(detailRow('响应体', `${formatBytes(entry.bodySize)}${entry.bodyTruncated ? '（预览已截断）' : ''}`))
  detailPane.append(summary)

  const headersTitle = document.createElement('div')
  headersTitle.className = 'section-title'
  headersTitle.textContent = '响应头'
  detailPane.append(headersTitle)

  if (entry.headers.length === 0) {
    const none = document.createElement('div')
    none.className = 'muted'
    none.textContent = '无'
    detailPane.append(none)
  } else {
    const table = document.createElement('table')
    table.className = 'headers'
    for (const item of entry.headers) {
      const tr = document.createElement('tr')
      const name = document.createElement('td')
      name.className = 'mono header-name'
      name.textContent = item.name
      const value = document.createElement('td')
      value.className = 'mono'
      value.textContent = item.value
      tr.append(name, value)
      table.append(tr)
    }
    detailPane.append(table)
  }

  const bodyTitle = document.createElement('div')
  bodyTitle.className = 'section-title'
  bodyTitle.textContent = '响应体'
  detailPane.append(bodyTitle)

  const pre = document.createElement('pre')
  pre.className = 'body'
  pre.textContent = entry.bodyPreview || '(空)'
  detailPane.append(pre)
}

function render(): void {
  renderList()
  renderDetail()
}

filterInput.addEventListener('input', () => {
  keyword = filterInput.value.trim().toLowerCase()
  renderList()
})

sortButton.addEventListener('click', () => {
  timeOrder = timeOrder === 'desc' ? 'asc' : 'desc'
  updateSortUi()
  renderList()
})

clearButton.addEventListener('click', () => {
  entries = []
  selectedId = null
  void chrome.runtime
    .sendMessage({ type: 'devtools:clear', tabId })
    .catch(() => undefined)
  render()
})

chrome.runtime.onMessage.addListener((message: unknown) => {
  if (!message || typeof message !== 'object') return
  const data = message as { type?: string; tabId?: number; entry?: RequestLogEntry }
  if (data.type !== 'mockup:devtools:event' || data.tabId !== tabId || !data.entry) return
  entries.push(data.entry)
  if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES)
  render()
})

chrome.devtools.network.onNavigated.addListener(() => {
  entries = []
  selectedId = null
  void chrome.runtime
    .sendMessage({ type: 'devtools:clear', tabId })
    .catch(() => undefined)
  render()
})

void chrome.runtime
  .sendMessage({ type: 'devtools:init', tabId })
  .then((response: unknown) => {
    const data = response as
      | { ok?: boolean; data?: { entries?: RequestLogEntry[] } }
      | undefined
    if (data?.ok && Array.isArray(data.data?.entries)) {
      entries = data.data.entries
      render()
    }
  })
  .catch(() => undefined)

render()
updateSortUi()
