import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import type { FakeTeam } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'

// 像素场景家具层（electron-office-scene-furniture）：楼层视图、房间内部与开放工位区的画布确实画出家具瓦片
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
  const app = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env })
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

/** 读 floor-canvas 的位图里家具色像素。位图直写关闭插值，颜色按精确相等匹配。 */
async function canvasStats(page: Page): Promise<CanvasStats> {
  return page.evaluate((colours) => {
    const canvas = document.querySelector('[data-testid="floor-canvas"]') as HTMLCanvasElement
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D
    const { width, height } = canvas
    const data = ctx.getImageData(0, 0, width, height).data
    const isFurniture = (i: number): boolean => colours.some((c) => data[i] === c.r && data[i + 1] === c.g && data[i + 2] === c.b)
    const furniturePixels: { x: number; y: number }[] = []
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4
        if (data[i + 3] !== 0 && isFurniture(i)) furniturePixels.push({ x, y })
      }
    }
    return { width, height, furniture: furniturePixels.length, furniturePixels }
  }, FURNITURE)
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

const describeGroups = (groups: readonly PixelGroup[]): string => groups.map((g) => `${g.count}@y${g.minY}-${g.maxY},x${g.minX}-${g.maxX}`).join(' | ')

/** 等镜头过渡结束、画面静止（减少动态效果与 quiet 下不播过渡，仍等一会儿让位图落定）。 */
async function settle(page: Page): Promise<void> {
  await expect(page.getByTestId('floor-canvas')).toBeVisible()
  await page.waitForTimeout(500)
}

async function shot(page: Page, name: string): Promise<void> {
  if (EVIDENCE !== undefined && EVIDENCE !== '') await page.screenshot({ path: join(EVIDENCE, name) })
}

// 1000×588 默认视口下房间内部与纯开放区都按 3 倍显示（镜头取景：不超过视口的最大整数倍），一格 48 物理像素；家具色的像素阈值都按这个倍数标定。
// 像素小镇地图（pixel-town-scene-spec）下楼层视图是整张小镇：同分组的两间房沿街道上下交替排布、地图又高又窄，默认视口下按更小的倍数显示，
// 所以家具 ① 的楼层视图部分按平台组建筑热区的实宽折算格边长，阈值随格边长的平方折算（见该用例）。
const CELL_PX = 48

/** 场景热区的内联宽度换算成物理像素：楼层视图里平台组的建筑热区宽 = 它的格数 × 16 × 缩放，用来折算当前显示倍数。 */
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
  test('家具 ① 房间内部与楼层视图的画布出现家具瓦片的颜色；家具不新增可点元素与文案', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      const session = await onlineSession(fake, ROOM_TEAM)
      const { page } = session
      try {
        // 房间内部：总览点「平台组」进入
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
        // 楼层视图：面包屑回该层
        await page.getByTestId('crumb-floor').click()
        await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'floor')
        await settle(page)
        const floor = await canvasStats(page)
        // 格边长（物理像素）= 平台组建筑热区实宽 ÷ 7 格；像素阈值按（格边长 ÷ 48）² 折算
        const floorCell = (await hitWidthPx(page, 'room', 'room-1')) / 7
        expect(floorCell, '楼层视图里平台组的建筑热区应存在').toBeGreaterThan(0)
        const scale = floorCell / CELL_PX
        const scaled = (count: number): number => Math.round(count * scale * scale)
        const groups = groupByRowGap(floor.furniturePixels, Math.ceil(floorCell))
        console.log(
          `家具 ① 楼层视图: canvas ${floor.width}x${floor.height} cell=${floorCell.toFixed(1)} scale=${scale.toFixed(3)} furniture=${floor.furniture} (>= ${scaled(4400)}) groups=${describeGroups(groups)}`
        )
        await shot(page, 'furniture-floor.png')
        // 家具色只落在家具所在的格行里，按建筑各占自己的行，每组不超过一格高（相邻的家具格行之间隔着没有家具色的格行）。
        // 像素小镇地图（pixel-town-scene-spec）下 sec-a 的两间房沿街道上下交替排布（平台组在北侧、客服组在南侧），不再同排：
        // 有成员的平台组有两组——座位正下方一行（工位桌与显示器）与底行（沙发、绿植）；没有成员的客服组只有底行一组，共三组、自上而下。
        // 3 倍下：平台组两对桌椅 2088 个家具色像素，每间房的沙发与绿植 1314 个（两间共 2628）；总量不少于 4400、「桌那一行」不少于 2000、
        // 每间房的底行不少于 1200，都要求有人坐着时两对桌椅完整露出（没有桌椅只剩两间底行，缺一整对只有 3672）；底行从沙发到绿植横跨建筑内部
        expect(floor.furniture).toBeGreaterThanOrEqual(scaled(4400))
        // 行组数按建筑计：有成员的建筑有桌行与底行两组，没有成员的只有底行一组
        const expectedGroups = (ROOM_TEAM as unknown as { rooms: { members: unknown[] }[] }).rooms.reduce((count, room) => count + (room.members.length > 0 ? 2 : 1), 0)
        expect(groups).toHaveLength(expectedGroups)
        for (const group of groups) expect(group.maxY - group.minY + 1, '一组家具不超过一格高').toBeLessThanOrEqual(Math.ceil(floorCell))
        expect(groups[0]?.count ?? 0, '座位正下方一行的工位桌与显示器').toBeGreaterThanOrEqual(scaled(2000))
        const bottoms = groups.slice(1)
        for (const [index, bottom] of bottoms.entries()) {
          expect(bottom.count, `第 ${index + 1} 间房的沙发与绿植`).toBeGreaterThanOrEqual(scaled(1200))
          expect(bottom.maxX - bottom.minX, '从沙发到绿植横跨建筑内部').toBeGreaterThanOrEqual(3 * floorCell)
        }
        expect((bottoms[0] as PixelGroup).maxY, '两间房上下排布：下一间的底行在上一间之下').toBeLessThan((bottoms[1] as PixelGroup).minY)
        // 家具是纯位图装饰层：画布没有子元素，页面没有家具相关的文案
        expect(await page.getByTestId('floor-canvas').evaluate((el) => el.children.length)).toBe(0)
        const text = await page.locator('body').innerText()
        for (const word of ['家具', '工位桌', '显示器', '便签墙', '目标条', '沙发', '绿植']) expect(text, word).not.toContain(word)
      } finally {
        await session.close()
      }
    } finally {
      await fake.stop()
    }
  })

  test('家具 ② 开放工位区：经搜索进入后回到整层视图，座位正下方画出工位桌与显示器，有人坐着也完整可见（出现家具色）', async () => {
    const fake = new FakeDsh()
    await fake.start()
    try {
      const session = await onlineSession(fake, OPEN_TEAM)
      const { page } = session
      try {
        // 开放工位区：经搜索进入开放区 Bot，再点面包屑楼层回到只有开放区的整层视图
        await page.getByTestId('open-search').click()
        await page.getByTestId('search-input').fill('Carol')
        await page.getByTestId('search-hit').first().click()
        await expect(page.getByTestId('search-panel')).toHaveCount(0)
        await expect(page.getByTestId('floor-view')).toBeVisible()
        await page.getByTestId('crumb-floor').click()
        await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'floor')
        await settle(page)
        const open = await canvasStats(page)
        const groups = groupByRowGap(open.furniturePixels, 2 * CELL_PX)
        console.log(`家具 ② 开放工位区: canvas ${open.width}x${open.height} furniture=${open.furniture} groups=${describeGroups(groups)}`)
        await shot(page, 'furniture-open-area.png')
        // 座位正下方的工位桌与显示器：三个座位按两列排成两排（相隔 5 格），家具色只落在两排座位正下方的两行格子里；
        // 沙发与绿植也是家具色，若被画进开放区会落在底部那行格子里多出一组
        // 三个人都坐着：3 倍下一对桌椅 1044 个家具色像素，第一排两对 2088、第二排一对 1044；
        // 阈值要求三对桌椅都基本完整露出（旧摆放把桌放在座位正上方时，被角色帧盖住后每对只剩约 30 个）
        expect(open.furniture).toBeGreaterThanOrEqual(3000)
        expect(groups).toHaveLength(2)
        for (const group of groups) expect(group.maxY - group.minY + 1, '一组家具不超过一格高').toBeLessThanOrEqual(CELL_PX)
        // 第一排两列工位：横向跨到桌与显示器四格，家具色不少于两对桌椅；第二排只有一个座位
        const first = groups[0] as PixelGroup
        expect(first.maxX - first.minX, '第一排有两列工位').toBeGreaterThanOrEqual(2 * CELL_PX)
        expect(first.count, '第一排两对桌椅完整可见').toBeGreaterThanOrEqual(2000)
        expect(groups[1]?.count ?? 0, '第二排一对桌椅完整可见').toBeGreaterThanOrEqual(1000)
      } finally {
        await session.close()
      }
    } finally {
      await fake.stop()
    }
  })
})
