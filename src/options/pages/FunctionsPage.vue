<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { createCustomFunction } from '@/shared/defaults'
import { evaluateFunctionBody, isReservedName, isValidIdentifier, validateFunctionBody } from '@/shared/expression'
import { buildTemplateRequest } from '@/shared/request'
import type { CustomFunction } from '@/shared/types'
import { useConfigStore } from '../stores/config'

const store = useConfigStore()

const editorVisible = ref(false)
const draft = ref<CustomFunction | null>(null)
const paramsText = ref('')
const testArgs = ref('[]')
const testResult = ref('')
const testError = ref('')

const functions = computed(() => store.activeProfile?.functions ?? [])
const orderedFunctions = computed(() => [...functions.value].reverse())

const bodyPreview = (fn: CustomFunction): string => {
  const body = (fn.body || '').replace(/\s+/g, ' ').trim()
  return body.length > 90 ? `${body.slice(0, 90)}…` : body || '(空)'
}

function openCreate(): void {
  draft.value = createCustomFunction()
  paramsText.value = draft.value.params.join(', ')
  testArgs.value = '[]'
  testResult.value = ''
  testError.value = ''
  editorVisible.value = true
}

function openEdit(fn: CustomFunction): void {
  draft.value = JSON.parse(JSON.stringify(fn)) as CustomFunction
  paramsText.value = draft.value.params.join(', ')
  testArgs.value = '[]'
  testResult.value = ''
  testError.value = ''
  editorVisible.value = true
}

function parseParams(): string[] | null {
  const raw = paramsText.value.trim()
  if (!raw) return []
  const params = raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  for (const param of params) {
    if (!isValidIdentifier(param)) {
      ElMessage.error(`参数名“${param}”不是合法标识符`)
      return null
    }
    if (isReservedName(param)) {
      ElMessage.error(`“${param}”是内置名称，不能用作参数名`)
      return null
    }
  }
  if (new Set(params).size !== params.length) {
    ElMessage.error('参数名不能重复')
    return null
  }
  return params
}

function validateDraft(): CustomFunction | null {
  const current = draft.value
  if (!current) return null
  const name = current.name.trim()
  if (!name) {
    ElMessage.error('请填写函数名')
    return null
  }
  if (!isValidIdentifier(name)) {
    ElMessage.error('函数名必须是合法标识符（字母、数字、_、$，且不能以数字开头）')
    return null
  }
  if (isReservedName(name)) {
    ElMessage.error(`“${name}”是内置名称，不能用作自定义函数名`)
    return null
  }
  const duplicate = functions.value.find(
    (fn) => fn.id !== current.id && fn.name.trim() === name
  )
  if (duplicate) {
    ElMessage.error(`已存在同名函数：${name}`)
    return null
  }
  const params = parseParams()
  if (params === null) return null
  if (!current.body.trim()) {
    ElMessage.error('请填写函数体')
    return null
  }
  const error = validateFunctionBody(current.body)
  if (error) {
    ElMessage.error(`函数体语法错误：${error}`)
    return null
  }
  return {
    ...current,
    name,
    params,
    description: current.description ?? ''
  }
}

async function save(): Promise<void> {
  const value = validateDraft()
  if (!value) return
  const exists = functions.value.some((fn) => fn.id === value.id)
  if (exists) await store.updateFunction(value)
  else await store.addFunction(value)
  editorVisible.value = false
  ElMessage.success('函数已保存')
}

async function toggle(fn: CustomFunction, value: boolean): Promise<void> {
  await store.updateFunction({ ...fn, enabled: value })
}

async function remove(fn: CustomFunction): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定删除函数“${fn.name}”吗？`, '删除确认', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消'
    })
    await store.deleteFunction(fn.id)
    ElMessage.success('已删除')
  } catch {
    // 取消
  }
}

function parseTestArgs(): unknown[] | null {
  const text = testArgs.value.trim()
  if (!text) return []
  try {
    const parsed = JSON.parse(text) as unknown
    if (!Array.isArray(parsed)) {
      ElMessage.error('测试参数必须是 JSON 数组，例如 [] 或 [1, "abc"]')
      return null
    }
    return parsed
  } catch {
    ElMessage.error('测试参数不是合法的 JSON 数组')
    return null
  }
}

function runTest(): void {
  const value = validateDraft()
  if (!value) return
  const args = parseTestArgs()
  if (args === null) return

  const profile = store.activeProfile
  const functionsForTest = [
    ...(profile?.functions ?? []).filter((fn) => fn.id !== value.id),
    value
  ]
  try {
    const result = evaluateFunctionBody(value.body, value.params, args, {
      request: buildTemplateRequest('http://localhost/', 'GET', {}),
      functions: functionsForTest,
      ruleId: value.id,
      counters: new Map()
    })
    testError.value = ''
    testResult.value =
      typeof result === 'string' ? result : JSON.stringify(result, null, 2) ?? String(result)
  } catch (error) {
    testResult.value = ''
    testError.value = error instanceof Error ? error.message : String(error)
  }
}

watch(
  () => store.activeProfile?.id,
  () => {
    editorVisible.value = false
  }
)
</script>

<template>
  <div>
    <h2 class="mr-page-title">自定义函数</h2>
    <p class="mr-page-desc">
      为当前场景定义可复用的函数，在规则的响应体、响应头中用
      <code>&#123;&#123;函数名(...)&#125;&#125;</code> 调用。函数由扩展内置解释器执行，
      不需要联网，也不会执行扩展以外的任意脚本。响应体占位符中只能写函数调用或全局变量；
      复杂的运算、对象和数组请在函数体中完成。
    </p>

    <div class="mr-toolbar">
      <el-button type="primary" @click="openCreate">新建函数</el-button>
      <span class="mr-muted">当前场景：{{ store.activeProfile?.name || '无' }}</span>
      <div class="spacer" />
      <span class="mr-muted">共 {{ functions.length }} 个函数</span>
    </div>

    <div class="mr-card">
      <el-table
        :data="orderedFunctions"
        row-key="id"
        style="width: 100%"
        empty-text="还没有自定义函数。点击“新建函数”开始。"
      >
        <el-table-column label="启用" width="70" align="center">
          <template #default="{ row }">
            <el-switch
              :model-value="row.enabled"
              size="small"
              @update:model-value="(value: string | number | boolean) => toggle(row, Boolean(value))"
            />
          </template>
        </el-table-column>
        <el-table-column label="函数名" min-width="150">
          <template #default="{ row }">
            <span class="mr-mono" style="font-weight: 600">{{ row.name }}</span>
            <span class="mr-muted">({{ row.params.join(', ') }})</span>
          </template>
        </el-table-column>
        <el-table-column label="函数体" min-width="320" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="mr-mono">{{ bodyPreview(row) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="说明" min-width="140" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="mr-muted">{{ row.description || '—' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="140" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" @click="openEdit(row)">编辑</el-button>
            <el-button link type="danger" @click="remove(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <div class="mr-card">
      <div class="mr-section-title" style="margin-top: 0">可用内置函数</div>
      <div class="mr-help">
        <div>
          随机：<code>uuid()</code>、<code>randomInt(min, max)</code>、
          <code>Math.random()</code> / <code>Math.random(min, max)</code>、
          <code>randomFloat(min, max, precision)</code>、<code>randomString(8)</code>、
          <code>randomBool()</code>、<code>pick("a", "b")</code>
        </div>
        <div>
          时间：<code>timestamp()</code>、<code>timestampMs()</code>、
          <code>now("yyyy-MM-dd HH:mm:ss")</code>、<code>Date.now()</code>
        </div>
        <div>
          请求：<code>request.method</code>、<code>request.path</code>、<code>request.query.page</code>、
          <code>request.headers</code>、<code>request.json.data.id</code>、<code>header("Authorization")</code>、
          <code>query("page")</code>
        </div>
        <div>
          其他：<code>json(value)</code>、
          <code>JSON.stringify(value)</code>、<code>Object.keys(obj)</code>、数组的 map / filter / join
        </div>
      </div>
    </div>

    <el-drawer
      v-model="editorVisible"
      :title="draft?.name ? `编辑函数：${draft.name}` : '新建函数'"
      size="720px"
      destroy-on-close
    >
      <div v-if="draft">
        <el-form label-position="top">
          <el-row :gutter="12">
            <el-col :span="14">
              <el-form-item label="函数名">
                <el-input v-model="draft.name" class="mr-mono" placeholder="例如：randomUser" />
              </el-form-item>
            </el-col>
            <el-col :span="10">
              <el-form-item label="状态">
                <el-switch v-model="draft.enabled" active-text="启用" />
              </el-form-item>
            </el-col>
          </el-row>

          <el-form-item label="参数（逗号分隔，可留空）">
            <el-input v-model="paramsText" class="mr-mono" placeholder="例如：id, prefix" />
          </el-form-item>

          <el-form-item label="函数体（JS 表达式或少量语句）">
            <textarea
              v-model="draft.body"
              class="mr-code"
              rows="14"
              spellcheck="false"
              placeholder="return { id: randomInt(1, 1000), name: pick('张三', '李四') }"
            />
          </el-form-item>
          <div class="mr-help" style="margin-bottom: 16px">
            函数体可以是单个表达式（例如 <code>a + b</code>），也可以使用
            <code>const</code> / <code>let</code> / <code>var</code>、<code>return</code>、
            <code>if/else</code> 和语句块。不支持循环、赋值、类、new、async 和正则字面量。
            最后一个表达式会作为返回值；有 <code>return</code> 时以 return 为准。
          </div>

          <el-form-item label="说明（可选）">
            <el-input v-model="draft.description" placeholder="例如：生成一个随机用户" />
          </el-form-item>

          <div class="mr-section-title">试运行</div>
          <el-form-item label="参数（JSON 数组）">
            <el-input v-model="testArgs" class="mr-mono" placeholder="[] 或 [1, &quot;abc&quot;]" />
          </el-form-item>
          <div class="mr-inline" style="margin-bottom: 12px">
            <el-button size="small" type="primary" plain @click="runTest">运行</el-button>
            <span class="mr-muted">使用当前场景的其它函数与请求上下文</span>
          </div>
          <el-alert v-if="testError" type="error" :closable="false" show-icon>
            {{ testError }}
          </el-alert>
          <pre
            v-else-if="testResult"
            class="mr-code"
            style="white-space: pre-wrap; margin: 0; min-height: 80px"
          >{{ testResult }}</pre>
        </el-form>
      </div>

      <template #footer>
        <div class="mr-drawer-footer">
          <el-button @click="editorVisible = false">取消</el-button>
          <el-button type="primary" @click="save">保存</el-button>
        </div>
      </template>
    </el-drawer>
  </div>
</template>
