// @vitest-environment happy-dom
// 小镇日报浮层（pixel-town-daily-news）的 DOM 行为测试：最近 7 天切换、今天四栏与回看两栏、空态、今日日程的只读调用与降级、English 无 CJK、可聚焦元素。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { SHELL_STRINGS } from './i18n'
import { DailyNewsPanel, type DailyNewsPanelProps } from './DailyNewsPanel'
import { parseTownProjects, type TownProject } from './town-development'
import type { LedgerTaskRecord, TownLedger } from './town-ledger'

const zone = 'Asia/Shanghai'
const MINUTE = 60_000
/** 2026-12-20 00:30（Asia/Shanghai）= 2026-12-19T16:30Z。 */
const NOW = Date.UTC(2026, 11, 19, 16, 30)
const TODAY = '2026-12-20'
const YESTERDAY = '2026-12-19'
const iso = (ms: number): string => new Date(ms).toISOString()

const PROJECTS: readonly TownProject[] = parseTownProjects({
  schema: 'pixel-office-town-projects/v1',
  projects: [
    { id: 'fountain', nameKey: 'townProjectFountain', placement: 'plaza-bottom-center', threshold: 10, tiles: ['town-fountain'] },
    { id: 'slabs', nameKey: 'townProjectSlabs', placement: 'main-road-row', threshold: 30, tiles: ['town-slab-straight'] }
  ]
})

interface TaskFixture {
  readonly id: string
  readonly botId: string | null
  readonly date: string
  readonly goal?: string
}

/** 与 computeTownLedger 同口径：由任务夹具生成账本任务记录与账本输出。 */
function ledgerOf(tasks: readonly TaskFixture[]): { ledger: TownLedger; ledgerTasks: Record<string, LedgerTaskRecord> } {
  const ledgerTasks: Record<string, LedgerTaskRecord> = {}
  const byDay: Record<string, number> = {}
  const byBot: Record<string, { completed: number; interactionDays: number }> = {}
  for (const task of tasks) {
    ledgerTasks[task.id] = { botId: task.botId, roomId: 'room-1', date: task.date }
    byDay[task.date] = (byDay[task.date] ?? 0) + 1
    if (task.botId !== null) byBot[task.botId] = { completed: (byBot[task.botId]?.completed ?? 0) + 1, interactionDays: 0 }
  }
  return { ledger: { totalCompleted: tasks.length, byBot, byDay }, ledgerTasks }
}

const TASKS: readonly TaskFixture[] = [
  { id: 't-alice-1', botId: 'bot-alice', date: YESTERDAY, goal: '整理发布清单' },
  { id: 't-alice-2', botId: 'bot-alice', date: YESTERDAY },
  { id: 't-bob-1', botId: 'bot-bob', date: YESTERDAY, goal: '修复登录问题' },
  { id: 't-nobody-1', botId: null, date: YESTERDAY, goal: '未归属的任务' }
]
const { ledger, ledgerTasks } = ledgerOf(TASKS)
const ROOMS = [{ id: 'room-1', tasks: Object.fromEntries(TASKS.filter((task) => task.goal !== undefined).map((task) => [task.id, { id: task.id, goal: task.goal, status: 'done' }])) }]
/** 让 Alice 在 D-1 升到 1 心（D-2 前 4 个任务 = 8 点，D-1 再 2 个 = 12 点；Bob 3 + 1 = 8 点不升心）、项目累计在 D-1 跨过 fountain 的门槛 10（7 → 11）。 */
const NEWS_LEDGER: TownLedger = {
  totalCompleted: 11,
  byBot: { 'bot-alice': { completed: 6, interactionDays: 0 }, 'bot-bob': { completed: 4, interactionDays: 0 } },
  byDay: { '2026-12-17': 7, [YESTERDAY]: 4 }
}
const NEWS_TASKS: Record<string, LedgerTaskRecord> = {
  ...ledgerTasks,
  ...Object.fromEntries(Array.from({ length: 4 }, (_, index) => [`t-alice-old${index}`, { botId: 'bot-alice', roomId: 'room-1', date: '2026-12-17' } as LedgerTaskRecord])),
  ...Object.fromEntries(Array.from({ length: 3 }, (_, index) => [`t-bob-old${index}`, { botId: 'bot-bob', roomId: 'room-1', date: '2026-12-17' } as LedgerTaskRecord]))
}
const USAGE = { owners: [], models: [], kinds: [], rows: [] }
const schedule = (id: string, at: number, title: string, status = 'active') => ({ id, title, kind: 'at', scheduledAt: iso(at), everySeconds: null, time: null, timeZone: null, weekdays: [], expression: null, status, state: null, sessionId: null, botId: null, roomId: null })
const SCHEDULES = { available: true, tasks: [schedule('s-1', NOW + 10 * MINUTE, '周会'), schedule('s-2', NOW - 30 * MINUTE, '   '), schedule('s-3', NOW + 26 * 60 * MINUTE, '明天的', 'active')] }

const hosts: HTMLElement[] = []
type Call = (endpoint: string, payload: Record<string, unknown>) => Promise<unknown>
function mountPanel(overrides: Partial<DailyNewsPanelProps> = {}, call?: Call): { host: HTMLElement; onClose: ReturnType<typeof vi.fn> } {
  ;(window as unknown as { dshPixel?: unknown }).dshPixel = call === undefined ? undefined : { call }
  const host = document.createElement('div')
  document.body.appendChild(host)
  hosts.push(host)
  const onClose = vi.fn()
  render(
    <DailyNewsPanel
      lang="zh"
      now={() => NOW}
      zone={zone}
      rooms={ROOMS}
      ledger={ledger}
      ledgerTasks={ledgerTasks}
      usage={USAGE}
      usageAvailable={true}
      projects={PROJECTS}
      pending={{ total: 0, earliestAt: null }}
      botNames={new Map([
        ['bot-alice', 'Alice'],
        ['bot-bob', 'Bob']
      ])}
      onClose={onClose}
      {...overrides}
    />,
    host
  )
  return { host, onClose }
}
const q = (host: HTMLElement, testid: string): HTMLElement | null => host.querySelector(`[data-testid="${testid}"]`)
const all = (host: HTMLElement, testid: string): HTMLElement[] => [...host.querySelectorAll<HTMLElement>(`[data-testid="${testid}"]`)]
const text = (host: HTMLElement, testid: string): string | null => q(host, testid)?.textContent ?? null
const focusables = (root: ParentNode | null): Element[] => [...(root?.querySelectorAll('button, a, input, select, textarea, [tabindex]') ?? [])]
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
}
const cjk = /[\u3400-\u9fff\uf900-\ufaff]/

afterEach(() => {
  for (const host of hosts) render(null, host)
  hosts.length = 0
  delete (window as { dshPixel?: unknown }).dshPixel
  document.body.innerHTML = ''
})

describe('DailyNewsPanel > 今天四栏', () => {
  it('根为 role=dialog 带可读名称；昨日收成按村民分组（名称、数量、目标前 40 字）、未归属组排最后；每栏是带 aria-label 与 h3 的 section', async () => {
    const { host } = mountPanel({ pending: { total: 3, earliestAt: NOW - 90 * MINUTE } })
    await flush()
    const panel = q(host, 'daily-news-panel')
    expect(panel?.tagName).toBe('SECTION')
    expect(panel?.className).toContain('pixel-panel')
    expect(panel?.getAttribute('role')).toBe('dialog')
    expect(panel?.getAttribute('aria-label')).toBe('小镇日报')
    expect(text(host, 'daily-news-date')).toBe('2026年12月20日')
    const harvest = q(host, 'daily-news-harvest')
    expect(harvest?.tagName).toBe('SECTION')
    expect(harvest?.getAttribute('aria-label')).toBe('昨日收成')
    expect(harvest?.getAttribute('data-day')).toBe(YESTERDAY)
    expect(harvest?.querySelector('h3')?.textContent).toBe('昨日收成')
    const groups = all(host, 'daily-news-harvest-group').map((el) => [el.dataset.botId, el.textContent])
    expect(groups).toEqual([
      ['bot-alice', 'Alice完成 2 个任务整理发布清单'],
      ['bot-bob', 'Bob完成 1 个任务修复登录问题'],
      ['', '未归属完成 1 个任务未归属的任务']
    ])
    expect(all(host, 'daily-news-goal').map((el) => el.textContent)).toEqual(['整理发布清单', '修复登录问题', '未归属的任务'])
    expect(q(host, 'daily-news-harvest-empty')).toBeNull()
    // 等你处理：总数 3、最早一项已等待 1 小时 30 分钟
    expect(q(host, 'daily-news-waiting')?.getAttribute('aria-label')).toBe('等你处理')
    expect(text(host, 'daily-news-pending-total')).toBe('共 3 项待处理')
    expect(text(host, 'daily-news-pending-wait')).toBe('最早一项已等待 1 小时 30 分钟')
    expect(host.querySelector('[data-testid="daily-news-waiting"] h3')?.textContent).toBe('等你处理')
  })

  it('今日日程：打开只调用一次 schedules {}，显示今天的数量与最近一条（本地 HH:MM + 标题；标题空白用未命名日程）；今天的数量不含明天的那条', async () => {
    const call = vi.fn<Call>(async () => ({ ok: true, value: SCHEDULES }))
    const { host } = mountPanel({}, call)
    await flush()
    await flush()
    expect(call).toHaveBeenCalledTimes(1)
    expect(call.mock.calls[0]).toEqual(['schedules', {}])
    expect(q(host, 'daily-news-schedule')?.getAttribute('aria-label')).toBe('今日日程')
    expect(text(host, 'daily-news-schedule-count')).toBe('今天有 2 项日程')
    expect(text(host, 'daily-news-schedule-nearest')).toBe('最近：00:40 周会')
    expect(q(host, 'daily-news-schedule-nearest')?.getAttribute('data-scheduled-at')).toBe(String(NOW + 10 * MINUTE))
  })

  it('小镇新闻：新解锁的心（村民名 + 升到的心数）与新解锁的项目（项目名）；没有新解锁时显示空态', async () => {
    const call = vi.fn<Call>(async () => ({ ok: true, value: SCHEDULES }))
    const { host } = mountPanel({ ledger: NEWS_LEDGER, ledgerTasks: NEWS_TASKS }, call)
    await flush()
    expect(q(host, 'daily-news-news')?.getAttribute('aria-label')).toBe('小镇新闻')
    expect(q(host, 'daily-news-news')?.querySelector('h3')?.textContent).toBe('小镇新闻')
    const heart = q(host, 'daily-news-heart')
    expect(heart?.dataset.botId).toBe('bot-alice')
    expect(heart?.dataset.hearts).toBe('1')
    expect(heart?.textContent).toBe('Alice 的好感度升到 1 颗心')
    expect(all(host, 'daily-news-heart')).toHaveLength(1)
    expect(all(host, 'daily-news-project').map((el) => [el.dataset.projectId, el.textContent])).toEqual([['fountain', '广场喷泉']])
    expect(q(host, 'daily-news-news-empty')).toBeNull()
    // 没有新解锁：空态
    const plain = mountPanel()
    await flush()
    expect(all(plain.host, 'daily-news-heart')).toHaveLength(0)
    expect(all(plain.host, 'daily-news-project')).toHaveLength(0)
    expect(text(plain.host, 'daily-news-news-empty')).toBe('昨日没有新解锁的好感度或小镇项目')
  })
})

describe('DailyNewsPanel > 最近 7 天与回看', () => {
  it('7 个日期按钮新 → 旧，今天带「今天」标注且 aria-pressed=true；点前一日回看只显示昨日收成与小镇新闻两栏并注记，不含等你处理与今日日程；再点今天回到四栏', async () => {
    const call = vi.fn<Call>(async () => ({ ok: true, value: SCHEDULES }))
    const { host } = mountPanel({ pending: { total: 2, earliestAt: NOW - 5 * MINUTE } }, call)
    await flush()
    await flush()
    const days = all(host, 'daily-news-day')
    expect(days.map((el) => el.dataset.day)).toEqual(['2026-12-20', '2026-12-19', '2026-12-18', '2026-12-17', '2026-12-16', '2026-12-15', '2026-12-14'])
    expect(days[0]?.textContent).toBe('12月20日（今天）')
    expect(days[1]?.textContent).toBe('12月19日')
    expect(days.map((el) => el.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false', 'false', 'false', 'false'])
    expect(days[0]?.parentElement?.getAttribute('role')).toBe('group')
    expect(days[0]?.parentElement?.getAttribute('aria-label')).toBe('最近 7 天')
    expect(q(host, 'daily-news-lookback-note')).toBeNull()
    ;(days[1] as HTMLButtonElement).click()
    await flush()
    expect(text(host, 'daily-news-date')).toBe('2026年12月19日')
    expect(all(host, 'daily-news-day').map((el) => el.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false', 'false', 'false', 'false', 'false'])
    expect(text(host, 'daily-news-lookback-note')).toBe('回看只显示昨日收成与小镇新闻')
    expect(q(host, 'daily-news-harvest')?.getAttribute('data-day')).toBe('2026-12-18')
    expect(q(host, 'daily-news-news')).not.toBeNull()
    expect(q(host, 'daily-news-waiting')).toBeNull()
    expect(q(host, 'daily-news-schedule')).toBeNull()
    // 回看不另调 schedules
    expect(call).toHaveBeenCalledTimes(1)
    ;(days[0] as HTMLButtonElement).click()
    await flush()
    expect(q(host, 'daily-news-lookback-note')).toBeNull()
    expect(q(host, 'daily-news-waiting')).not.toBeNull()
    expect(q(host, 'daily-news-schedule')).not.toBeNull()
    expect(text(host, 'daily-news-date')).toBe('2026年12月20日')
  })

  it('跨日后选中的日期滚出窗口：回到今天', async () => {
    let now = NOW
    const props = (): DailyNewsPanelProps => ({ lang: 'zh', now: () => now, zone, rooms: ROOMS, ledger, ledgerTasks, usage: USAGE, usageAvailable: true, projects: PROJECTS, pending: { total: 0, earliestAt: null }, onClose: () => {} })
    const host = document.createElement('div')
    document.body.appendChild(host)
    hosts.push(host)
    render(<DailyNewsPanel {...props()} />, host)
    await flush()
    ;(all(host, 'daily-news-day')[1] as HTMLButtonElement).click()
    await flush()
    expect(text(host, 'daily-news-date')).toBe('2026年12月19日')
    expect(q(host, 'daily-news-lookback-note')).not.toBeNull()
    // 拨钟 7 天：选中的 12-19 已不在最近 7 天里 → 回到今天 12-27，不再显示回看注记
    now = NOW + 7 * 24 * 60 * MINUTE
    render(<DailyNewsPanel {...props()} />, host)
    await flush()
    expect(q(host, 'daily-news-lookback-note')).toBeNull()
    expect(text(host, 'daily-news-date')).toBe('2026年12月27日')
    expect(all(host, 'daily-news-day').map((el) => el.dataset.day)).toEqual(['2026-12-27', '2026-12-26', '2026-12-25', '2026-12-24', '2026-12-23', '2026-12-22', '2026-12-21'])
    expect(all(host, 'daily-news-day').map((el) => el.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false', 'false', 'false', 'false'])
  })
})

describe('DailyNewsPanel > 空态与降级', () => {
  it('空态：昨日没有完成任务、没有待处理、今天没有日程各有空态文案；时长按天 / 小时 / 分钟 / 不到 1 分钟', async () => {
    const call = vi.fn<Call>(async () => ({ ok: true, value: { available: true, tasks: [] } }))
    const empty = ledgerOf([])
    const { host } = mountPanel({ ...empty, pending: { total: 0, earliestAt: null } }, call)
    await flush()
    await flush()
    expect(text(host, 'daily-news-harvest-empty')).toBe('昨日没有完成任务')
    expect(text(host, 'daily-news-pending-total')).toBe('共 0 项待处理')
    expect(host.querySelector('[data-testid="daily-news-waiting"] .pixel-panel__empty')?.textContent).toBe('现在没有待处理的委托')
    expect(q(host, 'daily-news-pending-wait')).toBeNull()
    expect(text(host, 'daily-news-schedule-count')).toBe('今天有 0 项日程')
    expect(host.querySelector('[data-testid="daily-news-schedule"] .pixel-panel__empty')?.textContent).toBe('今天没有日程')
    expect(q(host, 'daily-news-schedule-nearest')).toBeNull()
    // 时长：2 天 3 小时 / 3 小时 5 分钟 / 7 分钟 / 不到 1 分钟；时间戳在未来时钳到 0
    const cases: [number, string][] = [
      [NOW - (2 * 24 + 3) * 60 * MINUTE, '最早一项已等待 2 天 3 小时'],
      [NOW - (3 * 60 + 5) * MINUTE, '最早一项已等待 3 小时 5 分钟'],
      [NOW - 7 * MINUTE, '最早一项已等待 7 分钟'],
      [NOW - 20_000, '最早一项已等待 不到 1 分钟'],
      [NOW + 60 * MINUTE, '最早一项已等待 不到 1 分钟']
    ]
    for (const [earliestAt, expected] of cases) {
      render(null, host)
      const next = document.createElement('div')
      document.body.appendChild(next)
      hosts.push(next)
      render(<DailyNewsPanel lang="zh" now={() => NOW} zone={zone} rooms={ROOMS} ledger={ledger} ledgerTasks={ledgerTasks} usage={USAGE} usageAvailable={true} projects={PROJECTS} pending={{ total: 1, earliestAt }} onClose={() => {}} />, next)
      await flush()
      expect(text(next, 'daily-news-pending-wait'), String(earliestAt - NOW)).toBe(expected)
    }
  })

  it('今日日程的降级：加载中不显示该栏、加载后出现；available 为 false、不支持、失败与没有 call 时隐藏，不抛错', async () => {
    const slow = vi.fn<Call>(() => new Promise((resolve) => setTimeout(() => resolve({ ok: true, value: SCHEDULES }), 30)))
    const { host } = mountPanel({}, slow)
    expect(q(host, 'daily-news-schedule')).toBeNull()
    await new Promise((r) => setTimeout(r, 80))
    expect(q(host, 'daily-news-schedule')).not.toBeNull()
    render(null, host)
    const degraded: { label: string; respond: () => unknown }[] = [
      { label: 'disabled', respond: () => ({ ok: true, value: { available: false } }) },
      { label: 'unsupported', respond: () => ({ ok: false, code: 'bot/not-found' }) },
      { label: 'error', respond: () => ({ ok: false, code: 'x' }) },
      { label: 'error(throw)', respond: () => { throw new Error('boom') } }
    ]
    for (const { label, respond } of degraded) {
      const host2 = document.createElement('div')
      document.body.appendChild(host2)
      hosts.push(host2)
      const call = vi.fn<Call>(async () => respond())
      ;(window as unknown as { dshPixel?: unknown }).dshPixel = { call }
      render(<DailyNewsPanel lang="zh" now={() => NOW} zone={zone} rooms={ROOMS} ledger={ledger} ledgerTasks={ledgerTasks} usage={USAGE} usageAvailable={true} projects={PROJECTS} pending={{ total: 0, earliestAt: null }} onClose={() => {}} />, host2)
      await flush()
      expect(q(host2, 'daily-news-schedule'), label).toBeNull()
      expect(q(host2, 'daily-news-harvest'), `${label} 其余栏照常`).not.toBeNull()
    }
    // 没有 call
    const noCall = mountPanel()
    await flush()
    expect(q(noCall.host, 'daily-news-schedule')).toBeNull()
    expect(q(noCall.host, 'daily-news-panel')).not.toBeNull()
  })

  it('数据源降级：无账本不显示昨日收成；usage 不可用隐藏新解锁的心，项目表为空隐藏项目，两者皆无时隐藏整栏小镇新闻', async () => {
    const call = vi.fn<Call>(async () => ({ ok: true, value: SCHEDULES }))
    const { host } = mountPanel({ ledger: NEWS_LEDGER, ledgerTasks: NEWS_TASKS, usageAvailable: false }, call)
    await flush()
    expect(all(host, 'daily-news-heart')).toHaveLength(0)
    expect(q(host, 'daily-news-hearts')).toBeNull()
    expect(all(host, 'daily-news-project')).toHaveLength(1)
    const emptyProjects = mountPanel({ ledger: NEWS_LEDGER, ledgerTasks: NEWS_TASKS, projects: [] })
    await flush()
    expect(q(emptyProjects.host, 'daily-news-projects')).toBeNull()
    expect(all(emptyProjects.host, 'daily-news-heart')).toHaveLength(1)
    const neither = mountPanel({ ledger: NEWS_LEDGER, ledgerTasks: NEWS_TASKS, projects: [], usageAvailable: false })
    await flush()
    expect(q(neither.host, 'daily-news-news')).toBeNull()
    const noLedger = mountPanel({ ledger: null, ledgerTasks: null })
    await flush()
    expect(q(noLedger.host, 'daily-news-harvest')).toBeNull()
    expect(q(noLedger.host, 'daily-news-news')).toBeNull()
    expect(q(noLedger.host, 'daily-news-waiting')).not.toBeNull()
  })
})

describe('DailyNewsPanel > 无障碍与 English', () => {
  it('可聚焦元素只有关闭按钮与 7 个日期按钮，关闭按钮是第一个；点关闭调用 onClose；关闭按钮带可读名称', async () => {
    const { host, onClose } = mountPanel({}, async () => ({ ok: true, value: SCHEDULES }))
    await flush()
    await flush()
    const focusable = focusables(q(host, 'daily-news-panel'))
    expect(focusable.map((el) => el.getAttribute('data-testid'))).toEqual(['daily-news-close', ...Array.from({ length: 7 }, () => 'daily-news-day')])
    const close = q(host, 'daily-news-close') as HTMLButtonElement
    expect(close.tagName).toBe('BUTTON')
    expect(close.getAttribute('aria-label')).toBe('关闭')
    expect(close.textContent).toBe('×')
    expect(onClose).not.toHaveBeenCalled()
    close.click()
    expect(onClose).toHaveBeenCalledTimes(1)
    // 目标文本不是控件：不能聚焦
    for (const el of all(host, 'daily-news-goal')) expect(focusable).not.toContain(el)
  })

  it('English：标题、关闭、日期组、日期（含 Today）、栏目、空态、回看注记与等待时长都是英文且无 CJK（目标 / 日程标题 / Bot 名为数据）', async () => {
    const call = vi.fn<Call>(async () => ({ ok: true, value: SCHEDULES }))
    const { host, onClose } = mountPanel({ lang: 'en', ledger: NEWS_LEDGER, ledgerTasks: NEWS_TASKS, pending: { total: 2, earliestAt: NOW - 90 * MINUTE } }, call)
    await flush()
    await flush()
    const panel = q(host, 'daily-news-panel')
    expect(panel?.getAttribute('aria-label')).toBe('Town Daily News')
    expect(text(host, 'daily-news-date')).toBe('Dec 20, 2026')
    expect(all(host, 'daily-news-day').map((el) => el.textContent)).toEqual(['Dec 20 (Today)', 'Dec 19', 'Dec 18', 'Dec 17', 'Dec 16', 'Dec 15', 'Dec 14'])
    expect(all(host, 'daily-news-day')[0]?.parentElement?.getAttribute('aria-label')).toBe('Last 7 days')
    expect(text(host, 'daily-news-close')).toBe('×')
    expect(q(host, 'daily-news-close')?.getAttribute('aria-label')).toBe('Close')
    expect(q(host, 'daily-news-harvest')?.getAttribute('aria-label')).toBe("Yesterday's harvest")
    expect(q(host, 'daily-news-harvest')?.querySelector('h3')?.textContent).toBe("Yesterday's harvest")
    expect(all(host, 'daily-news-harvest-group').map((el) => el.textContent)).toEqual(['Alice2 tasks completed整理发布清单', 'Bob1 task completed修复登录问题', 'Unassigned1 task completed未归属的任务'])
    expect(q(host, 'daily-news-waiting')?.querySelector('h3')?.textContent).toBe('Waiting for you')
    expect(text(host, 'daily-news-pending-total')).toBe('2 items waiting')
    expect(text(host, 'daily-news-pending-wait')).toBe('The oldest has been waiting 1h 30m')
    expect(q(host, 'daily-news-schedule')?.querySelector('h3')?.textContent).toBe("Today's schedule")
    expect(text(host, 'daily-news-schedule-count')).toBe('2 schedules today')
    expect(text(host, 'daily-news-schedule-nearest')).toBe('Next: 00:40 周会') // 日程标题是数据
    expect(q(host, 'daily-news-news')?.querySelector('h3')?.textContent).toBe('Town news')
    expect(text(host, 'daily-news-heart')).toBe('Alice reached 1 heart')
    expect(text(host, 'daily-news-project')).toBe('Plaza fountain')
    // 回看注记与空态
    ;(all(host, 'daily-news-day')[2] as HTMLButtonElement).click()
    await flush()
    expect(text(host, 'daily-news-lookback-note')).toBe("Looking back shows only yesterday's harvest and town news")
    expect(text(host, 'daily-news-date')).toBe('Dec 18, 2026')
    // 回看 12-18：收成日 12-17 只有账本里仍在、当前任务表里已没有的记录 → 只计数量、不列目标
    expect(q(host, 'daily-news-harvest-empty')).toBeNull()
    expect(all(host, 'daily-news-harvest-group').map((el) => el.textContent)).toEqual(['Alice4 tasks completed', 'Bob3 tasks completed'])
    expect(all(host, 'daily-news-goal')).toHaveLength(0)
    expect(text(host, 'daily-news-news-empty')).toBe('No new hearts or town projects yesterday')
    expect(onClose).not.toHaveBeenCalled()
    // 界面模板无 CJK：目标 / 日程标题是中文数据，这里逐项只核对模板自己的文字与可读名称
    const templateNodes = [
      panel,
      q(host, 'daily-news-harvest')?.querySelector('h3'),
      q(host, 'daily-news-waiting')?.querySelector('h3'),
      q(host, 'daily-news-schedule')?.querySelector('h3'),
      q(host, 'daily-news-news')?.querySelector('h3'),
      q(host, 'daily-news-date'),
      q(host, 'daily-news-lookback-note'),
      q(host, 'daily-news-harvest-empty'),
      q(host, 'daily-news-news-empty'),
      ...all(host, 'daily-news-day'),
      ...all(host, 'daily-news-heart'),
      ...all(host, 'daily-news-project'),
      ...all(host, 'daily-news-harvest-group').map((el) => el.querySelector('.pixel-daily-news__count') ?? el),
      q(host, 'daily-news-pending-total'),
      q(host, 'daily-news-pending-wait'),
      q(host, 'daily-news-schedule-count')
    ]
    for (const el of templateNodes) {
      expect(el?.textContent ?? '', `CJK text <${el?.getAttribute('data-testid') ?? el?.tagName}>`).not.toMatch(cjk)
      expect(el?.getAttribute('aria-label') ?? '', 'CJK aria').not.toMatch(cjk)
    }
    // 四栏 section 的可读名称
    for (const testid of ['daily-news-harvest', 'daily-news-waiting', 'daily-news-schedule', 'daily-news-news']) expect(q(host, testid)?.getAttribute('aria-label') ?? '', `${testid} aria`).not.toMatch(cjk)
    expect(host.textContent ?? '').not.toContain('小镇日报')
    expect(host.textContent ?? '').not.toContain('昨天')
    for (const key of ['dailyNewsTitle', 'dailyNewsClose', 'dailyNewsDaysLabel', 'dailyNewsLookbackNote', 'dailyNewsHarvestHeading', 'dailyNewsPendingHeading', 'dailyNewsScheduleHeading', 'dailyNewsNewsHeading', 'dailyNewsHarvestEmpty', 'dailyNewsUnassigned', 'dailyNewsPendingNone', 'dailyNewsSchedulesNone', 'dailyNewsUntitled', 'dailyNewsNewsEmpty', 'mailboxLabel', 'avatarMailbox'] as const) {
      expect(SHELL_STRINGS.en[key], key).not.toMatch(cjk)
      expect(SHELL_STRINGS.zh[key], key).not.toBe(SHELL_STRINGS.en[key])
    }
    expect(SHELL_STRINGS.en.dailyNewsHarvestEmpty).toBe('No tasks were completed yesterday')
    expect(SHELL_STRINGS.en.dailyNewsPendingNone).toBe('Nothing is waiting for you')
    expect(SHELL_STRINGS.en.dailyNewsSchedulesNone).toBe('No schedules today')
  })
})
