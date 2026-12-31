import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'
import { installPixelDaylightClock } from './pixel-daylight-clock'

// 像素办公室开发期入口（electron-layout-security：pixel-dev-entry-gated、dsbot-requests-main-process-only、
// dsbot-ipc-generated-whitelist、pixel-renderer-preload-separate）。每个测试使用独立的临时 userData。
const PIXEL_URL = 'app://local/pixel.html'

let userDataDir: string
let fake: FakeDsh
let app: ElectronApplication | null = null

test.beforeEach(() => {
  userDataDir = mkdtempSync(join(tmpdir(), 'dsh-anywhere-e2e-'))
  seedPixelMode(userDataDir)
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
  const launched = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`, ...extra], env: { ...launchEnv(), XDG_CONFIG_HOME: userDataDir }, timeout: 30_000 })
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
  const page = await findPage((url) => url === PIXEL_URL)
  // 昼夜与四季（electron-office-daylight）：像素断言前把页面时钟冻结到春季白天并 reload
  await installPixelDaylightClock(page)
  return page
}

const status = (page: Page) => page.getByTestId('connection-status')

test.describe('像素办公室主窗口入口', () => {
  test('显式像素模式下无任何开发期参数时主窗口加载像素办公室且挂像素 preload', async () => {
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
    // 在线后连接状态收成顶栏状态灯（electron-office-hud-skin）：完整面板与 team-counts 不再渲染，总览可见
    await expect(page.locator('.pixel-status')).toHaveCount(0)
    await expect(status(page)).toHaveAttribute('role', 'status')
    await expect(page.getByTestId('overview')).toBeVisible()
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
    // 在线后团队规模由总览反映（electron-office-hud-skin：team-counts 随完整面板一起收起）：此时没有房间，总览没有房间格
    await expect(page.getByTestId('room-cell')).toHaveCount(0)
    await expect.poll(() => fake.openFeeds).toBe(1)

    fake.setTeam({ bots: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], rooms: [{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }], sections: [], agents: [] })
    await expect(page.locator('.pixel-status')).toHaveCount(0)
    await expect(status(page)).toHaveAttribute('data-status', 'online')
    await expect(page.getByTestId('room-cell')).toHaveCount(3)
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
    // 暴露面是排序后的精确数组（不用包含断言）：32 个正式接口（含 fetchFile、9 个离线通道、6 个关于/自更新受控通道、3 个本机连接路线接口与 1 个测速接口，均已登记于 electron-layout-security）；
    // 测试专用 offlineSetSimulated 仅在显式携带 --dsh-test-offline-sim 时暴露，默认运行不得出现。
    expect(probe.keys).toEqual([
      'call',
      'fetchFile',
      'getAvatarState',
      // 【适配理由：pixel-town-harvest 新增 2 个本机收获标记接口 getHarvested / markHarvested，像素页暴露面 21 → 23】
      'getHarvested',
      // 【适配理由：home-route-manual-selection 新增 3 个本机连接路线接口 getHomeRoute / retryHome / setHomeRoute，像素页暴露面 28 → 31】
      // 【适配理由：home-route-speed-test 新增 1 个连接路线测速接口 homeSpeedTest，像素页暴露面 31 → 32】
      'getHomeRoute',
      'getSnapshot',
      'homeSpeedTest',
      'markHarvested',
      'markRead',
      'officeAboutInfo',
      'officeCheckUpdate',
      'officeDownloadUpdate',
      'officeInstallUpdate',
      'officeSetUpdateSource',
      // 【适配理由：electron-offline-first 新增 5 个只读写主进程本地离线库 / 队列 / 附件目录的通道，像素页暴露面 23 → 28】
      'offlineClearAttachmentQueue',
      'offlineClearCache',
      'offlineEnqueue',
      'offlineListQueue',
      'offlineQueueUsage',
      'offlineReadCache',
      'offlineRemoveQueueItem',
      'offlineRetryQueueItem',
      'offlineSearch',
      'onNotices',
      'onOfficeUpdateProgress',
      'onSnapshot',
      'onTeam',
      'openSettings',
      'retry',
      'retryHome',
      'saveAvatarState',
      'setHomeRoute'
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
    // 在线态下「零新增」才是有效断言：未配置时没有可请求的服务端，订阅就算真发请求也到不了 fake（假绿）。
    const page = await shellOnline()
    await expect(status(page)).toHaveAttribute('data-status', 'online')
    // 取基线前先等后台预取落定（等的是落定，不是放宽）；静默之后窗口内仍须零新增，断言不变。
    await fake.waitForApiQuiet()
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
    // 订阅与取消期间没有发出任何 DS-Bot 请求：先等窗口内可能迟到的请求落定，再核零新增
    await fake.waitForApiQuiet()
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
  async function shellOnline(team: typeof TEAM = TEAM): Promise<Page> {
    fake.setTeam(team)
    const page = await pixelPage()
    await page.locator('button').first().click()
    const settings = await findPage((url) => url.includes('view=settings'))
    await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
    await settings.locator('#save').click()
    await expect(status(page)).toHaveAttribute('data-status', 'online')
    await expect(page.getByTestId('overview')).toBeVisible()
    // 【适配理由：pixel-town-ledger 让像素页在线后自动经既有只读端点 usage 记一笔成长账本（每次恢复在线只读一次）；
    // 下方「基线后零新增」与「新增仅房间只读」两处断言以 online 后的请求数为基线，这里先等这一次只读 usage 落进基线，
    // 断言本身不变、写端点边界不弱化】
    await expect.poll(() => fake.apiRequests.filter((r) => r.endpoint === 'usage').length).toBeGreaterThan(0)
    return page
  }

  // 【适配理由：pixel-town-map 把三级导航收成两级——楼层视图取消，面包屑首项「小镇」直接从小镇全景点建筑进入，再回小镇全景】
  test('两级导航：小镇全景→建筑内部→面包屑「小镇」回到小镇全景', async () => {
    const page = await shellOnline()
    await expect(page.getByTestId('room-cell').first()).toBeVisible()
    await expect(page.getByTestId('town-canvas')).toBeVisible()
    await page.getByTestId('room-cell').first().click()
    await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
    await expect(page.getByTestId('crumb-room')).toContainText('平台组')
    await expect(page.getByTestId('crumb-sep')).toHaveText('›')
    await expect(page.getByTestId('chat-placeholder')).toBeVisible()
    await page.getByTestId('crumb-overview').click()
    await expect(page.getByTestId('overview')).toBeVisible()
    await expect(page.getByTestId('floor-view')).toHaveCount(0)
    await expect(page.getByTestId('crumb-floor')).toHaveCount(0)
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
    // 夹具里的团队数据本身是中文（群名「平台组」等），只断言界面文案：标题、操作，以及列表可读名称的模板
    // 【适配理由：开放工位区不再单列为一个楼层，English 下改为断言页面标题「Town」】
    // 【适配理由：按块分组列表的可读名称由模板拼上团队数据的块名（研发/运营），块名是数据不译；
    //  列表不再并入「整串无中文」，改为只断言英文模板（且不是中文模板）；团队数据在页面就绪时即到达】
    const chrome = await page.evaluate(() => {
      const bar = document.querySelector('.pixel-shell__bar')?.textContent ?? ''
      const heading = document.querySelector('.pixel-overview h1')?.textContent ?? ''
      return [bar, heading].join('\n')
    })
    expect(chrome).not.toMatch(/[\u4e00-\u9fff]/)
    expect(chrome).toContain('Town')
    await expect(page.locator('.pixel-overview__rooms').first()).toBeVisible()
    const listLabels = await page.locator('.pixel-overview__rooms').evaluateAll((uls) => uls.map((ul) => ul.getAttribute('aria-label') ?? ''))
    for (const label of listLabels) {
      expect(label).toMatch(/^Buildings in /)
      expect(label).not.toContain('的建筑列表')
    }
    await page.getByTestId('open-needsyou').click()
    await expect(page.getByTestId('needsyou-panel')).toBeVisible()
    expect(await page.getByTestId('needsyou-panel').locator('h2').textContent()).toBe('Needs you')
  })

  test('markRead 负向断言：未知与非法 id 被拒、不触发 DS-Bot 请求且不崩', async () => {
    const page = await shellOnline()
    // 取基线前先等后台预取落定（pixel-sync 按团队数据预取各会话首页，在线后仍会陆续到达）：等的是落定，不是放宽——
    // 落定之后窗口内仍须零新增，下方断言不变。
    await fake.waitForApiQuiet()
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
    // 同上：取基线前先等后台预取落定；进入房间后新增请求仍只允许 room-chat / chat（断言不变）。
    await fake.waitForApiQuiet()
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

  // —— 动画时钟：完成打勾消退（electron-office-animation-clock t4）——
  // 页面内探针：每 25 毫秒读一次 floor-canvas 的像素。先采基线（待机动画的全部帧都进「已知」），再把带 done 委派的
  // live 推给 fake-dsh；此后每帧统计「不属于任何已知基线帧」的像素数——它就是小人状态变化（含头顶打勾）区域的大小，
// 由涨到落即打勾出现与消失。断言写在该区域的像素差异上，不写绝对坐标。
  const PROBE_THRESHOLD = 40

  function doneWork(roomId: string, botId: string): Record<string, unknown> {
    return {
      work: {
        activeRooms: [],
        approvals: [],
        bots: {},
        delegations: { [roomId]: [{ botId, id: `delegation-done-${botId}`, roomId, status: 'done', startedAt: 1 }] },
        paused: [],
        rooms: {},
        steered: {},
        turns: {},
        waiting: {}
      }
    }
  }

  async function startDoneProbe(page: Page): Promise<void> {
    await page.evaluate((threshold) => {
      interface Probe {
        phase: 'baseline' | 'watch'
        appearedAt: number | null
        fadedAt: number | null
        peak: number
        samples: number
        knownFrames: number
        top: number
        height: number
        grab(): Uint32Array
        stop(): void
      }
      const canvas = document.querySelector('[data-testid="floor-canvas"]') as HTMLCanvasElement
      const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
      const w = canvas.width
      const h = canvas.height
      const grab = (): Uint32Array => new Uint32Array(ctx.getImageData(0, 0, w, h).data.buffer)
      const known: Uint32Array[] = []
      const probe: Probe = {
        phase: 'baseline',
        appearedAt: null,
        fadedAt: null,
        peak: 0,
        samples: 0,
        knownFrames: 0,
        top: -1,
        height: -1,
        grab,
        stop: () => {}
      }
      ;(window as unknown as { __doneProbe: Probe }).__doneProbe = probe
      const startedAt = performance.now()
      const timer = setInterval(() => {
        const frame = grab()
        if (probe.phase === 'baseline') {
          // 只保留互不相同的基线帧（待机 2 帧 → 2 帧），比对成本与基线时长无关
          if (!known.some((k) => k.length === frame.length && k.every((v, i) => v === frame[i]))) known.push(frame)
          probe.knownFrames = known.length
          return
        }
        let unknown = 0
        let top = -1
        let bottom = -1
        for (let i = 0; i < frame.length; i++) {
          const c = frame[i]
          let seen = false
          for (const k of known) {
            if (k[i] === c) {
              seen = true
              break
            }
          }
          if (!seen) {
            unknown++
            const y = (i / w) | 0
            if (top === -1 || y < top) top = y
            if (y > bottom) bottom = y
          }
        }
        probe.samples += 1
        const t = performance.now() - startedAt
        if (unknown >= threshold) {
          probe.peak = Math.max(probe.peak, unknown)
          if (probe.appearedAt === null) {
            probe.appearedAt = t
            probe.top = top
            probe.height = bottom - top + 1
          }
        } else if (probe.appearedAt !== null && probe.fadedAt === null && unknown < threshold / 4) {
          probe.fadedAt = t
        }
      }, 25)
      probe.stop = () => clearInterval(timer)
    }, PROBE_THRESHOLD)
  }

  const probeOf = (page: Page): Promise<{ appearedAt: number | null; fadedAt: number | null; peak: number; samples: number; knownFrames: number; top: number; height: number }> =>
    page.evaluate(() => {
      const p = (window as unknown as { __doneProbe: { appearedAt: number | null; fadedAt: number | null; peak: number; samples: number; knownFrames: number; top: number; height: number } }).__doneProbe
      return { appearedAt: p.appearedAt, fadedAt: p.fadedAt, peak: p.peak, samples: p.samples, knownFrames: p.knownFrames, top: p.top, height: p.height }
    })

  /** 证据截图只在给了目录时写（回归时不落盘）：after 存正常态与减少动态效果下的出现/消失，before 存改前打勾一直挂着的现状。 */
  async function shot(page: Page, name: string): Promise<void> {
    const dir = name === 'baseline-done-check-stuck' ? process.env.DSH_ANIM_EVIDENCE_BEFORE : process.env.DSH_ANIM_EVIDENCE_AFTER
    if (dir === undefined || dir === '') return
    await page.getByTestId('floor-canvas').screenshot({ path: join(dir, `${name}.png`) })
  }

  /** 进入「平台组」的楼层视图，等画布挂载并稳定，启动探针并采完基线，切到观察态。 */
  async function floorWithProbe(page: Page, baselineMs: number): Promise<void> {
    await page.locator('[data-testid="room-cell"]', { hasText: '平台组' }).click()
    await expect(page.getByTestId('floor-canvas')).toBeVisible()
    await page.waitForTimeout(300)
    await startDoneProbe(page)
    await page.waitForTimeout(baselineMs)
    const known = (await probeOf(page)).knownFrames
    expect(known, '基线应采到至少一帧完整画面').toBeGreaterThanOrEqual(1)
    await page.evaluate(() => {
      ;(window as unknown as { __doneProbe: { phase: 'watch' } }).__doneProbe.phase = 'watch'
    })
  }

  // 顶排座位的头顶图标会画到画布上沿之外（sprite 比一格高，图标再画在 sprite 之上）。楼层按 roomId 码点升序装箱，
  // 给「平台组」前面放 6 间 id 更小的空房间，把它挤到第二行，打勾才在画布内。
  const CLOCK_TEAM = {
    ...TEAM,
    rooms: [
      ...[0, 1, 2, 3, 4, 5].map((k) => ({ id: `room-0-${k}`, name: `填充 ${k}`, members: [], admin: '', mode: 'admin', sectionId: 'sec-a' })),
      ...TEAM.rooms
    ]
  }

  test('动画时钟 ① 完成打勾消退：done 委派后打勾出现，并在 doneTicks 个节拍后消失（正常态）', async () => {
    const page = await shellOnline(CLOCK_TEAM)
    // 基线 450 毫秒：覆盖至少两个节拍，待机动画的 2 帧都进「已知」
    await floorWithProbe(page, 450)
    fake.setLive(doneWork('room-1', 'bot-alice'))
    await expect.poll(() => probeOf(page).then((p) => p.appearedAt), { timeout: 3000 }).not.toBeNull()
    console.log(`动画时钟 ① 变化区域：top=${(await probeOf(page)).top} height=${(await probeOf(page)).height} peak=${(await probeOf(page)).peak}`)
    await shot(page, 'normal-appeared')
    await page.waitForFunction(() => (window as unknown as { __doneProbe: { fadedAt: number | null } }).__doneProbe.fadedAt !== null, null, { timeout: 2000 }).catch(() => {})
    const probe = await probeOf(page)
    if (probe.fadedAt === null) await shot(page, 'baseline-done-check-stuck')
    await shot(page, 'normal-faded')
    await page.evaluate(() => (window as unknown as { __doneProbe: { stop(): void } }).__doneProbe.stop())
    expect(probe.peak).toBeGreaterThanOrEqual(PROBE_THRESHOLD)
    expect(probe.fadedAt, '完成打勾应在 doneTicks（4 × 150 毫秒）个节拍后消失，而不是一直挂着').not.toBeNull()
    const shown = (probe.fadedAt as number) - (probe.appearedAt as number)
    // 期望仍是 4 个节拍 = 600 毫秒；下界 300 毫秒（两拍）容忍并行负载下探针的采样延迟，上界约 7 个节拍
    expect(shown).toBeGreaterThanOrEqual(300)
    expect(shown).toBeLessThanOrEqual(1100)
  })

  test('动画时钟 ② 减少动态效果：打勾仍在 doneTicks 个节拍后消失，消失后画面不再变化（动画相位不推进）', async () => {
    const page = await shellOnline(CLOCK_TEAM)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await floorWithProbe(page, 450)
    const baseline = await probeOf(page)
    // 减少动态效果：待机以首帧静态呈现，基线里只有一种画面
    expect(baseline.knownFrames).toBe(1)
    fake.setLive(doneWork('room-1', 'bot-alice'))
    await expect.poll(() => probeOf(page).then((p) => p.appearedAt), { timeout: 3000 }).not.toBeNull()
    await shot(page, 'reduced-appeared')
    await page.waitForFunction(() => (window as unknown as { __doneProbe: { fadedAt: number | null } }).__doneProbe.fadedAt !== null, null, { timeout: 2000 }).catch(() => {})
    const probe = await probeOf(page)
    await shot(page, 'reduced-faded')
    await page.evaluate(() => (window as unknown as { __doneProbe: { stop(): void } }).__doneProbe.stop())
    expect(probe.fadedAt, '减少动态效果下完成打勾也应在 doneTicks 个节拍后消失').not.toBeNull()
    const shown = (probe.fadedAt as number) - (probe.appearedAt as number)
    expect(shown).toBeGreaterThanOrEqual(300)
    expect(shown).toBeLessThanOrEqual(1100)
    // 打勾消失后连续采两帧（相隔数拍）比对：画面相同，动画相位没有推进
    const still = await page.evaluate(async () => {
      const grab = (window as unknown as { __doneProbe: { grab(): Uint32Array } }).__doneProbe.grab
      const a = grab()
      await new Promise((r) => setTimeout(r, 450))
      const b = grab()
      let diff = 0
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++
      return diff
    })
    expect(still).toBe(0)
  })

  // —— 镜头（electron-office-camera t4）——
  // 夹具：在 TEAM 基础上给 sec-a 再加两间空房间（roomId 保持码点序）；sec-a 没有开放区（bot-bob 在 open-floor）。
  // 像素小镇地图（pixel-town-scene-spec）下这四间房排成 29×17 格的小镇（464×272 源像素）：平台组是槽位 1 的南侧建筑、贴着小镇底边；
  // 1280×720 下楼层适配 2 倍、房间 4 倍；2560×1440 下楼层 5 倍、房间 8 倍。
  const CAMERA_TEAM = {
    ...TEAM,
    rooms: [
      { id: 'room-0', name: '空房甲', members: [], admin: '', mode: 'admin', sectionId: 'sec-a' },
      ...TEAM.rooms.slice(0, 1),
      { id: 'room-1b', name: '空房乙', members: [], admin: '', mode: 'admin', sectionId: 'sec-a' },
      ...TEAM.rooms.slice(1)
    ]
  }
  /** CAMERA_TEAM 的小镇尺寸（格）：29 列 × 17 行，由场景布局定；列数在用例里用包围盒宽度核对，行数决定整镇取景的高（含顶部「!」行）。 */
  const CAMERA_TOWN = { columns: 29, rows: 17 }
  const CAMERA_SIZES = [
    { width: 1280, height: 720, tag: '1280x720' },
    { width: 2560, height: 1440, tag: '2560x1440' }
  ]
  interface CanvasBox {
    width: number
    height: number
    minX: number
    minY: number
    maxX: number
    maxY: number
    bboxW: number
    bboxH: number
  }
  /** 窗口内容区尺寸：用 setContentSize（不含菜单栏的尺寸），等到页面 innerWidth/innerHeight 达到目标再稳定一帧。 */
  async function resizeWindow(page: Page, size: { width: number; height: number }): Promise<void> {
    await app?.evaluate(({ BrowserWindow }, s) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(s.width, s.height)
    }, size)
    await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight]), { timeout: 5000 }).toEqual([size.width, size.height])
    await page.waitForTimeout(150)
  }
  /** 场景画布（小镇全景 town-canvas / 建筑内部 floor-canvas）里非背景像素（背景约 r=6、g=7、b=15）的包围盒与画布物理尺寸。 */
  async function canvasBox(page: Page): Promise<CanvasBox> {
    return page.evaluate(() => {
      const canvas = document.querySelector('[data-testid="town-canvas"], [data-testid="floor-canvas"]') as HTMLCanvasElement
      const ctx = canvas.getContext('2d') as CanvasRenderingContext2D
      const { width, height } = canvas
      const data = ctx.getImageData(0, 0, width, height).data
      let minX = width
      let minY = height
      let maxX = -1
      let maxY = -1
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4
          const off = Math.abs(data[i] - 6) + Math.abs(data[i + 1] - 7) + Math.abs(data[i + 2] - 15)
          if (off > 12) {
            if (x < minX) minX = x
            if (x > maxX) maxX = x
            if (y < minY) minY = y
            if (y > maxY) maxY = y
          }
        }
      }
      return { width, height, minX, minY, maxX, maxY, bboxW: maxX - minX + 1, bboxH: maxY - minY + 1 }
    })
  }
  /** 证据截图：只在设了 DSH_CAMERA_EVIDENCE_AFTER 时写场景画布元素图。 */
  async function cameraShot(page: Page, name: string): Promise<void> {
    const dir = process.env.DSH_CAMERA_EVIDENCE_AFTER
    if (dir === undefined || dir === '') return
    await page.locator('[data-testid="town-canvas"], [data-testid="floor-canvas"]').first().screenshot({ path: join(dir, `${name}.png`) })
  }
  /** 进入「平台组」（房间内部）并等画布稳定。 */
  async function enterPlatformRoom(page: Page): Promise<void> {
    await page.locator('[data-testid="room-cell"]', { hasText: '平台组' }).click()
    await expect(page.getByTestId('floor-canvas')).toBeVisible()
    await page.waitForTimeout(400)
  }
  const coverage = (box: CanvasBox): number => Math.max(box.bboxW / box.width, box.bboxH / box.height)
  /** 当前视图里某个场景热区的「每源像素边长」（CSS 像素）：热区的内联宽度 ÷ 它在世界源像素里的宽度（热区没被视口裁剪时成立）。 */
  async function hitPxPerSource(page: Page, kind: string, id: string, sourceWidth: number): Promise<number> {
    const width = await page.evaluate(
      ([k, i]) => {
        const el = document.querySelector(`[data-testid="scene-hit-target"][data-hit-kind="${k}"][data-target-id="${i}"]`) as HTMLElement | null
        return el === null ? 0 : Number.parseFloat(el.style.width) || 0
      },
      [kind, id] as const
    )
    expect(width, `${kind}:${id} 热区应存在且有宽度`).toBeGreaterThan(0)
    return width / sourceWidth
  }

  // 【适配理由：楼层视图取消——「楼层整层居中」改为「小镇全景整镇居中」；全景取景在小镇上方多留一行给「!」，
  //   整镇取景 =（布局行数 + 1）× 16 源像素，画面内容（地面）的中心因此比视口中心低半行（8 源像素 × 倍数）。
  //   垂直方向两档统一断言「可见取景完整包含顶部保留行与整张小镇」：由热区反推每源像素边长，按已知布局宽高核对地面包围盒，
  //   再核对保留行完整在画面内、取景上下居中与只低半行。缩放倍数的比较方式不变】
  test('镜头 ① 小镇全景居中与房间推近：1280×720 与 2560×1440 下房间内部占满主区域的受限轴并推近，小镇全景整镇水平居中、取景完整包含顶部保留行与整张小镇、内容只低半行', async () => {
    const page = await shellOnline(CAMERA_TEAM)
    for (const size of CAMERA_SIZES) {
      await resizeWindow(page, size)
      await enterPlatformRoom(page) // 全景首次进入建筑：直接切到房间取景
      const room = await canvasBox(page)
      // 房间内部的每源像素边长：bot-alice 的身体热区宽 16 源像素
      const roomPx = await hitPxPerSource(page, 'bot', 'bot-alice', 16)
      await cameraShot(page, `camera-${size.tag}-room`)
      await page.getByTestId('crumb-overview').click()
      await expect(page.getByTestId('overview')).toBeVisible()
      await page.waitForTimeout(400) // 建筑内部 → 小镇全景的过渡约 250 毫秒
      const floor = await canvasBox(page)
      // 小镇全景的每源像素边长：平台组建筑热区宽 7 格 × 16 源像素
      const floorPx = await hitPxPerSource(page, 'room', 'room-1', 7 * 16)
      await cameraShot(page, `camera-${size.tag}-floor`)
      console.log(
        `${size.tag} room canvas ${room.width}x${room.height} | room bbox ${room.bboxW}x${room.bboxH} cover=${coverage(room).toFixed(3)} v=${(room.bboxH / room.height).toFixed(3)}` +
          ` | town canvas ${floor.width}x${floor.height} bbox ${floor.bboxW}x${floor.bboxH} dx=${((floor.minX + floor.maxX) / 2 - floor.width / 2).toFixed(1)} minY=${floor.minY} maxY=${floor.maxY} v=${(floor.bboxH / floor.height).toFixed(3)}` +
          ` | px/源像素 room=${roomPx.toFixed(2)} town=${floorPx.toFixed(2)}`
      )
      // 房间内部占满主区域的受限轴：均匀整数倍缩放只保证受限轴满屏，不断言整幅包围盒的中心
      expect(coverage(room), `${size.tag} 房间内部受限轴覆盖率`).toBeGreaterThanOrEqual(0.8)
      // 推近：进入建筑后每个源像素的边长严格大于小镇全景（直接比较缩放倍数）。
      // 小镇全景是整张又高又窄的小镇、按高度适配、垂直方向几乎占满，平台组又是贴着小镇底边的南侧建筑，
      // 原先「房间内部垂直非背景占比更高」的代理不再成立，改为用两边热区的实宽直接换算缩放倍数。
      expect(roomPx, `${size.tag} 房间内部每源像素边长应大于小镇全景（推近）`).toBeGreaterThan(floorPx)
      // 整镇水平居中：X 轴包围盒中心偏差不超过 2 物理像素
      expect(Math.abs((floor.minX + floor.maxX) / 2 - floor.width / 2), `${size.tag} 小镇全景水平居中`).toBeLessThanOrEqual(2)
      // 垂直：整镇取景（含顶部留给「!」的一行）=（行数 + 1）× 16 源像素 × 倍数。两档窗口统一断言「可见取景完整包含顶部保留行与整张小镇」：
      //   地面包围盒的高、宽恰等于布局的 17 行 × 16、29 列 × 16 源像素（任何一边被裁都会变小）；首个非背景行不高于保留行的下沿
      //   （minY ≥ 16 × 倍数：顶部那一行完整在画面内）；取景上下居中（留白均分，±1 物理像素）；内容中心比视口中心低半行
      //   （顶部留给「!」的一行 = 16 源像素，居中后上下各差 8 源像素）。不用「贴边即绿」的 maxY < height - 1，
      //   也不用对扫描下标恒真的 minY ≥ 0。实跑：1280×720 全景画布 1248×315、倍数 1、取景 288；2560×1440 全景画布 2528×1030、倍数 3、取景 864。
      const framingH = (CAMERA_TOWN.rows + 1) * 16 * floorPx
      expect(floorPx, `${size.tag} 小镇全景倍数是整数`).toBe(Math.round(floorPx))
      expect(floor.bboxW, `${size.tag} 小镇全景整张宽度在画面内`).toBe(CAMERA_TOWN.columns * 16 * floorPx)
      expect(floor.bboxH, `${size.tag} 小镇全景整张高度在画面内（上下不裁切）`).toBe(CAMERA_TOWN.rows * 16 * floorPx)
      expect(floor.minY, `${size.tag} 顶部保留行完整在画面内`).toBeGreaterThanOrEqual(16 * floorPx)
      expect(Math.abs(floor.minY - (16 * floorPx + (floor.height - framingH) / 2)), `${size.tag} 小镇全景取景上下居中`).toBeLessThanOrEqual(1)
      expect(Math.abs((floor.minY + floor.maxY) / 2 - (floor.height / 2 + 8 * floorPx)), `${size.tag} 小镇全景内容只低半行`).toBeLessThanOrEqual(2)
    }
  })

  test('镜头 ② 减少动态效果：进入房间直接切到目标取景——受限轴覆盖率不低于 0.8，稳定后相隔两帧画布相同', async () => {
    const page = await shellOnline(CAMERA_TEAM)
    // 【适配理由：electron-office-idle-stroll 起空闲小人会踱步；本条验证的是减少动态效果下镜头不播过渡、稳定后画面不变，
    //   房间里唯一的小人 Alice 处于工作中（不空闲）即可保住「稳定后画面不变」的前提，断言原样保留】
    fake.setLive({ work: { bots: { 'bot-alice': {} } } })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    for (const size of CAMERA_SIZES) {
      await resizeWindow(page, size)
      await enterPlatformRoom(page)
      const room = await canvasBox(page)
      console.log(`${size.tag} (reduced) canvas ${room.width}x${room.height} | room bbox ${room.bboxW}x${room.bboxH} cover=${coverage(room).toFixed(3)}`)
      expect(coverage(room), `${size.tag} 减少动态效果下房间内部受限轴覆盖率`).toBeGreaterThanOrEqual(0.8)
      // 稳定后相隔两帧（数拍）比对：画面相同，没有过渡在播
      const still = await page.evaluate(async () => {
        const canvas = document.querySelector('[data-testid="floor-canvas"]') as HTMLCanvasElement
        const ctx = canvas.getContext('2d') as CanvasRenderingContext2D
        const grab = (): Uint32Array => new Uint32Array(ctx.getImageData(0, 0, canvas.width, canvas.height).data.buffer.slice(0))
        const a = grab()
        await new Promise((r) => setTimeout(r, 450))
        const b = grab()
        let diff = 0
        for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++
        return diff
      })
      expect(still, `${size.tag} 减少动态效果下稳定后画面不再变化`).toBe(0)
      await page.getByTestId('crumb-overview').click()
      await expect(page.getByTestId('overview')).toBeVisible()
    }
  })
})
