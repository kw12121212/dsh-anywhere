import { useEffect, useState } from 'preact/hooks'
import type { PixelCallResult } from '../../main/pixel-channels'
import type { PixelTeamPayload } from './env'
import { SHELL_STRINGS } from './i18n'
import type { Lang } from './status'
import {
  type CalendarTask,
  calendarMonthGrid,
  decodeSchedulesState,
  epochOf,
  localClock,
  localDateKey,
  monthDayCounts,
  nextText,
  ownerIdOf,
  tasksOnDay,
  timingText,
  type SchedulesState
} from './town-calendar'

/**
 * 小镇日历浮层（pixel-office-town-calendar）：打开时只调用既有只读端点 schedules {}，按应答降级；
 * 月视图以任务的 scheduledAt 在本地时区的日期标「有日程」，日视图列出所选日期的日程；点日程跳到既有定时任务面板的目标行。
 * 只读：不调用任何写端点；日程 prompt 不读取、不渲染、不记录。时间一律来自注入的 now 与本地时区。
 */
export interface CalendarPanelProps {
  lang: Lang
  team: PixelTeamPayload | null
  /** 当前时刻（epoch 毫秒）：由 Shell 注入，缺省 Date.now。 */
  now?: () => number
  onClose: () => void
  onOpenSchedule: (scheduleId: string) => void
}

type Load = { kind: 'loading' } | { kind: 'loaded'; state: SchedulesState }

interface TeamMember {
  id: string
  name?: string
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** 本地时区（IANA）：解析不出来时退回 UTC。 */
function localZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

function readDateKey(dateKey: string): { year: number; month: number; day: number } {
  const [year, month, day] = dateKey.split('-').map(Number)
  return { year: year ?? 1970, month: month ?? 1, day: day ?? 1 }
}

export function CalendarPanel({ lang, team, now, onClose, onOpenSchedule }: CalendarPanelProps): preact.JSX.Element {
  const s = SHELL_STRINGS[lang]
  const clock = now ?? ((): number => Date.now())
  const [zone] = useState(localZone)
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const todayKey = localDateKey(clock(), zone)
  const today = readDateKey(todayKey)
  const [view, setView] = useState(() => ({ year: today.year, month: today.month, selected: todayKey }))
  const [ownerId, setOwnerId] = useState('')

  useEffect(() => {
    let cancelled = false
    const call = (window as unknown as { dshPixel?: { call?: (endpoint: string, payload: Record<string, unknown>) => Promise<PixelCallResult> } }).dshPixel?.call
    if (typeof call !== 'function') {
      setLoad({ kind: 'loaded', state: { state: 'error' } })
      return () => undefined
    }
    call('schedules', {}).then(
      (result) => {
        if (!cancelled) setLoad({ kind: 'loaded', state: decodeSchedulesState(result) })
      },
      () => {
        if (!cancelled) setLoad({ kind: 'loaded', state: { state: 'error' } })
      }
    )
    return () => {
      cancelled = true
    }
  }, [])

  const bots = (team?.bots as TeamMember[] | undefined) ?? []
  const rooms = (team?.rooms as TeamMember[] | undefined) ?? []
  const nameOf = (id: string): string | null => bots.find((bot) => bot.id === id)?.name ?? rooms.find((room) => room.id === id)?.name ?? null
  /** 行内所属：村民或建筑的名字；带 roomId 的 Bot 任务注明所在群聊；团队里找不到归属显示未归属。 */
  const ownerLabelOf = (task: CalendarTask): string => {
    const botId = task.botId !== null && task.botId !== '' ? task.botId : null
    const roomId = task.roomId !== null && task.roomId !== '' ? task.roomId : null
    if (botId !== null) {
      const botName = bots.find((bot) => bot.id === botId)?.name
      if (botName === undefined) return s.calendarUnassigned
      const roomName = roomId === null ? undefined : rooms.find((room) => room.id === roomId)?.name
      return roomName === undefined || roomId === null ? botName : s.calendarBotInRoom(botName, roomName)
    }
    if (roomId !== null) return rooms.find((room) => room.id === roomId)?.name ?? s.calendarUnassigned
    return s.calendarUnassigned
  }

  const shiftMonth = (delta: number): void => {
    const first = new Date(Date.UTC(view.year, view.month - 1 + delta, 1))
    const year = first.getUTCFullYear()
    const month = first.getUTCMonth() + 1
    setView({ year, month, selected: `${year}-${pad2(month)}-01` })
  }

  const state = load.kind === 'loaded' ? load.state.state : 'loading'
  const tasks = load.kind === 'loaded' && load.state.state === 'ready' ? load.state.tasks : []
  const counts = monthDayCounts(tasks, view.year, view.month, zone, ownerId)
  const dayTasks = tasksOnDay(tasks, view.selected, zone, ownerId)
  const selected = readDateKey(view.selected)
  const current = clock()
  const monthLabel = s.calendarMonthLabel(view.year, view.month)

  return (
    <section class="pixel-panel pixel-calendar" role="dialog" aria-label={s.calendarTitle} data-testid="calendar-panel">
      <header class="pixel-calendar__header">
        <h2>{s.calendarTitle}</h2>
        <button type="button" class="pixel-calendar__close" data-testid="calendar-close" aria-label={s.calendarClose} onClick={onClose}>
          <span aria-hidden="true">×</span>
        </button>
      </header>
      {state === 'loading' && (
        <p class="pixel-panel__empty" data-testid="calendar-loading">
          {s.calendarLoading}
        </p>
      )}
      {state === 'disabled' && (
        <p class="pixel-panel__empty" data-testid="calendar-degraded-disabled">
          {s.calendarDisabled}
        </p>
      )}
      {state === 'unsupported' && (
        <p class="pixel-panel__empty" data-testid="calendar-degraded-unsupported">
          {s.calendarUnsupported}
        </p>
      )}
      {state === 'error' && (
        <p class="pixel-panel__empty" data-testid="calendar-error">
          {s.calendarLoadFailed}
        </p>
      )}
      {state === 'ready' && (
        <div class="pixel-calendar__body" data-testid="calendar-ready">
          <div class="pixel-calendar__month">
            <button type="button" class="pixel-calendar__nav" data-testid="calendar-prev-month" aria-label={s.calendarPrevMonth} onClick={() => shiftMonth(-1)}>
              <span aria-hidden="true">‹</span>
            </button>
            <span class="pixel-calendar__month-label" data-testid="calendar-month-label">
              {monthLabel}
            </span>
            <button type="button" class="pixel-calendar__nav" data-testid="calendar-next-month" aria-label={s.calendarNextMonth} onClick={() => shiftMonth(1)}>
              <span aria-hidden="true">›</span>
            </button>
          </div>
          <label class="pixel-calendar__filter">
            <span>{s.calendarOwnerFilterLabel}</span>
            <select data-testid="calendar-owner-filter" value={ownerId} onChange={(event) => setOwnerId((event.target as HTMLSelectElement).value)}>
              <option value="">{s.calendarAllOwners}</option>
              {bots.map((bot) => (
                <option key={`bot-${bot.id}`} value={bot.id}>
                  {bot.name ?? bot.id}
                </option>
              ))}
              {rooms.map((room) => (
                <option key={`room-${room.id}`} value={room.id}>
                  {room.name ?? room.id}
                </option>
              ))}
            </select>
          </label>
          <div class="pixel-calendar__grid" role="group" aria-label={monthLabel}>
            {s.calendarWeekdays.map((name) => (
              <span class="pixel-calendar__weekday" key={name}>
                {name}
              </span>
            ))}
            {calendarMonthGrid(view.year, view.month).map((cell, index) =>
              cell === null ? (
                <span class="pixel-calendar__blank" aria-hidden="true" key={`blank-${index}`} />
              ) : (
                (() => {
                  const count = counts[cell.dateKey] ?? 0
                  return (
                    <button
                      type="button"
                      key={cell.dateKey}
                      class="pixel-calendar__day"
                      data-testid="calendar-day"
                      data-date={cell.dateKey}
                      data-has-schedules={count > 0 ? 'true' : 'false'}
                      data-count={count}
                      aria-pressed={cell.dateKey === view.selected ? 'true' : 'false'}
                      aria-label={s.calendarDayAria(s.calendarDateLabel(view.month, cell.day), count)}
                      onClick={() => setView({ ...view, selected: cell.dateKey })}
                    >
                      {cell.day}
                      {count > 0 && (
                        <span class="pixel-calendar__mark" aria-hidden="true">
                          •
                        </span>
                      )}
                    </button>
                  )
                })()
              )
            )}
          </div>
          <section class="pixel-calendar__day-section" aria-label={s.calendarDateLabel(selected.month, selected.day)}>
            <h3 data-testid="calendar-day-heading">{s.calendarDateLabel(selected.month, selected.day)}</h3>
            {dayTasks.length === 0 ? (
              <p class="pixel-panel__empty" data-testid="calendar-day-empty">
                {s.calendarEmptyDay}
              </p>
            ) : (
              <ul class="pixel-calendar__list" data-testid="calendar-day-list">
                {dayTasks.map((task) => {
                  const at = epochOf(task.scheduledAt) ?? 0
                  const time = localClock(at, zone)
                  const owner = ownerLabelOf(task)
                  const status = task.status === 'paused' ? s.calendarStatusPaused : s.calendarStatusActive
                  return (
                    <li key={task.id}>
                      <button
                        type="button"
                        class="pixel-calendar__schedule"
                        data-testid="calendar-schedule"
                        data-schedule-id={task.id}
                        data-schedule-kind={task.kind}
                        data-owner-id={ownerIdOf(task) ?? ''}
                        data-status={task.status}
                        aria-label={s.calendarScheduleAria(task.title, time, owner, status)}
                        onClick={() => onOpenSchedule(task.id)}
                      >
                        <span class="pixel-calendar__time">{time}</span>
                        <span class="pixel-calendar__title">{task.title}</span>
                        <span class="pixel-calendar__owner">{owner}</span>
                        <span class="pixel-calendar__status">{status}</span>
                        <span class="pixel-calendar__rule" data-testid="calendar-schedule-rule">
                          {timingText(task, current, zone, s)}
                        </span>
                        <span class="pixel-calendar__next" data-testid="calendar-schedule-next">
                          {nextText(task, current, zone, s)}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        </div>
      )}
    </section>
  )
}
