import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'
import { installPixelDaylightClock } from './pixel-daylight-clock'

// 小镇日历（pixel-town-calendar，MUST pixel-office-town-calendar）：广场开放区顶行最右一格的日历牌、可聚焦热区与化身相邻提示；
// 日历浮层只读既有 schedules {}（按 available:false / bot/not-found 降级），月视图以任务 scheduledAt 的本地日期标记有日程日，
// 日视图列出当天日程；点日程关日历并跳到既有设置面板「集成与用量 → 定时日程」的目标行；prompt 永不出现；不调用任何写端点。
// 夹具：平台组（room-1）的小甲 bot-alice、客服组（room-2）的小乙 bot-bob；fake 的 schedules 切到「完整任务」模式。
// 广场 5 格宽（x 0..4、y 6..11）：公告栏在 (1,6)、(2,6)，日历牌在 (4,6)；化身出生在广场中心 (2,8)，相邻格取日历牌正下方 (4,7)
//（(3,6) 下方的 (3,7) 同时挨着公告栏右半与日历牌，按空间顺序会提示公告栏，不走那格）。
// 应用时区经 TZ 固定为 Asia/Shanghai：期望的本地日期与时刻都在测试里按同一时区现算，不写死日期。
const PIXEL_URL = 'app://local/pixel.html'
const EVIDENCE_DIR = '/tmp/dnr-town-calendar'
const ZONE = 'Asia/Shanghai'
const ROOM1 = { x: 6, y: 0, width: 7, height: 8 }
const SPAWN = { x: 2, y: 8 }
const BESIDE = { x: 4, y: 7 }
const CALENDAR = { x: 4, y: 6 }
/** 日程 prompt 里混进的值：日历的 DOM、页面文本都不得出现它。 */
const PROMPT_SENTINEL = 'SENTINEL-CALENDAR-PROMPT-7f3a'
/** 会改动远端状态的端点：日历查看与跳转全程不得出现。 */
const WRITE_ENDPOINTS = ['send', 'steer', 'schedule-create', 'schedule-pause', 'schedule-delete', 'approval-answer', 'session-question-answer', 'secret-set']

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
interface Task {
  id: string
  title: string
  scheduledAt: string
}

let userDataDir = ''
let fake: FakeDsh
let app: ElectronApplication | null = null
const pageErrors: string[] = []

const localParts = (ms: number): { year: number; month: number; day: number; hour: string; minute: string; dateKey: string } => {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms))
  const pick = (type: string): string => parts.find((part) => part.type === type)?.value ?? ''
  const pad = (value: string): string => value.padStart(2, '0')
  return { year: Number(pick('year')), month: Number(pick('month')), day: Number(pick('day')), hour: pick('hour'), minute: pick('minute'), dateKey: `${pick('year')}-${pad(pick('month'))}-${pad(pick('day'))}` }
}
const zhDate = (ms: number): string => {
  const at = localParts(ms)
  return `${at.month}月${at.day}日`
}

/** 完整任务夹具：相对页面时钟排期，日期落在「今天 / 三天后」两个日子上；含 Bot 任务、群任务、同时带 botId 与 roomId、暂停、已结束、日期无效。
 * 页面时间由 installPixelDaylightClock 定在 2026-04-15T12:00:00（按 TZ=Asia/Shanghai 解释），期望值都按它现算。 */
const nowMs = Date.parse('2026-04-15T12:00:00+08:00')
const at = (offsetMinutes: number): string => new Date(nowMs + offsetMinutes * 60_000).toISOString()
const baseTask = { kind: 'daily', time: '09:00:00', timeZone: null, weekdays: [], expression: null, everySeconds: null, status: 'active', state: 'scheduled', sessionId: 'sess-x', botId: null, roomId: null }
const TASKS: Record<string, unknown>[] = [
  { ...baseTask, id: 'cal-bot', title: '晨报', prompt: PROMPT_SENTINEL, botId: 'bot-alice', scheduledAt: at(-90) },
  { ...baseTask, id: 'cal-both', title: '群里的 Bot 任务', prompt: PROMPT_SENTINEL, botId: 'bot-bob', roomId: 'room-2', scheduledAt: at(90) },
  { ...baseTask, id: 'cal-room', title: '群任务', prompt: PROMPT_SENTINEL, roomId: 'room-2', scheduledAt: at(90) },
  { ...baseTask, id: 'cal-ghost', title: '归属不在团队', prompt: PROMPT_SENTINEL, botId: 'bot-ghost', scheduledAt: at(90) },
  { ...baseTask, id: 'cal-later', title: '三天后', prompt: PROMPT_SENTINEL, botId: 'bot-alice', scheduledAt: at(3 * 24 * 60) },
  { ...baseTask, id: 'cal-paused', title: '暂停的', prompt: PROMPT_SENTINEL, status: 'paused', state: 'paused', botId: 'bot-bob', scheduledAt: at(90) },
  { ...baseTask, id: 'cal-ended', title: '已结束', prompt: PROMPT_SENTINEL, status: 'ended', state: 'finished', scheduledAt: at(90) },
  { ...baseTask, id: 'cal-invalid', title: '日期无效', prompt: PROMPT_SENTINEL, scheduledAt: 'not-a-date' }
]
const taskOf = (id: string): Task => TASKS.find((task) => task['id'] === id) as unknown as Task
/** 日历可见的集合（status 为 active / paused 且 scheduledAt 可解析），按夹具手算。 */
const VISIBLE = ['cal-bot', 'cal-both', 'cal-room', 'cal-ghost', 'cal-later', 'cal-paused']

const bot = (id: string, name: string, sectionId: string): Record<string, unknown> => ({ id, name, role: '', color: null, capabilities: [], sessionId: `sess-${id.replace('bot-', '')}`, sectionId })
const teamWith = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  bots: [bot('bot-alice', '小甲', 'sec-alpha'), bot('bot-bob', '小乙', 'sec-beta')],
  sections: [
    { id: 'sec-alpha', name: '研发', collapsed: false },
    { id: 'sec-beta', name: '运营', collapsed: false }
  ],
  rooms: [
    { id: 'room-1', name: '平台组', members: ['bot-alice'], admin: 'bot-alice', mode: 'admin', sectionId: 'sec-alpha' },
    { id: 'room-2', name: '客服组', members: ['bot-bob'], admin: 'bot-bob', mode: 'admin', sectionId: 'sec-beta' }
  ],
  agents: [],
  ...extra
})
const ENGLISH_NAMES: Record<string, unknown> = {
  bots: [bot('bot-alice', 'Alice', 'sec-alpha'), bot('bot-bob', 'Bob', 'sec-beta')],
  sections: [
    { id: 'sec-alpha', name: 'Engineering', collapsed: false },
    { id: 'sec-beta', name: 'Operations', collapsed: false }
  ],
  rooms: [
    { id: 'room-1', name: 'Platform', members: ['bot-alice'], admin: 'bot-alice', mode: 'admin', sectionId: 'sec-alpha' },
    { id: 'room-2', name: 'Support', members: ['bot-bob'], admin: 'bot-bob', mode: 'admin', sectionId: 'sec-beta' }
  ]
}

test.beforeEach(() => {
  mkdirSync(EVIDENCE_DIR, { recursive: true })
  userDataDir = mkdtempSync(join(tmpdir(), 'dsh-anywhere-e2e-calendar-'))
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
  env['TZ'] = ZONE // 渲染层的本地时区（Intl 取自 TZ），期望值按同一时区现算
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

async function savedState(page: Page): Promise<Saved | null> {
  return page.evaluate(() => {
    const api = (window as unknown as { dshPixel: { getAvatarState: () => Promise<Saved | null> } }).dshPixel
    return api.getAvatarState()
  })
}
async function waitSaved(page: Page, cell: Cell, roomId: string | null): Promise<void> {
  await expect.poll(() => savedState(page), { timeout: 8000 }).toEqual({ cell, roomId })
}

const boardHit = (page: Page) => page.locator('[data-testid="scene-hit-target"][data-hit-kind="calendar-board"]')
async function openCalendar(page: Page): Promise<void> {
  await boardHit(page).click()
  await expect(page.getByTestId('calendar-panel')).toBeVisible()
}
const markedDates = (page: Page): Promise<string[]> =>
  page.locator('[data-testid="calendar-day"][data-has-schedules="true"]').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.date ?? '').sort())
const listIds = (page: Page): Promise<string[]> =>
  page.locator('[data-testid="calendar-schedule"]').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.scheduleId ?? ''))
/** 把日历切到目标日期所在月并选中那一天（任务可能落在下个月，例如月末的三天后）。 */
async function showDate(page: Page, dateKey: string): Promise<void> {
  const [year, month] = dateKey.split('-').map(Number) as [number, number]
  const enMonths = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
  for (let guard = 0; guard < 4; guard++) {
    const label = (await page.getByTestId('calendar-month-label').textContent()) ?? ''
    const zh = /^(\d+)年(\d+)月$/.exec(label)
    const en = /^([A-Za-z]+) (\d+)$/.exec(label)
    const current = zh !== null ? { year: Number(zh[1]), month: Number(zh[2]) } : en !== null ? { year: Number(en[2]), month: enMonths.indexOf(en[1]!) + 1 } : null
    if (current === null) throw new Error(`看不懂月份标签：${label}`)
    const delta = (year - current.year) * 12 + (month - current.month)
    if (delta === 0) break
    await page.getByTestId(delta > 0 ? 'calendar-next-month' : 'calendar-prev-month').click()
  }
  await page.locator(`[data-testid="calendar-day"][data-date="${dateKey}"]`).click()
}
const writeCalls = (): unknown[] => fake.apiRequests.filter((r) => WRITE_ENDPOINTS.includes(r.endpoint ?? ''))
const scheduleCalls = (): number => fake.apiRequests.filter((r) => r.endpoint === 'schedules').length

test.describe('小镇日历（pixel-town-calendar）', () => {
  test('日历 ①：热区可读名称；浮层 role=dialog 含标题与关闭；有日程的日子带标记与可读名称；选日后的日程按时间升序、字段与夹具一致；按村民过滤同时影响月标记与日列表；可前后切月；prompt 哨兵不出现', async () => {
    fake.setSchedules('tasks', TASKS)
    const page = await townOnline(teamWith())
    // 日历牌热区：单格，位置在广场顶行最右一格 (4,6)
    const map = await worldMap(page)
    const board = (await hitRect(page, 'calendar-board', 'calendar-board')) as CssRect | null
    expect(board).not.toBeNull()
    const boardBox = board as CssRect
    expect(boardBox.width).toBeCloseTo(boardBox.height, 5)
    expect(boardBox.x).toBeCloseTo(map.r1.x + (CALENDAR.x - ROOM1.x) * 16 * map.k, 0)
    expect(boardBox.y).toBeCloseTo(map.r1.y + (CALENDAR.y - ROOM1.y) * 16 * map.k, 0)
    await expect(boardHit(page)).toHaveAttribute('aria-label', '日历牌')

    await openCalendar(page)
    await expect(page.getByTestId('calendar-panel')).toHaveAttribute('role', 'dialog')
    await expect(page.getByTestId('calendar-panel')).toHaveAttribute('aria-label', '日历')
    await expect(page.getByTestId('calendar-panel').locator('h2')).toHaveText('日历')
    await expect(page.getByTestId('calendar-close')).toHaveAttribute('aria-label', '关闭')
    // 默认显示并选中本地今天（应用时区 Asia/Shanghai，期望按同一时区现算）
    const today = localParts(nowMs)
    await expect(page.getByTestId('calendar-month-label')).toHaveText(`${today.year}年${today.month}月`)
    await expect(page.locator('[data-testid="calendar-day"][aria-pressed="true"]')).toHaveAttribute('data-date', today.dateKey)
    // 有日程的日子 = 可见任务按本地日期分组（夹具手算）；每个带标记的日子有可见标记与含日程数的可读名称
    const expectedCounts = new Map<string, number>()
    for (const id of VISIBLE) {
      const key = localParts(Date.parse(taskOf(id).scheduledAt)).dateKey
      expectedCounts.set(key, (expectedCounts.get(key) ?? 0) + 1)
    }
    const inMonth = [...expectedCounts.keys()].filter((key) => key.startsWith(`${today.dateKey.slice(0, 7)}-`))
    expect(await markedDates(page)).toEqual(inMonth.sort())
    for (const date of inMonth) {
      const day = page.locator(`[data-testid="calendar-day"][data-date="${date}"]`)
      await expect(day).toHaveAttribute('data-count', String(expectedCounts.get(date)))
      await expect(day).toHaveAttribute('aria-label', `${localParts(Date.parse(`${date}T04:00:00Z`)).month}月${Number(date.slice(8))}日，${expectedCounts.get(date)} 项日程`)
      await expect(day.locator('.pixel-calendar__mark')).toHaveCount(1)
    }
    // 选日：日程按 scheduledAt 升序；字段（本地时刻、标题、所属、状态、规则与下次运行文案）与夹具一致
    for (const date of inMonth) {
      await showDate(page, date)
      const expected = VISIBLE.filter((id) => localParts(Date.parse(taskOf(id).scheduledAt)).dateKey === date).sort((a, b) => Date.parse(taskOf(a).scheduledAt) - Date.parse(taskOf(b).scheduledAt) || (a < b ? -1 : 1))
      expect(await listIds(page)).toEqual(expected)
      for (const id of expected) {
        const task = taskOf(id)
        const at = localParts(Date.parse(task.scheduledAt))
        const row = page.locator(`[data-testid="calendar-schedule"][data-schedule-id="${id}"]`)
        await expect(row.locator('.pixel-calendar__time')).toHaveText(`${at.hour}:${at.minute}`)
        await expect(row.locator('.pixel-calendar__title')).toHaveText(task.title)
        await expect(row.locator('[data-testid="calendar-schedule-rule"]')).toHaveText('每天 09:00')
        await expect(row).toHaveAttribute('data-schedule-kind', 'daily')
        if (id === 'cal-ended' || id === 'cal-invalid') throw new Error('已结束或日期无效的日程不应出现在日历里')
      }
    }
    const owners = (): Promise<string[]> => page.locator('[data-testid="calendar-schedule"] .pixel-calendar__owner').evaluateAll((els) => els.map((el) => el.textContent ?? ''))
    const threeLater = localParts(Date.parse(taskOf('cal-later').scheduledAt)).dateKey
    await showDate(page, threeLater)
    expect(await listIds(page)).toEqual(['cal-later'])
    expect(await owners()).toEqual(['小甲'])
    // 今天：上午的晨报在前，其后同一时刻的四条（cal-both、cal-ghost、cal-paused、cal-room 按 id 码点升序）；
    // Bot 带 roomId 的注明群聊、归属不在团队显示未归属、纯群任务显示群名
    const groupDay = localParts(Date.parse(taskOf('cal-room').scheduledAt)).dateKey
    await showDate(page, groupDay)
    expect(await listIds(page)).toEqual(['cal-bot', 'cal-both', 'cal-ghost', 'cal-paused', 'cal-room'])
    expect(await owners()).toEqual(['小甲', '小乙（群聊：客服组）', '未归属', '小乙', '客服组'])
    await expect(page.locator('[data-testid="calendar-schedule"][data-schedule-id="cal-paused"] .pixel-calendar__status')).toHaveText('已暂停')
    await expect(page.locator('[data-testid="calendar-schedule"][data-schedule-id="cal-paused"] [data-testid="calendar-schedule-next"]')).toHaveText('已暂停')
    await expect(page.locator('[data-testid="calendar-schedule"][data-schedule-id="cal-room"] .pixel-calendar__status')).toHaveText('启用')
    await expect(page.locator('[data-testid="calendar-schedule"][data-schedule-id="cal-room"] [data-testid="calendar-schedule-next"]')).toContainText('下次：')
    // 按村民过滤：同时作用于月标记与日列表
    const filter = page.getByTestId('calendar-owner-filter')
    await filter.selectOption('bot-bob')
    expect(await markedDates(page)).toEqual([groupDay])
    expect(await listIds(page)).toEqual(['cal-both', 'cal-paused']) // 小乙的群任务与小乙的暂停任务
    await filter.selectOption('room-2')
    expect(await markedDates(page)).toEqual([groupDay])
    expect(await listIds(page)).toEqual(['cal-room'])
    await filter.selectOption('')
    expect(await markedDates(page)).toEqual(inMonth)
    // 回到本月再切月（过滤用例可能已经把显示月切走了）
    await showDate(page, groupDay)
    expect(await markedDates(page)).toEqual(inMonth)
    // 前后切月：下个月选中 1 日且没有日程（所有可见任务都在本月或三天天后——若三天后跨月则那天的任务出现在下个月）
    await page.getByTestId('calendar-next-month').click()
    const nextFirst = new Date(Date.UTC(today.year, today.month, 1))
    await expect(page.getByTestId('calendar-month-label')).toHaveText(`${nextFirst.getUTCFullYear()}年${nextFirst.getUTCMonth() + 1}月`)
    await expect(page.locator('[data-testid="calendar-day"][aria-pressed="true"]')).toHaveAttribute('data-date', `${nextFirst.getUTCFullYear()}-${String(nextFirst.getUTCMonth() + 1).padStart(2, '0')}-01`)
    await page.getByTestId('calendar-prev-month').click()
    await expect(page.getByTestId('calendar-month-label')).toHaveText(`${today.year}年${today.month}月`)
    // prompt 哨兵不在 DOM 与页面文本里；从打开到现在只调了 schedules，没有任何写端点
    expect((await page.content()).includes(PROMPT_SENTINEL)).toBe(false)
    expect(writeCalls()).toEqual([])
    expect(scheduleCalls()).toBeGreaterThanOrEqual(1)
    await page.screenshot({ path: join(EVIDENCE_DIR, 'calendar-panel.png') })
    expect(pageErrors).toEqual([])
  })

  test('跳转 ②：点日程关闭日历并打开设置面板的「集成与用量 → 定时日程」，目标行带 data-target 且被聚焦；既有暂停 / 删除按钮存在；只调 schedules 不调写端点', async () => {
    fake.setSchedules('tasks', TASKS)
    const page = await townOnline(teamWith())
    await openCalendar(page)
    const today = localParts(nowMs).dateKey
    const target = VISIBLE.find((id) => localParts(Date.parse(taskOf(id).scheduledAt)).dateKey === today && (taskOf(id) as unknown as { botId: string | null }).botId === 'bot-alice') ?? 'cal-later'
    const targetDate = localParts(Date.parse(taskOf(target).scheduledAt)).dateKey
    await showDate(page, targetDate)
    await page.locator(`[data-testid="calendar-schedule"][data-schedule-id="${target}"]`).click()
    await expect(page.getByTestId('calendar-panel')).toHaveCount(0)
    await expect(page.getByTestId('settings-panel')).toBeVisible()
    await expect(page.getByTestId('settings-tab-integrations')).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByTestId('settings-schedules-section')).toBeVisible()
    const row = page.locator(`[data-testid="schedule-row-${target}"]`)
    await expect(row).toHaveAttribute('data-target', 'true')
    await expect(row).toBeFocused()
    // 目标行缺失的对照：日历与设置读的是同一份应答，其余行都不带目标标记
    expect(await page.locator('[data-testid^="schedule-row-"][data-target="true"]').count()).toBe(1)
    expect(await page.locator(`[data-testid="schedule-pause-${target}"]`).count() + await page.locator(`[data-testid="schedule-delete-${target}"]`).count()).toBeGreaterThanOrEqual(1)
    await expect(page.locator('[data-testid="schedule-row-cal-ended"]')).toHaveCount(1) // 已结束的只在设置面板可见（有意差异）
    expect(writeCalls()).toEqual([])
    await page.screenshot({ path: join(EVIDENCE_DIR, 'calendar-jump.png') })
    expect(pageErrors).toEqual([])
  })

  for (const [mode, testid, text, shot] of [
    ['disabled', 'calendar-degraded-disabled', '需在 DSH 插件页开启 Automation tasks', 'calendar-degraded.png'],
    ['unsupported', 'calendar-degraded-unsupported', '此远端不支持', 'calendar-degraded-unsupported.png']
  ] as const) {
    test(`降级 ③：schedules 应答为 ${mode} 时显示「${text}」；不显示日程、可关闭、不崩、无写调用`, async () => {
      fake.setSchedules(mode)
      const page = await townOnline(teamWith())
      await openCalendar(page)
      await expect(page.getByTestId(testid)).toHaveText(text)
      await expect(page.locator('[data-testid="calendar-day"], [data-testid="calendar-schedule"]')).toHaveCount(0)
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('calendar-panel')).toHaveCount(0)
      expect(writeCalls()).toEqual([])
      expect((await page.content()).includes(PROMPT_SENTINEL)).toBe(false)
      await page.screenshot({ path: join(EVIDENCE_DIR, shot) })
      expect(pageErrors).toEqual([])
    })
  }

  test('走近与键盘 ④：化身站在日历牌相邻格显示「查看日历」，Enter 打开浮层；Tab 聚焦日历牌热区按 Enter 打开、Escape 关闭并把焦点还给热区', async () => {
    fake.setSchedules('tasks', TASKS)
    const page = await townOnline(teamWith())
    expect(await savedState(page)).toBeNull() // 未保存状态：走第一步才保存
    await page.keyboard.press('ArrowRight')
    await waitSaved(page, { x: SPAWN.x + 1, y: SPAWN.y }, null)
    await page.keyboard.press('ArrowRight')
    await waitSaved(page, { x: BESIDE.x, y: SPAWN.y }, null)
    await page.keyboard.press('ArrowUp')
    await waitSaved(page, BESIDE, null)
    await expect(page.getByTestId('avatar-prompt')).toHaveText('查看日历')
    await expect(page.getByTestId('avatar-prompt')).toHaveAttribute('aria-hidden', 'true')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('calendar-panel')).toBeVisible()
    expect(await savedState(page)).toEqual({ cell: BESIDE, roomId: null }) // 化身不动
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('calendar-panel')).toHaveCount(0)
    // 只用键盘：从面包屑的「小镇」起按 Tab，依次经过建筑、公告栏，落到日历牌热区
    await page.getByTestId('crumb-overview').focus()
    let focused = ''
    for (let i = 0; i < 24 && !focused.startsWith('calendar-board'); i++) {
      await page.keyboard.press('Tab')
      focused = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null
        const kind = el?.getAttribute('data-hit-kind')
        return kind === null || kind === undefined ? '' : `${kind}:${el?.getAttribute('data-target-id') ?? ''}`
      })
    }
    expect(focused).toBe('calendar-board:calendar-board')
    await expect(boardHit(page)).toBeFocused()
    await expect(boardHit(page)).toHaveAttribute('aria-label', '日历牌')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('calendar-panel')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(boardHit(page)).toBeFocused()
    expect(pageErrors).toEqual([])
  })

  test('只读 ④：只读宿主下日历照常可查看、点日程可跳到设置目标行；全程零写端点调用', async () => {
    fake.setSchedules('tasks', TASKS)
    const page = await townOnline(teamWith({ readOnly: true }))
    await openCalendar(page)
    await expect(page.getByTestId('calendar-panel')).toBeVisible()
    const threeLater = localParts(Date.parse(taskOf('cal-later').scheduledAt)).dateKey
    await showDate(page, threeLater)
    const row = page.locator('[data-testid="calendar-schedule"][data-schedule-id="cal-later"]')
    await expect(row).toBeEnabled()
    await row.click()
    await expect(page.locator('[data-testid="schedule-row-cal-later"][data-target="true"]')).toBeVisible()
    for (const testid of ['schedule-pause-cal-later', 'schedule-delete-cal-later']) await expect(page.getByTestId(testid)).toBeDisabled()
    expect(writeCalls()).toEqual([])
    expect(pageErrors).toEqual([])
  })

  test('English ⑤：日历可读名称、月份、星期、状态、降级与空态没有未本地化中文（数据标题与村民名不译）', async () => {
    fake.setSchedules('tasks', TASKS)
    const page = await townOnline(teamWith(ENGLISH_NAMES), 'en')
    await expect(boardHit(page)).toHaveAttribute('aria-label', 'Calendar board')
    await openCalendar(page)
    const panel = page.getByTestId('calendar-panel')
    await expect(panel).toHaveAttribute('aria-label', 'Calendar')
    await expect(page.getByTestId('calendar-close')).toHaveAttribute('aria-label', 'Close')
    await expect(page.getByTestId('calendar-prev-month')).toHaveAttribute('aria-label', 'Previous month')
    const today = localParts(nowMs)
    const monthName = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][today.month - 1]
    await expect(page.getByTestId('calendar-month-label')).toHaveText(`${monthName} ${today.year}`)
    expect(await page.locator('.pixel-calendar__weekday').allTextContents()).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])
    const threeLater = localParts(Date.parse(taskOf('cal-later').scheduledAt)).dateKey
    await showDate(page, threeLater)
    await expect(page.locator('[data-testid="calendar-schedule"][data-schedule-id="cal-later"] .pixel-calendar__status')).toHaveText('Active')
    await expect(page.locator('[data-testid="calendar-schedule"][data-schedule-id="cal-later"] .pixel-calendar__owner')).toHaveText('Alice')
    await expect(page.locator('[data-testid="calendar-schedule"][data-schedule-id="cal-later"] [data-testid="calendar-schedule-rule"]')).toHaveText('Every day at 09:00')
    // 数据里的日程标题是中文（不翻译）：剔除后界面文案无中文
    const titles = TASKS.map((task) => task['title'] as string)
    let text = (await panel.textContent()) ?? ''
    for (const title of titles) text = text.split(title).join('')
    expect(/[\u4e00-\u9fff]+/.exec(text)?.[0] ?? null, '日历里有未本地化中文').toBeNull()
    await page.screenshot({ path: join(EVIDENCE_DIR, 'calendar-english.png') })
    // 降级文案也是英文
    await page.keyboard.press('Escape')
    fake.setSchedules('disabled')
    await openCalendar(page)
    await expect(page.getByTestId('calendar-degraded-disabled')).toHaveText('Enable Automation tasks on the DSH plugins page')
    expect(pageErrors).toEqual([])
  })
})
