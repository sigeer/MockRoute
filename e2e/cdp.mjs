import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { chromium } from 'playwright-core'
import { startFixtureServer } from './fixtures/server.mjs'

const root = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const baseDist = path.join(root, 'dist')
const candidates = [
  process.env.CHROME_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe'
].filter(Boolean)
const chromePath = candidates.find((candidate) => fs.existsSync(candidate))

if (!chromePath) {
  console.error('未找到可用于加载扩展的 Chromium 浏览器，请设置 CHROME_PATH')
  process.exit(1)
}
if (!fs.existsSync(path.join(baseDist, 'manifest.json'))) {
  console.error('未找到 dist/manifest.json，请先运行 pnpm build')
  process.exit(1)
}

// CDP 用例需要一个把 debugger 设为必需权限的测试构建，避免原生权限弹窗。
const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'mockup-cdp-dist-'))
fs.cpSync(baseDist, dist, { recursive: true })
const manifestPath = path.join(dist, 'manifest.json')
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
manifest.permissions = Array.from(new Set([...(manifest.permissions ?? []), 'debugger']))
delete manifest.optional_permissions
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))

const { server, port } = await startFixtureServer()
const origin = `http://localhost:${port}`
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mockup-cdp-e2e-'))

const context = await chromium.launchPersistentContext(userDataDir, {
  executablePath: chromePath,
  headless: false,
  args: [
    `--disable-extensions-except=${dist}`,
    `--load-extension=${dist}`,
    '--no-first-run',
    '--no-default-browser-check'
  ]
})

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitForStatus(options, predicate, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    last = await options.evaluate(async () => chrome.runtime.sendMessage({ type: 'cdp:status' }))
    if (predicate(last)) return last
    await wait(200)
  }
  return last
}

try {
  let [serviceWorker] = context.serviceWorkers()
  if (!serviceWorker) serviceWorker = await context.waitForEvent('serviceworker', { timeout: 20000 })
  const extensionId = new URL(serviceWorker.url()).host
  console.log('service worker:', serviceWorker.url())

  const readState = () =>
    serviceWorker.evaluate(async () => (await chrome.storage.local.get('mockupState')).mockupState)
  const initDeadline = Date.now() + 10000
  while (!(await readState())) {
    if (Date.now() > initDeadline) break
    await wait(100)
  }

  const now = Date.now()
  const state = {
    schemaVersion: 1,
    profiles: [
      {
        id: 'profile-cdp',
        name: 'CDP',
        domains: [new URL(origin).hostname],
        rules: [
          {
            id: 'rule-image',
            name: 'mock image',
            enabled: true,
            match: {
              type: 'wildcard',
              url: `${origin}/api/image*`,
              methods: ['GET'],
              caseSensitive: false
            },
            action: {
              kind: 'mock',
              response: {
                status: 200,
                statusText: 'OK',
                headers: [
                  { name: 'Content-Type', value: 'image/png', enabled: true },
                  { name: 'Cache-Control', value: 'no-store', enabled: true }
                ],
                body: {
                  type: 'base64',
                  mime: 'image/png',
                  content:
                    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
                },
                delay: { mode: 'none' },
                failure: 'none',
                autoCors: true
              }
            }
          },
          {
            id: 'rule-forward-upload',
            name: 'forward upload',
            enabled: true,
            match: {
              type: 'exact',
              target: `${origin}/target`,
              url: '/rule-upload',
              methods: ['POST'],
              caseSensitive: false
            },
            action: { kind: 'forward' }
          },
          {
            id: 'rule-dynamic',
            name: 'dynamic json',
            enabled: true,
            match: {
              type: 'wildcard',
              url: `${origin}/api/dynamic*`,
              methods: ['GET'],
              caseSensitive: false
            },
            action: {
              kind: 'mock',
              response: {
                status: 200,
                statusText: 'OK',
                headers: [],
                body: {
                  type: 'json',
                  content:
                    '{"code": {{randomInt(1, 5)}}, "user": {{randomUser()}}}'
                },
                delay: { mode: 'none' },
                failure: 'none',
                autoCors: true
              }
            }
          }
        ],
        hostMappings: [
          {
            id: 'mapping-cdp',
            enabled: true,
            from: `${origin}/mapped/`,
            to: `${origin}/target`
          }
        ],
        functions: [
          {
            id: 'fn-random-user',
            name: 'randomUser',
            params: [],
            body: 'const id = randomInt(1, 1000); return { id, name: "user-" + id }',
            description: '',
            enabled: true
          }
        ],
        createdAt: now,
        updatedAt: now
      }
    ],
    settings: {
      globalEnabled: true,
      activeProfileId: 'profile-cdp',
      interception: { mode: 'cdp', cdpAutoAttach: true, cdpExcludePatterns: [] },
      theme: 'system',
      forwardTimeoutMs: 30000,
      maxBodyBytes: 5 * 1024 * 1024
    }
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    await serviceWorker.evaluate((value) => chrome.storage.local.set({ mockupState: value }), state)
    await wait(300)
    const seeded = await readState()
    if (seeded?.settings?.interception?.mode === 'cdp') break
  }

  const page = await context.newPage()
  await page.goto(`${origin}/`, { waitUntil: 'load' })
  const tabId = await serviceWorker.evaluate(async () => {
    const tabs = await chrome.tabs.query({})
    const tab = tabs.find((item) => item.url?.startsWith('http://localhost'))
    return tab?.id ?? -1
  })
  assert.ok(tabId > 0, '未能找到测试标签页')

  const options = await context.newPage()
  await options.goto(`chrome-extension://${extensionId}/options/index.html`, { waitUntil: 'load' })
  const sync = await options.evaluate(async () => chrome.runtime.sendMessage({ type: 'cdp:sync' }))
  assert.equal(sync?.ok, true, 'cdp:sync 调用失败')
  console.log('cdp:sync ->', JSON.stringify(sync))

  const attached = await waitForStatus(
    options,
    (result) => Array.isArray(result?.data?.attachedTabs) && result.data.attachedTabs.includes(tabId)
  )
  assert.ok(
    attached?.data?.attachedTabs?.includes(tabId),
    `CDP 未附加到测试标签页（可能是其他调试器占用）：${JSON.stringify(attached)}`
  )
  console.log('✓ CDP attach')

  const image = await page.evaluate(
    (src) =>
      new Promise((resolve) => {
        const img = new Image()
        img.onload = () => resolve({ ok: true, w: img.naturalWidth, h: img.naturalHeight })
        img.onerror = () => resolve({ ok: false })
        img.src = src
        setTimeout(() => resolve({ ok: false, timeout: true }), 5000)
      }),
    `${origin}/api/image`
  )
  assert.equal(image.ok, true, '图片请求未被 CDP Mock')
  assert.equal(image.w, 1)
  assert.equal(image.h, 1)
  console.log('✓ CDP 拦截图片请求')

  const dynamic = await page.evaluate(() => window.runFetch('/api/dynamic'))
  assert.equal(dynamic.ok, true)
  const dynamicJson = JSON.parse(dynamic.text)
  assert.ok(Number.isInteger(dynamicJson.code) && dynamicJson.code >= 1 && dynamicJson.code <= 5)
  assert.ok(dynamicJson.user && dynamicJson.user.id >= 1 && dynamicJson.user.id <= 1000)
  assert.equal(dynamicJson.user.name, `user-${dynamicJson.user.id}`)
  console.log('✓ CDP 自定义函数与动态 JSON')

  const upload = await page.evaluate(() => window.runUpload('/mapped/rule-upload'))
  assert.equal(upload.ok, true, `CDP 上传转发应成功：${upload.error ?? ''}`)
  const uploadPayload = JSON.parse(upload.text)
  assert.equal(uploadPayload.path, '/target/rule-upload')
  assert.equal(uploadPayload.method, 'POST')
  assert.match(uploadPayload.contentType, /^multipart\/form-data; boundary=/)
  assert.ok(uploadPayload.bytes > 0)
  assert.ok(uploadPayload.body.includes('file-content-123'), 'CDP 转发应保留文件内容')
  const uploadRaw = Buffer.from(uploadPayload.bodyBase64, 'base64')
  assert.ok(
    uploadRaw.includes(Buffer.from([0, 1, 2, 3, 250, 251, 252, 253, 254, 255])),
    'CDP 转发应逐字节保留二进制文件内容'
  )
  console.log('✓ CDP FormData 上传转发')

  await wait(300)
  const cdpLogs = await serviceWorker.evaluate(async (id) => {
    const key = `mockupLogs:${id}`
    const result = await chrome.storage.session.get(key)
    return result[key] ?? []
  }, tabId)
  const imageLog = cdpLogs.find((entry) => entry.url.endsWith('/api/image') && entry.source === 'cdp')
  assert.ok(imageLog, 'CDP Mock 应写入请求记录')
  assert.equal(imageLog.status, 200)
  assert.match(imageLog.bodyPreview, /image\/png/)
  console.log('✓ CDP 请求记录')

  await serviceWorker.evaluate(async () => {
    const result = await chrome.storage.local.get('mockupState')
    const value = result.mockupState
    value.settings.globalEnabled = false
    await chrome.storage.local.set({ mockupState: value })
  })
  const detached = await waitForStatus(
    options,
    (result) => Array.isArray(result?.data?.attachedTabs) && !result.data.attachedTabs.includes(tabId)
  )
  assert.ok(
    !detached?.data?.attachedTabs?.includes(tabId),
    `暂停后 CDP 未分离：${JSON.stringify(detached)}`
  )
  await wait(400)
  const imageAfterPause = await page.evaluate(
    (src) =>
      new Promise((resolve) => {
        const img = new Image()
        img.onload = () => resolve({ ok: true })
        img.onerror = () => resolve({ ok: false })
        img.src = `${src}?paused=1`
        setTimeout(() => resolve({ ok: false, timeout: true }), 5000)
      }),
    `${origin}/api/image`
  )
  // 暂停后请求回到真实服务；/api/image 返回 JSON，无法作为图片解码。
  assert.equal(imageAfterPause.ok, false, '暂停后图片请求仍被 Mock')
  console.log('✓ 暂停后 CDP 分离并放行')

  console.log('\nCDP E2E 全部通过')
} finally {
  await context.close()
  server.close()
  fs.rmSync(userDataDir, { recursive: true, force: true })
  fs.rmSync(dist, { recursive: true, force: true })
}
