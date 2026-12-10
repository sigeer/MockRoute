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

  const seedState = async (value) => {
    await serviceWorker.evaluate(async (next) => {
      await chrome.storage.local.set({ mockupState: next })
    }, value)
    await wait(600)
  }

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
        domains: ['localhost'],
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
                    '{"code": {{randomInt(1, 5)}}, "user": {{randomUser()}}, "name": "{{randomString(4)}}", "page": {{request.query.page}}}'
                },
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
          },
          {
            id: 'rule-forward-upload',
            name: 'forward upload',
            enabled: true,
            match: {
              type: 'exact',
              target: `http://127.0.0.1:${port}/target`,
              url: '/rule-upload',
              methods: ['POST'],
              caseSensitive: false
            },
            action: { kind: 'forward' }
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

  const dynamicResult = await page.evaluate(() => window.runFetch('/api/dynamic?page=2'))
  assert.equal(dynamicResult.ok, true)
  const dynamic = JSON.parse(dynamicResult.text)
  assert.ok(Number.isInteger(dynamic.code) && dynamic.code >= 1 && dynamic.code <= 5)
  assert.ok(dynamic.user && dynamic.user.id >= 1 && dynamic.user.id <= 1000)
  assert.equal(dynamic.user.name, `user-${dynamic.user.id}`)
  assert.match(dynamic.name, /^[A-Za-z0-9]{4}$/)
  assert.equal(dynamic.page, 2)
  console.log('✓ custom functions and dynamic JSON')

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

  const realXhr = await page.evaluate(() => window.runXhr('/api/real'))
  assert.equal(realXhr.ok, true, '未命中的 XHR 应正常完成')
  assert.equal(realXhr.status, 200)
  assert.equal(JSON.parse(realXhr.text).real, true)
  console.log('✓ XHR passthrough')

  const mapped = await page.evaluate(() => window.runFetch('/mapped/users/1?x=1'))
  assert.equal(mapped.ok, true)
  const mappedJson = JSON.parse(mapped.text)
  assert.equal(mappedJson.target, true)
  assert.equal(mappedJson.path, '/target/users/1')
  console.log('✓ host mapping forward')

  function assertUploaded(result, expectedContent) {
    assert.equal(result.ok, true, `上传请求应成功：${result.error ?? ''}`)
    const payload = JSON.parse(result.text)
    assert.equal(payload.target, true)
    assert.equal(payload.method, 'POST')
    assert.match(payload.contentType, /^multipart\/form-data; boundary=/, '应保留 multipart boundary')
    assert.ok(payload.bytes > 0, '服务端应收到请求体')
    assert.ok(payload.body.includes(expectedContent), '上传文件内容应完整到达服务端')
    assert.match(payload.body, /filename="/, 'multipart 中应包含文件名')
    const raw = Buffer.from(payload.bodyBase64, 'base64')
    assert.ok(
      raw.includes(Buffer.from([0, 1, 2, 3, 250, 251, 252, 253, 254, 255])),
      '二进制文件内容应逐字节保留'
    )
    return payload
  }

  const uploadFetch = await page.evaluate(() => window.runUpload('/mapped/upload'))
  const uploadFetchPayload = assertUploaded(uploadFetch, 'file-content-123')
  assert.equal(uploadFetchPayload.path, '/target/upload')
  console.log('✓ fetch FormData forward via mapping')

  const uploadXhr = await page.evaluate(() => window.runUploadXhr('/mapped/upload'))
  assertUploaded(uploadXhr, 'xhr-file-content')
  console.log('✓ XHR FormData forward via mapping')

  const uploadRule = await page.evaluate(() => window.runUpload('/mapped/rule-upload'))
  const uploadRulePayload = assertUploaded(uploadRule, 'file-content-123')
  assert.equal(uploadRulePayload.path, '/target/rule-upload')
  console.log('✓ fetch FormData forward via rule (same as mapping)')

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
  const pausedXhr = await page.evaluate(() => window.runXhr('/api/mock'))
  assert.equal(pausedXhr.ok, true, '暂停后 XHR 应恢复原生行为')
  assert.equal(pausedXhr.status, 200)
  assert.equal(JSON.parse(pausedXhr.text).real, true)
  const stillInstalled = await page.evaluate(
    () => Boolean(window.__mockupRequestInstalled__)
  )
  assert.equal(stillInstalled, false, '暂停后应恢复原生 fetch / XHR')
  console.log('✓ pause bypasses mock')

  // 场景按页面域名自动匹配：localhost 页面应使用配置了 localhost 的场景。
  const scoped = JSON.parse(JSON.stringify(state))
  scoped.profiles[0].domains = ['example.com']
  const localProfile = JSON.parse(JSON.stringify(state.profiles[0]))
  localProfile.id = 'profile-e2e-local'
  localProfile.name = 'E2E local'
  localProfile.domains = ['localhost']
  localProfile.rules = [
    {
      id: 'rule-local',
      name: 'local only',
      enabled: true,
      match: { type: 'exact', url: `${origin}/api/local`, methods: ['GET'], caseSensitive: false },
      action: {
        kind: 'mock',
        response: {
          status: 200,
          statusText: 'OK',
          headers: [],
          body: { type: 'json', content: '{"local":true}' },
          delay: { mode: 'none' },
          failure: 'none',
          autoCors: true
        }
      }
    }
  ]
  scoped.profiles.push(localProfile)
  await seedState(scoped)

  const scopedPage = await context.newPage()
  await scopedPage.goto(`${origin}/`, { waitUntil: 'load' })
  await wait(400)
  const localResult = await scopedPage.evaluate(() => window.runFetch('/api/local'))
  assert.equal(localResult.ok, true)
  assert.deepEqual(JSON.parse(localResult.text), { local: true })
  const otherProfileResult = await scopedPage.evaluate(() => window.runFetch('/api/mock'))
  assert.equal(JSON.parse(otherProfileResult.text).real, true, '不匹配页面域名的场景不应生效')
  console.log('✓ domain-based profile match')

  // 所有场景都限定域名且当前页面不匹配时，完全不注入、不拦截。
  const unmatched = JSON.parse(JSON.stringify(scoped))
  unmatched.profiles[0].domains = ['example.com']
  unmatched.profiles[1].domains = ['example.org']
  await seedState(unmatched)

  const unmatchedPage = await context.newPage()
  await unmatchedPage.goto(`${origin}/`, { waitUntil: 'load' })
  await wait(400)
  const injected = await unmatchedPage.evaluate(() => Boolean(window.__mockupRequestInstalled__))
  assert.equal(injected, false, '域名不匹配时不应注入拦截脚本')
  const passthrough = await unmatchedPage.evaluate(() => window.runFetch('/api/local'))
  assert.equal(JSON.parse(passthrough.text).real, true, '域名不匹配时应原样放行')
  console.log('✓ unmatched domain disables extension')

  // 空域名的场景不会在任何页面生效：应注销全部内容脚本。
  const noDomains = JSON.parse(JSON.stringify(unmatched))
  noDomains.profiles[0].domains = []
  noDomains.profiles[1].domains = []
  await seedState(noDomains)

  const disabledPage = await context.newPage()
  await disabledPage.goto(`${origin}/`, { waitUntil: 'load' })
  await wait(400)
  const disabledInjected = await disabledPage.evaluate(() =>
    Boolean(window.__mockupRequestInstalled__)
  )
  assert.equal(disabledInjected, false, '空域名场景不应注入拦截脚本')
  const disabledPass = await disabledPage.evaluate(() => window.runFetch('/api/mock'))
  assert.equal(JSON.parse(disabledPass.text).real, true, '空域名场景不应拦截请求')
  console.log('✓ empty domains disable interception')

  // 修改生效域名后，新页面应按新的匹配关系注入。
  const restored = JSON.parse(JSON.stringify(unmatched))
  restored.profiles[0].domains = ['localhost']
  restored.profiles[1].domains = ['example.com']
  await seedState(restored)

  const restoredPage = await context.newPage()
  await restoredPage.goto(`${origin}/`, { waitUntil: 'load' })
  await wait(400)
  const restoredMock = await restoredPage.evaluate(() => window.runFetch('/api/mock'))
  assert.equal(JSON.parse(restoredMock.text).mocked, true, '恢复匹配后应重新启用拦截')
  console.log('✓ domain changes re-register injection')

  // DevTools 动作列跳转：通过 options 深链接直接打开对应规则编辑器。
  const extensionId = new URL(serviceWorker.url()).host
  const optionsPage = await context.newPage()
  await optionsPage.goto(
    `chrome-extension://${extensionId}/options/index.html#/rules?editRule=rule-mock&ts=${Date.now()}`
  )
  const nameInput = optionsPage.locator('.el-drawer input[placeholder="例如：用户详情"]')
  await nameInput.waitFor({ state: 'visible', timeout: 10000 })
  assert.equal(await nameInput.inputValue(), 'mock json', '深链接应打开对应规则')
  console.log('✓ rule editor deep link')

  // 未命中规则的请求：按 URL/方法新建规则并预填表单。
  const newRuleUrl = `${origin}/api/new?x=1`
  await optionsPage.goto(
    `chrome-extension://${extensionId}/options/index.html#/rules?newUrl=${encodeURIComponent(newRuleUrl)}&newMethod=POST&profile=profile-e2e&ts=${Date.now()}`
  )
  await optionsPage.waitForFunction(
    (expected) =>
      document.querySelector('.el-drawer input[placeholder="例如：用户详情"]')?.value ===
      expected,
    'POST /api/new'
  )
  const urlInput = optionsPage.locator(
    '.el-drawer input[placeholder="/users/*"]'
  )
  assert.equal(await urlInput.inputValue(), '/api/new?x=1', '新规则应预填相对路径')
  console.log('✓ new rule prefilled from request')

  // 命中域名映射的请求：新建规则默认使用“目标域 + 相对路径”并预填相对路径。
  const mappedRuleUrl = `${origin}/mapped/users/1`
  const deepLink = (ts) =>
    `chrome-extension://${extensionId}/options/index.html#/rules?newUrl=${encodeURIComponent(mappedRuleUrl)}&newMethod=GET&profile=profile-e2e&ts=${ts}`
  await optionsPage.goto(deepLink(Date.now()))
  await optionsPage.waitForFunction(
    () =>
      document.querySelector('.el-drawer input[placeholder="/users/*"]')?.value === '/users/1'
  )
  console.log('✓ mapped rule prefilled from request')

  // 保存后再次点击同一条请求，应打开已有规则而不是继续新增。
  await optionsPage
    .locator('.el-drawer .mr-drawer-footer button')
    .filter({ hasText: '保存' })
    .click()
  await optionsPage.locator('.el-drawer').waitFor({ state: 'hidden' })

  const mappingTarget = `http://127.0.0.1:${port}/target`
  const countMatchingRules = () =>
    optionsPage.evaluate(async (target) => {
      const state = (await chrome.storage.local.get('mockupState')).mockupState
      return state.profiles
        .flatMap((profile) => profile.rules)
        .filter(
          (rule) =>
            rule.match.target === target &&
            rule.match.url === '/users/1' &&
            rule.match.methods.includes('GET')
        ).length
    }, mappingTarget)

  assert.equal(await countMatchingRules(), 1, '保存后应只有一条规则')

  await optionsPage.goto(deepLink(Date.now()))
  await optionsPage.waitForFunction(
    (expected) =>
      document.querySelector('.el-drawer input[placeholder="例如：用户详情"]')?.value ===
      expected,
    'GET /mapped/users/1'
  )
  assert.equal(await countMatchingRules(), 1, '重复点击同一请求不应新增规则')
  console.log('✓ repeated request edits existing rule')

  console.log('\nE2E 全部通过')
} finally {
  await context.close()
  server.close()
  fs.rmSync(userDataDir, { recursive: true, force: true })
}
