import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import type { FakeTeam } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'

// 像素外壳皮肤（electron-office-hud-skin）：在线状态灯与非在线展开、主题/强调色/本机外观跟随且像素场景不变、
// 顶栏像素图标按钮与面包屑通用名称回退、九宫格像素皮肤与高对比度回退、English 无未本地化中文。
// 沿用 pixel-office / pixel-font 的 Electron 启动方式与 FakeDsh：每个 test 独立临时 userData 与 FakeDsh，
// 在线会话经设置窗口保存带 token 的地址换取（不直接写含 token 的 config.json）；证据图仅在 DSH_HUD_EVIDENCE_AFTER 设置时落盘。
test.setTimeout(120_000)

const PIXEL_URL = 'app://local/pixel.html'
const CJK = /[\u4e00-\u9fff]/
type Lang = 'zh' | 'en'
const LANG_ENV: Record<Lang, string> = { zh: 'zh_CN.UTF-8', en: 'en_US.UTF-8' }
const EVIDENCE = process.env.DSH_HUD_EVIDENCE_AFTER

const bot = (id: string, name: string, sectionId: string | null): Record<string, unknown> => ({
  id,
  name,
  role: '',
  color: null,
  capabilities: [],
  sessionId: `s-${id}`,
  sectionId
})
const room = (id: string, name: string | undefined, member: string, sectionId: string): Record<string, unknown> => ({
  id,
  ...(name === undefined ? {} : { name }),
  members: [member],
  admin: member,
  mode: 'admin',
  sectionId
})
// 团队夹具：中英文各一套；第二个房间故意缺 name（id 为 session-raw-room-id），用于面包屑通用名称回退。
// motion 固定 quiet 让像素场景静止，便于切换主题前后逐像素比较画布。
const teamOf = (lang: Lang, prefs: Record<string, unknown> = {}): FakeTeam =>
  ({
    bots: [bot('bot-alice', 'Alice', 'sec-a'), bot('bot-bob', 'Bob', null)],
    sections: [
      { id: 'sec-a', name: lang === 'zh' ? '研发' : 'Engineering', collapsed: false },
      { id: 'sec-b', name: lang === 'zh' ? '运营' : 'Operations', collapsed: false }
    ],
    rooms: [
      room('room-1', lang === 'zh' ? '平台组' : 'Platform', 'bot-alice', 'sec-a'),
      room('session-raw-room-id', undefined, 'bot-bob', 'sec-b')
    ],
    agents: [],
    prefs: { motion: 'quiet', ...prefs }
  }) as unknown as FakeTeam

interface Session {
  app: ElectronApplication
  page: Page
  close(): Promise<void>
}

interface LaunchOptions {
  /** 先写入 config.json 的地址（不带 token）：用于会话失效 / 请求被拒等非在线展开态。 */
  configUrl?: string
}

/** 按语言启动 Electron（独立临时 userData），返回像素页；configUrl 存在时先写配置再启动。 */
async function launchPixel(lang: Lang, options: LaunchOptions = {}): Promise<Session> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-hud-ud-'))
  seedPixelMode(userDataDir)
  if (options.configUrl !== undefined) writeFileSync(join(userDataDir, 'config.json'), JSON.stringify({ harnessURL: options.configUrl }))
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') env[key] = value
  }
  env['XDG_CONFIG_HOME'] = userDataDir
  env['LANG'] = LANG_ENV[lang]
  env['LC_ALL'] = LANG_ENV[lang]
  const app = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env, timeout: 30_000 })
  // 诊断向（fix-e2e-online-hang-diag，R1 订正）：Playwright test.use 的 actionTimeout 对 Electron 页面不生效（action 内置默认 30s）；
  // launch 之后给这个 context 设默认超时 15 秒，卡住的 action 会带 action / locator 名点名。只改善点名、不保证偶发不再现。
  app.context().setDefaultTimeout(15_000)
  const close = async (): Promise<void> => {
    try {
      await bounded('session.close：app.close()', 15_000, () => app.close())
    } catch (error) {
      // 应用可能已在测试中退出：非超时错误照旧忽略；超时则先结束应用进程再抛带名错误（诊断向）。
      if (isBoundedTimeout(error)) {
        app.process()?.kill('SIGKILL')
        throw error
      }
    } finally {
      rmSync(userDataDir, { recursive: true, force: true })
    }
  }
  let page: Page | undefined
  await expect
    .poll(() => {
      page = app.windows().find((p) => p.url() === PIXEL_URL)
      return page !== undefined
    })
    .toBe(true)
  return { app, page: page!, close }
}

/** 经设置窗口保存带 token 的地址换取会话，等主页面在线且总览可见。 */
async function goOnline(fake: FakeDsh, session: Session): Promise<void> {
  const page = session.page
  await page.locator('button').first().click()
  let settings: Page | undefined
  await expect
    .poll(() => {
      settings = session.app.windows().find((p) => p.url().includes('view=settings'))
      return settings !== undefined
    })
    .toBe(true)
  await settings!.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
  await settings!.locator('#save').click()
  await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 15000 })
  await expect(page.getByTestId('overview')).toBeVisible()
}

/** 给没有 timeout 选项的调用（app.close()）包一层带名超时：超时报 `e2e 步骤超时 <ms>ms：<label>`。诊断向，只改善点名。 */
async function bounded<T>(label: string, ms: number, run: () => Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`e2e 步骤超时 ${ms}ms：${label}`)), ms)
  })
  const runPromise = run()
  // 超时后被包的调用仍在途：挂一个空 catch，避免它之后失败时变成 unhandled rejection。
  void runPromise.catch(() => {})
  try {
    return await Promise.race([runPromise, timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

function isBoundedTimeout(error: unknown): error is Error {
  return error instanceof Error && error.message.startsWith('e2e 步骤超时')
}

/** 在线启动（独立 FakeDsh 由调用方创建）：设置团队、启动、经设置页在线。 */
async function onlineSession(fake: FakeDsh, team: FakeTeam, lang: Lang = 'zh'): Promise<Session> {
  fake.setTeam(team)
  const session = await launchPixel(lang)
  await session.page.emulateMedia({ reducedMotion: 'reduce' })
  await goOnline(fake, session)
  return session
}

const rootVar = (page: Page, name: string): Promise<string> =>
  page.evaluate((variable) => getComputedStyle(document.documentElement).getPropertyValue(variable).trim(), name)
const mode = (page: Page): Promise<string> => page.evaluate(() => document.documentElement.getAttribute('data-pixel-mode') ?? '')
const shot = async (page: Page, name: string): Promise<void> => {
  if (EVIDENCE !== undefined && EVIDENCE !== '') await page.screenshot({ path: join(EVIDENCE, name) })
}

/** 读页面里若干主题化元素的 computed 背景/文字色（rgb 形式）。 */
const computedColours = (page: Page, selector: string): Promise<{ background: string; color: string }[]> =>
  page.evaluate((sel) => {
    return [...document.querySelectorAll(sel)].slice(0, 3).map((el) => ({ background: getComputedStyle(el).backgroundColor, color: getComputedStyle(el).color }))
  }, selector)

/** 读顶栏全部像素图标按钮的 computed 文字色与其 svg 的 computed 填充色（svg fill=currentColor 时两者相等）。 */
const barIconColours = (page: Page): Promise<{ testid: string; color: string; fill: string }[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll('.pixel-shell__bar .pixel-icon-btn')].map((button) => ({
      testid: button.getAttribute('data-testid') ?? '',
      color: getComputedStyle(button).color,
      fill: getComputedStyle(button.querySelector('svg') as Element).fill
    }))
  )

const hexToRgb = (hex: string): string => {
  const n = parseInt(hex.slice(1), 16)
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`
}

const canvasData = (page: Page): Promise<string> =>
  page.evaluate(() => (document.querySelector('[data-testid="floor-canvas"]') as HTMLCanvasElement | null)?.toDataURL() ?? '')

/** 楼层画布的位图尺寸（由舞台 CSS 尺寸 × dpr 经 ResizeObserver 重设）；不在房间视图时为 0×0。 */
const canvasSize = (page: Page): Promise<{ w: number; h: number }> =>
  page.evaluate(() => {
    const c = document.querySelector('[data-testid="floor-canvas"]') as HTMLCanvasElement | null
    return c ? { w: c.width, h: c.height } : { w: 0, h: 0 }
  })

/** 在顶栏打开设置面板并切到偏好页，返回页面（面板保持打开）。 */
async function openPrefs(page: Page): Promise<void> {
  await page.getByTestId('open-settings').click()
  await expect(page.getByTestId('settings-panel')).toBeVisible()
  await page.getByTestId('settings-tab-prefs').click()
  await expect(page.getByTestId('local-appearance-select')).toBeVisible()
}

test.describe('像素外壳皮肤', () => {
  test('状态灯 ① 在线收成顶栏状态灯；未配置、会话失效与请求被拒仍展开完整面板与操作', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      // 未配置：加载后即 unconfigured，首个按钮仍是打开设置
      const fresh = await launchPixel('zh')
      try {
        await expect(fresh.page.getByTestId('connection-status')).toHaveAttribute('data-status', 'unconfigured')
        await expect(fresh.page.locator('.pixel-status button').first()).toHaveText('打开设置')
      } finally {
        await fresh.close()
      }

      // 会话失效：不带 token 的地址换不到会话，展开说明含 dsh-url 与打开设置按钮
      const expired = await launchPixel('zh', { configUrl: fake.baseURL })
      try {
        await expect(expired.page.getByTestId('connection-status')).toHaveAttribute('data-status', 'auth-expired')
        await expect(expired.page.locator('.pixel-status')).toBeVisible()
        await expect(expired.page.locator('.pixel-status')).toContainText('dsh-url')
        await expect(expired.page.getByRole('button', { name: '打开设置' })).toBeVisible()
        await shot(expired.page, 'hud-status-auth-expired.png')
      } finally {
        await expired.close()
      }

      // 请求被拒（403）：forbidden-host，展开重试与打开设置
      fake.apiStatus(403)
      const forbidden = await launchPixel('zh', { configUrl: fake.baseURL })
      try {
        await expect(forbidden.page.getByTestId('connection-status')).toHaveAttribute('data-status', 'forbidden-host')
        await expect(forbidden.page.getByRole('button', { name: '重试' })).toBeVisible()
        await expect(forbidden.page.getByRole('button', { name: '打开设置' })).toBeVisible()
        fake.apiStatus(null)
      } finally {
        await forbidden.close()
      }

      // 在线：完整面板不显示，状态灯在顶栏 actions 一角
      fake.setTeam(teamOf('zh'))
      const online = await launchPixel('zh')
      try {
        await goOnline(fake, online)
        await expect(online.page.locator('.pixel-status')).toHaveCount(0)
        expect(await online.page.locator('body').innerText()).not.toContain('DSH Office 连接状态')
        await expect(online.page.getByTestId('team-counts')).toHaveCount(0)
        const lamp = online.page.locator('.pixel-shell__bar [data-testid="connection-status"]')
        await expect(lamp).toBeVisible()
        await expect(lamp).toHaveAttribute('data-status', 'online')
        await expect(lamp).toHaveAttribute('role', 'status')
        await expect(lamp).toHaveAttribute('aria-label', /.+: .+/)
        await expect(lamp.locator('[aria-hidden="true"]')).toHaveCount(1)
      } finally {
        await online.close()
      }
    } finally {
      await fake.stop()
    }
  })

  test('主题 ② 团队主题、强调色与本机外观跟随，HUD 与聊天面板随动，像素场景逐像素不变', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      const session = await onlineSession(fake, teamOf('zh'))
      const { page } = session
      try {
        // 默认 deepseek；本机外观默认 system，跟随系统（此处为浅色）
        expect(await mode(page)).toBe('light')
        expect(await rootVar(page, '--px-bg')).toBe('#fcfcfc')

        // 本机外观切到 dark：变量、data-pixel-mode 与 HUD 卡片背景一起变
        await openPrefs(page)
        await page.getByTestId('local-appearance-select').selectOption('dark')
        await expect.poll(() => mode(page)).toBe('dark')
        expect(await rootVar(page, '--px-bg')).toBe('#141414')
        await expect.poll(() => computedColours(page, '.pixel-overview__cell').then((c) => c[0]?.background)).toBe(hexToRgb('#1f1f1f'))
        await page.getByTestId('settings-panel-close').click()
        await expect(page.getByTestId('settings-panel')).toHaveCount(0)
        // 深色主题：顶栏像素图标随按钮文字色（--px-text）着色（svg fill=currentColor），不再落成默认的纯黑
        expect(await rootVar(page, '--px-text')).toBe('#f2f2f2')
        const darkIcons = await barIconColours(page)
        expect(darkIcons.length).toBeGreaterThanOrEqual(8)
        for (const icon of darkIcons) {
          expect(icon.color, icon.testid).toBe(hexToRgb('#f2f2f2'))
          expect(icon.fill, icon.testid).toBe(icon.color)
          expect(icon.fill, icon.testid).not.toBe('rgb(0, 0, 0)')
        }
        await shot(page, 'hud-overview-dark.png')

        // 总览层没有楼层画布：进入房间后读取像素场景位图（motion quiet，场景静止）
        await page.locator('[data-testid="room-cell"]').first().click()
        await expect(page.getByTestId('floor-canvas')).toBeVisible()
        // 画布常驻但位图尺寸随舞台布局经 ResizeObserver 重设：进房间后先等尺寸稳定（150ms 内两次读数一致），再拍基线
        await expect
          .poll(async () => {
            const a = await canvasSize(page)
            await page.waitForTimeout(150)
            const b = await canvasSize(page)
            return a.w > 0 && a.w === b.w && a.h === b.h
          })
          .toBe(true)
        const beforeSize = await canvasSize(page)
        const canvasBefore = await canvasData(page)
        expect(canvasBefore.startsWith('data:image/png')).toBe(true)

        // feed 推送同团队的 paper 主题与强调色：主题与强调色跟随，场景位图不变
        fake.setTeam(teamOf('zh', { theme: 'paper', accent: '#FF6900' }))
        await expect.poll(() => rootVar(page, '--px-bg')).toBe('#1f1e1b')
        await expect.poll(() => rootVar(page, '--px-accent')).toBe('#ff6900')
        expect(await page.evaluate(() => document.documentElement.getAttribute('data-pixel-theme'))).toBe('paper')
        const afterSize = await canvasSize(page)
        expect(afterSize, `画布尺寸应稳定：换主题前 ${beforeSize.w}×${beforeSize.h}，换主题后 ${afterSize.w}×${afterSize.h}`).toEqual(beforeSize)
        expect(await canvasData(page)).toBe(canvasBefore)

        // 已在房间视图：聊天面板可见，其背景与文字取主题变量
        const chat = page.getByTestId('pixel-chat')
        await expect(chat).toBeVisible()
        await expect.poll(() => chat.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(hexToRgb('#2a2925'))
        expect(await chat.evaluate((el) => getComputedStyle(el).color)).toBe(hexToRgb('#f3f0e8'))
        expect(await rootVar(page, '--px-text')).toBe('#f3f0e8')
        await shot(page, 'hud-chat-dark.png')
        // 回总览：总览卡片跟随新主题
        await page.getByTestId('crumb-overview').click()
        await expect(page.getByTestId('overview')).toBeVisible()
        await expect.poll(() => computedColours(page, '.pixel-overview__cell').then((c) => c[0]?.background)).toBe(hexToRgb('#2a2925'))
        await shot(page, 'hud-overview-paper.png')

        // 本机外观切到 light：paper 浅色
        await openPrefs(page)
        await page.getByTestId('local-appearance-select').selectOption('light')
        await expect.poll(() => mode(page)).toBe('light')
        await expect.poll(() => rootVar(page, '--px-bg')).toBe('#faf9f5')
        await page.getByTestId('settings-panel-close').click()
        await shot(page, 'hud-overview-light.png')

        // 浅色下打开管理面板：对话框套像素九宫格皮肤
        await page.getByTestId('open-manage-bots').click()
        await expect(page.locator('.pixel-manage-panel')).toBeVisible()
        await shot(page, 'hud-manage-panel-light.png')
      } finally {
        await session.close()
      }
    } finally {
      await fake.stop()
    }
  })

  test('图标 ③ 顶栏按钮是像素图标：可读名称与快捷键提示保留，静音切换，键盘焦点可见；面包屑缺名显示通用名称', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      const session = await onlineSession(fake, teamOf('zh'))
      const { page } = session
      try {
        const bar = page.locator('.pixel-shell__bar')
        const shortcuts: Record<string, string> = {
          'open-manage-bots': 'shift+b',
          'open-manage-agents': 'shift+a',
          'open-manage-memory': 'shift+m',
          'open-settings': 'shift+s',
          'open-search': 'k',
          'open-needsyou': '1'
        }
        for (const testid of ['sound-mute-btn', 'open-manage-bots', 'open-manage-agents', 'open-manage-memory', 'open-settings', 'open-offline', 'open-search', 'open-needsyou']) {
          const button = bar.locator(`[data-testid="${testid}"]`)
          await expect(button).toHaveCount(1)
          await expect(button).toHaveClass(/pixel-icon-btn/)
          await expect(button.locator('svg[aria-hidden="true"]')).toHaveCount(1)
          const label = (await button.getAttribute('aria-label')) ?? ''
          expect(label, testid).not.toBe('')
          // 静音按钮原本只有 aria-label 与 aria-pressed、没有快捷键 title
          const title = (await button.getAttribute('title')) ?? ''
          if (testid !== 'sound-mute-btn') expect(title, testid).not.toBe('')
          const shortcut = shortcuts[testid]
          if (shortcut !== undefined) expect(title.toLowerCase(), testid).toContain(shortcut)
          // 可见文字只剩 aria-hidden 的数量角标
          const visibleText = await button.evaluate((el) => [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? '').join(''))
          expect(visibleText.trim(), testid).toBe('')
        }
        const browser = bar.locator('[data-testid="open-manage-browser"]')
        if ((await browser.count()) === 1) expect(await browser.locator('svg[aria-hidden="true"]').count()).toBe(1)
        // 静音：aria-pressed 与 aria-label 切换
        const mute = bar.locator('[data-testid="sound-mute-btn"]')
        await expect(mute).toHaveAttribute('aria-pressed', 'false')
        await expect(mute).toHaveAttribute('aria-label', '静音')
        await mute.click()
        await expect(mute).toHaveAttribute('aria-pressed', 'true')
        await expect(mute).toHaveAttribute('aria-label', '取消静音')
        // 键盘聚焦顶栏按钮：focus-visible 轮廓可见（2px 实线强调色 + 偏移）
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
        for (let i = 0; i < 12; i++) {
          await page.keyboard.press('Tab')
          const focused = await page.evaluate(() => {
            const el = document.activeElement as HTMLElement | null
            return el?.closest('.pixel-shell__bar') !== null && el?.classList.contains('pixel-icon-btn') === true
          })
          if (focused) break
        }
        const outline = await page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null
          const style = el === null ? null : getComputedStyle(el)
          return { matches: el?.matches('.pixel-icon-btn') ?? false, style: style?.outlineStyle ?? '', width: style?.outlineWidth ?? '', offset: style?.outlineOffset ?? '' }
        })
        expect(outline.matches).toBe(true)
        expect(outline.style).toBe('solid')
        expect(outline.width).toBe('2px')
        expect(outline.offset).toBe('2px')
        // 面包屑缺名：第二个房间没有 name，进入后显示通用名称「房间」而不是原始 id
        await page.locator('[data-testid="room-cell"]').nth(1).click()
        await expect(page.getByTestId('crumb-room')).toHaveText('房间')
        expect(await page.locator('.pixel-shell__crumbs').innerText()).not.toContain('session-raw-room-id')
        expect(await page.locator('.pixel-shell__crumbs').innerText()).not.toContain('session-raw-bot-id')
      } finally {
        await session.close()
      }
    } finally {
      await fake.stop()
    }
  })

  test('皮肤 ④ 面板与卡片套九宫格像素边框（挂在 ::before 覆盖层）；高对比度下边框图禁用并回退系统色', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      const session = await onlineSession(fake, teamOf('zh'))
      const { page } = session
      try {
        await page.getByTestId('open-needsyou').click()
        await expect(page.locator('.pixel-panel')).toBeVisible()
        const readFrame = (selector: string): Promise<{ source: string; slice: string; own: string }> =>
          page.evaluate((sel) => {
            const el = document.querySelector(sel) as Element | null
            if (el === null) return { source: '', slice: '', own: '' }
            const before = getComputedStyle(el, '::before')
            return { source: before.borderImageSource, slice: before.borderImageSlice, own: getComputedStyle(el).borderImageSource }
          }, selector)
        for (const selector of ['.pixel-panel', '.pixel-overview__cell']) {
          const frame = await readFrame(selector)
          expect(frame.source, selector).toContain('data:image/svg+xml')
          expect(frame.slice, selector).toContain('3')
          // 边框图挂在覆盖层上，元素本体不设 border-image
          expect(frame.own, selector).toBe('none')
        }
        // 系统高对比度：覆盖层边框图禁用，容器回退系统色
        await page.emulateMedia({ forcedColors: 'active' })
        await expect.poll(() => page.evaluate(() => matchMedia('(forced-colors: active)').matches)).toBe(true)
        for (const selector of ['.pixel-panel', '.pixel-overview__cell']) {
          await expect.poll(() => readFrame(selector).then((f) => f.source)).toBe('none')
        }
        const system = await page.evaluate(() => {
          const cell = document.querySelector('.pixel-overview__cell') as Element
          return { background: getComputedStyle(cell).backgroundColor, color: getComputedStyle(cell).color }
        })
        expect(system.background).not.toBe(system.color)
        await page.emulateMedia({ forcedColors: 'none' })
        await expect.poll(() => readFrame('.pixel-overview__cell').then((f) => f.source.includes('data:image/svg+xml'))).toBe(true)
      } finally {
        await session.close()
      }
    } finally {
      await fake.stop()
    }
  })

  test('English ⑤ 顶栏文本、全部按钮可读名称与快捷键提示、状态灯可读名称均为英文，无未本地化中文', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      const session = await onlineSession(fake, teamOf('en'), 'en')
      const { page } = session
      try {
        const bar = page.locator('.pixel-shell__bar')
        expect(await bar.innerText({ timeout: 15_000 })).not.toMatch(CJK)
        const chrome = await bounded('English ⑤：读取顶栏可读名称', 15_000, () => bar.evaluate((el) =>
          [
            ...[...el.querySelectorAll('button')].flatMap((b) => [b.getAttribute('aria-label') ?? '', b.getAttribute('title') ?? '']),
            ...[...el.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label') ?? '')
          ].join('\n')))
        expect(chrome).not.toMatch(CJK)
        expect(chrome).toContain('Needs you')
        const lamp = bar.locator('[data-testid="connection-status"]')
        await expect(lamp).toHaveAttribute('aria-label', 'Connection status: Online')
        expect(await lamp.innerText()).not.toMatch(CJK)
        await expect(page.locator('.pixel-status')).toHaveCount(0)
        // 英文模式下通用名称也是英文
        await page.locator('[data-testid="room-cell"]').nth(1).click()
        await expect(page.getByTestId('crumb-room')).toHaveText('Room')
      } finally {
        await session.close()
      }
    } finally {
      await fake.stop()
    }
  })

  test('状态灯重试按钮 ⑥ 1024 宽下紧凑不换行、悬停边框变强调色；点击恢复在线后焦点回到状态灯', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      const session = await onlineSession(fake, teamOf('zh'))
      const { app, page } = session
      try {
        const lamp = page.getByTestId('connection-status')
        const retry = page.getByTestId('status-lamp-retry')
        await app.evaluate(({ BrowserWindow }, url) => {
          BrowserWindow.getAllWindows()
            .find((w) => w.webContents.getURL() === url)
            ?.setContentSize(1024, 768)
        }, PIXEL_URL)
        await expect.poll(() => page.evaluate(() => window.innerWidth), { timeout: 5000 }).toBe(1024)

        // 网络不通：连接断开进入重连中，状态灯旁出现重试按钮
        fake.setPaused(true)
        await expect(retry).toBeVisible({ timeout: 30_000 })
        await expect(lamp).toHaveAttribute('data-status', 'reconnecting')

        // 布局：一次取齐，避免两次读取之间状态变化
        const metrics = await page.evaluate(() => {
          const rect = (el: Element): { x: number; y: number; width: number; height: number; right: number } => {
            const { x, y, width, height, right } = el.getBoundingClientRect()
            return { x, y, width, height, right }
          }
          const button = document.querySelector('[data-testid="status-lamp-retry"]') as HTMLElement
          const text = document.createRange()
          text.selectNodeContents(button)
          return {
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            button: rect(button),
            lamp: rect(document.querySelector('[data-testid="connection-status"]') as Element),
            scrollWidth: button.scrollWidth,
            clientWidth: button.clientWidth,
            whiteSpace: getComputedStyle(button).whiteSpace,
            textLines: text.getClientRects().length
          }
        })
        console.log('[pixel-lamp-retry-metrics]', JSON.stringify(metrics))
        expect(metrics.innerWidth).toBe(1024)
        expect(metrics.button.width).toBeGreaterThan(0)
        expect(metrics.button.height).toBeGreaterThan(0)
        expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth)
        expect(metrics.whiteSpace).toBe('nowrap')
        expect(metrics.textLines).toBe(1)
        expect(metrics.button.x).toBeGreaterThanOrEqual(metrics.lamp.right)
        expect(metrics.button.right).toBeLessThanOrEqual(metrics.innerWidth)
        // 与灯同一行：两者垂直中心对齐
        expect(Math.abs(metrics.button.y + metrics.button.height / 2 - (metrics.lamp.y + metrics.lamp.height / 2))).toBeLessThanOrEqual(1)

        // 悬停：边框从文字色变成强调色（用探针把 --px-accent 换算成 computed 色）
        const accent = await page.evaluate(() => {
          const probe = document.createElement('span')
          probe.style.color = 'var(--px-accent)'
          document.body.append(probe)
          const color = getComputedStyle(probe).color
          probe.remove()
          return color
        })
        const borderColour = (): Promise<string> => retry.evaluate((el) => getComputedStyle(el).borderTopColor)
        await page.mouse.move(0, 760)
        await expect.poll(borderColour).not.toBe(accent)
        await retry.hover()
        await expect.poll(borderColour).toBe(accent)

        // 恢复：聚焦并点击重试，按钮随在线卸载，焦点回到状态灯而不是丢到 body
        fake.setPaused(false)
        await retry.focus()
        await retry.click()
        await expect(lamp).toHaveAttribute('data-status', 'online', { timeout: 20_000 })
        await expect(retry).toHaveCount(0)
        await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? document.activeElement?.tagName)).toBe('connection-status')
      } finally {
        fake.setPaused(false)
        await session.close()
      }
    } finally {
      await fake.stop()
    }
  })
})
