<script setup lang="ts">
import { ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { Profile } from '@/shared/types'
import { useConfigStore } from '../stores/config'
import { buildEnvelope, downloadEnvelope } from '../utils/exportImport'

const store = useConfigStore()
const VAR_SYNTAX = '{{var "名称"}}'

const variablesVisible = ref(false)
const variablesProfile = ref<Profile | null>(null)
const variableRows = ref<Array<{ key: string; value: string }>>([])

async function createProfile(): Promise<void> {
  try {
    const result = await ElMessageBox.prompt('输入场景名称', '新建场景', {
      inputValue: '新场景',
      confirmButtonText: '创建',
      cancelButtonText: '取消'
    })
    const name = result.value?.trim()
    if (!name) return
    await store.addProfile(name)
    ElMessage.success('场景已创建')
  } catch {
    // 取消
  }
}

async function renameProfile(profile: Profile): Promise<void> {
  try {
    const result = await ElMessageBox.prompt('输入新的场景名称', '重命名场景', {
      inputValue: profile.name,
      confirmButtonText: '保存',
      cancelButtonText: '取消'
    })
    if (!result.value?.trim()) return
    await store.renameProfile(profile.id, result.value.trim())
    ElMessage.success('已重命名')
  } catch {
    // 取消
  }
}

async function duplicateProfile(profile: Profile): Promise<void> {
  await store.duplicateProfile(profile.id)
  ElMessage.success('已复制场景')
}

async function removeProfile(profile: Profile): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确定删除场景“${profile.name}”及其全部规则吗？此操作不可撤销。`,
      '删除场景',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' }
    )
    const deleted = await store.deleteProfile(profile.id)
    if (!deleted) {
      ElMessage.warning('至少需要保留一个场景')
      return
    }
    ElMessage.success('已删除')
  } catch {
    // 取消
  }
}

function openVariables(profile: Profile): void {
  variablesProfile.value = profile
  variableRows.value = Object.entries(profile.variables || {}).map(([key, value]) => ({
    key,
    value
  }))
  if (variableRows.value.length === 0) variableRows.value.push({ key: '', value: '' })
  variablesVisible.value = true
}

function addVariable(): void {
  variableRows.value.push({ key: '', value: '' })
}

function removeVariable(index: number): void {
  variableRows.value.splice(index, 1)
}

async function saveVariables(): Promise<void> {
  if (!variablesProfile.value) return
  const variables: Record<string, string> = {}
  for (const row of variableRows.value) {
    const key = row.key.trim()
    if (key) variables[key] = row.value
  }
  await store.setVariables(variablesProfile.value.id, variables)
  variablesVisible.value = false
  ElMessage.success('变量已保存')
}

async function exportProfile(profile: Profile): Promise<void> {
  try {
    const envelope = await buildEnvelope([profile], { includeFiles: true })
    const safeName = profile.name.replace(/[\\/:*?"<>|]/g, '_')
    downloadEnvelope(envelope, `mockroute-${safeName}.json`)
    ElMessage.success('已导出场景')
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '导出失败')
  }
}
</script>

<template>
  <div>
    <h2 class="mr-page-title">场景</h2>
    <p class="mr-page-desc">
      每个场景包含独立的规则、域名映射与变量。同一时刻只有一个场景生效，可在右上角或 Popup 中快速切换。
    </p>

    <div class="mr-toolbar">
      <el-button type="primary" @click="createProfile">新建场景</el-button>
      <span class="mr-muted">共 {{ store.state.profiles.length }} 个场景</span>
    </div>

    <div
      v-for="profile in store.state.profiles"
      :key="profile.id"
      class="mr-profile-row"
      :class="{ active: profile.id === store.state.settings.activeProfileId }"
    >
      <div style="min-width: 0">
        <div class="mr-profile-name">
          <span v-if="profile.id === store.state.settings.activeProfileId" class="mr-tag-dot" />
          {{ profile.name }}
        </div>
        <div class="mr-muted" style="margin-top: 4px">
          {{ profile.rules.length }} 条规则 · {{ profile.hostMappings.length }} 条域名映射 ·
          {{ Object.keys(profile.variables || {}).length }} 个变量
        </div>
        <div v-if="profile.description" class="mr-muted">{{ profile.description }}</div>
      </div>

      <div class="spacer" />

      <el-tag v-if="profile.id === store.state.settings.activeProfileId" type="success" effect="plain">
        使用中
      </el-tag>
      <el-button
        v-else
        size="small"
        @click="store.setActiveProfile(profile.id)"
      >
        启用
      </el-button>
      <el-button size="small" @click="renameProfile(profile)">重命名</el-button>
      <el-button size="small" @click="duplicateProfile(profile)">复制</el-button>
      <el-button size="small" @click="openVariables(profile)">变量</el-button>
      <el-button size="small" @click="exportProfile(profile)">导出</el-button>
      <el-button size="small" type="danger" plain @click="removeProfile(profile)">删除</el-button>
    </div>

    <el-dialog v-model="variablesVisible" title="场景变量" width="560px">
      <p class="mr-muted" style="margin-top: 0">
        变量可在响应体或响应头中通过 <code>{{ VAR_SYNTAX }}</code> 引用。
      </p>
      <div v-for="(row, index) in variableRows" :key="index" class="mr-kv-row">
        <el-input v-model="row.key" placeholder="变量名" class="mr-mono" />
        <el-input v-model="row.value" placeholder="值" class="mr-mono" />
        <el-button text type="danger" @click="removeVariable(index)">删除</el-button>
      </div>
      <el-button size="small" @click="addVariable">添加变量</el-button>
      <template #footer>
        <el-button @click="variablesVisible = false">取消</el-button>
        <el-button type="primary" @click="saveVariables">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>
