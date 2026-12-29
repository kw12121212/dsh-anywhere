import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'
import { installPixelDaylightClock } from './pixel-daylight-clock'

// 村民互动（pixel-office-actor-interaction，MUST pixel-office-actor-interaction）：同建筑有人发言时听者面向说话者、说话者面向多数方向；
// 等你处理的小人走到门口内侧举手，并在建筑内部面向同房间的玩家化身（朝左、朝右各取本向帧）；
// 完成态打勾上下跳动并冒四粒 status.done 色粒子，减少动态效果下只画静态图标。
// 夹具：平台组（room-1，两名成员小甲 bot-a、小乙 bot-b）与客服组（room-2，无成员）。两人房内部 5×6 (7,1)，门在底墙 (9,7)，
// 工位按 botId 码点升序 (8,2)、(10,2)；门口内侧的举手格是距门最近的 (9,6)。期望位置按场景规格 interaction 分区手算。
// 像素取自画布本身；status.done 色值取设计令牌（不从 src/main/scene 导入，免得 e2e 与场景模块多出一条依赖边）。
const PIXEL_URL = 'app://local/pixel.html'
const EVIDENCE_DIR = '/tmp/dnr-actor-interaction'
const ROOM1 = { x: 6, y: 0, width: 7, height: 8 }
const DOOR = { x: 9, y: 7 }
const SEAT_A = { x: 8, y: 2 }
const SEAT_B = { x: 10, y: 2 }
const RAISE = { x: 9, y: 6 }

interface Cell {
  x: number
  y: number
}
interface CssRect {
  x: number
  y: number
  width: number
  height: number
}
interface WorldMap {
  r1: CssRect
  k: number
}
interface Saved {
  cell: Cell
  roomId: string | null
}

const bot = (id: string, name: string, sectionId: string | null) => ({ id, name, role: '', color: null, capabilities: [], sessionId: `s-${id}`, sectionId })
const WORK = {
  activeRooms: [],
  approvals: [],
  bots: { 'bot-a': {}, 'bot-b': {}, 'bot-free': {} } as Record<string, unknown>,
  delegations: {} as Record<string, unknown[]>,
  paused: [],
  rooms: {} as Record<string, unknown[]>,
  steered: {},
  turns: {},
  waiting: {}
}
/** 人人在工作中（静止在工位、不踱步），没有人与你处理、没人发言。 */
const TEAM = {
  bots: [bot('bot-a', '小甲', 'sec-alpha'), bot('bot-b', '小乙', 'sec-alpha'), bot('bot-free', '小丙', null)],
  sections: [
    { id: 'sec-alpha', name: '研发', collapsed: false },
    { id: 'sec-beta', name: '运营', collapsed: false }
  ],
  rooms: [
    { id: 'room-1', name: '平台组', members: ['bot-a', 'bot-b'], admin: 'bot-a', mode: 'admin', sectionId: 'sec-alpha' },
    { id: 'room-2', name: '客服组', members: [], admin: '', mode: 'admin', sectionId: 'sec-beta' }
  ],
  agents: [],
  work: WORK
}

/** status.done 的源像素颜色（0xRRGGBB）：调色板槽位 → 设计令牌。 */
function doneColour(): number {
  const root = join(__dirname, '..')
  const read = (path: string): unknown => JSON.parse(readFileSync(join(root, path), 'utf8'))
  const palette = read('assets/pixel/palette.json') as { slots: { char: string; name: string; token?: string }[] }
  const slot = palette.slots.find((entry) => entry.name === 'status.done')
  if (slot === undefined || slot.token === undefined) throw new Error('palette.json 里没有 status.done 槽位')
  let node: unknown = read('testdata/design/tokens.json')
  for (const part of slot.token.split('.')) node = (node as Record<string, unknown>)[part]
  if (typeof node !== 'string') throw new Error(`tokens.json 里没有 ${slot.token}`)
  return Number.parseInt(node.slice(1), 16)
}
const DONE = doneColour()

let userDataDir: string
let fake: FakeDsh
let app: ElectronApplication | null = null
const pageErrors: string[] = []

test.beforeEach(() => {
  mkdirSync(EVIDENCE_DIR, { recursive: true })
  userDataDir = mkdtempSync(join(tmpdir(), 'dsh-anywhere-e2e-actor-'))
  seedPixelMode(userDataDir)
  fake = new FakeDsh()
  pageErrors.length = 0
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
  env['XDG_CONFIG_HOME'] = userDataDir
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

/** 到达在线并停在小镇全景；像素时钟冻结在春季白天。 */
async function townOnline(): Promise<Page> {
  fake.setTeam(TEAM as unknown as Parameters<FakeDsh['setTeam']>[0])
  const launched = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env: launchEnv(), timeout: 30_000 })
  app = launched
  expect(realpathSync(await launched.evaluate(({ app: a }) => a.getPath('userData')))).toBe(realpathSync(userDataDir))
  const page = await findPage((url) => url === PIXEL_URL)
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await installPixelDaylightClock(page)
  await page.locator('button').first().click()
  const settings = await findPage((url) => url.includes('view=settings'))
  await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
  await settings.locator('#save').click()
  await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online')
  await expect(page.getByTestId('town-canvas')).toBeVisible()
  await expect.poll(() => fake.openFeeds).toBe(1)
  await page.waitForTimeout(600) // 镜头落定
  return page
}

/** 场景热区的 CSS 像素矩形：位置由重绘回调写成内联 transform，宽高是内联 width / height。 */
async function hitRect(page: Page, kind: string, id: string): Promise<CssRect | null> {
  return page.evaluate(
    ([k, i]) => {
      const el = document.querySelector(`[data-testid="scene-hit-target"][data-hit-kind="${k}"][data-target-id="${i}"]`) as HTMLElement | null
      if (el === null) return null
      const style = el.style
      const match = /translate\(([-0-9.]+)px,\s*([-0-9.]+)px\)/.exec(style.transform)
      return { x: match === null ? 0 : Number.parseFloat(match[1]!), y: match === null ? 0 : Number.parseFloat(match[2]!), width: Number.parseFloat(style.width) || 0, height: Number.parseFloat(style.height) || 0 }
    },
    [kind, id] as const
  )
}

/** 小镇全景的换算基准：平台组热区（7 格宽）给出每源像素多少 CSS 像素。 */
async function worldMap(page: Page): Promise<WorldMap> {
  // 刚回到全景时建筑热区要等重绘回调写入位置：轮询到它有宽度为止
  const hit: { rect: CssRect | null } = { rect: null }
  await expect
    .poll(async () => {
      hit.rect = await hitRect(page, 'room', 'room-1')
      return hit.rect !== null && hit.rect.width > 0
    }, { timeout: 5000, message: '找不到平台组的全景热区，无法换算世界坐标' })
    .toBe(true)
  const r1 = hit.rect as CssRect
  return { r1, k: r1.width / (ROOM1.width * 16) }
}

/** 建筑内部的换算基准：白板热区在内部左上角 (7,1)，占一格。 */
async function worldMapRoom(page: Page): Promise<WorldMap> {
  const board = await hitRect(page, 'whiteboard', 'whiteboard')
  if (board === null || board.width <= 0) throw new Error('找不到白板热区，无法换算房间视图的世界坐标')
  const k = board.width / 16
  return { r1: { x: board.x - (7 - ROOM1.x) * 16 * k, y: board.y - (1 - ROOM1.y) * 16 * k, width: 7 * 16 * k, height: 8 * 16 * k }, k }
}

async function centreOf(page: Page, map: WorldMap, cell: Cell): Promise<{ x: number; y: number }> {
  const box = await page.locator('[data-testid="town-canvas"], [data-testid="floor-canvas"]').boundingBox()
  if (box === null) throw new Error('找不到画布')
  return { x: box.x + map.r1.x + (cell.x - ROOM1.x + 0.5) * 16 * map.k, y: box.y + map.r1.y + (cell.y - ROOM1.y + 0.5) * 16 * map.k }
}

async function clickCell(page: Page, map: WorldMap, cell: Cell): Promise<void> {
  const at = await centreOf(page, map, cell)
  await page.mouse.click(at.x, at.y)
}

async function savedState(page: Page): Promise<Saved | null> {
  return page.evaluate(() => {
    const api = (window as unknown as { dshPixel: { getAvatarState: () => Promise<Saved | null> } }).dshPixel
    return api.getAvatarState()
  })
}
async function waitSaved(page: Page, cell: Cell, roomId: string | null): Promise<void> {
  await expect.poll(() => savedState(page), { timeout: 8000 }).toEqual({ cell, roomId })
}

/** 画布上某世界格小人帧矩形（32×48，脚底对齐格底边）的像素签名。 */
async function frameSignature(page: Page, map: WorldMap, cell: Cell): Promise<string> {
  return page.evaluate(
    ([c, r1, k]) => {
      const canvas = document.querySelector('[data-testid="town-canvas"], [data-testid="floor-canvas"]') as HTMLCanvasElement
      const ctx = canvas.getContext('2d') as CanvasRenderingContext2D
      const dpr = window.devicePixelRatio || 1
      const w = Math.max(1, Math.round(32 * k * dpr))
      const h = Math.max(1, Math.round(48 * k * dpr))
      const x = Math.round((r1.x + (c.x - 6 - 0.5) * 16 * k) * dpr)
      const y = Math.round((r1.y + ((c.y + 1) * 16 - 48) * k) * dpr)
      const data = ctx.getImageData(x, y, w, h).data
      let hash = 2166136261
      for (let i = 0; i < data.length; i += 4) {
        hash ^= data[i]! + (data[i + 1]! << 8) + (data[i + 2]! << 16)
        hash = Math.imul(hash, 16777619)
      }
      return `${w}x${h}:${(hash >>> 0).toString(16)}`
    },
    [cell, map.r1, map.k] as const
  )
}

/**
 * 进入建筑后等房间镜头落定：进房有 250ms 镜头过渡，期间热区 transform 每帧更新，过渡中读白板热区换算坐标会落错格。
 * 与 pixel-player-avatar.spec.ts 同做法，取代固定等 400ms；落定判据：白板热区矩形连续两次采样完全一致。
 */
async function waitRoomViewSettled(page: Page): Promise<void> {
  await expect(page.getByTestId('floor-view')).toBeVisible()
  await expect(page.getByTestId('crumb-overview')).toBeVisible()
  let previous: CssRect | null = null
  await expect
    .poll(
      async () => {
        const current = await hitRect(page, 'whiteboard', 'whiteboard')
        const same =
          current !== null &&
          previous !== null &&
          current.x === previous.x &&
          current.y === previous.y &&
          current.width === previous.width &&
          current.height === previous.height
        previous = current
        return same
      },
      { timeout: 3000, intervals: [150] }
    )
    .toBe(true)
}

/** 进入平台组的建筑内部视图（化身不在室内时由建筑列表进入）。 */
async function openRoomView(page: Page): Promise<WorldMap> {
  await page.locator('[data-testid="room-cell"]').first().click()
  await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
  await expect(page.getByTestId('floor-canvas')).toBeVisible()
  await waitRoomViewSettled(page)
  return worldMapRoom(page)
}

/** 某个小人热区左上角所在的世界格（身体框 16×38 源像素：左对齐格左，顶在座位格上方 27 源像素）。 */
async function botCell(page: Page, map: WorldMap, botId: string): Promise<{ x: number; y: number } | null> {
  const hit = await hitRect(page, 'bot', botId)
  if (hit === null || hit.width <= 0) return null
  return { x: ROOM1.x + (hit.x - map.r1.x) / (16 * map.k), y: ROOM1.y + (hit.y - map.r1.y) / (16 * map.k) + 27 / 16 }
}

async function waitBotAt(page: Page, map: WorldMap, botId: string, cell: Cell): Promise<void> {
  await expect
    .poll(async () => {
      const at = await botCell(page, map, botId)
      return at !== null && Math.abs(at.x - cell.x) < 0.25 && Math.abs(at.y - cell.y) < 0.25
    }, { timeout: 8000, message: `${botId} 没有走到 (${cell.x},${cell.y})` })
    .toBe(true)
}

/**
 * 小人帧及其头顶上方 24 源像素的带子里，颜色等于 status.done 的像素数，分成「状态图标矩形（含上下 2 源像素的跳动）内」与「矩形外」。
 * 完成态图标 16×8、水平居中于 32 宽的帧、贴在帧顶之上；四粒 2×2 粒子至少离图标 3 源像素，只会落在矩形外。
 */
function donePixels(page: Page, map: WorldMap, cell: Cell): Promise<{ inside: number; outside: number }> {
  return page.evaluate(
    ([c, r1, k, colour]) => {
      const canvas = document.querySelector('[data-testid="town-canvas"], [data-testid="floor-canvas"]') as HTMLCanvasElement
      const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
      const dpr = window.devicePixelRatio || 1
      const step = k * dpr
      // r1 是平台组包围盒（世界 (6,0)）左上角在画布上的位置：帧左上角 = 格左 - 8 源像素，帧顶 = 格底 - 48 源像素
      const originX = r1.x * dpr + ((c.x - 6) * 16 - 8) * step
      const originY = r1.y * dpr + ((c.y - 0 + 1) * 16 - 48) * step
      // 采样带：帧原点上方 24 源像素到帧顶
      const x0 = Math.round(originX - 12 * step)
      const y0 = Math.round(originY - 24 * step)
      const w = Math.round(56 * step)
      const h = Math.round(24 * step)
      const data = ctx.getImageData(x0, y0, w, h).data
      // 图标矩形（含 ±2 源像素跳动）在缓冲里的范围
      const iconLeft = originX + 8 * step
      const iconRight = originX + 24 * step
      const iconTop = originY - 10 * step
      const iconBottom = originY + 2 * step
      const r = (colour >> 16) & 255
      const g = (colour >> 8) & 255
      const b = colour & 255
      let inside = 0
      let outside = 0
      for (let py = 0; py < h; py++) {
        for (let px = 0; px < w; px++) {
          const o = (py * w + px) * 4
          if (data[o] !== r || data[o + 1] !== g || data[o + 2] !== b || data[o + 3] !== 255) continue
          const x = x0 + px + 0.5
          const y = y0 + py + 0.5
          if (x >= iconLeft && x < iconRight && y >= iconTop && y < iconBottom) inside++
          else outside++
        }
      }
      return { inside, outside }
    },
    [cell, map.r1, map.k, DONE] as const
  )
}

test.describe('村民互动（pixel-actor-interaction）', () => {
  /** 连续两次（间隔 250 毫秒）采样相同才算稳定：走动中的小人在减少动态效果下直接画在目标格，但朝向随位移逐拍变化，停住后才稳定。 */
  async function settledSignature(page: Page, room: WorldMap, cell: Cell): Promise<string> {
    let last = await frameSignature(page, room, cell)
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(250)
      const next = await frameSignature(page, room, cell)
      if (next === last) return next
      last = next
    }
    throw new Error(`(${cell.x},${cell.y}) 的画面一直没有稳定`)
  }

  test('发言 ①：同建筑有人发言时，等你处理的小人放下朝位移方向的举手姿势、面向说话者；发言结束后朝向沿用', async () => {
    const page = await townOnline()
    const room = await openRoomView(page)
    // 待机与工作只有朝下帧（方案预审已写明）：朝左、朝右时取帧回退到同一幅朝下首帧，像素看不出转身；
    // 等你处理的小人是举手姿态，四个朝向各有自己的帧，用它验证说话转向。
    // 小乙进入等你处理（待处理项是团队数据，不是实时字段）：走到平台组门口内侧的举手格 (9,6) 并停住，朝向取走到举手格的位移方向
    fake.setTeam({ ...TEAM, inbox: { items: [{ botId: 'bot-b' }] } } as unknown as Parameters<FakeDsh['setTeam']>[0])
    await waitBotAt(page, room, 'bot-b', RAISE)
    // 减少动态效果：举手姿态恒取首帧，画面只随朝向变化
    // 走到位再切减少动态效果：这一态下热区直接跳到目标格，场景仍逐拍走、朝向还没定，先切会采到中间朝向
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const settled = await settledSignature(page, room, RAISE)

    // 小甲在工位 (8,2) 发言；小乙在 (9,6)，从它看向小甲：dx 等于 -1、dy 等于 -4，竖直轴绝对值更大 → 面向 up（raise-up 帧）
    fake.setLive({ work: { ...WORK, rooms: { 'room-1': [{ botId: 'bot-a', said: '大家好', speaking: true }] } } })
    await expect.poll(() => frameSignature(page, room, RAISE), { timeout: 5000 }).not.toBe(settled)
    const speaking = await settledSignature(page, room, RAISE)
    // 听的人留在举手格、说话的人留在工位：两人都没有位移，只换了朝向
    await waitBotAt(page, room, 'bot-b', RAISE)
    await waitBotAt(page, room, 'bot-a', SEAT_A)
    expect(await page.locator('[data-testid="speech-bubble"]').count()).toBe(1)
    await page.screenshot({ path: join(EVIDENCE_DIR, 'speaking-turn.png') })

    // 发言结束：两人都没有位移，朝向沿用上一拍（画面不再变化）
    fake.setLive({ work: WORK })
    await page.waitForTimeout(700)
    expect(await frameSignature(page, room, RAISE)).toBe(speaking)
    expect(pageErrors).toEqual([])
  })

  test('举手 ②：等你处理的小人走到门口内侧的举手格；化身在同房间时它面向化身——化身在下、左、右时画面各不相同，回到下方再次朝下', async () => {
    const page = await townOnline()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    // 小乙进入等你处理（待处理项是团队数据，不是实时字段）：目标格改为平台组门口内侧的举手格 (9,6)
    fake.setTeam({ ...TEAM, inbox: { items: [{ botId: 'bot-b' }] } } as unknown as Parameters<FakeDsh['setTeam']>[0])
    // 化身从广场走到门下方，再进门（进入建筑内部取景，化身在门格 (9,7)）
    const map = await worldMap(page)
    await clickCell(page, map, { x: DOOR.x, y: 8 })
    await waitSaved(page, { x: DOOR.x, y: 8 }, null)
    await page.keyboard.press('ArrowUp')
    await waitSaved(page, DOOR, 'room-1')
    await expect(page.getByTestId('floor-view')).toBeVisible()
    await expect(page.getByTestId('floor-canvas')).toBeVisible()
    const room = await worldMapRoom(page)
    await waitBotAt(page, room, 'bot-b', RAISE)
    await page.waitForTimeout(400)

    // 化身在门格 (9,7)，举手的小乙在 (9,6)：面向化身（down）
    const facingDown = await frameSignature(page, room, RAISE)
    // 化身经举手格走到小乙左侧 (8,6)：面向 left（raise-left 帧）
    await page.keyboard.press('ArrowUp')
    await waitSaved(page, RAISE, 'room-1')
    await page.keyboard.press('ArrowLeft')
    await waitSaved(page, { x: 8, y: 6 }, 'room-1')
    await page.waitForTimeout(300)
    const facingLeft = await frameSignature(page, room, RAISE)
    await page.screenshot({ path: join(EVIDENCE_DIR, 'raise-facing-left.png') })
    // 化身回到举手格，再走到小乙右侧 (10,6)：面向 right（raise-right 帧）
    await page.keyboard.press('ArrowRight')
    await waitSaved(page, RAISE, 'room-1')
    await page.keyboard.press('ArrowRight')
    await waitSaved(page, { x: 10, y: 6 }, 'room-1')
    await page.waitForTimeout(300)
    const facingRight = await frameSignature(page, room, RAISE)
    await page.screenshot({ path: join(EVIDENCE_DIR, 'raise-facing-right.png') })

    expect(new Set([facingDown, facingLeft, facingRight]).size, '朝下、朝左、朝右各取本向帧，画面两两不同').toBe(3)
    // 化身回到门格：再次面向化身（与第一次朝下的画面相同）
    await page.keyboard.press('ArrowLeft')
    await waitSaved(page, RAISE, 'room-1')
    await page.keyboard.press('ArrowDown')
    await waitSaved(page, DOOR, 'room-1')
    await page.waitForTimeout(300)
    expect(await frameSignature(page, room, RAISE)).toBe(facingDown)
    expect(pageErrors).toEqual([])
  })

  test('举手 ③：化身不在建筑里、或在别的建筑里时，举手的小人沿用场景朝向（小镇全景与别的房间不覆盖）', async () => {
    test.setTimeout(60000)
    const page = await townOnline()
    fake.setTeam({ ...TEAM, inbox: { items: [{ botId: 'bot-b' }] } } as unknown as Parameters<FakeDsh['setTeam']>[0])
    // 化身不在室内：从建筑列表进入平台组，小乙走到举手格后用的是场景朝向（走到举手格的位移方向）
    const room = await openRoomView(page)
    await waitBotAt(page, room, 'bot-b', RAISE)
    // 走到位再切减少动态效果：这一态下热区直接跳到目标格，场景仍逐拍走、朝向还没定，先切会采到中间朝向
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForTimeout(400)
    const noAvatar = await frameSignature(page, room, RAISE)
    await page.getByTestId('crumb-overview').click()
    await expect(page.getByTestId('town-canvas')).toBeVisible()

    // 化身走进另一栋建筑（客服组 room-2）：先由全景热区量出它的包围盒，走到门下方再进门
    const map = await worldMap(page)
    const r2 = (await hitRect(page, 'room', 'room-2')) as CssRect | null
    if (r2 === null || r2.width <= 0) throw new Error('找不到客服组的全景热区')
    const room2 = { x: ROOM1.x + (r2.x - map.r1.x) / (16 * map.k), y: ROOM1.y + (r2.y - map.r1.y) / (16 * map.k), width: r2.width / (16 * map.k), height: r2.height / (16 * map.k) }
    expect([room2.width, room2.height]).toEqual([7, 8])
    const door2 = { x: Math.round(room2.x + 3), y: Math.round(room2.y + 7) }
    await clickCell(page, map, { x: door2.x, y: door2.y + 1 })
    await waitSaved(page, { x: door2.x, y: door2.y + 1 }, null)
    await page.keyboard.press('ArrowUp')
    await waitSaved(page, door2, 'room-2')
    await expect(page.getByTestId('crumb-room')).toContainText('客服组')
    // 化身在客服组里：回到全景再进平台组，小乙不因别栋建筑里的化身改变朝向
    await page.getByTestId('crumb-overview').click()
    await expect(page.getByTestId('town-canvas')).toBeVisible()
    const roomAgain = await openRoomView(page)
    await waitBotAt(page, roomAgain, 'bot-b', RAISE)
    await page.waitForTimeout(400)
    const otherRoom = await frameSignature(page, roomAgain, RAISE)
    await page.screenshot({ path: join(EVIDENCE_DIR, 'raise-no-override.png') })
    expect(otherRoom, '化身在别的建筑里：举手的小人沿用场景朝向').toBe(noAvatar)
    expect(pageErrors).toEqual([])
  })

  test('完成 ④：完成态的打勾上下跳动并在四周冒出 status.done 色粒子；减少动态效果下只画静态打勾图标、不冒粒子', async () => {
    test.setTimeout(60000)
    const page = await townOnline()
    const room = await openRoomView(page)
    // 没有完成态小人：小甲头顶上方没有 status.done 色像素
    expect(await donePixels(page, room, SEAT_A)).toEqual({ inside: 0, outside: 0 })
    // 小甲收到一条已完成的委派：它不在工作中，状态落到完成（保持 4 个节拍）
    const doneWork = (id: string) => ({ ...WORK, bots: { 'bot-b': {}, 'bot-free': {} }, delegations: { 'room-1': [{ id, botId: 'bot-a', status: 'done', startedAt: 300 }] } })
    fake.setLive({ work: doneWork('d-e2e-1') })
    // 正常动效：打勾图标出现（矩形内有 done 色），四周有四粒 2×2 粒子（矩形外有 done 色）；
    // 把命中那一刻的计数留在闭包里，不受之后完成态回落影响
    let animated: { inside: number; outside: number } | null = null
    await expect
      .poll(async () => {
        const counts = await donePixels(page, room, SEAT_A)
        if (counts.inside > 0 && counts.outside > 0) animated = counts
        return animated !== null
      }, { timeout: 5000, message: '完成态没有出现打勾与粒子' })
      .toBe(true)
    await page.screenshot({ path: join(EVIDENCE_DIR, 'done-animated.png') })
    expect(animated!.outside).toBeGreaterThan(0)

    // 减少动态效果：只画静态打勾图标，粒子所在的位置没有 done 色
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForTimeout(800)
    const fallenBack = await donePixels(page, room, SEAT_A)
    expect(fallenBack.outside).toBe(0)
    fake.setLive({ work: doneWork('d-e2e-2') })
    let still: { inside: number; outside: number } | null = null
    await expect
      .poll(async () => {
        const counts = await donePixels(page, room, SEAT_A)
        if (counts.inside > 0) still = counts
        return still !== null
      }, { timeout: 5000, message: '减少动态效果下没有出现静态打勾' })
      .toBe(true)
    await page.screenshot({ path: join(EVIDENCE_DIR, 'done-reduced-motion.png') })
    expect(still!.outside, '静态态只画打勾图标、不冒粒子').toBe(0)
    expect(pageErrors).toEqual([])
  })
})
