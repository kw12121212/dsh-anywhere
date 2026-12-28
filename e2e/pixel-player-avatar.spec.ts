import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'
import { installPixelDaylightClock } from './pixel-daylight-clock'

// 玩家化身（pixel-office-player-avatar，MUST pixel-office-player-avatar）：默认位置在广场开放区中心格，画布短按沿 A* 路径移动、
// 方向键与 WASD 逐格移动，点击不可走格不动，拖拽只平移镜头；走到村民相邻格出现「对话」提示，Enter 与点该村民热区等价；
// 进门格进入建筑内部、走出门回小镇全景；位置按主机隔离存在本机 userData/pixel-avatar.json，重载后回到原位置与所在建筑；
// 减少动态效果 / quiet 下点击直达；Scene / golden 不变，既有 DOM 列表与 Tab 顺序保留，化身不新增热区；非法记录回退广场中心。
// 夹具布局（与 pixel-ambient-actors 同一份团队）：21×12 格；广场 (0,6) 5×6，中心格 (2,8)；平台组 (6,0) 7×8，内部 (7,1) 5×6，
// 门格 (9,7)，工位 (9,2)（单人房取内部中间一列）；主路行 y 等于 8。位置经 window.dshPixel.getAvatarState() 轮询（只在到达终点 / 进出建筑 / 直达后保存）。
const PIXEL_URL = 'app://local/pixel.html'
const TOWN_CANVAS = '[data-testid="town-canvas"]'
/** 平台组在小镇里的包围盒：世界坐标换算的基准（它的全景热区宽 7 格）。 */
const ROOM1 = { x: 6, y: 0, width: 7, height: 8 }
const SPAWN = { x: 2, y: 8 }
const DOOR = { x: 9, y: 7 }
const SEAT = { x: 9, y: 2 }

interface Cell {
  x: number
  y: number
}
interface Saved {
  cell: Cell
  roomId: string | null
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
/** quiet：化身不播格间位移与走路帧，点击直达终点。 */
const QUIET_TEAM = { ...TEAM, prefs: { motion: 'quiet' } }

let userDataDir: string
let fake: FakeDsh
let app: ElectronApplication | null = null
/** 渲染进程的 pageerror（启动起收集）：页面无错。 */
const pageErrors: string[] = []

test.beforeEach(() => {
  userDataDir = mkdtempSync(join(tmpdir(), 'dsh-anywhere-e2e-avatar-'))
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

function launchEnv(lang: 'zh' | 'en'): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RENDERER_URL') env[key] = value
  }
  env['XDG_CONFIG_HOME'] = userDataDir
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

/** 到达在线并停在小镇全景；像素时钟冻结在春季白天。 */
async function townOnline(team: unknown, lang: 'zh' | 'en' = 'zh'): Promise<Page> {
  fake.setTeam(team as Parameters<FakeDsh['setTeam']>[0])
  const launched = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env: launchEnv(lang), timeout: 30_000 })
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

/** 世界格 ↔ 画布 CSS 像素的换算基准：平台组热区（7 格宽）给出每源像素多少 CSS 像素。 */
async function worldMap(page: Page): Promise<WorldMap> {
  const r1 = await hitRect(page, 'room', 'room-1')
  if (r1 === null || r1.width <= 0) throw new Error('找不到平台组的全景热区，无法换算世界坐标')
  return { r1, k: r1.width / (ROOM1.width * 16) }
}

/** 世界格中心在页面上的坐标（画布在 stage 左上角，热区层与画布同原点）。 */
async function centreOf(page: Page, map: WorldMap, cell: Cell): Promise<{ x: number; y: number }> {
  const box = await page.locator('[data-testid="town-canvas"], [data-testid="floor-canvas"]').boundingBox()
  if (box === null) throw new Error('找不到画布')
  return { x: box.x + map.r1.x + (cell.x - ROOM1.x + 0.5) * 16 * map.k, y: box.y + map.r1.y + (cell.y - ROOM1.y + 0.5) * 16 * map.k }
}

async function clickCell(page: Page, map: WorldMap, cell: Cell): Promise<void> {
  const at = await centreOf(page, map, cell)
  await page.mouse.click(at.x, at.y)
}

/** 轮询本机保存的化身状态（主进程 pixel-avatar.json 经 getAvatarState 读回）。 */
async function savedState(page: Page): Promise<Saved | null> {
  return page.evaluate(() => {
    const api = (window as unknown as { dshPixel: { getAvatarState: () => Promise<Saved | null> } }).dshPixel
    return api.getAvatarState()
  })
}
async function waitSaved(page: Page, cell: Cell, roomId: string | null): Promise<void> {
  await expect.poll(() => savedState(page), { timeout: 5000 }).toEqual({ cell, roomId })
}

/** 画布上某世界格小人帧矩形（32×48，脚底对齐格底边）的像素签名：化身站着 / 离开时签名不同。 */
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

test.describe('玩家化身（pixel-player-avatar）', () => {
  test('出生 ①：未保存状态出生在广场开放区中心格，页面无错；走一步后保存的格与中心格相邻', async () => {
    const page = await townOnline(TEAM)
    const map = await worldMap(page)
    expect(await savedState(page)).toBeNull()
    // 画面在中心格上有化身：往右走一格后中心格的小人帧矩形画面变化，保存的格是中心格右邻
    const before = await frameSignature(page, map, SPAWN)
    await page.keyboard.press('ArrowRight')
    await waitSaved(page, { x: SPAWN.x + 1, y: SPAWN.y }, null)
    await page.waitForTimeout(100)
    const after = await frameSignature(page, map, SPAWN)
    expect(after).not.toBe(before)
    expect(pageErrors).toEqual([])
  })

  test('移动 ②：点击可走格沿 A* 路径移动到该格；方向键与 WASD 逐格移动；点击不可走格不动；拖拽只平移镜头、不改化身位置', async () => {
    const page = await townOnline(TEAM)
    const map = await worldMap(page)
    const target = { x: 4, y: 11 }
    await clickCell(page, map, target)
    await waitSaved(page, target, null)
    // 方向键与 WASD 逐格：每按一次走一格并保存
    await page.keyboard.press('ArrowUp')
    await waitSaved(page, { x: 4, y: 10 }, null)
    await page.keyboard.press('KeyW')
    await waitSaved(page, { x: 4, y: 9 }, null)
    await page.keyboard.press('KeyA')
    await waitSaved(page, { x: 3, y: 9 }, null)
    await page.keyboard.press('ArrowDown')
    await waitSaved(page, { x: 3, y: 10 }, null)
    // 点击不可走格（镇外草地）：不动
    await clickCell(page, map, { x: 0, y: 0 })
    await page.waitForTimeout(500)
    expect(await savedState(page)).toEqual({ cell: { x: 3, y: 10 }, roomId: null })
    // 拖拽：先 Ctrl+滚轮放大六档（整镇适配时平移被钳制），再拖拽平移镜头（建筑热区跟着移动），化身位置不变
    const canvas = page.locator(TOWN_CANVAS)
    const box = (await canvas.boundingBox()) as { x: number; y: number; width: number; height: number }
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.keyboard.down('Control')
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -40) // 每个滚轮事件放大一档
    await page.keyboard.up('Control')
    await page.waitForTimeout(200)
    const zoomed = await worldMap(page)
    expect(zoomed.k).toBeGreaterThan(map.k)
    const r1Before = await hitRect(page, 'room', 'room-1')
    // 从画布中央起手拖拽（放大后中央是道路，没有热区）
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 20, { steps: 6 })
    await page.mouse.up()
    await page.waitForTimeout(200)
    const r1After = await hitRect(page, 'room', 'room-1')
    expect(r1After).not.toEqual(r1Before)
    expect(await savedState(page)).toEqual({ cell: { x: 3, y: 10 }, roomId: null })
    expect(pageErrors).toEqual([])
  })

  test('对话 ③：走进平台组站在小甲旁边出现「对话」提示，Enter 与点该村民热区等价（打开该聊天）；English 下提示为 Talk', async () => {
    const page = await townOnline(TEAM)
    const map = await worldMap(page)
    // 从广场走到门格：先到主路上的门下方，再按方向键进门
    await clickCell(page, map, { x: DOOR.x, y: 8 })
    await waitSaved(page, { x: DOOR.x, y: 8 }, null)
    await page.keyboard.press('ArrowUp')
    await waitSaved(page, DOOR, 'room-1')
    await waitRoomViewSettled(page)
    // 在建筑内部：走到工位正下方一格 (9,3)，与小甲相邻 → 提示
    const roomMap = await worldMapRoom(page)
    await clickCell(page, roomMap, { x: SEAT.x, y: SEAT.y + 1 })
    await waitSaved(page, { x: SEAT.x, y: SEAT.y + 1 }, 'room-1')
    const prompt = page.getByTestId('avatar-prompt')
    await expect(prompt).toHaveText('对话')
    await expect(prompt).toHaveAttribute('aria-hidden', 'true')
    expect(await prompt.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('chat-dialog')).toBeVisible()
    const titleByEnter = await page.locator('.pixel-chat-dialog__title').textContent()
    expect(titleByEnter).toContain('小甲')
    // 等价：回全景再进平台组（化身仍在原格），点小甲热区打开同一个聊天
    await page.getByTestId('crumb-overview').click()
    await page.locator('[data-testid="scene-hit-target"][data-hit-kind="room"][data-target-id="room-1"]').click()
    await expect(page.getByTestId('avatar-prompt')).toHaveText('对话')
    // 对话框默认展开、盖住小人的热区：先收起再点热区（与点热区的既有入口一致）
    await page.getByTestId('chat-dialog-toggle').click()
    await expect(page.getByTestId('chat-dialog')).toBeHidden()
    // 单人房的小人工位在门同列，小人热区与目标条热区上下相叠（既有布局口径，非本变更引入）：
    // 直接对热区按钮派发 click（与键盘 / 读屏激活同一入口），验的是「点村民热区与 Enter 等价」
    await page.locator('[data-testid="scene-hit-target"][data-hit-kind="bot"][data-target-id="bot-a"]').evaluate((el) => (el as HTMLElement).click())
    await expect(page.getByTestId('chat-dialog')).toBeVisible()
    expect(await page.locator('.pixel-chat-dialog__title').textContent()).toBe(titleByEnter)
    expect(await savedState(page)).toEqual({ cell: { x: SEAT.x, y: SEAT.y + 1 }, roomId: 'room-1' })
    expect(pageErrors).toEqual([])
  })

  test('对话 ③ English 模式：提示为 Talk，可见界面文案无中文', async () => {
    const english = await townOnline(TEAM, 'en')
    await clickCell(english, await worldMap(english), { x: DOOR.x, y: 8 })
    await waitSaved(english, { x: DOOR.x, y: 8 }, null)
    await english.keyboard.press('ArrowUp')
    await waitSaved(english, DOOR, 'room-1')
    await waitRoomViewSettled(english)
    const roomMap = await worldMapRoom(english)
    await clickCell(english, roomMap, { x: SEAT.x, y: SEAT.y + 1 })
    await waitSaved(english, { x: SEAT.x, y: SEAT.y + 1 }, 'room-1')
    await expect(english.getByTestId('avatar-prompt')).toHaveText('Talk')
    // 可见界面文案无未本地化中文：团队数据里的名字（Bot 名、分组名、房间名）是数据不翻译，剔除后再查
    const dataNames = ['小甲', '小丙', '研发', '运营', '平台组', '客服组']
    const chinese = await english.evaluate(
      (names) => {
        const text = [...document.querySelectorAll('.pixel-shell button, .pixel-shell h2, .pixel-shell [aria-label], .pixel-shell [title]')]
          .map((el) => `${el.textContent ?? ''} ${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('title') ?? ''}`)
          .join(' ')
        let rest = text
        for (const name of names) rest = rest.split(name).join('')
        return /[\u4e00-\u9fff]+/.exec(rest)?.[0] ?? null
      },
      dataNames
    )
    expect(chinese, '界面文案里有未本地化中文').toBeNull()
    expect(pageErrors).toEqual([])
  })

  test('进出建筑 ④：走进门格进入该建筑内部（面包屑含建筑名），走出门回小镇全景', async () => {
    const page = await townOnline(TEAM)
    const map = await worldMap(page)
    await clickCell(page, map, { x: DOOR.x, y: 8 })
    await waitSaved(page, { x: DOOR.x, y: 8 }, null)
    await page.keyboard.press('ArrowUp')
    await waitSaved(page, DOOR, 'room-1')
    await expect(page.getByTestId('floor-view')).toBeVisible()
    await expect(page.locator('.pixel-shell__crumb').last()).toContainText('平台组')
    // 走出门：从门格往下回到主路 → 小镇全景
    await page.keyboard.press('ArrowDown')
    await waitSaved(page, { x: DOOR.x, y: 8 }, null)
    await expect(page.getByTestId('overview')).toBeVisible()
    await expect(page.getByTestId('town-canvas')).toBeVisible()
    expect(pageErrors).toEqual([])
  })

  test('持久化 ⑤：进建筑后重载页面回到原位置与所在建筑，并直接恢复该建筑内部取景（按主机隔离存本机 userData/pixel-avatar.json）', async () => {
    const page = await townOnline(TEAM)
    const map = await worldMap(page)
    await clickCell(page, map, { x: DOOR.x, y: 8 })
    await waitSaved(page, { x: DOOR.x, y: 8 }, null)
    await page.keyboard.press('ArrowUp')
    await waitSaved(page, DOOR, 'room-1')
    // 从门格再往上走进内部一格，等保存
    await page.keyboard.press('ArrowUp')
    await waitSaved(page, { x: DOOR.x, y: DOOR.y - 1 }, 'room-1')
    const file = join(userDataDir, 'pixel-avatar.json')
    expect(JSON.parse(await (await import('node:fs/promises')).readFile(file, 'utf8'))).toEqual({ [new URL(fake.baseURL).origin]: { cell: { x: DOOR.x, y: DOOR.y - 1 }, roomId: 'room-1' } })
    // 重载：回到在线后化身恢复在建筑内——全景里不画；进平台组后从原格走一格，保存的格与原格相邻
    await page.reload()
    await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online')
    // 重载后团队数据随下一次快照到达（替身推进 revision 推送）
    fake.setTeam(TEAM as never)
    // 重载后直接恢复该建筑内部取景：面包屑含建筑名，化身画在保存的格上（从原格往下一格回到门格）
    await expect(page.getByTestId('floor-view')).toBeVisible()
    await expect(page.getByTestId('crumb-room')).toContainText('平台组')
    await expect(page.getByTestId('floor-canvas')).toBeVisible()
    expect(await savedState(page)).toEqual({ cell: { x: DOOR.x, y: DOOR.y - 1 }, roomId: 'room-1' })
    await page.keyboard.press('KeyS')
    await waitSaved(page, DOOR, 'room-1')
    // 走出门回到全景后，再进平台组：化身仍在门格
    await page.keyboard.press('ArrowDown')
    await waitSaved(page, { x: DOOR.x, y: 8 }, null)
    await expect(page.getByTestId('overview')).toBeVisible()
    expect(pageErrors).toEqual([])
  })

  test('直达 ⑥：quiet 下点击直接出现在目标格并立即保存，不播格间位移与走路动画', async () => {
    const page = await townOnline(QUIET_TEAM)
    const map = await worldMap(page)
    // 广场里的远格：曼哈顿距离 5 步，正常模式至少 750 毫秒
    const far = { x: 4, y: 11 }
    const before = await frameSignature(page, map, SPAWN)
    await clickCell(page, map, far)
    // 直达：远小于 5 步所需的时间就保存到了目标格
    await expect.poll(() => savedState(page), { timeout: 150 }).toEqual({ cell: far, roomId: null })
    await page.waitForTimeout(100)
    const after = await frameSignature(page, map, SPAWN)
    expect(after).not.toBe(before)
    expect(await savedState(page)).toEqual({ cell: far, roomId: null })
    expect(pageErrors).toEqual([])
  })

  test('不变 ⑦：Scene / golden 不变——全景只有两栋建筑的热区（化身不新增热区、不进 Tab 顺序），街区与建筑列表照旧', async () => {
    const page = await townOnline(TEAM)
    const hits = page.locator('[data-testid="scene-hit-target"]')
    // 【适配理由：pixel-town-bulletin-board 起全景多一个公告栏热区、pixel-town-calendar 起再多一个日历牌热区、pixel-town-farm-map 起再多一个农场路牌热区；
    //   本条断言的是「化身不新增热区」——热区只有两栋建筑加公告栏、日历牌与农场路牌，没有化身类别】
    // 【适配理由：pixel-town-development 起广场顶行最左一格再多一个社区告示牌热区；本条断言的仍是「化身不新增热区」——恰六个热区、没有化身类别】
    // 【适配理由：pixel-town-daily-news 起广场顶行倒数第二格再多一个信箱热区；本条断言的仍是「化身不新增热区」——恰七个热区、没有化身类别】
    await expect(hits).toHaveCount(7)
    expect(await hits.evaluateAll((els) => els.map((el) => el.getAttribute('data-hit-kind') ?? '').sort())).toEqual(['bulletin-board', 'calendar-board', 'farm-sign', 'mailbox', 'project-board', 'room', 'room'])
    await expect(page.locator('[data-testid="avatar-prompt"]')).toHaveCount(0)
    // 化身站在广场中心时不与任何村民相邻（开放区小人在自己的工位上）
    await expect(page.locator('[data-testid="room-cell"]')).toHaveCount(2)
    // Tab 顺序：第一个 Tab 落到顶栏第一个按钮，不落到任何化身元素
    await page.keyboard.press('Tab')
    const active = await page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? document.activeElement?.className)
    expect(String(active)).not.toContain('avatar')
    expect(pageErrors).toEqual([])
  })

  test('回退 ⑧：本机记录非法（格越界）时回退广场中心：走一步后保存的格与中心格相邻', async () => {
    // 预置一份非法记录：格越界（999,999）
    writeFileSync(join(userDataDir, 'pixel-avatar.json'), JSON.stringify({ [new URL(fake.baseURL).origin]: { cell: { x: 999, y: 999 }, roomId: null } }), { mode: 0o600 })
    const page = await townOnline(TEAM)
    await page.keyboard.press('ArrowRight')
    await waitSaved(page, { x: SPAWN.x + 1, y: SPAWN.y }, null)
    expect(pageErrors).toEqual([])
  })
})

/**
 * 进入建筑后等房间镜头落定：进房有 250ms 镜头过渡（PixelShell 的 CAMERA_TRANSITION_MS），期间热区 transform 每帧更新；
 * 过渡中读白板热区换算坐标再点击会落错格，化身走不到工位旁、avatar-prompt 不出现（对话 ③ English 用例偶发失败的根因）。
 * 落定判据：白板热区矩形连续两次采样完全一致。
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

/** 建筑内部的换算基准：平台组在房间视图里的热区（房间视图不画建筑热区，改用白板热区所在的内部左上角换算）。 */
async function worldMapRoom(page: Page): Promise<WorldMap> {
  // 房间视图推近到平台组包围盒并向上留 32 源像素：白板热区在内部左上角 (7,1)
  const board = await hitRect(page, 'whiteboard', 'whiteboard')
  if (board === null || board.width <= 0) throw new Error('找不到白板热区，无法换算房间视图的世界坐标')
  // 白板热区占 (7,1) 一格：每格 16 源像素
  const k = board.width / 16
  return { r1: { x: board.x - (7 - ROOM1.x) * 16 * k, y: board.y - (1 - ROOM1.y) * 16 * k, width: 7 * 16 * k, height: 8 * 16 * k }, k }
}
