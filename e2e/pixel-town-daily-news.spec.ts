import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { FakeDsh, VALID_TOKEN } from './fake-dsh'
import { seedPixelMode } from './pixel-mode'
import { installPixelDaylightClock } from './pixel-daylight-clock'

// 小镇日报与广场信箱（pixel-town-daily-news）：广场顶行倒数第二格的信箱，未读时画红旗；打开日报（role=dialog）显示四栏——
// 昨日收成 / 等你处理 / 今日日程 / 小镇新闻，最近 7 天可回看（只两栏）；打开即写按主机的已读日期，跨日重新未读。
// 任务文本的 ①–⑧ 分五条用例覆盖：① 首进镇信箱未读、Enter 打开日报四栏与夹具一致、打开即已读、Escape 回焦，② 同日 reload 不再亮旗，
// ③ 拨到次日重新亮旗并写次日；④ 回看前一日只两栏并注记与 ⑧ 哨兵不进 console / localStorage；⑤ 今日日程 disabled 与 usage 失败的降级；
// ⑥ 只读宿主零写端点；⑦ English 无 CJK。
// 页面时钟定在 2026-12-19 12:00（Asia/Shanghai）：今天 12-19、昨天 12-18、前天 12-17；期望值都按这个时区现算，不依赖测试进程的时区。
const PIXEL_URL = 'app://local/pixel.html'
const ZONE = 'Asia/Shanghai'
const EVIDENCE_DIR = '/tmp/dnr-town-daily-news'
const READ_PREFIX = 'dsh.pixel.dailyNewsRead.'
const WRITE_ENDPOINTS = ['send', 'steer', 'schedule-create', 'schedule-pause', 'schedule-delete', 'approval-answer', 'session-question-answer', 'secret-set', 'room-todo', 'task-cancel', 'task-note']
const NOW = Date.parse('2026-12-19T12:00:00+08:00')
const TODAY = '2026-12-19'
const TOMORROW = '2026-12-20'
const YESTERDAY = '2026-12-18'
const BEFORE_YESTERDAY = '2026-12-17'
/** 某天在应用时区的正午。 */
const noon = (day: string): number => Date.parse(`${day}T12:00:00+08:00`)
/** 把绝对时刻写成测试进程本地时间串：installPixelDaylightClock 按本地时间解释，这样页面时钟落在哪个绝对时刻与测试进程时区无关。 */
const isoFor = (ms: number): string => {
  const d = new Date(ms)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:00`
}

const GOAL_SENTINEL = 'DNR_GOAL_SENTINEL_7f3a9c'
const TITLE_SENTINEL = 'DNR_SCHEDULE_TITLE_SENTINEL_9c1d4e'
const PROMPT_SENTINEL = 'DNR_PROMPT_SENTINEL_5e2b81'
/** 超过 40 字的目标：日报只显示前 40 字加「…」，哨兵在末尾，不出现在界面、console 与 localStorage。 */
const LONG_GOAL = `${'整理发布清单并逐项核对'.repeat(5)}${GOAL_SENTINEL}`
const LONG_GOAL_SHOWN = `${LONG_GOAL.slice(0, 40)}…`

const bot = (id: string, name: string, sectionId: string): Record<string, unknown> => ({ id, name, role: '', color: null, capabilities: [], sessionId: `sess-${id.replace('bot-', '')}`, sectionId, tasks: [] })
/**
 * room-1 的任务：前天 Alice 4 个、Bob 3 个（累计 7，喷泉未解锁；Alice 8 点不足 1 心）；
 * 昨天 Alice 2 个（一个带目标、一个缺 goal）、Bob 1 个（超长目标）、未归属 1 个（累计 11 ≥ 10，广场喷泉解锁；Alice 12 点加往来日 → 1 心）；
 * 今天 1 个（不算昨日收成）。
 */
function doneTasks(): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const add = (id: string, botId: string | null, day: string, goal?: string): void => {
    out[id] = { id, status: 'done', botId, updatedAt: noon(day), ...(goal === undefined ? {} : { goal }), summary: `Summary ${id}` }
  }
  for (let index = 0; index < 4; index += 1) add(`t-b-alice-${index}`, 'bot-alice', BEFORE_YESTERDAY, `旧任务 ${index}`)
  for (let index = 0; index < 3; index += 1) add(`t-b-bob-${index}`, 'bot-bob', BEFORE_YESTERDAY)
  add('t-y-alice-1', 'bot-alice', YESTERDAY, '发布周刊')
  add('t-y-alice-2', 'bot-alice', YESTERDAY)
  add('t-y-bob-1', 'bot-bob', YESTERDAY, LONG_GOAL)
  add('t-y-none-1', null, YESTERDAY, '未归属任务的目标')
  add('t-t-alice-1', 'bot-alice', TODAY, '今天的任务')
  return out
}
/** 一个 90 分钟前的审批与一个 45 分钟前的提问：最早一项已等待 1 小时 30 分钟。 */
const APPROVAL = { id: 'ap-1', sessionId: 'sess-alice', botId: 'bot-alice', roomId: 'room-1', taskId: 't-y-alice-1', taskTitle: '发布周刊', tool: 'bash', reason: '跑单元测试', detail: 'npm test', at: NOW - 90 * 60_000, answerable: true }
const QUESTION = { id: 'uq-1', sessionId: 'sess-bob', callId: 'call-q1', kind: 'question', mode: 'blocking', at: NOW - 45 * 60_000, questions: [{ id: 'qq-1', question: '现在发布吗？', options: [{ label: '是' }], multiSelect: false }] }
function newsTeam(extra: Record<string, unknown> = {}, english = false): Record<string, unknown> {
  return {
    bots: [bot('bot-alice', 'Alice', 'sec-alpha'), bot('bot-bob', 'Bob', 'sec-alpha')],
    sections: [{ id: 'sec-alpha', name: english ? 'Engineering' : '研发', collapsed: false }],
    rooms: [{ id: 'room-1', name: english ? 'Platform' : '平台组', members: ['bot-alice', 'bot-bob'], admin: 'bot-alice', mode: 'admin', sectionId: 'sec-alpha', tasks: doneTasks() }],
    agents: [],
    work: { approvals: [APPROVAL] },
    userQuestions: [QUESTION],
    ...extra
  }
}
/** usage 应答（行 = [hour, owner, model, kind, calls, …]）：Alice 在前天与昨天各有一个 chat 往来日；Bob 那行 calls 为 0、房间那行 owner 不是 bot，都不计日。 */
const USAGE = {
  owners: [
    { key: 'bot-alice', kind: 'bot', id: 'bot-alice', name: 'Alice' },
    { key: 'bot-bob', kind: 'bot', id: 'bot-bob', name: 'Bob' },
    { key: 'room-1', kind: 'room', id: 'room-1', name: '平台组' }
  ],
  models: [{ key: 'deepseek/chat', provider: 'deepseek', model: 'chat', name: 'DeepSeek Chat', providerName: 'DeepSeek' }],
  kinds: ['chat', 'group'],
  rows: [
    [`${BEFORE_YESTERDAY} 10`, 0, 0, 0, 10, 0, 0, 5, 2],
    [`${YESTERDAY} 15`, 0, 0, 1, 10, 0, 0, 5, 3],
    [`${BEFORE_YESTERDAY} 09`, 1, 0, 0, 0, 0, 0, 0, 0],
    [`${YESTERDAY} 11`, 2, 0, 0, 10, 0, 0, 5, 1]
  ],
  now: `${TODAY} 12`,
  scanning: false
}
const baseSchedule = { kind: 'at', time: null, timeZone: null, weekdays: [], expression: null, everySeconds: null, status: 'active', state: 'scheduled', sessionId: 'sess-alice', botId: 'bot-alice', roomId: null }
/** 今天两条（10 分钟后的带标题哨兵、30 分钟前的标题空白）与明天一条：日报计 2 项，最近一条是 12:10。 */
const SCHEDULES: Record<string, unknown>[] = [
  { ...baseSchedule, id: 'dn-1', title: TITLE_SENTINEL, prompt: PROMPT_SENTINEL, scheduledAt: new Date(NOW + 10 * 60_000).toISOString() },
  { ...baseSchedule, id: 'dn-2', title: '   ', prompt: PROMPT_SENTINEL, scheduledAt: new Date(NOW - 30 * 60_000).toISOString() },
  { ...baseSchedule, id: 'dn-3', title: '明天的那条', prompt: PROMPT_SENTINEL, scheduledAt: new Date(NOW + 26 * 3600_000).toISOString() }
]
const NEAREST_AT = NOW + 10 * 60_000

let userDataDir = ''
let fake: FakeDsh
let app: ElectronApplication | null = null
const pageErrors: string[] = []
const consoleText: string[] = []

test.beforeEach(() => {
  userDataDir = mkdtempSync(join(tmpdir(), 'dsh-anywhere-e2e-town-daily-news-'))
  mkdirSync(EVIDENCE_DIR, { recursive: true })
  seedPixelMode(userDataDir)
  fake = new FakeDsh()
  pageErrors.length = 0
  consoleText.length = 0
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
  expect(pageErrors).toEqual([])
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
  env['TZ'] = ZONE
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

async function launch(lang: 'zh' | 'en' = 'zh'): Promise<void> {
  const launched = await electron.launch({ args: ['.', `--user-data-dir=${userDataDir}`], env: launchEnv(lang), timeout: 30_000 })
  app = launched
  expect(realpathSync(await launched.evaluate(({ app: a }) => a.getPath('userData')))).toBe(realpathSync(userDataDir))
}

/** 等到在线并停在小镇全景（时钟已装好时用）。 */
async function waitForTown(page: Page): Promise<void> {
  await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online')
  await expect(page.getByTestId('town-canvas')).toBeVisible()
  await expect.poll(() => fake.openFeeds).toBeGreaterThan(0)
  await page.waitForTimeout(600) // 镜头落定
}

/** 首次启动：保存带 token 的地址，装上冻结在 NOW 的时钟并 reload，到在线并停在小镇全景。 */
async function townOnline(team: Record<string, unknown>, lang: 'zh' | 'en' = 'zh'): Promise<Page> {
  fake.setTeam(team as unknown as Parameters<FakeDsh['setTeam']>[0])
  await launch(lang)
  const page = await findPage((url) => url === PIXEL_URL)
  page.on('pageerror', (error) => pageErrors.push(error.message))
  page.on('console', (message) => consoleText.push(message.text()))
  await page.locator('button').first().click()
  const settings = await findPage((url) => url.includes('view=settings'))
  await settings.locator('#settings-url').fill(`${fake.baseURL}?token=${VALID_TOKEN}`)
  await settings.locator('#save').click()
  await expect(page.getByTestId('connection-status')).toHaveAttribute('data-status', 'online')
  await installPixelDaylightClock(page, isoFor(NOW))
  await waitForTown(page)
  return page
}

/** 把页面时钟拨到另一个时刻并 reload（已读键与账本缓存留在 localStorage 里）。 */
async function reloadAt(page: Page, ms: number): Promise<void> {
  await installPixelDaylightClock(page, isoFor(ms))
  await waitForTown(page)
}

const hit = (page: Page) => page.locator('[data-testid="scene-hit-target"][data-hit-kind="mailbox"]')
const panel = (page: Page) => page.getByTestId('daily-news-panel')
const dayButton = (page: Page, day: string) => page.locator(`[data-testid="daily-news-day"][data-day="${day}"]`)
const CANVAS = '[data-testid="town-canvas"]'

/** 等画面静止。 */
async function still(page: Page): Promise<void> {
  await expect(page.locator(CANVAS).first()).toBeVisible()
  await page.waitForTimeout(400)
}

async function openNews(page: Page): Promise<void> {
  await hit(page).click()
  await expect(panel(page)).toBeVisible()
}

const scheduleCalls = (): number => fake.apiRequests.filter((r) => r.endpoint === 'schedules').length
/** 打开浮层只读一次 schedules，应答回来后才有今日日程栏。 */
async function waitSchedules(page: Page, opened: number): Promise<void> {
  await expect.poll(scheduleCalls).toBe(opened)
  await page.waitForTimeout(200)
}
/** 今天这期的昨日收成：三个组（Alice 2 个列目标、Bob 1 个超长目标截断、未归属排最后），今天完成的不算。等账本落定。 */
const TODAY_GROUPS = [['bot-alice', '完成 2 个任务', 'Alice'], ['bot-bob', '完成 1 个任务', 'Bob'], ['', '完成 1 个任务', '未归属']]
const TODAY_GOALS = ['发布周刊', LONG_GOAL_SHOWN, '未归属任务的目标']
async function waitHarvest(page: Page): Promise<void> {
  await expect.poll(() => harvestGroups(page), { timeout: 8000 }).toEqual(TODAY_GROUPS)
  expect(await goals(page)).toEqual(TODAY_GOALS)
}

const hostIdOf = (baseURL: string): string => createHash('sha256').update(new URL(baseURL).origin, 'utf8').digest('hex')
const readKey = (page: Page): Promise<unknown> => page.evaluate((key) => localStorage.getItem(key) === null ? null : JSON.parse(localStorage.getItem(key) as string), `${READ_PREFIX}${hostIdOf(fake.baseURL)}`)
const storedText = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const out: string[] = []
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index)
      if (key !== null) out.push(`${key}=${localStorage.getItem(key) ?? ''}`)
    }
    return out.join('\n')
  })

interface Rect {
  x: number
  y: number
  w: number
  h: number
  /** 每个源像素占的位图像素数（整数倍缩放）。 */
  s: number
}
/** 信箱格在小镇画布位图里的矩形：取信箱热区相对画布的 CSS 矩形乘位图缩放。 */
async function mailboxRect(page: Page): Promise<Rect> {
  return page.evaluate(
    (canvasSelector) => {
      const canvas = document.querySelector(canvasSelector) as HTMLCanvasElement
      const el = document.querySelector('[data-testid="scene-hit-target"][data-hit-kind="mailbox"]') as HTMLElement
      const c = canvas.getBoundingClientRect()
      const r = el.getBoundingClientRect()
      const scale = canvas.width / c.width
      const x = Math.round((r.left - c.left) * scale)
      const y = Math.round((r.top - c.top) * scale)
      const w = Math.round(r.width * scale)
      const h = Math.round(r.height * scale)
      return { x, y, w, h, s: w / 16 }
    },
    CANVAS
  )
}
/** 信箱格位图的指纹（FNV-1a），用于「未读 / 已读」两种画面各自的前后比对。 */
async function mailboxHash(page: Page, rect: Rect): Promise<string> {
  return page.evaluate(
    ({ canvasSelector, rect }) => {
      const canvas = document.querySelector(canvasSelector) as HTMLCanvasElement
      const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
      const data = ctx.getImageData(rect.x, rect.y, rect.w, rect.h).data
      let hash = 0x811c9dc5
      for (let index = 0; index < data.length; index += 1) {
        hash ^= data[index] as number
        hash = Math.imul(hash, 0x01000193) >>> 0
      }
      return hash.toString(16).padStart(8, '0')
    },
    { canvasSelector: CANVAS, rect }
  )
}
/** 记下当前信箱格位图，作为之后差异的基线。 */
async function rememberMailbox(page: Page, rect: Rect): Promise<void> {
  await page.evaluate(
    ({ canvasSelector, rect }) => {
      const canvas = document.querySelector(canvasSelector) as HTMLCanvasElement
      const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
      ;(window as unknown as { __mailboxBase?: Uint8ClampedArray }).__mailboxBase = ctx.getImageData(rect.x, rect.y, rect.w, rect.h).data
    },
    { canvasSelector: CANVAS, rect }
  )
}
/** 当前信箱格与基线相差的位图像素数。 */
async function mailboxDiff(page: Page, rect: Rect): Promise<number> {
  return page.evaluate(
    ({ canvasSelector, rect }) => {
      const canvas = document.querySelector(canvasSelector) as HTMLCanvasElement
      const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
      const base = (window as unknown as { __mailboxBase?: Uint8ClampedArray }).__mailboxBase
      if (base === undefined) throw new Error('no baseline')
      const data = ctx.getImageData(rect.x, rect.y, rect.w, rect.h).data
      let diff = 0
      for (let index = 0; index < data.length; index += 4) {
        if (data[index] !== base[index] || data[index + 1] !== base[index + 1] || data[index + 2] !== base[index + 2] || data[index + 3] !== base[index + 3]) diff += 1
      }
      return diff
    },
    { canvasSelector: CANVAS, rect }
  )
}

// 主进程在连接后会按 electron-offline-first 规格（pixel-office-offline-first）对 state 中全部会话做只读首页预取，
// 这些端点都是只读取、与用户操作无关：断言「除启动期只读调用外只有日报与账本自己的调用」时一并过滤。
const PREFETCH_READ_ENDPOINTS = ['chat', 'room-chat', 'agent-chat', 'image']
const writeCalls = (): unknown[] => fake.apiRequests.filter((r) => WRITE_ENDPOINTS.includes(r.endpoint ?? ''))
const endpoints = (): string[] => [...new Set(fake.apiRequests.map((r) => r.endpoint ?? ''))].sort()
const harvestGroups = (page: Page): Promise<string[][]> =>
  page.locator('[data-testid="daily-news-harvest-group"]').evaluateAll((els) => els.map((el) => [(el as HTMLElement).dataset.botId ?? '', el.querySelector('.pixel-daily-news__count')?.textContent ?? '', el.querySelector('.pixel-daily-news__bot')?.textContent ?? '']))
const goals = (page: Page): Promise<string[]> => page.locator('[data-testid="daily-news-goal"]').evaluateAll((els) => els.map((el) => el.textContent ?? ''))
const hearts = (page: Page): Promise<string[][]> =>
  page.locator('[data-testid="daily-news-heart"]').evaluateAll((els) => els.map((el) => [(el as HTMLElement).dataset.botId ?? '', (el as HTMLElement).dataset.from ?? '', (el as HTMLElement).dataset.hearts ?? '', el.textContent ?? '']))
const projects = (page: Page): Promise<string[][]> => page.locator('[data-testid="daily-news-project"]').evaluateAll((els) => els.map((el) => [(el as HTMLElement).dataset.projectId ?? '', el.textContent ?? '']))
const pressedDays = (page: Page): Promise<string[]> => page.locator('[data-testid="daily-news-day"]').evaluateAll((els) => els.map((el) => `${(el as HTMLElement).dataset.day}:${el.getAttribute('aria-pressed')}`))
const cjk = /[\u3400-\u9fff\uf900-\ufaff]/

test.describe('小镇日报与广场信箱（pixel-town-daily-news）', () => {
  test('①首进镇：信箱热区可聚焦、可读名称「广场信箱」，画布上信箱带未读红旗；Enter 打开日报（role=dialog）四栏与夹具一致；打开即写已读键、旗标切回普通信箱；Escape 关闭回焦；②同日 reload 不再亮旗；③拨到次日重新亮旗并写次日', async () => {
    fake.setUsage('custom', USAGE)
    fake.setSchedules('tasks', SCHEDULES)
    // quiet：画面静止，读信箱格位图才稳定
    const page = await townOnline(newsTeam({ prefs: { motion: 'quiet' } }))
    const box = hit(page)
    await expect(box).toHaveCount(1)
    expect(await box.evaluate((el) => el.tagName)).toBe('BUTTON')
    await expect(box).toHaveAttribute('aria-label', '广场信箱')
    await box.focus()
    await expect(box).toBeFocused()
    await still(page)
    const rect = await mailboxRect(page)
    expect(Number.isInteger(rect.s)).toBe(true)
    expect(rect.s).toBeGreaterThanOrEqual(1)
    const unreadHash = await mailboxHash(page, rect)
    await rememberMailbox(page, rect)
    expect(await readKey(page)).toBeNull()
    await page.screenshot({ path: join(EVIDENCE_DIR, 'mailbox-unread.png') })

    // 键盘 Enter 打开日报
    await page.keyboard.press('Enter')
    await expect(panel(page)).toBeVisible()
    await expect(panel(page)).toHaveAttribute('role', 'dialog')
    await expect(panel(page)).toHaveAttribute('aria-label', '小镇日报')
    await waitSchedules(page, 1)
    await expect(page.getByTestId('daily-news-date')).toHaveText('2026年12月19日')
    expect(await pressedDays(page)).toEqual(['2026-12-19:true', '2026-12-18:false', '2026-12-17:false', '2026-12-16:false', '2026-12-15:false', '2026-12-14:false', '2026-12-13:false'])
    await expect(page.locator('[data-testid="daily-news-day"]').first()).toHaveText('12月19日（今天）')
    // 昨日收成：三个组（Alice 2 个列目标、Bob 1 个超长目标截断、未归属排最后）；今天完成的不算
    await waitHarvest(page)
    await expect(page.getByTestId('daily-news-harvest')).toHaveAttribute('data-day', YESTERDAY)
    // 等你处理：总数与最早一项的等待时长
    await expect(page.getByTestId('daily-news-pending-total')).toHaveText('共 2 项待处理')
    await expect(page.getByTestId('daily-news-pending-wait')).toHaveText('最早一项已等待 1 小时 30 分钟')
    // 今日日程：2 项（明天那条不算），最近一条是 12:10
    await expect(page.getByTestId('daily-news-schedule-count')).toHaveText('今天有 2 项日程')
    await expect(page.getByTestId('daily-news-schedule-nearest')).toHaveText(`最近：12:10 ${TITLE_SENTINEL}`)
    await expect(page.getByTestId('daily-news-schedule-nearest')).toHaveAttribute('data-scheduled-at', String(NEAREST_AT))
    // 小镇新闻：Alice 升到 1 心、广场喷泉解锁
    expect(await hearts(page)).toEqual([['bot-alice', '0', '1', 'Alice 的好感度升到 1 颗心']])
    expect(await projects(page)).toEqual([['fountain', '广场喷泉']])
    await page.screenshot({ path: join(EVIDENCE_DIR, 'daily-news-panel.png') })

    // 打开即写已读键；旗标切回普通信箱：差异只在旗杆与旗的 25 个源像素上
    expect(await readKey(page)).toEqual({ version: 1, day: TODAY })
    await expect.poll(() => mailboxDiff(page, rect), { timeout: 5000 }).toBeGreaterThan(0)
    await still(page)
    const diff = await mailboxDiff(page, rect)
    expect(Math.abs(diff / (rect.s * rect.s) - 25)).toBeLessThanOrEqual(2)
    const readHash = await mailboxHash(page, rect)
    expect(readHash).not.toBe(unreadHash)
    // Escape 关闭并把焦点还给信箱热区
    await page.keyboard.press('Escape')
    await expect(panel(page)).toHaveCount(0)
    await expect(box).toBeFocused()

    // ② 同日 reload：已读，旗标不再亮（信箱格与刚读过的画面逐像素一致）
    await reloadAt(page, NOW)
    await still(page)
    expect(await readKey(page)).toEqual({ version: 1, day: TODAY })
    expect(await mailboxHash(page, await mailboxRect(page))).toBe(readHash)
    // ③ 拨到次日：重新未读（与首进未读的画面逐像素一致）；打开写次日
    await reloadAt(page, NOW + 24 * 3600_000)
    await still(page)
    expect(await mailboxHash(page, await mailboxRect(page))).toBe(unreadHash)
    await openNews(page)
    await waitSchedules(page, 2)
    await expect(page.getByTestId('daily-news-date')).toHaveText('2026年12月20日')
    expect(await readKey(page)).toEqual({ version: 1, day: TOMORROW })
    // 打开后又是普通信箱：与首日读过之后的画面逐像素一致
    await expect.poll(async () => mailboxHash(page, await mailboxRect(page)), { timeout: 5000 }).toBe(readHash)
    expect(writeCalls()).toEqual([])
  })

  test('④回看前一日只显示昨日收成与小镇新闻两栏并注记；⑧目标、日程标题与 prompt 哨兵不进 console 与 localStorage', async () => {
    fake.setUsage('custom', USAGE)
    fake.setSchedules('tasks', SCHEDULES)
    const page = await townOnline(newsTeam())
    await openNews(page)
    await waitSchedules(page, 1)
    await expect(page.getByTestId('daily-news-harvest')).toHaveAttribute('data-day', YESTERDAY)
    await waitHarvest(page)
    await expect(page.getByTestId('daily-news-lookback-note')).toHaveCount(0)
    // 回看昨天那期（收成日前天 7 个、没有新解锁）
    await dayButton(page, YESTERDAY).click()
    await expect(page.getByTestId('daily-news-lookback-note')).toHaveText('回看只显示昨日收成与小镇新闻')
    await expect(page.getByTestId('daily-news-date')).toHaveText('2026年12月18日')
    await expect(page.getByTestId('daily-news-harvest')).toHaveAttribute('data-day', BEFORE_YESTERDAY)
    expect(await harvestGroups(page)).toEqual([
      ['bot-alice', '完成 4 个任务', 'Alice'],
      ['bot-bob', '完成 3 个任务', 'Bob']
    ])
    expect(await goals(page)).toEqual(['旧任务 0', '旧任务 1', '旧任务 2', '旧任务 3']) // Alice 的 4 个旧任务带目标，Bob 的 3 个缺 goal 只计数量
    await expect(page.getByTestId('daily-news-waiting')).toHaveCount(0)
    await expect(page.getByTestId('daily-news-schedule')).toHaveCount(0)
    await expect(page.locator('[data-testid="daily-news-heart"]')).toHaveCount(0)
    await expect(page.getByTestId('daily-news-news-empty')).toHaveText('昨日没有新解锁的好感度或小镇项目')
    expect(await pressedDays(page)).toEqual(['2026-12-19:false', '2026-12-18:true', '2026-12-17:false', '2026-12-16:false', '2026-12-15:false', '2026-12-14:false', '2026-12-13:false'])
    await page.screenshot({ path: join(EVIDENCE_DIR, 'daily-news-lookback.png') })
    // 回看不另调 schedules；回到今天恢复四栏
    expect(fake.apiRequests.filter((r) => r.endpoint === 'schedules').length).toBe(1)
    await dayButton(page, TODAY).click()
    await expect(page.getByTestId('daily-news-lookback-note')).toHaveCount(0)
    await expect(page.getByTestId('daily-news-waiting')).toBeVisible()
    await expect(page.getByTestId('daily-news-schedule')).toBeVisible()
    // ⑦ 隐私：目标（含超长目标末尾的哨兵）、日程标题与 prompt 哨兵不出现在 console 与 localStorage；已读键只存版本与日期
    for (const sentinel of [GOAL_SENTINEL, TITLE_SENTINEL, PROMPT_SENTINEL]) {
      expect(consoleText.join('\n'), `console 含 ${sentinel}`).not.toContain(sentinel)
      expect(await storedText(page), `localStorage 含 ${sentinel}`).not.toContain(sentinel)
    }
    expect(await storedText(page)).toContain(`${READ_PREFIX}${hostIdOf(fake.baseURL)}={"version":1,"day":"${TODAY}"}`)
    expect(writeCalls()).toEqual([])
  })

  test('⑤降级：schedules disabled 时重开日报隐藏今日日程栏；usage 失败时重载后隐藏新解锁的心，小镇新闻仍显示项目', async () => {
    fake.setUsage('custom', USAGE)
    fake.setSchedules('tasks', SCHEDULES)
    const page = await townOnline(newsTeam())
    await openNews(page)
    await waitSchedules(page, 1)
    await expect(page.getByTestId('daily-news-schedule-count')).toHaveText('今天有 2 项日程')
    await page.keyboard.press('Escape')
    await expect(panel(page)).toHaveCount(0)
    // schedules 返回 available:false：重开后没有今日日程栏，其余三栏照常
    fake.setSchedules('disabled')
    await openNews(page)
    await waitSchedules(page, 2)
    await expect(page.getByTestId('daily-news-harvest')).toBeVisible()
    await expect(page.getByTestId('daily-news-waiting')).toBeVisible()
    await expect(page.getByTestId('daily-news-news')).toBeVisible()
    await expect(page.getByTestId('daily-news-schedule')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(panel(page)).toHaveCount(0)
    // usage 失败：重载后心不可推算 → 隐藏心；项目按账本累计数照常解锁
    fake.setUsage('fail')
    await reloadAt(page, NOW)
    await openNews(page)
    await expect.poll(() => projects(page), { timeout: 8000 }).toEqual([['fountain', '广场喷泉']])
    await expect(page.locator('[data-testid="daily-news-hearts"]')).toHaveCount(0)
    await expect(page.locator('[data-testid="daily-news-heart"]')).toHaveCount(0)
    await waitHarvest(page)
    expect(writeCalls()).toEqual([])
  })

  test('⑥只读宿主：日报照常打开、四栏照常显示、已读日期照常记在本机，全程零写端点调用', async () => {
    fake.setUsage('custom', USAGE)
    fake.setSchedules('tasks', SCHEDULES)
    const page = await townOnline(newsTeam({ readOnly: true }))
    await openNews(page)
    await waitSchedules(page, 1)
    await expect(page.getByTestId('daily-news-harvest')).toBeVisible()
    await expect(page.getByTestId('daily-news-waiting')).toBeVisible()
    await expect(page.getByTestId('daily-news-schedule-count')).toHaveText('今天有 2 项日程')
    await waitHarvest(page)
    expect(await projects(page)).toEqual([['fountain', '广场喷泉']])
    expect(await hearts(page)).toEqual([['bot-alice', '0', '1', 'Alice 的好感度升到 1 颗心']])
    expect(await readKey(page)).toEqual({ version: 1, day: TODAY })
    expect(writeCalls()).toEqual([])
    // 除启动握手（hello / state / update-check 与不带端点名的快照流）与主进程的全部会话只读预取外，
    // 只有日报与账本自己的两次只读调用
    const STARTUP_ENDPOINTS = ['', 'hello', 'state', 'update-check']
    expect(
      endpoints().filter((endpoint) => !STARTUP_ENDPOINTS.includes(endpoint) && !PREFETCH_READ_ENDPOINTS.includes(endpoint))
    ).toEqual(['schedules', 'usage'])
  })

  test('⑦English：热区可读名称、标题、关闭、日期按钮、四栏标题、计数行、心的条目与项目名、回看注记与空态都是英文且无 CJK', async () => {
    fake.setUsage('custom', USAGE)
    fake.setSchedules('tasks', SCHEDULES)
    const page = await townOnline(newsTeam({}, true), 'en')
    await expect(hit(page)).toHaveAttribute('aria-label', 'Town mailbox')
    await openNews(page)
    await waitSchedules(page, 1)
    await expect(panel(page)).toHaveAttribute('aria-label', 'Town Daily News')
    await expect(panel(page).locator('h2')).toHaveText('Town Daily News')
    await expect(page.getByTestId('daily-news-close')).toHaveAttribute('aria-label', 'Close')
    await expect(page.locator('[data-testid="daily-news-day"]').first().locator('..')).toHaveAttribute('aria-label', 'Last 7 days')
    await expect(page.getByTestId('daily-news-date')).toHaveText('Dec 19, 2026')
    await expect(page.locator('[data-testid="daily-news-day"]').first()).toHaveText('Dec 19 (Today)')
    for (const [testid, heading] of [['daily-news-harvest', "Yesterday's harvest"], ['daily-news-waiting', 'Waiting for you'], ['daily-news-schedule', "Today's schedule"], ['daily-news-news', 'Town news']] as const) {
      await expect(page.getByTestId(testid)).toHaveAttribute('aria-label', heading)
      await expect(page.getByTestId(testid).locator('h3')).toHaveText(heading)
    }
    await expect(page.getByTestId('daily-news-pending-total')).toHaveText('2 items waiting')
    await expect(page.getByTestId('daily-news-pending-wait')).toHaveText('The oldest has been waiting 1h 30m')
    await expect(page.getByTestId('daily-news-schedule-count')).toHaveText('2 schedules today')
    await expect.poll(() => harvestGroups(page), { timeout: 8000 }).toEqual([
      ['bot-alice', '2 tasks completed', 'Alice'],
      ['bot-bob', '1 task completed', 'Bob'],
      ['', '1 task completed', 'Unassigned']
    ])
    expect(await hearts(page)).toEqual([['bot-alice', '0', '1', 'Alice reached 1 heart']])
    expect(await projects(page)).toEqual([['fountain', 'Plaza fountain']])
    // 回看前天那期：注记与两处空态
    await dayButton(page, BEFORE_YESTERDAY).click()
    await expect(page.getByTestId('daily-news-lookback-note')).toHaveText("Looking back shows only yesterday's harvest and town news")
    await expect(page.getByTestId('daily-news-date')).toHaveText('Dec 17, 2026')
    await expect(page.getByTestId('daily-news-harvest-empty')).toHaveText('No tasks were completed yesterday')
    await expect(page.getByTestId('daily-news-news-empty')).toHaveText('No new hearts or town projects yesterday')
    await expect(page.getByTestId('daily-news-waiting')).toHaveCount(0)
    await expect(page.getByTestId('daily-news-schedule')).toHaveCount(0)
    await page.screenshot({ path: join(EVIDENCE_DIR, 'english.png') })
    // 界面模板无 CJK：只核对模板自己的节点与可读名称（目标、日程标题是中文数据，不在这里查）
    const labelled = [panel(page), hit(page), page.getByTestId('daily-news-harvest'), page.getByTestId('daily-news-waiting'), page.getByTestId('daily-news-news'), page.locator('[data-testid="daily-news-day"]')]
    for (const locator of labelled) for (const el of await locator.all()) expect((await el.getAttribute('aria-label')) ?? '', 'CJK aria').not.toMatch(cjk)
    const templateText: string[] = []
    templateText.push(...(await panel(page).locator('h2, h3').allTextContents()))
    templateText.push(...(await page.locator('[data-testid="daily-news-day"]').allTextContents()))
    templateText.push(...(await page.locator('[data-testid="daily-news-heart"]').allTextContents()))
    templateText.push(...(await page.locator('[data-testid="daily-news-project"]').allTextContents()))
    templateText.push((await page.getByTestId('daily-news-date').textContent()) ?? '')
    templateText.push(...(await page.locator('[data-testid="daily-news-harvest-group"] .pixel-daily-news__count, [data-testid="daily-news-harvest-group"] .pixel-daily-news__bot').allTextContents()))
    templateText.push((await page.getByTestId('daily-news-lookback-note').textContent()) ?? '')
    templateText.push(...(await page.locator('[data-testid="daily-news-harvest-empty"], [data-testid="daily-news-news-empty"]').allTextContents()))
    await dayButton(page, TODAY).click()
    await expect(page.getByTestId('daily-news-schedule-count')).toHaveText('2 schedules today')
    templateText.push(...(await page.locator('[data-testid="daily-news-schedule-count"], [data-testid="daily-news-pending-total"], [data-testid="daily-news-pending-wait"]').allTextContents()))
    for (const value of templateText) expect(value, 'CJK text').not.toMatch(cjk)
    expect(await page.getByTestId('daily-news-close').textContent()).toBe('×')
    expect(writeCalls()).toEqual([])
  })
})
