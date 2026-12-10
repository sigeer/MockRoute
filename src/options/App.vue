<script setup lang="ts">
import { onMounted } from 'vue'
import { RouterLink, RouterView } from 'vue-router'
import { useConfigStore } from './stores/config'

const store = useConfigStore()

onMounted(async () => {
  await store.init()
})
</script>

<template>
  <div class="mr-layout">
    <aside class="mr-sidebar">
      <div class="mr-brand">
        MockRoute
        <small>接口模拟与转发</small>
      </div>

      <nav class="mr-nav">
        <RouterLink to="/profiles">场景</RouterLink>
        <RouterLink to="/hosts">域名映射</RouterLink>
        <RouterLink to="/rules">规则</RouterLink>
        <RouterLink to="/functions">自定义函数</RouterLink>
        <RouterLink to="/settings">设置</RouterLink>
      </nav>

      <div class="mr-sidebar-footer">
        <div>当前编辑场景：{{ store.activeProfile?.name || '无' }}</div>
        <div>拦截模式：{{ store.state.settings.interception.mode === 'cdp' ? 'CDP 全量' : '页面注入' }}</div>
      </div>
    </aside>

    <main class="mr-main">
      <header class="mr-topbar">
        <div class="mr-inline">
          <el-switch
            :model-value="store.state.settings.globalEnabled"
            inline-prompt
            active-text="启用"
            inactive-text="暂停"
            @update:model-value="(value: string | number | boolean) => store.setGlobalEnabled(Boolean(value))"
          />
          <span class="mr-muted">
            {{ store.state.settings.globalEnabled ? '按页面域名自动匹配场景' : '已暂停，全部请求放行' }}
          </span>
        </div>

        <el-select
          :model-value="store.state.settings.activeProfileId ?? ''"
          style="width: 200px"
          placeholder="选择编辑场景"
          @update:model-value="(value: string) => store.setActiveProfile(value)"
        >
          <el-option
            v-for="profile in store.state.profiles"
            :key="profile.id"
            :label="profile.name"
            :value="profile.id"
          />
        </el-select>

        <div class="spacer" />

        <el-tag :type="store.state.settings.interception.mode === 'cdp' ? 'warning' : 'success'" effect="plain">
          {{ store.state.settings.interception.mode === 'cdp' ? 'CDP 全量拦截' : '页面注入拦截' }}
        </el-tag>
      </header>

      <section class="mr-content">
        <RouterView v-if="store.loaded" />
        <div v-else class="mr-muted">正在载入配置…</div>
      </section>
    </main>
  </div>
</template>
