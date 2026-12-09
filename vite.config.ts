import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'

export default defineConfig({
  root: 'src',
  base: './',
  publicDir: 'public',
  plugins: [vue()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    }
  },
  build: {
    outDir: '../dist',
    emptyOutDir: false,
    rollupOptions: {
      input: {
        options: fileURLToPath(new URL('./src/options/index.html', import.meta.url)),
        popup: fileURLToPath(new URL('./src/popup/index.html', import.meta.url)),
        devtools: fileURLToPath(new URL('./src/devtools/index.html', import.meta.url)),
        devtoolsPanel: fileURLToPath(new URL('./src/devtools/panel.html', import.meta.url))
      }
    }
  }
})
