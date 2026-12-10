<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { buildTemplateRequest } from '@/shared/request'
import { createRule } from '@/shared/defaults'
import { matchHostMapping, matchKey, matchRequest } from '@/shared/matcher'
import { evaluateBodyContent, evaluateTemplate } from '@/shared/template'
import { resolveForwardTarget } from '@/shared/url'
import type { HttpMethod, MockRule } from '@/shared/types'
import { useConfigStore } from '../stores/config'
import RuleEditor from '../components/RuleEditor.vue'

const store = useConfigStore()
const route = useRoute()
const router = useRouter()

const search = ref('')
const methodFilter = ref('')
const page = ref(1)
const pageSize = ref(20)
const editorVisible = ref(false)
const editingRule = ref<MockRule | null>(null)

const testVisible = ref(false)
const testUrl = ref('https://api.example.com/users/1?page=1')
const testMethod = ref('GET')

const rules = computed(() => store.activeProfile?.rules ?? [])
// 存储按插入顺序追加；列表倒序展示，与匹配查询顺序保持一致。
const orderedRules = computed(() => [...rules.value].reverse())

const filteredRules = computed(() => {
  const keyword = search.value.trim().toLowerCase()
  const method = methodFilter.value
  return orderedRules.value.filter((rule) => {
    if (method && rule.match.methods.length > 0 && !(rule.match.methods as string[]).includes(method)) {
      return false
    }
    if (!keyword) return true
    return (
      rule.name.toLowerCase().includes(keyword) ||
      rule.match.url.toLowerCase().includes(keyword) ||
      (rule.match.target ?? '').toLowerCase().includes(keyword)
    )
  })
})

const MATCH_LABELS: Record<string, string> = {
  exact: '精确',
  prefix: '前缀',
  wildcard: '通配',
  regex: '正则'
}

const pagedRules = computed(() => {
  const start = (page.value - 1) * pageSize.value
  return filteredRules.value.slice(start, start + pageSize.value)
})

// 筛选条件、场景或每页条数变化时回到第一页；规则数量减少时收敛到最后一页。
watch([search, methodFilter, pageSize, () => store.state.settings.activeProfileId], () => {
  page.value = 1
})

watch(
  () => filteredRules.value.length,
  () => {
    const maxPage = Math.max(1, Math.ceil(filteredRules.value.length / pageSize.value))
    if (page.value > maxPage) page.value = maxPage
  }
)

function methodsText(rule: MockRule): string {
  return rule.match.methods.length ? rule.match.methods.join(' ') : '全部'
}

function actionSummary(rule: MockRule): string {
  const action = rule.action
  if (action.kind === 'mock') {
    return `Mock ${action.response.status} · ${action.response.body.type}`
  }
  if (action.kind === 'forward') {
    return action.target?.trim() ? `转发 → ${action.target}` : '原样转发'
  }
  if (action.kind === 'redirect') {
    return `重定向 → ${action.location}`
  }
  return `阻断 · ${action.reason === 'timeout' ? '超时' : '网络错误'}`
}

function openCreate(): void {
  const rule = createRule()
  // 新建时默认使用“目标域 + 相对路径”，并优先选中当前场景已有的映射目标。
  const target = store.activeProfile?.hostMappings.find(
    (mapping) => mapping.enabled && mapping.to.trim()
  )?.to.trim()
  rule.match.target = target ?? ''
  rule.match.url = '/'
  editingRule.value = rule
  editorVisible.value = true
}

function openEdit(rule: MockRule): void {
  editingRule.value = JSON.parse(JSON.stringify(rule)) as MockRule
  editorVisible.value = true
}

// DevTools 面板通过 options:open-rule / options:new-rule 跳转：
// #/rules?editRule=<id>&ts=<时间戳> 或 #/rules?newUrl=<url>&newMethod=<方法>&profile=<id>&ts=<时间戳>。
// ts 保证连续点击同一条记录时也会触发路由变化并重新打开编辑器。
const HTTP_METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']

function queryText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function suggestRuleName(method: string, url: string): string {
  try {
    const parsed = new URL(url)
    return `${method} ${parsed.pathname || '/'}`
  } catch {
    return `${method} ${url}`
  }
}

function relativePath(value: string): string {
  const text = value.trim()
  if (!text) return '/'
  return text.startsWith('/') ? text : `/${text}`
}

function pathFromUrl(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.pathname || '/'}${parsed.search}`
  } catch {
    return relativePath(url)
  }
}

async function openRuleById(ruleId: string): Promise<void> {
  const profile = store.state.profiles.find((item) =>
    item.rules.some((rule) => rule.id === ruleId)
  )
  if (!profile) {
    ElMessage.warning('未找到对应的规则，可能已被删除')
    await router.replace({ path: '/rules' })
    return
  }
  if (store.state.settings.activeProfileId !== profile.id) {
    await store.setActiveProfile(profile.id)
  }
  const rule = store.activeProfile?.rules.find((item) => item.id === ruleId)
  if (rule) openEdit(rule)
  else ElMessage.warning('未找到对应的规则，可能已被删除')
  await router.replace({ path: '/rules' })
}

async function openNewRuleFromRequest(
  url: string,
  method: string,
  profileId: string
): Promise<void> {
  const desired = profileId
    ? store.state.profiles.find((item) => item.id === profileId)
    : store.activeProfile
  if (desired && store.state.settings.activeProfileId !== desired.id) {
    await store.setActiveProfile(desired.id)
  }
  const profile = store.activeProfile
  if (!profile) {
    ElMessage.warning('未找到可用于新建规则的场景')
    await router.replace({ path: '/rules' })
    return
  }

  const upper = method.toUpperCase()
  const mapping = matchHostMapping(url, profile.hostMappings)
  const rule = createRule()
  rule.name = suggestRuleName(upper, url)
  rule.match.type = 'exact'
  rule.match.target = mapping?.to ?? ''
  rule.match.url = mapping ? relativePath(mapping.rest) : pathFromUrl(url)
  rule.match.methods = HTTP_METHODS.includes(upper as HttpMethod) ? [upper as HttpMethod] : []

  // 目标域 + 相对路径 + 请求方法相同则视为同一条规则，直接编辑已有规则。
  const existing = profile.rules.find(
    (item) => item.id !== rule.id && matchKey(item.match) === matchKey(rule.match)
  )
  if (existing) openEdit(existing)
  else {
    editingRule.value = rule
    editorVisible.value = true
  }
  await router.replace({ path: '/rules' })
}

watch(
  [
    () => store.loaded,
    () => route.query.editRule,
    () => route.query.newUrl,
    () => route.query.newMethod,
    () => route.query.profile,
    () => route.query.ts
  ],
  ([loaded, editRule, newUrl, newMethod, profileId]) => {
    if (!loaded) return
    const ruleId = queryText(editRule)
    if (ruleId) {
      void openRuleById(ruleId)
      return
    }
    const url = queryText(newUrl)
    if (url) {
      void openNewRuleFromRequest(
        url,
        queryText(newMethod) || 'GET',
        queryText(profileId)
      )
    }
  },
  { immediate: true }
)

async function handleSave(rule: MockRule): Promise<void> {
  const exists = rules.value.some((item) => item.id === rule.id)
  if (exists) await store.updateRule(rule)
  else await store.addRule(rule)
  editorVisible.value = false
  ElMessage.success('规则已保存')
}

async function toggleRule(rule: MockRule, value: boolean): Promise<void> {
  rule.enabled = value
  await store.updateRule(rule)
}

async function duplicateRule(rule: MockRule): Promise<void> {
  await store.duplicateRule(rule.id)
  ElMessage.success('已复制规则')
}

async function removeRule(rule: MockRule): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定删除规则“${rule.name}”吗？`, '删除确认', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消'
    })
    await store.deleteRule(rule.id)
    ElMessage.success('已删除')
  } catch {
    // 取消
  }
}

const testResult = computed(() => {
  const url = testUrl.value.trim()
  if (!url) return null
  const mapping = matchHostMapping(url, store.activeProfile?.hostMappings ?? [])
  const rule = matchRequest(url, testMethod.value, rules.value, mapping)
  if (!rule) return { matched: false as const, mapping }

  const profile = store.activeProfile
  const errors: string[] = []
  const ctx = {
    request: buildTemplateRequest(url, testMethod.value, {}),
    functions: profile?.functions ?? [],
    ruleId: rule.id,
    counters: new Map<string, number>(),
    onExpressionError: (source: string, error: Error) => {
      errors.push(`${source}：${error.message}`)
    }
  }

  const action = rule.action
  let preview = ''
  let detail = ''

  if (action.kind === 'mock') {
    const res = action.response
    detail = `状态 ${res.status}${res.statusText ? ' ' + res.statusText : ''}，延迟 ${
      res.delay.mode === 'none'
        ? '无'
        : res.delay.mode === 'fixed'
          ? res.delay.fixedMs + 'ms'
          : res.delay.minMs + '~' + res.delay.maxMs + 'ms'
    }`
    if (res.body.type === 'empty') preview = '(空响应)'
    else if (res.body.type === 'file') preview = `(文件：${res.body.fileName || res.body.fileId})`
    else if (res.body.type === 'base64') preview = `(Base64，${res.body.mime})`
    else preview = evaluateBodyContent(res.body.type, res.body.content, ctx)
  } else if (action.kind === 'forward') {
    const target = resolveForwardTarget(
      evaluateTemplate(action.target ?? '', ctx),
      action.preservePath,
      url,
      mapping
    )
    detail = `转发到 ${target}`
    preview = target
  } else if (action.kind === 'redirect') {
    detail = `重定向到 ${evaluateTemplate(action.location, ctx)}`
    preview = evaluateTemplate(action.location, ctx)
  } else {
    detail = action.reason === 'timeout' ? '模拟超时' : '模拟网络错误'
    preview = '(请求失败)'
  }

  return {
    matched: true as const,
    rule,
    mapping,
    detail,
    preview: preview.slice(0, 4000),
    errors
  }
})

function openTest(): void {
  testVisible.value = true
}
</script>

<template>
  <div>
    <h2 class="mr-page-title">规则</h2>
    <p class="mr-page-desc">
      当前编辑场景：{{ store.activeProfile?.name || '无' }}。场景只在匹配其生效域名的页面生效；未配置域名时不会生效。规则从上到下匹配，首个命中生效；没有命中时按域名映射转发，否则原样放行。
    </p>

    <div class="mr-card">
      <div class="mr-toolbar">
        <el-input
          v-model="search"
          placeholder="搜索名称或 URL"
          clearable
          style="width: 240px"
        />
        <el-select v-model="methodFilter" placeholder="全部方法" clearable style="width: 130px">
          <el-option label="GET" value="GET" />
          <el-option label="POST" value="POST" />
          <el-option label="PUT" value="PUT" />
          <el-option label="DELETE" value="DELETE" />
          <el-option label="PATCH" value="PATCH" />
        </el-select>
        <el-button @click="openTest">规则测试器</el-button>
        <div class="spacer" />
        <span class="mr-muted">{{ filteredRules.length }} / {{ rules.length }} 条</span>
        <el-button type="primary" @click="openCreate">新建规则</el-button>
      </div>

      <el-table :data="pagedRules" row-key="id" style="width: 100%" empty-text="暂无规则，点击“新建规则”开始">
        <el-table-column label="#" width="52" align="center">
          <template #default="{ $index }">
            <span class="mr-muted">{{ (page - 1) * pageSize + $index + 1 }}</span>
          </template>
        </el-table-column>

        <el-table-column label="启用" width="70" align="center">
          <template #default="{ row }">
            <el-switch
              :model-value="row.enabled"
              size="small"
              @update:model-value="(value: string | number | boolean) => toggleRule(row, Boolean(value))"
            />
          </template>
        </el-table-column>

        <el-table-column label="名称" min-width="140" show-overflow-tooltip>
          <template #default="{ row }">
            <span style="font-weight: 600">{{ row.name || '(未命名)' }}</span>
          </template>
        </el-table-column>

        <el-table-column label="方法" width="110">
          <template #default="{ row }">
            <span class="mr-mono">{{ methodsText(row) }}</span>
          </template>
        </el-table-column>

        <el-table-column label="匹配" min-width="300">
          <template #default="{ row }">
            <div class="mr-inline" style="gap: 6px; flex-wrap: wrap">
              <el-tag size="small" effect="plain">{{ MATCH_LABELS[row.match.type] }}</el-tag>
              <template v-if="row.match.target">
                <el-tag size="small" type="success" effect="plain">{{ row.match.target }}</el-tag>
                <span class="mr-mono mr-url">{{ row.match.url }}</span>
              </template>
              <span v-else class="mr-mono mr-url">{{ row.match.url }}</span>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="动作" min-width="200" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="mr-mono">{{ actionSummary(row) }}</span>
          </template>
        </el-table-column>

        <el-table-column label="操作" width="170" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" @click="openEdit(row)">编辑</el-button>
            <el-button link @click="duplicateRule(row)">复制</el-button>
            <el-button link type="danger" @click="removeRule(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>

      <div v-if="filteredRules.length > 0" class="mr-pagination">
        <el-pagination
          v-model:current-page="page"
          v-model:page-size="pageSize"
          :page-sizes="[10, 20, 50, 100]"
          :total="filteredRules.length"
          layout="total, sizes, prev, pager, next, jumper"
          background
        />
      </div>
    </div>

    <RuleEditor
      v-model="editorVisible"
      :rule="editingRule"
      @save="handleSave"
    />

    <el-dialog v-model="testVisible" title="规则测试器" width="720px">
      <div class="mr-inline" style="margin-bottom: 14px">
        <el-select v-model="testMethod" style="width: 110px">
          <el-option label="GET" value="GET" />
          <el-option label="POST" value="POST" />
          <el-option label="PUT" value="PUT" />
          <el-option label="DELETE" value="DELETE" />
          <el-option label="PATCH" value="PATCH" />
        </el-select>
        <el-input v-model="testUrl" class="mr-mono" placeholder="https://api.example.com/users/1" />
      </div>

      <div v-if="testResult?.mapping" class="mr-help" style="margin-bottom: 14px">
        域名映射：<code>{{ testResult.mapping.from }}</code> →
        <code>{{ testResult.mapping.to }}</code>，相对路径
        <code>{{ testResult.mapping.rest || '/' }}</code>
      </div>
      <div v-if="testResult">
        <template v-if="testResult.matched">
          <el-alert type="success" :closable="false" show-icon>
            命中规则：{{ testResult.rule.name }}
          </el-alert>
          <div class="mr-card" style="margin-top: 12px">
            <div class="mr-mono" style="margin-bottom: 8px">{{ testResult.detail }}</div>
            <div class="mr-section-title">响应预览（模板已按当前请求求值）</div>
            <pre class="mr-code" style="white-space: pre-wrap; margin: 0">{{ testResult.preview }}</pre>
            <el-alert
              v-if="testResult.errors.length"
              type="warning"
              :closable="false"
              show-icon
              style="margin-top: 12px"
            >
              <div v-for="(error, index) in testResult.errors" :key="index" class="mr-mono">
                {{ error }}
              </div>
            </el-alert>
          </div>
        </template>
        <el-alert v-else type="info" :closable="false" show-icon>
          {{ testResult.mapping
            ? '未命中任何规则：将按上方域名映射转发到目标地址。'
            : '未命中任何规则，也没有匹配的域名映射：请求将原样放行。' }}
        </el-alert>
      </div>
      <div v-else class="mr-muted">输入 URL 后实时显示匹配结果。</div>
    </el-dialog>
  </div>
</template>
