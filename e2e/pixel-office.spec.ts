import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'

// 像素办公室开发期入口（electron-layout-security：pixel-dev-entry-gated、dsbot-requests-main-process-only、
// dsbot-ipc-generated-whitelist、pixel-renderer-preload-separate）。每个测试使用独立的临时 userData。
const PIXEL_ARG = '--dsh-pixel-office'
const PIXEL_URL = 'app://local/pixel.html'

let userDataDir: string
let fake: FakeDsh
let app: ElectronApplication | null = null

test.beforeEach(() => {
  userDataDir = mkdtempSync(join(tmpdir(), 'dsh-anywhere-e2e-'))
  fake = new FakeDsh()
  return fake.start()
})

test.afterEach(async () => {
  try {
    await app?.close()
  } catch {
    // 应用可能已在测试中退出。
  }
  app = null
  await fake.stop()
  rmSync(userDataDir, { recursive: true, force: true })
})

function saveConfig(harnessURL: string): void {
  writeFileSync(join(userDataDir, 'config.json'), JSON.stringify({ harnessURL }))
}

function launchEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') {
      env[key] = value
    }
  }
  return env
}

async function launch(extra: string[]): Promise<ElectronApplication> {
  const launched = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`, ...extra], env: launchEnv() })
  app = launched
  expect(realpathSync(await launched.evaluate(({ app }) => app.getPath('userData')))).toBe(realpathSync(userDataDir))
  return launched
}

async function findPage(match: (url: string) => boolean): Promise<Page> {
  let found: Page | undefined
  await expect
    .poll(() => {
      found = app?.windows().find((p) => match(p.url()))
      return found !== undefined
    })
    .toBe(true)
  return found as Page
}

async function pixelPage(): Promise<Page> {
  await launch([PIXEL_ARG])
  return findPage((url) => url === PIXEL_URL)
}

const status = (page: Page) => page.getByTestId('connection-status')

test.describe('像素办公室开发期入口', () => {
  test('不带开发期参数时主窗口仍为既有本地页面与远程外壳流程', async () => {
    const launched = await launch([])
    const local = await findPage((url) => url === 'app://local/index.html')
    await expect(local.locator('#unconfigured')).toBeVisible()
    expect(launched.windows().some((p) => p.url() === PIXEL_URL)).toBe(false)
    expect(await local.evaluate(() => 'dshPixel' in window)).toBe(false)
  })

  test('未配置时显示未配置；经设置保存带 token 的地址后由主进程换取会话并在线', async () => {
    const page = await pixelPage()
    await expect(status(page)).toHaveAttribute('data-status', 'unconfigured')

    await page.locator('button').first().click()
    const settings = await findPage((url) => url.includes('view=settings'))
    // 设置窗口沿用既有 preload：没有像素调用对象（pixel-renderer-preload-separate）。
    expect(await settings.evaluate(() => ['dshPixel' in window, 'dsh' in window])).toEqual([false, true])
    await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
    await settings.locator('#save').click()

    await expect(status(page)).toHaveAttribute('data-status', 'online')
    await expect(page.getByTestId('team-counts')).toBeVisible()
    // 会话由主进程以原始地址换取，主窗口没有加载远程网页。
    expect(fake.requests.some((r) => r.path.includes('token=*'))).toBe(true)
    expect(app?.windows().some((p) => p.url().startsWith(fake.baseURL))).toBe(false)
    const saved = (JSON.parse(readFileSync(join(userDataDir, 'config.json'), 'utf8')) as { harnessURL: string }).harnessURL
    expect(saved).toBe(fake.baseURL)

    // DS-Bot 请求全部带会话、不带 Origin，Host 为 harness 地址的主机。
    const host = new URL(fake.baseURL).host
    const endpoints = fake.apiRequests.map((r) => r.endpoint ?? r.path)
    expect(endpoints).toEqual(expect.arrayContaining(['hello', 'update-check', 'state', '/api/bot/feed']))
    for (const request of fake.apiRequests) {
      expect(request.origin).toBeUndefined()
      expect(request.host).toBe(host)
    }
  })

  test('feed 推送 revision 后团队计数更新', async () => {
    fake.setTeam({ bots: [{ id: 'a' }], rooms: [], sections: [], agents: [] })
    const page = await pixelPage()
    await page.locator('button').first().click()
    const settings = await findPage((url) => url.includes('view=settings'))
    await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
    await settings.locator('#save').click()
    await expect(status(page)).toHaveAttribute('data-status', 'online')
    await expect(page.getByTestId('team-counts')).toContainText('1')
    await expect.poll(() => fake.openFeeds).toBe(1)

    fake.setTeam({ bots: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], rooms: [{ id: 'r' }], sections: [], agents: [] })
    await expect(page.getByTestId('team-counts')).toContainText('3')
  })

  test('页面拿不到 cookie 与令牌，只有白名单调用；未登记端点被拒', async () => {
    const page = await pixelPage()
    await page.locator('button').first().click()
    const settings = await findPage((url) => url.includes('view=settings'))
    await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
    await settings.locator('#save').click()
    await expect(status(page)).toHaveAttribute('data-status', 'online')

    const probe = await page.evaluate(async () => {
      const api = (window as unknown as { dshPixel: Record<string, (...args: unknown[]) => Promise<unknown>> }).dshPixel
      const state = (await api['call']?.('state', {})) as { ok: boolean; value?: { revision?: unknown } }
      const send = await api['call']?.('send', { text: 'hi' })
      const feed = await api['call']?.('feed', {})
      const snapshot = await api['getSnapshot']?.()
      return {
        cookie: document.cookie,
        hasDsh: 'dsh' in window,
        keys: Object.keys(api).sort(),
        stateOk: state.ok,
        hasRevision: typeof state.value?.revision === 'number',
        send,
        feed,
        snapshot: JSON.stringify(snapshot)
      }
    })
    expect(probe.cookie).toBe('')
    expect(probe.hasDsh).toBe(false)
    expect(probe.keys).toEqual(['call', 'getSnapshot', 'onSnapshot', 'openSettings', 'retry'])
    expect(probe.stateOk).toBe(true)
    expect(probe.hasRevision).toBe(true)
    expect(probe.send).toEqual({ ok: false, reason: 'not-allowed', error: '该调用不在允许范围内' })
    expect(probe.feed).toEqual({ ok: false, reason: 'not-allowed', error: '该调用不在允许范围内' })
    expect(probe.snapshot).not.toContain(VALID_TOKEN)
    expect(probe.snapshot).not.toContain(new URL(fake.baseURL).host)
    expect(probe.snapshot).not.toContain('dsh_session')
  })

  test('会话失效（401）时显示会话失效', async () => {
    saveConfig(fake.baseURL)
    const page = await pixelPage()
    await expect(status(page)).toHaveAttribute('data-status', 'auth-expired')
    expect(fake.apiRequests.every((r) => r.origin === undefined)).toBe(true)
  })

  test('Host 或 Origin 被拒（403）时显示请求被拒', async () => {
    saveConfig(fake.baseURL)
    fake.apiStatus(403)
    const page = await pixelPage()
    await expect(status(page)).toHaveAttribute('data-status', 'forbidden-host')
  })
})
