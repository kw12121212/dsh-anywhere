import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import type { FakeTeam } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'
import { installPixelDaylightClock } from './pixel-daylight-clock'

// 像素场景家具层（electron-office-scene-furniture）：小镇全景（原楼层视图，pixel-town-map）、房间内部与开放工位区的画布确实画出家具瓦片
//（testdata/design/tokens.json 的 pixel.scene.furniture 三色在画布像素里出现；图集里只有工位桌、显示器、沙发、绿植用这组色），
// 家具是纯位图装饰层，不新增可点元素与界面文案。工位桌在座位正下方一格、显示器在桌右侧一格：角色帧 32×48 只向上伸出，
// 有人坐着时桌与显示器完整可见——两个夹具的成员都坐在自己的座位上，不靠离座腾出工位。
// 沿用 pixel-hud-skin 的 Electron 启动方式与 FakeDsh：每个 test 独立临时 userData 与 FakeDsh，
// 在线会话经设置窗口保存带 token 的地址换取（不直接写含 token 的 config.json）；证据图仅在 DSH_FURNITURE_EVIDENCE_AFTER 设置时落盘。
test.setTimeout(120_000)

const PIXEL_URL = 'app://local/pixel.html'
const EVIDENCE = process.env.DSH_FURNITURE_EVIDENCE_AFTER

interface Rgb {
  r: number
  g: number
  b: number
}

/** tokens.json 的 pixel.scene.furniture（light / base / dark）转成 rgb。 */
function furnitureColours(): Rgb[] {
  const tokens = JSON.parse(readFileSync(join(process.cwd(), 'testdata/design/tokens.json'), 'utf8')) as {
    pixel: { scene: { furniture: Record<string, string> } }
  }
  const hex = (value: string): Rgb => {
    const n = Number.parseInt(value.slice(1), 16)
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
  }
  return Object.values(tokens.pixel.scene.furniture).map(hex)
}
const FURNITURE = furnitureColours()

const bot = (id: string, name: string, sectionId: string | null): Record<string, unknown> => ({
  id,
  name,
  role: '',
  color: null,
  capabilities: [],
  sessionId: `s-${id}`,
  sectionId
})

// 夹具①：sec-a「研发」两间房——「平台组」两名成员都坐在自己的工位上，加一间没有成员的空房「客服组」；该层没有开放工位区座位。
const ROOM_TEAM: FakeTeam = ({
  bots: [bot('bot-alice', 'Alice', 'sec-a'), bot('bot-bob', 'Bob', 'sec-a')],
  sections: [{ id: 'sec-a', name: '研发', collapsed: false }],
  rooms: [
    { id: 'room-1', name: '平台组', members: ['bot-alice', 'bot-bob'], admin: 'bot-alice', mode: 'admin', sectionId: 'sec-a' },
    { id: 'room-2', name: '客服组', members: [], admin: '', mode: 'admin', sectionId: 'sec-a' }
  ],
  agents: [],
  prefs: { motion: 'quiet' }
}) as unknown as FakeTeam

// 夹具②：三个 Bot 都住开放工位区、都坐在自己的座位上；没有分组也没有房间，整层视图里只有开放区，不会被同层房间的家具帮过断言。
const OPEN_TEAM: FakeTeam = ({
  // 三个 Bot 的分组都写开放工位区的楼层 id（model-floors-from-sections 的 openFloorId）：搜索命中按 sectionId 取楼层，这样面包屑回到的就是开放工位区
  bots: [bot('bot-carol', 'Carol', 'open-floor'), bot('bot-dan', 'Dan', 'open-floor'), bot('bot-erin', 'Erin', 'open-floor')],
  sections: [],
  rooms: [],
  agents: [],
  prefs: { motion: 'quiet' }
}) as unknown as FakeTeam

interface Session {
  app: ElectronApplication
  page: Page
  close(): Promise<void>
}

/** 启动 Electron（独立临时 userData，中文），返回像素页。 */
async function launchPixel(): Promise<Session> {
  const userDataDir = mkdtempSync(join(tmpdir(), 'dsh-furniture-ud-'))
  seedPixelMode(userDataDir)
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') env[key] = value
  }
  env['XDG_CONFIG_HOME'] = userDataDir
  env['LANG'] = 'zh_CN.UTF-8'
  env['LC_ALL'] = 'zh_CN.UTF-8'
  const app = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env, timeout: 30_000 })
  const close = async (): Promise<void> => {
    try {
      await app.close()
    } catch {
      // 应用可能已在测试中退出。
    }
    rmSync(userDataDir, { recursive: true, force: true })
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

/** 在线启动：设置团队、启动、减少动态效果下在线（团队偏好 motion 已是 quiet）。 */
async function onlineSession(fake: FakeDsh, team: FakeTeam): Promise<Session> {
  fake.setTeam(team)
  const session = await launchPixel()
  await session.page.emulateMedia({ reducedMotion: 'reduce' })
  await goOnline(fake, session)
  return session
}

interface CanvasStats {
  /** 画布物理尺寸。 */
  width: number
  height: number
  /** 家具色（light / base / dark 之一）的像素个数与其包围盒、坐标。 */
  furniture: number
  furniturePixels: { x: number; y: number }[]
}

/**
 * 读场景画布（小镇全景 town-canvas / 建筑内部 floor-canvas）的位图里家具色像素。位图直写关闭插值，颜色按精确相等匹配。
 * 给了 clip（画布物理像素矩形）时只统计落在矩形内的像素：家具 ② 用它把统计范围收窄到广场开放区。
 */
async function canvasStats(page: Page, clip?: { x: number; y: number; width: number; height: number }): Promise<CanvasStats> {
  return page.evaluate(({ colours, clip }) => {
    const canvas = document.querySelector('[data-testid="town-canvas"], [data-testid="floor-canvas"]') as HTMLCanvasElement
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D
    const { width, height } = canvas
    const data = ctx.getImageData(0, 0, width, height).data
    const isFurniture = (i: number): boolean => colours.some((c) => data[i] === c.r && data[i + 1] === c.g && data[i + 2] === c.b)
    const furniturePixels: { x: number; y: number }[] = []
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (clip !== null && (x < clip.x || y < clip.y || x >= clip.x + clip.width || y >= clip.y + clip.height)) continue
        const i = (y * width + x) * 4
        if (data[i + 3] !== 0 && isFurniture(i)) furniturePixels.push({ x, y })
      }
    }
    return { width, height, furniture: furniturePixels.length, furniturePixels }
  }, { colours: FURNITURE, clip: clip ?? null })
}

interface PixelGroup {
  count: number
  minX: number
  minY: number
  maxX: number
  maxY: number
}

/**
 * 家具色像素按行分组：相邻两个有像素的行之间空出不少于 gap 行就断开。同一行格子里的家具（一张瓦片不超过 16 源像素高）
 * 落在同一组；上下两行格子之间隔着没有家具色的格行，会分成上下两组。按整行统计，小人盖住桌子中部不会断组。
 */
function groupByRowGap(pixels: readonly { x: number; y: number }[], gap: number): PixelGroup[] {
  const groups: PixelGroup[] = []
  let current: PixelGroup | null = null
  let lastRow = -1
  for (const row of [...new Set(pixels.map((point) => point.y))].sort((a, b) => a - b)) {
    if (current === null || row - lastRow > gap) {
      current = { count: 0, minX: Number.MAX_SAFE_INTEGER, minY: row, maxX: -1, maxY: row }
      groups.push(current)
    }
    lastRow = row
    current.maxY = row
  }
  for (const point of pixels) {
    const group = groups.find((item) => point.y >= item.minY && point.y <= item.maxY) as PixelGroup
    group.count++
    if (point.x < group.minX) group.minX = point.x
    if (point.x > group.maxX) group.maxX = point.x
  }
  return groups
}

/** 小镇全景里某栋建筑包围盒（按它的建筑热区矩形，物理像素）内的场景外底色（约 r=6、g=7、b=15）像素数，以及矩形的宽高。 */
async function hitBoxPainted(page: Page, id: string): Promise<{ w: number; h: number; background: number }> {
  return page.evaluate((i) => {
    const el = document.querySelector(`[data-testid="scene-hit-target"][data-hit-kind="room"][data-target-id="${i}"]`) as HTMLElement | null
    if (el === null) return { w: 0, h: 0, background: -1 }
    const match = /translate\(([-0-9.]+)px,\s*([-0-9.]+)px\)/.exec(el.style.transform)
    const ratio = window.devicePixelRatio || 1
    const left = Math.ceil(Number(match?.[1] ?? 0) * ratio)
    const top = Math.ceil(Number(match?.[2] ?? 0) * ratio)
    const right = Math.floor((Number(match?.[1] ?? 0) + (Number.parseFloat(el.style.width) || 0)) * ratio)
    const bottom = Math.floor((Number(match?.[2] ?? 0) + (Number.parseFloat(el.style.height) || 0)) * ratio)
    const canvas = document.querySelector('[data-testid="town-canvas"], [data-testid="floor-canvas"]') as HTMLCanvasElement
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D
    const w = Math.max(0, Math.min(right, canvas.width) - Math.max(0, left))
    const h = Math.max(0, Math.min(bottom, canvas.height) - Math.max(0, top))
    if (w === 0 || h === 0) return { w: 0, h: 0, background: -1 }
    const data = ctx.getImageData(Math.max(0, left), Math.max(0, top), w, h).data
    let background = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] !== 0 && Math.abs(data[i] - 6) + Math.abs(data[i + 1] - 7) + Math.abs(data[i + 2] - 15) <= 12) background++
    }
    return { w, h, background }
  }, id)
}

/** 小镇全景的缩放倍数（每源像素的物理像素数）：在画布中心 Ctrl+滚轮放大一步，非底色像素的包围盒按 (s+1)/s 变大——
 *   s = 包围盒 ÷ 增量（取放大后没被视口裁到的那条轴）；量完缩回一步。 */
/** 小镇全景画布里「非场景外底色」像素的包围盒（画布物理像素）：地面铺满整张布局，所以它就是布局在世界里的落点。 */
function townGroundBox(page: Page): Promise<{ width: number; height: number; minX: number; minY: number; maxX: number; maxY: number; bboxW: number; bboxH: number }> {
  return page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="town-canvas"]') as HTMLCanvasElement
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
        if (data[i + 3] !== 0 && Math.abs(data[i] - 6) + Math.abs(data[i + 1] - 7) + Math.abs(data[i + 2] - 15) > 12) {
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

async function townScale(page: Page): Promise<number> {
  const box = (): Promise<{ width: number; height: number; bboxW: number; bboxH: number }> => townGroundBox(page)
  const before = await box()
  const rect = (await page.getByTestId('town-canvas').boundingBox()) as { x: number; y: number; width: number; height: number }
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2)
  const wheel = async (deltaY: number): Promise<void> => {
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, deltaY)
    await page.keyboard.up('Control')
    await page.waitForTimeout(300)
  }
  await wheel(-100)
  const after = await box()
  await wheel(100)
  const solve = (b: number, a: number, limit: number): number | null => (a - b > 0 && a < limit - 1 ? b / (a - b) : null)
  const scale = solve(before.bboxW, after.bboxW, before.width) ?? solve(before.bboxH, after.bboxH, before.height)
  console.log(`townScale: bbox ${before.bboxW}x${before.bboxH} → ${after.bboxW}x${after.bboxH} @ canvas ${before.width}x${before.height} ⇒ ${scale}`)
  expect(scale, '放大一步后包围盒的增量应能换算出整数倍数').not.toBeNull()
  expect(Number.isInteger(scale as number), `缩放倍数应为整数，得到 ${String(scale)}`).toBe(true)
  return scale as number
}

/** 建筑包围盒里屋顶区（立面行与窗行之外的全部格）左右两半的颜色集合：左三格与右三格（中间隔一列）。
 *   热区矩形是 CSS 像素换算来的：四周各让 1 物理像素保证取在包围盒内。 */
async function roofColours(page: Page, id: string): Promise<{ left: string[]; right: string[] }> {
  return page.evaluate((i) => {
    const el = document.querySelector(`[data-testid="scene-hit-target"][data-hit-kind="room"][data-target-id="${i}"]`) as HTMLElement | null
    const match = el === null ? null : /translate\(([-0-9.]+)px,\s*([-0-9.]+)px\)/.exec(el.style.transform)
    if (el === null || match === null) return { left: [], right: [] }
    const ratio = window.devicePixelRatio || 1
    const left = Math.round(Number(match[1]!) * ratio) + 1
    const top = Math.round(Number(match[2]!) * ratio) + 1
    const cell = Math.round(((Number.parseFloat(el.style.width) || 0) * ratio) / 7)
    const canvas = document.querySelector('[data-testid="town-canvas"], [data-testid="floor-canvas"]') as HTMLCanvasElement
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D
    const colours = (x: number, y: number, w: number, h: number): string[] => {
      if (w <= 0 || h <= 0) return []
      const data = ctx.getImageData(x, y, w, h).data
      const set = new Set<string>()
      for (let k = 0; k < data.length; k += 4) if (data[k + 3] !== 0) set.add(`${data[k]},${data[k + 1]},${data[k + 2]}`)
      return [...set].sort()
    }
    // 屋顶区：立面的上两行（窗行、立面行）之外；屋顶至少占 4 行
    return { left: colours(left, top, cell * 3 - 2, cell * 6 - 2), right: colours(left + cell * 4, top, cell * 3 - 2, cell * 6 - 2) }
  }, id)
}

const describeGroups = (groups: readonly PixelGroup[]): string => groups.map((g) => `${g.count}@y${g.minY}-${g.maxY},x${g.minX}-${g.maxX}`).join(' | ')

/** 等镜头过渡结束、画面静止（减少动态效果与 quiet 下不播过渡，仍等一会儿让位图落定）。 */
async function settle(page: Page): Promise<void> {
  await expect(page.locator('[data-testid="town-canvas"], [data-testid="floor-canvas"]').first()).toBeVisible()
  await page.waitForTimeout(500)
}

async function shot(page: Page, name: string): Promise<void> {
  if (EVIDENCE !== undefined && EVIDENCE !== '') await page.screenshot({ path: join(EVIDENCE, name) })
}

// 1000×588 默认视口下房间内部与纯开放区都按 3 倍显示（镜头取景：不超过视口的最大整数倍），一格 48 物理像素；家具色的像素阈值都按这个倍数标定。
// 小镇全景是整张小镇：地图又高又窄，默认视口下按较小的倍数显示，所以家具 ② 按「地面铺满整张布局」的包围盒反推缩放倍数，阈值随格边长的平方折算（见该用例）。
const CELL_PX = 48

/** 场景热区的内联宽度换算成物理像素：小镇全景里平台组的建筑热区宽 = 它的格数 × 16 × 缩放，用来折算当前显示倍数。 */
async function hitWidthPx(page: Page, kind: string, id: string): Promise<number> {
  return page.evaluate(
    ([k, i]) => {
      const el = document.querySelector(`[data-testid="scene-hit-target"][data-hit-kind="${k}"][data-target-id="${i}"]`) as HTMLElement | null
      const width = el === null ? 0 : Number.parseFloat(el.style.width) || 0
      return width * (window.devicePixelRatio || 1)
    },
    [kind, id] as const
  )
}

test.describe('像素场景家具层', () => {
  test('家具 ① 房间内部的画布出现家具瓦片的颜色；小镇全景下建筑包围盒不画室内家具、建筑外观铺满包围盒；家具不新增可点元素与文案', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      const session = await onlineSession(fake, ROOM_TEAM)
      const { page } = session
      try {
        // 房间内部：小镇全景点「平台组」进入
        await page.locator('[data-testid="room-cell"]').first().click()
        await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
        await settle(page)
        const room = await canvasStats(page)
        const roomGroups = groupByRowGap(room.furniturePixels, 2 * CELL_PX)
        // 房间里的工位桌、显示器、沙发与绿植都是家具色。两名成员都坐着：3 倍下一对桌椅 1044 个家具色像素（桌 990、显示器 54），沙发 1134、绿植 180；
        // 房间内部画布比整层窄，平台组全部家具之外还露出客服组的沙发。家具色分上下两组（座位正下方一行、底行）：
        // 桌那一行不少于 2000，要求平台组两对桌椅都基本完整露出（缺一整对只剩 1044）
        console.log(`家具 ① 房间内部: canvas ${room.width}x${room.height} furniture=${room.furniture} groups=${describeGroups(roomGroups)}`)
        expect(room.furniture).toBeGreaterThanOrEqual(3000)
        expect(roomGroups).toHaveLength(2)
        for (const group of roomGroups) expect(group.maxY - group.minY + 1, '一组家具不超过一格高').toBeLessThanOrEqual(CELL_PX)
        expect(roomGroups[0]?.count ?? 0, '座位正下方一行的工位桌与显示器').toBeGreaterThanOrEqual(2000)
        await shot(page, 'furniture-room.png')
        // 小镇全景：面包屑「小镇」回到全景。【适配理由：pixel-town-map 取消楼层视图，原先「楼层视图里室内家具不少于 4400 像素」的断言
        //   在全景下不再成立——全景不画建筑包围盒内的室内家具，建筑外观（屋顶、窗、门、墙）盖住整块包围盒；室内家具只在本用例上半段的房间内部验证】
        await page.getByTestId('crumb-overview').click()
        await expect(page.getByTestId('overview')).toBeVisible()
        await expect(page.getByTestId('town-canvas')).toBeVisible()
        await settle(page)
        const town = await canvasStats(page)
        const painted = await hitBoxPainted(page, 'room-1')
        const roof = await roofColours(page, 'room-1')
        console.log(`家具 ① 小镇全景: canvas ${town.width}x${town.height} furniture-colour=${town.furniture} | 平台组包围盒 ${painted.w}x${painted.h}px 场景外底色像素=${painted.background} | 屋顶区左半 ${roof.left.length} 种 / 右半 ${roof.right.length} 种颜色`)
        await shot(page, 'furniture-floor.png')
        // 建筑外观铺满平台组的整个包围盒：包围盒里没有一个场景外底色像素
        expect(painted.w, '小镇全景里平台组的建筑热区应存在且有宽度').toBeGreaterThan(0)
        expect(painted.background, '建筑外观铺满包围盒').toBe(0)
        // 包围盒里不画室内家具（也不画室内的小人、地板与墙）：屋顶区是同一片屋顶瓦片的平铺，左右两半的颜色集合相同
        //（家具色不再按颜色数断言——建筑外观自身的门窗墙瓦片与家具共用调色板里的颜色，按颜色数会在全景下误判）
        expect(roof.left.length, '屋顶区应有颜色').toBeGreaterThan(0)
        expect(roof.right, '屋顶区右半与左半是同一片瓦片').toEqual(roof.left)
        // 家具是纯位图装饰层：画布没有子元素，页面没有家具相关的文案
        expect(await page.getByTestId('town-canvas').evaluate((el) => el.children.length)).toBe(0)
        const text = await page.locator('body').innerText()
        for (const word of ['家具', '工位桌', '显示器', '便签墙', '目标条', '沙发', '绿植']) expect(text, word).not.toContain(word)
      } finally {
        await session.close()
      }
    } finally {
      await fake.stop()
    }
  })

  test('家具 ② 开放工位区：经搜索进入后回到小镇全景，广场里座位正下方画出工位桌与显示器，有人坐着也完整可见（出现家具色）', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      const session = await onlineSession(fake, OPEN_TEAM)
      const { page } = session
      try {
        // 开放工位区：经搜索进入开放区 Bot 的私聊（画面仍是小镇全景），回到小镇全景看广场里的开放工位家具
        await page.getByTestId('open-search').click()
        await page.getByTestId('search-input').fill('Carol')
        await page.getByTestId('search-hit').first().click()
        await expect(page.getByTestId('search-panel')).toHaveCount(0)
        await expect(page.getByTestId('floor-view')).toBeVisible()
        await page.getByTestId('crumb-overview').click()
        await expect(page.getByTestId('overview')).toBeVisible()
        await expect(page.getByTestId('town-canvas')).toBeVisible()
        await settle(page)
        // 【适配理由】整层视图取消：广场是小镇的一部分，全景按整镇取景，倍数随窗口变化——按地面包围盒反推倍数，阈值随格边长的平方折算
        const townZoom = await townScale(page)
        const cell = CELL_PX * (townZoom / 3)
        const scaled = (count: number): number => Math.round(count * (cell / CELL_PX) ** 2)
        // 【适配理由：electron-office-daylight】全景新增确定性装饰树（town-tree-b-* 的树干用家具色），整幅画布数家具色会被镇外空地上的树带偏。
        //   家具 ② 只断言广场开放区的工位家具：统计范围收窄到开放区包围盒。开放区的世界坐标从广场像素反推——夹具 ② 没有分组与房间，
        //   布局就是广场开放区本身（没有道路与镇外空地，也就没有装饰树），所以画布里「非场景外底色」像素的包围盒正是开放区；
        //   不从 src/main/scene 导入布局计算，免得 e2e 与场景模块多出一条依赖边。房间内部家具（家具 ①）的断言不变。
        const plaza = await townGroundBox(page)
        const open = await canvasStats(page, { x: plaza.minX, y: plaza.minY, width: plaza.bboxW, height: plaza.bboxH })
        // 【适配理由：electron-office-ambient-actors 起广场开放区底行左右各第二格画着长椅（规格 ambient-anchors 的 benchCells），
        //   长椅与工位家具同为家具色，会被多分出一组；家具 ② 断言的是工位桌与显示器，统计分组前剔除这两格里的家具色像素，
        //   下面的分组数、每组高度与像素数断言原样保留（家具色总数只多不少，≥ 阈值的断言不受影响）】
        const benchRow = plaza.minY + plaza.bboxH - cell
        const benchColumns = [plaza.minX + cell, plaza.minX + plaza.bboxW - 2 * cell]
        open.furniturePixels = open.furniturePixels.filter((p) => !(p.y >= benchRow && p.y < benchRow + cell && benchColumns.some((bx) => p.x >= bx && p.x < bx + cell)))
        // 【适配理由：pixel-town-bulletin-board 起广场开放区顶行居中两格画着公告栏（木框用家具色），在工位家具之上多分出一组；
        //   同长椅一样在分组前剔除这两格里的家具色像素。这两格在画布上的矩形取自公告栏热区（随镜头定位的内联 transform 与宽高，
        //   按画布缓冲宽与 CSS 宽之比折算），下面的分组数、每组高度与像素数断言原样保留。
        //   【适配理由：pixel-town-calendar 起广场顶行最右一格画着日历牌（牌身同样用家具木色），按同一办法剔除：两个广场物件热区一起取】
        //   【适配理由：pixel-town-development 起广场顶行最左一格画着静态的社区告示牌（牌身同样用家具木色与亮色），按同一办法剔除：
        //   三个广场物件热区一起取，顺序为社区告示牌、公告栏、日历牌】
        //   【适配理由：pixel-town-daily-news 起广场顶行倒数第二格画着信箱（立柱同样用家具木色），按同一办法剔除：
        //   四个广场物件热区一起取，顺序为社区告示牌、公告栏、信箱、日历牌】
        // 四个广场物件（社区告示牌、公告栏、信箱、日历牌）的热区矩形：都应在画布上
        const boards = await page.evaluate(() => ['project-board', 'bulletin-board', 'mailbox', 'calendar-board'].map((kind) => {
          const el = document.querySelector(`[data-testid="scene-hit-target"][data-hit-kind="${kind}"]`) as HTMLElement | null
          const canvas = document.querySelector('[data-testid="town-canvas"]') as HTMLCanvasElement | null
          if (el === null || canvas === null) return null
          const m = /translate\(([-0-9.]+)px,\s*([-0-9.]+)px\)/.exec(el.style.transform)
          const ratio = canvas.getBoundingClientRect().width === 0 ? 1 : canvas.width / canvas.getBoundingClientRect().width
          return { x: (m === null ? 0 : Number.parseFloat(m[1]!)) * ratio, y: (m === null ? 0 : Number.parseFloat(m[2]!)) * ratio, width: (Number.parseFloat(el.style.width) || 0) * ratio, height: (Number.parseFloat(el.style.height) || 0) * ratio }
        }))
        expect(boards[0], '小镇全景里有社区告示牌热区').not.toBeNull()
        expect(boards[1], '小镇全景里有公告栏热区').not.toBeNull()
        expect(boards[2], '小镇全景里有信箱热区').not.toBeNull()
        expect(boards[3], '小镇全景里有日历牌热区').not.toBeNull()
        const plazaBoxes = boards as { x: number; y: number; width: number; height: number }[]
        open.furniturePixels = open.furniturePixels.filter((p) => !plazaBoxes.some((b) => p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height))
        const groups = groupByRowGap(open.furniturePixels, 2 * cell)
        console.log(`家具 ② 开放工位区: canvas ${open.width}x${open.height} scale=${townZoom} 开放区包围盒 ${plaza.minX},${plaza.minY} ${plaza.bboxW}x${plaza.bboxH} furniture=${open.furniture} (>= ${scaled(3000)}) groups=${describeGroups(groups)}`)
        expect(plaza.bboxW, '开放区包围盒在画布内且不小于一格').toBeGreaterThanOrEqual(cell)
        expect(plaza.bboxH).toBeGreaterThanOrEqual(cell)
        await shot(page, 'furniture-open-area.png')
        // 座位正下方的工位桌与显示器：三个座位按两列排成两排（相隔 5 格），家具色只落在两排座位正下方的两行格子里；
        // 沙发与绿植也是家具色，若被画进开放区会落在底部那行格子里多出一组
        // 三个人都坐着：3 倍下一对桌椅 1044 个家具色像素，第一排两对 2088、第二排一对 1044；
        // 阈值要求三对桌椅都基本完整露出（旧摆放把桌放在座位正上方时，被角色帧盖住后每对只剩约 30 个）
        expect(open.furniture).toBeGreaterThanOrEqual(scaled(3000))
        expect(groups).toHaveLength(2)
        for (const group of groups) expect(group.maxY - group.minY + 1, '一组家具不超过一格高').toBeLessThanOrEqual(Math.ceil(cell))
        // 第一排两列工位：横向跨到桌与显示器四格，家具色不少于两对桌椅；第二排只有一个座位
        const first = groups[0] as PixelGroup
        expect(first.maxX - first.minX, '第一排有两列工位').toBeGreaterThanOrEqual(2 * cell - 1)
        expect(first.count, '第一排两对桌椅完整可见').toBeGreaterThanOrEqual(scaled(2000))
        expect(groups[1]?.count ?? 0, '第二排一对桌椅完整可见').toBeGreaterThanOrEqual(scaled(1000))
      } finally {
        await session.close()
      }
    } finally {
      await fake.stop()
    }
  })
})
