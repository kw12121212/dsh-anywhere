/**
 * 小镇日报纯逻辑（pixel-town-daily-news）：日界与日历算术、已读存储、信箱位置与化身交互物、待处理项最早时间戳，
 * 以及 buildDailyNews 四栏（昨日收成 / 等你处理 / 今日日程 / 小镇新闻）的确定性推算与降级。
 * 无 DOM / node / Electron / 墙钟 / 随机 / 日志 / 可见中文：时刻与时区一律注入；同一输入重复推算结果相同。
 * 任务目标与日程标题只在返回值里供界面显示——本模块不写任何存储、缓存或日志（已读存储只存日期）。
 */
import type { Cell, FloorLayout } from '../../main/scene/layout'
import { bulletinBoardCells } from './bulletin-board'
import { pendingItemAt, type NeedsYou } from './shell'
import { calendarBoardCells, calendarVisibleTasks, epochOf, localDateKey, type SchedulesState } from './town-calendar'
import { projectBoardCell, unlockedProjects, type TownProject } from './town-development'
import { heartCount } from './town-friendship'
import { codepointCompare, isValidHostId, type LedgerStorage, type LedgerTaskRecord, type TownLedger, usageBotDays } from './town-ledger'

/** 回看窗口：今天与前 6 天。 */
export const DAILY_NEWS_DAYS = 7
/** 昨日收成里每个任务目标最多显示的码点数，超长加省略号。 */
export const DAILY_NEWS_GOAL_LIMIT = 40
/** 已读记录的版本号；版本不符按未读。 */
export const DAILY_NEWS_VERSION = 1
/** 已读键前缀：`dsh.pixel.dailyNewsRead.<hostId>`，按主机隔离，值只存 {version, day}。 */
export const DAILY_READ_STORAGE_PREFIX = 'dsh.pixel.dailyNewsRead.'
/** 信箱瓦片（已读 / 缺省）。 */
export const MAILBOX_TILE = 'town-mailbox'
/** 信箱瓦片（未读，带红旗）。 */
export const MAILBOX_FLAG_TILE = 'town-mailbox-flag'

const TILE_PX = 16
const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/
const DAY_MS = 86400000

type MailboxLayout = Pick<FloorLayout, 'openArea'> | null | undefined

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

function formatDay(date: Date): string {
  return `${String(date.getUTCFullYear()).padStart(4, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
}

/** 日键 YYYY-MM-DD 对应的 UTC 零点；不是真实日历日期（如 2 月 30 日、月 13）或格式不符时为 null。 */
function parseDay(dayKey: string): number | null {
  const match = DAY_KEY.exec(dayKey)
  if (match === null) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const ms = Date.UTC(year, month - 1, day)
  const date = new Date(ms)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return ms
}

function isDayKey(dayKey: unknown): dayKey is string {
  return typeof dayKey === 'string' && parseDay(dayKey) !== null
}

// —— 日键与日历算术（纯日期，不用本机时区）——

/** 前一日的日键：Date.UTC 纯日期减 1 天（跨月 / 跨年正确）；非法日键返回空串。 */
export function previousDayKey(dayKey: string): string {
  const ms = parseDay(dayKey)
  if (ms === null) return ''
  return formatDay(new Date(ms - DAY_MS))
}

/** 最近几天：今天 → 前 days−1 天（新 → 旧）；今天非法时为空数组。 */
export function recentNewsDays(todayKey: string, days: number = DAILY_NEWS_DAYS): string[] {
  if (parseDay(todayKey) === null) return []
  const out: string[] = []
  let key = todayKey
  while (out.length < days && key !== '') {
    out.push(key)
    key = previousDayKey(key)
  }
  return out
}

// —— 已读存储：按主机只存一个日期 ——

/** 已读键名：前缀加不透明主机 id（与账本缓存同一口径，不含 URL 或主机名明文）。 */
export function dailyReadStorageKey(hostId: string): string {
  return `${DAILY_READ_STORAGE_PREFIX}${hostId}`
}

/** 已读记录只接受恰含 version 与 day 两个键、版本相符、day 形如 YYYY-MM-DD 的对象；其余为 null。 */
function parseDailyNewsReadDay(value: unknown): string | null {
  const record = asObject(value)
  if (record === null) return null
  const keys = Object.keys(record)
  if (keys.length !== 2 || !('version' in record) || !('day' in record)) return null
  if (record['version'] !== DAILY_NEWS_VERSION) return null
  const day = record['day']
  return typeof day === 'string' && DAY_KEY.test(day) ? day : null
}

/** 读某主机的已读日期。缺失、损坏、旧版本、多余键、非法 hostId 或存储抛错都按未读（null），从不抛错。 */
export function readDailyNewsReadDay(storage: LedgerStorage, hostId: string): string | null {
  if (!isValidHostId(hostId)) return null
  let raw: string | null
  try {
    raw = storage.getItem(dailyReadStorageKey(hostId))
  } catch {
    return null
  }
  if (typeof raw !== 'string') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  return parseDailyNewsReadDay(parsed)
}

/**
 * 写某主机的已读日期，值固定为 {version:1, day}。hostId 或日期非法、值未变、存储抛错都返回 false 且不写入；成功返回 true，从不抛错。
 */
export function writeDailyNewsReadDay(storage: LedgerStorage, hostId: string, day: string): boolean {
  if (!isValidHostId(hostId) || !isDayKey(day)) return false
  const key = dailyReadStorageKey(hostId)
  const serialized = JSON.stringify({ version: DAILY_NEWS_VERSION, day })
  try {
    if (storage.getItem(key) === serialized) return false
    storage.setItem(key, serialized)
    return true
  } catch {
    return false
  }
}

/** 未读条件：已读日期不等于本机今日（没有记录、昨日、未来日期都算未读）。 */
export function isDailyNewsUnread(readDay: string | null, todayKey: string): boolean {
  return readDay !== todayKey
}

// —— 信箱：广场开放区顶行倒数第二格 ——

/**
 * 信箱格：开放区顶行 W-2 格（宽 5 的广场为 x=3）。缺 openArea、候选格落在开放区外（宽 1），或与公告栏两格、
 * 日历牌、社区告示牌任一重合（宽 2 / 3 / 4）时为 null——位置只读布局，不改格子与可走性。
 */
export function mailboxCell(layout: MailboxLayout): Cell | null {
  const area = layout?.openArea
  if (area === undefined || area === null || area.height < 1) return null
  const x = area.x + area.width - 2
  if (x < area.x) return null
  const cell = { x, y: area.y }
  const taken: Cell[] = [...bulletinBoardCells(layout), ...calendarBoardCells(layout)]
  const board = projectBoardCell(layout)
  if (board !== null) taken.push(board)
  return taken.some((other) => other.x === cell.x && other.y === cell.y) ? null : cell
}

/** 信箱瓦片：未读 town-mailbox-flag（带红旗），否则 town-mailbox。 */
export function mailboxTile(unread: boolean): string {
  return unread ? MAILBOX_FLAG_TILE : MAILBOX_TILE
}

/** 信箱一格的世界像素矩形（16×16）；没有信箱时为 null。 */
export function mailboxRect(layout: MailboxLayout): { x: number; y: number; width: number; height: number } | null {
  const cell = mailboxCell(layout)
  if (cell === null) return null
  return { x: cell.x * TILE_PX, y: cell.y * TILE_PX, width: TILE_PX, height: TILE_PX }
}

/** 打开信箱（日报）的动作：与热区同形（scene-hit-targets 的 HitAction 在 pixel-town-daily-news 补同一分支）。 */
export interface MailboxAction {
  readonly type: 'open-mailbox'
}

/** 化身相邻交互物（复用 player-avatar 的通用登记表）：站在信箱格上下左右相邻时提示 avatarMailbox，Enter 等效激活。 */
export interface MailboxInteractable {
  readonly id: 'mailbox'
  readonly cell: Cell
  readonly prompt: 'avatarMailbox'
  readonly action: MailboxAction
}

/** 信箱的化身相邻交互物：没有信箱格时为空数组。 */
export function mailboxInteractables(layout: MailboxLayout): MailboxInteractable[] {
  const cell = mailboxCell(layout)
  if (cell === null) return []
  return [{ id: 'mailbox', cell, prompt: 'avatarMailbox', action: { type: 'open-mailbox' } }]
}

// —— 等你处理：最早一条的等待时长 ——

/** 全部待处理项里最小的时间戳；没有任何带合法时间戳的条目时为 null。 */
export function earliestPendingAt(needsYou: NeedsYou | null | undefined): number | null {
  let earliest: number | null = null
  for (const section of needsYou?.sections ?? []) {
    for (const item of section.items) {
      const at = pendingItemAt((item as { at?: unknown }).at)
      if (at !== null && (earliest === null || at < earliest)) earliest = at
    }
  }
  return earliest
}

// —— 日报四栏 ——

export interface DailyNewsHarvestGoal {
  readonly taskId: string
  /** 压缩空白后的前 40 个码点，超长带省略号。 */
  readonly text: string
}

export interface DailyNewsHarvestGroup {
  /** null 为未归属组（排在最后）。 */
  readonly botId: string | null
  readonly count: number
  /** 有目标的任务（按 task id 码点序）；目标缺失的任务只计入 count。 */
  readonly goals: readonly DailyNewsHarvestGoal[]
}

export interface DailyNewsHarvest {
  /** 收成日（发布日前一日）的日键。 */
  readonly day: string
  readonly total: number
  readonly groups: readonly DailyNewsHarvestGroup[]
}

export interface DailyNewsWaiting {
  readonly total: number
  readonly earliestAt: number | null
  /** now − 最早时间戳，不小于 0；没有任何合法时间戳时为 null。 */
  readonly waitMs: number | null
}

export interface DailyNewsSchedule {
  readonly count: number
  /** 距 now 最近的一条（并列取较早）；今天没有日程时为 null。 */
  readonly nearest: { readonly title: string; readonly at: number } | null
}

export interface DailyNewsHeartNews {
  readonly botId: string
  readonly from: number
  readonly to: number
}

export interface DailyNewsNews {
  /** 发布日前一日新解锁的项目（按项目表顺序）；项目表为空或账本缺失时为 null。 */
  readonly projects: readonly TownProject[] | null
  /** 发布日前一日新解锁的心；usage 不可用、账本或任务记录缺失时为 null。 */
  readonly hearts: readonly DailyNewsHeartNews[] | null
}

export interface DailyNewsIssue {
  /** 发布日日键。 */
  readonly dayKey: string
  /** 昨日收成：账本或任务记录缺失时为 null。 */
  readonly harvest: DailyNewsHarvest | null
  /** 等你处理：仅今日；回看日为 null。 */
  readonly waiting: DailyNewsWaiting | null
  /** 今日日程：仅今日且 schedules 就绪；回看日或降级时为 null。 */
  readonly schedule: DailyNewsSchedule | null
  /** 小镇新闻：项目与心都不可用时为 null。 */
  readonly news: DailyNewsNews | null
}

export interface DailyNewsInput {
  /** 发布日日键（今天或回看日）。 */
  readonly dayKey: string
  readonly now: number
  readonly timeZone: string
  /** 当前团队数据的 rooms[]：只读 rooms[].tasks 的 id 与 goal。 */
  readonly rooms: unknown
  readonly ledger: TownLedger | null
  readonly ledgerTasks: Readonly<Record<string, LedgerTaskRecord>> | null
  /** usage 原始应答（只读 rows）。 */
  readonly usage: unknown
  /** usage 来源可用（主机一致且值非 null）；false 时无法可靠重算心数，隐藏新解锁的心。 */
  readonly usageAvailable: boolean
  readonly projects: readonly TownProject[] | null | undefined
  /** 当前待处理项的总数与最早时间戳；回看日传 null。 */
  readonly pending: { readonly total: number; readonly earliestAt: number | null } | null
  /** 今日日程的解码状态；回看日传 null。 */
  readonly schedules: SchedulesState | null
  /** 是否今日（实时两栏只在今日输出）。 */
  readonly live: boolean
}

/** 任务目标：去首尾、连续空白压为单空格后取前 40 个码点，超长加省略号。 */
export function truncateGoal(goal: string): string {
  const compact = goal.trim().replace(/\s+/g, ' ')
  const points = Array.from(compact)
  return points.length > DAILY_NEWS_GOAL_LIMIT ? `${points.slice(0, DAILY_NEWS_GOAL_LIMIT).join('')}…` : compact
}

/** 当前 rooms[].tasks 的 id → 非空 goal（id 取 task.id，缺失取映射键；与 room-objects 的 decodeRoomTasks 同一规则）。 */
function taskGoals(rooms: unknown): Map<string, string> {
  const out = new Map<string, string>()
  for (const rawRoom of Array.isArray(rooms) ? rooms : []) {
    const tasks = asObject(asObject(rawRoom)?.['tasks'])
    if (tasks === null) continue
    for (const [key, rawTask] of Object.entries(tasks)) {
      const task = asObject(rawTask)
      if (task === null) continue
      const id = asNonEmptyString(task['id']) ?? (key.trim() !== '' ? key : null)
      const goal = asNonEmptyString(task['goal'])
      if (id !== null && goal !== null) out.set(id, goal)
    }
  }
  return out
}

/** 昨日收成：账本任务记录里完成日期为发布日前一日的记录，按 botId 分组（未归属组排最后，组内按 task id 码点序）。 */
function buildHarvest(dayKey: string, rooms: unknown, ledger: TownLedger | null, ledgerTasks: Readonly<Record<string, LedgerTaskRecord>> | null): DailyNewsHarvest | null {
  if (ledger === null || ledgerTasks === null) return null
  const day = previousDayKey(dayKey)
  if (day === '') return null
  const goals = taskGoals(rooms)
  // 按 task id 码点序取发布日前一日的记录；账本里仍在、远端已清理的任务照常计入（没有目标可列时只计数量）
  const matched: { id: string; botId: string | null; goal: DailyNewsHarvestGoal | null }[] = []
  for (const id of Object.keys(ledgerTasks).sort(codepointCompare)) {
    const record = asObject(ledgerTasks[id])
    if (record === null || record['date'] !== day) continue
    const goal = goals.get(id)
    matched.push({ id, botId: asNonEmptyString(record['botId']), goal: goal === undefined ? null : { taskId: id, text: truncateGoal(goal) } })
  }
  type Group = { botId: string | null; count: number; goals: DailyNewsHarvestGoal[] }
  const byBot = new Map<string, Group>()
  let unassigned: Group | null = null
  for (const item of matched) {
    let group: Group
    if (item.botId === null) group = unassigned ??= { botId: null, count: 0, goals: [] }
    else {
      const found = byBot.get(item.botId)
      if (found === undefined) {
        group = { botId: item.botId, count: 0, goals: [] }
        byBot.set(item.botId, group)
      } else group = found
    }
    group.count += 1
    if (item.goal !== null) group.goals.push(item.goal)
  }
  const groups: DailyNewsHarvestGroup[] = [...byBot.keys()].sort(codepointCompare).map((botId) => byBot.get(botId) as Group)
  if (unassigned !== null) groups.push(unassigned)
  return { day, total: matched.length, groups }
}

/** 某日及以前账本 byDay 的累计完成数（只累加有限正计数；畸形条目按 0）。 */
function completedUpTo(byDay: unknown, day: string): number {
  const record = asObject(byDay)
  if (record === null) return 0
  let total = 0
  for (const [date, count] of Object.entries(record)) {
    if (date <= day && typeof count === 'number' && Number.isFinite(count) && count > 0) total += Math.floor(count)
  }
  return total
}

/** 今日日程：与小镇日历同源的可见任务里 scheduledAt 落在发布日（给定时区）的那些；时区非法时按 UTC 折算，不抛错。 */
function buildSchedule(dayKey: string, input: DailyNewsInput): DailyNewsSchedule | null {
  if (!input.live || input.schedules === null || input.schedules.state !== 'ready') return null
  const dayOf = (ms: number): string => {
    try {
      return localDateKey(ms, input.timeZone)
    } catch {
      return localDateKey(ms, 'UTC')
    }
  }
  const distance = (at: number): number => Math.abs(at - input.now)
  const today: { title: string; at: number }[] = []
  for (const task of calendarVisibleTasks(input.schedules.tasks)) {
    const at = epochOf(task.scheduledAt)
    if (at !== null && dayOf(at) === dayKey) today.push({ title: task.title, at })
  }
  let nearest: { title: string; at: number } | null = null
  for (const task of today) {
    // 距 now 最近的一条；并列时取较早的
    if (nearest === null || distance(task.at) < distance(nearest.at) || (distance(task.at) === distance(nearest.at) && task.at < nearest.at)) nearest = task
  }
  return { count: today.length, nearest }
}

interface NewsSources {
  /** botId → 该 Bot 的账本任务完成日期（每条记录一个）。 */
  readonly taskDates: ReadonlyMap<string, readonly string[]>
  /** botId → 该 Bot 去重后的往来日。 */
  readonly usageDays: ReadonlyMap<string, ReadonlySet<string>>
}

function newsSources(ledgerTasks: Readonly<Record<string, LedgerTaskRecord>> | null, usage: unknown): NewsSources {
  const taskDates = new Map<string, string[]>()
  if (ledgerTasks !== null) {
    for (const id of Object.keys(ledgerTasks)) {
      const record = asObject(ledgerTasks[id])
      const botId = record === null ? null : asNonEmptyString(record['botId'])
      const date = record === null ? null : record['date']
      if (botId === null || typeof date !== 'string') continue
      const list = taskDates.get(botId)
      if (list === undefined) taskDates.set(botId, [date])
      else list.push(date)
    }
  }
  const usageDays = new Map<string, Set<string>>()
  for (const row of usageBotDays(usage)) {
    const days = usageDays.get(row.botId)
    if (days === undefined) usageDays.set(row.botId, new Set([row.date]))
    else days.add(row.date)
  }
  return { taskDates, usageDays }
}

/** 截至 day 的心数：该日及以前完成的任务数与该日及以前去重后的往来日数代入 town-friendship 的 heartCount。 */
function heartsUpTo(botId: string, sources: NewsSources, day: string): number {
  let completed = 0
  for (const date of sources.taskDates.get(botId) ?? []) if (date <= day) completed += 1
  let interactionDays = 0
  for (const date of sources.usageDays.get(botId) ?? []) if (date <= day) interactionDays += 1
  return heartCount(completed, interactionDays)
}

/**
 * 生成一期日报。昨日收成只取账本任务记录；等你处理与今日日程只在 live（今日）输出；小镇新闻按发布日前一日
 * 相对其前一日重算（项目按 byDay 累计差集，心按任务逐日 completed 与 usage 逐日往来日重算 heartCount）。
 * 各栏按数据源可用性返回 null 让界面隐藏，不报错；不写任何存储与日志。
 */
export function buildDailyNews(input: DailyNewsInput): DailyNewsIssue {
  const harvest = buildHarvest(input.dayKey, input.rooms, input.ledger, input.ledgerTasks)

  let waiting: DailyNewsWaiting | null = null
  if (input.live && input.pending !== null) {
    const earliestAt = pendingItemAt(input.pending.earliestAt)
    const total = typeof input.pending.total === 'number' && Number.isFinite(input.pending.total) ? Math.max(0, Math.floor(input.pending.total)) : 0
    waiting = { total, earliestAt, waitMs: earliestAt === null ? null : Math.max(0, input.now - earliestAt) }
  }

  const schedule = buildSchedule(input.dayKey, input)

  // 小镇新闻：发布日前一日 day 相对其前一日 dayBefore
  const day = previousDayKey(input.dayKey)
  const dayBefore = previousDayKey(day)
  const hasDays = day !== '' && dayBefore !== ''
  let projects: TownProject[] | null = null
  if (input.ledger !== null && input.projects !== null && input.projects !== undefined && input.projects.length > 0 && hasDays) {
    const before = new Set(unlockedProjects(input.projects, completedUpTo(input.ledger.byDay, dayBefore)).map((project) => project.id))
    projects = unlockedProjects(input.projects, completedUpTo(input.ledger.byDay, day)).filter((project) => !before.has(project.id))
  }
  let hearts: DailyNewsHeartNews[] | null = null
  if (input.usageAvailable && input.ledger !== null && input.ledgerTasks !== null && hasDays) {
    const sources = newsSources(input.ledgerTasks, input.usage)
    const ids = new Set<string>([...sources.taskDates.keys(), ...sources.usageDays.keys()])
    for (const botId of Object.keys(asObject(input.ledger.byBot) ?? {})) if (asNonEmptyString(botId) !== null) ids.add(botId)
    hearts = []
    for (const botId of [...ids].sort(codepointCompare)) {
      const from = heartsUpTo(botId, sources, dayBefore)
      const to = heartsUpTo(botId, sources, day)
      if (to > from) hearts.push({ botId, from, to })
    }
  }
  const news: DailyNewsNews | null = projects === null && hearts === null ? null : { projects, hearts }

  return { dayKey: input.dayKey, harvest, waiting, schedule, news }
}
