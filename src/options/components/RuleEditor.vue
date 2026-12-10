<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { defaultResponse } from '@/shared/defaults'
import { isValidPattern, matchHostMapping, matchKey } from '@/shared/matcher'
import { mimeFromFileName } from '@/shared/mime'
import { listFiles, saveFileBlob, type StoredFile } from '@/shared/files'
import { formatJsonTemplate, validateTemplateExpressions } from '@/shared/template'
import { useConfigStore } from '../stores/config'
import type {
  DelayConfig,
  HttpMethod,
  MockAction,
  MockResponse,
  MockRule,
  ResponseBody,
  RuleAction
} from '@/shared/types'

const props = defineProps<{
  modelValue: boolean
  rule: MockRule | null
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  save: [rule: MockRule]
}>()

const draft = ref<MockRule | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)
const fileOptions = ref<StoredFile[]>([])
const filesLoading = ref(false)
const filesLoaded = ref(false)
let filesPromise: Promise<void> | null = null
const store = useConfigStore()

interface TargetOption {
  target: string
  sources: string[]
}

const targetOptions = computed<TargetOption[]>(() => {
  const targets = new Map<string, string[]>()
  for (const mapping of store.activeProfile?.hostMappings ?? []) {
    const target = mapping.to.trim()
    if (!mapping.enabled || !target) continue
    const sources = targets.get(target) ?? []
    const from = mapping.from.trim()
    if (from && !sources.includes(from)) sources.push(from)
    targets.set(target, sources)
  }
  return Array.from(targets, ([target, sources]) => ({ target, sources }))
})

// 规则统一按“目标域 + 相对路径”匹配。
const mappedMode = computed(() => true)

const method = computed<string>({
  get: () => draft.value?.match.methods[0] ?? '',
  set: (value: string) => {
    if (!draft.value) return
    draft.value.match.methods = value ? [value as HttpMethod] : []
  }
})

const METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']
const BODY_TYPES = [
  { label: 'JSON', value: 'json' },
  { label: '文本', value: 'text' },
  { label: 'XML', value: 'xml' },
  { label: 'HTML', value: 'html' },
  { label: '空响应', value: 'empty' },
  { label: '二进制 Base64', value: 'base64' },
  { label: '文件', value: 'file' }
] as const

watch(
  () => [props.modelValue, props.rule] as const,
  () => {
    if (props.modelValue && props.rule) {
      draft.value = JSON.parse(JSON.stringify(props.rule)) as MockRule
      // 兼容旧规则：没有 target 的完整 URL 规则尝试按当前场景的域名映射转换。
      const match = draft.value.match
      if (match.target === undefined) {
        match.target = ''
        const mapping = matchHostMapping(match.url, store.activeProfile?.hostMappings ?? [])
        if (mapping) {
          match.target = mapping.to
          const rest = mapping.rest || '/'
          match.url = rest.startsWith('/') ? rest : `/${rest}`
        }
      }
    }
  },
  { immediate: true, deep: false }
)

const title = computed(() => (draft.value?.name ? `编辑规则：${draft.value.name}` : '新建规则'))

const actionKind = computed<RuleAction['kind']>({
  get: () => draft.value?.action.kind ?? 'mock',
  set: (kind) => {
    if (!draft.value) return
    if (kind === 'mock') {
      draft.value.action = { kind: 'mock', response: defaultResponse() }
    } else if (kind === 'forward') {
      // 转发不需要配置：与未命中规则时的映射转发一致。
      draft.value.action = { kind: 'forward' }
    } else if (kind === 'redirect') {
      draft.value.action = {
        kind: 'redirect',
        location: 'http://localhost:3000/{{request.path}}',
        follow: true
      }
    } else {
      draft.value.action = { kind: 'block', reason: 'network-error' }
    }
  }
})

const mockAction = computed<MockAction | null>(() => {
  return draft.value && draft.value.action.kind === 'mock' ? draft.value.action : null
})

const response = computed<MockResponse | null>(() => mockAction.value?.response ?? null)
const body = computed<ResponseBody | null>(() => response.value?.body ?? null)

const bodyType = computed<string>({
  get: () => body.value?.type ?? 'json',
  set: (type) => {
    if (!response.value) return
    const previous = response.value.body
    const previousText =
      previous.type !== 'empty' && previous.type !== 'file' && previous.type !== 'base64'
        ? previous.content
        : ''
    if (type === 'empty') {
      response.value.body = { type: 'empty' }
    } else if (type === 'base64') {
      response.value.body = { type: 'base64', content: '', mime: 'application/octet-stream' }
    } else if (type === 'file') {
      response.value.body = { type: 'file', fileId: '', fileName: '', mime: 'application/octet-stream' }
    } else {
      response.value.body = {
        type: type as 'json' | 'text' | 'xml' | 'html',
        content: previousText || (type === 'json' ? '{\n  "code": 0,\n  "data": null\n}' : '')
      }
    }
  }
})

const textContent = computed<string>({
  get: () => {
    const current = body.value
    if (!current) return ''
    if (current.type === 'json' || current.type === 'text' || current.type === 'xml' || current.type === 'html') {
      return current.content
    }
    if (current.type === 'base64') return current.content
    return ''
  },
  set: (value) => {
    const current = body.value
    if (!current) return
    if (current.type === 'json' || current.type === 'text' || current.type === 'xml' || current.type === 'html') {
      current.content = value
    } else if (current.type === 'base64') {
      current.content = value
    }
  }
})

const mime = computed<string>({
  get: () => {
    const current = body.value
    if (current && (current.type === 'base64' || current.type === 'file')) return current.mime
    return ''
  },
  set: (value) => {
    const current = body.value
    if (current && (current.type === 'base64' || current.type === 'file')) current.mime = value
  }
})

const delayMode = computed<DelayConfig['mode']>({
  get: () => response.value?.delay.mode ?? 'none',
  set: (mode) => {
    if (!response.value) return
    if (mode === 'none') response.value.delay = { mode: 'none' }
    else if (mode === 'fixed') response.value.delay = { mode: 'fixed', fixedMs: 300 }
    else response.value.delay = { mode: 'range', minMs: 200, maxMs: 800 }
  }
})

const selectedFile = computed<StoredFile | null>(() => {
  const current = body.value
  if (!current || current.type !== 'file' || !current.fileId) return null
  return fileOptions.value.find((file) => file.id === current.fileId) ?? null
})

const selectedFileMissing = computed<boolean>(() => {
  const current = body.value
  if (!filesLoaded.value || !current || current.type !== 'file' || !current.fileId) return false
  return !selectedFile.value
})

const selectedFileId = computed<string>({
  get: () => {
    const current = body.value
    return current && current.type === 'file' ? current.fileId : ''
  },
  set: (id: string) => {
    const res = response.value
    if (!res) return
    if (!id) {
      res.body = { type: 'file', fileId: '', fileName: '', mime: 'application/octet-stream' }
      return
    }
    const stored = fileOptions.value.find((file) => file.id === id)
    if (!stored) return
    res.body = {
      type: 'file',
      fileId: stored.id,
      fileName: stored.name,
      mime: stored.mime || mimeFromFileName(stored.name)
    }
  }
})

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

async function fetchFiles(): Promise<void> {
  try {
    const files = await listFiles()
    fileOptions.value = files.sort((a, b) => b.createdAt - a.createdAt)
    filesLoaded.value = true
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '读取文件列表失败')
  }
}

function loadFiles(force = false): Promise<void> {
  if (!force && filesLoaded.value) return Promise.resolve()
  if (filesPromise) return filesPromise
  filesLoading.value = true
  filesPromise = fetchFiles().finally(() => {
    filesLoading.value = false
    filesPromise = null
  })
  return filesPromise
}

function refreshFiles(): void {
  void loadFiles(true)
}

function triggerFileUpload(): void {
  fileInput.value?.click()
}

watch(
  [() => props.modelValue, bodyType],
  ([open, type]) => {
    if (open && type === 'file') void loadFiles()
  },
  { immediate: true }
)

function isTextBody(): boolean {
  const type = body.value?.type
  return type === 'json' || type === 'text' || type === 'xml' || type === 'html'
}

function addHeader(): void {
  response.value?.headers.push({ name: '', value: '', enabled: true })
}

function removeHeader(index: number): void {
  response.value?.headers.splice(index, 1)
}

function formatJson(): void {
  const formatted = formatJsonTemplate(textContent.value)
  if (formatted === null) {
    ElMessage.error('JSON 格式不正确（{{ }} 中的表达式会被保留）')
    return
  }
  textContent.value = formatted
  ElMessage.success('已格式化')
}

function openFunctionsPage(): void {
  // 新标签页打开，避免关闭当前规则编辑器丢失未保存内容。
  window.open(chrome.runtime.getURL('options/index.html#/functions'), '_blank')
}

function useOriginalTarget(): void {
  if (!draft.value || draft.value.action.kind !== 'forward') return
  draft.value.action.target = ''
  draft.value.action.preservePath = false
}

async function onFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file || !response.value) return
  try {
    // 上传前先载入已有的文件库，同名同大小同类型时直接复用，避免重复保存。
    await loadFiles()
    const expectedMime = file.type || mimeFromFileName(file.name)
    const existing = fileOptions.value.find(
      (item) => item.name === file.name && item.size === file.size && item.mime === expectedMime
    )
    let stored: StoredFile
    if (existing) {
      stored = existing
      ElMessage.info('已复用之前上传的同名文件')
    } else {
      stored = await saveFileBlob(file, file.name)
      ElMessage.success('文件已保存到本地存储')
    }
    if (response.value) {
      response.value.body = {
        type: 'file',
        fileId: stored.id,
        fileName: stored.name,
        mime: stored.mime || mimeFromFileName(stored.name)
      }
    }
    if (!existing) await loadFiles(true)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '文件保存失败')
  } finally {
    input.value = ''
  }
}

function close(): void {
  emit('update:modelValue', false)
}

function validateTemplates(rule: MockRule): string | null {
  const action = rule.action
  if (action.kind === 'mock') {
    const body = action.response.body
    if (body.type === 'json' || body.type === 'text' || body.type === 'xml' || body.type === 'html') {
      const error = validateTemplateExpressions(body.content)
      if (error) return `响应体中的占位符无效：${error}`
    }
    for (const header of action.response.headers) {
      if (!header.enabled || !header.value) continue
      const error = validateTemplateExpressions(header.value)
      if (error) return `响应头“${header.name}”中的占位符无效：${error}`
    }
  } else if (action.kind === 'forward') {
    const error = validateTemplateExpressions(action.target ?? '')
    if (error) return `转发目标中的占位符无效：${error}`
  } else if (action.kind === 'redirect') {
    const error = validateTemplateExpressions(action.location)
    if (error) return `重定向地址中的占位符无效：${error}`
  }
  return null
}

function save(): void {
  const rule = draft.value
  if (!rule) return
  // 请求方法只允许单选；兼容旧数据时保留第一个
  if (rule.match.methods.length > 1) {
    rule.match.methods = [rule.match.methods[0]]
  }
  if (!rule.match.url.trim()) {
    ElMessage.error(mappedMode.value ? '请填写相对路径' : '请填写匹配 URL')
    return
  }
  if (mappedMode.value && !rule.match.target?.trim()) {
    ElMessage.error('请选择或填写目标域')
    return
  }
  if (
    mappedMode.value &&
    rule.match.type !== 'regex' &&
    rule.match.type !== 'wildcard' &&
    !rule.match.url.startsWith('/')
  ) {
    ElMessage.error('目标域模式下的相对路径应以 / 开头')
    return
  }
  const duplicate = store.activeProfile?.rules.find(
    (item) => item.id !== rule.id && matchKey(item.match) === matchKey(rule.match)
  )
  if (duplicate) {
    ElMessage.error(`已存在相同目标域、相对路径和请求方法的规则：${duplicate.name}`)
    return
  }
  if (!isValidPattern(rule.match)) {
    ElMessage.error('匹配模式无效：请检查正则表达式或通配符')
    return
  }
  if (rule.action.kind === 'redirect') {
    ElMessage.error('“重定向”动作已移除，请选择其他动作')
    return
  }
  if (rule.action.kind === 'mock') {
    const res = rule.action.response
    if (res.status < 200 || res.status > 599) {
      ElMessage.error('状态码需在 200-599 之间')
      return
    }
    if (res.body.type === 'file' && !res.body.fileId) {
      ElMessage.error('请选择要返回的文件')
      return
    }
  }
  const templateError = validateTemplates(rule)
  if (templateError) {
    ElMessage.error(templateError)
    return
  }
  emit('save', JSON.parse(JSON.stringify(rule)) as MockRule)
  emit('update:modelValue', false)
}

function addHeaderEntry(): void {
  addHeader()
}
</script>

<template>
  <el-drawer
    :model-value="modelValue"
    :title="title"
    size="760px"
    destroy-on-close
    @update:model-value="(value: boolean) => emit('update:modelValue', value)"
  >
    <div v-if="draft">
      <el-form label-position="top">
        <el-row :gutter="12">
          <el-col :span="16">
            <el-form-item label="规则名称">
              <el-input v-model="draft.name" placeholder="例如：用户详情" />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="状态">
              <el-switch v-model="draft.enabled" active-text="启用" />
            </el-form-item>
          </el-col>
        </el-row>

        <div class="mr-section-title">匹配条件</div>
        <el-row :gutter="12">
          <el-col :span="7">
            <el-form-item label="匹配方式">
              <el-select v-model="draft.match.type" style="width: 100%">
                <el-option label="通配符" value="wildcard" />
                <el-option label="精确" value="exact" />
                <el-option label="前缀" value="prefix" />
                <el-option label="正则" value="regex" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col v-if="mappedMode" :span="17">
            <el-form-item label="目标域（域名映射的目标列）">
              <el-select
                v-model="draft.match.target"
                filterable
                allow-create
                default-first-option
                placeholder="选择或输入映射目标"
                popper-class="mr-target-popper"
                style="width: 100%"
              >
                <el-option
                  v-for="item in targetOptions"
                  :key="item.target"
                  :label="item.target"
                  :value="item.target"
                >
                  <div class="mr-target-option">
                    <span class="mr-target-name">{{ item.target }}</span>
                    <span
                      v-for="source in item.sources"
                      :key="source"
                      class="mr-target-source"
                    >
                      {{ source }}
                    </span>
                  </div>
                </el-option>
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>

        <el-form-item :label="mappedMode ? '相对路径模式（含 query）' : 'URL 模式（完整 URL，含 query）'">
          <el-input
            v-model="draft.match.url"
            class="mr-mono"
            :placeholder="mappedMode ? '/users/*' : 'https://api.example.com/users/*'"
          />
        </el-form-item>

        <el-row :gutter="12">
          <el-col :span="17">
            <el-form-item label="请求方法（单选，留空表示全部）">
              <el-select
                v-model="method"
                clearable
                placeholder="全部方法"
                style="width: 100%"
              >
                <el-option v-for="item in METHODS" :key="item" :label="item" :value="item" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="7">
            <el-form-item label="区分大小写">
              <el-switch v-model="draft.match.caseSensitive" />
            </el-form-item>
          </el-col>
        </el-row>

        <div v-if="mappedMode" class="mr-help" style="margin-bottom: 16px">
          先把请求 URL 按域名映射解析为“目标域 + 相对路径”，再用相对路径匹配规则；规则目标需与映射表的“目标”一致。
          例如映射 <code>https://api.example.com/</code> →
          <code>http://localhost:3000</code>，请求 <code>https://api.example.com/users/1?page=1</code>
          的相对路径为 <code>/users/1?page=1</code>。通配符 <code>*</code> 匹配任意字符（包括
          <code>/</code>）；正则直接作用于相对路径。
        </div>
        <div v-else class="mr-help" style="margin-bottom: 16px">
          规则按列表顺序匹配，首个命中生效。通配符 <code>*</code> 匹配任意字符（包括
          <code>/</code>）；正则直接作用于完整 URL。示例：
          <code>https://api.example.com/users/*</code>、
          <code>^https://api\.example\.com/users/\d+$</code>。
        </div>

        <div class="mr-section-title">动作</div>
        <el-radio-group v-model="actionKind" style="margin-bottom: 12px">
          <el-radio-button value="mock">返回 Mock</el-radio-button>
          <el-radio-button value="forward">转发</el-radio-button>
          <el-radio-button value="block">阻断</el-radio-button>
        </el-radio-group>

        <template v-if="response">
          <div class="mr-card">
            <el-row :gutter="12">
              <el-col :span="8">
                <el-form-item label="状态码">
                  <el-input-number v-model="response.status" :min="200" :max="599" style="width: 100%" />
                </el-form-item>
              </el-col>
              <el-col :span="10">
                <el-form-item label="状态文本">
                  <el-input v-model="response.statusText" placeholder="OK" />
                </el-form-item>
              </el-col>
              <el-col :span="6">
                <el-form-item label="自动 CORS">
                  <el-switch v-model="response.autoCors" />
                </el-form-item>
              </el-col>
            </el-row>

            <el-form-item label="响应头">
              <div style="width: 100%">
                <div
                  v-for="(header, index) in response.headers"
                  :key="index"
                  class="mr-kv-row"
                >
                  <el-checkbox v-model="header.enabled" />
                  <el-input v-model="header.name" placeholder="Header 名称" class="mr-mono" />
                  <el-input v-model="header.value" placeholder="值，支持 {{ }} 占位符" class="mr-mono" />
                  <el-button text type="danger" @click="removeHeader(index)">删除</el-button>
                </div>
                <el-button size="small" @click="addHeaderEntry">添加响应头</el-button>
              </div>
            </el-form-item>

            <el-form-item label="响应体">
              <div style="width: 100%">
                <div class="mr-inline" style="margin-bottom: 8px">
                  <el-select v-model="bodyType" style="width: 180px">
                    <el-option
                      v-for="item in BODY_TYPES"
                      :key="item.value"
                      :label="item.label"
                      :value="item.value"
                    />
                  </el-select>
                  <el-button v-if="bodyType === 'json'" size="small" @click="formatJson">
                    格式化 JSON
                  </el-button>
                  <el-button size="small" link type="primary" @click="openFunctionsPage">
                    编辑自定义函数
                  </el-button>
                </div>

                <template v-if="isTextBody()">
                  <textarea
                    v-model="textContent"
                    class="mr-code"
                    rows="14"
                    spellcheck="false"
                    placeholder="{ &quot;data&quot;: {{Math.randomInt(1, 100)}} }"
                  />
                  <div class="mr-muted" style="margin-top: 6px">
                    响应体中的 <code>&#123;&#123; &#125;&#125;</code> 只能写函数调用或全局变量，例如
                    <code>&#123;&#123;randomInt(1, 100)&#125;&#125;</code>、
                    <code>&#123;&#123;randomUser()&#125;&#125;</code>、
                    <code>&#123;&#123;request.query.page&#125;&#125;</code>。
                    JSON 中的字符串值可写在引号内，例如
                    <code>"&#123;&#123;randomString(8)&#125;&#125;"</code>。
                    需要运算、对象或数组时，请在“自定义函数”中封装后调用。
                  </div>
                </template>

                <template v-else-if="bodyType === 'base64'">
                  <textarea
                    v-model="textContent"
                    class="mr-code"
                    rows="10"
                    spellcheck="false"
                    placeholder="Base64 内容"
                  />
                  <el-input v-model="mime" style="margin-top: 8px" placeholder="MIME，例如 image/png" />
                </template>

                <template v-else-if="bodyType === 'file'">
                  <div class="mr-inline mr-file-toolbar">
                    <el-select
                      v-model="selectedFileId"
                      class="mr-file-select"
                      popper-class="mr-file-popper"
                      filterable
                      clearable
                      :loading="filesLoading"
                      placeholder="选择已上传的文件"
                    >
                      <el-option
                        v-for="file in fileOptions"
                        :key="file.id"
                        :label="file.name"
                        :value="file.id"
                      >
                        <div class="mr-file-option">
                          <span class="mr-file-name">{{ file.name }}</span>
                          <span class="mr-file-meta">
                            {{ formatFileSize(file.size) }} · {{ file.mime }}
                          </span>
                        </div>
                      </el-option>
                    </el-select>
                    <el-button @click="triggerFileUpload">上传新文件</el-button>
                    <el-button link @click="refreshFiles">刷新</el-button>
                    <input ref="fileInput" type="file" hidden @change="onFileChange" />
                  </div>
                  <div v-if="selectedFile" class="mr-muted" style="margin-top: 8px">
                    已选择：{{ selectedFile.name }}（{{ formatFileSize(selectedFile.size) }} ·
                    {{ selectedFile.mime }}）
                  </div>
                  <div v-else-if="selectedFileMissing" class="mr-file-missing">
                    原文件已不存在，请重新选择或上传。
                  </div>
                  <div v-else class="mr-muted" style="margin-top: 8px">
                    文件保存在扩展 IndexedDB 中；可从已上传文件中选择，避免重复上传。
                  </div>
                </template>

                <div v-else class="mr-muted">空响应将返回 204 / 无内容（仍可使用自定义状态码）。</div>
              </div>
            </el-form-item>

            <el-row :gutter="12">
              <el-col :span="8">
                <el-form-item label="延迟">
                  <el-select v-model="delayMode" style="width: 100%">
                    <el-option label="无延迟" value="none" />
                    <el-option label="固定延迟" value="fixed" />
                    <el-option label="随机区间" value="range" />
                  </el-select>
                </el-form-item>
              </el-col>
              <el-col :span="16">
                <el-form-item label="延迟参数">
                  <div class="mr-inline">
                    <template v-if="response.delay.mode === 'fixed'">
                      <el-input-number v-model="response.delay.fixedMs" :min="0" :max="60000" />
                      <span class="mr-muted">毫秒</span>
                    </template>
                    <template v-else-if="response.delay.mode === 'range'">
                      <el-input-number v-model="response.delay.minMs" :min="0" :max="60000" />
                      <span>~</span>
                      <el-input-number v-model="response.delay.maxMs" :min="0" :max="60000" />
                      <span class="mr-muted">毫秒</span>
                    </template>
                    <span v-else class="mr-muted">立即返回</span>
                  </div>
                </el-form-item>
              </el-col>
            </el-row>

            <el-row :gutter="12">
              <el-col :span="10">
                <el-form-item label="故障模拟">
                  <el-select v-model="response.failure" style="width: 100%">
                    <el-option label="正常返回" value="none" />
                    <el-option label="网络错误（Failed to fetch）" value="network-error" />
                    <el-option label="超时" value="timeout" />
                  </el-select>
                </el-form-item>
              </el-col>
              <el-col v-if="response.failure === 'timeout'" :span="10">
                <el-form-item label="超时时间（毫秒）">
                  <el-input-number v-model="response.timeoutMs" :min="0" :max="60000" style="width: 100%" />
                </el-form-item>
              </el-col>
            </el-row>
          </div>
        </template>

        <div v-else-if="draft.action.kind === 'forward'" class="mr-card">
          <div class="mr-help" style="margin: 0">
            转发不需要配置目标：与未命中规则时的映射转发完全一致。命中域名映射时按映射转发到目标域，
            没有映射时按原始 URL 转发；请求方法、请求头和请求体保持不变。
          </div>
          <el-alert
            v-if="(draft.action.target ?? '').trim()"
            type="info"
            :closable="false"
            show-icon
            style="margin-top: 12px"
          >
            <div>该规则使用旧版自定义目标：<span class="mr-mono">{{ draft.action.target }}</span></div>
            <el-button size="small" style="margin-top: 6px" @click="useOriginalTarget">
              改为原样转发
            </el-button>
          </el-alert>
        </div>

        <div v-else-if="draft.action.kind === 'redirect'" class="mr-card">
          <el-alert type="warning" :closable="false" show-icon>
            “重定向”动作已移除。旧规则仍会按原配置执行；保存前请选择“返回 Mock”“转发”或“阻断”。
          </el-alert>
        </div>

        <div v-else-if="draft.action.kind === 'block'" class="mr-card">
          <el-form-item label="阻断方式">
            <el-radio-group v-model="draft.action.reason">
              <el-radio value="network-error">网络错误</el-radio>
              <el-radio value="timeout">超时</el-radio>
            </el-radio-group>
          </el-form-item>
          <div class="mr-help">命中后请求直接失败：fetch 抛出异常，XHR 触发 error / status 0。</div>
        </div>
      </el-form>
    </div>

    <template #footer>
      <div class="mr-drawer-footer">
        <el-button @click="close">取消</el-button>
        <el-button type="primary" @click="save">保存</el-button>
      </div>
    </template>
  </el-drawer>
</template>
