import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'
import { installPixelDaylightClock } from './pixel-daylight-clock'

// 农场地图（pixel-town-farm-map，MUST pixel-office-farm-map）：小镇全景东侧主路行最东格的农场路牌热区与总览列表的 open-farm 入口；
// 独立农场视图（不渲染小镇画布与热区、化身不处理方向键 / Enter / 提示条、面包屑「小镇 › 农场」）；每群一垄按建筑顺序、
// 垄头木牌与可见群名标签、作物 / 垄末果树、私聊菜园、空农场说明，不显示计数 / 百分比；点群垄作物打开与建筑内部相同的任务面板并聚焦任务行；
// 私聊菜园作物打开只读私聊任务卡（无正文、无写请求、Esc 焦点回触发作物、「打开私聊」走既有跳转）；English 无未本地化中文；
// 只读宿主下可查看；减少动态效果下进入农场直接出画。全程不调用任何会改动远端状态的端点。
// 夹具：平台组（room-1，sec-alpha）七株覆盖五态与七形态并有一棵开花果树；客服组（room-2，sec-beta）空群；运营组（room-3，sec-beta）一株与一棵结果果树；
// 两个 Bot 的私聊任务覆盖进行中 / 待复核 / 完成 / 取消、带 roomId 的不属于菜园、同 task id 出现在两个 Bot（卡上取输入顺序第一个）。
// 页面时间由 installPixelDaylightClock 定在 2026-04-15T12:00:00（TZ=Asia/Shanghai），任务时间相对它写，期望值按同一时区现算。
const PIXEL_URL = 'app://local/pixel.html'
const EVIDENCE_DIR = '/tmp/dnr-farm-map'
const ZONE = 'Asia/Shanghai'
/** 任务正文里混进的值：农场 DOM 与私聊任务卡都不得出现它。 */
const BODY_SENTINEL = 'SENTINEL-FARM-BODY-5c1e'
/** 会改动远端状态的端点：农场查看、面板与任务卡全程不得出现。 */
const WRITE_ENDPOINTS = ['send', 'steer', 'schedule-create', 'schedule-pause', 'schedule-delete', 'approval-answer', 'session-question-answer', 'secret-set', 'room-todo', 'task-cancel', 'task-note']

const nowMs = Date.parse('2026-04-15T12:00:00+08:00')
const HOUR = 3_600_000
const ago = (hours: number): number => nowMs - hours * HOUR
const pad = (value: number): string => String(value).padStart(2, '0')
/** 应用时区下的「YYYY-MM-DD HH:mm」：与卡片的格式约定一致，期望值按同一时区现算。 */
const localStamp = (ms: number): string => {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms))
  const pick = (type: string): string => parts.find((part) => part.type === type)?.value ?? ''
  return `${pick('year')}-${pick('month')}-${pick('day')} ${pick('hour')}:${pick('minute')}`
}

const bot = (id: string, name: string, sectionId: string, tasks: Record<string, unknown>[] = []): Record<string, unknown> => ({
  id,
  name,
  role: '',
  color: null,
  capabilities: [],
  sessionId: `sess-${id.replace('bot-', '')}`,
  sectionId,
  tasks
})
const room = (id: string, name: string, sectionId: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  name,
  members: [],
  admin: null,
  mode: 'admin',
  sectionId,
  ...extra
})
/** 群任务：七株覆盖 active 三档（幼苗 / 抽枝 / 大株）、review（结穗）、blocked（发黄）、done（成熟，进历史）、cancelled（枯萎，1 小时前更新）。 */
const ROOM1_TASKS: Record<string, unknown> = {
  't-seedling': { id: 't-seedling', status: 'active', startedAt: ago(0.5), goal: '写迁移脚本', summary: BODY_SENTINEL },
  't-sprout': { id: 't-sprout', status: 'active', startedAt: ago(2), goal: '迁移数据库' },
  't-large': { id: 't-large', status: 'active', startedAt: ago(8), goal: '回归验证' },
  't-review': { id: 't-review', status: 'review', startedAt: ago(9), goal: '补验收测试' },
  't-blocked': { id: 't-blocked', status: 'blocked', startedAt: ago(9.5), goal: '等环境权限', reason: BODY_SENTINEL },
  't-done': { id: 't-done', status: 'done', startedAt: ago(20), goal: '上线开关' },
  't-cancel': { id: 't-cancel', status: 'cancelled', startedAt: ago(30), updatedAt: ago(1), goal: '废弃方案' }
}
const farmTeam = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  bots: [
    bot('bot-alice', '小甲', 'sec-alpha', [
      { id: 'p-running', title: '整理周报', status: 'running', startedAt: ago(0.5), updatedAt: ago(0.1), result: BODY_SENTINEL },
      { id: 'p-wait', title: '等复核的私聊', status: 'waiting_approval', startedAt: ago(3), error: BODY_SENTINEL }
    ]),
    bot('bot-bob', '小乙', 'sec-beta', [
      { id: 'p-done', title: '', status: 'completed', summary: BODY_SENTINEL },
      { id: 'p-cancel', title: '已取消的私聊', status: 'stopped', summary: BODY_SENTINEL },
      { id: 'p-room', title: '带 roomId 的不属于菜园', status: 'running', roomId: 'room-1' },
      { id: 'p-running', title: '同 id 的第二个 Bot', status: 'running', startedAt: ago(0.5) }
    ])
  ],
  sections: [
    { id: 'sec-alpha', name: '研发', collapsed: false },
    { id: 'sec-beta', name: '运营', collapsed: false }
  ],
  rooms: [
    room('room-1', '平台组', 'sec-alpha', {
      members: ['bot-alice'],
      admin: 'bot-alice',
      tasks: ROOM1_TASKS,
      goal: {
        title: '发布 v2',
        stages: [
          { id: 's1', title: '设计', status: 'done' },
          { id: 's2', title: '开发', status: 'active' },
          { id: 's3', title: '验收', status: 'pending' }
        ]
      }
    }),
    room('room-2', '客服组', 'sec-beta'),
    room('room-3', '运营组', 'sec-beta', {
      tasks: { 't-weekly': { id: 't-weekly', status: 'active', startedAt: ago(3), goal: '整理周报' } },
      goal: {
        title: '季度复盘',
        stages: [
          { id: 'g1', title: '收集', status: 'done' },
          { id: 'g2', title: '成文', status: 'done' },
          { id: 'g3', title: '评审', status: 'done' },
          { id: 'g4', title: '归档', status: 'pending' }
        ]
      }
    })
  ],
  agents: [],
  ...extra
})
/** English 模式：界面文案是英文，群名与任务目标是数据（夹具里也换成英文名，便于断言无中文）。 */
const englishTeam = (): Record<string, unknown> => {
  const base = farmTeam()
  const rooms = (base['rooms'] as Record<string, unknown>[]).map((entry) => ({ ...entry, name: { 'room-1': 'Platform', 'room-2': 'Support', 'room-3': 'Operations' }[entry['id'] as string] ?? entry['name'] })) as Record<string, unknown>[]
  const bots = (base['bots'] as Record<string, unknown>[]).map((entry) => ({
    ...entry,
    name: { 'bot-alice': 'Alice', 'bot-bob': 'Bob' }[entry['id'] as string] ?? entry['name'],
    tasks: (entry['tasks'] as Record<string, unknown>[]).map((task) => ({ ...task, title: typeof task['title'] === 'string' && task['title'] !== '' ? 'Private task' : task['title'] }))
  })) as Record<string, unknown>[]
  // 群任务的目标也是数据：全部换成英文，这样「整块无中文」才是对界面文案的断言
  return {
    ...base,
    bots,
    rooms: rooms.map((entry) => ({
      ...entry,
      tasks: Object.fromEntries(Object.entries((entry['tasks'] as Record<string, Record<string, unknown>> | undefined) ?? {}).map(([key, task]) => [key, { ...task, goal: `Goal of ${task['id'] ?? key}` }]))
    }))
  }
}

let userDataDir = ''
let fake: FakeDsh
let app: ElectronApplication | null = null
const pageErrors: string[] = []

test.beforeEach(() => {
  mkdirSync(EVIDENCE_DIR, { recursive: true })
  userDataDir = mkdtempSync(join(tmpdir(), 'dsh-anywhere-e2e-farm-'))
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
  env['TZ'] = ZONE // 渲染层的本地时区，期望值按同一时区现算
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
async function townOnline(team: Record<string, unknown>, lang: 'zh' | 'en' = 'zh'): Promise<Page> {
  fake.setTeam(team as unknown as Parameters<FakeDsh['setTeam']>[0])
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

const signHit = (page: Page) => page.locator('[data-testid="scene-hit-target"][data-hit-kind="farm-sign"][data-target-id="farm-sign"]')
const farm = (page: Page) => page.getByTestId('farm-view')
const cropItem = (page: Page, taskId: string) => page.locator(`[data-testid="farm-crop-item"][data-task-id="${taskId}"]`)
const gardenRow = (page: Page, index: number) => page.locator('[data-testid="farm-garden-item"]').nth(index)
/** 此刻焦点所在元素的简述（断言失败时写进消息，便于定位）。 */
const activeDesc = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    if (el === null) return 'null'
    return `${el.dataset.testid ?? el.tagName}${el.dataset.taskId ? `#${el.dataset.taskId}` : ''}`
  })
const card = (page: Page) => page.getByTestId('farm-private-task-card')
const dataIds = (page: Page, testid: string): Promise<string[]> =>
  page.locator(`[data-testid="${testid}"]`).evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.taskId ?? ''))
const roomIds = (page: Page): Promise<string[]> =>
  page.locator('[data-testid="farm-plot"]').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.roomId ?? ''))
const focusedTaskId = (page: Page): Promise<string | null> =>
  page.evaluate(() => ((document.activeElement as HTMLElement | null)?.dataset.taskId ?? null))
const writeCalls = (): unknown[] => fake.apiRequests.filter((r) => WRITE_ENDPOINTS.includes(r.endpoint ?? ''))
/** 农场画布里不同颜色的数量（抽样）：大于底色与草地的少数几色才说明确实画出了农场。 */
async function canvasColours(page: Page): Promise<number> {
  return page.evaluate(() => {
    const canvas = document.querySelector('canvas[data-testid="farm-canvas"]') as HTMLCanvasElement | null
    const ctx = canvas?.getContext('2d') ?? null
    if (canvas === null || ctx === null || canvas.width === 0 || canvas.height === 0) return 0
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    const seen = new Set<number>()
    for (let i = 0; i < data.length; i += 4 * 97) {
      if (data[i + 3] !== 0) seen.add(((data[i] as number) << 16) | ((data[i + 1] as number) << 8) | (data[i + 2] as number))
    }
    return seen.size
  })
}
async function enterFarm(page: Page): Promise<void> {
  await page.getByTestId('open-farm').click()
  await expect(farm(page)).toBeVisible()
  await expect(page.getByTestId('farm-canvas')).toBeVisible()
  // 第一帧已画完的标志：垄头群名标签由重绘回调按镜头写 left（空农场没有作物热区，但每群一块标签一定在）
  await expect(page.getByTestId('farm-plot-sign').first()).toHaveAttribute('style', /left:/, { timeout: 5000 })
  await page.waitForTimeout(450) // 镜头过渡落定（约 250 毫秒，过渡只插值目标矩形，中间帧倍数最小）
}
/** 此刻焦点若在列表里的作物按钮上，返回它的任务 id；否则 null。 */
const focusedCrop = (page: Page): Promise<string | null> =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    return el?.dataset.testid === 'farm-crop-item' ? (el.dataset.taskId ?? '') : null
  })

test.describe('农场地图（pixel-town-farm-map）', () => {
  test('① 小镇全景有路牌热区与 open-farm 入口；进入后只渲染农场，面包屑「小镇 › 农场」，小镇可点回全景', async () => {
    const page = await townOnline(farmTeam())
    await expect(page.getByTestId('open-farm')).toHaveText('进入农场')
    const sign = signHit(page)
    await expect(sign).toHaveAttribute('aria-label', '农场路牌')
    const box = await sign.boundingBox()
    expect(box).not.toBeNull()
    expect((box as { width: number }).width).toBeCloseTo((box as { height: number }).height, 5) // 单格
    // 路牌热区进入农场（键盘激活与点击是同一动作）
    await sign.focus()
    await page.keyboard.press('Enter')
    await expect(farm(page)).toBeVisible()
    await expect(page.locator('main')).toHaveAttribute('data-level', 'farm')
    await expect(page.getByTestId('farm-canvas')).toHaveAttribute('aria-label', '农场')
    await expect(page.getByTestId('town-canvas')).toHaveCount(0)
    await expect(page.getByTestId('block-list')).toHaveCount(0)
    await expect(page.getByTestId('town-signs')).toHaveCount(0)
    await expect(page.locator('[data-testid="scene-hit-target"]')).toHaveCount(0)
    await expect(page.getByTestId('crumb-sep')).toHaveText('›')
    await expect(page.getByTestId('crumb-farm')).toHaveText('农场')
    await expect(page.getByTestId('crumb-farm')).toHaveAttribute('aria-current', 'page')
    await expect(page.getByTestId('crumb-overview')).not.toHaveAttribute('aria-current', 'page')
    // 画布确实画出了农场（不是底色一块）
    expect(await canvasColours(page)).toBeGreaterThan(8)
    // 面包屑「小镇」回全景
    await page.getByTestId('crumb-overview').click()
    await expect(page.getByTestId('overview')).toBeVisible()
    await expect(page.getByTestId('town-canvas')).toBeVisible()
    await expect(farm(page)).toHaveCount(0)
    // DOM 入口按钮同样进入
    await enterFarm(page)
    expect(writeCalls()).toEqual([])
    expect(pageErrors).toEqual([])
  })

  test('② 农场列表按建筑顺序每群一垄：垄头群名标签、七形态与五态、果树、私聊菜园；可读名称含群名 / 状态 / 目标；不显示计数与百分比；截图', async () => {
    const page = await townOnline(farmTeam())
    await enterFarm(page)
    // 农场列表：带可读名称的区域容器
    await expect(page.getByTestId('farm-crop-list')).toBeVisible()
    await expect(page.getByTestId('farm-crop-list')).toHaveAttribute('aria-label', '农场作物')
    expect(await roomIds(page)).toEqual(['room-1', 'room-2', 'room-3'])
    await expect(page.getByTestId('farm-plot-sign')).toHaveText(['平台组', '客服组', '运营组'])
    for (const sign of await page.getByTestId('farm-plot-sign').all()) await expect(sign).toHaveAttribute('style', /left:/)
    // 垄标题：room-1 的目标走到第 2 / 3 阶段（开花）、room-3 到 3 / 4（结果）、空群没有果树
    const headings = await page.locator('[data-testid="farm-plot"] h2').allTextContents()
    expect(headings).toEqual(['平台组的田垄 · 平台组的果树（开花）', '客服组的田垄', '运营组的田垄 · 运营组的果树（结果）'])
    // 作物行：按有效开始时间升序；七形态与五态逐一对上
    const rows = await page.locator('[data-testid="farm-crop-item"]').evaluateAll((els) =>
      els.map((el) => [(el as HTMLElement).dataset.taskId, (el as HTMLElement).dataset.roomId, (el as HTMLElement).dataset.form, (el as HTMLElement).dataset.status, (el as HTMLElement).dataset.species])
    )
    const species = /^(wheat|carrot|tomato|corn|pumpkin|radish)$/
    expect(rows.map((row) => row.slice(0, 4))).toEqual([
      ['t-cancel', 'room-1', 'withered', 'cancelled'],
      ['t-done', 'room-1', 'mature', 'done'],
      ['t-blocked', 'room-1', 'yellowing', 'blocked'],
      ['t-review', 'room-1', 'heading', 'review'],
      ['t-large', 'room-1', 'large', 'active'],
      ['t-sprout', 'room-1', 'sprout', 'active'],
      ['t-seedling', 'room-1', 'seedling', 'active'],
      ['t-weekly', 'room-3', 'sprout', 'active']
    ])
    for (const row of rows) expect(row[4]).toMatch(species)
    await expect(cropItem(page, 't-review')).toHaveAttribute('aria-label', '平台组的结穗作物：补验收测试')
    await expect(cropItem(page, 't-review')).toContainText('平台组')
    await expect(cropItem(page, 't-review')).toContainText('结穗')
    await expect(cropItem(page, 't-review')).toContainText('待复核')
    await expect(cropItem(page, 't-blocked')).toContainText('受阻')
    await expect(cropItem(page, 't-done')).toContainText('已完成')
    await expect(cropItem(page, 't-cancel')).toContainText('枯萎')
    // 私聊菜园：不带 roomId 的任务一行一株（带 roomId 的不属于菜园），按开始时间再按 id 排序
    const garden = await page.locator('[data-testid="farm-garden-item"]').evaluateAll((els) => els.map((el) => [(el as HTMLElement).dataset.taskId, (el as HTMLElement).dataset.status]))
    expect(garden).toEqual([
      ['p-wait', 'active'],
      ['p-running', 'active'],
      ['p-running', 'active'],
      ['p-cancel', 'cancelled'],
      ['p-done', 'done']
    ])
    await expect(page.getByTestId('farm-garden')).toContainText('等复核的私聊')
    await expect(page.getByTestId('farm-garden')).toContainText('已取消的私聊')
    await expect(page.getByTestId('farm-garden')).not.toContainText('带 roomId 的不属于菜园')
    // 每株作物一个热区（群垄 8 株 + 菜园 5 株），已按镜头定位
    await expect(page.locator('[data-testid="farm-crop-hit"]')).toHaveCount(13)
    // 【适配理由：pixel-town-harvest 每垄占两行留走道，三垄农场高 9 格、取景 11 格，1280×720 下适配倍数从 2 降到 1；
    //  断言改为整格正方形且不小于 1 倍（16 源像素 → 16 CSS 像素），「按镜头定位、整数倍」的原意不变】
    // 镜头按适配倍数放大：过渡落定后一格是整数倍的整格正方形（16 源像素 → 至少 16 CSS 像素）
    const hitBox = (await page.locator('[data-testid="farm-crop-hit"][data-task-id="t-review"]').boundingBox()) as { width: number; height: number } | null
    expect(hitBox).not.toBeNull()
    expect((hitBox as { width: number }).width).toBeGreaterThanOrEqual(16)
    expect((hitBox as { width: number }).width % 16).toBe(0)
    expect((hitBox as { width: number }).width).toBeCloseTo((hitBox as { height: number }).height, 5)
    // 农场不显示计数、完成率 / 百分比、数量或产出；任务正文不进 DOM
    const text = (await farm(page).textContent()) ?? ''
    expect(text).not.toMatch(/完成率|\d+\s*%/)
    expect(text).not.toContain(BODY_SENTINEL)
    await expect(page.getByTestId('farm-empty')).toHaveCount(0)
    await page.screenshot({ path: join(EVIDENCE_DIR, 'farm-map.png') })
    expect(writeCalls()).toEqual([])
    expect(pageErrors).toEqual([])
  })

  test('③ 点群垄作物打开与建筑内部相同的任务面板（board 页签、对应任务行获焦：进行中与历史都覆盖）；只读宿主写控件禁用；备注 / 取消走既有端点', async () => {
    const page = await townOnline(farmTeam({ readOnly: true }))
    await enterFarm(page)
    // 进行中的任务行（review 属未完成）
    await cropItem(page, 't-review').click()
    const panel = page.getByTestId('room-objects-panel')
    await expect(panel).toBeVisible()
    await expect(page.getByTestId('tab-board')).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('[data-testid="room-task-row"][data-task-id="t-review"]')).toBeFocused()
    await expect(page.locator('[data-testid="room-task-row"]')).toHaveCount(5)
    await expect(page.locator('[data-testid="room-task-history-row"]')).toHaveCount(2)
    // 只读宿主：任务行里没有可用的写控件（备注 / 取消），页签与关闭仍可用
    await expect(panel.locator('[data-testid="room-task-row"] button:not([disabled]), [data-testid="room-task-history-row"] button:not([disabled])')).toHaveCount(0)
    await expect(page.getByTestId('tab-todos')).toBeEnabled()
    // Escape 关面板，留在农场
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect(farm(page)).toBeVisible()
    // 关闭后焦点回到触发的作物（与建筑内部的任务面板同一行为）
    await expect(cropItem(page, 't-review')).toBeFocused()
    // 历史任务行（done）同样获焦
    await cropItem(page, 't-done').click()
    await expect(panel).toBeVisible()
    await expect(page.locator('[data-testid="room-task-history-row"][data-task-id="t-done"]')).toBeFocused()
    // 另一群的作物打开的是那一群的面板
    await cropItem(page, 't-weekly').click()
    await expect(page.locator('[data-testid="room-task-row"][data-task-id="t-weekly"]')).toBeFocused()
    await expect(page.locator('[data-testid="room-task-row"]')).toHaveCount(1)
    expect(writeCalls()).toEqual([])
    expect(pageErrors).toEqual([])
  })

  test('④ 私聊菜园作物热区与 DOM 行打开只读私聊任务卡：标题 / 状态 / 原始时间 / 所属 Bot；无正文、无写请求；Esc 焦点回触发作物；「打开私聊」进入该 Bot 的聊天', async () => {
    const page = await townOnline(farmTeam())
    await enterFarm(page)
    // 热区触发：updatedAt 缺失显示占位（不回退开始时间，也不伪造 now）
    const trigger = page.locator('[data-testid="farm-crop-hit"][data-task-id="p-wait"]')
    await trigger.click()
    await expect(card(page)).toBeVisible()
    await expect(card(page)).toHaveAttribute('role', 'dialog')
    await expect(page.getByTestId('farm-private-card-title')).toHaveText('等复核的私聊')
    await expect(page.getByTestId('farm-private-card-status')).toHaveText('进行中')
    await expect(page.getByTestId('farm-private-card-started')).toHaveText(localStamp(ago(3)))
    await expect(page.getByTestId('farm-private-card-updated')).toHaveText('时间未知')
    await expect(page.getByTestId('farm-private-card-bot')).toHaveText('小甲')
    const cardText = (await card(page).textContent()) ?? ''
    expect(cardText).not.toContain(BODY_SENTINEL)
    expect(cardText).not.toContain(localStamp(nowMs))
    await page.screenshot({ path: join(EVIDENCE_DIR, 'farm-map-private-task-card.png') })
    // 打开时焦点进卡内；Escape 关闭后焦点回到触发的作物热区
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.closest('[data-testid="farm-private-task-card"]') !== null)).toBe(true)
    await page.keyboard.press('Escape')
    await expect(card(page)).toHaveCount(0)
    await expect(farm(page)).toBeVisible()
    await expect(trigger).toBeFocused()
    // DOM 菜园行同样触发：同 task id 出现在两个 Bot 时取输入顺序第一个；时间按本地时区
    await gardenRow(page, 1).click()
    await expect(card(page)).toBeVisible()
    await expect(page.getByTestId('farm-private-card-title')).toHaveText('整理周报')
    await expect(page.getByTestId('farm-private-card-started')).toHaveText(localStamp(ago(0.5)))
    await expect(page.getByTestId('farm-private-card-updated')).toHaveText(localStamp(ago(0.1)))
    await expect(page.getByTestId('farm-private-card-bot')).toHaveText('小甲')
    // 两个时间字段都缺：占位，且不出现按当前时间伪造的值
    await gardenRow(page, 3).click()
    await expect(page.getByTestId('farm-private-card-title')).toHaveText('已取消的私聊')
    await expect(page.getByTestId('farm-private-card-status')).toHaveText('已取消')
    await expect(page.getByTestId('farm-private-card-started')).toHaveText('时间未知')
    await expect(page.getByTestId('farm-private-card-updated')).toHaveText('时间未知')
    expect(writeCalls()).toEqual([])
    // 「打开私聊」：关闭任务卡与农场，走既有聊天跳转进入该 Bot 的私聊
    await page.getByTestId('farm-private-card-open-chat').click()
    await expect(card(page)).toHaveCount(0)
    await expect(farm(page)).toHaveCount(0)
    await expect(page.locator('main')).toHaveAttribute('data-level', 'room')
    await expect(page.getByTestId('crumb-room')).toHaveText('小乙')
    expect(pageErrors).toEqual([])
  })

  test('⑤ 空农场：没有任何任务与目标时显示说明，每群仍有一块群名标签，没有作物行与作物热区；截图', async () => {
    const empty = farmTeam()
    empty['rooms'] = (empty['rooms'] as Record<string, unknown>[]).map((entry) => Object.fromEntries(Object.entries(entry).filter(([key]) => key !== 'tasks' && key !== 'goal')))
    empty['bots'] = (empty['bots'] as Record<string, unknown>[]).map((entry) => ({ ...entry, tasks: [] }))
    const page = await townOnline(empty)
    await enterFarm(page)
    await expect(page.getByTestId('farm-empty')).toHaveText('Bot 接到任务后这里会长出作物')
    await expect(page.locator('[data-testid="farm-crop-item"]')).toHaveCount(0)
    await expect(page.locator('[data-testid="farm-garden-item"]')).toHaveCount(0)
    await expect(page.locator('[data-testid="farm-crop-hit"]')).toHaveCount(0)
    await expect(page.getByTestId('farm-plot-sign')).toHaveText(['平台组', '客服组', '运营组'])
    // 固定景物照画：画布里不止底色与草地的少数几色
    expect(await canvasColours(page)).toBeGreaterThan(8)
    await page.screenshot({ path: join(EVIDENCE_DIR, 'farm-map-empty.png') })
    expect(writeCalls()).toEqual([])
    expect(pageErrors).toEqual([])
  })

  test('⑥ 键盘走查：Tab 从入口按钮一路走到作物行，Enter 打开该群的任务面板并聚焦到那一行', async () => {
    const page = await townOnline(farmTeam())
    await page.getByTestId('open-farm').focus()
    await page.keyboard.press('Enter')
    await expect(farm(page)).toBeVisible()
    // Tab 从入口按钮出发，落在列表里的第一株作物上
    let reached: string | null = null
    for (let step = 0; step < 80 && reached === null; step++) {
      await page.keyboard.press('Tab')
      reached = await focusedCrop(page)
    }
    expect(reached).toBe('t-cancel')
    const first = reached as string
    // Enter 打开该群的任务面板，焦点落在这一行任务上（按「面板内 + 任务 id + 处于焦点」定位，不与列表里的作物按钮混淆）
    await page.keyboard.press('Enter')
    const panel = page.getByTestId('room-objects-panel')
    await expect(panel).toBeVisible()
    await expect(page.locator(`[data-testid="room-objects-panel"] [data-task-id="${first}"]:focus`)).toHaveCount(1)
    // Escape 关面板：留在农场，焦点回到触发的那一株作物按钮。面板里的任务行与它带同一个 data-task-id，卸载后焦点会短暂停在
    // 已卸载的行上，所以要等的是列表里的作物按钮本身获焦
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect(farm(page)).toBeVisible()
    await expect(cropItem(page, first)).toBeFocused()
    // 继续用 Tab 走完作物列表：每按一次都落在下一株作物上，直到 8 株全部经过（焦点若被拽回已走过的作物，就会凑不齐 8 株）
    const visited = new Set<string>([first])
    // 【适配理由：pixel-town-harvest 可收获的成熟作物旁多一个独立的收获按钮 farm-harvest-btn，Tab 会先落在它上面再到下一株；它不是作物，跳过继续】
    for (let step = 0; step < 60 && visited.size < 8; step++) {
      await page.keyboard.press('Tab')
      const at = await focusedCrop(page)
      if (at === null && (await activeDesc(page)).startsWith('farm-harvest-btn')) continue
      if (at === null) throw new Error(`第 ${step + 1} 次 Tab 后焦点应仍在作物上，此刻在 ${await activeDesc(page)}`)
      visited.add(at)
    }
    expect([...visited].sort()).toEqual(['t-blocked', 't-cancel', 't-done', 't-large', 't-review', 't-seedling', 't-sprout', 't-weekly'])
    // 走出作物列表后落在私聊菜园的第一行
    await page.keyboard.press('Tab')
    await expect(gardenRow(page, 0)).toBeFocused()
    
    expect(writeCalls()).toEqual([])
    expect(pageErrors).toEqual([])
  })

  test('⑦ English：入口、面包屑、列表、群名标签、菜园与私聊任务卡文案都是英文，无未本地化中文（群名与任务目标是数据）', async () => {
    const page = await townOnline(englishTeam(), 'en')
    await expect(page.getByTestId('open-farm')).toHaveText('Open farm')
    await enterFarm(page)
    await expect(page.getByTestId('crumb-farm')).toHaveText('Farm')
    await expect(page.getByTestId('farm-canvas')).toHaveAttribute('aria-label', 'Farm')
    await expect(page.getByTestId('farm-crop-list')).toHaveAttribute('aria-label', 'Farm crops')
    await expect(page.getByTestId('farm-plot-sign')).toHaveText(['Platform', 'Support', 'Operations'])
    await expect(page.getByTestId('farm-garden').locator('h2')).toHaveText('Private garden')
    await expect(page.locator('[data-testid="farm-plot"] h2').first()).toHaveText('Platform plot · Platform fruit tree (Blossom)')
    await expect(cropItem(page, 't-review')).toContainText('Heading')
    await expect(cropItem(page, 't-review')).toContainText('Review')
    await expect(cropItem(page, 't-review')).toContainText('Goal of t-review')
    // 11 个 labelKey：七形态与四档果树的文案都在页面里出现过（本夹具覆盖除「长叶」外的九个，另两个键由 i18n 单测锁定）
    for (const label of ['Seedling', 'Sprout', 'Large', 'Heading', 'Mature', 'Yellowing', 'Withered', 'Blossom', 'Fruiting']) expect(await farm(page).textContent()).toContain(label)
    expect(await farm(page).textContent()).not.toMatch(/[\u4e00-\u9fff]/)
    await gardenRow(page, 4).click()
    await expect(page.getByTestId('farm-private-card-title')).toHaveText('Untitled task')
    await expect(page.getByTestId('farm-private-card-status')).toHaveText('Done')
    await expect(page.getByTestId('farm-private-card-started')).toHaveText('Time unknown')
    await expect(page.getByTestId('farm-private-card-updated')).toHaveText('Time unknown')
    await expect(page.getByTestId('farm-private-card-bot')).toHaveText('Bob')
    expect((await card(page).textContent()) ?? '').not.toMatch(/[\u4e00-\u9fff]/)
    await page.keyboard.press('Escape')
    await page.screenshot({ path: join(EVIDENCE_DIR, 'farm-map-english.png') })
    expect(writeCalls()).toEqual([])
    expect(pageErrors).toEqual([])
  })

  test('⑧ 减少动态效果：进入农场不播镜头过渡，第一帧就出画并定位作物热区', async () => {
    const page = await townOnline(farmTeam())
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.getByTestId('open-farm').click()
    await expect(page.locator('main')).toHaveAttribute('data-level', 'farm')
    await expect(page.locator('[data-testid="farm-crop-hit"][data-task-id="t-review"]')).toHaveAttribute('style', /translate\(/)
    await expect(page.getByTestId('farm-plot-sign').first()).toHaveAttribute('style', /left:/)
    expect(await canvasColours(page)).toBeGreaterThan(8)
    expect(writeCalls()).toEqual([])
    expect(pageErrors).toEqual([])
  })
})
