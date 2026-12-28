import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { PIXEL_FROZEN_CLOCK, installPixelDaylightClock, localEpochMs, pixelClockNow, setPixelClock } from './pixel-daylight-clock'
import { seedPixelMode } from './pixel-mode'

// 昼夜与四季（electron-office-daylight，规格 pixel-office-palette-fixed 的 daylight-and-season / status-icons-legible 场景）：
// 小镇全景按本机时钟的小时分白天 / 傍晚 / 夜晚、按月份分春 / 夏 / 秋 / 冬。用页面假时钟把同一个在线页面依次拨到 12 个固定时刻
//（白天 12 点 / 傍晚 19 点 / 夜晚 23 点 × 春 4 月 15 日 / 夏 7 月 15 日 / 秋 10 月 15 日 / 冬 1 月 15 日，本地时间），断言：
// 画布指纹两两不同；夜晚比傍晚暗、傍晚比白天暗（差异可见）；亮窗三格与广场小人的画面在 12 个时刻逐像素一致（灯光叠加不压暗、
// 不染色亮窗）、小丙头顶空闲状态图标的原色像素数在 12 个时刻完全相同且不为零（status.idle 色没有任何瓦片使用，小人与图标不被压暗或染色）；
// 切换只有「之前」「之后」两个稳定画面、没有过渡帧（直接切档）。12 张小镇画布截图存 /tmp/dnr-day，不写仓库。
// 团队偏好 motion 为 quiet：画面静态（小人不逐帧轮播），指纹才只随档位与季节变化。
const PIXEL_URL = 'app://local/pixel.html'
/** 截图目录（证据，不写仓库）。 */
const EVIDENCE_DIR = '/tmp/dnr-day'
/** 场景外底色（亮度统计时排除）。 */
const BACKGROUND = { r: 6, g: 7, b: 15 }
/** 12 个固定时刻：phase-season-<phase>-<season>。 */
const PHASES = [
  { phase: 'day', hour: 12 },
  { phase: 'dusk', hour: 19 },
  { phase: 'night', hour: 23 }
] as const
const SEASONS = [
  { season: 'spring', date: '04-15' },
  { season: 'summer', date: '07-15' },
  { season: 'autumn', date: '10-15' },
  { season: 'winter', date: '01-15' }
] as const
const MOMENTS = PHASES.flatMap((p) => SEASONS.map((s) => ({ ...p, ...s, iso: `2026-${s.date}T${String(p.hour).padStart(2, '0')}:00:00`, name: `phase-season-${p.phase}-${s.season}` })))

interface Rgb {
  r: number
  g: number
  b: number
}
interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** tokens.json 的原色：亮窗窗格（hair.light）与空闲状态图标（status.idle）——用来确认取样区域里确实有亮窗与图标。 */
function tokenColours(): { litPane: Rgb; idleIcon: Rgb } {
  const tokens = JSON.parse(readFileSync(join(process.cwd(), 'testdata/design/tokens.json'), 'utf8')) as {
    pixel: { character: { hair: Record<string, string>; status: Record<string, string> } }
  }
  const hex = (value: string): Rgb => {
    const n = Number.parseInt(value.slice(1), 16)
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
  }
  return { litPane: hex(tokens.pixel.character.hair.light), idleIcon: hex(tokens.pixel.character.status.idle) }
}
const COLOURS = tokenColours()

/** 一帧画面统计：整幅指纹与非底色像素的平均亮度。 */
interface FrameStats {
  fingerprint: number
  meanBrightness: number
}
/** 一帧 / 一块区域的原色像素数：亮窗窗格（hair.light）与空闲状态图标（status.idle）。 */
interface ZoneStats {
  fingerprint: number
  painted: number
  litPane: number
  idleIcon: number
}

const TOWN_TEAM = {
  bots: [
    { id: 'bot-a', name: '小甲', role: '', color: null, capabilities: [], sessionId: 's-a', sectionId: 'sec-alpha' },
    { id: 'bot-free', name: '小丙', role: '', color: null, capabilities: [], sessionId: 's-c', sectionId: null }
  ],
  sections: [{ id: 'sec-alpha', name: '研发', collapsed: false }],
  rooms: [{ id: 'room-1', name: '平台组', members: ['bot-a'], admin: 'bot-a', mode: 'admin', sectionId: 'sec-alpha' }],
  agents: [],
  prefs: { motion: 'quiet' }
}

let userDataDir: string
let fake: FakeDsh
let app: ElectronApplication | null = null

test.beforeEach(() => {
  userDataDir = mkdtempSync(join(tmpdir(), 'dsh-daylight-ud-'))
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
  env['LANG'] = 'zh_CN.UTF-8'
  env['LC_ALL'] = 'zh_CN.UTF-8'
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

/** 到达在线：经设置页保存带 token 的地址，由主进程换取会话；页面时钟冻结到春季白天。小甲在平台组里工作（亮窗），小丙坐在广场。 */
async function onlineTown(): Promise<Page> {
  fake.setTeam(TOWN_TEAM as unknown as Parameters<FakeDsh['setTeam']>[0])
  const launched = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env: { ...launchEnv(), XDG_CONFIG_HOME: userDataDir }, timeout: 30_000 })
  app = launched
  expect(realpathSync(await launched.evaluate(({ app: a }) => a.getPath('userData')))).toBe(realpathSync(userDataDir))
  const page = await findPage((url) => url === PIXEL_URL)
  page.on('pageerror', (error) => console.log(`PAGEERROR ${error.message}`))
  await installPixelDaylightClock(page, PIXEL_FROZEN_CLOCK)
  fake.setLive({
    work: { activeRooms: [], approvals: [], bots: { 'bot-a': {} }, delegations: {}, paused: [], rooms: {}, steered: {}, turns: {}, waiting: {} }
  })
  await page.locator('button').first().click()
  const settings = await findPage((url) => url.includes('view=settings'))
  await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
  await settings.locator('#save').click()
  await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online', { timeout: 15000 })
  await expect(page.getByTestId('overview')).toBeVisible()
  await expect(page.getByTestId('town-canvas')).toBeVisible()
  await expect(page.getByTestId('scene-hit-target').first()).toBeVisible()
  await expect.poll(() => fake.openFeeds).toBe(1)
  await page.waitForTimeout(500) // 首帧与亮窗落定
  return page
}

/** 热区在画布物理像素里的矩形（热区按镜头对位，换算比 = 画布物理宽 / 画布 CSS 宽）。 */
function hitRect(page: Page, kind: string, id: string): Promise<Rect> {
  return page.evaluate(
    ({ kind, id }) => {
      const hit = document.querySelector(`[data-testid="scene-hit-target"][data-hit-kind="${kind}"][data-target-id="${id}"]`) as HTMLElement | null
      const canvas = document.querySelector('[data-testid="town-canvas"]') as HTMLCanvasElement
      if (hit === null) throw new Error(`没有热区 ${kind}:${id}`)
      const h = hit.getBoundingClientRect()
      const c = canvas.getBoundingClientRect()
      const k = canvas.width / c.width
      return { x: (h.left - c.left) * k, y: (h.top - c.top) * k, width: h.width * k, height: h.height * k }
    },
    { kind, id }
  )
}

/** 读一帧小镇画布：非透明像素的 FNV-1a 指纹与非底色像素的平均亮度；skip（画布物理像素，一块或几块）里的像素不参与。 */
function frameStats(page: Page, skip: Rect | Rect[] | null = null): Promise<FrameStats> {
  return page.evaluate(({ background, skip }) => {
    // 【适配理由：electron-office-ambient-actors】跳过区从一块扩成几块：踱步区与巡游的狗各一块，见 patrolBox
    const skips: Rect[] = skip === null ? [] : Array.isArray(skip) ? skip : [skip]
    const canvas = document.querySelector('[data-testid="town-canvas"]') as HTMLCanvasElement
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    const width = canvas.width
    let hash = 0x811c9dc5
    let sum = 0
    let ground = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue
      if (skips.length > 0) {
        const x = (i >> 2) % width
        const y = Math.floor((i >> 2) / width)
        if (skips.some((box) => x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height)) continue
      }
      hash = Math.imul(hash ^ data[i], 0x01000193)
      hash = Math.imul(hash ^ data[i + 1], 0x01000193)
      hash = Math.imul(hash ^ data[i + 2], 0x01000193)
      if (data[i] === background.r && data[i + 1] === background.g && data[i + 2] === background.b) continue
      ground++
      sum += (data[i] + data[i + 1] + data[i + 2]) / 3
    }
    return { fingerprint: hash >>> 0, meanBrightness: ground === 0 ? 0 : sum / ground }
  }, { background: BACKGROUND, skip })
}

/** 广场上空闲小丙踱步可达的范围（画布物理像素）：小镇全景没有小人热区，而 status.idle 原色没有任何瓦片使用，
 *  全画布只有小丙头顶的空闲图标在用——取这些像素的包围盒，上让 4 格、下让 6 格、左右各让 4 格
 *  （踱步离工位至多 2 格，小人连同头顶图标约 3 格高）。 */
async function strollBox(page: Page): Promise<Rect> {
  const icon = await page.evaluate((idleIcon) => {
    const canvas = document.querySelector('[data-testid="town-canvas"]') as HTMLCanvasElement
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let minX = canvas.width
    let minY = canvas.height
    let maxX = -1
    let maxY = -1
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0 || data[i] !== idleIcon.r || data[i + 1] !== idleIcon.g || data[i + 2] !== idleIcon.b) continue
      const x = (i >> 2) % canvas.width
      const y = Math.floor((i >> 2) / canvas.width)
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
    }
    if (maxX < 0) throw new Error('画布里没有空闲状态图标，找不到小丙')
    return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 }
  }, COLOURS.idleIcon)
  const cell = (await hitRect(page, 'room', 'room-1')).height / 8
  return { x: icon.x - 4 * cell, y: icon.y - 4 * cell, width: icon.width + 8 * cell, height: icon.height + 10 * cell }
}

/** 街区的狗巡游可达的范围（画布物理像素）。
 *  【适配理由：electron-office-ambient-actors】狗停在「第一个街区左侧支路列 × 主路行」——即北侧第一栋建筑包围盒左一列、底边那一行
 *  （规格 ambient-anchors 的 blockAnchor），每 20 tick 按哈希方向走一步、半径 6（ambient-behavior 的 dogRadius）。
 *  猫与鸟原地停留，quiet 下恒取首帧，画面不变；只有狗会换格。取以锚点为中心的 13×13 格外接矩形（比真实可达的菱形大，保守），
 *  由平台组热区左上角（小镇格 (6,0)）换算并裁到画布内。 */
async function patrolBox(page: Page): Promise<Rect> {
  const room = await hitRect(page, 'room', 'room-1')
  const cell = room.height / 8
  const reach = 6
  const size = (2 * reach + 1) * cell
  const box = { x: room.x + (-1 - 6) * cell, y: room.y + (8 - reach) * cell, width: size, height: size }
  return page.evaluate((b) => {
    const canvas = document.querySelector('[data-testid="town-canvas"]') as HTMLCanvasElement
    const x = Math.max(0, Math.floor(b.x))
    const y = Math.max(0, Math.floor(b.y))
    const right = Math.min(canvas.width, Math.ceil(b.x + b.width))
    const bottom = Math.min(canvas.height, Math.ceil(b.y + b.height))
    return { x, y, width: right - x, height: bottom - y }
  }, box)
}

/** 读画布上一块区域（画布物理像素，取整）：指纹、非底色像素数、亮窗窗格与空闲状态图标原色的像素数。 */
function zoneStats(page: Page, zones: Rect[]): Promise<ZoneStats> {
  return page.evaluate(
    ({ zones, background, litPane, idleIcon }) => {
      const canvas = document.querySelector('[data-testid="town-canvas"]') as HTMLCanvasElement
      const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
      let hash = 0x811c9dc5
      let painted = 0
      let lit = 0
      let idle = 0
      const is = (i: number, c: { r: number; g: number; b: number }): boolean => data[i] === c.r && data[i + 1] === c.g && data[i + 2] === c.b
      for (const zone of zones) {
        const x0 = Math.max(0, Math.round(zone.x))
        const y0 = Math.max(0, Math.round(zone.y))
        const x1 = Math.min(canvas.width, Math.round(zone.x + zone.width))
        const y1 = Math.min(canvas.height, Math.round(zone.y + zone.height))
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const i = (y * canvas.width + x) * 4
            if (data[i + 3] === 0) continue
            hash = Math.imul(hash ^ data[i], 0x01000193)
            hash = Math.imul(hash ^ data[i + 1], 0x01000193)
            hash = Math.imul(hash ^ data[i + 2], 0x01000193)
            if (is(i, background)) continue
            painted++
            if (is(i, litPane)) lit++
            if (is(i, idleIcon)) idle++
          }
        }
      }
      return { fingerprint: hash >>> 0, painted, litPane: lit, idleIcon: idle }
    },
    { zones, background: BACKGROUND, ...COLOURS }
  )
}

/** 整幅画布里空闲状态图标原色（status.idle）的像素数：没有任何瓦片用这个色，只有小人与它的状态图标。 */
function idleIconPixels(page: Page): Promise<number> {
  return page.evaluate((idleIcon) => {
    const canvas = document.querySelector('[data-testid="town-canvas"]') as HTMLCanvasElement
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let count = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] !== 0 && data[i] === idleIcon.r && data[i + 1] === idleIcon.g && data[i + 2] === idleIcon.b) count++
    }
    return count
  }, COLOURS.idleIcon)
}

test('phase-season：同一页面拨到 12 个固定时刻，画布指纹两两不同、昼夜亮度递减、亮窗与小人不被压暗、切换无过渡帧', async () => {
  mkdirSync(EVIDENCE_DIR, { recursive: true })
  const page = await onlineTown()
  // 冻结在春季白天：页面时钟确实是设定的时刻
  expect(Math.abs((await pixelClockNow(page)) - localEpochMs(PIXEL_FROZEN_CLOCK))).toBeLessThan(60_000)
  // 取样区域（镜头落定后固定不变）：平台组包围盒 7×8、门在底行正中（第 4 列），窗行是门上方一行、门列与门列 ±2 三格
  const room = await hitRect(page, 'room', 'room-1')
  const cell = room.height / 8
  const windowRow = room.y + 6 * cell
  const litWindows: Rect[] = [1, 3, 5].map((column) => ({ x: room.x + column * cell, y: windowRow, width: cell, height: cell }))
  // 对照区：平台组门前那一行（主路，随时段变色）与主路下面一行（镇外草地，随季节变色）
  const road: Rect = { x: room.x, y: room.y + room.height, width: room.width, height: cell }
  const grass: Rect = { x: room.x, y: room.y + room.height + cell, width: room.width, height: cell }
  expect(cell).toBeGreaterThan(0)
  // 【适配理由：electron-office-idle-stroll 起广场上的空闲小丙会踱步，画布指纹与逐帧录制跳过它踱步可达的那一小块；
  //   本条要验证的是画面只随档位与季节变化、切换没有过渡帧，小丙与它的图标另由 idleIcon 像素数断言，断言原样保留】
  const stroll = await strollBox(page)
  // 【适配理由：electron-office-ambient-actors 起街区里有一只巡游的狗，每 20 tick 换一次格；本条要验证的是画面只随档位与季节变化、
  //   切换没有过渡帧，狗的位置由场景规格决定、与昼夜无关，所以画布指纹与逐帧录制一并跳过狗可达的那一块。
  //   对照区、亮窗、小人与空闲图标的断言走各自的取样函数，不跳过任何区域，断言原样保留】
  const patrol = await patrolBox(page)
  const seen = new Map<string, FrameStats & { windows: ZoneStats; road: ZoneStats; grass: ZoneStats; idleIcon: number }>()
  for (const moment of MOMENTS) {
    const before = await frameStats(page, [stroll, patrol])
    // 第一个时刻就是冻结时刻（春白天）：拨钟不改变档位，画面应当一帧都不变
    const switches = moment.name !== 'phase-season-day-spring'
    // 逐帧记录切换过程中的画面指纹：只允许出现「之前」与「之后」两种稳定画面，没有过渡（crossfade）帧
    const recording = page.evaluate(
      // 【适配理由：electron-office-ambient-actors】skip 同 frameStats：踱步区与巡游的狗各一块
      ({ ms, skip }: { ms: number; skip: Rect | Rect[] | null }) =>
        new Promise<number[]>((resolve) => {
          const skips: Rect[] = skip === null ? [] : Array.isArray(skip) ? skip : [skip]
          const canvas = document.querySelector('[data-testid="town-canvas"]') as HTMLCanvasElement
          const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
          const frames = new Set<number>()
          const startedAt = performance.now()
          const tick = (): void => {
            const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
            let hash = 0x811c9dc5
            for (let i = 0; i < data.length; i += 160) {
              if (skips.length > 0) {
                const x = (i >> 2) % canvas.width
                const y = Math.floor((i >> 2) / canvas.width)
                if (skips.some((box) => x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height)) continue
              }
              hash = Math.imul(hash ^ data[i], 0x01000193)
            }
            frames.add(hash >>> 0)
            if (performance.now() - startedAt < ms) requestAnimationFrame(tick)
            else resolve([...frames])
          }
          requestAnimationFrame(tick)
        }),
      { ms: 900, skip: [stroll, patrol] }
    )
    await setPixelClock(page, moment.iso)
    expect(Math.abs((await pixelClockNow(page)) - localEpochMs(moment.iso))).toBeLessThan(60_000)
    const frames = await recording
    // 拨钟后一拍（150 毫秒）内重绘；等画面落定再取样
    await page.waitForTimeout(450)
    const after = await frameStats(page, [stroll, patrol])
    if (switches) {
      expect(after.fingerprint, `${moment.name} 切换后画面应变化`).not.toBe(before.fingerprint)
      expect(frames.length, `${moment.name} 切换过程中只应有前后两种画面（实际 ${frames.length} 种）`).toBeLessThanOrEqual(2)
    } else {
      expect(after.fingerprint, `${moment.name} 与冻结时刻相同，画面不变`).toBe(before.fingerprint)
      expect(frames, `${moment.name} 画面始终不变（逐帧只有一种画面）`).toHaveLength(1)
    }
    // 落定后再等几拍：画面不再变化（没有过渡或渐变在继续）
    await page.waitForTimeout(400)
    expect((await frameStats(page, [stroll, patrol])).fingerprint, `${moment.name} 落定后画面稳定`).toBe(after.fingerprint)
    const windows = await zoneStats(page, litWindows)
    expect(windows.litPane, `${moment.name} 取样区域里有亮窗`).toBeGreaterThan(0)
    const roadZone = await zoneStats(page, [road])
    expect(roadZone.painted, `${moment.name} 对照区里有地面`).toBeGreaterThan(0)
    const grassZone = await zoneStats(page, [grass])
    expect(grassZone.painted, `${moment.name} 草地对照区里有地面`).toBeGreaterThan(0)
    const idleIcon = await idleIconPixels(page)
    expect(idleIcon, `${moment.name} 画面里有空闲状态图标`).toBeGreaterThan(0)
    seen.set(moment.name, { ...after, windows, road: roadZone, grass: grassZone, idleIcon })
    await page.getByTestId('town-canvas').screenshot({ path: join(EVIDENCE_DIR, `${moment.name}.png`) })
    console.log(`${moment.name} ${moment.iso}: fingerprint=${after.fingerprint} mean=${after.meanBrightness.toFixed(1)} frames=${frames.length} litPane=${windows.litPane} idleIcon=${idleIcon}`)
  }

  // 12 个时刻的画布指纹两两不同
  const names = [...seen.keys()]
  expect(names).toHaveLength(12)
  expect(new Set(names.map((name) => (seen.get(name) as FrameStats).fingerprint)).size).toBe(12)

  // 差异可见：每个季节里 夜晚 比 傍晚 暗、傍晚 比 白天 暗
  //（实测四季白天 → 傍晚降幅 7.5–19.3、傍晚 → 夜晚 29–45；夏季草地底色本身较深，降幅最小，门槛取 5）
  for (const { season } of SEASONS) {
    const at = (phase: string): number => (seen.get(`phase-season-${phase}-${season}`) as FrameStats).meanBrightness
    expect(at('dusk'), `${season} 傍晚比白天暗`).toBeLessThan(at('day') - 5)
    expect(at('night'), `${season} 夜晚比傍晚暗`).toBeLessThan(at('dusk') - 5)
  }

  // 亮窗可辨：亮窗三格在 12 个时刻逐像素一致（灯光叠加不压暗、不染色亮窗）
  expect(new Set(names.map((name) => (seen.get(name) as { windows: ZoneStats }).windows.fingerprint)).size).toBe(1)
  // 状态图标可辨：小丙头顶的空闲状态图标原色像素数在 12 个时刻完全相同（小人与图标用原调色板，不随灯光压暗或染色）
  expect(new Set(names.map((name) => (seen.get(name) as { idleIcon: number }).idleIcon)).size).toBe(1)
  // 对照：亮窗脚下的主路随时段变色、主路下面的草地随季节变色（否则上面的「一致」只是取样取空了）
  const roadOf = (phase: string, season: string): number => (seen.get(`phase-season-${phase}-${season}`) as { road: ZoneStats }).road.fingerprint
  expect(roadOf('day', 'spring')).not.toBe(roadOf('night', 'spring'))
  const grassOf = (phase: string, season: string): number => (seen.get(`phase-season-${phase}-${season}`) as { grass: ZoneStats }).grass.fingerprint
  expect(grassOf('day', 'spring')).not.toBe(grassOf('day', 'winter'))
  expect(grassOf('day', 'spring')).not.toBe(grassOf('day', 'autumn'))
})
