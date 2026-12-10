import { createRouter, createWebHashHistory } from 'vue-router'
import RulesPage from './pages/RulesPage.vue'
import ProfilesPage from './pages/ProfilesPage.vue'
import HostsPage from './pages/HostsPage.vue'
import FunctionsPage from './pages/FunctionsPage.vue'
import SettingsPage from './pages/SettingsPage.vue'

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/rules' },
    { path: '/rules', component: RulesPage, meta: { title: '规则' } },
    { path: '/profiles', component: ProfilesPage, meta: { title: '场景' } },
    { path: '/hosts', component: HostsPage, meta: { title: '域名映射' } },
    { path: '/functions', component: FunctionsPage, meta: { title: '自定义函数' } },
    { path: '/settings', component: SettingsPage, meta: { title: '设置' } }
  ]
})
