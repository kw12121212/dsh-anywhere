import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import type { FakeTeam } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'
import { installPixelDaylightClock } from './pixel-daylight-clock'

// 建筑内部全屏场景与可收起聊天对话框（electron-office-fullscreen-scene）：真实 Chromium/Electron 里核对——
// 进房默认展开带头像与名称/建筑招牌的对话框、场景铺满主区域；顶栏气泡按钮 / 对话框收起按钮 / Ctrl/Cmd+Shift+D 收起展开，
// 收起后只剩贴边把手、画布尺寸不变、ChatPanel 不卸载；收起状态按 targetId 记 localStorage，切建筑与重载后保持；
// 经搜索 / 需要你 / 小人热区 / 成员名主动打开聊天强制展开并清除收起记忆；头像 data:image 直接显示、imageRef 经 avatar 端点取图、
// 失败回退像素头部帧；审批 / 房间对象 / 搜索浮层打开时场景仍可见、焦点进入与回焦；成员页签不卸载聊天；
// 1024 宽默认展开时房间内全部热区不与对话框重叠（narrow-1024 截图存 /tmp/dnr-fs/narrow-1024.png，不写仓库）；English 无未本地化中文。
// 沿用 pixel-scene-hit-targets 的 Electron 启动方式与 FakeDsh：每个 test 独立临时 userData 与 FakeDsh，在线会话经设置窗口保存带 token 的地址换取。
test.setTimeout(120_000)

const PIXEL_URL = 'app://local/pixel.html'
const PREFS_KEY = 'dsh.pixel.chat.dialog.collapsed'
/** 1×1 的合法 PNG 与一组解不出图的字节：前者直接显示，后者触发 img 的 error 回退。 */
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
const BROKEN = 'data:image/png;base64,AAAA'

const bot = (id: string, name: string, sectionId: string | null, avatar: Record<string, string>): Record<string, unknown> => ({
  id,
  name,
  role: '',
  color: null,
  capabilities: [],
  sessionId: `s-${id}`,
  sectionId,
  avatar
})

// 夹具：sec-a「研发」两间房——「平台组」Alice（data:image 头像、一张待处理审批）与 Bob（imageRef 头像、一张待处理审批），「客服组」Carol（坏图头像）；都没有群头像。
const TEAM: FakeTeam = ({
  bots: [bot('bot-alice', 'Alice', 'sec-a', { image: PNG }), bot('bot-bob', 'Bob', 'sec-a', { imageRef: 'ref-b' }), bot('bot-carol', 'Carol', 'sec-a', { image: BROKEN })],
  sections: [{ id: 'sec-a', name: '研发', collapsed: false }],
  rooms: [
    { id: 'room-1', name: '平台组', members: ['bot-alice', 'bot-bob'], admin: 'bot-alice', mode: 'admin', sectionId: 'sec-a' },
    { id: 'room-2', name: '客服组', members: ['bot-carol'], admin: 'bot-carol', mode: 'admin', sectionId: 'sec-a' }
  ],
  agents: [],
  prefs: { motion: 'quiet' },
  work: {
    approvals: [
      { id: 'ap-1', sessionId: 's-bot-alice', botId: 'bot-alice', roomId: 'room-1', taskTitle: 'Build', tool: 'bash', reason: 'run tests', answerable: true },
      { id: 'ap-2', sessionId: 's-bot-bob', botId: 'bot-bob', roomId: 'room-1', taskTitle: 'Lint', tool: 'bash', reason: 'lint', answerable: true }
    ]
  }
}) as unknown as FakeTeam

interface Session {
  app: ElectronApplication
  page: Page
  close(): Promise<void>
}

interface CssBox {
  x: number
  y: number
  width: number
  height: number
}

/** 启动 Electron（独立临时 userData，按语言设 locale），返回像素页；传入 userDataDir 时沿用该目录（重启同一份用户数据，由调用方清理）。 */
async function launchPixel(lang: 'zh' | 'en' = 'zh', userDataDir: string | null = null): Promise<Session> {
  const ownsDir = userDataDir === null
  const dir = userDataDir ?? mkdtempSync(join(tmpdir(), 'dsh-fs-ud-'))
  if (ownsDir) seedPixelMode(dir)
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') env[key] = value
  }
  env['XDG_CONFIG_HOME'] = dir
  const locale = lang === 'zh' ? 'zh_CN.UTF-8' : 'en_US.UTF-8'
  env['LANG'] = locale
  env['LC_ALL'] = locale
  const app = await electron.launch({ args: ['.', `--user-data-dir=${dir}`], env, timeout: 30_000 })
  const close = async (): Promise<void> => {
    try {
      await app.close()
    } catch {
      // 应用可能已在测试中退出。
    }
    if (ownsDir) rmSync(dir, { recursive: true, force: true })
  }
  let page: Page | undefined
  await expect
    .poll(() => {
      page = app.windows().find((p) => p.url() === PIXEL_URL)
      return page !== undefined
    })
    .toBe(true)
  // 昼夜与四季（electron-office-daylight）：像素断言前把页面时钟冻结到春季白天并 reload
  await installPixelDaylightClock(page!)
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

/** 在线启动：设置团队、启动、减少动态效果下在线（团队偏好 motion 已是 quiet；镜头不播过渡，画面静止后几何稳定）。 */
async function onlineSession(fake: FakeDsh, team: FakeTeam, lang: 'zh' | 'en' = 'zh'): Promise<Session> {
  fake.setTeam(team)
  const session = await launchPixel(lang)
  await session.page.emulateMedia({ reducedMotion: 'reduce' })
  await goOnline(fake, session)
  return session
}

/** 等画布可见且画面静止（减少动态效果与 quiet 下不播过渡，仍等一会儿让位图与取景落定）。 */
async function settle(page: Page): Promise<void> {
  await expect(page.locator('[data-testid="town-canvas"], [data-testid="floor-canvas"]').first()).toBeVisible()
  await page.waitForTimeout(400)
}

/** 从小镇全景的建筑列表进入指定建筑，等房间视图与对话框区域出现、画面静止。 */
async function enterRoom(page: Page, name: string): Promise<void> {
  await page.getByTestId('room-cell').filter({ hasText: name }).click()
  await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
  await expect(page.getByTestId('crumb-room')).toHaveText(name)
  await settle(page)
}

async function backToTown(page: Page): Promise<void> {
  await page.getByTestId('crumb-overview').click()
  await expect(page.getByTestId('overview')).toBeVisible()
  await settle(page)
}

/** 从当前建筑的对话框「成员」页签点成员名，进入该 Bot 的私聊。 */
async function openBotChat(page: Page, name: string): Promise<void> {
  await page.getByTestId('chat-dialog-tab-members').click()
  await page.locator('.pixel-floor__members button').filter({ hasText: name }).click()
  await expect(page.getByTestId('crumb-room')).toHaveText(name)
  await settle(page)
}

const dialog = (page: Page) => page.getByTestId('chat-dialog')
const hit = (page: Page, kind: string, id?: string) => page.locator(`[data-testid="scene-hit-target"][data-hit-kind="${kind}"]${id === undefined ? '' : `[data-target-id="${id}"]`}`)

/** 当前焦点元素的 testid 与可读名称。 */
function focused(page: Page): Promise<{ testid: string | null; label: string | null }> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    return { testid: el?.dataset.testid ?? null, label: el?.getAttribute('aria-label') ?? null }
  })
}

const focusedTestid = (page: Page): Promise<string | null> => focused(page).then((f) => f.testid)

const prefs = (page: Page): Promise<string | null> => page.evaluate((key) => localStorage.getItem(key), PREFS_KEY)

/** 窗口内容区尺寸：用 setContentSize（不含菜单栏的尺寸），等到页面 innerWidth/innerHeight 达到目标再稳定一帧。 */
async function resizeWindow(session: Session, size: { width: number; height: number }): Promise<void> {
  await session.app.evaluate(({ BrowserWindow }, s) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(s.width, s.height)
  }, size)
  await expect.poll(() => session.page.evaluate(() => [window.innerWidth, window.innerHeight]), { timeout: 5000 }).toEqual([size.width, size.height])
  await session.page.waitForTimeout(150)
}

async function box(locator: ReturnType<Page['locator']>): Promise<CssBox | null> {
  return locator.boundingBox()
}

test.describe('建筑内部全屏场景与聊天对话框', () => {
  test('对话框 ① 进房默认展开：场景铺满主区域、没有固定侧栏；对话框是带可读名称的区域，标题有头像与建筑招牌/成员数；顶栏有对话气泡按钮；聊天与页签栏入口都在', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      const session = await onlineSession(fake, TEAM)
      const { page } = session
      try {
        // 小镇全景：没有对话框，也没有顶栏的对话气泡按钮
        await expect(page.getByTestId('chat-placeholder')).toHaveCount(0)
        await expect(page.getByTestId('chat-dialog-top-toggle')).toHaveCount(0)
        await enterRoom(page, '平台组')
        await expect(page.locator('.pixel-floor__side')).toHaveCount(0)
        await expect(page.locator('main > aside:not(.pixel-chat-dialog)')).toHaveCount(0)
        const placeholder = page.getByTestId('chat-placeholder')
        await expect(placeholder).toBeVisible()
        await expect(placeholder).toHaveAttribute('aria-label', '平台组 的聊天面板')
        await expect(placeholder).toHaveAttribute('data-collapsed', 'false')
        await expect(dialog(page)).toBeVisible()
        await expect(dialog(page)).toHaveAttribute('role', 'region')
        await expect(dialog(page)).toHaveAttribute('aria-label', '平台组 的聊天对话框')
        await expect(page.locator('.pixel-chat-dialog__title')).toHaveText('平台组 · 2 名成员')
        await expect(page.locator('.pixel-chat-dialog__sign')).toHaveAttribute('role', 'img')
        await expect(page.locator('.pixel-chat-dialog__sign')).toHaveAttribute('aria-label', '平台组 的建筑招牌，2 名成员')
        await expect(page.getByTestId('chat-list')).toBeVisible()
        await expect(page.getByTestId('pixel-chat')).toHaveAttribute('data-mode', 'room')
        const toggle = page.getByTestId('chat-dialog-toggle')
        await expect(toggle).toHaveAttribute('aria-expanded', 'true')
        await expect(toggle).toHaveAttribute('aria-label', '收起聊天对话框')
        await expect(toggle).toHaveAttribute('title', '快捷键 Ctrl/Cmd+Shift+D')
        const top = page.getByTestId('chat-dialog-top-toggle')
        await expect(top).toBeVisible()
        await expect(top).toHaveAttribute('aria-expanded', 'true')
        await expect(top).toHaveAttribute('aria-label', '收起或展开聊天对话框')
        await expect(top).toHaveAttribute('title', '快捷键 Ctrl/Cmd+Shift+D')
        await expect(page.getByTestId('chat-dialog-handle')).toHaveCount(0)
        for (const testid of ['chat-dialog-tab-chat', 'chat-dialog-tab-members', 'open-board', 'open-todos', 'open-goal']) await expect(page.getByTestId(testid)).toBeVisible()
        await expect(page.getByTestId('chat-dialog-tab-chat')).toHaveAttribute('aria-selected', 'true')
        // 场景铺满主区域：stage 与画布和 main 同宽（对话框是浮层，不占文档流）；对话框浮在右侧
        const main = await box(page.getByTestId('floor-view'))
        const stage = await box(page.locator('.pixel-floor__stage'))
        const canvas = await box(page.getByTestId('floor-canvas'))
        const frame = await box(dialog(page))
        expect(main).not.toBeNull()
        expect(stage?.width).toBe(main?.width)
        expect(canvas?.width).toBe(main?.width)
        expect(frame).not.toBeNull()
        expect(frame!.x).toBeGreaterThan(main!.x + main!.width / 2)
        expect(frame!.x + frame!.width).toBeLessThanOrEqual(main!.x + main!.width)
      } finally {
        await session.close()
      }
    } finally {
      await fake.stop()
    }
  })

  test('对话框 ② 收起与展开：顶栏气泡按钮、对话框收起按钮与 Ctrl/Cmd+Shift+D 都切换；收起后只剩把手、焦点在把手、画布尺寸不变、ChatPanel 不卸载；展开后焦点落消息区且草稿还在', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      const session = await onlineSession(fake, TEAM)
      const { page } = session
      try {
        await enterRoom(page, '平台组')
        const input = page.getByTestId('chat-input')
        await input.fill('draft message')
        const before = await box(page.getByTestId('floor-canvas'))
        await page.getByTestId('chat-dialog-top-toggle').click()
        await expect(dialog(page)).toBeHidden()
        await expect(page.getByTestId('chat-placeholder')).toHaveAttribute('data-collapsed', 'true')
        const handle = page.getByTestId('chat-dialog-handle')
        await expect(handle).toBeVisible()
        await expect(handle).toHaveAttribute('aria-label', '展开聊天对话框')
        await expect(handle).toHaveAttribute('title', '快捷键 Ctrl/Cmd+Shift+D')
        await expect.poll(() => focusedTestid(page)).toBe('chat-dialog-handle')
        await expect(input).toBeAttached() // ChatPanel 没有卸载，只是隐藏
        expect(await prefs(page)).toBe('{"room-1":true}')
        await expect(page.getByTestId('chat-dialog-top-toggle')).toHaveAttribute('aria-expanded', 'false')
        // 场景占满主区域：画布尺寸与收起前完全一致（对话框是浮层，收起不改变 stage）
        expect(await box(page.getByTestId('floor-canvas'))).toEqual(before)
        await settle(page)
        expect(await box(page.getByTestId('floor-canvas'))).toEqual(before)
        await handle.click()
        await expect(dialog(page)).toBeVisible()
        await expect(page.getByTestId('chat-dialog-handle')).toHaveCount(0)
        await expect.poll(() => focusedTestid(page)).toBe('chat-list')
        await expect(input).toHaveValue('draft message')
        expect(await prefs(page)).toBeNull()
        // 快捷键：输入框聚焦时按 Ctrl/Cmd+Shift+D 收起，再按展开
        await input.click()
        await page.keyboard.press('Control+Shift+KeyD')
        await expect(dialog(page)).toBeHidden()
        await expect.poll(() => focusedTestid(page)).toBe('chat-dialog-handle')
        await page.keyboard.press('Control+Shift+KeyD')
        await expect(dialog(page)).toBeVisible()
        await expect.poll(() => focusedTestid(page)).toBe('chat-list')
        // 对话框里的收起按钮
        await page.getByTestId('chat-dialog-toggle').click()
        await expect(dialog(page)).toBeHidden()
        await page.getByTestId('chat-dialog-handle').click()
        await expect(dialog(page)).toBeVisible()
        // 小镇全景下没有对话框，快捷键不生效也不写偏好
        await backToTown(page)
        await page.keyboard.press('Control+Shift+KeyD')
        await expect(page.getByTestId('chat-placeholder')).toHaveCount(0)
        expect(await prefs(page)).toBeNull()
      } finally {
        await session.close()
      }
    } finally {
      await fake.stop()
    }
  })

  test('对话框 ③ 按建筑记忆：平台组收起后进客服组默认展开、回到平台组保持收起；退出应用后用同一份用户数据重启，回到平台组仍是收起（localStorage 按 targetId 记录）', async () => {
    const fake = new FakeDsh()
    await fake.start()
    fake.setTeam(TEAM)
    const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-fs-ud-'))
    seedPixelMode(userDataDir)
    try {
      const session = await launchPixel('zh', userDataDir)
      await session.page.emulateMedia({ reducedMotion: 'reduce' })
      await goOnline(fake, session)
      const { page } = session
      await enterRoom(page, '平台组')
      await page.getByTestId('chat-dialog-top-toggle').click()
      await expect(dialog(page)).toBeHidden()
      await backToTown(page)
      await enterRoom(page, '客服组')
      await expect(dialog(page)).toBeVisible()
      await backToTown(page)
      await enterRoom(page, '平台组')
      await expect(dialog(page)).toBeHidden()
      expect(await prefs(page)).toBe('{"room-1":true}')
      // 退出应用（用户数据目录保留，localStorage 在里面），用同一份用户数据重启：主进程重新连接、团队数据回来
      await session.app.close()
      const again = await launchPixel('zh', userDataDir)
      try {
        await again.page.emulateMedia({ reducedMotion: 'reduce' })
        await expect(again.page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 15000 })
        await expect(again.page.getByTestId('overview')).toBeVisible()
        await settle(again.page)
        // 【既有行为，非本变更引入】重启或重载后页面要等服务端下一次推送才拿到团队数据（dev 基线同样如此）：这里让服务端推一版团队数据。
        // 收起偏好在 localStorage 里，不受重启影响
        fake.setTeam(TEAM)
        await expect(again.page.getByTestId('room-cell')).toHaveCount(2)
        await enterRoom(again.page, '平台组')
        await expect(dialog(again.page)).toBeHidden()
        await expect(again.page.getByTestId('chat-dialog-handle')).toBeVisible()
        expect(await prefs(again.page)).toBe('{"room-1":true}')
      } finally {
        await again.close()
      }
    } finally {
      rmSync(userDataDir, { recursive: true, force: true })
      await fake.stop()
    }
  })

  test('对话框 ④ 主动打开强制展开：收起过平台组后，经搜索结果、需要你条目、小人热区与成员名打开它都是展开的并清除收起记忆；经列表进入仍保持收起', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      const session = await onlineSession(fake, TEAM)
      const { page } = session
      try {
        await enterRoom(page, '平台组')
        await page.getByTestId('chat-dialog-top-toggle').click()
        await expect(dialog(page)).toBeHidden()
        // 搜索结果
        await backToTown(page)
        await page.getByTestId('open-search').click()
        await page.getByTestId('search-input').fill('平台')
        await page.getByTestId('search-hit').first().click()
        await expect(page.getByTestId('crumb-room')).toHaveText('平台组')
        await expect(dialog(page)).toBeVisible()
        expect(await prefs(page)).toBeNull()
        // 需要你条目（审批那一节属于平台组）
        await page.getByTestId('chat-dialog-top-toggle').click()
        await expect(dialog(page)).toBeHidden()
        await backToTown(page)
        await page.getByTestId('open-needsyou').click()
        await page.locator('[data-testid="needsyou-panel"] [data-kind="approval"] [data-testid="needsyou-item"]').first().click()
        await expect(page.getByTestId('crumb-room')).toHaveText('平台组')
        await expect(dialog(page)).toBeVisible()
        expect(await prefs(page)).toBeNull()
        // 点小人热区：列表进房保持收起（平台组的收起记录还在），点 Alice 的小人热区打开 Alice 的聊天是展开的、不动平台组的记录
        await page.getByTestId('chat-dialog-top-toggle').click()
        await expect(dialog(page)).toBeHidden()
        await backToTown(page)
        await enterRoom(page, '平台组')
        await expect(dialog(page)).toBeHidden()
        await hit(page, 'bot', 'bot-alice').click()
        await expect(page.getByTestId('crumb-room')).toHaveText('Alice')
        await expect(dialog(page)).toBeVisible()
        await expect(page.locator('.pixel-chat-dialog__title')).toHaveText('Alice')
        expect(await prefs(page)).toBe('{"room-1":true}')
        // 成员名：先收起 Alice 的私聊；经搜索打开平台组（强制展开、清掉平台组的记录）后从成员页签点 Alice → Alice 的聊天展开，记录清空
        await page.getByTestId('chat-dialog-top-toggle').click()
        await expect(dialog(page)).toBeHidden()
        expect(await prefs(page)).toBe('{"room-1":true,"bot-alice":true}')
        await backToTown(page)
        await page.getByTestId('open-search').click()
        await page.getByTestId('search-input').fill('平台')
        await page.getByTestId('search-hit').first().click()
        await expect(page.getByTestId('crumb-room')).toHaveText('平台组')
        await expect(dialog(page)).toBeVisible()
        await openBotChat(page, 'Alice')
        await expect(page.getByTestId('crumb-room')).toHaveText('Alice')
        await expect(dialog(page)).toBeVisible()
        expect(await prefs(page)).toBeNull()
      } finally {
        await session.close()
      }
    } finally {
      await fake.stop()
    }
  })

  test('头像 ⑤ data:image 头像直接显示；imageRef 经 avatar 端点取图，端点没有图时回退像素小人头部帧、有图后显示；加载失败回退；群聊回退建筑招牌', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      const session = await onlineSession(fake, TEAM)
      const { page } = session
      try {
        await enterRoom(page, '平台组')
        // 群聊没有头像：建筑招牌（可读名称带成员数）
        await expect(page.locator('.pixel-chat-dialog__sign')).toHaveAttribute('aria-label', '平台组 的建筑招牌，2 名成员')
        await expect(page.locator('.pixel-chat-dialog__avatar')).toHaveCount(0)
        // Alice：data:image 直接显示
        await openBotChat(page, 'Alice')
        const img = page.locator('img.pixel-chat-dialog__avatar')
        await expect(img).toHaveAttribute('src', PNG)
        await expect(img).toHaveAttribute('alt', 'Alice 的头像')
        // Bob：imageRef，端点现在没有图 → 回退像素小人头部帧（32×32 画布，带可读名称）
        await backToTown(page)
        await enterRoom(page, '平台组')
        await openBotChat(page, 'Bob')
        await expect(page.locator('canvas.pixel-chat-dialog__avatar')).toHaveAttribute('aria-label', 'Bob 的头像')
        await expect(page.locator('canvas.pixel-chat-dialog__avatar')).toHaveAttribute('width', '32')
        await expect(page.locator('img.pixel-chat-dialog__avatar')).toHaveCount(0)
        // 经 avatar 端点导入一张图后重新打开：imageRef 取回 data:image 并显示
        await page.evaluate(async (png: string): Promise<void> => {
          const api = (window as unknown as { dshPixel: { call(endpoint: string, payload: unknown): Promise<unknown> } }).dshPixel
          await api.call('avatar-import', { items: [{ name: 'bob.png', image: png }] })
        }, PNG)
        await backToTown(page)
        await enterRoom(page, '平台组')
        await openBotChat(page, 'Bob')
        await expect(page.locator('img.pixel-chat-dialog__avatar')).toHaveAttribute('src', PNG)
        await expect(page.locator('img.pixel-chat-dialog__avatar')).toHaveAttribute('alt', 'Bob 的头像')
        // Carol：data:image 解不出图 → 加载失败回退像素小人头部帧
        await backToTown(page)
        await enterRoom(page, '客服组')
        await openBotChat(page, 'Carol')
        await expect(page.locator('canvas.pixel-chat-dialog__avatar')).toHaveAttribute('aria-label', 'Carol 的头像')
        await expect(page.locator('img.pixel-chat-dialog__avatar')).toHaveCount(0)
      } finally {
        await session.close()
      }
    } finally {
      await fake.stop()
    }
  })

  test('浮层 ⑥ 审批浮层有待处理卡时停在右侧浮动列顶（对话框上方、同列同宽），不压房间热区与气泡、不随对话框收起而隐藏；房间对象面板与搜索浮层打开时场景仍可见、焦点进入，Escape 关闭后回到触发元素；无待处理不渲染空壳', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      const session = await onlineSession(fake, TEAM)
      const { page } = session
      try {
        await enterRoom(page, '平台组')
        const dock = page.getByTestId('approval-dock')
        await expect(dock).toBeVisible()
        await expect(dock).toHaveClass(/pixel-floating-panel--dock/)
        await expect(page.getByTestId('approval-ap-1')).toBeVisible()
        // 审批浮层在右侧浮动列里、对话框上方（同列同宽），整列都在房间热区右侧：没有一个热区被它盖住
        const dockBox = await box(dock)
        const frameBox = await box(dialog(page))
        expect(dockBox).not.toBeNull()
        expect(frameBox).not.toBeNull()
        expect(Math.abs(dockBox!.x - frameBox!.x)).toBeLessThanOrEqual(1)
        expect(Math.abs(dockBox!.width - frameBox!.width)).toBeLessThanOrEqual(1)
        expect(dockBox!.y + dockBox!.height).toBeLessThanOrEqual(frameBox!.y)
        await expect(page.locator('[data-testid="scene-hit-target"]')).toHaveCount(6)
        for (const kind of ['bot', 'whiteboard', 'goal-bar', 'sticky-wall', 'member-nameplate']) {
          const targets = page.locator(`[data-testid="scene-hit-target"][data-hit-kind="${kind}"]`)
          for (let i = 0; i < (await targets.count()); i++) {
            const rect = await box(targets.nth(i))
            expect(rect, kind).not.toBeNull()
            expect(rect!.x + rect!.width, `${kind} 在审批浮层左侧`).toBeLessThanOrEqual(dockBox!.x)
          }
        }
        const stageBefore = await box(page.locator('.pixel-floor__stage'))
        const canvasBefore = await box(page.getByTestId('floor-canvas'))
        // 房间对象面板：场景上方的居中浮层，场景在周围仍可见（画布可见、尺寸不变）；焦点进入，Escape 关闭后回到入口按钮
        const board = page.getByTestId('open-board')
        await board.click()
        await expect(page.locator('.pixel-floating-panel--center [data-testid="room-objects-panel"]')).toBeVisible()
        await expect(page.getByTestId('floor-canvas')).toBeVisible()
        expect(await box(page.locator('.pixel-floor__stage'))).toEqual(stageBefore)
        expect(await box(page.getByTestId('floor-canvas'))).toEqual(canvasBefore)
        await expect.poll(() => focusedTestid(page)).toBe('tab-board')
        await page.keyboard.press('Escape')
        await expect(page.getByTestId('room-objects-panel')).toBeHidden()
        await expect.poll(() => focusedTestid(page)).toBe('open-board')
        // 关闭按钮同样回焦
        await board.click()
        await expect(page.getByTestId('room-objects-panel')).toBeVisible()
        await page.getByTestId('room-objects-close').click()
        await expect(page.getByTestId('room-objects-panel')).toBeHidden()
        await expect.poll(() => focusedTestid(page)).toBe('open-board')
        // 搜索浮层：焦点进入输入框，Escape 关闭后回到顶栏搜索按钮
        const search = page.getByTestId('open-search')
        await search.click()
        await expect(page.getByTestId('search-panel')).toBeVisible()
        await expect.poll(() => focusedTestid(page)).toBe('search-input')
        await expect(page.getByTestId('floor-canvas')).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(page.getByTestId('search-panel')).toBeHidden()
        await expect.poll(() => focusedTestid(page)).toBe('open-search')
        // 审批浮层不随聊天对话框收起而隐藏：仍在列顶，把手在列底；列仍让位，热区不动
        const whiteboardBefore = await box(hit(page, 'whiteboard'))
        await page.getByTestId('chat-dialog-top-toggle').click()
        await expect(dialog(page)).toBeHidden()
        await expect(dock).toBeVisible()
        await expect(page.getByTestId('approval-ap-1')).toBeVisible()
        const dockCollapsed = await box(dock)
        const handleBox = await box(page.getByTestId('chat-dialog-handle'))
        expect(dockCollapsed).not.toBeNull()
        expect(handleBox).not.toBeNull()
        expect(Math.abs(dockCollapsed!.x - dockBox!.x)).toBeLessThanOrEqual(1)
        expect(handleBox!.y).toBeGreaterThan(dockCollapsed!.y + dockCollapsed!.height)
        expect(await box(hit(page, 'whiteboard'))).toEqual(whiteboardBefore)
      } finally {
        await session.close()
      }
      // 没有待处理项时不渲染空壳（审批浮层显示的是全团队的待处理卡，不按当前建筑过滤——与改前一致）：换一份没有审批的团队另起会话
      const quiet = await onlineSession(fake, { ...TEAM, work: { approvals: [] } } as unknown as FakeTeam)
      try {
        await enterRoom(quiet.page, '平台组')
        await expect(quiet.page.getByTestId('approval-dock')).toHaveCount(0)
        await expect(quiet.page.locator('.pixel-chat-dialog__dock')).toBeHidden()
      } finally {
        await quiet.close()
      }
    } finally {
      await fake.stop()
    }
  })

  test('页签 ⑦ 成员页签在对话框体内显示成员列表与管理入口；ChatPanel 始终挂载，草稿不丢；白板/待办/目标入口打开房间对象浮层，聊天与审批都还在', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      const session = await onlineSession(fake, TEAM)
      const { page } = session
      try {
        await enterRoom(page, '平台组')
        const input = page.getByTestId('chat-input')
        await input.fill('still here')
        await expect(page.locator('.pixel-floor__members')).toHaveCount(0)
        await page.getByTestId('chat-dialog-tab-members').click()
        await expect(page.getByTestId('chat-dialog-tab-members')).toHaveAttribute('aria-selected', 'true')
        await expect(page.locator('.pixel-floor__members')).toBeVisible()
        await expect(page.locator('.pixel-floor__members')).toContainText('Alice')
        await expect(page.locator('.pixel-floor__members')).toContainText('Bob')
        await expect(page.locator('.pixel-floor__members')).toHaveAttribute('aria-label', '平台组 的成员列表')
        for (const testid of ['member-manage-bots', 'member-manage-agents', 'member-manage-memory']) await expect(page.getByTestId(testid)).toBeVisible()
        await expect(page.locator('.pixel-chat-dialog__chat')).toBeHidden()
        await expect(input).toBeAttached()
        await page.getByTestId('chat-dialog-tab-chat').click()
        await expect(page.locator('.pixel-chat-dialog__chat')).toBeVisible()
        await expect(page.locator('.pixel-floor__members')).toHaveCount(0)
        await expect(input).toHaveValue('still here')
        await page.getByTestId('open-todos').click()
        await expect(page.locator('.pixel-floating-panel--center [data-testid="room-objects-panel"]')).toBeVisible()
        await expect(input).toBeAttached()
        await expect(page.getByTestId('approval-dock')).toBeVisible()
      } finally {
        await session.close()
      }
    } finally {
        await fake.stop()
    }
  })

  test('窄窗 ⑧ 1024 宽默认展开：房间内全部热区（小人与四类对象）都在右侧浮动列（审批浮层 + 对话框）左侧、不与对话框矩形重叠、无横向溢出且可点击命中；收起后有待处理时列仍让位、没有待处理时重新取景仍可点（narrow-1024 截图存 /tmp/dnr-fs）', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      const session = await onlineSession(fake, TEAM)
      const { page } = session
      try {
        await resizeWindow(session, { width: 1024, height: 720 })
        await enterRoom(page, '平台组')
        const column = await box(page.getByTestId('chat-placeholder'))
        const frame = await box(dialog(page))
        const dock = await box(page.getByTestId('approval-dock'))
        expect(column).not.toBeNull()
        expect(frame).not.toBeNull()
        expect(dock).not.toBeNull()
        // 右侧浮动列在窗口内且不超出：审批浮层在上、对话框在下；页面没有横向溢出
        expect(column!.x).toBeGreaterThan(0)
        expect(Math.abs(dock!.x - frame!.x)).toBeLessThanOrEqual(1)
        expect(dock!.y + dock!.height).toBeLessThanOrEqual(frame!.y)
        expect(column!.x + column!.width).toBeLessThanOrEqual(1024)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1024)
        await expect(page.locator('[data-testid="scene-hit-target"]')).toHaveCount(6)
        const assertHitsClearOfColumn = async (): Promise<void> => {
          for (const kind of ['bot', 'whiteboard', 'goal-bar', 'sticky-wall', 'member-nameplate']) {
            const targets = page.locator(`[data-testid="scene-hit-target"][data-hit-kind="${kind}"]`)
            for (let i = 0; i < (await targets.count()); i++) {
              const rect = await box(targets.nth(i))
              expect(rect, kind).not.toBeNull()
              expect(rect!.x + rect!.width, `${kind} 右缘在右侧浮动列左侧`).toBeLessThanOrEqual(column!.x)
              expect(rect!.x, `${kind} 不出窗口左侧`).toBeGreaterThanOrEqual(0)
              expect(rect!.width, `${kind} 有宽度`).toBeGreaterThan(0)
            }
          }
        }
        await assertHitsClearOfColumn()
        // 热区确实可点击命中：点白板热区打开看板（审批浮层与对话框都没盖住它）
        await hit(page, 'whiteboard').click()
        await expect(page.getByTestId('room-board-view')).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(page.getByTestId('room-objects-panel')).toBeHidden()
        mkdirSync('/tmp/dnr-fs', { recursive: true })
        await page.screenshot({ path: '/tmp/dnr-fs/narrow-1024.png' })
        // 有待处理审批：收起后审批浮层停在列顶，列仍让位——热区不动且仍可点
        const whiteboardBefore = await box(hit(page, 'whiteboard'))
        await page.getByTestId('chat-dialog-top-toggle').click()
        await expect(dialog(page)).toBeHidden()
        await settle(page)
        await expect(page.getByTestId('approval-dock')).toBeVisible()
        expect(await box(hit(page, 'whiteboard'))).toEqual(whiteboardBefore)
        await hit(page, 'whiteboard').click()
        await expect(page.getByTestId('room-board-view')).toBeVisible()
        await page.keyboard.press('Escape')
      } finally {
        await session.close()
      }
      // 没有待处理审批（审批浮层显示全团队的待处理卡，不按建筑过滤）：换一份没有审批的团队另起会话——收起后列里只剩把手，
      // 镜头按整块主区域重新取景，热区右移且仍可点
      const quiet = await onlineSession(fake, { ...TEAM, work: { approvals: [] } } as unknown as FakeTeam)
      try {
        await resizeWindow(quiet, { width: 1024, height: 720 })
        const page = quiet.page
        await enterRoom(page, '平台组')
        await expect(page.getByTestId('approval-dock')).toHaveCount(0)
        const column = await box(page.getByTestId('chat-placeholder'))
        expect(column).not.toBeNull()
        await expect(page.locator('[data-testid="scene-hit-target"]')).toHaveCount(6)
        const before = await box(hit(page, 'whiteboard'))
        for (const kind of ['bot', 'whiteboard', 'goal-bar', 'sticky-wall', 'member-nameplate']) {
          const targets = page.locator(`[data-testid="scene-hit-target"][data-hit-kind="${kind}"]`)
          for (let i = 0; i < (await targets.count()); i++) {
            const rect = await box(targets.nth(i))
            expect(rect, kind).not.toBeNull()
            expect(rect!.x + rect!.width, `${kind} 右缘在对话框左侧`).toBeLessThanOrEqual(column!.x)
          }
        }
        await page.getByTestId('chat-dialog-top-toggle').click()
        await expect(dialog(page)).toBeHidden()
        await settle(page)
        await expect(page.locator('[data-testid="scene-hit-target"]')).toHaveCount(6)
        const after = await box(hit(page, 'whiteboard'))
        expect(after).not.toBeNull()
        expect(after!.x).toBeGreaterThan(before!.x)
        expect(after!.x + after!.width).toBeLessThanOrEqual(1024)
        await hit(page, 'whiteboard').click()
        await expect(page.getByTestId('room-board-view')).toBeVisible()
      } finally {
        await quiet.close()
      }
    } finally {
      await fake.stop()
    }
  })

  test('English ⑨ 对话框、头像、收起/展开与页签的可读名称是英文，English 模式界面文案无未本地化中文（群名等数据保留原名）', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      const session = await onlineSession(fake, TEAM, 'en')
      const { page } = session
      try {
        await enterRoom(page, '平台组')
        await expect(dialog(page)).toHaveAttribute('aria-label', '平台组 chat dialog')
        await expect(page.getByTestId('chat-placeholder')).toHaveAttribute('aria-label', '平台组 chat panel')
        await expect(page.locator('.pixel-chat-dialog__sign')).toHaveAttribute('aria-label', '平台组 building sign, 2 members')
        await expect(page.getByTestId('chat-dialog-toggle')).toHaveAttribute('aria-label', 'Collapse the chat dialog')
        await expect(page.getByTestId('chat-dialog-top-toggle')).toHaveAttribute('aria-label', 'Collapse or expand the chat dialog')
        await expect(page.getByTestId('chat-dialog-tab-chat')).toHaveText('Chat')
        await expect(page.getByTestId('chat-dialog-tab-members')).toHaveText('Members')
        await openBotChat(page, 'Alice')
        await expect(page.locator('img.pixel-chat-dialog__avatar')).toHaveAttribute('alt', 'Alice avatar')
        await page.getByTestId('chat-dialog-top-toggle').click()
        await expect(page.getByTestId('chat-dialog-handle')).toHaveAttribute('aria-label', 'Expand the chat dialog')
        // 界面文案：顶栏按钮的可读名称与提示、对话框里的固定文案、把手与页签——去掉数据里的名字后不应有中文
        const chrome = await page.evaluate((names) => {
          const strip = (text: string): string => names.reduce((acc, name) => acc.split(name).join(''), text)
          const bar = [...document.querySelectorAll<HTMLElement>('.pixel-shell__bar button')].map((b) => `${b.getAttribute('aria-label') ?? ''} ${b.getAttribute('title') ?? ''}`).join('\n')
          const dialogText = document.querySelector('[data-testid="chat-placeholder"]')?.textContent ?? ''
          const dialogLabels = [...document.querySelectorAll<HTMLElement>('[data-testid="chat-placeholder"] button, [data-testid="chat-placeholder"] [role="img"], [data-testid="chat-placeholder"] canvas')].map((el) => el.getAttribute('aria-label') ?? '').join('\n')
          return strip([bar, dialogText, dialogLabels].join('\n'))
        }, ['平台组', '客服组', '研发', 'Alice', 'Bob', 'Carol'])
        expect(chrome).toContain('Collapse or expand the chat dialog')
        expect(chrome).not.toMatch(/[\u4e00-\u9fff]/)
      } finally {
        await session.close()
      }
    } finally {
      await fake.stop()
    }
  })
})
