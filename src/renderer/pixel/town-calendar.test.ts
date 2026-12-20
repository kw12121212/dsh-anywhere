import { describe, expect, it } from 'vitest'
import { type Atlas, parseAtlas } from '../../main/scene/atlas'
import { alertCells, benchCells } from '../../main/scene/ambient'
import { CELL_OPEN_FLOOR, cellKind, type Cell, type FloorLayout, openAreaSeat } from '../../main/scene/layout'
import { buildScene, type Scene } from '../../main/scene/scene'
import { type SceneSpec, parseSceneSpec } from '../../main/scene/spec'
import { SHELL_STRINGS } from './i18n'
import { bulletinBoardCells } from './bulletin-board'
import { townLampCells, townTreeCells } from './daylight'
import { placeOpenAreaFurniture } from './draw-floor'
import {
  calendarBoardCells,
  calendarBoardInteractables,
  calendarBoardRect,
  calendarMonthGrid,
  calendarVisibleTasks,
  clock,
  dayAndTime,
  decodeSchedulesState,
  epochOf,
  everyText,
  isOverdue,
  lateOnce,
  localDateKey,
  monthDayCounts,
  nextText,
  ownerIdOf,
  tasksOnDay,
  timingText,
  type CalendarTask
} from './town-calendar'

const { atlas, spec } = await loadFixture()

/** 仓库根的真实图集与场景规格（测试在 node 里跑）：渲染层 tsconfig 不带 node 类型，经非字面量的动态 import 读文件。 */
async function loadFixture(): Promise<{ atlas: Atlas; spec: SceneSpec }> {
  const fs = (await import('node:fs' as string)) as { readFileSync(path: URL): Uint8Array }
  const root = new URL('../../../', import.meta.url)
  const text = (path: string): string => new TextDecoder().decode(fs.readFileSync(new URL(path, root)))
  return {
    atlas: parseAtlas(JSON.parse(text('assets/pixel/generated/frames.json')) as unknown, fs.readFileSync(new URL('assets/pixel/generated/atlas.bin', root))),
    spec: parseSceneSpec(text('testdata/pixel-office/scene-spec.json'))
  }
}

interface Team {
  sections: { id: string; name?: string }[]
  rooms: { id: string; sectionId: string | null; members: string[]; name?: string }[]
  open?: string[]
  agents?: string[]
}

/** 手工团队快照：按场景管线建出首帧场景，取小镇布局。 */
function layoutOfTeam(team: Team): FloorLayout {
  const bots: Record<string, unknown>[] = []
  for (const room of team.rooms) {
    for (const memberId of room.members) bots.push({ id: memberId, name: `Bot ${memberId}`, sectionId: null, sessionId: memberId, role: '工程师' })
  }
  for (const openId of team.open ?? []) bots.push({ id: openId, name: `Bot ${openId}`, sectionId: null, sessionId: openId, role: '工程师' })
  const state = {
    mainBotIds: [] as string[],
    sections: team.sections,
    rooms: team.rooms.map((room) => ({ id: room.id, name: room.name, members: room.members, sectionId: room.sectionId, sessionId: room.id })),
    bots,
    agents: (team.agents ?? []).map((id) => ({ id, name: `Agent ${id}` }))
  }
  const scene: Scene = buildScene(spec, atlas, state, null, null, 0)
  return scene.layouts.values().next().value as FloorLayout
}

const key = (cell: Cell): string => `${cell.x},${cell.y}`
const keys = (cells: readonly Cell[]): string[] => cells.map(key)
/** 一间房、若干开放区 Bot 与 Agent 的小镇：广场宽度随开放工位数变化。 */
const town = (openCount: number, roomCount = 1, agents = 0): Team => ({
  sections: [{ id: 'sec-a', name: '研发' }],
  rooms: Array.from({ length: roomCount }, (_, index) => ({ id: `room-${index}`, name: `房间 ${index}`, sectionId: 'sec-a', members: [`m-${index}`] })),
  open: Array.from({ length: openCount }, (_, index) => `open-${index}`),
  agents: Array.from({ length: agents }, (_, index) => `agent-${index}`)
})

describe('日历牌位置（town-calendar-plaza-render）', () => {
  it('标准 5 格宽广场：一格在开放区顶行最右的 x+4，紧邻公告栏右半的右侧、不与它重叠', () => {
    const layout = layoutOfTeam(town(0))
    expect(layout.openArea.width).toBe(5)
    const [cell] = calendarBoardCells(layout)
    expect(cell).toEqual({ x: layout.openArea.x + 4, y: layout.openArea.y })
    const bulletin = bulletinBoardCells(layout)
    expect(bulletin.map((at) => at.x)).toEqual([layout.openArea.x + 1, layout.openArea.x + 2])
    expect(keys(bulletin)).not.toContain(key(cell!))
    expect(calendarBoardRect(layout)).toEqual({ x: cell!.x * 16, y: cell!.y * 16, width: 16, height: 16 })
  })

  it('宽广场：仍在顶行最右一格 x + width − 1，单片 16×16', () => {
    for (const openCount of [1, 3, 6, 7, 12, 13, 25]) {
      const layout = layoutOfTeam(town(openCount))
      const cells = calendarBoardCells(layout)
      expect(cells, `open=${openCount}`).toHaveLength(1)
      expect(cells[0], `open=${openCount}`).toEqual({ x: layout.openArea.x + layout.openArea.width - 1, y: layout.openArea.y })
      expect(keys(bulletinBoardCells(layout)), `open=${openCount}`).not.toContain(key(cells[0]!))
      expect(calendarBoardRect(layout), `open=${openCount}`).toEqual({ x: cells[0]!.x * 16, y: cells[0]!.y * 16, width: 16, height: 16 })
    }
  })

  it('多种布局下这一格都是广场开放区地板，不落在开放工位、广场家具、长椅、公告栏、树、路灯、告警格或任何建筑上', () => {
    const cases: [number, number, number][] = [[0, 1, 0], [1, 1, 0], [3, 2, 0], [7, 2, 1], [12, 5, 0], [25, 12, 2]]
    for (const [openCount, roomCount, agents] of cases) {
      const label = `open=${openCount} rooms=${roomCount} agents=${agents}`
      const layout = layoutOfTeam(town(openCount, roomCount, agents))
      const cell = calendarBoardCells(layout)[0]!
      expect(cellKind(layout, cell.x, cell.y), `${label} ${key(cell)}`).toBe(CELL_OPEN_FLOOR)
      for (let index = 0; index < layout.openSeatCount; index++) {
        const seat = openAreaSeat(layout, index)
        if (seat !== null) expect(key(seat), `${label} 工位 ${key(seat)}`).not.toBe(key(cell))
      }
      expect(keys(placeOpenAreaFurniture(layout).map((item) => ({ x: item.x, y: item.y }))), label).not.toContain(key(cell))
      expect(keys(benchCells(layout)), label).not.toContain(key(cell))
      expect(keys(bulletinBoardCells(layout)), label).not.toContain(key(cell))
      expect(keys(townTreeCells(layout)), label).not.toContain(key(cell))
      expect(keys(townLampCells(layout)), label).not.toContain(key(cell))
      expect(keys(alertCells(layout)), label).not.toContain(key(cell))
      for (const room of layout.rooms) {
        const inside = cell.x >= room.x && cell.x < room.x + room.width && cell.y >= room.y && cell.y < room.y + room.height
        expect(inside, `${label} ${room.roomId}`).toBe(false)
      }
    }
  })

  it('缺 openArea 或宽小于 3：没有日历牌（空格子、null 矩形、无交互物）；宽 2 时公告栏占满顶行两格，最右格会撞上它', () => {
    expect(calendarBoardCells(undefined)).toEqual([])
    expect(calendarBoardCells(null)).toEqual([])
    expect(calendarBoardCells({} as never)).toEqual([])
    expect(calendarBoardRect(undefined)).toBeNull()
    expect(calendarBoardInteractables(null)).toEqual([])
    const narrow = { openArea: { x: 1, y: 6, width: 2, height: 2 } }
    expect(calendarBoardCells(narrow)).toEqual([])
    expect(calendarBoardRect(narrow)).toBeNull()
    expect(bulletinBoardCells(narrow as never).map((at) => at.x)).toEqual([1, 2]) // 公告栏占满两格
    const three = { openArea: { x: 1, y: 6, width: 3, height: 2 } }
    expect(calendarBoardCells(three)).toEqual([{ x: 3, y: 6 }])
    expect(bulletinBoardCells(three as never).map((at) => at.x)).toEqual([1, 2])
  })

  it('化身相邻交互物：一项，id calendar-board、提示 avatarCalendar、动作 open-calendar；没有日历牌时为空数组', () => {
    const layout = layoutOfTeam(town(0))
    expect(calendarBoardInteractables(layout)).toEqual([
      { id: 'calendar-board', cell: calendarBoardCells(layout)[0], prompt: 'avatarCalendar', action: { type: 'open-calendar' } }
    ])
    expect(calendarBoardInteractables({} as never)).toEqual([])
  })
})

/** 与 Android core SchedulesTest 同一组夹具：0.3.10 schedulesView 形态。 */
const PROMPT_SENTINEL = 'SENTINEL-PROMPT-7f3a'
const answer = {
  available: true,
  canPause: true,
  tasks: [
    { id: 't1', title: '晨报', prompt: PROMPT_SENTINEL, kind: 'daily', time: '09:00:00', timeZone: 'Asia/Shanghai', scheduledAt: '2026-11-25T01:00:00.000Z', status: 'active', state: 'scheduled', sessionId: 's-b1', botId: 'b1' },
    { id: 't2', title: '周报', prompt: 'x', kind: 'weekly', time: '18:30:00', timeZone: 'America/New_York', weekdays: [1, 2, 3, 4, 5], scheduledAt: '2026-11-24T23:30:00.000Z', status: 'paused', state: 'paused', sessionId: 's-b1', botId: 'b1' },
    { id: 't3', title: '提醒', prompt: '喝水', kind: 'at', scheduledAt: '2026-11-24T03:00:00.000Z', status: 'active', state: 'overdue', sessionId: 's-b2', botId: 'b2' },
    { id: 't4', title: '巡检', prompt: '巡检', kind: 'every', everySeconds: 7200, scheduledAt: '2026-11-24T06:00:00.000Z', status: 'active', sessionId: 'r1', roomId: 'r1' },
    { id: 't5', title: '旧任务', prompt: 'x', kind: 'cron', expression: '0 9 * * 1', timeZone: 'Asia/Shanghai', scheduledAt: '2025-01-06T01:00:00.000Z', status: 'ended', state: 'finished', sessionId: 's-b2', botId: 'b2' },
    { title: 'no id' }
  ]
}
const ready = decodeSchedulesState({ ok: true, value: answer })
const tasks = ready.state === 'ready' ? [...ready.tasks] : []
const t = (id: string): CalendarTask => tasks.find((task) => task.id === id)!

describe('schedules 应答解码与降级（town-calendar-schedules-read-and-degrade）', () => {
  it('可用：tasks 优先、无 id 的项丢弃、数值字段解析、canPause 显式为 true；解码结果里没有 prompt', () => {
    expect(ready).toMatchObject({ state: 'ready', canPause: true })
    expect(tasks.map((task) => task.id)).toEqual(['t1', 't2', 't3', 't4', 't5'])
    expect(t('t2').weekdays).toEqual([1, 2, 3, 4, 5])
    expect(t('t4').everySeconds).toBe(7200)
    expect(t('t4').roomId).toBe('r1')
    expect(t('t1').state).toBe('scheduled')
    expect(t('t3').botId).toBe('b2')
    expect(JSON.stringify(ready).includes(PROMPT_SENTINEL)).toBe(false)
    expect('prompt' in t('t1')).toBe(false)
  })

  it('数组直接取；没有 tasks 时依次退回 schedules、items；tasks 与其它键并存时 tasks 优先；canPause 缺省为 false', () => {
    expect(decodeSchedulesState({ ok: true, value: [{ id: 'a' }] })).toEqual({ state: 'ready', tasks: [expect.objectContaining({ id: 'a' })], canPause: false })
    expect(decodeSchedulesState({ ok: true, value: { schedules: [{ id: 's1' }] } })).toMatchObject({ state: 'ready', tasks: [expect.objectContaining({ id: 's1' })] })
    expect(decodeSchedulesState({ ok: true, value: { items: [{ id: 'i1' }] } })).toMatchObject({ state: 'ready', tasks: [expect.objectContaining({ id: 'i1' })] })
    expect(decodeSchedulesState({ ok: true, value: { tasks: [{ id: 'task' }], schedules: [{ id: 'legacy' }] } })).toMatchObject({ state: 'ready', tasks: [expect.objectContaining({ id: 'task' })] })
    expect(decodeSchedulesState({ ok: true, value: { tasks: [] } })).toEqual({ state: 'ready', tasks: [], canPause: false })
    expect(decodeSchedulesState({ ok: true, value: {} })).toEqual({ state: 'ready', tasks: [], canPause: false })
    expect(decodeSchedulesState({ ok: true, value: null })).toEqual({ state: 'ready', tasks: [], canPause: false })
  })

  it('降级：available 为 false → disabled；bot/not-found → unsupported；其它失败与空应答 → error', () => {
    expect(decodeSchedulesState({ ok: true, value: { available: false, tasks: [] } })).toEqual({ state: 'disabled' })
    expect(decodeSchedulesState({ ok: true, value: { available: true, tasks: [] } })).toMatchObject({ state: 'ready' })
    expect(decodeSchedulesState({ ok: false, reason: 'refused', error: 'Target not found', code: 'bot/not-found' })).toEqual({ state: 'unsupported' })
    expect(decodeSchedulesState({ ok: false, reason: 'refused', error: 'boom', code: 'bot/other' })).toEqual({ state: 'error' })
    expect(decodeSchedulesState({ ok: false, reason: 'network', error: 'offline' })).toEqual({ state: 'error' })
    expect(decodeSchedulesState(null)).toEqual({ state: 'error' })
    expect(decodeSchedulesState(undefined)).toEqual({ state: 'error' })
  })
})

describe('可见任务与归属', () => {
  it('只保留 status 为 active / paused 且 scheduledAt 可解析的任务：ended / finished、未知状态、无效或缺失日期都不列入', () => {
    const base = { title: 'x', kind: 'daily', time: '09:00:00', botId: 'b1', roomId: null, timeZone: null, weekdays: [], expression: null, everySeconds: null, state: 'scheduled', sessionId: null }
    const list: CalendarTask[] = [
      { ...base, id: 'on', status: 'active', scheduledAt: '2026-11-25T01:00:00.000Z' },
      { ...base, id: 'paused', status: 'paused', scheduledAt: '2026-11-25T01:00:00.000Z' },
      { ...base, id: 'ended', status: 'ended', scheduledAt: '2025-01-06T01:00:00.000Z' },
      { ...base, id: 'finished', status: 'finished', scheduledAt: '2026-11-25T01:00:00.000Z' },
      { ...base, id: 'weird', status: 'someday', scheduledAt: '2026-11-25T01:00:00.000Z' },
      { ...base, id: 'invalid', status: 'active', scheduledAt: 'not a date' },
      { ...base, id: 'missing', status: 'active', scheduledAt: null }
    ]
    expect(calendarVisibleTasks(list).map((task) => task.id)).toEqual(['on', 'paused'])
    expect(epochOf('2026-11-25T01:00:00.000Z')).toBe(Date.parse('2026-11-25T01:00:00.000Z'))
    expect(epochOf('nope')).toBeNull()
    expect(epochOf(null)).toBeNull()
  })

  it('归属：非空 botId 优先于 roomId；没有 botId 取 roomId；都空为 null', () => {
    expect(ownerIdOf({ botId: 'b1', roomId: 'r1' })).toBe('b1')
    expect(ownerIdOf({ botId: null, roomId: 'r1' })).toBe('r1')
    expect(ownerIdOf({ botId: '', roomId: 'r1' })).toBe('r1')
    expect(ownerIdOf({ botId: null, roomId: null })).toBeNull()
    expect(ownerIdOf({ botId: 'b1', roomId: null })).toBe('b1')
  })
})

describe('月视图网格、月标记与日列表', () => {
  it('周一起始 7 列：月外为 null、月内为 { day, dateKey }，行数刚好容纳整月', () => {
    const nov = calendarMonthGrid(2026, 11) // 2026-11-01 是周日
    expect(nov).toHaveLength(42)
    expect(nov.slice(0, 6)).toEqual([null, null, null, null, null, null])
    expect(nov[6]).toEqual({ day: 1, dateKey: '2026-11-01' })
    expect(nov[35]).toEqual({ day: 30, dateKey: '2026-11-30' })
    expect(nov.slice(36).every((cell) => cell === null)).toBe(true)
    const feb = calendarMonthGrid(2024, 2) // 闰年，2024-02-01 是周四
    expect(feb).toHaveLength(35)
    expect(feb.slice(0, 3)).toEqual([null, null, null])
    expect(feb[3]).toEqual({ day: 1, dateKey: '2024-02-01' })
    expect(feb[31]).toEqual({ day: 29, dateKey: '2024-02-29' })
    const sep = calendarMonthGrid(2026, 9) // 2026-09-01 是周二
    expect(sep).toHaveLength(35)
    expect(sep[0]).toBeNull()
    expect(sep[1]).toEqual({ day: 1, dateKey: '2026-09-01' })
    expect(sep[30]).toEqual({ day: 30, dateKey: '2026-09-30' })
  })

  const base = { title: 'x', kind: 'daily', time: '09:00:00', timeZone: null, weekdays: [], expression: null, everySeconds: null, state: 'scheduled', sessionId: null }
  const mixed: CalendarTask[] = [
    { ...base, id: 'a', status: 'active', scheduledAt: '2026-11-24T23:30:00.000Z', botId: 'botA', roomId: null },
    { ...base, id: 'b', status: 'paused', scheduledAt: '2026-11-25T01:00:00.000Z', botId: 'botB', roomId: null },
    { ...base, id: 'a0', status: 'active', scheduledAt: '2026-11-25T01:00:00.000Z', botId: 'botB', roomId: 'room-1' },
    { ...base, id: 'd', status: 'ended', scheduledAt: '2026-11-25T01:00:00.000Z', botId: 'botB', roomId: null },
    { ...base, id: 'none', status: 'active', scheduledAt: '2026-11-25T01:00:00.000Z', botId: null, roomId: null }
  ]

  it('本地日期键按给定时区取 YYYY-MM-DD：跨日（上海已是次日、纽约仍是当天）', () => {
    const ms = Date.parse('2026-11-24T16:30:00.000Z')
    expect(localDateKey(ms, 'Asia/Shanghai')).toBe('2026-11-25')
    expect(localDateKey(ms, 'America/New_York')).toBe('2026-11-24')
    expect(localDateKey(Date.parse('2025-12-31T20:00:00.000Z'), 'Asia/Shanghai')).toBe('2026-01-01')
    expect(localDateKey(Date.parse('2025-12-31T20:00:00.000Z'), 'America/New_York')).toBe('2025-12-31')
  })

  it('月标记只数可见任务、按 scheduledAt 的本地日期归月：同一时刻在上海是 25 日、在纽约是 24 日；已结束的不计；按归属过滤', () => {
    expect(monthDayCounts(mixed, 2026, 11, 'Asia/Shanghai')).toEqual({ '2026-11-25': 4 })
    expect(monthDayCounts(mixed, 2026, 11, 'America/New_York')).toEqual({ '2026-11-24': 4 })
    expect(monthDayCounts(mixed, 2026, 11, 'Asia/Shanghai', 'botB')).toEqual({ '2026-11-25': 2 })
    expect(monthDayCounts(mixed, 2026, 11, 'Asia/Shanghai', 'nobody')).toEqual({})
    expect(monthDayCounts(mixed, 2026, 12, 'Asia/Shanghai')).toEqual({})
    // 跨年：纽约的 12 月 31 日下午在上海已是次年 1 月 1 日
    const nye: CalendarTask[] = [{ ...base, id: 'nye', status: 'active', scheduledAt: '2025-12-31T20:00:00.000Z', botId: null, roomId: null }]
    expect(monthDayCounts(nye, 2025, 12, 'Asia/Shanghai')).toEqual({})
    expect(monthDayCounts(nye, 2026, 1, 'Asia/Shanghai')).toEqual({ '2026-01-01': 1 })
    expect(monthDayCounts(nye, 2025, 12, 'America/New_York')).toEqual({ '2025-12-31': 1 })
  })

  it('日列表按 scheduledAt 升序、同一时刻按 id 码点升序；已结束与未归属（过滤时）按规则处理', () => {
    const shanghai = tasksOnDay(mixed, '2026-11-25', 'Asia/Shanghai')
    // a 在 23:30Z（上海 25 日 07:30），b 与 a0 同在 01:00Z（25 日 09:00），a0 排在 b 前；d 已结束不列
    expect(shanghai.map((task) => task.id)).toEqual(['a', 'a0', 'b', 'none'])
    expect(tasksOnDay(mixed, '2026-11-25', 'Asia/Shanghai', 'botB').map((task) => task.id)).toEqual(['a0', 'b'])
    expect(tasksOnDay(mixed, '2026-11-24', 'America/New_York').map((task) => task.id)).toEqual(['a', 'a0', 'b', 'none'])
    expect(tasksOnDay(mixed, '2026-11-24', 'Asia/Shanghai')).toEqual([])
    expect(tasksOnDay(mixed, '2026-11-25', 'Asia/Shanghai', 'none-such')).toEqual([])
  })
})

/** 与 Android core SchedulesTest 同一组注入值：2026-11-24 12:00 上海。 */
const NOW = Date.parse('2026-11-24T04:00:00Z')
const ZONE = 'Asia/Shanghai'
const zh = SHELL_STRINGS.zh
const en = SHELL_STRINGS.en

describe('时间规则与文案（对照 SchedulesTest，注入 now 与时区）', () => {
  it('clock：HH:mm，秒非零时 HH:mm:ss；无法解析取前 5 个字符', () => {
    expect(clock('09:00:00')).toBe('09:00')
    expect(clock('07:05:30')).toBe('07:05:30')
    expect(clock('18:30')).toBe('18:30')
    expect(clock('')).toBe('')
    expect(clock(null)).toBe('')
    expect(clock('later')).toBe('later')
  })

  it('中文 timingText：一次 / 每天 / 工作日 / 周末 / 指定星期 / 每隔 / 按计划 / 自定义，任务时区不同加后缀', () => {
    expect(timingText(t('t1'), NOW, ZONE, zh)).toBe('每天 09:00')
    expect(timingText(t('t2'), NOW, ZONE, zh)).toBe('每个工作日 18:30（America/New_York）')
    expect(timingText(t('t3'), NOW, ZONE, zh)).toBe('一次，11月24日 11:00')
    expect(timingText(t('t4'), NOW, ZONE, zh)).toBe('每 2 小时')
    expect(timingText(t('t5'), NOW, ZONE, zh)).toBe('按计划 0 9 * * 1')
    expect(timingText({ ...t('t2'), weekdays: [3, 1], time: '07:05:00', timeZone: null }, NOW, ZONE, zh)).toBe('每周一、周三 07:05')
    expect(timingText({ ...t('t2'), weekdays: [6, 7], time: '07:05:30', timeZone: 'Asia/Shanghai' }, NOW, ZONE, zh)).toBe('每个周末 07:05:30')
    expect(timingText({ ...t('t2'), weekdays: [3, 1, 1], time: '07:05:00', timeZone: null }, NOW, ZONE, zh)).toBe('每周一、周三 07:05')
    expect(timingText({ ...t('t2'), weekdays: [1, 2, 3, 4, 5, 6, 7], time: '07:05:00', timeZone: null }, NOW, ZONE, zh)).toBe('每天 07:05')
    expect(timingText({ ...t('t5'), timeZone: 'America/New_York' }, NOW, ZONE, zh)).toBe('按计划 0 9 * * 1（America/New_York）')
    expect(timingText({ ...t('t5'), kind: 'rrule' }, NOW, ZONE, zh)).toBe('自定义计划')
    expect(timingText({ ...t('t3'), kind: 'after' }, NOW, ZONE, zh)).toBe('一次，11月24日 11:00')
    expect(timingText({ ...t('t3'), scheduledAt: 'nope' }, NOW, ZONE, zh)).toBe('一次')
    expect(timingText({ ...t('t1'), kind: 'someday' }, NOW, ZONE, zh)).toBe('')
  })

  it('English timingText', () => {
    expect(timingText(t('t1'), NOW, ZONE, en)).toBe('Every day at 09:00')
    expect(timingText(t('t2'), NOW, ZONE, en)).toBe('Every weekday at 18:30 (America/New_York)')
    expect(timingText({ ...t('t2'), weekdays: [1, 2, 3, 4, 5, 6, 7], time: '07:05:00', timeZone: null }, NOW, ZONE, en)).toBe('Every day at 07:05')
    expect(timingText({ ...t('t2'), weekdays: [3, 1], time: '07:05:00', timeZone: null }, NOW, ZONE, en)).toBe('Every Mon, Wed at 07:05') // 星期去重后升序
    expect(timingText({ ...t('t2'), weekdays: [6, 7], time: '07:05:30', timeZone: null }, NOW, ZONE, en)).toBe('Every weekend at 07:05:30')
    expect(timingText({ ...t('t5'), timeZone: 'America/New_York' }, NOW, ZONE, en)).toBe('On the schedule 0 9 * * 1 (America/New_York)')
    expect(timingText({ ...t('t5'), kind: 'rrule' }, NOW, ZONE, en)).toBe('Custom schedule')
    expect(timingText(t('t3'), NOW, ZONE, en)).toBe('Once, Nov 24, 11:00')
    expect(timingText(t('t4'), NOW, ZONE, en)).toBe('Every 2 hours')
  })

  it('everyText：按天 / 小时 / 分钟', () => {
    expect(everyText(2700, zh)).toBe('每 45 分钟')
    expect(everyText(60, zh)).toBe('每分钟')
    expect(everyText(3600, zh)).toBe('每小时')
    expect(everyText(0, zh)).toBe('')
    expect(everyText(86400, zh)).toBe('每天')
    expect(everyText(3 * 86400, zh)).toBe('每 3 天')
    expect(everyText(7200, zh)).toBe('每 2 小时')
    expect(everyText(90, zh)).toBe('每 2 分钟') // 四舍五入到分钟
    expect(everyText(null, zh)).toBe('')
    expect(everyText(60, en)).toBe('Every minute')
    expect(everyText(3600, en)).toBe('Every hour')
    expect(everyText(0, en)).toBe('')
    expect(everyText(86400, en)).toBe('Every day')
    expect(everyText(3 * 86400, en)).toBe('Every 3 days')
  })

  it('中文 nextText：下次 / 已暂停 / 已逾期 / 已结束；无 state 时按时间推断逾期', () => {
    expect(nextText(t('t1'), NOW, ZONE, zh)).toBe('下次：11月25日 09:00')
    expect(nextText(t('t2'), NOW, ZONE, zh)).toBe('已暂停')
    expect(nextText(t('t3'), NOW, ZONE, zh)).toBe('已逾期：11月24日 11:00')
    expect(nextText(t('t5'), NOW, ZONE, zh)).toBe('已结束')
    expect(nextText({ ...t('t3'), state: null }, NOW, ZONE, zh)).toBe('已逾期：11月24日 11:00')
    expect(isOverdue(t('t3'), NOW)).toBe(true)
    expect(isOverdue({ ...t('t3'), state: null }, NOW)).toBe(true)
    expect(isOverdue(t('t1'), NOW)).toBe(false)
    expect(isOverdue({ ...t('t1'), state: null }, NOW)).toBe(false) // 未到点
    expect(isOverdue({ ...t('t2'), state: null }, NOW)).toBe(false) // 已暂停的不算逾期
  })

  it('English nextText', () => {
    expect(nextText(t('t1'), NOW, ZONE, en)).toBe('Next: Nov 25, 09:00')
    expect(nextText(t('t2'), NOW, ZONE, en)).toBe('Paused')
    expect(nextText(t('t3'), NOW, ZONE, en)).toBe('Overdue: Nov 24, 11:00')
    expect(nextText(t('t5'), NOW, ZONE, en)).toBe('Finished')
  })

  it('dayAndTime：与 now 不同年份带年份；时刻按注入时区换算，午夜是 00:00', () => {
    const old = Date.parse('2025-01-06T01:00:00Z')
    expect(dayAndTime(old, NOW, ZONE, zh)).toBe('2025年1月6日 09:00')
    expect(dayAndTime(old, NOW, ZONE, en)).toBe('Jan 6, 2025, 09:00')
    // 2026-11-24 03:00Z：上海 11 点、纽约前一天 22 点
    expect(dayAndTime(Date.parse('2026-11-24T03:00:00Z'), NOW, 'America/New_York', zh)).toBe('11月23日 22:00')
    // 16:00Z 在上海是次日零点
    expect(dayAndTime(Date.parse('2026-11-24T16:00:00Z'), NOW, ZONE, zh)).toBe('11月25日 00:00')
    expect(dayAndTime(Date.parse('2026-11-24T16:00:00Z'), NOW, ZONE, en)).toBe('Nov 25, 00:00')
    // 跨年：now 在 2026 年、任务在 2027 年
    expect(dayAndTime(Date.parse('2027-01-01T00:30:00Z'), NOW, ZONE, zh)).toBe('2027年1月1日 08:30')
  })

  it('lateOnce：到点的一次性任务（at / after）', () => {
    expect(lateOnce(t('t3'), NOW)).toBe(true)
    expect(lateOnce({ ...t('t3'), kind: 'after' }, NOW)).toBe(true)
    expect(lateOnce({ ...t('t3'), kind: 'after', scheduledAt: '2026-11-25T01:00:00.000Z' }, NOW)).toBe(false)
    expect(lateOnce(t('t1'), NOW)).toBe(false)
  })
})
