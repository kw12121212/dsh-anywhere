import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'
import { installPixelDaylightClock, setPixelClock } from './pixel-daylight-clock'

// 小镇长椅与环境生物（pixel-office-ambient-actors，MUST pixel-office-ambient-actors）：广场底行两处长椅，广场有猫与鸟、
// 每个含房间的街区按「狗、蝴蝶」循环各一只；纯装饰、不进 DOM、不生成热区；蝴蝶只在春夏显示；减少动态效果取静态首帧。
// 期望位置按场景规格 ambient-anchors 手算（夹具布局：21×12 格；广场 (0,6) 5×6，底行 y 等于 11；主路行 y 等于 8；两街区的支路列 x 等于 5、13）：
// - 长椅：(openArea.x+1, 底行) 与 (openArea.x+width-2, 底行)，即 (1,11) 与 (3,11)；
// - 猫：第一张长椅右一格 (2,11)（在广场开放区内，合法）；
// - 鸟：距广场中心 (2,8) 最近的树格——镇内草地里 (x×13+y×29) mod 17 等于 0，最近的是 (10,9)（130+261 等于 17×23）；
// - 狗：第一个街区的锚点是支路列 × 主路行 (5,8)，半径 6，每 20 tick 按哈希方向走一步；
// - 蝴蝶：第二个街区的锚点 (13,8) 最近的草地格 (13,7)，半径 4。
// 母版帧与瓦片的像素取自中立定义（assets/pixel 下的 JSON）与设计令牌，不从 src/main/scene 导入，免得 e2e 与场景模块多出一条依赖边。
const PIXEL_URL = 'app://local/pixel.html'
const EVIDENCE_DIR = '/tmp/dnr-ambient-actors'
const TOWN_CANVAS = '[data-testid="town-canvas"]'
/** 平台组在小镇里的包围盒：世界坐标换算的基准（它的全景热区宽 7 格）。 */
const ROOM1 = { x: 6, y: 0, width: 7, height: 8 }
const BENCHES = [{ x: 1, y: 11 }, { x: 3, y: 11 }]
const CAT = { x: 2, y: 11 }
const BIRD = { x: 10, y: 9 }
/** 狗与蝴蝶会巡游：只在以各自锚点为中心、按半径外扩的矩形（世界格，右下不含）里找；quiet 下恒为首帧。 */
const DOG_RANGE = { x0: -1, y0: 2, x1: 12, y1: 15 }
const BUTTERFLY_RANGE = { x0: 9, y0: 3, x1: 18, y1: 12 }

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
/** 源像素颜色（0xRRGGBB）；null 表示透明，或随外观替换的保留槽位（肤色），不参与比对。 */
type Pixel = number | null
type Frame = Pixel[][]

/** 中立资产 → 源像素：槽位字符 → 调色板条目的 token → tokens.json 的色值。 */
function loadAssets(): { frame: (species: string, index: number) => Frame; tile: (id: string) => Frame } {
  const root = join(__dirname, '..')
  const read = (path: string): unknown => JSON.parse(readFileSync(join(root, path), 'utf8'))
  const tokens = read('testdata/design/tokens.json')
  const palette = read('assets/pixel/palette.json') as { slots: { char: string; token?: string }[] }
  const ambient = read('assets/pixel/ambient.json') as { species: { id: string; frames: { rows: string[] }[] }[] }
  const tiles = read('assets/pixel/tiles.json') as { tiles: { id: string; rows: string[] }[] }
  const colourOf = new Map<string, number>()
  for (const slot of palette.slots) {
    if (slot.token === undefined) continue // 透明与保留槽位
    let node: unknown = tokens
    for (const part of slot.token.split('.')) node = (node as Record<string, unknown>)[part]
    if (typeof node !== 'string') throw new Error(`tokens.json 里没有 ${slot.token}`)
    colourOf.set(slot.char, Number.parseInt(node.slice(1), 16))
  }
  const decode = (rows: string[]): Frame => rows.map((row) => [...row].map((ch) => (ch === '0' ? null : colourOf.get(ch) ?? null)))
  return {
    frame: (species, index) => {
      const found = ambient.species.find((item) => item.id === species)
      const rows = found?.frames[index]?.rows
      if (rows === undefined) throw new Error(`ambient.json 里没有 ${species} 的第 ${index} 帧`)
      return decode(rows)
    },
    tile: (id) => {
      const rows = tiles.tiles.find((item) => item.id === id)?.rows
      if (rows === undefined) throw new Error(`tiles.json 里没有瓦片 ${id}`)
      return decode(rows)
    }
  }
}
const ASSETS = loadAssets()

const TEAM = {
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
/** quiet：生物恒取首帧，位置与像素可比对。 */
const QUIET_TEAM = { ...TEAM, prefs: { motion: 'quiet' } }

let userDataDir: string
let fake: FakeDsh
let app: ElectronApplication | null = null

test.beforeEach(() => {
  userDataDir = mkdtempSync(join(tmpdir(), 'dsh-anywhere-e2e-ambient-'))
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

/** 到达在线并停在小镇全景；像素时钟冻结在春季白天（白天不压暗，地面与母版帧都是原色）。 */
async function townOnline(team: unknown): Promise<Page> {
  fake.setTeam(team as Parameters<FakeDsh['setTeam']>[0])
  const launched = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env: { ...launchEnv(), XDG_CONFIG_HOME: userDataDir }, timeout: 30_000 })
  app = launched
  expect(realpathSync(await launched.evaluate(({ app: a }) => a.getPath('userData')))).toBe(realpathSync(userDataDir))
  const page = await findPage((url) => url === PIXEL_URL)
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

/** 场景热区的 CSS 像素矩形：位置由重绘回调写成内联 transform: translate(x, y)，宽高是内联 width / height。 */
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

/** 世界格 ↔ 画布物理像素的换算基准：平台组热区（7 格宽）给出每源像素多少 CSS 像素，再乘 dpr 得物理像素。 */
interface WorldMap {
  r1: CssRect
  dpr: number
  k: number
}
async function worldMap(page: Page): Promise<WorldMap> {
  const r1 = (await hitRect(page, 'room', 'room-1')) as CssRect | null
  if (r1 === null || r1.width <= 0) throw new Error('找不到平台组的全景热区，无法换算世界坐标')
  const dpr = await page.evaluate(() => window.devicePixelRatio || 1)
  return { r1, dpr, k: r1.width / (ROOM1.width * 16) }
}

/** 某世界格上的画面与一幅 16×16 源像素逐像素比对（每个源像素取它在画布上那一小块的中心）：不相符数、参与比对的像素数、落在画布外的像素数。 */
function matchAt(page: Page, map: WorldMap, cell: Cell, frame: Frame): Promise<{ mismatch: number; compared: number; outside: number }> {
  return page.evaluate(
    ({ selector, map, cell, frame }) => {
      const canvas = document.querySelector(selector) as HTMLCanvasElement
      const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
      const step = map.k * map.dpr
      const originX = map.r1.x * map.dpr + (cell.x * 16 - 6 * 16) * step
      const originY = map.r1.y * map.dpr + cell.y * 16 * step
      let mismatch = 0
      let compared = 0
      let outside = 0
      for (let ty = 0; ty < frame.length; ty += 1) {
        for (let tx = 0; tx < frame[ty]!.length; tx += 1) {
          const want = frame[ty]![tx]!
          if (want === null) continue
          const px = Math.floor(originX + (tx + 0.5) * step)
          const py = Math.floor(originY + (ty + 0.5) * step)
          if (px < 0 || py < 0 || px >= canvas.width || py >= canvas.height) {
            outside += 1
            continue
          }
          const i = (py * canvas.width + px) * 4
          compared += 1
          if (((data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!) !== want) mismatch += 1
        }
      }
      return { mismatch, compared, outside }
    },
    { selector: TOWN_CANVAS, map, cell, frame } as const
  )
}

/** 一块世界格范围（右下不含）里，画面逐像素等于某幅 16×16 源像素的格。 */
function findCells(page: Page, map: WorldMap, range: { x0: number; y0: number; x1: number; y1: number }, frame: Frame): Promise<Cell[]> {
  return page.evaluate(
    ({ selector, map, range, frame }) => {
      const canvas = document.querySelector(selector) as HTMLCanvasElement
      const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
      const step = map.k * map.dpr
      const baseX = map.r1.x * map.dpr - 6 * 16 * step
      const baseY = map.r1.y * map.dpr
      const found: Cell[] = []
      for (let gy = range.y0; gy < range.y1; gy += 1) {
        for (let gx = range.x0; gx < range.x1; gx += 1) {
          let mismatch = 0
          let compared = 0
          for (let ty = 0; ty < frame.length && mismatch === 0; ty += 1) {
            for (let tx = 0; tx < frame[ty]!.length; tx += 1) {
              const want = frame[ty]![tx]!
              if (want === null) continue
              const px = Math.floor(baseX + (gx * 16 + tx + 0.5) * step)
              const py = Math.floor(baseY + (gy * 16 + ty + 0.5) * step)
              if (px < 0 || py < 0 || px >= canvas.width || py >= canvas.height) {
                mismatch += 1
                continue
              }
              const i = (py * canvas.width + px) * 4
              compared += 1
              if (((data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!) !== want) mismatch += 1
            }
          }
          if (mismatch === 0 && compared > 0) found.push({ x: gx, y: gy })
        }
      }
      return found
    },
    { selector: TOWN_CANVAS, map, range, frame } as const
  )
}

/** 一段时间内某个世界格里出现过的不同画面数（每帧取该格 16×16 个源像素的指纹）。 */
function cellVariants(page: Page, map: WorldMap, cell: Cell, ms: number): Promise<number> {
  return page.evaluate(
    ({ selector, map, cell, ms }) =>
      new Promise<number>((resolve) => {
        const canvas = document.querySelector(selector) as HTMLCanvasElement
        const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
        const step = map.k * map.dpr
        const originX = map.r1.x * map.dpr + (cell.x * 16 - 6 * 16) * step
        const originY = map.r1.y * map.dpr + cell.y * 16 * step
        const seen = new Set<number>()
        const startedAt = performance.now()
        const tick = (): void => {
          const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
          let hash = 0x811c9dc5
          for (let ty = 0; ty < 16; ty += 1) {
            for (let tx = 0; tx < 16; tx += 1) {
              const px = Math.floor(originX + (tx + 0.5) * step)
              const py = Math.floor(originY + (ty + 0.5) * step)
              if (px < 0 || py < 0 || px >= canvas.width || py >= canvas.height) continue
              const i = (py * canvas.width + px) * 4
              hash = Math.imul(hash ^ data[i]!, 0x01000193)
              hash = Math.imul(hash ^ data[i + 1]!, 0x01000193)
              hash = Math.imul(hash ^ data[i + 2]!, 0x01000193)
            }
          }
          seen.add(hash >>> 0)
          if (performance.now() - startedAt < ms) requestAnimationFrame(tick)
          else resolve(seen.size)
        }
        requestAnimationFrame(tick)
      }),
    { selector: TOWN_CANVAS, map, cell, ms } as const
  )
}

test.describe('小镇长椅与环境生物（pixel-ambient-actors）', () => {
  test('全景 ①：广场底行两处画着长椅；猫停在第一张长椅右一格、鸟停在树格上，狗与蝴蝶在各自允许范围里——都是 16×16 母版首帧的原色，不伸进邻格', async () => {
    mkdirSync(EVIDENCE_DIR, { recursive: true })
    const page = await townOnline(QUIET_TEAM)
    const map = await worldMap(page)
    const bench = ASSETS.tile('town-bench')
    for (const at of BENCHES) {
      const hit = await matchAt(page, map, at, bench)
      expect(hit.mismatch, `长椅 (${at.x},${at.y}) 逐像素等于 town-bench`).toBe(0)
      expect(hit.compared, `长椅 (${at.x},${at.y}) 参与比对的像素数`).toBeGreaterThan(50)
    }
    // 猫：第一张长椅右一格；鸟：距广场中心最近的树格
    for (const [label, at, frame] of [
      ['猫', CAT, ASSETS.frame('cat', 0)],
      ['鸟', BIRD, ASSETS.frame('bird', 0)]
    ] as const) {
      const hit = await matchAt(page, map, at, frame)
      expect(hit.mismatch, `${label} (${at.x},${at.y}) 逐像素等于母版首帧`).toBe(0)
      expect(hit.compared, `${label} 参与比对的像素数`).toBeGreaterThan(50)
    }
    // 狗与蝴蝶会巡游：各自允许范围里恰好有一格是它的首帧，另一类的范围里没有
    expect((await findCells(page, map, DOG_RANGE, ASSETS.frame('dog', 0))).length, '狗的范围里恰有一格是狗').toBe(1)
    expect((await findCells(page, map, BUTTERFLY_RANGE, ASSETS.frame('butterfly', 0))).length, '蝴蝶的范围里恰有一格是蝴蝶').toBe(1)
    expect((await findCells(page, map, DOG_RANGE, ASSETS.frame('butterfly', 0))).length, '狗的范围里没有蝴蝶').toBe(0)
    // 不伸进邻格：猫左右两格的长椅完整（猫画在长椅之后，伸过去就会盖住长椅像素）；猫上方一格、长椅上方两格是完整的广场地砖；
    // 鸟上方一格是主路、下方一格是纯春季草地（地面哈希 (10×7+10×13) mod 7 等于 4，不是杂草变体；有时钟时草地走季节瓦片 town-grass-spring）
    expect((await matchAt(page, map, { x: CAT.x, y: CAT.y - 1 }, ASSETS.tile('town-plaza'))).mismatch, '猫上方一格是广场地砖').toBe(0)
    for (const at of BENCHES) expect((await matchAt(page, map, { x: at.x, y: at.y - 1 }, ASSETS.tile('town-plaza'))).mismatch, `长椅 (${at.x},${at.y}) 上方一格是广场地砖`).toBe(0)
    expect((await matchAt(page, map, { x: BIRD.x, y: BIRD.y - 1 }, ASSETS.tile('town-path'))).mismatch, '鸟上方一格是主路').toBe(0)
    expect((await matchAt(page, map, { x: BIRD.x, y: BIRD.y + 1 }, ASSETS.tile('town-grass-spring'))).mismatch, '鸟下方一格是草地').toBe(0)
    // 对照：把同一幅猫的帧放到别的格上并不相符（上面的相符不是取样取空了）
    expect((await matchAt(page, map, { x: 0, y: 6 }, ASSETS.frame('cat', 0))).mismatch, '广场左上角不是猫').toBeGreaterThan(0)
    await page.getByTestId('town-canvas').screenshot({ path: join(EVIDENCE_DIR, 'town-ambient-spring-day.png') })
  })

  test('季节 ②：蝴蝶只在春、夏显示——秋、冬里它的允许范围内没有任何一格是蝴蝶；猫、鸟、狗不受季节影响', async () => {
    const page = await townOnline(QUIET_TEAM)
    const map = await worldMap(page)
    for (const [iso, label, shown] of [
      ['2026-04-15T12:00:00', '春', true],
      ['2026-07-15T12:00:00', '夏', true],
      ['2026-10-15T12:00:00', '秋', false],
      ['2026-01-15T12:00:00', '冬', false]
    ] as const) {
      await setPixelClock(page, iso)
      await page.waitForTimeout(500) // 拨钟后一拍内重绘
      const butterflies = (await findCells(page, map, BUTTERFLY_RANGE, ASSETS.frame('butterfly', 0))).length
      expect(butterflies, `${label}天蝴蝶${shown ? '可见' : '隐藏'}`).toBe(shown ? 1 : 0)
      expect((await matchAt(page, map, CAT, ASSETS.frame('cat', 0))).mismatch, `${label}天猫照常显示`).toBe(0)
      expect((await matchAt(page, map, BIRD, ASSETS.frame('bird', 0))).mismatch, `${label}天鸟照常显示`).toBe(0)
      expect((await findCells(page, map, DOG_RANGE, ASSETS.frame('dog', 0))).length, `${label}天狗照常显示`).toBe(1)
      await page.getByTestId('town-canvas').screenshot({ path: join(EVIDENCE_DIR, `town-ambient-${label}.png`) })
    }
  })

  test('建筑内部 ③：房间视图不画长椅与环境生物（drawFloor 不引用它们；画面逐字节不受生物影响由 draw-town.test 锁定）；点建筑照常进房、回全景', async () => {
    const source = readFileSync(join(__dirname, '..', 'src', 'renderer', 'pixel', 'draw-floor.ts'), 'utf8')
    expect(source).not.toMatch(/ambient|town-bench/)
    const page = await townOnline(QUIET_TEAM)
    await page.locator('[data-testid="scene-hit-target"][data-hit-kind="room"][data-target-id="room-1"]').click()
    await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
    await expect(page.getByTestId('floor-canvas')).toBeVisible()
    await page.getByTestId('crumb-overview').click()
    await expect(page.getByTestId('town-canvas')).toBeVisible()
  })

  test('交互 ④：环境生物是纯装饰——全景只有两栋建筑的热区、没有生物热区；列表里键盘进入建筑照常可用', async () => {
    const page = await townOnline(QUIET_TEAM)
    // 【适配理由：pixel-town-bulletin-board 起小镇全景多一个公告栏热区、pixel-town-calendar 起再多一个日历牌热区（都画在广场顶行，按空间顺序排在建筑之后），
    //   pixel-town-farm-map 起再多一个农场路牌热区（画在主路行最东格、排在最下一行）；本条断言的是「没有生物热区」——
    //   建筑热区仍是两栋，另加公告栏、日历牌与农场路牌各一个，没有任何生物热区】
    // 【适配理由：pixel-town-development 起广场顶行最左一格再多一个社区告示牌热区（按空间顺序 x 最小，排在两栋建筑之后、公告栏之前）；
    //   本条断言的仍是「没有生物热区」——热区恰六个、没有任何生物类别】
    // 【适配理由：pixel-town-daily-news 起广场顶行倒数第二格再多一个信箱热区（按空间顺序排在公告栏之后、日历牌之前）；
    //   本条断言的仍是「没有生物热区」——热区恰七个、没有任何生物类别】
    await expect(page.locator('[data-testid="scene-hit-target"]')).toHaveCount(7)

    const kinds = await page.locator('[data-testid="scene-hit-target"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-hit-kind') ?? ''))
    expect(kinds).toEqual(['room', 'room', 'project-board', 'bulletin-board', 'mailbox', 'calendar-board', 'farm-sign'])
    await page.locator('[data-testid="room-cell"]', { hasText: '平台组' }).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
    await expect(page.getByTestId('crumb-room')).toContainText('平台组')
  })

  test('静态帧 ⑤：正常动效下猫的两帧母版在轮换；系统减少动态效果后恒为首帧，猫那一格不再变化', async () => {
    const page = await townOnline(TEAM)
    const map = await worldMap(page)
    expect(await cellVariants(page, map, CAT, 700), '正常动效下猫的格出现过不止一种画面').toBeGreaterThanOrEqual(2)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.waitForTimeout(400) // 设置变化即时生效：补画一帧
    expect((await matchAt(page, map, CAT, ASSETS.frame('cat', 0))).mismatch, '减少动态效果下猫是首帧').toBe(0)
    expect(await cellVariants(page, map, CAT, 700), '减少动态效果下猫的格不再变化').toBe(1)
  })
})
