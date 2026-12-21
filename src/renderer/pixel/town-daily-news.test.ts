import { describe, expect, it } from 'vitest'
import { buildNeedsYou, type NeedsYou } from './shell'
import {
  DAILY_NEWS_DAYS,
  DAILY_NEWS_GOAL_LIMIT,
  DAILY_NEWS_VERSION,
  DAILY_READ_STORAGE_PREFIX,
  MAILBOX_FLAG_TILE,
  MAILBOX_TILE,
  buildDailyNews,
  dailyReadStorageKey,
  earliestPendingAt,
  isDailyNewsUnread,
  mailboxCell,
  mailboxInteractables,
  mailboxRect,
  mailboxTile,
  previousDayKey,
  readDailyNewsReadDay,
  recentNewsDays,
  truncateGoal,
  writeDailyNewsReadDay,
  type DailyNewsInput
} from './town-daily-news'
import { calendarVisibleTasks } from './town-calendar'
import { parseTownProjects, type TownProject } from './town-development'
import { heartCount } from './town-friendship'
import { codepointCompare, type LedgerStorage, type LedgerTaskRecord, localDayKey, type TownLedger, usageBotDays } from './town-ledger'

// 小镇日报纯逻辑（pixel-town-daily-news）：日界按注入时区的 0 点、最近 7 天、已读只存日期、信箱位置、等你处理最早时间戳，
// 以及四栏的确定性推算与降级——全部注入 now / timeZone，不读墙钟，不写存储。

function memoryStorage(initial: Record<string, string> = {}): LedgerStorage & { data: Map<string, string>; writes: number } {
  const store = {
    data: new Map(Object.entries(initial)),
    writes: 0,
    getItem(key: string): string | null {
      return store.data.get(key) ?? null
    },
    setItem(key: string, value: string): void {
      store.writes += 1
      store.data.set(key, value)
    }
  }
  return store
}

const throwingStorage = (phase: 'get' | 'set' | 'both'): LedgerStorage & { sets: number } => ({
  sets: 0,
  getItem(): string | null {
    if (phase !== 'set') throw new Error('storage unavailable')
    return null
  },
  setItem(): void {
    if (phase !== 'get') throw new Error('quota exceeded')
  }
})

const HOST_A = 'a'.repeat(64)
const HOST_B = 'b'.repeat(64)
const zone = 'Asia/Shanghai'
/** 2026-12-20 00:30（Asia/Shanghai）= 2026-12-19T16:30Z。 */
const NOW = Date.UTC(2026, 11, 19, 16, 30)
const TODAY = '2026-12-20'
const YESTERDAY = '2026-12-19'
const TWO_DAYS_AGO = '2026-12-18'

describe('town-daily-news > 日界与日历算术', () => {
  it('日界按注入时区的 0 点：同一时刻在不同时区可属不同日（Asia/Shanghai 的 00:00 / 23:59 分属两日，UTC 前一日 16:00 是本地 00:00）', () => {
    const shanghaiMidnight = Date.UTC(2026, 11, 19, 16, 0)
    expect(localDayKey(shanghaiMidnight, zone)).toBe('2026-12-20')
    expect(localDayKey(shanghaiMidnight, 'UTC')).toBe('2026-12-19')
    const shanghaiLastMinute = Date.UTC(2026, 11, 20, 15, 59, 59)
    expect(localDayKey(shanghaiLastMinute, zone)).toBe('2026-12-20')
    expect(localDayKey(shanghaiLastMinute + 1000, zone)).toBe('2026-12-21')
    // 跨时区：上海 2026-12-20 00:30 在纽约还是 12-19
    expect(localDayKey(NOW, zone)).toBe(TODAY)
    expect(localDayKey(NOW, 'America/New_York')).toBe(YESTERDAY)
  })

  it('previousDayKey 用纯日期减 1 天：跨月、跨年与闰年正确，非法日键返回空串', () => {
    expect(previousDayKey('2026-03-01')).toBe('2026-02-28')
    expect(previousDayKey('2024-03-01')).toBe('2024-02-29')
    expect(previousDayKey('2026-01-01')).toBe('2025-12-31')
    expect(previousDayKey('2025-12-31')).toBe('2025-12-30')
    expect(previousDayKey('2026-12-20')).toBe(YESTERDAY)
    for (const bad of ['', 'x', '2026-2-3', '2026-02-30', '2026-13-01', '20261220', ' 2026-12-19']) expect(previousDayKey(bad), JSON.stringify(bad)).toBe('')
  })

  it('recentNewsDays 返回今天与前 6 天共 7 个日键（新 → 旧），跨年也正确；今天非法时为空数组', () => {
    expect(DAILY_NEWS_DAYS).toBe(7)
    expect(recentNewsDays(TODAY)).toEqual(['2026-12-20', '2026-12-19', '2026-12-18', '2026-12-17', '2026-12-16', '2026-12-15', '2026-12-14'])
    expect(recentNewsDays('2026-01-03')).toEqual(['2026-01-03', '2026-01-02', '2026-01-01', '2025-12-31', '2025-12-30', '2025-12-29', '2025-12-28'])
    expect(recentNewsDays(TODAY, 3)).toHaveLength(3)
    expect(recentNewsDays('bad')).toEqual([])
  })

  it('发布日的昨日收成日随注入时区变：同一 now 在上海发布日是 12-20（收成 12-19），在 UTC 发布日是 12-19（收成 12-18）', () => {
    const ledgerTasks: Record<string, LedgerTaskRecord> = {
      't-sh': { botId: 'bot-a', roomId: 'room-1', date: YESTERDAY },
      't-utc': { botId: 'bot-a', roomId: 'room-1', date: TWO_DAYS_AGO }
    }
    const ledger: TownLedger = { totalCompleted: 2, byBot: { 'bot-a': { completed: 2, interactionDays: 0 } }, byDay: { [YESTERDAY]: 1, [TWO_DAYS_AGO]: 1 } }
    const base = { now: NOW, rooms: [], ledger, ledgerTasks, usage: null, usageAvailable: false, projects: [], pending: null, schedules: null, live: true }
    const inShanghai = buildDailyNews({ ...base, dayKey: localDayKey(NOW, zone), timeZone: zone })
    const inUtc = buildDailyNews({ ...base, dayKey: localDayKey(NOW, 'UTC'), timeZone: 'UTC' })
    expect(inShanghai.dayKey).toBe(TODAY)
    expect(inShanghai.harvest?.day).toBe(YESTERDAY)
    expect(inShanghai.harvest?.total).toBe(1)
    expect(inUtc.dayKey).toBe(YESTERDAY)
    expect(inUtc.harvest?.day).toBe(TWO_DAYS_AGO)
    expect(inUtc.harvest?.total).toBe(1)
  })
})

describe('town-daily-news > 已读存储', () => {
  it('键名为 dsh.pixel.dailyNewsRead.<hostId>，值恰为 {version:1, day}；A / B 互不可见', () => {
    expect(DAILY_READ_STORAGE_PREFIX).toBe('dsh.pixel.dailyNewsRead.')
    expect(DAILY_NEWS_VERSION).toBe(1)
    expect(dailyReadStorageKey(HOST_A)).toBe(`dsh.pixel.dailyNewsRead.${HOST_A}`)
    const storage = memoryStorage()
    expect(writeDailyNewsReadDay(storage, HOST_A, TODAY)).toBe(true)
    expect(storage.writes).toBe(1)
    expect(storage.data.get(dailyReadStorageKey(HOST_A))).toBe(JSON.stringify({ version: 1, day: TODAY }))
    expect(readDailyNewsReadDay(storage, HOST_A)).toBe(TODAY)
    // 另一主机看不到 A 的已读
    expect(readDailyNewsReadDay(storage, HOST_B)).toBeNull()
    expect(writeDailyNewsReadDay(storage, HOST_B, YESTERDAY)).toBe(true)
    expect(readDailyNewsReadDay(storage, HOST_B)).toBe(YESTERDAY)
    expect(readDailyNewsReadDay(storage, HOST_A)).toBe(TODAY)
    // 键里只有前缀与主机哈希，不含主机名或 URL
    expect([...storage.data.keys()].every((key) => key.startsWith(DAILY_READ_STORAGE_PREFIX))).toBe(true)
  })

  it('缺失、损坏 JSON、旧版本、多余键、缺键、day 形状不符都按未读（null）', () => {
    const key = dailyReadStorageKey(HOST_A)
    const bad = [
      undefined,
      '',
      '{',
      'null',
      '[]',
      '"2026-12-20"',
      JSON.stringify({ version: 2, day: TODAY }),
      JSON.stringify({ version: 1 }),
      JSON.stringify({ day: TODAY }),
      JSON.stringify({ version: 1, day: TODAY, extra: 1 }),
      JSON.stringify({ version: '1', day: TODAY }),
      JSON.stringify({ version: 1, day: '2026/12/20' }),
      JSON.stringify({ version: 1, day: 20261220 }),
      JSON.stringify({ version: 1, day: null })
    ]
    for (const raw of bad) {
      const storage = memoryStorage(raw === undefined ? {} : { [key]: raw as string })
      expect(readDailyNewsReadDay(storage, HOST_A), JSON.stringify(raw)).toBeNull()
    }
    expect(readDailyNewsReadDay(memoryStorage({ [key]: JSON.stringify({ version: 1, day: TODAY }) }), HOST_A)).toBe(TODAY)
  })

  it('不存在的日历日按未读（null）：day 形如 YYYY-MM-DD 但不是真实日期（2 月 30 / 31 日、4 月 31 日、13 月、平年 2 月 29 日、0 月与 32 日）；闰年 2 月 29 日合法', () => {
    const key = dailyReadStorageKey(HOST_A)
    for (const day of ['2026-02-30', '2026-02-31', '2026-04-31', '2026-13-01', '2027-02-29', '2026-00-10', '2026-12-32']) {
      const storage = memoryStorage({ [key]: JSON.stringify({ version: 1, day }) })
      expect(readDailyNewsReadDay(storage, HOST_A), day).toBeNull()
    }
    const leap = memoryStorage({ [key]: JSON.stringify({ version: 1, day: '2028-02-29' }) })
    expect(readDailyNewsReadDay(leap, HOST_A)).toBe('2028-02-29')
  })

  it('非法 hostId 不读不写；存储抛错静默；值未变返回 false 且不重复写', () => {
    const storage = memoryStorage()
    for (const badHost of ['', '   ', 'host/with/slash', 'host:port', null, undefined, 7]) {
      expect(writeDailyNewsReadDay(storage, badHost as string, TODAY), String(badHost)).toBe(false)
      expect(readDailyNewsReadDay(storage, badHost as string), String(badHost)).toBeNull()
    }
    expect(storage.writes).toBe(0)
    // 日期非法也不写
    expect(writeDailyNewsReadDay(storage, HOST_A, '2026-02-30')).toBe(false)
    expect(writeDailyNewsReadDay(storage, HOST_A, 'yesterday')).toBe(false)
    expect(storage.writes).toBe(0)
    // 抛错：读按未读、写返回 false，都不向外抛
    expect(readDailyNewsReadDay(throwingStorage('both'), HOST_A)).toBeNull()
    expect(readDailyNewsReadDay(throwingStorage('set'), HOST_A)).toBeNull()
    const failing = throwingStorage('set')
    expect(writeDailyNewsReadDay(failing, HOST_A, TODAY)).toBe(false)
    expect(writeDailyNewsReadDay(throwingStorage('get'), HOST_A, TODAY)).toBe(false)
    // 值未变：第二次写返回 false 且不再调用 setItem
    const once = memoryStorage()
    expect(writeDailyNewsReadDay(once, HOST_A, TODAY)).toBe(true)
    expect(once.writes).toBe(1)
    expect(writeDailyNewsReadDay(once, HOST_A, TODAY)).toBe(false)
    expect(once.writes).toBe(1)
    expect(writeDailyNewsReadDay(once, HOST_A, YESTERDAY)).toBe(true)
    expect(once.writes).toBe(2)
  })

  it('未读判断：已读日期等于今日为已读；不等于今日（含昨日、未来日期、无记录）为未读', () => {
    expect(isDailyNewsUnread(TODAY, TODAY)).toBe(false)
    expect(isDailyNewsUnread(YESTERDAY, TODAY)).toBe(true)
    expect(isDailyNewsUnread('2026-12-21', TODAY)).toBe(true)
    expect(isDailyNewsUnread(null, TODAY)).toBe(true)
    expect(isDailyNewsUnread('', TODAY)).toBe(true)
  })
})

describe('town-daily-news > 信箱位置、瓦片与化身交互物', () => {
  const area = (width: number, x = 2, y = 3) => ({ openArea: { x, y, width, height: 4 } })
  // 退化输入的布局替身：只满足「可以传给位置函数」的形状
  type Layout = Parameters<typeof mailboxCell>[0]

  it('mailboxCell 是开放区顶行 W-2 格：宽 5 为 x=3、宽 6 为 x=4；宽 1 候选格落在开放区外、宽 2 撞社区告示、宽 3 / 4 撞公告栏，都省略', () => {
    expect(mailboxCell(area(5))).toEqual({ x: 2 + 5 - 2, y: 3 })
    expect(mailboxCell(area(6, 0, 0))).toEqual({ x: 4, y: 0 })
    expect(mailboxCell(area(7, 10, 5))).toEqual({ x: 15, y: 5 })
    // 宽 2：W-2=0 与社区告示牌（最左格）重叠
    expect(mailboxCell(area(2))).toBeNull()
    // 宽 3：W-2=1 与公告栏（0–1）重叠
    expect(mailboxCell(area(3))).toBeNull()
    // 宽 4：W-2=2 与公告栏（1–2）重叠
    expect(mailboxCell(area(4))).toBeNull()
    // 宽 1：候选格在开放区左边界之外
    expect(mailboxCell(area(1))).toBeNull()
  })

  it('缺 openArea、openArea 为 null、高度为 0 或没有布局时不生成信箱', () => {
    expect(mailboxCell(undefined)).toBeNull()
    expect(mailboxCell(null)).toBeNull()
    expect(mailboxCell({} as Layout)).toBeNull()
    expect(mailboxCell({ openArea: undefined } as unknown as Layout)).toBeNull()
    expect(mailboxCell({ openArea: null } as unknown as Layout)).toBeNull()
    expect(mailboxCell({ openArea: { x: 2, y: 3, width: 5, height: 0 } })).toBeNull()
  })

  it('mailboxTile 两态；mailboxRect 是信箱格的 16×16 世界像素矩形；mailboxInteractables 与信箱格同格、动作 open-mailbox、提示 avatarMailbox', () => {
    expect(MAILBOX_TILE).toBe('town-mailbox')
    expect(MAILBOX_FLAG_TILE).toBe('town-mailbox-flag')
    expect(mailboxTile(true)).toBe(MAILBOX_FLAG_TILE)
    expect(mailboxTile(false)).toBe(MAILBOX_TILE)
    // 开放区 x=2、宽 5：信箱格 x = 2 + 5 − 2 = 5
    expect(mailboxRect(area(5))).toEqual({ x: 5 * 16, y: 3 * 16, width: 16, height: 16 })
    expect(mailboxRect(area(3))).toBeNull()
    expect(mailboxInteractables(area(5))).toEqual([{ id: 'mailbox', cell: { x: 5, y: 3 }, prompt: 'avatarMailbox', action: { type: 'open-mailbox' } }])
    expect(mailboxCell(area(5))).toEqual(mailboxInteractables(area(5))[0]?.cell)
    expect(mailboxInteractables(area(4))).toEqual([])
    expect(mailboxInteractables(undefined)).toEqual([])
  })
})

describe('town-daily-news > 等你处理最早时间戳', () => {
  it('earliestPendingAt 取全部条目里有限且大于 0 的最小时间戳；null、字符串、0、负数、NaN、无穷都不参与，没有合法值时为 null', () => {
    const needsYou = (ats: unknown[]): NeedsYou => ({ total: ats.length, sections: [{ kind: 'mixed', items: ats.map((at, index) => ({ kind: 'k', botId: null, chatId: 'c', chatKind: 'bot', title: 't', summary: '', at: at as number | null })) }] })
    expect(earliestPendingAt(needsYou([500, null, 120, 'x', 300]))).toBe(120)
    expect(earliestPendingAt(needsYou([0, -3, Number.NaN, Number.POSITIVE_INFINITY, null, undefined]))).toBeNull()
    expect(earliestPendingAt(needsYou([]))).toBeNull()
    expect(earliestPendingAt({ total: 0, sections: [] })).toBeNull()
    expect(earliestPendingAt(null)).toBeNull()
    expect(earliestPendingAt(undefined)).toBeNull()
    // 多个分节都参与
    const multi: NeedsYou = {
      total: 3,
      sections: [
        { kind: 'approval', items: [{ kind: 'approval', botId: null, chatId: 'c', chatKind: 'bot', title: 't', summary: '', at: 900 }] },
        { kind: 'question', items: [{ kind: 'question', botId: null, chatId: 'c', chatKind: 'bot', title: 't', summary: '', at: null }] },
        { kind: 'secret', items: [{ kind: 'secret', botId: null, chatId: 'c', chatKind: 'bot', title: 't', summary: '', at: 900 - 1 }] }
      ]
    }
    expect(earliestPendingAt(multi)).toBe(899)
  })

  it('与公告栏同一选择器 buildNeedsYou 对接：最早时间戳是各来源时间戳里最小的那个', () => {
    const T0 = 1_700_000_000_000
    const needsYou = buildNeedsYou(
      { bots: [], rooms: [], sections: [], agents: [], secretRequests: { 'bot-a': [{ name: 'K', askedAt: T0 + 500 }] } },
      { work: { approvals: [{ roomId: 'room-1', tool: 'bash', at: T0 + 100 }] }, userQuestions: { 's': [{ question: 'q', askedAt: T0 + 900 }] } }
    )
    expect(needsYou.total).toBe(3)
    expect(earliestPendingAt(needsYou)).toBe(T0 + 100)
  })
})

// —— buildDailyNews 四栏 ——

const PROJECTS: readonly TownProject[] = parseTownProjects({
  schema: 'pixel-office-town-projects/v1',
  projects: [
    { id: 'fountain', nameKey: 'townProjectFountain', placement: 'plaza-bottom-center', threshold: 10, tiles: ['town-fountain'] },
    { id: 'slabs', nameKey: 'townProjectSlabs', placement: 'main-road-row', threshold: 30, tiles: ['town-slab-straight'] },
    { id: 'lamps', nameKey: 'townProjectLamps', placement: 'lamp-cells', threshold: 60, tiles: ['town-lamp-lit'] },
    { id: 'flowerbeds', nameKey: 'townProjectFlowerbeds', placement: 'plaza-bottom-corners', threshold: 100, tiles: ['town-flowerbed'] },
    { id: 'signs', nameKey: 'townProjectSigns', placement: 'building-sign-rows', threshold: 150, tiles: ['town-sign-gold'] },
    { id: 'arch', nameKey: 'townProjectArch', placement: 'main-road-entry', threshold: 250, tiles: ['town-arch-left', 'town-arch-right'] }
  ]
})

interface TaskFixture {
  readonly id: string
  readonly botId: string | null
  readonly date: string
  readonly goal?: string
}

/** 按夹具生成账本任务记录与账本输出（byDay / byBot 与 computeTownLedger 同口径）。 */
function ledgerOf(tasks: readonly TaskFixture[], usage: unknown): { ledger: TownLedger; ledgerTasks: Record<string, LedgerTaskRecord> } {
  const ledgerTasks: Record<string, LedgerTaskRecord> = {}
  const byDay: Record<string, number> = {}
  const completed = new Map<string, number>()
  for (const task of tasks) {
    ledgerTasks[task.id] = { botId: task.botId, roomId: 'room-1', date: task.date }
    byDay[task.date] = (byDay[task.date] ?? 0) + 1
    if (task.botId !== null) completed.set(task.botId, (completed.get(task.botId) ?? 0) + 1)
  }
  const days = new Map<string, Set<string>>()
  for (const row of usageBotDays(usage)) {
    const set = days.get(row.botId)
    if (set === undefined) days.set(row.botId, new Set([row.date]))
    else set.add(row.date)
  }
  const byBot: Record<string, { completed: number; interactionDays: number }> = {}
  for (const botId of [...new Set([...completed.keys(), ...days.keys()])].sort(codepointCompare)) {
    const entry = { completed: completed.get(botId) ?? 0, interactionDays: days.get(botId)?.size ?? 0 }
    if (entry.completed === 0 && entry.interactionDays === 0) continue
    byBot[botId] = entry
  }
  return { ledger: { totalCompleted: tasks.length, byBot, byDay }, ledgerTasks }
}

function roomsOf(tasks: readonly { id: string; goal?: string }[]): unknown {
  return [{ id: 'room-1', tasks: Object.fromEntries(tasks.map((task) => [task.id, { id: task.id, goal: task.goal, status: 'done' }])) }]
}

/** usage 应答：owners 里每个 Bot 一项，rows 的 (hour, owner, kind, calls) 由调用方给。 */
function usageOf(rows: readonly [string, string, 'chat' | 'group', number][]): unknown {
  const owners = [...new Set(rows.map((row) => row[1]))]
  const kinds = ['chat', 'group']
  return {
    owners: owners.map((id) => ({ kind: 'bot', id })),
    models: ['m'],
    kinds,
    rows: rows.map(([hour, botId, kind, calls]) => [hour, owners.indexOf(botId), 0, kinds.indexOf(kind), 1, 0, 0, 1, calls])
  }
}

const HOUR = (date: string, hour: number): string => `${date} ${String(hour).padStart(2, '0')}`

const HARVEST_TASKS: readonly TaskFixture[] = [
  { id: 't-alice-long', botId: 'bot-alice', date: YESTERDAY },
  { id: 't-alice-nogoal', botId: 'bot-alice', date: YESTERDAY },
  { id: 't-bob-1', botId: 'bot-bob', date: YESTERDAY },
  { id: 't-nobody-1', botId: null, date: YESTERDAY },
  { id: 't-carol-old', botId: 'bot-carol', date: TWO_DAYS_AGO }
]
const LONG_GOAL = '𠀀'.repeat(DAILY_NEWS_GOAL_LIMIT + 3)
const HARVEST_ROOMS = roomsOf([
  { id: 't-alice-long', goal: `  ${LONG_GOAL}  ` },
  // t-alice-nogoal 不在当前任务里：账本里仍在、远端已清理，只计数量
  { id: 't-bob-1', goal: '  把  发布\r\n\t清单   整理好  ' },
  { id: 't-nobody-1', goal: '未归属任务' },
  { id: 't-carol-old', goal: '旧任务' }
])

interface NewsCase {
  readonly name: string
  readonly tasks: readonly TaskFixture[]
  readonly usage: unknown
  readonly byDay: Record<string, number>
  readonly expectedHearts: readonly { botId: string; from: number; to: number }[]
  readonly expectedProjects: readonly string[]
}

const NEWS_CASES: readonly NewsCase[] = [
  {
    name: '任务逐日累计、往来日逐日去重与封顶 10：发布日前一日新解锁的心按 botId 码点序列出',
    tasks: [
      ...[1, 2, 3, 4].map((n): TaskFixture => ({ id: `t-alice-${n}`, botId: 'bot-alice', date: '2026-12-17' })),
      { id: 't-alice-5', botId: 'bot-alice', date: YESTERDAY },
      // carol：D-2 及以前 45 个（9 心），D-1 再 5 个 → 100 点封顶 10 心
      ...Array.from({ length: 45 }, (_, index): TaskFixture => ({ id: `t-carol-${String(index).padStart(2, '0')}`, botId: 'bot-carol', date: '2026-12-17' })),
      ...Array.from({ length: 5 }, (_, index): TaskFixture => ({ id: `t-carol-y${index}`, botId: 'bot-carol', date: YESTERDAY })),
      // dave：只有今天的任务，不在 D-1 之前，不升心
      { id: 't-dave-1', botId: 'bot-dave', date: TODAY },
      // erin：D-2 前就完成 2 个，D-1 没有变化
      { id: 't-erin-1', botId: 'bot-erin', date: '2026-12-16' },
      { id: 't-erin-2', botId: 'bot-erin', date: '2026-12-16' }
    ],
    usage: usageOf([
      // bob：D-2 及以前 9 个往来日（9 点），D-1 两条同行日去重为 1 天 → 10 点 → 1 心
      ...Array.from({ length: 9 }, (_, index): [string, string, 'chat' | 'group', number] => [HOUR(`2026-12-${String(9 + index).padStart(2, '0')}`, 10), 'bot-bob', 'group', 1]),
      [HOUR(YESTERDAY, 9), 'bot-bob', 'chat', 3],
      [HOUR(YESTERDAY, 21), 'bot-bob', 'chat', 1],
      // dave 的往来日全在 D-1 之后（含今天）：不计入
      [HOUR(TODAY, 8), 'bot-dave', 'chat', 1],
      [HOUR('2026-12-21', 8), 'bot-dave', 'chat', 1]
    ]),
    byDay: { '2026-12-16': 2, '2026-12-17': 50, [YESTERDAY]: 6, [TODAY]: 1 },
    expectedHearts: [
      { botId: 'bot-alice', from: 0, to: 1 },
      { botId: 'bot-bob', from: 0, to: 1 },
      { botId: 'bot-carol', from: 9, to: 10 }
    ],
    expectedProjects: []
  },
  {
    name: '心按点数档位升：19 点 → 20 点跨到 2 心；没有跨档的 Bot 不列出',
    tasks: [
      ...Array.from({ length: 9 }, (_, index): TaskFixture => ({ id: `t-a${index}`, botId: 'bot-a', date: '2026-12-17' })),
      { id: 't-a10', botId: 'bot-a', date: YESTERDAY },
      { id: 't-b1', botId: 'bot-b', date: YESTERDAY }
    ],
    usage: usageOf([[HOUR('2026-12-17', 10), 'bot-a', 'chat', 1]]),
    byDay: { '2026-12-17': 20, [YESTERDAY]: 2 },
    // bot-a：D-2 前 9 任务 + 1 往来日 = 19 点（1 心）→ D-1 再 1 任务 = 21 点（2 心）
    expectedHearts: [{ botId: 'bot-a', from: 1, to: 2 }],
    expectedProjects: []
  }
]

describe('town-daily-news > buildDailyNews 四栏', () => {
  it('常量与目标截断：去首尾、连续空白压为单空格，取前 40 个码点，超长加省略号（按码点不按 UTF-16 码元）', () => {
    expect(DAILY_NEWS_GOAL_LIMIT).toBe(40)
    expect(truncateGoal('  把  发布\r\n\t清单   整理好  ')).toBe('把 发布 清单 整理好')
    expect(truncateGoal('a'.repeat(40))).toBe('a'.repeat(40))
    expect(truncateGoal('a'.repeat(41))).toBe(`${'a'.repeat(40)}…`)
    const astral = truncateGoal('𠀀'.repeat(41))
    expect(Array.from(astral)).toHaveLength(41)
    expect(Array.from(astral).slice(0, -1).every((point) => point === '𠀀')).toBe(true)
    expect(astral.endsWith('…')).toBe(true)
    expect(truncateGoal('')).toBe('')
    expect(truncateGoal('   \n ')).toBe('')
  })

  it('昨日收成：只取发布日前一日的账本记录，按 botId 分组、未归属组排最后、组内按 task id 码点序；目标缺失或远端已清理只计数量', () => {
    const { ledger, ledgerTasks } = ledgerOf(HARVEST_TASKS, null)
    const issue = buildDailyNews({ dayKey: TODAY, now: NOW, timeZone: zone, rooms: HARVEST_ROOMS, ledger, ledgerTasks, usage: null, usageAvailable: false, projects: PROJECTS, pending: null, schedules: null, live: true })
    expect(issue.dayKey).toBe(TODAY)
    expect(issue.harvest).toEqual({
      day: YESTERDAY,
      total: 4,
      groups: [
        { botId: 'bot-alice', count: 2, goals: [{ taskId: 't-alice-long', text: `${'𠀀'.repeat(40)}…` }] },
        { botId: 'bot-bob', count: 1, goals: [{ taskId: 't-bob-1', text: '把 发布 清单 整理好' }] },
        { botId: null, count: 1, goals: [{ taskId: 't-nobody-1', text: '未归属任务' }] }
      ]
    })
    // 同组多个目标按 task id 码点序
    const many: readonly TaskFixture[] = ['t-c', 't-a', 't-b'].map((id) => ({ id, botId: 'bot-x', date: YESTERDAY }))
    const second = ledgerOf(many, null)
    const issue2 = buildDailyNews({ dayKey: TODAY, now: NOW, timeZone: zone, rooms: roomsOf(many.map((task) => ({ id: task.id, goal: task.id }))), ledger: second.ledger, ledgerTasks: second.ledgerTasks, usage: null, usageAvailable: false, projects: PROJECTS, pending: null, schedules: null, live: true })
    expect(issue2.harvest?.groups[0]?.goals.map((goal) => goal.taskId)).toEqual(['t-a', 't-b', 't-c'])
    // 账本或任务记录缺失 → harvest = null；没有前一日记录 → 空组
    expect(buildDailyNews({ dayKey: TODAY, now: NOW, timeZone: zone, rooms: [], ledger: null, ledgerTasks, usage: null, usageAvailable: false, projects: PROJECTS, pending: null, schedules: null, live: true }).harvest).toBeNull()
    expect(buildDailyNews({ dayKey: TODAY, now: NOW, timeZone: zone, rooms: [], ledger, ledgerTasks: null, usage: null, usageAvailable: false, projects: PROJECTS, pending: null, schedules: null, live: true }).harvest).toBeNull()
    const earlier = buildDailyNews({ dayKey: '2026-12-19', now: NOW, timeZone: zone, rooms: HARVEST_ROOMS, ledger, ledgerTasks, usage: null, usageAvailable: false, projects: PROJECTS, pending: null, schedules: null, live: false })
    expect(earlier.harvest).toEqual({ day: TWO_DAYS_AGO, total: 1, groups: [{ botId: 'bot-carol', count: 1, goals: [{ taskId: 't-carol-old', text: '旧任务' }] }] })
  })

  it('等你处理只在今日输出：total 等于待处理总数，waitMs = max(0, now − 最早时间戳)；没有合法时间戳时 waitMs=null，回看日为 null', () => {
    const base = { dayKey: TODAY, now: NOW, timeZone: zone, rooms: [], ledger: null, ledgerTasks: null, usage: null, usageAvailable: false, projects: PROJECTS }
    const live = (earliestAt: number | null, total = 3): ReturnType<typeof buildDailyNews>['waiting'] => buildDailyNews({ ...base, pending: { total, earliestAt }, schedules: null, live: true }).waiting
    expect(live(NOW - 90 * 60_000)).toEqual({ total: 3, earliestAt: NOW - 90 * 60_000, waitMs: 90 * 60_000 })
    // 时间戳在未来：钳到 0
    expect(live(NOW + 5 * 60_000)).toEqual({ total: 3, earliestAt: NOW + 5 * 60_000, waitMs: 0 })
    expect(live(NOW)).toEqual({ total: 3, earliestAt: NOW, waitMs: 0 })
    expect(live(null)).toEqual({ total: 3, earliestAt: null, waitMs: null })
    expect(live(0, 0)).toEqual({ total: 0, earliestAt: null, waitMs: null })
    // 没有待处理项：总数 0、没有时长
    expect(buildDailyNews({ ...base, pending: { total: 0, earliestAt: null }, schedules: null, live: true }).waiting).toEqual({ total: 0, earliestAt: null, waitMs: null })
    // 回看日与没有 pending 输入时整栏为 null
    expect(buildDailyNews({ ...base, pending: { total: 3, earliestAt: NOW }, schedules: null, live: false }).waiting).toBeNull()
    expect(buildDailyNews({ ...base, pending: null, schedules: null, live: true }).waiting).toBeNull()
  })

  const scheduleTask = (id: string, at: number, status = 'active', scheduledAt: string | null = new Date(at).toISOString()) => ({
    id,
    title: `日程 ${id}`,
    kind: 'at',
    scheduledAt,
    everySeconds: null,
    time: null,
    timeZone: null,
    weekdays: [],
    expression: null,
    status,
    state: null,
    sessionId: null,
    botId: null,
    roomId: null
  })
  const MINUTE = 60_000
  const ready = {
    state: 'ready',
    canPause: false,
    tasks: [
      scheduleTask('s-before', NOW - 10 * MINUTE),
      scheduleTask('s-after', NOW + 10 * MINUTE),
      scheduleTask('s-far', NOW - 30 * MINUTE),
      scheduleTask('s-paused', NOW + 2 * 60 * MINUTE, 'paused'),
      // 昨日的与已结束的不算今天，排期解析不了的不列入
      scheduleTask('s-yesterday', NOW - 24 * 60 * MINUTE),
      scheduleTask('s-ended', NOW + 60 * MINUTE, 'ended'),
      scheduleTask('s-bad', NOW + 61 * MINUTE, 'active', 'not-a-date')
    ]
  } as const

  it('今日日程只在今日且 schedules 就绪时输出：今天的可见任务计数，最近一条取距 now 最近者（并列取较早）；其它状态为 null', () => {
    const base = { dayKey: TODAY, now: NOW, timeZone: zone, rooms: [], ledger: null, ledgerTasks: null, usage: null, usageAvailable: false, projects: PROJECTS, pending: null }
    const schedule = buildDailyNews({ ...base, schedules: ready, live: true }).schedule
    expect(schedule).toEqual({ count: 4, nearest: { title: '日程 s-before', at: NOW - 10 * MINUTE } })
    expect(calendarVisibleTasks(ready.tasks)).toHaveLength(5)
    // 回看日：即使给了 schedules 也不输出
    expect(buildDailyNews({ ...base, schedules: ready, live: false }).schedule).toBeNull()
    // loading（null）/ disabled / unsupported / error
    expect(buildDailyNews({ ...base, schedules: null, live: true }).schedule).toBeNull()
    expect(buildDailyNews({ ...base, schedules: { state: 'disabled' }, live: true }).schedule).toBeNull()
    expect(buildDailyNews({ ...base, schedules: { state: 'unsupported' }, live: true }).schedule).toBeNull()
    expect(buildDailyNews({ ...base, schedules: { state: 'error' }, live: true }).schedule).toBeNull()
    // 今天没有日程：count 0、nearest null
    expect(buildDailyNews({ ...base, schedules: { state: 'ready', canPause: false, tasks: [scheduleTask('s-tomorrow', NOW + 26 * 60 * MINUTE)] }, live: true }).schedule).toEqual({ count: 0, nearest: null })
    // 时区折算：上海 00:30 发布，UTC 时刻在 16:30 前一天——同一批日程按给定时区归日
    const lateNight = Date.UTC(2026, 11, 19, 17, 0) // 上海 12-20 01:00，UTC 12-19 17:00
    expect(buildDailyNews({ ...base, now: NOW, schedules: { state: 'ready', canPause: false, tasks: [scheduleTask('s-late', lateNight)] }, live: true }).schedule?.count).toBe(1)
    expect(buildDailyNews({ ...base, dayKey: '2026-12-19', now: NOW, schedules: { state: 'ready', canPause: false, tasks: [scheduleTask('s-late', lateNight)] }, live: true }).schedule).toEqual({ count: 0, nearest: null })
  })

  it('小镇新闻：心按任务逐日 completed 与 usage 逐日往来日重算 heartCount 取前一日到当日的提升；项目按 byDay 累计在 D-2 与 D-1 的解锁差集（含门槛跨界）', () => {
    for (const newsCase of NEWS_CASES) {
      const { ledgerTasks } = ledgerOf(newsCase.tasks, newsCase.usage)
      const ledger: TownLedger = { ...ledgerOf(newsCase.tasks, newsCase.usage).ledger, byDay: newsCase.byDay }
      const issue = buildDailyNews({ dayKey: TODAY, now: NOW, timeZone: zone, rooms: [], ledger, ledgerTasks, usage: newsCase.usage, usageAvailable: true, projects: PROJECTS, pending: null, schedules: null, live: true })
      expect(issue.news?.hearts, newsCase.name).toEqual(newsCase.expectedHearts)
      expect(issue.news?.projects, newsCase.name).toEqual([])
      // 手算口径对账：每个 Bot 的升到心数等于 town-friendship 的 heartCount(截至 D-1)
      for (const item of newsCase.expectedHearts) {
        const completed = newsCase.tasks.filter((task) => task.botId === item.botId && task.date <= YESTERDAY).length
        const days = usageBotDays(newsCase.usage).filter((row) => row.botId === item.botId && row.date <= YESTERDAY)
        expect(item.to, `${newsCase.name} / ${item.botId}`).toBe(heartCount(completed, new Set(days.map((row) => row.date)).size))
      }
    }
    // 项目：D-2 累计 9（未解锁），D-1 累计 11 → 跨过 fountain 的门槛 10
    const first = NEWS_CASES[0] as NewsCase
    const tasks = ledgerOf(first.tasks, first.usage).ledgerTasks
    const crossing: TownLedger = { totalCompleted: 60, byBot: {}, byDay: { '2026-12-17': 4, [TWO_DAYS_AGO]: 5, [YESTERDAY]: 2 } }
    const issue = buildDailyNews({ dayKey: TODAY, now: NOW, timeZone: zone, rooms: [], ledger: crossing, ledgerTasks: tasks, usage: first.usage, usageAvailable: true, projects: PROJECTS, pending: null, schedules: null, live: true })
    expect(issue.news?.projects?.map((project) => project.id)).toEqual(['fountain'])
    // 一日连跨多档：按项目表顺序列出
    const multi: TownLedger = { totalCompleted: 160, byBot: {}, byDay: { [TWO_DAYS_AGO]: 9, [YESTERDAY]: 150 } }
    expect(buildDailyNews({ dayKey: TODAY, now: NOW, timeZone: zone, rooms: [], ledger: multi, ledgerTasks: tasks, usage: first.usage, usageAvailable: true, projects: PROJECTS, pending: null, schedules: null, live: true }).news?.projects?.map((project) => project.id)).toEqual(['fountain', 'slabs', 'lamps', 'flowerbeds', 'signs'])
    // D-1 没有新完成（累计数没跨门槛）：空数组而不是 null
    const flat: TownLedger = { totalCompleted: 9, byBot: {}, byDay: { [TWO_DAYS_AGO]: 9 } }
    expect(buildDailyNews({ dayKey: TODAY, now: NOW, timeZone: zone, rooms: [], ledger: flat, ledgerTasks: {}, usage: null, usageAvailable: true, projects: PROJECTS, pending: null, schedules: null, live: true }).news).toEqual({ projects: [], hearts: [] })
  })

  it('降级：usage 不可用隐藏新解锁的心，项目表为空或账本缺失隐藏项目，两者都不可用隐藏整栏；任一降级都不抛错', () => {
    const first = NEWS_CASES[0] as NewsCase
    const { ledger, ledgerTasks } = ledgerOf(first.tasks, first.usage)
    const base = { dayKey: TODAY, now: NOW, timeZone: zone, rooms: [], ledgerTasks, usage: first.usage, pending: null, schedules: null, live: true }
    const usageMissing = buildDailyNews({ ...base, ledger, usageAvailable: false, projects: PROJECTS }).news
    expect(usageMissing?.hearts).toBeNull()
    expect(usageMissing?.projects).toEqual([])
    // usage 为 null 但声明可用（畸形输入）：按账本同一口径记 0 往来日，不抛错
    expect(buildDailyNews({ ...base, ledger, usage: null, usageAvailable: true, projects: PROJECTS }).news?.hearts?.some((item) => item.botId === 'bot-carol')).toBe(true)
    const emptyProjects = buildDailyNews({ ...base, ledger, usageAvailable: true, projects: [] }).news
    expect(emptyProjects?.projects).toBeNull()
    expect(emptyProjects?.hearts).toEqual(first.expectedHearts)
    expect(buildDailyNews({ ...base, ledger, usageAvailable: true, projects: null }).news?.projects).toBeNull()
    expect(buildDailyNews({ ...base, ledger, usageAvailable: true, projects: undefined }).news?.projects).toBeNull()
    const noLedger = buildDailyNews({ ...base, ledger: null, usageAvailable: true, projects: PROJECTS }).news
    // 账本缺失时项目与心都无法重算 → 整栏 null
    expect(noLedger).toBeNull()
    expect(buildDailyNews({ ...base, ledger, ledgerTasks: null, usageAvailable: true, projects: [] }).news).toBeNull()
    expect(buildDailyNews({ ...base, ledger: null, usageAvailable: false, projects: [] }).news).toBeNull()
    // 畸形账本与任务记录都不抛错
    const broken = { totalCompleted: 3, byBot: 'x', byDay: { bad: Number.NaN, [YESTERDAY]: -2, [TWO_DAYS_AGO]: 1.9 } } as unknown as TownLedger
    const malformed: DailyNewsInput = { ...base, ledger: broken, ledgerTasks: { t: { botId: 'bot-a', roomId: 'r', date: 'x' } }, usage: null, usageAvailable: true, projects: PROJECTS }
    expect(() => buildDailyNews(malformed)).not.toThrow()
    // 日期不合法的记录哪一天都不算；NaN / 负数 / 小数的 byDay 条目按「合法正计数向下取整」处理
    expect(buildDailyNews(malformed).news).toEqual({ projects: [], hearts: [] })
  })

  it('回看日只有昨日收成与小镇新闻两栏（与今日对同一发布日的重算结果一致），不输出等你处理与今日日程', () => {
    // 累计完成数：12-17 有 9 个（未达 fountain 的门槛 10），12-18 再 1 个 → 回看 12-19 时「昨日（12-18）新解锁 fountain」；
    // 12-19 再 4 个 → 累计 14，没有新的门槛跨越，今天发布的那期小镇新闻里没有新项目。
    const lookbackTasks: readonly TaskFixture[] = [
      ...HARVEST_TASKS,
      ...Array.from({ length: 4 }, (_, index): TaskFixture => ({ id: `t-alice-h${index}`, botId: 'bot-alice', date: '2026-12-17' })),
      ...Array.from({ length: 5 }, (_, index): TaskFixture => ({ id: `t-erin-h${index}`, botId: 'bot-erin', date: '2026-12-17' }))
    ]
    const usage = usageOf([...Array.from({ length: 9 }, (_, index): [string, string, 'chat' | 'group', number] => [HOUR(`2026-12-${String(9 + index).padStart(2, '0')}`, 10), 'bot-bob', 'group', 1])])
    const { ledger, ledgerTasks } = ledgerOf(lookbackTasks, usage)
    expect(ledger.byDay).toEqual({ '2026-12-17': 9, [TWO_DAYS_AGO]: 1, [YESTERDAY]: 4 })
    const rooms = roomsOf(lookbackTasks.map((task) => ({ id: task.id, goal: `目标 ${task.id}` })))
    const shared = { now: NOW, timeZone: zone, rooms, ledger, ledgerTasks, usage, usageAvailable: true, projects: PROJECTS, pending: { total: 2, earliestAt: NOW - 1000 }, schedules: ready as unknown as DailyNewsInput['schedules'] }
    const lookback = buildDailyNews({ ...shared, dayKey: YESTERDAY, live: false })
    expect(lookback.dayKey).toBe(YESTERDAY)
    expect(lookback.waiting).toBeNull()
    expect(lookback.schedule).toBeNull()
    expect(lookback.harvest?.day).toBe(TWO_DAYS_AGO)
    expect(lookback.harvest?.total).toBe(1)
    expect(lookback.harvest?.groups).toEqual([{ botId: 'bot-carol', count: 1, goals: [{ taskId: 't-carol-old', text: '目标 t-carol-old' }] }])
    expect(lookback.news?.hearts).toEqual([])
    expect(lookback.news?.projects?.map((project) => project.id)).toEqual(['fountain'])
    // 同一发布日按 live=true 重算：harvest 与 news 完全一致
    const asLive = buildDailyNews({ ...shared, dayKey: YESTERDAY, live: true })
    expect(asLive.harvest).toEqual(lookback.harvest)
    expect(asLive.news).toEqual(lookback.news)
    expect(asLive.waiting).not.toBeNull()
    expect(asLive.schedule).not.toBeNull()
    // 今天这一期：收成日是 12-19，新项目为空（累计 14 没有跨过 30）
    const today = buildDailyNews({ ...shared, dayKey: TODAY, live: true })
    expect(today.harvest?.day).toBe(YESTERDAY)
    expect(today.harvest?.total).toBe(4)
    // alice：12-18 前累计 4 个任务（8 点）→ 12-19 再 2 个（12 点）= 1 心；bob：9 个往来日（9 点）→ 12-19 再 1 个任务（11 点）= 1 心；
    // carol / erin 这几天没有跨档，不列为新解锁
    expect(today.news).toEqual({ projects: [], hearts: [{ botId: 'bot-alice', from: 0, to: 1 }, { botId: 'bot-bob', from: 0, to: 1 }] })
  })

  it('相同输入重复调用结果相同；遍历顺序变化（房间顺序、记录键序、byDay 键序）不改变输出；不改动输入、不写存储', () => {
    const first = NEWS_CASES[0] as NewsCase
    const { ledger, ledgerTasks } = ledgerOf(first.tasks, first.usage)
    const crossing: TownLedger = { ...ledger, byDay: { [TWO_DAYS_AGO]: 9, [YESTERDAY]: 2 } }
    const rooms = roomsOf(HARVEST_TASKS.map((task) => ({ id: task.id, goal: `目标 ${task.id}` })))
    const input: DailyNewsInput = { dayKey: TODAY, now: NOW, timeZone: zone, rooms, ledger: crossing, ledgerTasks, usage: first.usage, usageAvailable: true, projects: PROJECTS, pending: { total: 2, earliestAt: NOW - 5000 }, schedules: ready as unknown as DailyNewsInput['schedules'], live: true }
    const reverseKeys = <T>(record: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(record).reverse())
    const shuffled: DailyNewsInput = {
      ...input,
      rooms: [{ id: 'room-2', tasks: {} }, ...(rooms as { id: string }[]).reverse()],
      ledger: { ...crossing, byDay: reverseKeys(crossing.byDay), byBot: reverseKeys({ ...crossing.byBot }) },
      ledgerTasks: reverseKeys({ ...ledgerTasks })
    }
    // 全程不触碰全局存储：装一个会记账的 localStorage 替身，推算前后一次都不被调用
    const storageCalls: string[] = []
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: {
        getItem: () => {
          storageCalls.push('getItem')
          return null
        },
        setItem: () => {
          storageCalls.push('setItem')
        },
        removeItem: () => {
          storageCalls.push('removeItem')
        },
        clear: () => {
          storageCalls.push('clear')
        }
      }
    })
    let twice: string[] = []
    try {
      twice = [JSON.stringify(buildDailyNews(input)), JSON.stringify(buildDailyNews(input)), JSON.stringify(buildDailyNews(shuffled))]
    } finally {
      if (original === undefined) Reflect.deleteProperty(globalThis, 'localStorage')
      else Object.defineProperty(globalThis, 'localStorage', original)
    }
    expect(storageCalls).toEqual([])
    expect(twice[1]).toBe(twice[0])
    expect(twice[2]).toBe(twice[0])
    // 输入深冻结后调用不抛错：推算不改动输入
    const deepFreeze = <T>(value: T): T => {
      if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
        Object.freeze(value)
        for (const key of Object.keys(value as object)) deepFreeze((value as Record<string, unknown>)[key])
      }
      return value
    }
    const frozen = (): DailyNewsInput => deepFreeze(JSON.parse(JSON.stringify(input)) as DailyNewsInput)
    expect(() => buildDailyNews(frozen())).not.toThrow()
    expect(() => buildDailyNews(frozen())).not.toThrow()
    expect(JSON.stringify(buildDailyNews(frozen()))).toBe(JSON.stringify(buildDailyNews(input)))
  })
})
