import { build as viteBuild } from 'vite'
import { build as esbuild, context as esbuildContext } from 'esbuild'
import { rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = path.join(root, 'dist')
const watch = process.argv.includes('--watch')

const shared = {
  bundle: true,
  target: 'chrome120',
  platform: 'browser',
  charset: 'utf8',
  logLevel: 'info',
  define: {
    'process.env.NODE_ENV': '"production"'
  }
}

async function buildScripts() {
  await esbuild({
    ...shared,
    entryPoints: [path.join(root, 'src/content/interceptor.ts')],
    outfile: path.join(dist, 'interceptor.js'),
    format: 'iife'
  })
  await esbuild({
    ...shared,
    entryPoints: [path.join(root, 'src/content/bridge.ts')],
    outfile: path.join(dist, 'bridge.js'),
    format: 'iife'
  })
  await esbuild({
    ...shared,
    entryPoints: [path.join(root, 'src/background/index.ts')],
    outfile: path.join(dist, 'background.js'),
    format: 'esm'
  })
}

async function main() {
  if (!watch) {
    await rm(dist, { recursive: true, force: true })
  }

  if (watch) {
    const viteWatcher = await viteBuild({
      configFile: path.join(root, 'vite.config.ts'),
      build: { watch: {} }
    })
    void viteWatcher

    for (const [entry, outfile, format] of [
      ['src/content/interceptor.ts', 'interceptor.js', 'iife'],
      ['src/content/bridge.ts', 'bridge.js', 'iife'],
      ['src/background/index.ts', 'background.js', 'esm']
    ]) {
      const ctx = await esbuildContext({
        ...shared,
        entryPoints: [path.join(root, entry)],
        outfile: path.join(dist, outfile),
        format
      })
      await ctx.watch()
    }
    console.log('\n[watch] 监听中。修改后在 chrome://extensions 点击“重新加载”。\n')
    return
  }

  // 1) Vue 页面（popup/options）与 public（manifest/icons）先构建
  await viteBuild({ configFile: path.join(root, 'vite.config.ts') })
  // 2) 内容脚本与 Service Worker 用 esbuild 打单文件
  await buildScripts()
  console.log('\n构建完成：' + dist + '\n')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
