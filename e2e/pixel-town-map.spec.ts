import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'

// 小镇全景（pixel-town-map，规格 pixel-office-overview-display / pixel-office-three-level-navigation 的两级导航改写）：
// 小镇取代楼层视图——全景画布常驻；DOM 街区与建筑列表、建筑招牌与街区跳转；有人工作亮窗、等待处理的建筑上方画「!」；
// 不显示进度与叠层；列表与建筑热区都能进建筑内部，面包屑「小镇 › 建筑名」回小镇全景；单街区超过 12 栋时列表全列、不分页。
// 夹具沿像素小镇场景规格（pixel-town-scene-spec）的小镇：平台组在研发街区（北侧建筑 (6,0) 7×8、门 (9,7)，小甲是它的成员），
// 客服组在运营街区（北侧建筑 (14,0) 7×8、门 (17,7)，小乙是它的成员），小丙不属于任何群、坐在广场。
// 「有人工作」给小甲、「等待处理」给小乙：同一小人同时有工作和审批时按状态优先级是 waiting、不算 working，所以两件事分给两个人。
const PIXEL_URL = 'app://local/pixel.html'
/** 画布的场景外底色（与既有用例同一口径）。 */
const BACKGROUND = { r: 6, g: 7, b: 15 }
/** 平台组与客服组在小镇里的包围盒（格）。 */
const ROOM1 = { x: 6, y: 0, width: 7, height: 8 }
const ROOM2 = { x: 14, y: 0, width: 7, height: 8 }
/** 场景画布：小镇全景是 town-canvas，建筑内部是 floor-canvas（同一个常驻节点换 testid）。 */
const SCENE_CANVAS = '[data-testid="town-canvas"], [data-testid="floor-canvas"]'

const TOWN_TEAM = {
  bots: [
    { id: 'bot-a', name: '小甲', role: '', color: null, capabilities: [], sessionId: 's-a', sectionId: 'sec-alpha' },
    { id: 'bot-b', name: '小乙', role: '', color: null, capabilities: [], sessionId: 's-b', sectionId: 'sec-beta' },
    { id: 'bot-free', name: '小丙', role: '', color: null, capabilities: [], sessionId: 's-c', sectionId: null }
  ],
  sections: [
    { id: 'sec-alpha', name: '研发', collapsed: false },
    { id: 'sec-beta', name: '运营', collapsed: false }
  ],
  rooms: [
    { id: 'room-1', name: '平台组', members: ['bot-a'], admin: 'bot-a', mode: 'admin', sectionId: 'sec-alpha' },
    { id: 'room-2', name: '客服组', members: ['bot-b'], admin: 'bot-b', mode: 'admin', sectionId: 'sec-beta' }
  ],
  agents: []
}

/** 单街区 13 栋（超过 12 栋就该行横向滚动、不分页）：id 按码点序排好，名字带序号。 */
const BIG_TEAM = {
  ...TOWN_TEAM,
  sections: [{ id: 'sec-alpha', name: '研发', collapsed: false }],
  rooms: Array.from({ length: 13 }, (_, k) => ({ id: `room-${String(k).padStart(2, '0')}`, name: `第 ${k + 1} 组`, members: [], admin: '', mode: 'admin', sectionId: 'sec-alpha' }))
}

/** English 夹具：分组、群与 Bot 名全英文，界面文案断言才不被中文数据干扰。 */
const EN_TEAM = {
  bots: [
    { id: 'bot-alice', name: 'Alice', role: '', color: null, capabilities: [], sessionId: 's-a', sectionId: 'sec-alpha' },
    { id: 'bot-bob', name: 'Bob', role: '', color: null, capabilities: [], sessionId: 's-b', sectionId: 'sec-beta' },
    { id: 'bot-free', name: 'Carol', role: '', color: null, capabilities: [], sessionId: 's-c', sectionId: null }
  ],
  sections: [
    { id: 'sec-alpha', name: 'Engineering', collapsed: false },
    { id: 'sec-beta', name: 'Operations', collapsed: false }
  ],
  rooms: [
    { id: 'room-1', name: 'Platform', members: ['bot-alice'], admin: 'bot-alice', mode: 'admin', sectionId: 'sec-alpha' },
    { id: 'room-2', name: 'Support', members: ['bot-bob'], admin: 'bot-bob', mode: 'admin', sectionId: 'sec-beta' }
  ],
  agents: []
}

/** live.work：空形态，按需填 bots（有人工作）或 approvals（等待处理）。 */
function work(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    work: { activeRooms: [], approvals: [], bots: {}, delegations: {}, paused: [], rooms: {}, steered: {}, turns: {}, waiting: {}, ...over }
  }
}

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

function launchEnv(lang: 'zh' | 'en'): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') env[key] = value
  }
  const locale = lang === 'en' ? 'en_US.UTF-8' : 'zh_CN.UTF-8'
  env['LANG'] = locale
  env['LC_ALL'] = locale
  return env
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

/** 到达在线：经设置页保存带 token 的地址，由主进程换取会话；返回小镇全景的像素办公室页面。 */
async function shellOnline(team: unknown, lang: 'zh' | 'en' = 'zh'): Promise<Page> {
  fake.setTeam(team as Parameters<FakeDsh['setTeam']>[0])
  const launched = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env: { ...launchEnv(lang), XDG_CONFIG_HOME: userDataDir } })
  app = launched
  expect(realpathSync(await launched.evaluate(({ app: a }) => a.getPath('userData')))).toBe(realpathSync(userDataDir))
  const page = await findPage((url) => url === PIXEL_URL)
  page.on('pageerror', (error) => console.log(`PAGEERROR ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error') console.log(`CONSOLE_ERROR ${message.text()}`)
  })
  await page.locator('button').first().click()
  const settings = await findPage((url) => url.includes('view=settings'))
  await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
  await settings.locator('#save').click()
  await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online')
  await expect(page.getByTestId('overview')).toBeVisible()
  await expect(page.getByTestId('town-canvas')).toBeVisible()
  await expect.poll(() => fake.openFeeds).toBe(1)
  await page.waitForTimeout(400) // 等首帧与列表落定
  return page
}

/** 窗口内容区尺寸：用 setContentSize（不含菜单栏的尺寸），等到页面 innerWidth/innerHeight 达到目标再稳定一帧。 */
async function resizeWindow(page: Page, size: { width: number; height: number }): Promise<void> {
  await app?.evaluate(({ BrowserWindow }, s) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(s.width, s.height)
  }, size)
  await expect.poll(() => page.evaluate(() => [window.innerWidth, window.innerHeight]), { timeout: 5000 }).toEqual([size.width, size.height])
  await page.waitForTimeout(150)
}

interface CssRect {
  x: number
  y: number
  width: number
  height: number
}

/** 建筑热区的 CSS 像素矩形（位置由重绘回调写成内联 transform，宽高是内联 width / height）；不在时返回 null。 */
async function hitRect(page: Page, id: string): Promise<CssRect | null> {
  return page.evaluate(
    (i) => {
      const el = document.querySelector(`[data-testid="scene-hit-target"][data-hit-kind="room"][data-target-id="${i}"]`) as HTMLElement | null
      if (el === null) return null
      const match = /translate\(([-0-9.]+)px,\s*([-0-9.]+)px\)/.exec(el.style.transform)
      return {
        x: match === null ? 0 : Number.parseFloat(match[1]!),
        y: match === null ? 0 : Number.parseFloat(match[2]!),
        width: Number.parseFloat(el.style.width) || 0,
        height: Number.parseFloat(el.style.height) || 0
      }
    },
    id
  )
}

/** 画布像素 ↔ 小镇源像素的换算：以平台组热区为基准得到「每源像素多少 CSS 像素」。 */
function mapper(r1: CssRect, dpr: number): { k: number; cssOf: (wx: number, wy: number) => [number, number]; toWorldX: (px: number) => number; toWorldY: (px: number) => number } {
  const k = r1.width / (ROOM1.width * 16)
  return {
    k,
    cssOf: (wx, wy) => [r1.x + (wx - ROOM1.x * 16) * k, r1.y + (wy - ROOM1.y * 16) * k],
    toWorldX: (px) => ROOM1.x * 16 + (px / dpr - r1.x) / k,
    toWorldY: (px) => (px / dpr - r1.y) / k
  }
}

async function canvasPixel(page: Page, cssX: number, cssY: number): Promise<{ r: number; g: number; b: number; a: number } | null> {
  return page.evaluate(
    ([x, y]) => {
      const canvas = document.querySelector('[data-testid="town-canvas"], [data-testid="floor-canvas"]') as HTMLCanvasElement
      const ratio = window.devicePixelRatio || 1
      const px = Math.floor(x * ratio)
      const py = Math.floor(y * ratio)
      if (px < 0 || py < 0 || px >= canvas.width || py >= canvas.height) return null
      const d = (canvas.getContext('2d') as CanvasRenderingContext2D).getImageData(px, py, 1, 1).data
      return { r: d[0]!, g: d[1]!, b: d[2]!, a: d[3]! }
    },
    [cssX, cssY] as const
  )
}

const isBackground = (p: { r: number; g: number; b: number; a: number } | null): boolean =>
  p === null || (p.a === 255 && Math.abs(p.r - BACKGROUND.r) + Math.abs(p.g - BACKGROUND.g) + Math.abs(p.b - BACKGROUND.b) <= 12)
const sameColour = (a: { r: number; g: number; b: number } | null, b: { r: number; g: number; b: number } | null): boolean => a === null ? b === null : b !== null && a.r === b.r && a.g === b.g && a.b === b.b

/** 场景画布位图的指纹（逐字节散列）。 */
function canvasDigest(page: Page): Promise<string> {
  return page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="town-canvas"], [data-testid="floor-canvas"]') as HTMLCanvasElement
    const data = (canvas.getContext('2d') as CanvasRenderingContext2D).getImageData(0, 0, canvas.width, canvas.height).data
    let h = 2166136261
    for (let i = 0; i < data.length; i++) {
      h ^= data[i] as number
      h = Math.imul(h, 16777619) >>> 0
    }
    return `${canvas.width}x${canvas.height}:${h.toString(16)}`
  })
}

test.describe('小镇全景（pixel-town-map）', () => {
  test('全景：画布常驻；DOM 街区与建筑列表、招牌与可读名称；有人工作亮窗、等待处理亮角标与「!」；没有进度与叠层', async () => {
    const page = await shellOnline(TOWN_TEAM)
    // 面包屑只有「小镇」、当前页；列表两个街区各一个带可读名称的 ul，建筑按钮显示群名与成员数；开放工位区没有建筑、不单列
    await expect(page.getByTestId('crumb-overview')).toHaveText('小镇')
    await expect(page.getByTestId('crumb-overview')).toHaveAttribute('aria-current', 'page')
    await expect(page.locator('.pixel-overview h1')).toHaveText('小镇全景')
    await expect(page.locator('.pixel-overview__floor h2')).toHaveText(['研发', '运营'])
    await expect(page.locator('.pixel-overview__rooms')).toHaveCount(2)
    for (const ul of await page.locator('.pixel-overview__rooms').all()) await expect(ul).toHaveAttribute('aria-label', /.+/)
    const room1 = page.locator('[data-testid="room-cell"]', { hasText: '平台组' })
    const room2 = page.locator('[data-testid="room-cell"]', { hasText: '客服组' })
    await expect(page.getByTestId('room-cell')).toHaveCount(2)
    await expect(room1).toContainText('平台组')
    await expect(room1).toContainText('1 名成员')
    await expect(room1).toHaveAttribute('aria-label', '平台组，1 名成员')
    await expect(room2).toContainText('1 名成员')
    await expect(room1).toHaveAttribute('data-working', 'false')
    await expect(room1).toHaveAttribute('data-pending', 'false')
    await expect(room2).toHaveAttribute('data-pending', 'false')
    await expect(page.locator('.pixel-overview__work')).toHaveCount(0)
    await expect(page.locator('.pixel-overview__badge')).toHaveCount(0)
    // 招牌：每栋建筑一块，带房间 id，显示群名与成员数；整层对读屏隐藏（可读信息由 DOM 列表承载）
    const signs = page.locator('[data-testid="town-sign"]')
    await expect(signs).toHaveCount(2)
    await expect(signs.filter({ hasText: '平台组' })).toHaveAttribute('data-room-id', 'room-1')
    await expect(signs.filter({ hasText: '客服组' })).toHaveAttribute('data-room-id', 'room-2')
    await expect(signs.filter({ hasText: '平台组' })).toContainText('1 名成员')
    await expect(page.getByTestId('town-signs')).toHaveAttribute('aria-hidden', 'true')
    // 基线：平台组的窗是暗的，两栋建筑上方留给「!」的那一行是场景外底色
    const r1 = (await hitRect(page, 'room-1')) as CssRect
    const dpr = await page.evaluate(() => window.devicePixelRatio || 1)
    const m = mapper(r1, dpr)
    const windowOfRoom1 = m.cssOf(9 * 16 + 8, 6 * 16 + 8) // 窗行 y=6、门列 x=9 的窗
    const alertOfRoom1 = m.cssOf(9 * 16 + 8, -8) // 包围盒顶行正上方一行、门列
    const alertOfRoom2 = m.cssOf(17 * 16 + 8, -8)
    const dark = await canvasPixel(page, windowOfRoom1[0], windowOfRoom1[1])
    expect(dark, '平台组的窗行应画在画布内').not.toBeNull()
    expect(isBackground(dark), '窗行有建筑外观').toBe(false)
    expect(isBackground(await canvasPixel(page, alertOfRoom1[0], alertOfRoom1[1])), '没有等待处理：上方一行是底色').toBe(true)
    expect(isBackground(await canvasPixel(page, alertOfRoom2[0], alertOfRoom2[1])), '没有等待处理：上方一行是底色').toBe(true)
    // 小甲在平台组里工作 → 平台组亮窗、列表亮「有人工作」徽标并可读；小乙在客服组有一张待处理审批 → 客服组亮角标、建筑上方画「!」
    fake.setLive(work({ bots: { 'bot-a': {} }, approvals: [{ id: 'ap-1', roomId: 'room-2', botId: 'bot-b', tool: 'shell' }] }))
    await expect(room1).toHaveAttribute('data-working', 'true')
    await expect(room1).toHaveAttribute('aria-label', /有人工作/)
    await expect(page.locator('.pixel-overview__work')).toHaveCount(1)
    await expect(page.locator('.pixel-overview__work')).toHaveText('有人工作')
    await expect(room2).toHaveAttribute('data-pending', 'true')
    await expect(room2).toHaveAttribute('aria-label', /等待处理/)
    await expect(room2.locator('.pixel-overview__badge')).toHaveText('等待处理')
    await expect(room1.locator('.pixel-overview__badge')).toHaveCount(0)
    await expect
      .poll(async () => !sameColour(await canvasPixel(page, windowOfRoom1[0], windowOfRoom1[1]), dark), { timeout: 4000 })
      .toBe(true)
    await expect
      .poll(async () => isBackground(await canvasPixel(page, alertOfRoom2[0], alertOfRoom2[1])), { timeout: 4000 })
      .toBe(false)
    expect(isBackground(await canvasPixel(page, alertOfRoom1[0], alertOfRoom1[1])), '平台组没有等待处理项：上方仍是底色').toBe(true)
    // 不显示进度与叠层：叠层层为空，招牌与列表里没有百分比，画布没有子元素
    await expect(page.getByTestId('floor-overlays')).toBeEmpty()
    expect(await page.locator('.pixel-shell').innerText()).not.toContain('%')
    expect(await page.getByTestId('town-canvas').evaluate((el) => el.children.length)).toBe(0)
  })

  test('两级导航：列表里 Tab 到建筑按 Enter 进入，面包屑「小镇 › 建筑名」；建筑热区可点进建筑内部；面包屑「小镇」回到全景', async () => {
    const page = await shellOnline(TOWN_TEAM)
    await expect(page.getByTestId('crumb-floor')).toHaveCount(0)
    // 键盘：从面包屑「小镇」一路 Tab，先到画布上的建筑热区（平台组、客服组各一个）→ 街区跳转 → 列表里第一栋建筑「平台组」；在列表项上按 Enter 进入建筑内部
    await page.getByTestId('crumb-overview').focus()
    for (let i = 0; i < 10 && (await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid ?? null)) !== 'scene-hit-target'; i++) await page.keyboard.press('Tab')
    await expect(page.locator('[data-testid="scene-hit-target"][data-target-id="room-1"]')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.locator('[data-testid="scene-hit-target"][data-target-id="room-2"]')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.getByTestId('block-jump')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.locator('[data-testid="room-cell"]', { hasText: '平台组' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
    await expect(page.getByTestId('crumb-sep')).toHaveText('›')
    await expect(page.getByTestId('crumb-sep')).toHaveAttribute('aria-hidden', 'true')
    await expect(page.getByTestId('crumb-room')).toHaveText('平台组')
    await expect(page.getByTestId('chat-placeholder')).toBeVisible()
    await expect(page.locator('[data-testid="scene-hit-target"][data-hit-kind="bot"][data-target-id="bot-a"]')).toBeVisible()
    await page.getByTestId('crumb-overview').click()
    await expect(page.getByTestId('overview')).toBeVisible()
    await expect(page.getByTestId('crumb-sep')).toHaveCount(0)
    // 全景里的建筑热区：带可读名称，点「客服组」进入它的内部
    const hit = page.locator('[data-testid="scene-hit-target"][data-hit-kind="room"][data-target-id="room-2"]')
    await expect(hit).toHaveAttribute('aria-label', '客服组，1 名成员')
    await hit.click()
    await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
    await expect(page.getByTestId('crumb-room')).toHaveText('客服组')
    await expect(page.getByTestId('floor-canvas')).toBeVisible()
    await page.getByTestId('crumb-overview').click()
    await expect(page.getByTestId('overview')).toBeVisible()
    await expect(page.getByTestId('town-canvas')).toBeVisible()
  })

  test('单街区 13 栋：列表全部列出、不分页，该行标记为横向滚动', async () => {
    const page = await shellOnline(BIG_TEAM)
    await expect(page.locator('.pixel-overview__floor')).toHaveCount(1)
    const cells = page.locator('[data-testid="room-cell"]')
    await expect(cells).toHaveCount(13)
    await expect(cells.nth(12)).toContainText('第 13 组')
    await expect(page.locator('.pixel-overview__rooms')).toHaveAttribute('data-scrolls', 'true')
    await expect(page.locator('.pixel-overview__floor')).toHaveAttribute('data-scrolls', 'true')
    // 没有分页控件：既没有上一页 / 下一页，也没有「更多」
    const text = await page.locator('.pixel-overview').innerText()
    for (const word of ['上一页', '下一页', '更多', '第 1 页']) expect(text, word).not.toContain(word)
  })

  test('街区跳转：选街区或广场只移镜头、仍在小镇全景；选回整镇复位；减少动态效果下直接切到目标取景、没有过渡帧', async () => {
    const page = await shellOnline(TOWN_TEAM)
    await resizeWindow(page, { width: 1280, height: 720 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForTimeout(400)
    const select = page.getByTestId('block-jump')
    await expect(select).toHaveAttribute('aria-label', '街区跳转')
    await expect(select.locator('option')).toHaveText(['整镇', '广场', '研发，1 栋建筑', '运营，1 栋建筑'])
    await expect(select).toHaveValue('')
    const whole = (await hitRect(page, 'room-1')) as CssRect
    const wholeDigest = await canvasDigest(page)
    // 研发街区：镜头移到平台组所在街区的取景（建筑在画面里变大、位置变化），仍在全景
    await select.selectOption('sec-alpha')
    await expect(page.getByTestId('overview')).toBeVisible()
    await expect(select).toHaveValue('sec-alpha')
    await expect.poll(async () => JSON.stringify(await hitRect(page, 'room-1')), { timeout: 3000 }).not.toBe(JSON.stringify(whole)) // 镜头移到了研发街区
    const alpha = (await hitRect(page, 'room-1')) as CssRect
    expect(alpha.width, '街区取景：平台组更大或位置变化').toBeGreaterThanOrEqual(whole.width)
    expect(await canvasDigest(page)).not.toBe(wholeDigest)
    // 减少动态效果：切换后立刻就是目标取景，之后画面不再变化（没有过渡帧）
    const rightAfter = await canvasDigest(page)
    await page.waitForTimeout(450)
    expect(await canvasDigest(page), '减少动态效果下没有过渡').toBe(rightAfter)
    // 广场：镜头移到广场，建筑被推出画面或位置再变
    await select.selectOption('plaza')
    await expect(select).toHaveValue('plaza')
    await expect.poll(async () => JSON.stringify(await hitRect(page, 'room-1')), { timeout: 3000 }).not.toBe(JSON.stringify(alpha)) // 镜头移到了广场
    expect(await canvasDigest(page)).not.toBe(rightAfter)
    // 整镇：回到初始取景
    await select.selectOption('')
    await expect(select).toHaveValue('')
    await expect.poll(async () => JSON.stringify(await hitRect(page, 'room-1'))).toBe(JSON.stringify(whole))
  })

  test('English：界面文案无未本地化中文（标题、面包屑、街区跳转、徽标与热区的可读名称）', async () => {
    fake.setLive(work({ bots: { 'bot-alice': {} }, approvals: [{ id: 'ap-1', roomId: 'room-2', botId: 'bot-bob', tool: 'shell' }] }))
    const page = await shellOnline(EN_TEAM, 'en')
    await expect(page.locator('.pixel-overview h1')).toHaveText('Town')
    await expect(page.getByTestId('crumb-overview')).toHaveText('Town')
    await expect(page.getByTestId('block-jump')).toHaveAttribute('aria-label', 'Jump to a block')
    await expect(page.getByTestId('block-jump').locator('option')).toHaveText(['Whole town', 'Plaza', 'Engineering, 1 building', 'Operations, 1 building'])
    await expect(page.locator('[data-testid="room-cell"]', { hasText: 'Platform' })).toHaveAttribute('aria-label', 'Platform, 1 members, Working')
    await expect(page.locator('.pixel-overview__work')).toHaveText('Working')
    await expect(page.locator('.pixel-overview__badge')).toHaveText('Needs you')
    await expect(page.locator('[data-testid="town-sign"]')).toContainText(['Platform', 'Support'])
    const hit = page.locator('[data-testid="scene-hit-target"][data-hit-kind="room"][data-target-id="room-1"]')
    await expect(hit).toHaveAttribute('aria-label', 'Platform, 1 members')
    const chrome = await page.evaluate(() => [document.querySelector('.pixel-shell__bar')?.textContent ?? '', document.querySelector('.pixel-overview')?.textContent ?? '', ...[...document.querySelectorAll('.pixel-overview__rooms')].map((ul) => ul.getAttribute('aria-label') ?? ''), ...[...document.querySelectorAll('[data-testid="scene-hit-target"]')].map((el) => el.getAttribute('aria-label') ?? '')].join('\n'))
    expect(chrome, 'English 模式可见文案无未本地化中文').not.toMatch(/[\u4e00-\u9fff]/)
    await page.locator('[data-testid="room-cell"]', { hasText: 'Platform' }).click()
    await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
    await expect(page.getByTestId('crumb-sep')).toHaveText('›')
    await expect(page.getByTestId('crumb-room')).toHaveText('Platform')
  })
})
