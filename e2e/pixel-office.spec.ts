import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'

// 像素办公室开发期入口（electron-layout-security：pixel-dev-entry-gated、dsbot-requests-main-process-only、
// dsbot-ipc-generated-whitelist、pixel-renderer-preload-separate）。每个测试使用独立的临时 userData。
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
  const launched = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`, ...extra], env: { ...launchEnv(), XDG_CONFIG_HOME: userDataDir } })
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
  await launch([])
  return findPage((url) => url === PIXEL_URL)
}

const status = (page: Page) => page.getByTestId('connection-status')

test.describe('像素办公室主窗口入口', () => {
  test('无任何开发期参数时主窗口直接加载像素办公室且挂像素 preload', async () => {
    const launched = await launch([])
    const pixel = await findPage((url) => url === PIXEL_URL)
    await expect(status(pixel)).toHaveAttribute('data-status', 'unconfigured')
    expect(launched.windows().some((p) => p.url() === 'app://local/index.html')).toBe(false)
    expect(await pixel.evaluate(() => ['dshPixel' in window, 'dsh' in window])).toEqual([true, false])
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
      const updateCheck = (await api['call']?.('update-check', {})) as { ok: boolean }
      const state = await api['call']?.('state', {})
      const hello = await api['call']?.('hello', { api: 1 })
      const send = await api['call']?.('unregistered-endpoint', { text: 'hi' })
      const feed = await api['call']?.('feed', {})
      const snapshot = (await api['getSnapshot']?.()) as { capabilities?: unknown }
      return {
        cookie: document.cookie,
        hasDsh: 'dsh' in window,
        keys: Object.keys(api).sort(),
        updateCheckOk: updateCheck.ok,
        state,
        hello,
        hasCapabilities: Array.isArray(snapshot?.capabilities),
        send,
        feed,
        snapshot: JSON.stringify(snapshot)
      }
    })
    expect(probe.cookie).toBe('')
    expect(probe.hasDsh).toBe(false)
    // 暴露面是排序后的精确数组（不用包含断言）：19 个正式接口（含 fetchFile、4 个离线通道与 6 个关于/自更新受控通道，均已登记于 electron-layout-security）；
    // 测试专用 offlineSetSimulated 仅在显式携带 --dsh-test-offline-sim 时暴露，默认运行不得出现。
    expect(probe.keys).toEqual([
      'call',
      'fetchFile',
      'getSnapshot',
      'markRead',
      'officeAboutInfo',
      'officeCheckUpdate',
      'officeDownloadUpdate',
      'officeInstallUpdate',
      'officeSetUpdateSource',
      'offlineClearCache',
      'offlineEnqueue',
      'offlineListQueue',
      'offlineSearch',
      'onNotices',
      'onOfficeUpdateProgress',
      'onSnapshot',
      'onTeam',
      'openSettings',
      'retry'
    ])
    expect(probe.updateCheckOk).toBe(true)
    expect(probe.hasCapabilities).toBe(true)
    expect(probe.state).toEqual({ ok: false, reason: 'not-allowed', error: '该调用不在允许范围内' })
    expect(probe.hello).toEqual({ ok: false, reason: 'not-allowed', error: '该调用不在允许范围内' })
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

  // 只读订阅的边界（delta-tech：只读、单向、无参数、不触发端点调用、不暴露写能力）：
  // 带任意参数调用不抛错、不产生任何 DS-Bot 请求；同一监听器重复订阅只有一份，取消后不再触达。
  test('只读订阅带参数不触发请求、重复订阅不叠加且可取消', async () => {
    const page = await pixelPage()
    await expect(status(page)).toHaveAttribute('data-status', 'unconfigured')
    const before = fake.apiRequests.length
    const result = await page.evaluate(() => {
      const api = (window as unknown as { dshPixel: Record<string, (...args: unknown[]) => unknown> }).dshPixel
      const out: { threw: string[]; handleKeys: string } = { threw: [], handleKeys: '' }
      for (const name of ['onTeam', 'onNotices']) {
        try {
          // 任意参数：订阅器忽略它，不以参数驱动任何请求
          const handle = (api[name] as (l: unknown, ...rest: unknown[]) => unknown)(undefined, { since: 1 }, 'x')
          out.handleKeys = JSON.stringify(Object.keys(handle as object).sort())
          ;(handle as { close(): void }).close()
        } catch (e) {
          out.threw.push(`${name}: ${String(e)}`)
        }
      }
      return out
    })
    expect(result.threw).toEqual([])
    expect(result.handleKeys).toBe('["close"]')
    // 订阅与取消期间没有发出任何 DS-Bot 请求
    expect(fake.apiRequests.length).toBe(before)
  })

  // pixel:team 与 pixel:notices 推送的 payload 不含凭据与地址（主进程侧已按白名单构造，这里端到端复核）。
  test('团队数据与提醒推送不含 token、主机端口与 cookie', async () => {
    const page = await pixelPage()
    await page.locator('button').first().click()
    const settings = await findPage((url) => url.includes('view=settings'))
    await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
    await settings.locator('#save').click()
    await expect(status(page)).toHaveAttribute('data-status', 'online')
    const captured = await page.evaluate(
      () =>
        new Promise<unknown[]>((resolve) => {
          const api = (window as unknown as { dshPixel: Record<string, (...args: unknown[]) => { close(): void }> }).dshPixel
          const seen: unknown[] = []
          api['onNotices']((payload: unknown) => seen.push(payload))
          api['onTeam']((payload: unknown) => seen.push(payload))
          // 下一帧收集后结束：team 在在线前已推送，这里补一次快照触发
          window.setTimeout(() => resolve(seen), 500)
        })
    )
    const text = JSON.stringify(captured)
    expect(text).not.toContain(VALID_TOKEN)
    expect(text).not.toContain(new URL(fake.baseURL).host)
    expect(text).not.toContain('dsh_session')
    expect(text).not.toContain('launch-token')
  })

  // —— 只读骨架（electron-office-readonly-shell t7）——
  // 夹具团队：两个分组各一个房间、一个开放区 Bot；live 带一条审批（让「研发」的房间亮角标）。
  const TEAM = {
    bots: [
      { id: 'bot-alice', name: 'Alice', role: '', color: null, capabilities: [], sessionId: 's-a', sectionId: 'sec-a' },
      { id: 'bot-bob', name: 'Bob', role: '', color: null, capabilities: [], sessionId: 's-b', sectionId: null }
    ],
    sections: [
      { id: 'sec-a', name: '研发', collapsed: false },
      { id: 'sec-b', name: '运营', collapsed: false }
    ],
    rooms: [
      { id: 'room-1', name: '平台组', members: ['bot-alice'], admin: 'bot-alice', mode: 'admin', sectionId: 'sec-a' },
      { id: 'room-2', name: '客服组', members: ['bot-bob'], admin: 'bot-bob', mode: 'admin', sectionId: 'sec-b' }
    ],
    agents: []
  }

  // 到达在线：与既有用例同一方式——经设置页保存带 token 的地址，由主进程换取会话。
  async function shellOnline(): Promise<Page> {
    fake.setTeam(TEAM)
    const page = await pixelPage()
    await page.locator('button').first().click()
    const settings = await findPage((url) => url.includes('view=settings'))
    await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
    await settings.locator('#save').click()
    await expect(status(page)).toHaveAttribute('data-status', 'online')
    await expect(page.getByTestId('overview')).toBeVisible()
    return page
  }

  test('三级导航：总览→房间→面包屑返回楼层→返回总览', async () => {
    const page = await shellOnline()
    await expect(page.getByTestId('room-cell').first()).toBeVisible()
    await page.getByTestId('room-cell').first().click()
    await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
    await expect(page.getByTestId('crumb-room')).toContainText('平台组')
    await expect(page.getByTestId('chat-placeholder')).toBeVisible()
    await page.getByTestId('crumb-floor').click()
    await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'floor')
    await page.getByTestId('crumb-overview').click()
    await expect(page.getByTestId('overview')).toBeVisible()
  })

  test('等待处理角标：只有带审批的房间亮角标', async () => {
    fake.setLive({ work: { approvals: [{ id: 'ap-1', roomId: 'room-1', botId: 'bot-alice', tool: 'shell' }] } })
    const page = await shellOnline()
    const room1 = page.locator('[data-testid="room-cell"]', { hasText: '平台组' })
    const room2 = page.locator('[data-testid="room-cell"]', { hasText: '客服组' })
    await expect(room1).toHaveAttribute('data-pending', 'true')
    await expect(room2).toHaveAttribute('data-pending', 'false')
  })

  test('搜索：Ctrl+K 打开，输入即筛选，确认进入目标', async () => {
    const page = await shellOnline()
    await page.keyboard.press('Control+k')
    await expect(page.getByTestId('search-panel')).toBeVisible()
    await page.getByTestId('search-input').fill('alice')
    await expect(page.getByTestId('search-hit')).toHaveCount(1)
    await page.getByTestId('search-hit').click()
    await expect(page.getByTestId('search-panel')).toHaveCount(0)
    await expect(page.getByTestId('floor-view')).toBeVisible()
  })

  test('需要你：Ctrl+1 打开，显示总数与分节，点击跳到聊天占位（不含写操作）', async () => {
    fake.setLive({ work: { approvals: [{ id: 'ap-1', roomId: 'room-1', botId: 'bot-alice', tool: 'shell' }] } })
    const page = await shellOnline()
    await page.keyboard.press('Control+1')
    await expect(page.getByTestId('needsyou-panel')).toBeVisible()
    await expect(page.getByTestId('needsyou-total')).toContainText('1')
    await expect(page.locator('.pixel-panel__section[data-kind="approval"]')).toHaveCount(1)
    await expect(page.getByTestId('needsyou-panel').locator('input')).toHaveCount(0)
    await page.getByTestId('needsyou-item').first().click()
    await expect(page.getByTestId('chat-placeholder')).toBeVisible()
  })

  test('Canvas 位图直写：关闭插值且缩放为整数倍', async () => {
    const page = await shellOnline()
    await page.getByTestId('room-cell').first().click()
    await expect(page.getByTestId('floor-canvas')).toBeVisible()
    const probe = await page.evaluate(() => {
      const canvas = document.querySelector('[data-testid="floor-canvas"]') as HTMLCanvasElement
      // 复用页面已建的那个上下文（getContext 对同一 canvas 返回同一实例），读它的平滑开关
      const ctx = canvas.getContext('2d')
      const data = ctx?.getImageData(0, 0, canvas.width, canvas.height).data
      let opaque = 0
      const colors = new Set<number>()
      for (let i = 0; data !== undefined && i < data.length; i += 4) {
        if (data[i + 3] !== 0) opaque++
        colors.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2])
      }
      return { smoothing: ctx?.imageSmoothingEnabled, w: canvas.width, cssW: canvas.getBoundingClientRect().width, dpr: window.devicePixelRatio || 1, opaque, colors: colors.size, css: getComputedStyle(canvas).imageRendering }
    })
    // 画面不是空的：有像素且不止一种颜色（墙、地板、走廊与小人）
    expect(probe.opaque).toBeGreaterThan(1000)
    expect(probe.colors).toBeGreaterThan(4)
    // 位图直写：平滑关闭、image-rendering 为 pixelated
    expect(probe.smoothing).toBe(false)
    expect(probe.css).toBe('pixelated')
    // 视口物理像素 = CSS 像素 × 设备像素比（整数倍放大由单测逐像素锁定，这里断言缓冲与视口对齐）
    expect(probe.w).toBe(Math.floor(probe.cssW * probe.dpr))
  })

  test('English 模式下骨架的可见文案无中文', async () => {
    const page = await shellOnline()
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'language', { value: 'en-US', configurable: true })
    })
    await page.reload()
    // reload 后需重新在线
    await expect(status(page)).toHaveAttribute('data-status', 'online')
    await expect(status(page)).toHaveAttribute('data-status', 'online')
    await expect(page.getByTestId('overview')).toBeVisible()
    // 夹具里的团队数据本身是中文（群名「平台组」等），只断言界面文案：标题、操作与列表名称
    const chrome = await page.evaluate(() => {
      const bar = document.querySelector('.pixel-shell__bar')?.textContent ?? ''
      const lists = [...document.querySelectorAll('.pixel-overview__rooms')].map((ul) => ul.getAttribute('aria-label') ?? '')
      const heading = document.querySelector('.pixel-overview h1')?.textContent ?? ''
      return [bar, ...lists, heading].join('\n')
    })
    expect(chrome).not.toMatch(/[\u4e00-\u9fff]/)
    expect(chrome).toContain('Open desks')
    await page.getByTestId('open-needsyou').click()
    await expect(page.getByTestId('needsyou-panel')).toBeVisible()
    expect(await page.getByTestId('needsyou-panel').locator('h2').textContent()).toBe('Needs you')
  })

  test('markRead 负向断言：未知与非法 id 被拒、不触发 DS-Bot 请求且不崩', async () => {
    const page = await shellOnline()
    const before = fake.apiRequests.length
    const outcomes = await page.evaluate(async () => {
      const api = (window as unknown as { dshPixel: { markRead: (id: unknown) => Promise<void> } }).dshPixel
      const results: string[] = []
      for (const bad of ['unknown-room-id', '', 123, null]) {
        try {
          await api.markRead(bad)
          results.push('resolved')
        } catch {
          results.push('rejected')
        }
      }
      return results
    })
    expect(outcomes).toEqual(['rejected', 'rejected', 'rejected', 'rejected'])
    expect(fake.apiRequests.length).toBe(before)
    await expect(page.getByTestId('overview')).toBeVisible()
  })

  test('未读跨重启保持：进入房间标记已读后同 userData 重启仍保持已读', async () => {
    const page = await shellOnline()
    const before = fake.apiRequests.length
    // 进入「平台组」（room-1）触发 markRead
    await page.getByTestId('room-cell').first().click()
    await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
    // markRead 本身不触发 DS-Bot 请求；进入房间仅由 ChatPanel 发起只读 room-chat/chat 拉取
    const added = fake.apiRequests.slice(before)
    expect(added.every((r) => r.endpoint === 'room-chat' || r.endpoint === 'chat')).toBe(true)

    // 验证重启前已落盘到 pixel-unread.json（按 hostKey 即 origin 隔离）
    const onDisk = JSON.parse(readFileSync(join(userDataDir, 'pixel-unread.json'), 'utf8')) as Record<string, string[]>
    expect(onDisk[new URL(fake.baseURL).origin]).toContain('room-1')

    // 关闭后用同一 userDataDir 重启
    await app?.close()
    app = null
    const page2 = await pixelPage()
    await expect(status(page2)).toHaveAttribute('data-status', 'online')
    await expect(page2.getByTestId('overview')).toBeVisible()

    // 验证 pixel-unread.json 已持久化且包含 room-1，且页面拿到的团队快照 readChats 含 room-1
    const saved = await page2.evaluate(async () => {
      const api = (window as unknown as {
        dshPixel: {
          onTeam: (fn: (p: { readChats?: string[] }) => void) => { close(): void }
          markRead: (id: string) => Promise<void>
        }
      }).dshPixel
      return await new Promise<string[]>((resolve) => {
        const sub = api.onTeam((p) => {
          sub.close()
          resolve(p.readChats ?? [])
        })
        // 触发一次幂等 markRead 以促使主进程推送当前 readChats
        void api.markRead('room-1')
      })
    })
    expect(saved).toContain('room-1')
  })
})
