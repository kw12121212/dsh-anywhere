import { type Cell, type FloorLayout } from '../../main/scene/layout'
import type { PixelCallResult } from '../../main/pixel-channels'
import type { AvatarInteractable } from './avatar'
import type { ShellStrings } from './i18n'

/**
 * 小镇日历的纯逻辑（pixel-town-calendar）：日历牌在广场开放区顶行最右一格；schedules 应答解码与降级；
 * 月 / 日视图的分组；以及移植自 Android core `Schedules.kt`（ds-bot 0.3.10 client.js）的日程时间规则与文案。
 * 不依赖 DOM / node / Electron；时刻与时区一律注入，文案取 ShellStrings[lang]。
 */

const TILE_PX = 16

/** 只读广场开放区：日历牌的位置只由它决定，测试替身与真实布局都能传。 */
export type CalendarLayout = Pick<FloorLayout, 'openArea'> | null | undefined

/**
 * 日历牌一格（pixel-office-town-calendar）：广场开放区顶行最右一格 x = openArea.x + openArea.width − 1、y = openArea.y。
 * 布局缺 openArea 或宽小于 3 时没有日历牌（空数组）：宽 2 时公告栏占满顶行两格，最右格会撞上它。
 */
export function calendarBoardCells(layout: CalendarLayout): Cell[] {
  const area = layout?.openArea
  if (area === undefined || area === null || area.width < 3) return []
  return [{ x: area.x + area.width - 1, y: area.y }]
}

/** 日历牌瓦片 id（单片，不随数据变）。 */
export const CALENDAR_BOARD_TILE = 'town-calendar-board'

/** 日历牌一格的世界像素矩形（16×16）；没有日历牌时为 null。 */
export function calendarBoardRect(layout: CalendarLayout): { x: number; y: number; width: number; height: number } | null {
  const [cell] = calendarBoardCells(layout)
  if (cell === undefined) return null
  return { x: cell.x * TILE_PX, y: cell.y * TILE_PX, width: TILE_PX, height: TILE_PX }
}

/** 化身相邻交互物（复用 player-avatar 的通用登记表）：站在日历牌上下左右相邻格出提示 avatarCalendar，动作与热区同为 open-calendar。 */
export function calendarBoardInteractables(layout: CalendarLayout): AvatarInteractable[] {
  return calendarBoardCells(layout).map(
    (cell): AvatarInteractable => ({ id: 'calendar-board', cell, prompt: 'avatarCalendar', action: { type: 'open-calendar' } })
  )
}

/** 定时任务（schedules 应答的任务项）。`prompt` 有意不在接口里：日历不读取、不显示、不记录它。 */
export interface CalendarTask {
  readonly id: string
  readonly title: string
  readonly kind: string
  readonly scheduledAt: string | null
  readonly everySeconds: number | null
  readonly time: string | null
  readonly timeZone: string | null
  readonly weekdays: readonly number[]
  readonly expression: string | null
  readonly status: string
  readonly state: string | null
  readonly sessionId: string | null
  readonly botId: string | null
  readonly roomId: string | null
}

/** schedules 应答解码后的状态：可用 / 远端未开启 Automation tasks / 此远端不支持 / 其它失败。 */
export type SchedulesState =
  | { readonly state: 'ready'; readonly tasks: readonly CalendarTask[]; readonly canPause: boolean }
  | { readonly state: 'disabled' }
  | { readonly state: 'unsupported' }
  | { readonly state: 'error' }

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null)
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

function decodeTask(value: unknown): CalendarTask | null {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  const id = str(record['id'])
  if (id === null || id === '') return null
  const weekdays = Array.isArray(record['weekdays']) ? record['weekdays'].map(num).filter((day): day is number => day !== null) : []
  return {
    id,
    title: str(record['title']) ?? '',
    kind: str(record['kind']) ?? '',
    scheduledAt: str(record['scheduledAt']),
    everySeconds: num(record['everySeconds']),
    time: str(record['time']),
    timeZone: str(record['timeZone']),
    weekdays,
    expression: str(record['expression']),
    status: str(record['status']) ?? '',
    state: str(record['state']),
    sessionId: str(record['sessionId']),
    botId: str(record['botId']),
    roomId: str(record['roomId'])
  }
}

/**
 * 按像素页既有读视图解码 schedules 应答：失败且 code 为 bot/not-found → unsupported，其它失败 → error；
 * 成功但 available === false → disabled；否则 tasks 优先于 schedules / items（数组直接取），canPause 只在显式为 true 时成立。
 */
export function decodeSchedulesState(result: PixelCallResult | null | undefined): SchedulesState {
  if (result === null || result === undefined || !result.ok) {
    return { state: result !== null && result !== undefined && result.code === 'bot/not-found' ? 'unsupported' : 'error' }
  }
  const value: unknown = result.value
  if (Array.isArray(value)) return { state: 'ready', tasks: value.map(decodeTask).filter((task): task is CalendarTask => task !== null), canPause: false }
  if (typeof value !== 'object' || value === null) return { state: 'ready', tasks: [], canPause: false }
  const record = value as Record<string, unknown>
  if (record['available'] === false) return { state: 'disabled' }
  const list = [record['tasks'], record['schedules'], record['items']].find((candidate): candidate is unknown[] => Array.isArray(candidate)) ?? []
  return { state: 'ready', tasks: list.map(decodeTask).filter((task): task is CalendarTask => task !== null), canPause: record['canPause'] === true }
}

/** scheduledAt 的 epoch 毫秒；不可解析时为 null。 */
export function epochOf(iso: string | null | undefined): number | null {
  if (typeof iso !== 'string' || iso === '') return null
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : null
}

/** 日历列入的任务：status 为 active / paused 且 scheduledAt 可解析（ended / finished 与无效排期不列入）。 */
export function calendarVisibleTasks(tasks: readonly CalendarTask[]): CalendarTask[] {
  return tasks.filter((task) => (task.status === 'active' || task.status === 'paused') && epochOf(task.scheduledAt) !== null)
}

/** 归属：非空 botId 优先，其次非空 roomId，否则 null（未归属）。 */
export function ownerIdOf(task: Pick<CalendarTask, 'botId' | 'roomId'>): string | null {
  if (typeof task.botId === 'string' && task.botId !== '') return task.botId
  if (typeof task.roomId === 'string' && task.roomId !== '') return task.roomId
  return null
}

/** 某时刻在给定时区的本地日期键 YYYY-MM-DD（经 Intl.DateTimeFormat 的 timeZone）。 */
export function localDateKey(ms: number, zone: string): string {
  const { year, month, day } = localParts(ms, zone)
  return `${year}-${pad2(month)}-${pad2(day)}`
}

interface LocalDateParts {
  readonly year: number
  readonly month: number
  readonly day: number
  readonly hour: number
  readonly minute: number
}

function localParts(ms: number, zone: string): LocalDateParts {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms))
  const pick = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? NaN)
  return { year: pick('year'), month: pick('month'), day: pick('day'), hour: pick('hour'), minute: pick('minute') }
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** 某时刻在给定时区的本地时刻 HH:mm（日列表用）。 */
export function localClock(ms: number, zone: string): string {
  const { hour, minute } = localParts(ms, zone)
  return `${pad2(hour)}:${pad2(minute)}`
}

export interface CalendarDayCell {
  readonly day: number
  readonly dateKey: string
}

/** 月视图网格（周一起始、每行 7 格）：月外为 null，月内为 { day, dateKey }；行数刚好容纳整月。 */
export function calendarMonthGrid(year: number, month: number): (CalendarDayCell | null)[] {
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const offset = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7
  const cells: (CalendarDayCell | null)[] = []
  for (let index = 0; index < offset; index++) cells.push(null)
  for (let day = 1; day <= daysInMonth; day++) cells.push({ day, dateKey: `${year}-${pad2(month)}-${pad2(day)}` })
  while (cells.length % 7 !== 0) cells.push(null)
  return cells
}

const matchesOwner = (task: CalendarTask, ownerId: string): boolean => ownerId === '' || ownerIdOf(task) === ownerId

/** 某年某月（给定时区）每个本地日期键上的可见任务数；只含有日程的日子。按归属过滤（空串为全部）。 */
export function monthDayCounts(tasks: readonly CalendarTask[], year: number, month: number, zone: string, ownerId = ''): Record<string, number> {
  const prefix = `${year}-${pad2(month)}-`
  const counts: Record<string, number> = {}
  for (const task of calendarVisibleTasks(tasks)) {
    if (!matchesOwner(task, ownerId)) continue
    const key = localDateKey(epochOf(task.scheduledAt) as number, zone)
    if (!key.startsWith(prefix)) continue
    counts[key] = (counts[key] ?? 0) + 1
  }
  return counts
}

const codepointCompare = (a: string, b: string): number => {
  const left = [...a]
  const right = [...b]
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const diff = (left[index] as string).codePointAt(0)! - (right[index] as string).codePointAt(0)!
    if (diff !== 0) return diff
  }
  return left.length - right.length
}

/** 某本地日期键上的可见任务：按 scheduledAt 的 epoch 升序，平局按 id 码点升序。按归属过滤（空串为全部）。 */
export function tasksOnDay(tasks: readonly CalendarTask[], dateKey: string, zone: string, ownerId = ''): CalendarTask[] {
  return calendarVisibleTasks(tasks)
    .filter((task) => matchesOwner(task, ownerId) && localDateKey(epochOf(task.scheduledAt) as number, zone) === dateKey)
    .sort((a, b) => (epochOf(a.scheduledAt) as number) - (epochOf(b.scheduledAt) as number) || codepointCompare(a.id, b.id))
}

/** 时间规则文案所需的 ShellStrings 子集（移植 Schedules.kt 的中英文案）。 */
export type CalendarRuleStrings = Pick<
  ShellStrings,
  | 'calendarWeekdays'
  | 'calendarMonthShort'
  | 'calendarDateLabel'
  | 'calendarDateWithYear'
  | 'calendarDayTime'
  | 'calendarJoinNames'
  | 'calendarZoneSuffix'
  | 'calendarEveryDayAt'
  | 'calendarEveryWeekdayAt'
  | 'calendarEveryWeekendAt'
  | 'calendarEveryDaysAt'
  | 'calendarOnSchedule'
  | 'calendarCustomSchedule'
  | 'calendarOnceAt'
  | 'calendarOnce'
  | 'calendarEveryDay'
  | 'calendarEveryDays'
  | 'calendarEveryHour'
  | 'calendarEveryHours'
  | 'calendarEveryMinute'
  | 'calendarEveryMinutes'
  | 'calendarOverdueAt'
  | 'calendarNextAt'
  | 'calendarStatusPaused'
  | 'calendarFinished'
>

/** 时刻：HH:mm，秒非零时 HH:mm:ss（网页端 clock2）；无法解析时取前 5 个字符。 */
export function clock(time: string | null | undefined): string {
  const text = time ?? ''
  const match = /^(\d\d:\d\d)(?::(\d\d))?/.exec(text)
  if (match === null) return text.slice(0, 5)
  const seconds = match[2] ?? ''
  return seconds === '' || seconds === '00' ? (match[1] as string) : `${match[1] as string}:${seconds}`
}

/** 月日与时刻（网页端 dayAndTime）：与 now 同年不带年份，不同年份带年份。 */
export function dayAndTime(ms: number, now: number, zone: string, s: CalendarRuleStrings): string {
  const at = localParts(ms, zone)
  const sameYear = at.year === localParts(now, zone).year
  const date = sameYear ? s.calendarDateLabel(at.month, at.day) : s.calendarDateWithYear(at.year, at.month, at.day)
  return s.calendarDayTime(date, `${pad2(at.hour)}:${pad2(at.minute)}`)
}

/** 星期几的名字（1 = 周一 … 7 = 周日）；越界为「?」。 */
export function dayName(day: number, s: CalendarRuleStrings): string {
  return s.calendarWeekdays[day - 1] ?? '?'
}

export function weekdayNames(days: readonly number[], s: CalendarRuleStrings): string {
  return s.calendarJoinNames(days.map((day) => dayName(day, s)))
}

/** 「每隔」文案（everyText）。 */
export function everyText(seconds: number | null | undefined, s: CalendarRuleStrings): string {
  if (seconds === null || seconds === undefined || seconds <= 0) return ''
  if (seconds % 86400 === 0) return seconds === 86400 ? s.calendarEveryDay : s.calendarEveryDays(seconds / 86400)
  if (seconds % 3600 === 0) return seconds === 3600 ? s.calendarEveryHour : s.calendarEveryHours(seconds / 3600)
  const minutes = Math.round(seconds / 60)
  return minutes <= 1 ? s.calendarEveryMinute : s.calendarEveryMinutes(minutes)
}

/** 时间规则（网页端 timingText）；任务时区与本地不同时注明。 */
export function timingText(task: CalendarTask, now: number, zone: string, s: CalendarRuleStrings): string {
  const suffix = typeof task.timeZone === 'string' && task.timeZone !== '' && task.timeZone !== zone ? s.calendarZoneSuffix(task.timeZone) : ''
  const time = clock(task.time)
  switch (task.kind) {
    case 'after':
    case 'at': {
      const at = epochOf(task.scheduledAt)
      return at === null ? s.calendarOnce : s.calendarOnceAt(dayAndTime(at, now, zone, s))
    }
    case 'every':
      return everyText(task.everySeconds, s)
    case 'daily':
      return s.calendarEveryDayAt(time) + suffix
    case 'weekly': {
      const days = [...new Set(task.weekdays)].sort((a, b) => a - b)
      const key = days.join(',')
      const text =
        key === '1,2,3,4,5' ? s.calendarEveryWeekdayAt(time) : key === '6,7' ? s.calendarEveryWeekendAt(time) : key === '1,2,3,4,5,6,7' ? s.calendarEveryDayAt(time) : s.calendarEveryDaysAt(weekdayNames(days, s), time)
      return text + suffix
    }
    case 'cron':
      return s.calendarOnSchedule(task.expression ?? '') + suffix
    case 'rrule':
      return s.calendarCustomSchedule
    default:
      return ''
  }
}

/** 是否已逾期（显式 overdue，或无 state 字段时 active 且已过预定时刻）。 */
export function isOverdue(task: CalendarTask, now: number): boolean {
  const at = epochOf(task.scheduledAt)
  return task.state === 'overdue' || ((task.state === null || task.state === undefined) && task.status === 'active' && at !== null && at <= now)
}

/** 下次运行（网页端 nextText）。 */
export function nextText(task: CalendarTask, now: number, zone: string, s: CalendarRuleStrings): string {
  const at = epochOf(task.scheduledAt)
  if (isOverdue(task, now) && at !== null) return s.calendarOverdueAt(dayAndTime(at, now, zone, s))
  if (task.status === 'paused') return s.calendarStatusPaused
  if (task.status === 'active' && at !== null) return s.calendarNextAt(dayAndTime(at, now, zone, s))
  return s.calendarFinished
}

/** 到点的一次性任务（暂停会让它永不运行）。 */
export function lateOnce(task: CalendarTask, now: number): boolean {
  if (task.kind !== 'at' && task.kind !== 'after') return false
  const at = epochOf(task.scheduledAt)
  return at !== null && at <= now
}
