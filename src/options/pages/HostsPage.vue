<script setup lang="ts">
import { ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { createHostMapping } from '@/shared/defaults'
import type { HostMapping } from '@/shared/types'
import { useConfigStore } from '../stores/config'

const store = useConfigStore()

const dialogVisible = ref(false)
const draft = ref<HostMapping>(createHostMapping())

const mappings = () => store.activeProfile?.hostMappings ?? []

function openCreate(): void {
  draft.value = createHostMapping()
  dialogVisible.value = true
}

function openEdit(mapping: HostMapping): void {
  draft.value = JSON.parse(JSON.stringify(mapping)) as HostMapping
  dialogVisible.value = true
}

async function save(): Promise<void> {
  const mapping = draft.value
  if (!/^https?:\/\//i.test(mapping.from)) {
    ElMessage.error('“从”必须以 http:// 或 https:// 开头')
    return
  }
  if (!/^https?:\/\//i.test(mapping.to)) {
    ElMessage.error('“目标”必须以 http:// 或 https:// 开头')
    return
  }

  const exists = mappings().some((item) => item.id === mapping.id)
  if (exists) await store.updateHostMapping(mapping)
  else await store.addHostMapping(mapping)
  dialogVisible.value = false
  ElMessage.success('域名映射已保存')
}

async function toggle(mapping: HostMapping, value: boolean): Promise<void> {
  mapping.enabled = value
  await store.updateHostMapping(mapping)
}

async function remove(mapping: HostMapping): Promise<void> {
  try {
    await ElMessageBox.confirm(`确定删除映射“${mapping.from}”吗？`, '删除确认', {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消'
    })
    await store.deleteHostMapping(mapping.id)
    ElMessage.success('已删除')
  } catch {
    // 取消
  }
}
</script>

<template>
  <div>
    <h2 class="mr-page-title">域名映射</h2>
    <p class="mr-page-desc">
      当同一场景内没有 Mock 规则命中时，按这里的映射把请求转发到目标地址；仍无映射则原样放行。
      规则的“转发”动作也使用同一映射，不需要额外填写目标。匹配使用前缀匹配，最长前缀优先；规则按“目标域 + 相对路径”匹配时，会使用这里的“目标”列作为目标域。
    </p>

    <div class="mr-card">
      <div class="mr-toolbar">
        <el-button type="primary" @click="openCreate">新增映射</el-button>
        <div class="spacer" />
        <span class="mr-muted">{{ mappings().length }} 条映射</span>
      </div>

      <el-table :data="mappings()" row-key="id" style="width: 100%" empty-text="暂无域名映射">
        <el-table-column label="启用" width="70" align="center">
          <template #default="{ row }">
            <el-switch
              :model-value="row.enabled"
              size="small"
              @update:model-value="(value: string | number | boolean) => toggle(row, Boolean(value))"
            />
          </template>
        </el-table-column>
        <el-table-column label="从（URL 前缀）" min-width="280">
          <template #default="{ row }">
            <span class="mr-mono mr-url">{{ row.from }}</span>
          </template>
        </el-table-column>
        <el-table-column label="目标" min-width="240">
          <template #default="{ row }">
            <span class="mr-mono mr-url">{{ row.to }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="150" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" @click="openEdit(row)">编辑</el-button>
            <el-button link type="danger" @click="remove(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>

      <div class="mr-help" style="margin-top: 14px">
        示例：<code>https://api.example.com/</code> →
        <code>http://localhost:3000</code>。请求
        <code>https://api.example.com/users/1?x=1</code> 会被转发到
        <code>http://localhost:3000/users/1?x=1</code>。转发由扩展后台执行，可绕过页面 CORS。
      </div>
    </div>

    <el-dialog v-model="dialogVisible" title="域名映射" width="560px">
      <el-form label-position="top">
        <el-form-item label="从（完整 URL 前缀，建议以 / 结尾）">
          <el-input v-model="draft.from" class="mr-mono" placeholder="https://api.example.com/" />
        </el-form-item>
        <el-form-item label="目标（基础地址）">
          <el-input v-model="draft.to" class="mr-mono" placeholder="http://localhost:3000" />
        </el-form-item>
        <el-form-item label="启用">
          <el-switch v-model="draft.enabled" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" @click="save">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>
