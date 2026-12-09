import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { chromium } from 'playwright-core'
import { startFixtureServer } from './fixtures/server.mjs'

const root = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const dist = path.join(root, 'dist')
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
if (!fs.existsSync(path.join(dist, 'manifest.json'))) {
  console.error('未找到 dist/manifest.json，请先运行 pnpm build')
  process.exit(1)
}

const { server, port } = await startFixtureServer()
const origin = `http://localhost:${port}`
const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mockup-e2e-'))

const context = await chromium.launchPersistentContext(userDataDir, {
  executablePath: chromePath,
  headless: false,
  args: [
    `--disable-extensions-except=${dist}`,
    `--load-extension=${dist}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=DialMediaRouteProvider'
  ]
})

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

try {
  let [serviceWorker] = context.serviceWorkers()
  if (!serviceWorker) {
    serviceWorker = await context.waitForEvent('serviceworker', { timeout: 20000 })
  }
  console.log('service worker:', serviceWorker.url())

  const readState = () =>
    serviceWorker.evaluate(async () => {
      const result = await chrome.storage.local.get('mockupState')
      return result.mockupState
    })

  // 等待后台完成首次状态初始化，避免随后写入的种子被默认状态覆盖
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
        id: 'profile-e2e',
        name: 'E2E',
        rules: [
          {
            id: 'rule-mock',
            name: 'mock json',
            enabled: true,
            match: {
              type: 'wildcard',
              url: `${origin}/api/mock*`,
              methods: ['GET'],
              caseSensitive: false
            },
            action: {
              kind: 'mock',
              response: {
                status: 201,
                statusText: 'Created',
                headers: [{ name: 'X-Mock', value: 'yes', enabled: true }],
                body: {
                  type: 'json',
                  content: '{"mocked":true,"rand":"{{randomInt 1 5}}"}'
                },
                delay: { mode: 'none' },
                failure: 'none',
                autoCors: true
              }
            }
          },
          {
            id: 'rule-xhr',
            name: 'xhr text',
            enabled: true,
            match: {
              type: 'exact',
              url: `${origin}/api/xhr`,
              methods: ['GET'],
              caseSensitive: false
            },
            action: {
              kind: 'mock',
              response: {
                status: 200,
                statusText: 'OK',
                headers: [],
                body: { type: 'text', content: 'from-xhr' },
                delay: { mode: 'none' },
                failure: 'none',
                autoCors: true
              }
            }
          },
          {
            id: 'rule-delay',
            name: 'delay',
            enabled: true,
            match: {
              type: 'exact',
              url: `${origin}/api/delay`,
              methods: ['GET'],
              caseSensitive: false
            },
            action: {
              kind: 'mock',
              response: {
                status: 200,
                statusText: 'OK',
                headers: [],
                body: { type: 'json', content: '{"delayed":true}' },
                delay: { mode: 'fixed', fixedMs: 350 },
                failure: 'none',
                autoCors: true
              }
            }
          },
          {
            id: 'rule-error',
            name: 'network error',
            enabled: true,
            match: {
              type: 'exact',
              url: `${origin}/api/error`,
              methods: ['GET'],
              caseSensitive: false
            },
            action: {
              kind: 'mock',
              response: {
                status: 200,
                statusText: 'OK',
                headers: [],
                body: { type: 'empty' },
                delay: { mode: 'none' },
                failure: 'network-error',
                autoCors: true
              }
            }
          },
          {
            id: 'rule-blocked',
            name: 'blocked',
            enabled: true,
            match: {
              type: 'exact',
              url: `${origin}/api/blocked`,
              methods: ['GET'],
              caseSensitive: false
            },
            action: { kind: 'block', reason: 'network-error' }
          }
        ],
        hostMappings: [
          {
            id: 'mapping-1',
            enabled: true,
            from: `${origin}/mapped/`,
            to: `http://127.0.0.1:${port}/target`
          }
        ],
        variables: {},
        createdAt: now,
        updatedAt: now
      }
    ],
    settings: {
      globalEnabled: true,
      activeProfileId: 'profile-e2e',
      interception: { mode: 'page', cdpAutoAttach: true, cdpExcludePatterns: [] },
      theme: 'system',
      forwardTimeoutMs: 30000,
      maxBodyBytes: 5 * 1024 * 1024
    }
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    await serviceWorker.evaluate(async (value) => {
      await chrome.storage.local.set({ mockupState: value })
    }, state)
    await wait(300)
    const seeded = await readState()
    if (seeded?.profiles?.[0]?.rules?.length === state.profiles[0].rules.length) break
  }
  console.log('state seeded')

  const page = await context.newPage()
  await page.goto(`${origin}/`, { waitUntil: 'load' })
  await wait(400)

  const mockResult = await page.evaluate(() => window.runFetch('/api/mock'))
  assert.equal(mockResult.ok, true, 'mock fetch should succeed')
  assert.equal(mockResult.status, 201)
  assert.equal(mockResult.header, 'yes')
  const mocked = JSON.parse(mockResult.text)
  assert.equal(mocked.mocked, true)
  assert.ok(Number(mocked.rand) >= 1 && Number(mocked.rand) <= 5)
  console.log('✓ fetch mock')

  const xhrResult = await page.evaluate(() => window.runXhr('/api/xhr'))
  assert.equal(xhrResult.ok, true)
  assert.equal(xhrResult.text, 'from-xhr')
  console.log('✓ xhr mock')

  const delay = await page.evaluate(() => window.runDelay('/api/delay'))
  assert.ok(delay >= 300, `expected delay >= 300ms, got ${delay}`)
  console.log('✓ delay', delay + 'ms')

  const errorResult = await page.evaluate(() => window.runFetch('/api/error'))
  assert.equal(errorResult.ok, false)
  console.log('✓ network error')

  const blockedResult = await page.evaluate(() => window.runFetch('/api/blocked'))
  assert.equal(blockedResult.ok, false)
  console.log('✓ block action')

  const realResult = await page.evaluate(() => window.runFetch('/api/real'))
  assert.equal(realResult.ok, true)
  assert.equal(JSON.parse(realResult.text).real, true)
  console.log('✓ passthrough')

  const mapped = await page.evaluate(() => window.runFetch('/mapped/users/1?x=1'))
  assert.equal(mapped.ok, true)
  const mappedJson = JSON.parse(mapped.text)
  assert.equal(mappedJson.target, true)
  assert.equal(mappedJson.path, '/target/users/1')
  console.log('✓ host mapping forward')

  await wait(300)
  const logs = await serviceWorker.evaluate(async (pageUrl) => {
    const tabs = await chrome.tabs.query({})
    const tab = tabs.find((item) => item.url === pageUrl) ?? tabs.find((item) => item.id != null && item.url?.startsWith('http://localhost'))
    if (!tab || tab.id == null) return null
    const key = `mockupLogs:${tab.id}`
    const result = await chrome.storage.session.get(key)
    return { tabId: tab.id, entries: result[key] ?? [] }
  }, page.url())
  assert.ok(logs && logs.entries.length > 0, '应写入 DevTools 请求记录')
  const mockLog = logs.entries.find((entry) => entry.url.endsWith('/api/mock'))
  assert.ok(mockLog, '应记录 /api/mock')
  assert.equal(mockLog.status, 201)
  assert.equal(mockLog.action, 'mock')
  assert.match(mockLog.bodyPreview, /mocked/)
  const errorLog = logs.entries.find((entry) => entry.url.endsWith('/api/error'))
  assert.ok(errorLog, '应记录失败的 Mock 请求')
  assert.equal(errorLog.status, 0)
  console.log('✓ DevTools 请求记录', logs.entries.length, '条')

  await serviceWorker.evaluate(async () => {
    const result = await chrome.storage.local.get('mockupState')
    const value = result.mockupState
    value.settings.globalEnabled = false
    await chrome.storage.local.set({ mockupState: value })
  })
  await wait(300)
  const paused = await page.evaluate(() => window.runFetch('/api/mock'))
  assert.equal(paused.ok, true)
  assert.equal(JSON.parse(paused.text).real, true)
  console.log('✓ pause bypasses mock')

  console.log('\nE2E 全部通过')
} finally {
  await context.close()
  server.close()
  fs.rmSync(userDataDir, { recursive: true, force: true })
}
