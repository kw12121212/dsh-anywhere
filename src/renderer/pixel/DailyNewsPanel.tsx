import { useEffect, useState } from 'preact/hooks'
import type { PixelCallResult } from '../../main/pixel-channels'
import { SHELL_STRINGS } from './i18n'
import type { Lang } from './status'
import { decodeSchedulesState, localClock, type SchedulesState } from './town-calendar'
import { buildDailyNews, type DailyNewsHeartNews, type DailyNewsHarvestGroup, recentNewsDays } from './town-daily-news'
import { type LedgerTaskRecord, localDayKey, type TownLedger } from './town-ledger'
import type { TownProject } from './town-development'

/**
 * 小镇日报浮层（pixel-town-daily-news）：广场信箱打开——最近 7 天切换（今天与前 6 天），今天显示四栏
 * （昨日收成 / 等你处理 / 今日日程 / 小镇新闻），回看日只显示昨日收成与小镇新闻并注记。
 * 只读：打开时只调用既有只读端点 schedules {} 一次（与日历同源），不调用写端点、不写存储；任务目标与日程标题只在界面显示。
 * 关闭 / Escape / 焦点回焦沿用 Shell 的像素面板通用机制，面板自己不管焦点；关闭按钮是首个可聚焦元素，其余可聚焦元素只有 7 个日期按钮。
 */
export interface DailyNewsPanelProps {
  lang: Lang
  /** 当前时刻（epoch 毫秒）：由 Shell 注入，缺省 Date.now。 */
  now: () => number
  /** 本机 IANA 时区：日界与时刻按它折算。 */
  zone: string
  /** 当前团队数据的 rooms[]：昨日收成从这里按 task id 取任务目标。 */
  rooms: unknown
  ledger: TownLedger | null
  ledgerTasks: Readonly<Record<string, LedgerTaskRecord>> | null
  /** usage 原始应答（只读 rows）；主机不一致或未加载时为 null。 */
  usage: unknown
  /** usage 来源可用（主机一致且值非 null）：false 时隐藏新解锁的心。 */
  usageAvailable: boolean
  projects: readonly TownProject[] | null | undefined
  /** 当前待处理项的总数与最早时间戳（仅今日栏使用）。 */
  pending: { readonly total: number; readonly earliestAt: number | null }
  /** Bot id → 可读名称（缺省时显示 id）。 */
  botNames?: ReadonlyMap<string, string>
  onClose: () => void
}

type Load = { kind: 'loading' } | { kind: 'loaded'; state: SchedulesState }

function readDateKey(dateKey: string): { year: number; month: number; day: number } {
  const [year, month, day] = dateKey.split('-').map(Number)
  return { year: year ?? 1970, month: month ?? 1, day: day ?? 1 }
}

export function DailyNewsPanel({ lang, now, zone, rooms, ledger, ledgerTasks, usage, usageAvailable, projects, pending, botNames, onClose }: DailyNewsPanelProps): preact.JSX.Element {
  const s = SHELL_STRINGS[lang]
  const [selected, setSelected] = useState<string | null>(null)
  const [load, setLoad] = useState<Load>({ kind: 'loading' })

  // 打开时只调用一次既有只读 schedules {}（与 CalendarPanel 同一接口与解码）；没有 call 或失败按 error 降级，今日日程栏随之隐藏
  useEffect(() => {
    let cancelled = false
    const call = (window as unknown as { dshPixel?: { call?: (endpoint: string, payload: Record<string, unknown>) => Promise<PixelCallResult> } }).dshPixel?.call
    if (typeof call !== 'function') {
      setLoad({ kind: 'loaded', state: { state: 'error' } })
      return () => undefined
    }
    call('schedules', {})
      .then(
        (result) => {
          if (!cancelled) setLoad({ kind: 'loaded', state: decodeSchedulesState(result) })
        },
        () => {
          if (!cancelled) setLoad({ kind: 'loaded', state: { state: 'error' } })
        }
      )
      .catch(() => {
        if (!cancelled) setLoad({ kind: 'loaded', state: { state: 'error' } })
      })
    return () => {
      cancelled = true
    }
  }, [])

  // 只读一次注入时钟：日键与日报内容按同一时刻推算（跨日瞬间不会各算各的）
  const nowMs = now()
  const todayKey = localDayKey(nowMs, zone)
  const days = recentNewsDays(todayKey)
  // 缺省选中今天；选中的日期滚出最近 7 天窗口时（跨日 / 拨钟）回到今天
  const active = selected !== null && days.includes(selected) ? selected : todayKey
  const live = active === todayKey
  const issue = buildDailyNews({
    dayKey: active,
    now: nowMs,
    timeZone: zone,
    rooms,
    ledger,
    ledgerTasks,
    usage,
    usageAvailable,
    projects,
    pending: live ? pending : null,
    schedules: live && load.kind === 'loaded' ? load.state : null,
    live
  })
  const date = readDateKey(active)
  const nameOf = (botId: string): string => botNames?.get(botId) ?? botId
  const emptyHearts = issue.news?.hearts === null || issue.news?.hearts === undefined || issue.news.hearts.length === 0
  const emptyProjects = issue.news?.projects === null || issue.news?.projects === undefined || issue.news.projects.length === 0

  return (
    <section class="pixel-panel pixel-daily-news" role="dialog" aria-label={s.dailyNewsTitle} data-testid="daily-news-panel">
      <header class="pixel-daily-news__header">
        <h2>{s.dailyNewsTitle}</h2>
        <button type="button" class="pixel-daily-news__close" data-testid="daily-news-close" aria-label={s.dailyNewsClose} onClick={onClose}>
          <span aria-hidden="true">×</span>
        </button>
      </header>
      <div class="pixel-daily-news__days" role="group" aria-label={s.dailyNewsDaysLabel}>
        {days.map((day) => {
          const parts = readDateKey(day)
          return (
            <button
              type="button"
              key={day}
              class="pixel-daily-news__day"
              data-testid="daily-news-day"
              data-day={day}
              aria-pressed={day === active ? 'true' : 'false'}
              onClick={() => setSelected(day)}
            >
              {s.dailyNewsDayTab(s.calendarDateLabel(parts.month, parts.day), day === todayKey)}
            </button>
          )
        })}
      </div>
      <h3 class="pixel-daily-news__date" data-testid="daily-news-date" data-day={active}>
        {s.calendarDateWithYear(date.year, date.month, date.day)}
      </h3>
      {!live && (
        <p class="pixel-daily-news__lookback" data-testid="daily-news-lookback-note">
          {s.dailyNewsLookbackNote}
        </p>
      )}
      {issue.harvest !== null && (
        <section class="pixel-daily-news__section" data-testid="daily-news-harvest" data-day={issue.harvest.day} aria-label={s.dailyNewsHarvestHeading}>
          <h3>{s.dailyNewsHarvestHeading}</h3>
          {issue.harvest.groups.length === 0 ? (
            <p class="pixel-panel__empty" data-testid="daily-news-harvest-empty">
              {s.dailyNewsHarvestEmpty}
            </p>
          ) : (
            <ul class="pixel-daily-news__groups">
              {issue.harvest.groups.map((group: DailyNewsHarvestGroup) => (
                <li key={group.botId ?? 'unassigned'} data-testid="daily-news-harvest-group" data-bot-id={group.botId ?? ''}>
                  <p class="pixel-daily-news__group">
                    <span class="pixel-daily-news__bot">{group.botId === null ? s.dailyNewsUnassigned : nameOf(group.botId)}</span>
                    <span class="pixel-daily-news__count">{s.dailyNewsHarvestCount(group.count)}</span>
                  </p>
                  {group.goals.length > 0 && (
                    <ul class="pixel-daily-news__goals">
                      {group.goals.map((goal) => (
                        <li key={goal.taskId} data-testid="daily-news-goal">
                          {goal.text}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {issue.waiting !== null && (
        <section class="pixel-daily-news__section" data-testid="daily-news-waiting" aria-label={s.dailyNewsPendingHeading}>
          <h3>{s.dailyNewsPendingHeading}</h3>
          <p class="pixel-daily-news__line" data-testid="daily-news-pending-total">
            {s.dailyNewsPendingTotal(issue.waiting.total)}
          </p>
          {issue.waiting.waitMs !== null && (
            <p class="pixel-daily-news__line" data-testid="daily-news-pending-wait">
              {s.dailyNewsPendingWaiting(s.dailyNewsDuration(issue.waiting.waitMs))}
            </p>
          )}
          {issue.waiting.total === 0 && <p class="pixel-panel__empty">{s.dailyNewsPendingNone}</p>}
        </section>
      )}
      {issue.schedule !== null && (
        <section class="pixel-daily-news__section" data-testid="daily-news-schedule" aria-label={s.dailyNewsScheduleHeading}>
          <h3>{s.dailyNewsScheduleHeading}</h3>
          <p class="pixel-daily-news__line" data-testid="daily-news-schedule-count">
            {s.dailyNewsSchedulesTotal(issue.schedule.count)}
          </p>
          {issue.schedule.nearest !== null && (
            <p class="pixel-daily-news__line" data-testid="daily-news-schedule-nearest" data-scheduled-at={issue.schedule.nearest.at}>
              {s.dailyNewsScheduleNearest(localClock(issue.schedule.nearest.at, zone), issue.schedule.nearest.title.trim() === '' ? s.dailyNewsUntitled : issue.schedule.nearest.title)}
            </p>
          )}
          {issue.schedule.count === 0 && <p class="pixel-panel__empty">{s.dailyNewsSchedulesNone}</p>}
        </section>
      )}
      {issue.news !== null && (
        <section class="pixel-daily-news__section" data-testid="daily-news-news" aria-label={s.dailyNewsNewsHeading}>
          <h3>{s.dailyNewsNewsHeading}</h3>
          {issue.news.hearts !== null && (
            <ul class="pixel-daily-news__list" data-testid="daily-news-hearts">
              {issue.news.hearts.map((item: DailyNewsHeartNews) => (
                <li key={item.botId} data-testid="daily-news-heart" data-bot-id={item.botId} data-hearts={item.to} data-from={item.from}>
                  {s.dailyNewsHeartNews(nameOf(item.botId), item.to)}
                </li>
              ))}
            </ul>
          )}
          {issue.news.projects !== null && (
            <ul class="pixel-daily-news__list" data-testid="daily-news-projects">
              {issue.news.projects.map((project) => (
                <li key={project.id} data-testid="daily-news-project" data-project-id={project.id}>
                  {(SHELL_STRINGS[lang] as unknown as Record<string, string>)[project.nameKey] ?? project.id}
                </li>
              ))}
            </ul>
          )}
          {emptyHearts && emptyProjects && (
            <p class="pixel-panel__empty" data-testid="daily-news-news-empty">
              {s.dailyNewsNewsEmpty}
            </p>
          )}
        </section>
      )}
    </section>
  )
}
