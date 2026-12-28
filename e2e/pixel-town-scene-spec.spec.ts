import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'
import { installPixelDaylightClock } from './pixel-daylight-clock'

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
/** 小甲的家：平台组工位 (8,2)；出门：沿门列 (9,7) 下到主路；全景探针观察段在主路上、到客服组门下之前（小甲进门后被屋顶盖住）。 */
const HOME = { x: 8, y: 2 }
const FIRST_STEP = { x: 9, y: 2 }
const LAST_ROAD_CELL = { x: 14, y: 8 }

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
  const launched = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env: { ...launchEnv(), XDG_CONFIG_HOME: userDataDir }, timeout: 30_000 })
  app = launched
  expect(realpathSync(await launched.evaluate(({ app: a }) => a.getPath('userData')))).toBe(realpathSync(userDataDir))
  const page = await findPage((url) => url === PIXEL_URL)
  // 昼夜与四季（electron-office-daylight）：像素断言前把页面时钟冻结到春季白天并 reload
  await installPixelDaylightClock(page)
  await page.locator('button').first().click()
  const settings = await findPage((url) => url.includes('view=settings'))
  await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
  await settings.locator('#save').click()
  await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online')
  await expect(page.getByTestId('overview')).toBeVisible()
  await expect.poll(() => fake.openFeeds).toBe(1)
  return page
}

/** 回到小镇全景（在建筑内部时点面包屑「小镇」），等镜头过渡（约 250 毫秒）结束。
 *  【适配理由：pixel-town-map 取消楼层视图】原先「点房间格进建筑、再点楼层面包屑回到所在街区的楼层视图」，现在直接看共享的小镇全景。 */
async function showTown(page: Page): Promise<void> {
  if ((await page.getByTestId('floor-view').count()) > 0) await page.getByTestId('crumb-overview').click()
  await expect(page.getByTestId('overview')).toBeVisible()
  await expect(page.getByTestId('town-canvas')).toBeVisible()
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

type FrameWindow = { __frameBaseline?: Uint32Array }

/**
 * 在页面内抓当前画布整帧存为基准帧（`window.__frameBaseline`），作 live 更新前的对照；不把整帧传回 Node。
 * 基准帧留在页面内：整帧约 28 万个数，旧做法（整帧转数组跨进程序列化传回 Node、每次比较再传回页面）单次约 1.2 秒，
 * 4 秒的 `expect.poll` 只够约 3 轮；现在跨进程只回传差异数，一次几毫秒。
 */
async function saveFrameBaseline(page: Page): Promise<void> {
  await page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="town-canvas"], [data-testid="floor-canvas"]') as HTMLCanvasElement
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
    const buf = ctx.getImageData(0, 0, canvas.width, canvas.height).data.buffer.slice(0)
    const pixels = new Uint32Array(buf)
    ;(window as unknown as FrameWindow).__frameBaseline = pixels
  })
}

/**
 * 当前帧与页面内基准帧不同的像素数：持久性比较，不依赖时间窗（diffAfter 只能看一段时间内在不在动，挡不住「此刻静止、稍后才到」的更新）。
 * 比较语义同旧 `diffFrom`（逐像素比较，尺寸不同按全不同计）；只把差异数回传给 Node。
 */
async function diffFromBaseline(page: Page): Promise<number> {
  return page.evaluate(() => {
    const snap = (window as unknown as FrameWindow).__frameBaseline
    if (snap === undefined) throw new Error('基准帧不存在：先调用 saveFrameBaseline')
    const canvas = document.querySelector('[data-testid="town-canvas"], [data-testid="floor-canvas"]') as HTMLCanvasElement
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
    const cur = new Uint32Array(ctx.getImageData(0, 0, canvas.width, canvas.height).data.buffer.slice(0))
    if (cur.length !== snap.length) return cur.length
    let n = 0
    for (let i = 0; i < cur.length; i++) if (cur[i] !== snap[i]) n++
    return n
  })
}

/** 删除页面内的基准帧；每条用例结束前调用，不跨用例残留。 */
async function clearFrameBaseline(page: Page): Promise<void> {
  await page.evaluate(() => {
    delete (window as unknown as FrameWindow).__frameBaseline
  })
}

const isBackground = (p: { r: number; g: number; b: number; a: number } | null): boolean =>
  p === null || (p.a === 255 && Math.abs(p.r - BACKGROUND.r) + Math.abs(p.g - BACKGROUND.g) + Math.abs(p.b - BACKGROUND.b) <= 12)

/** 两次抓帧之间画布发生变化的最小包围盒（画布物理像素）；没有变化时 count 为 0。 */
async function diffAfter(page: Page, waitMs: number): Promise<{ count: number; minX: number; minY: number; maxX: number; maxY: number }> {
  return page.evaluate(async (ms) => {
    const canvas = document.querySelector('[data-testid="town-canvas"], [data-testid="floor-canvas"]') as HTMLCanvasElement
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

/** 连续采样的状态：页面内异步循环把第一次变化记进 first 后置 done 并停止；到超时仍无变化则 first 为 null。 */
type FirstChangeProbe = {
  stop: boolean
  done: boolean
  first: { count: number; minX: number; minY: number; maxX: number; maxY: number } | null
}

/**
 * 在页面内启动连续采样：前一次的后帧直接作下一次的前帧、两次之间不留空隙，捕捉画布的**第一次**变化并停止。
 * `diffAfter` 只能看「一段固定时间内」有无变化，`expect.poll` 两次之间又有空隙，晚到的更新落在空隙里就永远看不到（fix-flaky-test-timing 残余）。
 * 循环本身在页面里持续执行，本函数不等它跑完。
 */
async function startFirstChangeSampler(page: Page, timeoutMs = 5000): Promise<void> {
  await page.evaluate((limit) => {
    const canvas = document.querySelector('[data-testid="town-canvas"], [data-testid="floor-canvas"]') as HTMLCanvasElement
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
    const w = canvas.width
    const h = canvas.height
    const grab = (): Uint32Array => new Uint32Array(ctx.getImageData(0, 0, w, h).data.buffer.slice(0))
    const state: FirstChangeProbe = { stop: false, done: false, first: null }
    ;(window as unknown as { __firstChangeProbe: FirstChangeProbe }).__firstChangeProbe = state
    const startedAt = performance.now()
    let prev = grab()
    const tick = (): void => {
      if (state.stop) return
      const cur = grab()
      let count = 0
      let minX = w
      let minY = h
      let maxX = -1
      let maxY = -1
      for (let y = 0; y < h; y += 1) {
        const row = y * w
        for (let x = 0; x < w; x += 1) {
          if (prev[row + x] !== cur[row + x]) {
            count += 1
            if (x < minX) minX = x
            if (x > maxX) maxX = x
            if (y < minY) minY = y
            if (y > maxY) maxY = y
          }
        }
      }
      if (count > 0) {
        state.first = { count, minX, minY, maxX, maxY }
        state.done = true
        return
      }
      prev = cur
      if (performance.now() - startedAt >= limit) {
        state.done = true
        return
      }
      setTimeout(tick, 20)
    }
    setTimeout(tick, 20)
  }, timeoutMs)
}

/** 读连续采样的结果：done 为 true 时 first 是第一次变化（或超时时的 null）。 */
async function readFirstChange(page: Page): Promise<{ done: boolean; first: FirstChangeProbe['first'] }> {
  return page.evaluate(() => {
    const state = (window as unknown as { __firstChangeProbe: FirstChangeProbe }).__firstChangeProbe
    return state ? { done: state.done, first: state.first } : { done: false, first: null }
  })
}

/** 停止并清理连续采样，不跨用例残留。 */
async function stopFirstChangeSampler(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __firstChangeProbe?: FirstChangeProbe }
    if (w.__firstChangeProbe) w.__firstChangeProbe.stop = true
    delete w.__firstChangeProbe
  })
}

/**
 * 固定场景节拍（lesson testing/e2e-3-340985）：在页面内包装 `window.setTimeout`，只丢弃 delay === 150 的排程，其余原样透传。
 * 150 = `src/renderer/pixel/animation-clock.ts` 的 `BEAT_MS`——渲染层唯一用 150ms 定时器的地方是动画时钟；它的浏览器环境
 * （PixelShell.tsx `browserClockEnv`）每次排程都现读 `window.setTimeout`，所以包装对已创建的时钟同样生效。返回 0 而不是排程：
 * 时钟把「handle !== null」当作有一拍在排队，之后不再续排，场景 tick 就此停住——狗 / 蝴蝶不再每 20 拍尝试走一步、空闲小人不再踱步，
 * 「静止画面」与首次变化采样只由本用例的 live 更新引起。减少动态效果（states-reduced-motion affectsScene=false）本身不阻止这些重绘，
 * 所以要在测量前固定节拍，而不是加长等待。
 * 自检：每截到一个 150ms 排程就给 `window.__droppedBeats` 加一，包装后轮询到计数 ≥ 1 才继续——它证明时钟确实排过下一拍并拿到了返回值 0，
 * 与换格相位无关；`BEAT_MS` 改了、或时钟改用别的定时器时，这里会超时变红并点名原因，不会静默变脆。
 * 用例里 3300ms 的静止检查只是辅助，不能当守卫：生物每 20 拍只是尝试走一步，目标格不合法就原地不动，不冻结时首次重绘约在 5.3 秒。
 * 返回前等 400ms：让包装前已排队的最后一拍（≤150ms）落地，不混进后面的静止检查。
 */
async function freezeSceneBeat(page: Page): Promise<void> {
  await page.evaluate(() => {
    const realSetTimeout = window.setTimeout.bind(window) as (handler: TimerHandler, timeout?: number, ...args: unknown[]) => number
    const probe = window as unknown as { __droppedBeats?: number }
    window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
      if (timeout === 150) {
        probe.__droppedBeats = (probe.__droppedBeats ?? 0) + 1
        return 0
      }
      return realSetTimeout(handler, timeout, ...args)
    }) as typeof window.setTimeout
  })
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __droppedBeats?: number }).__droppedBeats ?? 0), { timeout: 4000, message: '应截到动画时钟的下一拍（没截到说明 BEAT_MS 或时钟接线变了）' })
    .toBeGreaterThanOrEqual(1)
  await page.waitForTimeout(400)
}

interface Cell {
  x: number
  y: number
}

/**
 * 走动探针：记下当前画面为基线，之后每帧与基线做差——差集就是走动小人的「帧加头顶图标」，由它的水平中心与底边解出所在格，
 * 按顺序记下出现过的格（同一格只记一次）。
 * 【适配理由：楼层视图取消，探针改看小镇全景】全景是一张全镇地图，别处还会有别的变化（广场里坐着的小丙、有人工作时建筑的亮窗），
 * 所以只在「观察窗口」里做差：主路行上一段（世界源像素矩形），并遮掉建筑窗行那一带（世界 y 在 maskY0..maskY1 之间的行）——
 * 小人走在主路行（y 等于 8）上时脚底在 144、帧占 96..144、头顶图标在 80..96：观察窗口从 96 起、遮掉窗行（96..112），
 *   只看身体下半与脚底（112..144）——头顶图标比身体宽，只看到图标会把格解错；由脚底与身体中心解格不受影响。
 */
async function startWalkProbe(page: Page, r1: CssRect, dpr: number, region: { x0: number; y0: number; x1: number; y1: number }, maskY0: number, maskY1: number): Promise<void> {
  await page.evaluate(
    ([rect, ratio, roomX, roomCells, win, my0, my1]) => {
      const canvas = document.querySelector('[data-testid="town-canvas"], [data-testid="floor-canvas"]') as HTMLCanvasElement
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
      // 观察窗口与遮罩行（画布物理像素，预先取整）
      const pxOfX = (wx: number): number => Math.round((rect.x + (wx - roomX * 16) * k) * ratio)
      const pxOfY = (wy: number): number => Math.round((rect.y + wy * k) * ratio)
      const x0 = Math.max(0, pxOfX(win.x0))
      const x1 = Math.min(w, pxOfX(win.x1))
      const y0 = Math.max(0, pxOfY(win.y0))
      const y1 = Math.min(h, pxOfY(win.y1))
      const m0 = pxOfY(my0)
      const m1 = pxOfY(my1)
      const tick = (): void => {
        if (state.stop) return
        state.frames += 1
        const current = document.querySelector('[data-testid="town-canvas"], [data-testid="floor-canvas"]') as HTMLCanvasElement | null
        if (current === null || current.width !== w || current.height !== h) {
          requestAnimationFrame(tick)
          return
        }
        const data = new Uint32Array(ctx.getImageData(0, 0, w, h).data.buffer.slice(0)) as Uint32Array
        let minX = w
        let minY = h
        let maxX = -1
        let maxY = -1
        for (let y = y0; y < y1; y += 1) {
          if (y >= m0 && y < m1) continue // 建筑窗行那一带：亮窗的变化不算走动
          const row = y * w
          for (let x = x0; x < x1; x += 1) {
            if (data[row + x] !== base[row + x]) {
              if (x < minX) minX = x
              if (x > maxX) maxX = x
              if (y < minY) minY = y
              if (y > maxY) maxY = y
            }
          }
        }
        if (maxX >= 0) {
          // 小人快走出观察窗右缘时，窗里只剩帧左侧的一两列，脚底已经不在窗内：由包络底边解出的行会偏上，
          // 把 (14,8) 之后的残条误解成相邻行（偶发的幻影 (14,6)）。包络宽度小于 4 源像素的帧不做采样：
          // 这一格此前已由包络完整的帧记下，窄条只出现在人正出窗（或刚入窗、随后包络变宽）的时候。
          if (toWorldX(maxX + 1) - toWorldX(minX) < 4) {
            requestAnimationFrame(tick)
            return
          }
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
    [r1, dpr, ROOM1.x, ROOM1.width, region, maskY0, maskY1] as const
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
  // 【适配理由：pixel-town-map 取消楼层视图，共享的小镇地图改为默认的小镇全景】
  test('小镇全景画出广场、沿主路向右排开的两个街区的建筑与招牌；有人工作时建筑亮窗（室内的小人被屋顶盖住、不画）；列表仍可用键盘进入建筑', async () => {
    const page = await shellOnline(TOWN_TEAM)
    await expect(page.getByTestId('town-canvas')).toBeVisible()
    // DOM 建筑列表：两个群各一格；聚焦「客服组」按 Enter 进入建筑内部（键盘可达）
    await expect(page.getByTestId('room-cell')).toHaveCount(2)
    await page.locator('[data-testid="room-cell"]', { hasText: '客服组' }).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
    await expect(page.getByTestId('crumb-room')).toContainText('客服组')
    // 回到小镇全景：共享的小镇地图上，两个街区的建筑都有热区与招牌
    await showTown(page)
    const roomIds = await page.locator('[data-testid="scene-hit-target"][data-hit-kind="room"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-target-id')).sort())
    expect(roomIds).toEqual(['room-1', 'room-2'])
    await expect(page.locator('[data-testid="town-sign"]')).toHaveCount(2)
    await expect(page.locator('[data-testid="town-sign"][data-room-id="room-1"]')).toContainText('平台组')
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
    // 全景里街上的小人才画：小丙坐在广场的开放工位上；小甲在平台组工位 (8,2) 上，被屋顶盖住——他在建筑里的活动迹象由亮窗表达。
    // 有人工作的建筑亮窗：把小甲改成工作中后只有窗行变化——变化区域落在平台组包围盒的窗行（立面行 y=7 的上一行 y=6，门列 9 及其 ±2 列）里
    // 【适配理由：场景 tick 每 150ms 加一拍，狗 / 蝴蝶每 20 拍（约 3 秒）换格、空闲小人按段踱步，减少动态效果不阻止这些重绘
    //   （states-reduced-motion affectsScene=false，属产品设计）。测量前用 freezeSceneBeat 固定场景节拍，让静止与首次变化只由本用例的
    //   live 更新引起（lesson e2e-3-340985）；夹具照旧让广场上的小丙处于工作中（不空闲）】
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await freezeSceneBeat(page)
    // live 更新经 feed 推送异步落地，晚到量不定：先等画面静止（节拍已冻结），再做 3300ms 的辅助静止检查（跨过 20 拍 ≈ 3 秒的换格周期；
    // 真正的守卫是 freezeSceneBeat 里的截拍计数轮询），然后抓基准帧、推 live，等「当前帧 ≠ 基准帧」确认更新已落地（持久性比较，不靠时间窗猜），等它静止后才量 400ms
    await expect
      .poll(async () => (await diffAfter(page, 200)).count, { timeout: 4000, message: '场景节拍冻结后画面应静止' })
      .toBe(0)
    expect((await diffAfter(page, 3300)).count, '冻结后跨过环境生物换格周期（约 3 秒）画面仍不变').toBe(0)
    // 基准帧留在页面内（saveFrameBaseline），跨进程只回传差异数：轮询一次只要几毫秒，4 秒上限内能轮询更多次
    await saveFrameBaseline(page)
    fake.setLive(work({ bots: { 'bot-free': {} } }))
    await expect
      .poll(async () => diffFromBaseline(page), { timeout: 4000, message: 'live 更新应落地（当前帧与更新前基准帧不同）' })
      .toBeGreaterThan(0)
    await expect
      .poll(async () => (await diffAfter(page, 200)).count, { timeout: 4000, message: '减少动态效果下画面应在 live 更新落地后静止' })
      .toBe(0)
    expect((await diffAfter(page, 400)).count, '减少动态效果下静止画面不再变化').toBe(0)
    // 【适配理由：live 载荷照旧同时带上小丙（保持与原用例同一份更新）；节拍已冻结，这里不会再有踱步混进「只有窗行变化」的比对】
    await startFirstChangeSampler(page)
    fake.setLive(work({ bots: { 'bot-a': {}, 'bot-free': {} } }))
    await expect
      .poll(async () => (await readFirstChange(page)).first !== null, { timeout: 4000, message: '亮窗变化应被连续采样捕捉到' })
      .toBe(true)
    const change = (await readFirstChange(page)).first!
    const top = m.toWorldY(change.minY)
    const bottom = m.toWorldY(change.maxY + 1)
    const left = m.toWorldX(change.minX)
    const right = m.toWorldX(change.maxX + 1)
    const where = `变化框：minX=${change.minX} maxX=${change.maxX} minY=${change.minY} maxY=${change.maxY}（画布物理像素，共 ${change.count} 像素）`
    expect(top, `变化区域（亮起的窗）在窗行里；${where}`).toBeGreaterThanOrEqual(6 * 16 - 1)
    expect(bottom, `变化区域（亮起的窗）在窗行里；${where}`).toBeLessThanOrEqual(7 * 16 + 1)
    expect(left, `变化区域在门列及其左侧的窗；${where}`).toBeGreaterThanOrEqual((9 - 2) * 16 - 1)
    expect(right, `变化区域在门列及其右侧的窗；${where}`).toBeLessThanOrEqual((9 + 2 + 1) * 16 + 1)
    await stopFirstChangeSampler(page)
    await clearFrameBaseline(page)
  })

  test('跨街区委派：小人沿主路逐格走到另一街区的建筑，出门第一格落在主路上、相邻两拍只差一格；到达后可进入建筑并返回小镇全景', async () => {
    const page = await shellOnline(TOWN_TEAM)
    // 委派前：小甲坐在研发街区平台组的工位上（建筑内部看得到）
    await page.locator('[data-testid="room-cell"]', { hasText: '平台组' }).click()
    await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
    await expect(page.locator('[data-testid="scene-hit-target"][data-hit-kind="bot"][data-target-id="bot-a"]')).toBeVisible()
    // 回到小镇全景观察走动：全景只画街上的小人，建筑里的小人被屋顶盖住；探针只看主路行上、平台组门列到客服组门下之间的一段
    await showTown(page)
    const r1 = (await hitRect(page, 'room', 'room-1')) as CssRect
    const dpr = await page.evaluate(() => window.devicePixelRatio || 1)
    // 【适配理由：electron-office-ambient-actors 起第二街区停着一只蝴蝶（锚点是距街区锚点最近的草地格 (13,7)，第 60 拍起上移到 (13,6)），
    //   原地两帧轮换、每拍都产生「与基准不同」的像素，正好落在观察窗的 y 等于 7 那一行里，会被并进小人的包络、把格解偏；
    //   遮罩行从「窗行一带（y 6..7）」再往下扩到立面行（y 6..8），蝴蝶的两处停位都被遮掉。行仍由包络底边解出，
    //   小人走在主路行时脚底在 144、不受影响；观察窗、阈值与下面的断言原样保留】
    await startWalkProbe(page, r1, dpr, { x0: FIRST_STEP.x * 16 - 8, y0: 8 * 16 - 32, x1: (LAST_ROAD_CELL.x + 1) * 16, y1: 9 * 16 }, 6 * 16, 8 * 16)
    // 小甲收到指向另一街区「客服组」的委派：floorId 在开始走动的这一拍就指向运营街区，位置从当前格沿道路接续
    fake.setLive(work({ activeRooms: ['room-2'], delegations: { 'room-2': [{ botId: 'bot-a', id: 'delegation-cross-block', status: 'running', startedAt: 300 }] } }))
    // 路程二十多拍、每拍 150 毫秒；等它走过观察段（段尾格首次出现后再观察 3500 毫秒：确认之后街上不再有新的格，也等他走进客服组）
    await expect
      .poll(
        async () => {
          const { cells, sinceGoal } = await walkState(page, LAST_ROAD_CELL)
          return cells.length >= 6 && sinceGoal > 3500 // 再等他从观察段尽头走进客服组（约 10 拍）
        },
        { timeout: 20000 }
      )
      .toBe(true)
    const { cells } = await page.evaluate(() => {
      const state = (window as unknown as { __walkProbe: { stop: boolean; cells: { x: number; y: number }[] } }).__walkProbe
      state.stop = true
      return { cells: state.cells.map((c) => ({ x: c.x, y: c.y })) }
    })
    // 出门那一拍的小人从门格 (9,7) 往主路插值：脚底还在 7 行里的采样格记成 (9,7)，只保留主路行上的格
    const walked = cells.filter((cell) => cell.x !== FIRST_STEP.x || cell.y !== 7)
    // 节拍边界上有一帧按上一拍已完成的进度画在新格、随后回到旧格重新插值（走动渲染的既有行为，一帧约 16 毫秒），
    // 采样到的格序列里表现为「单个采样回到上一格」；只剔除恰等于上上格的单个采样，其余原样保留——真瞬移仍会暴露。
    const path: Cell[] = []
    for (const cell of walked) {
      const last = path[path.length - 1]
      if (last !== undefined && last.x === cell.x && last.y === cell.y) continue
      const before = path[path.length - 2]
      if (before !== undefined && before.x === cell.x && before.y === cell.y) continue
      path.push(cell)
    }
    console.log(`跨街区委派 采样格 ${cells.length} 个，逐拍路径 ${path.length} 格: ${path.map((c) => `(${c.x},${c.y})`).join(' ')}`)
    cells.length = 0
    cells.push(...path)
    // 出门：从平台组的门 (9,7) 下来，第一个可见的格就是门列上的主路格（脚底落到 8 行底边）
    expect(cells[0]).toEqual({ x: FIRST_STEP.x, y: 8 })
    // 相邻两拍只差一格（四邻接），不瞬移
    for (let index = 1; index < cells.length; index += 1) {
      const step = cells[index - 1]!
      const next = cells[index]!
      expect(Math.abs(step.x - next.x) + Math.abs(step.y - next.y), `${index}: (${step.x},${step.y}) → (${next.x},${next.y})`).toBe(1)
    }
    // 沿道路走、不穿墙：出门后经主路行向东；观察段里每一格都在主路行（y 等于 8）上、平台组门列与客服组门下之间
    for (const cell of cells.slice(1)) {
      expect(cell.y, `(${cell.x},${cell.y}) 在主路行上`).toBe(8)
      expect(cell.x, `(${cell.x},${cell.y}) 在主路上`).toBeGreaterThanOrEqual(FIRST_STEP.x)
      expect(cell.x, `(${cell.x},${cell.y}) 在主路上`).toBeLessThanOrEqual(LAST_ROAD_CELL.x)
    }
    // 走到观察段的尽头：客服组门下；进门后在建筑里、被屋顶盖住（不再出现在街上的格序列里）
    expect(cells[cells.length - 1]).toEqual(LAST_ROAD_CELL)
    // 到达后：从全景点客服组的建筑进入内部，小甲在里面；面包屑能回到小镇全景
    await page.locator('[data-testid="scene-hit-target"][data-hit-kind="room"][data-target-id="room-2"]').click()
    await expect(page.getByTestId('floor-view')).toHaveAttribute('data-level', 'room')
    await expect(page.getByTestId('crumb-room')).toContainText('客服组')
    await expect(page.locator('[data-testid="scene-hit-target"][data-hit-kind="bot"][data-target-id="bot-a"]')).toBeVisible()
    await page.getByTestId('crumb-overview').click()
    await expect(page.getByTestId('overview')).toBeVisible()
  })
})
