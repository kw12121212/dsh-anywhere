import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'

// 像素小镇场景规格（pixel-town-scene-spec）：小镇取代大楼——镇中心广场是开放工位区，分组是街区，群是建筑，跨街区沿道路逐 tick 走、不瞬移
//（MUST pixel-office-floor-semantics、pixel-office-data-driven-walk）。
// 团队夹具：两个分组加一名开放工位区 Bot。平台组在研发街区，小甲是它的成员；客服组在运营街区，没有成员（委派目标）；小丙不属于任何群，坐在广场。
// 小镇布局由参考实现按规格得出，e2e 只拿它换算像素：21×12 格；广场 (0,6) 5×6；研发街区紧挨广场右侧，平台组是北侧建筑 (6,0) 7×8、门 (9,7)；
// 运营街区再往右，客服组是北侧建筑 (14,0) 7×8、门 (17,7)；主路行 y 等于 8 从 x 等于 5 铺到 20。
const PIXEL_URL = 'app://local/pixel.html'
/** 画布的场景外底色（与既有用例同一口径）。 */
const BACKGROUND = { r: 6, g: 7, b: 15 }
/** 平台组与客服组在小镇里的包围盒。 */
const ROOM1 = { x: 6, y: 0, width: 7, height: 8 }
const ROOM2 = { x: 14, y: 0, width: 7, height: 8 }
/** 小甲的家：平台组工位 (8,2)；被委派后的第一拍 (9,2)；终点：客服组内部最上一行第一个访客位 (15,1)。 */
const HOME = { x: 8, y: 2 }
const FIRST_STEP = { x: 9, y: 2 }
const GOAL = { x: 15, y: 1 }

const TOWN_TEAM = {
  bots: [
    { id: 'bot-a', name: '小甲', role: '', color: null, capabilities: [], sessionId: 's-a', sectionId: 'sec-alpha' },
    { id: 'bot-free', name: '小丙', role: '', color: null, capabilities: [], sessionId: 's-c', sectionId: null }
  ],
  sections: [
    { id: 'sec-alpha', name: '研发', collapsed: false },
    { id: 'sec-beta', name: '运营', collapsed: false }
  ],
  rooms: [
    { id: 'room-1', name: '平台组', members: ['bot-a'], admin: 'bot-a', mode: 'admin', sectionId: 'sec-alpha' },
    { id: 'room-2', name: '客服组', members: [], admin: '', mode: 'admin', sectionId: 'sec-beta' }
  ],
  agents: []
}

/** live.work：空形态，按需填 delegations 或 bots。 */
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

function launchEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') env[key] = value
  }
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

/** 到达在线：经设置页保存带 token 的地址，由主进程换取会话；返回像素办公室页面。 */
async function shellOnline(team: unknown): Promise<Page> {
  fake.setTeam(team as Parameters<FakeDsh['setTeam']>[0])
  const launched = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env: { ...launchEnv(), XDG_CONFIG_HOME: userDataDir } })
  app = launched
  expect(realpathSync(await launched.evaluate(({ app: a }) => a.getPath('userData')))).toBe(realpathSync(userDataDir))
  const page = await findPage((url) => url === PIXEL_URL)
  await page.locator('button').first().click()
  const settings = await findPage((url) => url.includes('view=settings'))
  await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
  await settings.locator('#save').click()
  await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online')
  await expect(page.getByTestId('overview')).toBeVisible()
  await expect.poll(() => fake.openFeeds).toBe(1)
  return page
}

/** 总览里点某个群的房间格进入建筑内部，再点面包屑「楼层」回到它所在街区的楼层视图；等镜头过渡（约 250 毫秒）结束。 */
async function enterFloorOf(page: Page, roomName: string): Promise<void> {
  await page.locator('[data-testid="room-cell"]', { hasText: roomName }).click()
  await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
  await page.getByTestId('crumb-floor').click()
  await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'floor')
  await expect(page.getByTestId('floor-canvas')).toBeVisible()
  await page.waitForTimeout(600)
}

interface CssRect {
  x: number
  y: number
  width: number
  height: number
}

/** 场景热区的 CSS 像素矩形：位置由重绘回调写成内联 transform: translate(x, y)，宽高是内联 width / height。 */
async function hitRect(page: Page, kind: string, id: string): Promise<CssRect | null> {
  return page.evaluate(
    ([k, i]) => {
      const el = document.querySelector(`[data-testid="scene-hit-target"][data-hit-kind="${k}"][data-target-id="${i}"]`) as HTMLElement | null
      if (el === null) return null
      const style = el.style
      const match = /translate\(([-0-9.]+)px,\s*([-0-9.]+)px\)/.exec(style.transform)
      return {
        x: match === null ? 0 : Number.parseFloat(match[1]!),
        y: match === null ? 0 : Number.parseFloat(match[2]!),
        width: Number.parseFloat(style.width) || 0,
        height: Number.parseFloat(style.height) || 0
      }
    },
    [kind, id] as const
  )
}

/** 画布像素 ↔ 小镇源像素的换算：以平台组热区为基准得到「每源像素多少 CSS 像素」，画布物理像素 ÷ dpr 得 CSS 像素。 */
function mapper(r1: CssRect, dpr: number): { k: number; toWorldX: (px: number) => number; toWorldY: (px: number) => number } {
  const k = r1.width / (ROOM1.width * 16)
  return {
    k,
    toWorldX: (px) => ROOM1.x * 16 + (px / dpr - r1.x) / k,
    toWorldY: (px) => ROOM1.y * 16 + (px / dpr - r1.y) / k
  }
}

async function canvasPixel(page: Page, cssX: number, cssY: number): Promise<{ r: number; g: number; b: number; a: number } | null> {
  return page.evaluate(
    ([x, y]) => {
      const canvas = document.querySelector('[data-testid="floor-canvas"]') as HTMLCanvasElement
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

/** 两次抓帧之间画布发生变化的最小包围盒（画布物理像素）；没有变化时 count 为 0。 */
async function diffAfter(page: Page, waitMs: number): Promise<{ count: number; minX: number; minY: number; maxX: number; maxY: number }> {
  return page.evaluate(async (ms) => {
    const canvas = document.querySelector('[data-testid="floor-canvas"]') as HTMLCanvasElement
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
    const grab = (): Uint32Array => new Uint32Array(ctx.getImageData(0, 0, canvas.width, canvas.height).data.buffer.slice(0))
    const a = grab()
    await new Promise((resolve) => setTimeout(resolve, ms))
    const b = grab()
    let count = 0
    let minX = canvas.width
    let minY = canvas.height
    let maxX = -1
    let maxY = -1
    for (let y = 0; y < canvas.height; y += 1) {
      const row = y * canvas.width
      for (let x = 0; x < canvas.width; x += 1) {
        if (a[row + x] !== b[row + x]) {
          count += 1
          if (x < minX) minX = x
          if (x > maxX) maxX = x
          if (y < minY) minY = y
          if (y > maxY) maxY = y
        }
      }
    }
    return { count, minX, minY, maxX, maxY }
  }, waitMs)
}

interface Cell {
  x: number
  y: number
}

/**
 * 走动探针：记下当前画面为基线（这张楼层视图上此刻没有小人），之后每帧与基线做差——差集就是走动小人的「帧加头顶图标」，
 * 由它的水平中心与底边解出所在格，按顺序记下出现过的格（同一格只记一次）。返回已记录的格与最后一帧距今的毫秒数。
 */
async function startWalkProbe(page: Page, r1: CssRect, dpr: number): Promise<void> {
  await page.evaluate(
    ([rect, ratio, roomX, roomCells]) => {
      const canvas = document.querySelector('[data-testid="floor-canvas"]') as HTMLCanvasElement
      const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
      const w = canvas.width
      const h = canvas.height
      const base = new Uint32Array(ctx.getImageData(0, 0, w, h).data.buffer.slice(0)) as Uint32Array
      const state = { stop: false, cells: [] as { x: number; y: number; at: number }[], frames: 0 }
      ;(window as unknown as { __walkProbe: typeof state }).__walkProbe = state
      // 每源像素多少 CSS 像素：平台组热区宽 ÷（宽 7 格 × 16）；画布物理像素 ÷ dpr 得 CSS 像素。页面里取不到文件顶部的常量，所以随参数传入
      const k = rect.width / (roomCells * 16)
      const toWorldX = (px: number): number => roomX * 16 + (px / ratio - rect.x) / k
      const toWorldY = (px: number): number => (px / ratio - rect.y) / k
      const tick = (): void => {
        if (state.stop) return
        state.frames += 1
        const current = document.querySelector('[data-testid="floor-canvas"]') as HTMLCanvasElement | null
        if (current === null || current.width !== w || current.height !== h) {
          requestAnimationFrame(tick)
          return
        }
        const data = new Uint32Array(ctx.getImageData(0, 0, w, h).data.buffer.slice(0)) as Uint32Array
        let minX = w
        let minY = h
        let maxX = -1
        let maxY = -1
        for (let y = 0; y < h; y += 1) {
          const row = y * w
          for (let x = 0; x < w; x += 1) {
            if (data[row + x] !== base[row + x]) {
              if (x < minX) minX = x
              if (x > maxX) maxX = x
              if (y < minY) minY = y
              if (y > maxY) maxY = y
            }
          }
        }
        if (maxX >= 0) {
          const centreX = (toWorldX(minX) + toWorldX(maxX + 1)) / 2
          const bottom = toWorldY(maxY + 1)
          const cell = { x: Math.floor(centreX / 16), y: Math.round(bottom / 16) - 1 }
          const last = state.cells[state.cells.length - 1]
          if (last === undefined || last.x !== cell.x || last.y !== cell.y) state.cells.push({ ...cell, at: performance.now() })
        }
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    },
    [r1, dpr, ROOM1.x, ROOM1.width] as const
  )
}

/** 已记录的格序列，以及终点格首次出现至今的毫秒数（还没到终点时为负数）。到达后小人处于工作中、帧会持续变化，所以不能靠「画面不再变化」判定。 */
const walkState = (page: Page, goal: Cell): Promise<{ cells: Cell[]; sinceGoal: number }> =>
  page.evaluate((g) => {
    const state = (window as unknown as { __walkProbe: { cells: { x: number; y: number; at: number }[] } }).__walkProbe
    const hit = state.cells.find((c) => c.x === g.x && c.y === g.y)
    return { cells: state.cells.map(({ x, y }) => ({ x, y })), sinceGoal: hit === undefined ? -1 : performance.now() - hit.at }
  }, goal)

test.describe('像素小镇场景规格（pixel-town-scene-spec）', () => {
  test('楼层视图画出广场、沿主路向右排开的两个街区的建筑与小人头顶的状态图标；总览的房间列表仍可用键盘进入建筑', async () => {
    const page = await shellOnline(TOWN_TEAM)
    // DOM 房间列表：两个群各一格；聚焦「客服组」按 Enter 进入建筑内部（键盘可达）
    await expect(page.getByTestId('room-cell')).toHaveCount(2)
    await page.locator('[data-testid="room-cell"]', { hasText: '客服组' }).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
    await expect(page.getByTestId('crumb-room')).toContainText('客服组')
    // 回到研发街区的楼层视图：共享的小镇地图上，两个街区的建筑都有热区
    await page.getByTestId('crumb-overview').click()
    await enterFloorOf(page, '平台组')
    const roomIds = await page.locator('[data-testid="scene-hit-target"][data-hit-kind="room"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-target-id')).sort())
    expect(roomIds).toEqual(['room-1', 'room-2'])
    const r1 = (await hitRect(page, 'room', 'room-1')) as CssRect
    const r2 = (await hitRect(page, 'room', 'room-2')) as CssRect
    const dpr = await page.evaluate(() => window.devicePixelRatio || 1)
    const m = mapper(r1, dpr)
    // 两个街区沿主路向右依次排开：客服组在平台组右侧 8 格（中间隔 1 列道路），同在街道北侧、尺寸相同
    expect(Math.abs(r2.x - (r1.x + 8 * 16 * m.k))).toBeLessThanOrEqual(1)
    expect(Math.abs(r2.y - r1.y)).toBeLessThanOrEqual(1)
    expect(Math.abs(r2.width - r1.width)).toBeLessThanOrEqual(1)
    // 广场（镇中心开放工位区）与两个街区之间的主路都画进了画布：取格中心，不是场景外底色
    const cssOf = (wx: number, wy: number): [number, number] => [r1.x + (wx * 16 - ROOM1.x * 16) * m.k, r1.y + (wy * 16 - ROOM1.y * 16) * m.k]
    const [plazaX, plazaY] = cssOf(2.5, 9.5)
    expect(isBackground(await canvasPixel(page, plazaX, plazaY)), '广场中心应有画面').toBe(false)
    const [roadX, roadY] = cssOf(13.5, 8.5)
    expect(isBackground(await canvasPixel(page, roadX, roadY)), '两个街区之间的主路应有画面').toBe(false)
    // 小人头顶的状态图标：小甲坐在平台组工位 (8,2)，帧顶在 y 等于 0，图标画在帧顶上方 16 源像素（y 等于 −16 到 0）。
    // 减少动态效果下画面静止，把小甲改成工作中后只有图标变化——变化区域整体在小人帧顶上方、小甲这一列里。
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForTimeout(400)
    expect((await diffAfter(page, 400)).count, '减少动态效果下静止画面不再变化').toBe(0)
    fake.setLive(work({ bots: { 'bot-a': {} } }))
    let change = { count: 0, minX: 0, minY: 0, maxX: 0, maxY: 0 }
    await expect
      .poll(
        async () => {
          change = await diffAfter(page, 120)
          return change.count
        },
        { timeout: 4000 }
      )
      .toBeGreaterThan(0)
    const top = m.toWorldY(change.minY)
    const bottom = m.toWorldY(change.maxY + 1)
    const left = m.toWorldX(change.minX)
    const right = m.toWorldX(change.maxX + 1)
    expect(top, '变化区域（状态图标）在小人帧顶上方').toBeGreaterThanOrEqual(-16 - 1)
    expect(top).toBeLessThan(-4)
    expect(bottom, '变化区域不越过小人帧顶').toBeLessThanOrEqual(1)
    expect(left, '变化区域在小甲这一列里').toBeGreaterThanOrEqual(HOME.x * 16 - 8 - 1)
    expect(right).toBeLessThanOrEqual(HOME.x * 16 - 8 + 32 + 1)
  })

  test('跨街区委派：小人沿主路逐格走到另一街区的建筑，第一拍不出现在目标建筑里、相邻两拍只差一格；到达后可进入建筑并返回', async () => {
    const page = await shellOnline(TOWN_TEAM)
    // 委派前：小甲坐在研发街区平台组的工位上
    await page.locator('[data-testid="room-cell"]', { hasText: '平台组' }).click()
    await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
    await expect(page.locator('[data-testid="scene-hit-target"][data-hit-kind="bot"][data-target-id="bot-a"]')).toBeVisible()
    // 到运营街区的楼层视图观察：这张共享小镇地图上此刻没有任何小人（客服组没有成员，小甲与小丙都不属于运营街区）
    await page.getByTestId('crumb-overview').click()
    await enterFloorOf(page, '客服组')
    const r1 = (await hitRect(page, 'room', 'room-1')) as CssRect
    const dpr = await page.evaluate(() => window.devicePixelRatio || 1)
    const m = mapper(r1, dpr)
    await startWalkProbe(page, r1, dpr)
    // 小甲收到指向另一街区「客服组」的委派：floorId 在开始走动的这一拍就指向运营街区，位置从当前格沿道路接续
    fake.setLive(work({ activeRooms: ['room-2'], delegations: { 'room-2': [{ botId: 'bot-a', id: 'delegation-cross-block', status: 'running', startedAt: 300 }] } }))
    // 路程二十多拍、每拍 150 毫秒；等它停在终点格（终点首次出现后再观察 1500 毫秒，确认之后不再有新的格）
    await expect
      .poll(
        async () => {
          const { cells, sinceGoal } = await walkState(page, GOAL)
          return cells.length >= 20 && sinceGoal > 1500
        },
        { timeout: 20000 }
      )
      .toBe(true)
    const { cells } = await page.evaluate(() => {
      const state = (window as unknown as { __walkProbe: { stop: boolean; cells: { x: number; y: number }[] } }).__walkProbe
      state.stop = true
      return { cells: state.cells.map((c) => ({ x: c.x, y: c.y })) }
    })
    // 节拍边界上有一帧按上一拍已完成的进度画在新格、随后回到旧格重新插值（走动渲染的既有行为，一帧约 16 毫秒），
    // 采样到的格序列里表现为「单个采样回到上一格」；只剔除恰等于上上格的单个采样，其余原样保留——真瞬移仍会暴露。
    const path: Cell[] = []
    for (const cell of cells) {
      const last = path[path.length - 1]
      if (last !== undefined && last.x === cell.x && last.y === cell.y) continue
      const before = path[path.length - 2]
      if (before !== undefined && before.x === cell.x && before.y === cell.y) continue
      path.push(cell)
    }
    console.log(`跨街区委派 采样格 ${cells.length} 个，逐拍路径 ${path.length} 格: ${path.map((c) => `(${c.x},${c.y})`).join(' ')}`)
    cells.length = 0
    cells.push(...path)
    // 第一拍：从家门口的相邻格出发，还在研发街区，没有直接出现在目标建筑里
    expect(cells[0]).toEqual(FIRST_STEP)
    // 相邻两拍只差一格（四邻接），不瞬移
    for (let index = 1; index < cells.length; index += 1) {
      const step = cells[index - 1]!
      const next = cells[index]!
      expect(Math.abs(step.x - next.x) + Math.abs(step.y - next.y), `${index}: (${step.x},${step.y}) → (${next.x},${next.y})`).toBe(1)
    }
    // 沿道路走、不穿墙：出门后在平台组的门列，经主路行向东，再走客服组的门列；进了客服组的门之后都在建筑内部
    const insideTarget = (cell: Cell): boolean => cell.x >= ROOM2.x && cell.x < ROOM2.x + ROOM2.width && cell.y >= ROOM2.y && cell.y < ROOM2.y + ROOM2.height
    for (const cell of cells) {
      const onDoorColumn = cell.x === 9 && cell.y >= FIRST_STEP.y && cell.y <= 8
      const onMainRoad = cell.y === 8 && cell.x >= 9 && cell.x <= 17
      const inTargetColumn = cell.x === 17 && cell.y >= 1 && cell.y <= 8
      expect(onDoorColumn || onMainRoad || inTargetColumn || insideTarget(cell), `(${cell.x},${cell.y}) 在道路上或客服组建筑内`).toBe(true)
    }
    // 第一拍不在客服组建筑里；落进客服组建筑的第一格是它的门 (17,7)，之后每一拍都在建筑里
    expect(insideTarget(cells[0]!), '首拍不在目标建筑里').toBe(false)
    const firstInside = cells.findIndex(insideTarget)
    expect(firstInside, '应进入客服组建筑').toBeGreaterThan(0)
    expect(cells[firstInside]).toEqual({ x: 17, y: 7 })
    for (const cell of cells.slice(firstInside)) expect(insideTarget(cell), `(${cell.x},${cell.y}) 进门后应在建筑里`).toBe(true)
    // 最后停进客服组建筑的访客位
    expect(cells[cells.length - 1]).toEqual(GOAL)
    // 到达后：从楼层视图点客服组的建筑进入内部，小甲在里面；面包屑能回到楼层与总览
    await page.locator('[data-testid="scene-hit-target"][data-hit-kind="room"][data-target-id="room-2"]').click()
    await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
    await expect(page.getByTestId('crumb-room')).toContainText('客服组')
    await expect(page.locator('[data-testid="scene-hit-target"][data-hit-kind="bot"][data-target-id="bot-a"]')).toBeVisible()
    await page.getByTestId('crumb-floor').click()
    await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'floor')
    await page.getByTestId('crumb-overview').click()
    await expect(page.getByTestId('overview')).toBeVisible()
  })
})
