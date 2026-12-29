// 像素办公室外壳（electron-office-readonly-shell → electron-office-chat-ops-wiring → pixel-town-map）：
// 两级导航（小镇全景 → 建筑内部）+ 常驻 Canvas + 会话内的聊天面板与审批/写操作停靠区 + HUD（搜索、需要你、静音、离线与缓存）。
// 导航、搜索、需要你、未读由 shell.ts 的纯函数派生，小镇全景的 DOM 街区与建筑列表只读 town.ts 的视图模型；
// 停靠区卡片由 approvals.ts 按 tech 登记的数据源解码，
// 写调用只经 ApprovalDock / ChatPanel 发出。离线时状态条与面包屑同时提示（不在像素场景内画水印）。
import { useCallback, useEffect, useMemo, useRef, useState, useLayoutEffect } from 'preact/hooks'
import type { ConnectionSnapshot } from '../../main/dsbot/connection'
import type { Atlas } from '../../main/scene/atlas'
import { buildScene, type Scene } from '../../main/scene/scene'
import type { SceneSpec } from '../../main/scene/spec'
import type { PixelNotice, PixelOfflineQueueUsage, PixelQueuedSend, PixelSearchHit, PixelTeamPayload } from './env'
import { ApprovalDock } from './ApprovalDock'
import { buildControlModel, buildDockModel } from './approvals'
import { ChatPanel } from './ChatPanel'
import type { RosterMember } from './chat'
import { canSteerWhenBusy, decodeImageLimits } from './chat-interaction'
import { FriendshipHearts } from './FriendshipHearts'
import { APPROVAL_STRINGS, INWORLD_STRINGS, MANAGE_STRINGS, ROOM_OBJECTS_STRINGS, SETTINGS_STRINGS, SHELL_STRINGS, TOOLS_STRINGS, type InworldStrings, type ShellStrings } from './i18n'
import { ManageAgentsPanel } from './ManageAgentsPanel'
import { ManageBotsPanel } from './ManageBotsPanel'
import { ManageBrowserPanel } from './ManageBrowserPanel'
import { ManageMemoryPanel } from './ManageMemoryPanel'
import { SettingsPanel, type SettingsTab } from './SettingsPanel'
import { CalendarPanel } from './CalendarPanel'
import { DailyNewsPanel } from './DailyNewsPanel'
import { PixelIcon } from './PixelIcon'
import { decodeSideChats } from './side-chat'
import { browserSoundHost, createSoundPlayer, soundEventForNotice } from './sound'
import { buildUsagePayload } from './settings-integrations'
import { DEFAULT_AVATAR_SEED, DEFAULT_SOUND_MUTED, DEFAULT_SOUND_VOLUME, loadLocalAvatarSeed, loadLocalSoundPrefs, saveLocalSoundPrefs, type LocalSoundPrefs } from './settings-prefs'
import type { Cell, FloorLayout } from '../../main/scene/layout'
import { RoomObjectsPanel, type RoomObjectTab } from './RoomObjectsPanel'
import { StatusLamp } from './StatusPanel'
import { statusView } from './status'
import { createSurface, paint } from './canvas-painter'
import { BEAT_MS, createAnimationClock, hasVisibleAnimation, hasVisibleTownAnimation, needsSceneTick, type AnimationClock, type AnimationClockEnv } from './animation-clock'
import { drawFloor, frameCountOf, type AvatarDrawState, type Highlight, TILE_PX } from './draw-floor'
import { advanceAvatar, avatarFollowFrame, avatarLayoutUsable, avatarRoomOfCell, findAdjacentInteractable, planClickMove, planKeyboardMove, restoreAvatar, sanitizeAvatarSaved, spawnAvatarCell, villagerInteractables, type AvatarDirection, type AvatarInteractable, type AvatarRuntime, type AvatarStep } from './avatar'
import { bulletinBoardInteractables, pendingKindIcon } from './bulletin-board'
import { calendarBoardInteractables } from './town-calendar'
import { readPathfindingRules, type PathfindingRules } from '../../main/scene/pathfinding'
import { avatarAppearance, type Appearance } from '../../main/scene/appearance'
import type { AvatarSaved } from '../../main/pixel-channels'
import { type DaylightState, phaseAtHour, seasonAtMonth } from './daylight'
import { drawTown, isIndoors } from './draw-town'
import { bubbleKey, computeSceneBubbles, sceneBubblesSignature, type SceneBubbleOverlay } from './scene-bubbles'
import { computeFarmHitTargets, computeHitTargets, farmCropAnchors, hitTargetKey, hitTargetsSignature, isDragPast, type FarmCropAnchor, type HitAction, type HitTarget } from './scene-hit-targets'
import { computeInworldPanels, INWORLD_BORDER, inworldPanelsSignature, toInworldDrawLayer, type InworldPanel, type InworldRow } from './inworld-info'
import { buildFarmCrops, type FarmCrop, type FarmCrops, type FarmPlot } from './farm-crops'
import { cropHarvestState, farmAdjacentInteractables, farmBinCounts, farmCropEntries, farmFacingForKey, farmHarvestView, farmStep, FARM_SPAWN, FARM_SPAWN_FACING, type FarmBinCounts, type FarmFacing, type FarmHarvestView, type FarmInteractable } from './farm-harvest'
import { buildFarmLayout, farmBuildingOrder, farmFramingPx, orderedFarmPlots, type FarmLayout, type FarmPlotRow } from './farm-map'
import { drawFarm } from './draw-farm'
import {
  MAX_SCALE,
  clampFrame,
  fitFrame,
  fitScale,
  frameViewport,
  panBy,
  roomFraming,
  transitionFrame,
  zoomBy,
  type CameraFrame,
  type FramingRect
} from './camera'
import {
  dialogTargetFor,
  isChatDialogCollapsed,
  isDialogShortcut,
  readChatDialogPrefs,
  withChatDialogCollapsed,
  withoutChatDialogCollapsed,
  writeChatDialogPrefs,
  type ChatDialogPrefs,
  type DialogTarget
} from './chat-dialog'
import { DialogAvatar } from './DialogAvatar'
import { browserEnv, createScheduler, type RepaintScheduler } from './scheduler'
import {
  blockScrolls,
  buildNeedsYou,
  buildSearchIndex,
  deriveUnread,
  initialNav,
  jumpToBlock,
  navBack,
  navOpen,
  pendingRoomIds,
  search,
  shortcutFor,
  type Level,
  type NavState,
  type PendingItem
} from './shell'
import { blockFraming, buildTownBlocks, plazaFraming, townFraming, workingRoomIds } from './town'
import { computeTownLedger, isValidHostId, localDayKey, readTownLedgerCache, roomTaskList, writeTownLedgerCache, type LedgerTaskRecord, type RoomTaskEntry, type TownLedger } from './town-ledger'
import { newlyUnlockedProjects, projectBoardInteractables, readTownCelebrated, unlockedProjects, writeTownCelebrated, type TownProject } from './town-development'
import { earliestPendingAt, isDailyNewsUnread, mailboxInteractables, readDailyNewsReadDay, writeDailyNewsReadDay } from './town-daily-news'
import { friendshipHearts, friendshipSignature, friendshipStates } from './town-friendship'
import { TownProjectsPanel } from './TownProjectsPanel'
import type { Action, Lang } from './status'

export interface ShellProps {
  lang: Lang
  platform: string
  team: PixelTeamPayload | null
  online: boolean
  /** 在线连接快照：传入后顶栏渲染状态灯与紧凑提示条；缺省（既有组件测试直接挂 Shell）时不渲染。 */
  snapshot?: ConnectionSnapshot
  atlas: Atlas
  spec: SceneSpec
  /** 昼夜与四季的时钟（毫秒时间戳），缺省 Date.now；测试注入固定时间，场景逻辑与 golden 都不读它。 */
  now?: () => number
  /** 小镇发展项目表（pixel-town-development）：缺省空表（既有组件测试直接挂 Shell 不传）。 */
  projects?: readonly TownProject[]
}

// 离线队列占用的附件字节文本（electron-offline-first）：B / KiB / MiB，MiB 保留一位小数
function formatBytesText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
}

const EMPTY_PROJECTS: readonly TownProject[] = []
/** 烟花的像素方块（pixel-town-development）：固定 12 块，按角度均匀散开——确定性，不用随机；偏移经 CSS 变量交给动画。 */
const FIREWORK_SPARKS: readonly { readonly left: number; readonly top: number; readonly dx: number; readonly dy: number }[] = Array.from({ length: 12 }, (_, index) => {
  const angle = (index / 12) * Math.PI * 2
  const radius = 28 + (index % 3) * 10
  return { left: 50 + Math.cos(angle) * 6, top: 44 + Math.sin(angle) * 4, dx: Math.round(Math.cos(angle) * radius), dy: Math.round(Math.sin(angle) * radius - 18) }
})

export interface ShellControl {
  openSearch(): void
  openNeedsYou(): void
  openManageBots(): void
  openManageAgents(): void
  openManageMemory(): void
  openManageBrowser(): void
  pushNotice(notice: PixelNotice): void
}

let control: ShellControl | null = null
/** 供入口把快捷键与推送转给当前挂载的骨架（页面只有一个实例）。 */
export function shellControl(): ShellControl | null {
  return control
}

/** 布局里的建筑包围盒；测试与旧数据的布局替身可以没有 rooms（取景与热区按没有建筑处理，不抛错）。 */
function roomsOf(layout: Pick<FloorLayout, 'rooms'> | undefined): readonly { readonly roomId: string; readonly x: number; readonly y: number; readonly width: number; readonly height: number }[] {
  return layout?.rooms ?? []
}

/** 信息面板里的一行文字：testid、数据属性、双语可读名称与显示文本，以及它在面板内的行位（世界源像素，相对面板左上角）。 */
interface InworldRowView {
  readonly testid: string
  readonly data: Readonly<Record<string, string>>
  readonly aria: string
  readonly text: string
  readonly row: InworldRow
}

/** 四类面板的 testid（e2e 与单测按它定位；显示器面板可以有多个，按 data-bot-id 区分）。 */
const INWORLD_PANEL_TESTID: Record<InworldPanel['kind'], string> = {
  'whiteboard': 'inworld-whiteboard',
  'sticky-wall': 'inworld-sticky-wall',
  'goal-bar': 'inworld-goal-bar',
  monitor: 'inworld-monitor'
}

/**
 * 信息面板的文字行（electron-office-inworld-info）：任务卡、待办、目标条进度与显示器工具；缩放较小时每面板只有一行摘要。
 * 显示文本与可读名称都是「数据 + 经 I18n 的状态文字」，数据本身不翻译；文本只进 DOM。
 */
function inworldRowViews(panel: InworldPanel, t: InworldStrings, taskStatus: Readonly<Record<string, string>>): InworldRowView[] {
  const statusLabel = (status: string): string => taskStatus[status] ?? status
  const out: InworldRowView[] = []
  const push = (row: InworldRow | undefined, view: Omit<InworldRowView, 'row'>): void => {
    if (row !== undefined) out.push({ ...view, row })
  }
  if (panel.kind === 'whiteboard') {
    if (panel.compact) {
      const count = panel.tasks.length + panel.overflow
      push(panel.rows[0], { testid: 'inworld-task-card', data: { 'data-count': String(count) }, aria: t.summaryTasks(count), text: t.summaryTasks(count) })
      return out
    }
    panel.tasks.forEach((task, index) =>
      push(panel.rows[index], { testid: 'inworld-task-card', data: { 'data-status': task.status }, aria: t.taskAria(task.goal, statusLabel(task.status)), text: `${task.goal} · ${statusLabel(task.status)}` })
    )
    if (panel.overflow > 0) push(panel.rows[panel.tasks.length], { testid: 'inworld-task-overflow', data: { 'data-overflow': String(panel.overflow) }, aria: t.moreTasks(panel.overflow), text: `+${panel.overflow}` })
    return out
  }
  if (panel.kind === 'sticky-wall') {
    const open = panel.todos.filter((todo) => !todo.done).length
    if (panel.compact) {
      push(panel.rows[0], { testid: 'inworld-todo', data: { 'data-open': String(open), 'data-total': String(panel.todos.length) }, aria: t.summaryTodos(open, panel.todos.length), text: t.summaryTodos(open, panel.todos.length) })
      return out
    }
    panel.todos.forEach((todo, index) =>
      push(panel.rows[index], { testid: 'inworld-todo', data: { 'data-done': todo.done ? 'true' : 'false' }, aria: t.todoAria(todo.text, todo.done ? t.todoDone : t.todoOpen), text: `${todo.text} · ${todo.done ? t.todoDone : t.todoOpen}` })
    )
    if (panel.overflow > 0) push(panel.rows[panel.todos.length], { testid: 'inworld-todo-overflow', data: { 'data-overflow': String(panel.overflow) }, aria: t.moreTodos(panel.overflow), text: `+${panel.overflow}` })
    return out
  }
  if (panel.kind === 'goal-bar') {
    const goal = panel.goal
    const progressData = { 'data-done': String(goal.done), 'data-total': String(goal.total), 'data-current': goal.currentIndex === null ? '' : String(goal.currentIndex) }
    if (panel.compact) {
      push(panel.rows[0], { testid: 'inworld-goal-progress', data: progressData, aria: `${t.goalTitle(goal.title)}，${t.goalProgress(goal.done, goal.total)}`, text: t.summaryGoal(goal.done, goal.total) })
      return out
    }
    const stateLabel = goal.currentState === null ? '' : t.stageState[goal.currentState]
    const progressAria = `${t.goalProgress(goal.done, goal.total)}${goal.currentTitle === null ? '' : `，${t.goalCurrent(goal.currentTitle, stateLabel)}`}`
    push(panel.rows[0], { testid: 'inworld-goal-title', data: {}, aria: t.goalTitle(goal.title), text: goal.title })
    push(panel.rows[1], { testid: 'inworld-goal-progress', data: progressData, aria: progressAria, text: `${t.summaryGoal(goal.done, goal.total)}${goal.currentTitle === null ? '' : ` · ${goal.currentTitle}`}` })
    return out
  }
  push(panel.rows[0], { testid: 'inworld-tool', data: { 'data-bot-id': panel.botId, 'data-tool': panel.tool }, aria: t.toolAria(panel.tool), text: panel.tool })
  return out
}

/** 信息面板自身的 data 属性：显示器带 Bot 与工具名，其余带条数与溢出，目标条带阶段进度。 */
function inworldPanelData(panel: InworldPanel): Readonly<Record<string, string>> {
  if (panel.kind === 'monitor') return { 'data-bot-id': panel.botId, 'data-tool': panel.tool }
  if (panel.kind === 'goal-bar') return { 'data-done': String(panel.goal.done), 'data-total': String(panel.goal.total), 'data-current': panel.goal.currentIndex === null ? '' : String(panel.goal.currentIndex) }
  const count = panel.kind === 'whiteboard' ? panel.tasks.length : panel.todos.length
  return { 'data-count': String(count), 'data-overflow': String(panel.overflow) }
}

/** 一块信息面板的 DOM：role=group 带双语可读名称；与小人相交（textVisible 为 false）时只留位图图形、不渲染文字。 */
function InworldPanelView({ panel, strings, taskStatus }: { panel: InworldPanel; strings: InworldStrings; taskStatus: Readonly<Record<string, string>> }): preact.JSX.Element {
  const pct = (part: number, whole: number): string => `${(part / whole) * 100}%`
  return (
    <div
      class="pixel-inworld__panel"
      role="group"
      aria-label={strings.panelAria[panel.labelKey]}
      data-testid={INWORLD_PANEL_TESTID[panel.kind]}
      data-panel-id={panel.id}
      data-compact={panel.compact ? 'true' : 'false'}
      data-text-visible={panel.textVisible ? 'true' : 'false'}
      {...inworldPanelData(panel)}
    >
      {panel.textVisible &&
        inworldRowViews(panel, strings, taskStatus).map((row, index) => (
          <span
            key={`${row.testid}-${index}`}
            class="pixel-inworld__row"
            role="note"
            aria-label={row.aria}
            data-testid={row.testid}
            {...row.data}
            style={{ top: pct(row.row.top, panel.rect.height), height: pct(row.row.height, panel.rect.height), left: pct(row.row.inset, panel.rect.width), width: pct(panel.rect.width - row.row.inset - INWORLD_BORDER, panel.rect.width) }}
          >
            {row.text}
          </span>
        ))}
    </div>
  )
}

/** 系统是否开启减少动态效果（mount 时读一次，之后由 matchMedia 的 change 事件驱动）。 */
function readReducedMotion(): boolean {
  return typeof window !== 'undefined' && (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)
}

/** 浏览器默认的动画时钟环境：定时器、performance.now 与页面可见性。 */
function browserClockEnv(): AnimationClockEnv {
  return {
    setTimer: (callback, ms) => window.setTimeout(callback, ms),
    clearTimer: (handle) => window.clearTimeout(handle as number),
    now: () => performance.now(),
    isVisible: () => document.visibilityState !== 'hidden'
  }
}

/**
 * 顶栏状态灯上动作的回调（add-pixel-status-lamp-retry）：目前只有重试，走与完整面板相同的重试通道
 * （主进程 retry 会清零退避并作废在途握手再重来）。接口缺失安全，并同时吞掉同步抛错与 Promise 拒绝（lamp-retry-error-safe）：
 * 重连中点击不能把未处理异常带到页面上，这次没发出去就等下一次自动重连。
 */
function onStatusLampAction(action: Action): void {
  if (action !== 'retry') return
  try {
    void Promise.resolve(window.dshPixel?.retry?.()).catch(() => {})
  } catch {
    // 同步抛错：与拒绝同样按「这次重试没发出去」处理
  }
}

/** 镜头过渡时长（毫秒）：只在导航目标改变时播一次。 */
const CAMERA_TRANSITION_MS = 250
/** Ctrl/Meta + 滚轮缩放的步进阈值（deltaY 像素）：鼠标滚轮一格约 100，触控板捏合的零碎增量累计到一步再动。 */
const WHEEL_ZOOM_STEP_DELTA = 40
/** 场景外的底色（视口大于小镇或建筑时露出的部分）。 */
const SCENE_BACKGROUND = { r: 6, g: 7, b: 15, a: 255 } as const
/** 聊天对话框让位（electron-office-fullscreen-scene，规格 dialog-inset-room-framing）：对话框展开时镜头取景让出「对话框实测宽 + 间距」的右侧宽度（CSS 像素）。 */
const DIALOG_GAP_CSS = 16
/** 对话框宽度量不到（尚未布局、宿主没有布局引擎）时的回退值：22rem。 */
const DIALOG_FALLBACK_CSS = 352
/** 让位后房间的最小可视宽（CSS 像素）：窗口再窄也不把取景挤没。 */
const MIN_ROOM_VIEW_CSS = 240
/** 浮层打开时聚焦的首个可聚焦元素。 */
const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

// 顶栏图标按钮的紧凑布局（electron-office-hud-skin）：本任务不改 pixel.css，布局用内联样式，颜色走全局按钮规则的主题变量。
const ICON_BUTTON_STYLE = { display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.3rem 0.5rem', lineHeight: '1' }

/**
 * 静态态（减少动态效果或 quiet）下画面的签名：小人画在哪格、什么状态、朝向哪里。这一态下场景 tick 照常推进，
 * 但只有签名变化（状态切换、到达目标格、转身）时才需要重绘。
 * 朝向进签名（electron-office-actor-interaction）：同建筑有人发言、出现新委派时，静止的小人只转身，格子与状态都不变。
 * 公告栏进签名（pixel-town-bulletin-board）：有待处理项贴纸张、否则空白板，场景其他字段不变时也要换画面。
 * 好感度进签名（pixel-town-friendship）：心数跨档只换工位旁的装饰瓦片，不换格也不换小人状态。
 * 信箱未读进签名（pixel-town-daily-news）：打开日报或跨日后旗标瓦片变化，不换格也不换小人状态。
 */
/** 静态态画面签名：只读场景里会改画面的输入（小人、生物、公告栏、已解锁项目、村民心数、信箱未读）；导出仅供单测核对门控口径。 */
export function staticSignature(scene: Scene, bulletinBoardPending: boolean, unlockedKey: string, friendshipKey = '', mailboxUnread = false): string {
  const at = (floorId: string, status: string, facing: string, moving: boolean, cell: { x: number; y: number } | null, targetCell: { x: number; y: number } | null): string => {
    const c = moving ? (targetCell ?? cell) : cell
    return `${floorId}:${status}:${facing}:${c === null ? '-' : `${c.x},${c.y}`}`
  }
  return [
    ...scene.bots.map((b) => `${b.botId}:${at(b.floorId, b.status, b.facing, b.moving, b.cell, b.targetCell)}`),
    ...scene.agents.map((a) => `${a.agentId}:${at(a.floorId, a.status, a.facing, a.moving, a.cell, null)}`),
    // 环境生物（pixel-office-ambient-actors）：静态态下只有生物换格时也要重绘；cell 为 null 的不画，不进签名
    ...(scene.ambient ?? []).flatMap((creature) => (creature.cell === null ? [] : [`${creature.id}:${creature.cell.x},${creature.cell.y}`])),
    // 公告栏（pixel-town-bulletin-board）：待处理有无变化只换公告栏瓦片，不换格也不换小人状态
    `bulletin:${bulletinBoardPending ? 'papers' : 'blank'}`,
    // 小镇发展（pixel-town-development）：已解锁项目集合变化只换项目瓦片，不换格也不换小人状态（烟花动画是 DOM 覆盖层，不进签名）
    `projects:${unlockedKey}`,
    // 村民好感度（pixel-town-friendship）：心数跨档只换工位旁的装饰瓦片，不换格也不换小人状态
    `friendship:${friendshipKey}`,
    // 信箱（pixel-town-daily-news）：未读红旗 ↔ 普通信箱只换广场顶行那一格的瓦片，不换格也不换小人状态
    `mailbox:${mailboxUnread ? 'flag' : 'none'}`
  ].join('|')
}

/**
 * 建筑内部画面里的场景内容签名（非静态态的逐拍重绘门控）：当前显示楼层上全部 Bot 与 Agent 记录（字段全量）的 JSON。
 * 只看当前楼层上的小人——别的楼层的小人不画在建筑内部画面里。数据推送不走这一门（布局、名称等画面输入可能变了，无条件重绘）。
 * doneSeen 是 Map，JSON 化后不含内容：完成态的起止由 status 体现。打勾跳动与四粒粒子不是动画相位驱动的，
 * 而是 doneEffectFor(bot, scene.tick, …) 随 scene.tick 推进（done 动作只有 1 帧，也不进 hasVisibleAnimation），
 * 所以 [scene] 门控对「当前楼层有可见完成动效」另行放行（见该 effect 的 visibleDone）；别的楼层的 done 不在画面里，照常拦截。
 */
/** 建筑内部画面里会改画面的场景内容签名；导出仅供单测核对门控口径。 */
export function floorSceneSignature(scene: Scene, floorId: string): string {
  const records: unknown[] = []
  for (const bot of scene.bots) {
    if (bot.floorId === floorId) records.push(bot)
  }
  for (const agent of scene.agents) {
    if (agent.floorId === floorId) records.push(agent)
  }
  return JSON.stringify(records)
}

/** 一分钟的毫秒数：昼夜档位按分钟桶节流。 */
export const DAYLIGHT_MINUTE_MS = 60_000

/**
 * 昼夜与四季的时钟折算（electron-office-daylight）：注入时钟的毫秒时间戳 → 本地小时与月份 → 档位与季节（规则在 daylight.ts）。
 * 只在渲染层用；场景逻辑、布局、寻路与 golden 都不读时钟。
 */
export function daylightStateAt(nowMs: number): DaylightState {
  const date = new Date(nowMs)
  return { phase: phaseAtHour(date.getHours()), season: seasonAtMonth(date.getMonth() + 1) }
}

/**
 * 昼夜档位的分钟节流器：动画时钟每拍调用 tick 读一次注入时钟，同一分钟（floor(now/60000)）最多重算一次；
 * 重算结果与当前档位 / 季节不同才返回新状态（调用方据此更新 state），否则返回 null。
 */
export function createDaylightTracker(
  now: () => number,
  current: DaylightState,
  recompute: (nowMs: number) => DaylightState = daylightStateAt
): { tick(): DaylightState | null } {
  let state = current
  let minute: number | null = null
  return {
    tick(): DaylightState | null {
      const nowMs = now()
      const bucket = Math.floor(nowMs / DAYLIGHT_MINUTE_MS)
      if (bucket === minute) return null
      minute = bucket
      const next = recompute(nowMs)
      if (next.phase === state.phase && next.season === state.season) return null
      state = next
      return next
    }
  }
}

type Panel = 'none' | 'search' | 'needsyou' | 'bulletin' | 'calendar' | 'projects' | 'daily-news' | 'offline' | 'manage-bots' | 'manage-agents' | 'manage-memory' | 'manage-browser' | 'settings'

// ── 农场视图（pixel-town-farm-map）：模块级纯函数 ──────────────────────────────
type UnknownRecord = Record<string, unknown>
function farmRecord(value: unknown): UnknownRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as UnknownRecord) : null
}
function farmFinite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
function farmText(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}
/**
 * 只读私聊任务卡的数据：只取 bots[].tasks[] 里不带 roomId（缺失或空串）且 id 匹配的条目，同 id 出现在多个 Bot 时取输入顺序第一个。
 * 两个时间只取原始有限值（开始时间：有限的 startedAt，否则有限的 createdAt），缺失为 null——卡上显示占位，不回退 now；
 * 不读 summary / error / result 与正文。
 */
interface FarmPrivateTask {
  readonly botId: string | null
  /** 所属 Bot 的可读名（取所在 bots[] 条目的 name，缺失为 null）。 */
  readonly botName: string | null
  readonly title: string | null
  readonly startedAt: number | null
  readonly updatedAt: number | null
}
function findFarmPrivateTask(team: { bots?: unknown } | null, taskId: string): FarmPrivateTask | null {
  for (const rawBot of Array.isArray(team?.bots) ? team.bots : []) {
    const bot = farmRecord(rawBot)
    if (bot === null || !Array.isArray(bot['tasks'])) continue
    for (const rawTask of bot['tasks'] as unknown[]) {
      const task = farmRecord(rawTask)
      if (task === null || task['id'] !== taskId) continue
      if (typeof task['roomId'] === 'string' && task['roomId'] !== '') continue
      return {
        botId: farmText(bot['id']),
        botName: farmText(bot['name']),
        title: farmText(task['title']),
        startedAt: farmFinite(task['startedAt']) ?? farmFinite(task['createdAt']),
        updatedAt: farmFinite(task['updatedAt'])
      }
    }
  }
  return null
}
/** 本地时区的「YYYY-MM-DD HH:mm」：用本地时间字段拼出，输出不随宿主 locale 变。 */
function formatFarmTime(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
/** 群任务的目标文本（数据，原样显示）：按 roomId 与任务 id 从 rooms[].tasks 取 goal。 */
function farmGoalMap(team: { rooms?: unknown } | null): ReadonlyMap<string, string> {
  const out = new Map<string, string>()
  for (const rawRoom of Array.isArray(team?.rooms) ? team.rooms : []) {
    const room = farmRecord(rawRoom)
    const roomId = farmText(room?.['id'])
    const tasks = farmRecord(room?.['tasks'])
    if (room === null || roomId === null || tasks === null) continue
    for (const [key, rawTask] of Object.entries(tasks)) {
      const task = farmRecord(rawTask)
      if (task === null) continue
      out.set(`${roomId}\u0000${farmText(task['id']) ?? key}`, farmText(task['goal']) ?? '')
    }
  }
  return out
}
/** 小镇布局还没到（或替身场景没有布局）时农场几何用的空布局：农场只读 rooms 的 roomId。 */
const FARM_BASE_LAYOUT: { readonly rooms: readonly [] } = { rooms: [] }

/** 账本任务（pixel-town-ledger）的稳定签名：五字段按固定顺序编码，团队对象换新但内容不变时签名不变。 */
function ledgerTasksSignatureOf(tasks: readonly RoomTaskEntry[]): string {
  return tasks.map((task) => JSON.stringify([task.id, task.botId, task.roomId, task.status, task.updatedAt])).join('\n')
}
const FARM_EMPTY_CROPS: FarmCrops = { plots: [], garden: [] }
/**
 * 作物模型还没算出来时取景用的空农场几何：首次用到才算，模块加载时不碰农场几何
 *（农场相关计算只在农场视图里发生，不进农场的小镇 / 房间渲染与它无关）。
 */
let farmEmptyLayout: FarmLayout | null = null
function farmFallbackLayout(): FarmLayout {
  farmEmptyLayout ??= buildFarmLayout(FARM_BASE_LAYOUT, FARM_EMPTY_CROPS, [])
  return farmEmptyLayout
}
/** 作物形态的可读名称：labelKey 是 ShellStrings 里的键（farmCrop* / farmTree*），缺键时回退通用占位。 */
function farmFormLabel(s: ShellStrings, labelKey: string, fallback: string): string {
  const label = (s as unknown as Record<string, unknown>)[labelKey]
  return typeof label === 'string' && label !== '' ? label : fallback
}

type ChatTarget = { readonly kind: 'room'; readonly id: string } | { readonly kind: 'bot'; readonly id: string }

/** 本机音效偏好（规格 pixel-office-sound-engine）：读不了 localStorage（被禁用、隐私模式）时回退默认，绝不抛出。 */
function readLocalSoundPrefs(): LocalSoundPrefs {
  try {
    return loadLocalSoundPrefs(window.localStorage)
  } catch {
    return { muted: DEFAULT_SOUND_MUTED, volume: DEFAULT_SOUND_VOLUME }
  }
}

/** 顶栏静音按钮把静音与当前音量写回本机偏好：存不了只影响重启后的保持，不影响本次会话。返回是否写成功。 */
function writeLocalSoundPrefs(prefs: LocalSoundPrefs): boolean {
  try {
    saveLocalSoundPrefs(window.localStorage, prefs)
    return true
  } catch {
    // 存不了不阻断：本次会话内静音与音量已生效（存储没变，也就不必通知别的入口）
    return false
  }
}

/** 界面点击 / 悬停音只认这些交互控件（规格 pixel-office-sound-engine）；落在非交互区域不响。 */
const INTERACTIVE_CONTROL_SELECTOR = 'button, [role="button"], a[href], input[type="checkbox"], input[type="radio"], input[type="range"], select, summary'

/** 禁用控件（自身或所在 fieldset 带 disabled，或 aria-disabled="true"）不发声。 */
function isDisabledControl(control: HTMLElement): boolean {
  if (control.getAttribute('aria-disabled') === 'true') return true
  for (let node: HTMLElement | null = control; node !== null; node = node.parentElement) {
    if ('disabled' in node && (node as HTMLButtonElement).disabled === true) return true
  }
  return false
}

/** 事件目标所在的交互控件（自身或祖先）；不在交互控件上、或控件被禁用时返回 null。 */
function interactiveControlOf(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null
  const control = target.closest<HTMLElement>(INTERACTIVE_CONTROL_SELECTOR)
  return control === null || isDisabledControl(control) ? null : control
}

/** 两次脚步的最小间隔（毫秒，单调时钟）：同屏多人走动不至于连成一片。 */
const STEP_MIN_INTERVAL_MS = 120

export function Shell({ lang: propLang, platform, team, online, snapshot, atlas, spec, now: nowProp, projects: projectsProp }: ShellProps): preact.JSX.Element {
  const [langOverride, setLangOverride] = useState<Lang | null>(null)
  const lang: Lang = langOverride ?? propLang
  const s = SHELL_STRINGS[lang]
  const [nav, setNav] = useState<NavState>(initialNav)
  const [panel, setPanel] = useState<Panel>('none')
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('models')
  const [settingsIntSection, setSettingsIntSection] = useState<'im' | 'schedules' | 'usage' | 'secrets' | 'connectors' | 'mail' | undefined>(undefined)
  /** 日历点日程跳转的目标行（schedule-row-<id>）：其它打开设置的入口一律清空，不携带残留目标。 */
  const [settingsScheduleId, setSettingsScheduleId] = useState<string | null>(null)
  const [roomObjectTab, setRoomObjectTab] = useState<RoomObjectTab | null>(null)
  // ── 聊天对话框（electron-office-fullscreen-scene）──
  // 收起偏好按 targetId（建筑或 Bot 私聊）记在 localStorage：挂载时读一次，之后切换只改内存里的同一份并写回；损坏或不可用即默认展开。
  const [dialogPrefs, setDialogPrefs] = useState<ChatDialogPrefs>(() => readChatDialogPrefs())
  /** 对话框页签：聊天（默认；ChatPanel 始终挂载）或成员（在对话框体内显示成员列表与管理入口）。 */
  const [dialogTab, setDialogTab] = useState<'chat' | 'members'>('chat')
  const dialogFrameRef = useRef<HTMLDivElement | null>(null)
  /** 右侧浮动列（外层 chat-placeholder）与列顶的审批浮层承载（架构师裁定 A：审批浮层停在对话框上方、与对话框同列同宽）。 */
  const dialogColumnRef = useRef<HTMLElement | null>(null)
  const dockWrapRef = useRef<HTMLDivElement | null>(null)
  /** 审批浮层此刻是否有卡可渲染：每次渲染后按承载区的子元素数更新，镜头目标 key 与让位宽度都看它。 */
  const dockShownRef = useRef(false)
  useLayoutEffect(() => {
    dockShownRef.current = (dockWrapRef.current?.childElementCount ?? 0) > 0
  })
  const dialogToggleRef = useRef<HTMLButtonElement | null>(null)
  const dialogHandleRef = useRef<HTMLButtonElement | null>(null)
  /** 当前对话框目标与收起状态（每次渲染刷新）：镜头目标 key 与让位宽度在回调里读它。 */
  const dialogTargetRef = useRef<DialogTarget | null>(null)
  const dialogCollapsedRef = useRef(false)
  // 浮层的焦点契约：打开时记下触发元素并聚焦首个可聚焦元素，关闭后回到触发元素（已卸载或不可见则回对话框按钮或消息区）
  const objectsPanelRef = useRef<HTMLDivElement | null>(null)
  const objectsTriggerRef = useRef<HTMLElement | null>(null)
  /** 农场里打开群任务面板时同步记下的触发作物（pixel-town-farm-map）：effect 打开面板时优先用它，用完即清。 */
  const objectsTriggerOverrideRef = useRef<HTMLElement | null | undefined>(undefined)
  const prevObjectsTabRef = useRef<RoomObjectTab | null>(roomObjectTab)
  const roomObjectTabRef = useRef<RoomObjectTab | null>(roomObjectTab)
  roomObjectTabRef.current = roomObjectTab
  /** 点小人热区时先关房间对象面板：这次关闭不回焦触发元素（随后的待处理卡聚焦由 ApprovalDock 负责）。 */
  const skipObjectsRestoreRef = useRef(false)
  const panelRef = useRef<Panel>(panel)
  panelRef.current = panel
  const panelTriggerRef = useRef<HTMLElement | null>(null)
  const prevPanelRef = useRef<Panel>(panel)
  const shellRef = useRef<HTMLDivElement | null>(null)
  const prevDialogRef = useRef<{ collapsed: boolean; targetId: string | null } | null>(null)
  const [query, setQuery] = useState('')
  const [notices, setNotices] = useState<PixelNotice[]>([])
  // 音效引擎（规格 pixel-office-sound-engine）：静音与音量从本机偏好读入，播放器按同一份初值构造
  const [initialSound] = useState(readLocalSoundPrefs)
  const [soundMuted, setSoundMuted] = useState(initialSound.muted)
  const [soundVolume, setSoundVolume] = useState(initialSound.volume)
  const soundRef = useRef(createSoundPlayer(browserSoundHost(), initialSound.muted, initialSound.volume))
  // 设置页改了音效偏好会派发 dsh-pixel-sound，别的窗口改了会来 storage 事件：都重新读本机偏好并同步到状态与播放器。
  useEffect(() => {
    const sync = (): void => {
      const prefs = readLocalSoundPrefs()
      setSoundMuted(prefs.muted)
      setSoundVolume(prefs.volume)
      soundRef.current.setMuted(prefs.muted)
      soundRef.current.setVolume(prefs.volume)
    }
    window.addEventListener('dsh-pixel-sound', sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener('dsh-pixel-sound', sync)
      window.removeEventListener('storage', sync)
    }
  }, [])
  // 界面点击与悬停音（规格 pixel-office-sound-engine）：在根节点委托到交互控件，控件自身的处理器先执行再冒泡到根，
  // 所以点静音按钮时已经是静音态、这次点击不响；点房间格 / 热区先播进入音，再冒播点击音，两者可叠加。
  const lastHoverRef = useRef<HTMLElement | null>(null)
  // 悬停只认真正的移动：真实的指针移动里，边界事件（pointerover）之后必有同坐标的 pointermove，所以 pointerover 先挂起、
  // 同坐标的 pointermove 到了才响。指针静止时版面在它下方变化（全景首帧后建筑热区出现在指针下、列表重排），浏览器只会补发
  // pointerover 而没有 pointermove——那不是悬停，不响。
  const pendingHoverRef = useRef<{ control: HTMLElement; x: number; y: number } | null>(null)
  const onShellClick = (event: Event): void => {
    if (interactiveControlOf(event.target) !== null) soundRef.current.play('click')
  }
  const onShellPointerOver = (event: Event): void => {
    const pointer = event as PointerEvent
    const control = interactiveControlOf(event.target)
    // 移到非交互区清空记录
    if (control === null) {
      lastHoverRef.current = null
      pendingHoverRef.current = null
      return
    }
    pendingHoverRef.current = { control, x: pointer.clientX, y: pointer.clientY }
  }
  const onShellPointerMove = (event: Event): void => {
    const pointer = event as PointerEvent
    const pending = pendingHoverRef.current
    pendingHoverRef.current = null
    // 同一控件（含其子树）内移动或再次进入不重播
    if (pending === null || pending.x !== pointer.clientX || pending.y !== pointer.clientY) return
    if (pending.control === lastHoverRef.current) return
    lastHoverRef.current = pending.control
    soundRef.current.play('hover')
  }
  const [offlineQuery, setOfflineQuery] = useState('')
  const [offlineQueue, setOfflineQueue] = useState<readonly PixelQueuedSend[]>([])
  const [offlineHits, setOfflineHits] = useState<readonly PixelSearchHit[]>([])
  const [offlineCleared, setOfflineCleared] = useState(false)
  // 离线队列占用与「清除离线附件队列」的两步确认（electron-offline-first）
  const [offlineUsage, setOfflineUsage] = useState<PixelOfflineQueueUsage | null>(null)
  const [offlineConfirmClearAttachments, setOfflineConfirmClearAttachments] = useState(false)
  const [offlineAttachmentsCleared, setOfflineAttachmentsCleared] = useState(false)
  const [helloCaps, setHelloCaps] = useState<string[]>([])
  const offlineSearchSeq = useRef(0)
  const [feedTick, setFeedTick] = useState(0)
  const prevTeamRef = useRef(team)
  useEffect(() => {
    if (team !== null && team !== prevTeamRef.current) {
      setFeedTick((n) => n + 1)
    }
    prevTeamRef.current = team
  }, [team])

  // ── 本机成长账本（pixel-town-ledger）────────────────────────────────────
  // 无界面旁路：在线且快照带主机标识时，把 rooms[].tasks 的 done 任务与既有只读端点 usage 的交互日合并进当前主机的
  // localStorage 缓存。usage 只在换主机或恢复在线时读一次（请求只含 timeZone），团队变化只重算；旧应答按主机与
  // 取消标记丢弃。存储不可用、usage 失败或畸形都静默降级为只记完成任务，不碰渲染与交互、不调用写端点。
  const ledgerHostIdRaw = snapshot?.hostId
  const ledgerHostId = online && isValidHostId(ledgerHostIdRaw) ? ledgerHostIdRaw : null
  const ledgerTasks = useMemo(() => roomTaskList(team?.rooms), [team])
  // 团队对象每次推送都是新引用，账本只在五字段任务签名变化时重算：签名不变就不重读缓存、不重解析 usage 历史。
  const ledgerTasksSignature = ledgerTasksSignatureOf(ledgerTasks)
  const ledgerTasksRef = useRef(ledgerTasks)
  ledgerTasksRef.current = ledgerTasks
  // 小镇发展（pixel-town-development）：账本结果按 hostId 归属保存快照——只有快照的主机与当前主机一致时才取 totalCompleted，
  // 切换主机或离线时为 0，不串账；不改账本的计算时机、usage 读取次数、缓存写入与静默降级。
  // 小镇日报（pixel-town-daily-news）同时保留账本缓存的任务记录（只含 id / botId / roomId / 日期）：昨日收成与小镇新闻按天重算要用
  const [ledgerState, setLedgerState] = useState<{ hostId: string; ledger: TownLedger; tasks: Readonly<Record<string, LedgerTaskRecord>> } | null>(null)
  const [ledgerUsage, setLedgerUsage] = useState<{ hostId: string; usage: unknown } | null>(null)
  useEffect(() => {
    if (ledgerHostId === null) return
    let cancelled = false
    try {
      const pending = window.dshPixel?.call?.('usage', buildUsagePayload())
      if (pending === undefined) return
      void pending
        .then((res) => (res.ok ? res.value : null), () => null)
        .then((usage) => {
          if (!cancelled) setLedgerUsage({ hostId: ledgerHostId, usage })
        })
        .catch(() => {})
    } catch {
      // 账本只是旁路统计：读取失败不打扰页面
    }
    return () => {
      cancelled = true
    }
  }, [ledgerHostId])
  useEffect(() => {
    if (ledgerHostId === null) return
    try {
      const storage = window.localStorage
      const cache = readTownLedgerCache(storage, ledgerHostId)
      const usage = ledgerUsage !== null && ledgerUsage.hostId === ledgerHostId ? ledgerUsage.usage : null
      const { cache: next } = computeTownLedger({ tasks: ledgerTasksRef.current, usage, cache, timeZone: buildUsagePayload().timeZone })
      writeTownLedgerCache(storage, ledgerHostId, next)
      setLedgerState({ hostId: ledgerHostId, ledger: next.ledger, tasks: next.tasks })
    } catch {
      // 账本只是旁路统计：存储不可用或数据畸形都不打扰页面
    }
  }, [ledgerHostId, ledgerTasksSignature, ledgerUsage])
  // 解锁只由账本累计数推导（threshold ≤ totalCompleted），不另存解锁状态；项目表缺省为空。
  const projects = projectsProp ?? EMPTY_PROJECTS
  const ledgerTotal = ledgerState !== null && ledgerState.hostId === ledgerHostId ? ledgerState.ledger.totalCompleted : 0
  const unlocked = unlockedProjects(projects, ledgerTotal)
  const unlockedKey = unlocked.map((project) => project.id).join('|')
  const projectsRef = useRef(projects)
  projectsRef.current = projects
  const ledgerTotalRef = useRef(ledgerTotal)
  ledgerTotalRef.current = ledgerTotal
  // 村民好感度（pixel-town-friendship）：只读账本按主机归属派生心数——快照的主机与当前主机一致（在线）时才取，否则为空；
  // 不另存状态、不衰减，成员名片、私聊标题与工位旁装饰都从这两份派生结果取，账本重算即实时更新，切换主机不串账。
  const activeLedger = ledgerState !== null && ledgerState.hostId === ledgerHostId ? ledgerState.ledger : null
  const friendships = useMemo(() => new Map(friendshipStates(activeLedger).map((state) => [state.botId, state] as const)), [activeLedger])
  const heartsByBot = useMemo(() => friendshipHearts(activeLedger), [activeLedger])
  const friendshipKey = friendshipSignature(heartsByBot)
  const heartsByBotRef = useRef(heartsByBot)
  heartsByBotRef.current = heartsByBot
  const activeLedgerTasks = ledgerState !== null && ledgerState.hostId === ledgerHostId ? ledgerState.tasks : null

  // 信箱与小镇日报（pixel-town-daily-news）：已读日期按主机存像素页 localStorage（只存日期 {version, day}），未读 = 已读日期不等于本机今日。
  // 只有在线且快照带合法 hostId 时才读写与显示未读红旗；存储不可用静默降级。打开信箱（热区 / 键盘 / 化身相邻 Enter）即写今日已读，
  // 写失败仍打开浮层、旗标保留；日界按注入时钟与本机 IANA 时区 0 点，不加定时器（跨日靠刷新 / 拨钟后重算）。
  const dailyNewsNow = nowProp ?? ((): number => Date.now())
  const dailyZone = buildUsagePayload().timeZone
  const todayKey = localDayKey(dailyNewsNow(), dailyZone)
  /** 像素页 localStorage（不可用时为 null，调用方静默降级）。 */
  const dailyStorage = (): Storage | null => {
    try {
      return window.localStorage
    } catch {
      return null
    }
  }
  // 读某主机的已读日期：挂载时同步读一次（已读的用户首帧就不亮旗），换主机时在 effect 里重读
  const readDailyState = (hostId: string | null): { hostId: string; day: string | null } | null => {
    if (hostId === null) return null
    const storage = dailyStorage()
    return { hostId, day: storage === null ? null : readDailyNewsReadDay(storage, hostId) }
  }
  const [dailyRead, setDailyRead] = useState<{ hostId: string; day: string | null } | null>(() => readDailyState(ledgerHostId))
  useEffect(() => {
    setDailyRead(readDailyState(ledgerHostId))
  }, [ledgerHostId])
  const dailyReadDay = dailyRead !== null && dailyRead.hostId === ledgerHostId ? dailyRead.day : null
  const dailyNewsUnread = ledgerHostId !== null && isDailyNewsUnread(dailyReadDay, todayKey)
  // 重绘回调里的 drawTown 经 ref 取未读状态（回调不随每次渲染重建）
  const mailboxUnreadRef = useRef(dailyNewsUnread)
  mailboxUnreadRef.current = dailyNewsUnread
  const openDailyNews = (): void => {
    if (ledgerHostId !== null) {
      const storage = dailyStorage()
      if (storage !== null) writeDailyNewsReadDay(storage, ledgerHostId, todayKey)
      // 以存储里的实际值为准：写入成功即今日，存储不可用则为 null（仍未读）
      setDailyRead(readDailyState(ledgerHostId))
    }
    setPanel('daily-news')
  }

  useEffect(() => {
    let alive = true
    const applyCaps = (snap: unknown): void => {
      if (!alive || !snap || typeof snap !== 'object') return
      const caps = (snap as { capabilities?: unknown }).capabilities
      if (Array.isArray(caps)) {
        setHelloCaps(caps.filter((c): c is string => typeof c === 'string'))
      }
    }
    void window.dshPixel?.getSnapshot?.().then(applyCaps).catch(() => {})
    const sub = window.dshPixel?.onSnapshot?.(applyCaps) as (() => void) | { dispose?: () => void } | undefined
    return () => {
      alive = false
      if (typeof sub === 'function') sub()
      else sub?.dispose?.()
    }
  }, [])
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const schedulerRef = useRef<RepaintScheduler | null>(null)
  // canvas 挂载代次：callback ref 在 canvas 真正挂到 DOM 时递增，驱动重绘 effect 重跑
  const [canvasTick, setCanvasTick] = useState(0)
  const canvasCallback = useRef((node: HTMLCanvasElement | null): void => {
    canvasRef.current = node
    if (node !== null) setCanvasTick((n) => n + 1)
  }).current

  const live = (team?.work ?? {}) as Record<string, unknown>
  // ── 动画时钟（pixel-office-animation-clock）──────────────────────────────
  // 两层节拍都在渲染层：场景 tick 是 buildScene 的输入，只在「有 Bot 在走动，或有完成态未满 doneTicks 个节拍」时每拍加一；
  // 动画相位只用于取帧，画面里有可见动画（当前显示楼层上走动的、或处于多帧状态的小人）时每拍加一并请求重绘。
  // 减少动态效果（监听系统设置变化，即时生效）与团队偏好 motion 为 quiet 同口径：相位不推进、恒取首帧，走动中的小人由
  // draw-floor 直接画在目标格，场景 tick 照常推进（完成打勾按时消退）；这一态下只在画面签名变化时重绘。
  const [reducedMotion, setReducedMotion] = useState(readReducedMotion)
  useEffect(() => {
    const query = typeof window === 'undefined' ? undefined : window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (query === undefined || typeof query.addEventListener !== 'function') return
    const onChange = (event: MediaQueryListEvent): void => setReducedMotion(event.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [])
  const quiet = ((team as { prefs?: { motion?: unknown } } | null)?.prefs?.motion ?? undefined) === 'quiet'
  const staticFrames = reducedMotion || quiet
  const doneTicks = spec.int('states', 'states-done', 'doneTicks')
  const reducedRef = useRef(reducedMotion)
  reducedRef.current = reducedMotion
  const quietRef = useRef(quiet)
  quietRef.current = quiet
  const staticRef = useRef(staticFrames)
  staticRef.current = staticFrames

  // 场景：lastSceneRef 是 buildScene 的上一场景输入（数据更新与 tick 推进都用最近一次建出的场景）；
  // prevSceneRef 是上一拍场景，只在场景 tick 推进时更新，供 draw-floor 做格间插值的起点。
  const lastSceneRef = useRef<Scene | null>(null)
  const prevSceneRef = useRef<Scene | null>(null)
  const sceneRef = useRef<Scene | null>(null)
  const [sceneTick, setSceneTick] = useState(0)
  const scene = useMemo(() => {
    const next = buildScene(spec, atlas, team ?? {}, live, lastSceneRef.current, sceneTick)
    lastSceneRef.current = next
    return next
  }, [spec, atlas, team, live, sceneTick])
  sceneRef.current = scene

  const [animPhase, setAnimPhase] = useState(0)
  const animPhaseRef = useRef(animPhase)
  animPhaseRef.current = animPhase
  // 当前拍的起点与进度：走动的 Bot 在一拍之内按 requestAnimationFrame 的进度在上一格与当前格之间插值（取整数像素）
  const beatAtRef = useRef(0)
  const stepRef = useRef(1)
  const navRef = useRef(nav)
  navRef.current = nav
  // 当前显示的楼层（缩略总览为 undefined）：可见动画只看这一层上的小人与 Agent
  const shownFloorRef = useRef<string | undefined>(undefined)
  // 小镇布局（每个楼层键各贴一份只差标签的同一张地图，取任意一份）与当前画面：小镇全景，或建筑内部的目标不是布局里的建筑（如 Bot 私聊）时仍是小镇全景
  const townLayout = scene.layouts.values().next().value as FloorLayout | undefined
  const roomBox = nav.level === 'room' && nav.roomId !== null ? roomsOf(townLayout).find((box) => box.roomId === nav.roomId) : undefined
  /** 当前画面是否是小镇全景（画 drawTown）。 */
  const townVisible = roomBox === undefined
  /** 建筑内部显示的楼层（街区键）：导航带进来的，缺失时取建筑自己的街区。 */
  const roomFloorId = nav.level === 'room' ? (nav.floorId ?? (roomBox === undefined ? undefined : scene.model.roomById.get(roomBox.roomId)?.floorId)) : undefined
  const townVisibleRef = useRef(townVisible)
  townVisibleRef.current = townVisible
  // 重绘用的布局：小镇全景用任意一份副本（全镇一张地图）；建筑内部要用当前街区的那一份——热区与走动重绘按 floorId 过滤小人，
  // 副本只差 floorId 标签，拿别的街区的副本会把这栋楼里的小人全过滤掉（进别的街区的建筑时里面空无一人）
  const shownLayout = roomFloorId === undefined ? townLayout : ((scene.layouts.get(roomFloorId) ?? townLayout) as FloorLayout | undefined)
  const townLayoutRef = useRef(townLayout)
  townLayoutRef.current = shownLayout
  // ── 玩家化身的渲染层状态（electron-office-player-avatar）────────────────
  // 化身不进 Scene / encodeScene（golden 不变），运行态放在 ref 里：外观由本机种子派生（只存本机 localStorage，不上传）。
  const avatarLook = useMemo<Appearance>(() => {
    try {
      return avatarAppearance(atlas, loadLocalAvatarSeed(window.localStorage))
    } catch {
      return avatarAppearance(atlas, DEFAULT_AVATAR_SEED)
    }
  }, [atlas])
  const avatarRuntimeRef = useRef<AvatarRuntime | null>(null)
  /** 收到过团队数据并恢复过：之后的布局变化只重校验，不再读本机保存。 */
  const avatarReadyRef = useRef(false)
  /** 首次读取本机保存尚未返回：此时运行态可能还是空团队布局的广场中心，布局再变也不重校验、不保存、不响应输入。 */
  const avatarRestoringRef = useRef(false)
  const avatarPathRulesRef = useRef<PathfindingRules | null>(null)
  /** 正在走的一步的进度与起点（绘制插值用）。 */
  const avatarStepRef = useRef<{ progress: number; prevCell: Cell | null }>({ progress: 1, prevCell: null })
  const avatarStepFromRef = useRef<CameraFrame | null>(null)
  const avatarRafRef = useRef<number | null>(null)
  const avatarAdjacentRef = useRef<AvatarInteractable | null>(null)
  const avatarPromptRef = useRef<HTMLDivElement | null>(null)
  /** 提示条最近一次定位所用的化身格：提示首次挂载的那一帧 ref 还是 null，挂载后按它补写位置。 */
  const avatarPromptCellRef = useRef<Cell | null>(null)
  /** 组件是否仍挂载：首次读取本机保存的异步回调返回时组件可能已卸载（测试环境拆除后不再碰 document / state）。 */
  const avatarMountedRef = useRef(true)
  const avatarStringsRef = useRef(s)
  avatarStringsRef.current = s
  const [avatarPrompt, setAvatarPrompt] = useState<{ id: string; label: string } | null>(null)
  // 每拍要用的参数经 ref 读取，时钟回调只建一次
  const beatOptsRef = useRef({ doneTicks, frameCountOf: (_status: string, _facing: string): number => 0 })
  beatOptsRef.current = {
    doneTicks,
    frameCountOf: (status, facing) => {
      const anim: string | undefined = atlas.derivation?.stateAnims?.[status]
      return anim === undefined ? 0 : frameCountOf(atlas, anim, facing)
    }
  }
  const clockRef = useRef<AnimationClock | null>(null)
  // ── 昼夜与四季（electron-office-daylight）──────────────────────────────
  // 时钟可注入（默认 Date.now）：动画时钟每拍读一次，同一分钟最多重算一次档位与季节，变了才更新 state 并请求一帧。
  // 页面隐藏时动画时钟停摆，不读钟也不重绘；恢复可见后的第一拍按当前时间刷新。档位只是呈现，不进场景逻辑与 golden。
  const daylightNowRef = useRef(nowProp ?? (() => Date.now()))
  const [daylight, setDaylight] = useState<DaylightState>(() => daylightStateAt(daylightNowRef.current()))
  const daylightRef = useRef(daylight)
  daylightRef.current = daylight
  const daylightTickRef = useRef<(() => void) | null>(null)
  /** 农场作物模型的每分钟节流触发（pixel-town-farm-map）：动画时钟每拍调用，同一分钟最多放行一次重算。 */
  const farmTickRef = useRef<(() => void) | null>(null)
  if (daylightTickRef.current === null) {
    const tracker = createDaylightTracker(daylightNowRef.current, daylight)
    daylightTickRef.current = () => {
      const next = tracker.tick()
      if (next !== null) setDaylight(next)
    }
  }
  if (clockRef.current === null) {
    clockRef.current = createAnimationClock(browserClockEnv(), () => {
      const current = sceneRef.current
      if (current === null) return
      // ① 先判断场景 tick：有走动或完成态未满就加一并重建场景（减少动态效果与 quiet 下条件不变）
      if (needsSceneTick(current, beatOptsRef.current.doneTicks)) {
        prevSceneRef.current = current
        beatAtRef.current = performance.now()
        setSceneTick((t) => t + 1)
      }
      // ② 再判断画面里是否有可见动画：画布常驻挂载；小镇全景看全镇画在画面里的小人（不按 floorId 过滤，在建筑里的小人在屋顶之下不计），
      //    建筑内部只看当前楼层
      const floorId = shownFloorRef.current
      const mounted = canvasRef.current !== null
      const layout = townLayoutRef.current
      // 农场视图没有逐拍动画：不推进相位（只在导航、镜头与作物模型变化时重绘）
      const visible = farmViewRef.current ? false : townVisibleRef.current
        ? layout !== undefined && hasVisibleTownAnimation(current, beatOptsRef.current.frameCountOf, (who) => who.cell === null || !isIndoors(layout, who.cell), mounted)
        : floorId !== undefined && hasVisibleAnimation(current, floorId, beatOptsRef.current.frameCountOf, mounted)
      if (!staticRef.current && visible) {
        setAnimPhase((p) => p + 1)
      }
      // ③ 昼夜与四季：每拍读注入时钟，同一分钟最多重算一次；档位或季节变化才更新 state
      daylightTickRef.current?.()
      // ④ 农场作物模型：农场可见时同一分钟最多重算一次（作物形态随注入时钟演进，与团队数据是否变化无关）
      farmTickRef.current?.()
    })
  }
  useEffect(() => {
    const clock = clockRef.current
    if (clock === null) return
    clock.start()
    return () => clock.pause()
  }, [])

  // ── 农场视图（pixel-town-farm-map）──────────────────────────────────────────
  // 农场是独立于小镇的另一张地图：farmView 不改 Level 语义（导航仍是小镇全景）。为真时同一个常驻画布改画农场（drawFarm）、
  // 取景改农场矩形、热区换成作物热区；化身一律当作不在取景里（不画、不处理方向键 / WASD / Enter、不显示提示条），
  // 回到小镇后化身的格子与朝向不变。农场不进 scene-spec / Scene / golden，不改小镇布局、可走性与寻路。
  const [farmView, setFarmView] = useState(false)
  const farmViewRef = useRef(farmView)
  farmViewRef.current = farmView
  /** 作物模型（buildFarmCrops 的输出）：页面可见时最多每分钟重算一次；null 表示还没算过。 */
  const [farmCrops, setFarmCrops] = useState<FarmCrops | null>(null)
  const farmCropsRef = useRef<FarmCrops | null>(null)
  farmCropsRef.current = farmCrops
  /** 群任务面板：点群垄上的作物打开该群任务面板的 board 页签并聚焦到那一行；roomId 为 null 表示没开。 */
  const [farmPanelRoomId, setFarmPanelRoomId] = useState<string | null>(null)
  const [farmFocusTaskId, setFarmFocusTaskId] = useState<string | null>(null)
  const farmFocusTaskIdRef = useRef<string | null>(null)
  farmFocusTaskIdRef.current = farmFocusTaskId
  /** 只读私聊任务卡：打开的私聊任务 id；null 表示没开。 */
  const [farmPrivateTaskId, setFarmPrivateTaskId] = useState<string | null>(null)
  const farmPrivateTaskIdRef = useRef<string | null>(null)
  farmPrivateTaskIdRef.current = farmPrivateTaskId
  const farmPrivatePrevRef = useRef<string | null>(null)
  const farmPrivateTriggerRef = useRef<HTMLElement | null>(null)
  const farmCardRef = useRef<HTMLDivElement | null>(null)
  /** 垄头群名标签层（DOM 叠层，每帧按镜头写 left / top）。 */
  const farmSignsRef = useRef<HTMLDivElement | null>(null)
  const farmComputedAtRef = useRef<number | null>(null)
  const [farmVisTick, setFarmVisTick] = useState(0)
  /** 建筑顺序（与 town.ts 的 buildingIndexMap 同一口径）：垄序按它排；算了作物模型才需要，不进农场时不算。 */
  const farmOrder = useMemo(() => (farmCrops === null ? [] : farmBuildingOrder(scene.model)), [scene.model, farmCrops])
  const farmOrderRef = useRef(farmOrder)
  farmOrderRef.current = farmOrder
  const farmLayout = useMemo(
    () => (farmCrops === null ? null : buildFarmLayout(townLayout ?? FARM_BASE_LAYOUT, farmCrops, farmOrder)),
    [farmCrops, townLayout, farmOrder]
  )
  const farmLayoutRef = useRef<FarmLayout | null>(null)
  farmLayoutRef.current = farmLayout
  const farmPlots = useMemo(
    () => (farmCrops === null ? [] : orderedFarmPlots(townLayout ?? FARM_BASE_LAYOUT, farmCrops, farmOrder)),
    [farmCrops, townLayout, farmOrder]
  )
  const farmPlotsRef = useRef<readonly FarmPlot[]>(farmPlots)
  farmPlotsRef.current = farmPlots
  /** 每株作物的身份与格坐标（几何与作物按同一顺序对位）。 */
  const farmAnchors = useMemo(
    () => (farmLayout === null || farmCrops === null ? [] : farmCropAnchors(farmLayout, farmPlots, farmCrops)),
    [farmLayout, farmPlots, farmCrops]
  )
  const farmAnchorMap = useMemo(() => new Map(farmAnchors.map((anchor) => [anchor.id, anchor])), [farmAnchors])
  const farmGoals = useMemo(() => farmGoalMap(team), [team])
  // ── 收获与出货箱（pixel-town-harvest）────────────────────────────────────────
  /** 农场化身：独立于小镇化身的运行态，每次进入农场从固定走道格 (1,2) 朝下出发；不持久化、不读写 pixel-avatar.json、不动小镇化身。 */
  const farmAvatarRef = useRef<{ cell: Cell; facing: FarmFacing }>({ cell: FARM_SPAWN, facing: FARM_SPAWN_FACING })
  // 已收获标记按主机隔离：主机标识取在线快照的 hostId（与账本、日报同一校验），不看在线状态——本机标记离线时同样隐藏作物
  const farmHarvestHost: string | null = isValidHostId(ledgerHostIdRaw) ? ledgerHostIdRaw : null
  const farmHarvestHostRef = useRef(farmHarvestHost)
  farmHarvestHostRef.current = farmHarvestHost
  /** 按主机的本机已收获标记：进入农场时经 getHarvested 读一次并整体替换（记下当时的主机），不与上一主机的集合并集；主机对不上时不采用。 */
  const [farmHarvestedHost, setFarmHarvestedHost] = useState<{ hostId: string | null; ids: ReadonlySet<string> } | null>(null)
  /** 本次会话的乐观收获：收获即加入；markHarvested 失败也保留到本次会话结束（只影响下次启动前）。 */
  const [farmHarvested, setFarmHarvested] = useState<ReadonlySet<string>>(() => new Set())
  // 同一进程不刷新就换主机：上一主机的乐观收获不带到新主机（它只对本机标记有效，换主机后既没 mark 也不该继续隐藏新主机的作物）
  useEffect(() => {
    setFarmHarvested((prev) => (prev.size === 0 ? prev : new Set()))
  }, [farmHarvestHost])
  /** 画面与可收获判定用的全集：当前主机的本机标记 + 本次会话的乐观收获。 */
  const farmHarvestedAll = useMemo(() => {
    const ids = new Set(farmHarvested)
    if (farmHarvestedHost !== null && farmHarvestedHost.hostId === farmHarvestHost) {
      for (const id of farmHarvestedHost.ids) ids.add(id)
    }
    return ids
  }, [farmHarvested, farmHarvestedHost, farmHarvestHost])
  const farmHarvestedRef = useRef(farmHarvestedAll)
  farmHarvestedRef.current = farmHarvestedAll
  /** 收获视图（可收获 / 隐藏集合）：随作物模型、本机标记与分钟 tick 重算；时间取注入时钟。 */
  const farmHarvest = useMemo<FarmHarvestView | null>(
    () => (farmCrops === null ? null : farmHarvestView(farmCrops, farmHarvestedAll, daylightNowRef.current())),
    [farmCrops, farmHarvestedAll, farmVisTick]
  )
  const farmHarvestRef = useRef(farmHarvest)
  farmHarvestRef.current = farmHarvest
  /** 出货箱计数：今天 / 昨天按种类，只由任务数据推导、不看本机标记；随作物模型与分钟 tick 重算。 */
  const farmBin = useMemo<FarmBinCounts | null>(() => (farmCrops === null ? null : farmBinCounts(farmCrops, daylightNowRef.current())), [farmCrops, farmVisTick])
  /** 出货箱面板：开着时焦点在面板内，Escape 关闭并把焦点回到触发控件。 */
  const [farmBinOpen, setFarmBinOpen] = useState(false)
  const farmBinOpenRef = useRef(farmBinOpen)
  farmBinOpenRef.current = farmBinOpen
  const farmBinTriggerRef = useRef<HTMLElement | null>(null)
  const farmBinRef = useRef<HTMLDivElement | null>(null)
  /** 正常动态效果下的收获动画（作物格）与出货箱新增物提示（出货箱格）：约 450ms 后移除；减少动态效果 / quiet 不渲染。 */
  const FARM_EFFECT_MS = 450
  const [farmEffects, setFarmEffects] = useState<readonly { seq: number; x: number; y: number; kind: 'harvest' | 'bin' }[]>([])
  const farmEffectSeqRef = useRef(0)
  const farmEffectTimerRef = useRef<number | null>(null)
  farmTickRef.current = () => {
    if (!farmViewRef.current || document.hidden || farmComputedAtRef.current === null) return
    if (daylightNowRef.current() - farmComputedAtRef.current < DAYLIGHT_MINUTE_MS) return
    setFarmVisTick((t) => t + 1)
  }
  // 作物模型重算：页面可见时最多每分钟一次（同一注入时钟）。首次进入立即算；分钟内团队数据再变则排到满一分钟时算一次；
  // 隐藏期间不算，恢复可见且已过一分钟时补算一次。算法本身是纯函数（farm-crops.ts），这里只管节流。
  useEffect(() => {
    if (!farmView || document.hidden) return
    const compute = (): void => {
      const now = daylightNowRef.current()
      farmComputedAtRef.current = now
      // 没有团队数据（离线 / 未连接）时是空农场：固定景物照画
      setFarmCrops(team === null ? FARM_EMPTY_CROPS : buildFarmCrops({ rooms: team.rooms, bots: team.bots, now }))
    }
    const last = farmComputedAtRef.current
    if (last === null || daylightNowRef.current() - last >= DAYLIGHT_MINUTE_MS) {
      compute()
      return
    }
    const timer = window.setTimeout(() => {
      if (!document.hidden) compute()
    }, Math.max(0, DAYLIGHT_MINUTE_MS - (daylightNowRef.current() - last)))
    return () => window.clearTimeout(timer)
  }, [team, farmView, farmVisTick])
  useEffect(() => {
    const onVisible = (): void => {
      if (document.hidden || !farmViewRef.current) return
      const last = farmComputedAtRef.current
      if (last !== null && daylightNowRef.current() - last >= DAYLIGHT_MINUTE_MS) setFarmVisTick((t) => t + 1)
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])
  // 只读私聊任务卡的焦点：打开时记下触发作物并聚焦卡内首个控件；关闭后焦点回到触发作物（它已不在文档里则不动）
  useEffect(() => {
    const prev = farmPrivatePrevRef.current
    farmPrivatePrevRef.current = farmPrivateTaskId
    if (farmPrivateTaskId !== null) {
      if (prev === null) farmCardRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus()
      return
    }
    if (prev === null) return
    const trigger = farmPrivateTriggerRef.current
    farmPrivateTriggerRef.current = null
    if (trigger !== null && trigger.isConnected) trigger.focus()
  }, [farmPrivateTaskId])

  // ── 镜头（pixel-office-camera）─────────────────────────────────────────────
  // 相机帧、当前目标与过渡进度都放 ref：数据刷新（街区列表重算、场景 tick）不重置用户的平移与缩放，只有导航目标改变
  //（目标 key 按值比较：视图层次、取景街区、命中房间的 roomId）才重新取景；过渡只插值目标矩形，每帧取整数倍。
  const cameraRef = useRef<CameraFrame | null>(null)
  const cameraTargetRef = useRef<{ key: string; rect: FramingRect } | null>(null)
  const lastRectRef = useRef<FramingRect | null>(null)
  /** 当前相机帧按哪个右侧 inset 取景（物理像素）：对话框收起 / 展开时过渡从一个 inset 插值到另一个，而不是瞬间跳变。 */
  const cameraInsetRef = useRef(0)
  const transitionRef = useRef<{ raf: number; from: FramingRect; to: FramingRect; fromInset: number; toInset: number; startedAt: number } | null>(null)
  /** 一次按下：只记录起点与 pointerId；位移超过拖拽阈值才标记为拖拽并捕获指针（electron-office-scene-hit-targets）。 */
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; lastX: number; lastY: number; dragging: boolean } | null>(null)
  /** 拖拽之后的那次 click 不触发热区导航（没有指针捕获的宿主里它仍会落到按钮上）。 */
  const suppressClickRef = useRef(false)
  const pinchAccRef = useRef(0)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const hitsRef = useRef<HTMLDivElement | null>(null)
  // 场景可点热区（electron-office-scene-hit-targets）：热区集合只在变化时进 state 重建按钮；镜头每帧只改按钮的位置样式，
  // 按钮 key 取「类别:id」，镜头平移缩放与悬停都不重建已聚焦的按钮。
  const [hitList, setHitList] = useState<readonly HitTarget[]>([])
  const hitSigRef = useRef('')
  const hitLatestRef = useRef<readonly HitTarget[]>([])
  // 房间内部的名字标签与说话气泡（electron-office-speech-bubbles）：叠层内容（类别、Bot、名字、文本）只在变化时进 state 重建元素，
  // 镜头与走动每帧只改位置样式；key 取「类别:botId」。气泡文本来自团队数据的 work / botTails，绘制回调经 ref 读最新一份。
  const overlaysRef = useRef<HTMLDivElement | null>(null)
  // 建筑招牌（pixel-town-map）：DOM 叠层，内容来自小镇列表视图模型，每帧按镜头写 left / top
  const signsRef = useRef<HTMLDivElement | null>(null)
  const [overlayList, setOverlayList] = useState<readonly SceneBubbleOverlay[]>([])
  const overlaySigRef = useRef('')
  const overlayLatestRef = useRef<readonly SceneBubbleOverlay[]>([])
  const bubbleDataRef = useRef<{ work: unknown; botTails: unknown }>({ work: undefined, botTails: undefined })
  bubbleDataRef.current = { work: team?.work, botTails: team?.botTails }
  // 建筑内部场景内的只读信息面板文字（electron-office-inworld-info）：与气泡同一套「内容签名重建、每帧只改位置」的写法
  const inworldRef = useRef<HTMLDivElement | null>(null)
  const [inworldList, setInworldList] = useState<readonly InworldPanel[]>([])
  const inworldSigRef = useRef('')
  const inworldLatestRef = useRef<readonly InworldPanel[]>([])
  // 面板数据来自团队数据里当前房间的条目与 work：绘制回调经 ref 读最新一份（当前房间要到导航与团队数据都定下后才取得到，见下方 currentRoom）
  const inworldDataRef = useRef<{ roomRaw: unknown; work: unknown }>({ roomRaw: undefined, work: undefined })
  const fallbackNameRef = useRef(s.chatFallback)
  fallbackNameRef.current = s.chatFallback
  // 悬停的房间或小人：传给 drawFloor 在位图缓冲里画高亮框
  const [hover, setHover] = useState<Highlight | null>(null)
  const hoverRef = useRef<Highlight | null>(null)
  hoverRef.current = hover
  // 待处理卡聚焦请求：点小人热区时发出，ApprovalDock 把焦点落到该 Bot 的首张待处理卡。
  // 请求只消费一次：停靠区消费后经 onFocusHandled 回传 seq，这里按 seq 清空；请求不长期保留，
  // 否则卡片晚到或停靠区卸载重挂（开关房间对象面板、切走再回来）时会再把焦点抢过去。
  const [dockFocus, setDockFocus] = useState<{ botId: string; seq: number } | null>(null)
  const dockFocusSeq = useRef(0)
  const handleFocusHandled = useCallback((seq: number): void => {
    setDockFocus((prev) => (prev !== null && prev.seq === seq ? null : prev))
  }, [])
  /** 上次按视口算出的适配倍数（进入新目标、过渡结束、重新取景时更新）：视口尺寸变化时据此区分「用户放大过」与「停在适配倍数」。 */
  const fitScaleRef = useRef<number | null>(null)
  /** 量取视口：stage 的 CSS 尺寸与物理像素尺寸（与 canvas-painter 同口径，非整数 DPR 不出现小数宽高）。 */
  const measureView = (stage: Element | null = canvasRef.current?.parentElement ?? null): { cssW: number; cssH: number; dpr: number; viewW: number; viewH: number; inset: number } => {
    const box = stage?.getBoundingClientRect()
    const cssW = Math.max(64, Math.floor(box?.width ?? 640))
    const cssH = Math.max(64, Math.floor(box?.height ?? 480))
    const dpr = window.devicePixelRatio || 1
    return { cssW, cssH, dpr, viewW: Math.max(1, Math.floor(cssW * dpr)), viewH: Math.max(1, Math.floor(cssH * dpr)), inset: Math.round(dialogInsetCss() * dpr) }
  }
  /** 右侧浮动列让出的宽度（CSS 像素）：room 级且列里有可见内容（对话框展开，或收起后审批浮层仍有卡停在列顶）时取
   *  「列实测宽（量不到回退 22rem）+ 间距」，并给房间留出最小可视宽；列里只剩把手或不在 room 级时为 0。 */
  const dialogInsetCss = (): number => {
    if (dialogTargetRef.current === null) return 0
    const frame = dialogFrameRef.current
    const dockShown = (dockWrapRef.current?.childElementCount ?? 0) > 0
    if ((frame === null || frame.hidden) && !dockShown) return 0
    const stageCssW = Math.max(64, Math.floor(stageRef.current?.getBoundingClientRect().width ?? 640))
    const measured = dialogColumnRef.current?.getBoundingClientRect().width ?? 0
    const dialogW = measured > 0 ? measured : DIALOG_FALLBACK_CSS
    return Math.max(0, stageCssW - Math.max(MIN_ROOM_VIEW_CSS, stageCssW - dialogW - DIALOG_GAP_CSS))
  }
  /** 当前导航目标的取景矩形：建筑内部推近到该建筑包围盒（目标不是布局里的建筑、例如 Bot 私聊时画面仍是小镇全景，取整镇）；
   *  小镇全景按取景街区取广场 / 街区（街区没有建筑时退回整镇），否则整镇（顶部留一行给建筑上方的「!」）。 */
  const cameraTarget = (state: NavState, current: Scene, layout: FloorLayout): { key: string; rect: FramingRect } => {
    // 农场视图：取景矩形是农场几何的取景框（含 1 格边距），与小镇的取景街区无关
    if (farmViewRef.current) return { key: 'farm', rect: farmFramingPx(farmLayoutRef.current ?? farmFallbackLayout()) }
    // room 级把对话框展开状态并进目标 key：收起/展开即导航目标改变、重新取景（播过渡，减少动态效果或 quiet 直接切）；数据更新 key 不变、不重播
    const dialog = state.level === 'room' && state.roomId !== null ? (dialogCollapsedRef.current ? (dockShownRef.current ? '|dialog-collapsed|dock' : '|dialog-collapsed') : '|dialog-open') : ''
    if (state.level === 'room' && state.roomId !== null) {
      const room = roomsOf(layout).find((r) => r.roomId === state.roomId)
      return room === undefined ? { key: `town${dialog}`, rect: townFraming(layout) } : { key: `room|${room.roomId}${dialog}`, rect: roomFraming(room) }
    }
    if (state.blockId === 'plaza') return { key: 'town|plaza', rect: plazaFraming(layout) }
    if (state.blockId !== null) return { key: `town|${state.blockId}`, rect: blockFraming(layout, current, state.blockId) ?? townFraming(layout) }
    return { key: 'town', rect: townFraming(layout) }
  }
  /** 目标取景的最终帧：按当前视口适配、居中并钳在目标边界内。 */
  const settleFrame = (rect: FramingRect): CameraFrame => {
    const { viewW, viewH, inset } = measureView()
    const fit = fitScale(rect, viewW, viewH, inset)
    fitScaleRef.current = fit
    cameraInsetRef.current = inset
    return clampFrame(fitFrame(rect, viewW, viewH, inset), rect, viewW, viewH, fit, inset)
  }
  const cancelTransition = (): void => {
    const t = transitionRef.current
    if (t === null) return
    cancelAnimationFrame(t.raf)
    transitionRef.current = null
  }
  /** 过渡中直接落到目标取景：窗口隐藏、减少动态效果或 quiet 的设置变化时不播过渡。 */
  const snapTransition = (): void => {
    const t = transitionRef.current
    if (t === null) return
    cancelTransition()
    cameraRef.current = settleFrame(t.to)
  }
  /** 播一次过渡：约 250 毫秒缓动插值目标矩形，每帧按插值矩形取整数倍并居中；视口尺寸每帧重量，过渡中 resize 不取消。 */
  const startTransition = (from: FramingRect, to: FramingRect): void => {
    const size = measureView()
    // 对话框收起 / 展开时目标矩形不变、只有让位宽度变：inset 与矩形沿同一条缓动曲线一起插值，取景平滑地来回移动
    const run = { raf: 0, from, to, fromInset: cameraInsetRef.current, toInset: size.inset, startedAt: performance.now() }
    cameraRef.current = transitionFrame(from, to, 0, size.viewW, size.viewH, run.fromInset)
    transitionRef.current = run
    const tick = (now: number): void => {
      const t = transitionRef.current
      if (t === null) return // 已被取消
      const linear = Math.min(1, Math.max(0, (now - t.startedAt) / CAMERA_TRANSITION_MS))
      const eased = linear < 0.5 ? 4 * linear * linear * linear : 1 - Math.pow(-2 * linear + 2, 3) / 2
      const view = measureView()
      const inset = Math.round(t.fromInset + (t.toInset - t.fromInset) * eased)
      if (linear >= 1) {
        transitionRef.current = null
        const fit = fitScale(t.to, view.viewW, view.viewH, view.inset)
        fitScaleRef.current = fit
        cameraInsetRef.current = view.inset
        cameraRef.current = clampFrame(fitFrame(t.to, view.viewW, view.viewH, view.inset), t.to, view.viewW, view.viewH, fit, view.inset)
      } else {
        cameraRef.current = transitionFrame(t.from, t.to, eased, view.viewW, view.viewH, inset)
        t.raf = requestAnimationFrame(tick)
      }
      schedulerRef.current?.request()
    }
    run.raf = requestAnimationFrame(tick)
  }
  /** 导航目标改变时重新取景：首次进入直接切到目标；之后两个目标之间播一次过渡（减少动态效果或 quiet 直接切）。
   *  小镇全景与建筑内部共用同一张常驻画布，从全景进建筑、从建筑回全景、街区跳转都照常过渡（不设跨层守卫）。 */
  const retargetCamera = (state: NavState, current: Scene, layout: FloorLayout): void => {
    const target = cameraTarget(state, current, layout)
    const previous = cameraTargetRef.current
    cameraTargetRef.current = target
    if (previous !== null && previous.key === target.key) return // 数据刷新或同目标重建调度器：相机帧保持
    cancelTransition()
    const last = lastRectRef.current
    if (last === null || staticRef.current) {
      cameraRef.current = settleFrame(target.rect)
    } else {
      startTransition(last, target.rect)
    }
    lastRectRef.current = target.rect
  }
  /** 空闲态视口尺寸变化：按新视口重算适配倍数并重新居中或钳制。用户没有放大过（当前倍数不高于上次按视口算出的适配倍数，
  *  含 Ctrl 滚轮缩回适配倍数）时跟到新视口的适配倍数——窗口放大时升、缩小时降；用户放大过时保留用户的倍数（不低于新适配倍数）
  *  只重新钳制。 */
  const refitCamera = (): void => {
    const target = cameraTargetRef.current
    const frame = cameraRef.current
    if (target === null || frame === null) return
    const { viewW, viewH, inset } = measureView()
    const fit = fitScale(target.rect, viewW, viewH, inset)
    const zoomedByUser = frame.scale > (fitScaleRef.current ?? frame.scale)
    fitScaleRef.current = fit
    cameraInsetRef.current = inset
    if (!zoomedByUser) {
      cameraRef.current = clampFrame(fitFrame(target.rect, viewW, viewH, inset), target.rect, viewW, viewH, fit, inset)
      return
    }
    cameraRef.current = clampFrame({ x: frame.x, y: frame.y, scale: Math.max(fit, frame.scale) }, target.rect, viewW, viewH, fit, inset)
  }
  /** 平移与缩放的尺标：按当前视图目标取（楼层=整层、房间=房间包围盒），倍数范围 [适配倍数, MAX_SCALE]。 */
  const cameraRuler = (): { bounds: FramingRect; viewW: number; viewH: number; minScale: number; dpr: number; inset: number } => {
    const { viewW, viewH, dpr, inset } = measureView()
    const bounds = cameraTargetRef.current?.rect ?? { x: 0, y: 0, width: 16, height: 16 }
    cameraInsetRef.current = inset
    return { bounds, viewW, viewH, minScale: fitScale(bounds, viewW, viewH, inset), dpr, inset }
  }
  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return
    cancelTransition() // 过渡中用户操作：停在操作后的帧
    // 只记录起点与 pointerId，按下时不捕获指针：短按释放后子按钮（场景热区）的 click 才能照常触发
    suppressClickRef.current = false
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, lastX: event.clientX, lastY: event.clientY, dragging: false }
  }
  const onPointerMove = (event: PointerEvent): void => {
    const drag = dragRef.current
    const frame = cameraRef.current
    if (drag === null || frame === null || drag.pointerId !== event.pointerId) return
    if (!drag.dragging) {
      // 位移超过拖拽阈值才算拖拽：此刻才捕获指针，之后的 pointermove / pointerup 都落到 stage（拖动小人不改变位置，只平移镜头）
      if (!isDragPast(drag.startX, drag.startY, event.clientX, event.clientY)) return
      drag.dragging = true
      try {
        stageRef.current?.setPointerCapture(event.pointerId)
      } catch {
        // 宿主不支持指针捕获时仍可拖拽
      }
    }
    event.preventDefault()
    const { bounds, viewW, viewH, minScale, dpr, inset } = cameraRuler()
    const dxPx = (event.clientX - drag.lastX) * dpr
    const dyPx = (event.clientY - drag.lastY) * dpr
    drag.lastX = event.clientX
    drag.lastY = event.clientY
    cameraRef.current = panBy(frame, bounds, viewW, viewH, minScale, dxPx, dyPx, inset)
    schedulerRef.current?.request()
  }
  const onPointerUp = (event: PointerEvent): void => {
    const drag = dragRef.current
    if (drag === null || drag.pointerId !== event.pointerId) return
    dragRef.current = null
    if (!drag.dragging) return // 短按：没有捕获过指针，子按钮的 click 照常触发
    suppressClickRef.current = true // 拖拽之后的 click 不触发热区导航
    try {
      stageRef.current?.releasePointerCapture(event.pointerId)
    } catch {
      // 宿主不支持指针捕获时忽略
    }
  }
  /** 还没越过拖拽阈值时指针离开了 stage（此时没有捕获）：放弃这次按下，等下一次。 */
  const onPointerLeave = (event: PointerEvent): void => {
    const drag = dragRef.current
    if (drag !== null && !drag.dragging && drag.pointerId === event.pointerId) dragRef.current = null
  }
  /** 拖拽之后的那次 click 在捕获阶段拦下：没有指针捕获的宿主里它仍会落到热区按钮上。 */
  const onClickCapture = (event: MouseEvent): void => {
    if (!suppressClickRef.current) return
    suppressClickRef.current = false
    event.preventDefault()
    event.stopPropagation()
  }
  const onWheel = (event: WheelEvent): void => {
    event.preventDefault() // passive:false：画布上的滚轮只操作镜头，不滚动页面
    const frame = cameraRef.current
    if (frame === null) return
    const { bounds, viewW, viewH, minScale, dpr, inset } = cameraRuler()
    cancelTransition() // 过渡中用户操作：停在操作后的帧
    if (event.ctrlKey || event.metaKey) {
      // Ctrl/Meta + 滚轮（含触控板捏合）：整数倍步进 ±1，指针下的世界点不动；捏合的零碎增量累计到一步再动
      pinchAccRef.current += event.deltaY
      if (Math.abs(pinchAccRef.current) < WHEEL_ZOOM_STEP_DELTA) return
      const step = pinchAccRef.current < 0 ? 1 : -1
      pinchAccRef.current = 0
      const box = canvasRef.current?.getBoundingClientRect()
      const anchorX = (event.clientX - (box?.left ?? 0)) * dpr
      const anchorY = (event.clientY - (box?.top ?? 0)) * dpr
      cameraRef.current = zoomBy(frame, bounds, viewW, viewH, minScale, step, anchorX, anchorY, inset)
    } else {
      // 普通滚轮平移：滚轮向下（deltaY > 0）时内容向上走，与拖拽方向相反
      cameraRef.current = panBy(frame, bounds, viewW, viewH, minScale, -event.deltaX * dpr, -event.deltaY * dpr, inset)
    }
    schedulerRef.current?.request()
  }
  useEffect(() => () => cancelTransition(), [])
  // 画布交互绑在 stage 上（拖拽平移、滚轮平移、Ctrl/Meta + 滚轮缩放）：场景热区按钮是 stage 的子元素，在按钮上起手同样生效；
  // 卸载或离开视图（画布卸载）时移除。
  // 镜头只改画布像素：不移动或重建面包屑、状态灯与场景热区，键盘焦点留在原元素。
  useEffect(() => {
    const stage = stageRef.current
    if (stage === null) return
    stage.addEventListener('pointerdown', onPointerDown)
    stage.addEventListener('pointermove', onPointerMove)
    stage.addEventListener('pointerup', onPointerUp)
    stage.addEventListener('pointercancel', onPointerUp)
    stage.addEventListener('pointerleave', onPointerLeave)
    stage.addEventListener('wheel', onWheel, { passive: false })
    stage.addEventListener('click', onClickCapture, true)
    return () => {
      stage.removeEventListener('pointerdown', onPointerDown)
      stage.removeEventListener('pointermove', onPointerMove)
      stage.removeEventListener('pointerup', onPointerUp)
      stage.removeEventListener('pointercancel', onPointerUp)
      stage.removeEventListener('pointerleave', onPointerLeave)
      stage.removeEventListener('wheel', onWheel)
      stage.removeEventListener('click', onClickCapture, true)
      dragRef.current = null
      suppressClickRef.current = false
    }
  }, [canvasTick])
  /** 把最新算出的热区矩形写到已挂载的按钮上：只改 transform 与宽高，不重建按钮，已聚焦的按钮不丢焦点。 */
  const positionHits = (targets: readonly HitTarget[]): void => {
    const layer = hitsRef.current
    if (layer === null) return
    const latest = new Map(targets.map((target) => [hitTargetKey(target), target]))
    for (const button of layer.querySelectorAll<HTMLElement>('button[data-hit-kind]')) {
      const target = latest.get(`${button.dataset.hitKind}:${button.dataset.targetId}`)
      if (target === undefined) continue
      button.style.transform = `translate(${target.rect.x}px, ${target.rect.y}px)`
      button.style.width = `${target.rect.width}px`
      button.style.height = `${target.rect.height}px`
    }
  }
  /** 把最新算出的叠层锚点写到已挂载的气泡与名字标签上：只改 left / top / maxWidth 与 data-side，不重建元素。
   *  绝不写内联 transform：元素相对锚点的平移与跳动都由 CSS 的 transform 负责，内联写会被动画级联盖掉。 */
  const positionBubbles = (overlays: readonly SceneBubbleOverlay[]): void => {
    const layer = overlaysRef.current
    if (layer === null) return
    const latest = new Map(overlays.map((overlay) => [bubbleKey(overlay), overlay]))
    for (const el of layer.querySelectorAll<HTMLElement>('[data-overlay-kind]')) {
      const overlay = latest.get(`${el.dataset.overlayKind}:${el.dataset.botId}`)
      if (overlay === undefined) continue
      el.style.left = `${overlay.anchor.left}px`
      el.style.top = `${overlay.anchor.top}px`
      el.style.maxWidth = `${overlay.maxWidth}px`
      if (overlay.kind === 'bubble') el.dataset.side = overlay.placement ?? 'above'
    }
  }
  /** 把建筑招牌写到已挂载的元素上：招牌横跨包围盒居中、底边贴窗行顶边（不盖住亮窗，也不盖住屋顶上方的「!」）；只改 left / top。 */
  const positionSigns = (): void => {
    const layer = signsRef.current
    const frame = cameraRef.current
    const layout = townLayoutRef.current
    if (layer === null || frame === null || layout === undefined) return
    const k = frame.scale / (window.devicePixelRatio || 1)
    for (const el of layer.querySelectorAll<HTMLElement>('[data-room-id]')) {
      const room = layout.rooms.find((r) => r.roomId === el.dataset.roomId)
      if (room === undefined) continue
      el.style.left = `${((room.x + room.width / 2) * 16 - frame.x) * k}px`
      el.style.top = `${((room.y + room.height - 2) * 16 - frame.y) * k}px`
    }
  }
  /** 把垄头群名标签写到已挂载的元素上：盖在垄头木牌那一格上居中（垄与垄之间没有间隔，放在木牌上方会盖住上一条垄的木牌）；只改 left / top。 */
  const positionFarmSigns = (): void => {
    const layer = farmSignsRef.current
    const frame = cameraRef.current
    const geom = farmLayoutRef.current
    if (layer === null || frame === null || geom === null) return
    const k = frame.scale / (window.devicePixelRatio || 1)
    for (const el of layer.querySelectorAll<HTMLElement>('[data-room-id]')) {
      const row = geom.plots.find((plot) => plot.roomId === el.dataset.roomId)
      if (row === undefined) continue
      el.style.left = `${((row.sign.x + 0.5) * TILE_PX - frame.x) * k}px`
      el.style.top = `${((row.sign.y + 0.5) * TILE_PX - frame.y) * k}px`
    }
  }
  /** 每帧同步叠层：内容签名变了才重建元素，否则只更新位置。 */
  const syncBubbles = (overlays: readonly SceneBubbleOverlay[]): void => {
    overlayLatestRef.current = overlays
    const signature = sceneBubblesSignature(overlays)
    if (signature !== overlaySigRef.current) {
      overlaySigRef.current = signature
      setOverlayList(overlays)
    }
    positionBubbles(overlays)
  }
  /** 每帧同步热区：集合变了（签名不同）才重建按钮，否则只更新位置。 */
  const syncHits = (targets: readonly HitTarget[]): void => {
    hitLatestRef.current = targets
    const signature = hitTargetsSignature(targets)
    // 悬停目标已不在热区集合里（被视口裁剪、导航或镜头移动后消失）：按钮卸载不会派发 pointerleave，
    // 这里主动清空悬停，位图缓冲不再画它的高亮框。
    const hovered = hoverRef.current
    if (hovered !== null && !targets.some((target) => hitTargetKey(target) === hitTargetKey(hovered))) setHover(null)
    if (signature !== hitSigRef.current) {
      hitSigRef.current = signature
      setHitList(targets)
    }
    positionHits(targets)
  }
  /** 把最新算出的信息面板锚点写到已挂载的面板上：只改 left / top / width / height，不重建元素（行按比例排在面板内）。 */
  const positionInworld = (panels: readonly InworldPanel[]): void => {
    const layer = inworldRef.current
    if (layer === null) return
    const latest = new Map(panels.map((panel) => [panel.id, panel]))
    for (const el of layer.querySelectorAll<HTMLElement>('[data-panel-id]')) {
      const panel = latest.get(el.dataset.panelId ?? '')
      if (panel === undefined) continue
      el.style.left = `${panel.anchor.left}px`
      el.style.top = `${panel.anchor.top}px`
      el.style.width = `${panel.anchor.width}px`
      el.style.height = `${panel.anchor.height}px`
    }
  }
  /** 每帧同步信息面板：内容签名变了才重建文字，否则只更新位置。 */
  const syncInworld = (panels: readonly InworldPanel[]): void => {
    inworldLatestRef.current = panels
    const signature = inworldPanelsSignature(panels)
    if (signature !== inworldSigRef.current) {
      inworldSigRef.current = signature
      setInworldList(panels)
    }
    positionInworld(panels)
  }
  // 悬停目标变化 → 补画一帧（高亮框画在位图缓冲里）
  useEffect(() => {
    schedulerRef.current?.request()
  }, [hover])
  // 每次提交后给新挂载的热区按钮对位（之后每帧由重绘回调直接改位置样式）
  useEffect(() => {
    positionHits(hitLatestRef.current)
  })
  // 同理给新挂载的气泡与名字标签对位
  useEffect(() => {
    positionBubbles(overlayLatestRef.current)
  })
  // 同理给新挂载的信息面板对位
  useEffect(() => {
    positionInworld(inworldLatestRef.current)
  })
  // 语言切换：可读名称与状态文字随之变化，而面板数据签名不变——清空签名并请求一帧，让文字按新语言重建
  useEffect(() => {
    inworldSigRef.current = ''
    schedulerRef.current?.request()
  }, [lang])
  // 新挂载的建筑招牌对位（之后每帧由重绘回调直接改位置样式）
  useEffect(() => {
    positionSigns()
  })
  // 气泡文本来自团队数据：团队更新或进出房间时请求一帧重算叠层。只依赖 team 与房间导航，不依赖 scene——
  // scene 的重绘另有 staticSignature 门控，楼层 quiet 静态态不该因为叠层而每拍重绘。
  useEffect(() => {
    if (nav.level !== 'room') return
    schedulerRef.current?.request()
  }, [team, nav.level, nav.roomId])
  // 视口尺寸变化（窗口 resize、房间内部的聊天面板出现或消失让 stage 变宽变窄）：空闲态按新视口重算适配并重新居中或钳制，
  // 过渡中只重绘（下一帧按新尺寸取景，不取消过渡）。ResizeObserver 观察 stage，窗口 resize 兜底；卸载时清理。
  useEffect(() => {
    const onResize = (): void => {
      if (transitionRef.current === null) refitCamera()
      schedulerRef.current?.request()
    }
    window.addEventListener('resize', onResize)
    const stage = canvasRef.current?.parentElement ?? null
    let observer: ResizeObserver | null = null
    if (stage !== null && typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(onResize)
      observer.observe(stage)
    }
    return () => {
      window.removeEventListener('resize', onResize)
      observer?.disconnect()
    }
  }, [canvasTick])
  // 页面可见性与画布/调度器无关：挂载级监听，隐藏时停时钟并作废调度器里排队的帧，恢复可见时补一拍、补画一帧。
  // 缩略总览下没有调度器，时钟同样要停/续跑：隐藏期间到期的拍因不可见不续排，恢复后若无人 resume 时钟就此停摆。
  useEffect(() => {
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') {
        clockRef.current?.pause()
        schedulerRef.current?.pause()
        snapTransition() // 隐藏时不播镜头过渡：直接落到最终取景，恢复可见补画一帧
      } else {
        clockRef.current?.resume()
        schedulerRef.current?.resume()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])
  const readChats = useMemo(() => new Set(team?.readChats ?? []), [team])
  // 小镇全景的活动迹象与 DOM 街区与建筑列表：等待处理沿用 shell.ts 的等待判定，有人工作由场景派生；
  // 列表只读 town.ts 的视图模型（唯一数据源），亮窗、「!」与徽标用同一份集合
  const pendingRooms = useMemo(() => pendingRoomIds(team, live), [team, live])
  const workingRooms = useMemo(() => workingRoomIds(scene), [scene])
  const town = useMemo(() => buildTownBlocks(scene, pendingRooms, workingRooms), [scene, pendingRooms, workingRooms])
  const pendingRoomsRef = useRef(pendingRooms)
  pendingRoomsRef.current = pendingRooms
  const workingRoomsRef = useRef(workingRooms)
  workingRoomsRef.current = workingRooms
  // 当前显示的楼层随导航同步到 ref（时钟回调与重绘回调经 ref 读取，不进 effect 依赖）：小镇全景为 undefined
  useEffect(() => {
    shownFloorRef.current = townVisible ? undefined : roomFloorId
  })
  // 脚步音（规格 pixel-office-sound-engine）：对比场景里每个 Bot / Agent 的 {floorId, cell} 快照。首次只记基线不响；
  // 小镇全景以全镇为可见范围（不按 floorId 过滤，跨街区出发的首拍照算一步），建筑内部只看当前楼层；
  // 同一拍多人位移合并为一次 step，两次脚步最小间隔 120 毫秒（单调时钟；被限频拦下时不播也不刷新间隔基线）；
  // 建筑内部里跨层或进出空位（cell 为空）不算一步。
  const stepPositionsRef = useRef(new Map<string, { floorId: string; cell: Cell | null }>())
  const lastStepAtRef = useRef(Number.NEGATIVE_INFINITY)
  useEffect(() => {
    const next = new Map<string, { floorId: string; cell: Cell | null }>()
    let stepped = false
    const wholeTown = townVisibleRef.current
    const track = (key: string, floorId: string, cell: Cell | null): void => {
      const before = stepPositionsRef.current.get(key)
      next.set(key, { floorId, cell })
      if (
        before !== undefined &&
        (wholeTown || before.floorId === floorId) &&
        before.cell !== null &&
        cell !== null &&
        (before.cell.x !== cell.x || before.cell.y !== cell.y) &&
        (wholeTown || floorId === shownFloorRef.current)
      ) {
        stepped = true
      }
    }
    for (const bot of scene.bots) track(`bot:${bot.botId}`, bot.floorId, bot.cell)
    for (const agent of scene.agents) track(`agent:${agent.agentId}`, agent.floorId, agent.cell)
    stepPositionsRef.current = next
    if (!stepped) return
    const now = performance.now()
    if (now - lastStepAtRef.current < STEP_MIN_INTERVAL_MS) return
    lastStepAtRef.current = now
    soundRef.current.play('step')
  }, [scene])
  const needsYou = useMemo(() => buildNeedsYou(team, live), [team, live])
  // 公告栏是否有待处理项（pixel-town-bulletin-board）：进静态画面签名，并经 ref 交给重绘回调里的 drawTown
  const bulletinBoardPending = needsYou.total > 0
  const bulletinBoardPendingRef = useRef(bulletinBoardPending)
  bulletinBoardPendingRef.current = bulletinBoardPending
  const index = useMemo(() => buildSearchIndex(team), [team])
  const unread = useMemo(() => deriveUnread(team, readChats), [team, readChats])
  const hits = useMemo(() => search(index, query), [index, query])

  // 场景变化（数据更新或场景 tick 推进）→ 请求一帧；静态态下只在画面签名变化时请求。
  // 非静态态下场景只因 tick 推进而变时（数据推送与签名外的画面输入都没换新），农场视图与建筑内部按当前画面里的场景内容门控：
  // 内容没变、也没有可见动画就不重绘——未显示楼层的走动、踱步、完成态计时与多帧状态不改当前画面
  // （动画时钟 MUST：没有任何可见动画需要推进时不重绘）。小镇全景任何场景变化都重绘（全镇画在同一张地图上）；
  // 数据推送（spec / atlas / team 换新）仍无条件请求：布局、名称等画面输入可能变了。
  const staticSigRef = useRef('')
  const sceneGateRef = useRef<{ scene: Scene; inputs: readonly unknown[]; extras: readonly unknown[] } | null>(null)
  useEffect(() => {
    const inputs: readonly unknown[] = [spec, atlas, team]
    const extras: readonly unknown[] = [bulletinBoardPending, unlockedKey, friendshipKey, dailyNewsUnread]
    // 快照先于判空记录：画布未挂载、还没有调度器时也要记下这一份，否则挂载后的第一拍会被当成「非纯 tick」多画一帧
    const before = sceneGateRef.current
    sceneGateRef.current = { scene, inputs, extras }
    const scheduler = schedulerRef.current
    if (scheduler === null) return
    const farmView = farmViewRef.current
    const floorId = shownFloorRef.current
    // 只有农场视图与建筑内部按画面内容门控；小镇全景（画 drawTown）任何场景变化都重绘
    const gated = farmView || !townVisibleRef.current
    if (staticRef.current) {
      const signature = staticSignature(scene, bulletinBoardPending, unlockedKey, friendshipKey, dailyNewsUnread)
      if (signature === staticSigRef.current) return
      staticSigRef.current = signature
    } else {
      staticSigRef.current = ''
      // 场景只因 tick 推进而变：数据推送与签名外的画面输入都没换新
      const tickOnly = before !== null && inputs.every((input, index) => input === before.inputs[index]) && extras.every((value, index) => value === before.extras[index])
      // 上一场景与当前场景都按当前视图取画面内容（农场视图没有取自场景的内容）：相同就说明这一拍没改当前画面；
      // 导航刚切换视图时也按新视图比——切换本身另有一帧，不靠这里补
      const pictureOf = (target: Scene): string => (gated && !farmView && floorId !== undefined ? floorSceneSignature(target, floorId) : '')
      // 当前楼层有可见动画（走动 / 多帧状态）时照常请求：逐拍帧由动画相位驱动，这里同拍再请求一次由调度器合并
      const visibleAnimation = !farmView && floorId !== undefined && hasVisibleAnimation(scene, floorId, beatOptsRef.current.frameCountOf, canvasRef.current !== null)
      // 当前楼层有可见的完成动效（done 且 doneSeen 非空）时也照常请求：打勾跳动与粒子由 doneEffectFor(bot, scene.tick) 随 tick 推进，
      // done 单帧不走动画相位、签名也不含 tick；未显示楼层的 done 不在画面里，仍被下面拦截
      const visibleDone = !farmView && floorId !== undefined && scene.bots.some((bot) => bot.floorId === floorId && bot.status === 'done' && bot.doneSeen.size > 0)
      if (tickOnly && gated && pictureOf(before.scene) === pictureOf(scene) && !visibleAnimation && !visibleDone) return
    }
    scheduler.request()
    // 累计数跨门槛时已解锁集合变化：静态态也要请求一帧重绘画出项目瓦片（unlockedKey 进签名）
    // 心数跨档时工位旁装饰变化：同理（friendshipKey 进签名，pixel-town-friendship）
    // 信箱未读状态变化（打开日报 / 跨日 / 换主机）：同理（mailboxUnread 进签名，pixel-town-daily-news）
  }, [scene, bulletinBoardPending, unlockedKey, friendshipKey, dailyNewsUnread, spec, atlas, team])
  // 小镇发展烟花与已庆祝集合（pixel-town-development）：已庆祝项目 id 按主机存 localStorage；首次解锁时先标记再播——
  // 只有正常动效且当前为小镇全景（不在农场）才渲染约 1.2 秒的 town-fireworks 覆盖层；减少动态效果 / quiet 或不在小镇全景只标记不播、不补播。
  // 依赖只含主机与已解锁集合：团队推送、重渲染、存储写入都不重跑；主机变化时从存储载入该主机的集合并丢弃旧主机的。
  const [fireworks, setFireworks] = useState<{ seq: number; ids: readonly string[] } | null>(null)
  const celebratedRef = useRef<{ hostId: string; ids: Set<string> } | null>(null)
  const fireworksSeqRef = useRef(0)
  const fireworksTimerRef = useRef<number | null>(null)
  useEffect(() => {
    if (ledgerHostId === null) {
      celebratedRef.current = null
      return
    }
    if (celebratedRef.current === null || celebratedRef.current.hostId !== ledgerHostId) {
      let stored: string[] = []
      try {
        stored = readTownCelebrated(window.localStorage, ledgerHostId)
      } catch {
        stored = []
      }
      celebratedRef.current = { hostId: ledgerHostId, ids: new Set(stored) }
    }
    const celebrated = celebratedRef.current
    const fresh = newlyUnlockedProjects(projectsRef.current, ledgerTotalRef.current, [...celebrated.ids])
    if (fresh.length === 0) return
    const ids = fresh.map((project) => project.id)
    celebrated.ids = new Set([...celebrated.ids, ...ids])
    try {
      writeTownCelebrated(window.localStorage, ledgerHostId, [...celebrated.ids])
    } catch {
      // 存储失败仍留在内存集合里，避免同一解锁重复播
    }
    if (!townVisibleRef.current || farmViewRef.current || reducedRef.current || quietRef.current) return
    fireworksSeqRef.current += 1
    setFireworks({ seq: fireworksSeqRef.current, ids })
    if (fireworksTimerRef.current !== null) clearTimeout(fireworksTimerRef.current)
    fireworksTimerRef.current = window.setTimeout(() => setFireworks(null), 1200)
  }, [ledgerHostId, unlockedKey])
  useEffect(
    () => () => {
      if (fireworksTimerRef.current !== null) clearTimeout(fireworksTimerRef.current)
    },
    []
  )

  // 动画相位变化 → 请求一帧
  useEffect(() => {
    schedulerRef.current?.request()
  }, [animPhase])
  // 昼夜档位或季节变化 → 请求一帧（经 ref 传给 drawTown）：静态态（减少动态效果 / quiet）下场景没变也要切档重绘，
  // 直接切、不播过渡；建筑内部的 drawFloor 不传 daylight，不受影响。
  useEffect(() => {
    schedulerRef.current?.request()
  }, [daylight.phase, daylight.season])
  // 减少动态效果或 quiet 的取值变化：即时生效——重置画面签名并补画一帧（静态态下按首帧重画）
  useEffect(() => {
    staticSigRef.current = ''
    if (staticRef.current) snapTransition() // 减少动态效果或 quiet：镜头过渡中直接切到当前目标取景
    schedulerRef.current?.request()
  }, [reducedMotion, quiet])
  // 走动的 Bot 在一拍之内按 requestAnimationFrame 的进度插值重绘；没有 Bot 走动时不产生逐帧请求
  const walking =
    !staticFrames &&
    canvasTick > 0 &&
    (townVisible
      ? scene.bots.some((b) => b.moving && b.cell !== null && (townLayout === undefined || !isIndoors(townLayout, b.cell)))
      : roomFloorId !== undefined && scene.bots.some((b) => b.moving && b.floorId === roomFloorId && b.cell !== null))
  useEffect(() => {
    if (!walking) {
      stepRef.current = 1
      return
    }
    let handle = 0
    const step = (): void => {
      stepRef.current = Math.min(1, Math.max(0, (performance.now() - beatAtRef.current) / BEAT_MS))
      schedulerRef.current?.request()
      handle = window.requestAnimationFrame(step)
    }
    handle = window.requestAnimationFrame(step)
    return () => {
      window.cancelAnimationFrame(handle)
      stepRef.current = 1
    }
  }, [walking])

  // 审批/写操作停靠区：全部卡片按 tech/dsbot-api 登记的 state 键解码（live 键已并入顶层的团队快照）
  const dock = useMemo(() => buildDockModel(team ?? {}), [team])
  // 「审批待处理」音效（规格 pixel-office-sound-engine 映射表：收到提问或审批 → approval）：待处理项比上一份快照多时响一次（首次加载不响）
  const prevPendingRef = useRef<number | null>(null)
  useEffect(() => {
    const prev = prevPendingRef.current
    prevPendingRef.current = dock.pendingCount
    if (prev !== null && dock.pendingCount > prev) soundRef.current.play('approval')
  }, [dock.pendingCount])

  // 面包屑通用名称回退（breadcrumb-generic-fallback）：楼层、房间与 Bot 缺名或名为空串时显示通用名称，绝不回退到 nav 里的原始 id。
  const named = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)
  const currentRoom = nav.roomId === null ? null : (team?.rooms as { id: string; name?: string }[] | undefined)?.find((r) => r.id === nav.roomId)
  const currentBot = nav.roomId === null ? null : (team?.bots as { id: string; name?: string; sessionId?: string; parts?: string[] }[] | undefined)?.find((b) => b.id === nav.roomId)
  const hasRoom = currentRoom !== undefined && currentRoom !== null
  const hasBot = currentBot !== undefined && currentBot !== null
  const roomName = hasRoom ? named(currentRoom.name) : null
  const botName = hasBot ? named(currentBot.name) : null
  inworldDataRef.current = { roomRaw: currentRoom ?? undefined, work: team?.work }
  const roomCrumb: string =
    roomName ?? (hasRoom ? s.roomFallback : (botName ?? (hasBot ? s.chatFallback : s.roomFallback)))
  // 顶栏的紧凑状态（online-status-lamp-layout）：有连接快照就显示状态灯与顶栏下方的版本/旧远端提示条，文案取 statusView。
  // 缓存内容先上屏时连接可能还在进行（fix-offline-first-display）：状态灯如实反映连接中/重连中/在线，data-status 是真实状态，不伪装在线。
  const statusLite = snapshot !== undefined ? statusView(snapshot, lang) : null
  // 离线徽标与面包屑只在真实断开（重连中）时显示，连接中不算离线；没有快照（既有挂法）时退回 online 入参。
  // 发送与离线队列仍只用 online 入参（快照状态为在线），行为不变。
  const offlineShown = snapshot !== undefined ? snapshot.status === 'reconnecting' : !online
  const chatTarget: ChatTarget | null =
    nav.level === 'room' && nav.roomId !== null ? (currentRoom !== undefined ? { kind: 'room', id: nav.roomId } : { kind: 'bot', id: nav.roomId }) : null
  const targetKey = chatTarget === null ? '' : `${chatTarget.kind}:${chatTarget.id}`
  // 聊天对话框的目标与收起状态（electron-office-fullscreen-scene）：目标与 ChatPanel / ApprovalDock 同一口径，状态按 targetId 读偏好（默认展开）
  const dialogTarget = dialogTargetFor(nav, currentRoom)
  dialogTargetRef.current = dialogTarget
  const dialogCollapsed = dialogTarget !== null && isChatDialogCollapsed(dialogPrefs, dialogTarget.id)
  dialogCollapsedRef.current = dialogCollapsed
  // 停止/暂停按钮的门控：仅在当前 Bot/群确有 running/waiting 工作或 paused 项时显示
  //（targetKey 把目标的种类与 id 压成一个稳定依赖）
  const controlModel = useMemo(() => (chatTarget === null ? null : buildControlModel(team ?? {}, chatTarget)), [team, targetKey])
  const roster = useMemo(() => {
    const map = new Map<string, RosterMember>()
    for (const bot of (team?.bots as { id: string; name?: string; color?: string }[] | undefined) ?? []) {
      map.set(bot.id, { name: bot.name ?? bot.id, color: bot.color ?? null })
    }
    return map
  }, [team])
  const botNames = useMemo(() => new Map([...roster].map(([id, member]) => [id, member.name])), [roster])
  // 会话 id → Bot 名：提问卡按 sessionId 归属到 Bot
  const sessionNames = useMemo(() => {
    const map = new Map<string, string>()
    for (const bot of (team?.bots as { id: string; name?: string; sessionId?: unknown; parts?: unknown }[] | undefined) ?? []) {
      const name = bot.name ?? bot.id
      if (typeof bot.sessionId === 'string' && bot.sessionId !== '') map.set(bot.sessionId, name)
      if (Array.isArray(bot.parts)) {
        for (const part of bot.parts) {
          if (typeof part === 'string' && part !== '') map.set(part, name)
        }
      }
    }
    return map
  }, [team])
  // 会话 id → Bot id：ApprovalDock 据此给两类提问卡写 data-bot-id（点小人热区时按 Bot 聚焦待处理卡）
  const sessionBots = useMemo(() => {
    const map = new Map<string, string>()
    for (const bot of (team?.bots as { id: string; sessionId?: unknown; parts?: unknown }[] | undefined) ?? []) {
      if (typeof bot.sessionId === 'string' && bot.sessionId !== '') map.set(bot.sessionId, bot.id)
      if (Array.isArray(bot.parts)) {
        for (const part of bot.parts) {
          if (typeof part === 'string' && part !== '') map.set(part, bot.id)
        }
      }
    }
    return map
  }, [team])
  // 房间名与成员数：楼层视图房间热区的可读名称
  const roomFacts = useMemo(() => {
    const names = new Map<string, string>()
    const counts = new Map<string, number>()
    for (const room of (team?.rooms as { id: string; name?: unknown; members?: unknown }[] | undefined) ?? []) {
      names.set(room.id, typeof room.name === 'string' ? room.name : '')
      counts.set(room.id, Array.isArray(room.members) ? room.members.length : 0)
    }
    return { names, counts }
  }, [team])
  const readOnly = Boolean((team as { readOnly?: boolean } | null)?.readOnly)
  // state.browser 字段缺失时不显示浏览器入口不报错；为 true/false 时显示（false 时面板内提示未启用且不轮询）
  const hasBrowserField = team !== null && typeof (team as { browser?: unknown }).browser === 'boolean'
  // 离线搜索命中的归属：群名、Bot 名或会话所属 Bot 名，都没有时显示 id
  const chatTitle = (id: string): string =>
    (team?.rooms as { id: string; name?: string }[] | undefined)?.find((r) => r.id === id)?.name ?? botNames.get(id) ?? sessionNames.get(id) ?? id

  // 快捷键：Ctrl/Cmd+K 搜索、Ctrl/Cmd+1 需要你、Ctrl/Cmd+Shift+B Bot/群管理、Ctrl/Cmd+Shift+A Agent 管理
  const mod = platform === 'darwin' ? 'metaKey' : 'ctrlKey'
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // 收起/展开聊天对话框（electron-office-fullscreen-scene）：Ctrl/Cmd+Shift+D，只在 room 级生效；输入框聚焦时同样切换
      const dialogTargetId = navRef.current.roomId
      if (isDialogShortcut(e, platform) && navRef.current.level === 'room' && dialogTargetId !== null) {
        e.preventDefault()
        setDialogPrefs((prev) => updateDialogPrefs(withChatDialogCollapsed(prev, dialogTargetId, !isChatDialogCollapsed(prev, dialogTargetId))))
        return
      }
      // 玩家化身：方向键 / WASD 走一格、Enter 与相邻村民对话；只在化身画在当前取景里、且没有面板打开、焦点不在输入框 / 按钮上时生效
      if (onAvatarKey(e)) return
      if (e.key === 'k' && e[mod] && !e.shiftKey) {
        e.preventDefault()
        setPanel('search')
      } else if (e.key === '1' && e[mod] && !e.shiftKey) {
        e.preventDefault()
        setPanel('needsyou')
      } else if (e.key.toLowerCase() === 'b' && e[mod] && e.shiftKey) {
        e.preventDefault()
        setPanel('manage-bots')
      } else if (e.key.toLowerCase() === 'a' && e[mod] && e.shiftKey) {
        e.preventDefault()
        setPanel('manage-agents')
      } else if (e.key.toLowerCase() === 'm' && e[mod] && e.shiftKey) {
        e.preventDefault()
        setPanel('manage-memory')
      } else if (e.key.toLowerCase() === 'j' && e[mod] && e.shiftKey) {
        if (hasBrowserField) {
          e.preventDefault()
          setPanel('manage-browser')
        }
      } else if (e.key.toLowerCase() === 's' && e[mod] && e.shiftKey) {
        e.preventDefault()
        setSettingsTab('models')
        setSettingsIntSection(undefined)
        setSettingsScheduleId(null)
        setPanel('settings')
      } else if (e.key === 'Escape') {
        // 先关最上层的浮层（搜索 / 需要你 / 管理 / 设置面板），其次是房间对象面板；关闭后焦点回到触发元素
        // 农场里（pixel-town-farm-map）最优先关只读私聊任务卡（焦点回触发作物）；任何一步都不离开农场
      if (farmViewRef.current && farmPrivateTaskIdRef.current !== null) {
        setFarmPrivateTaskId(null)
        return
      }
      // 其次关出货箱面板（pixel-town-harvest）：焦点回到触发控件；再次关房间对象面板；都不开时留在农场不离开
      if (farmViewRef.current && farmBinOpenRef.current) {
        closeFarmBin()
        return
      }
      if (panelRef.current !== 'none') setPanel('none')
        else if (roomObjectTabRef.current !== null) setRoomObjectTab(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mod, hasBrowserField, platform])

  // 对外控制句柄（入口用它把主进程推送的提醒转进来）；「消息到达」等提醒按 kind 触发对应音效（映射表见规格 pixel-office-sound-engine）
  useEffect(() => {
    control = {
      openSearch: () => setPanel('search'),
      openNeedsYou: () => setPanel('needsyou'),
      openManageBots: () => setPanel('manage-bots'),
      openManageAgents: () => setPanel('manage-agents'),
      openManageMemory: () => setPanel('manage-memory'),
      openManageBrowser: () => setPanel('manage-browser'),
      pushNotice: (notice) => {
        setNotices((prev) => [...prev.slice(-4), notice])
        const event = soundEventForNotice(notice.kind)
        if (event !== null) soundRef.current.play(event)
      }
    }
    return () => {
      control = null
    }
  }, [])

  // 离线面板的队列与占用（electron-offline-first）：打开时读一次，恢复在线后短时间内再读两次以反映补发结果；
  // 面板内每次操作（重试 / 删除 / 清除附件队列）后再刷新。preload 缺方法时保持原值不清空。
  const readOfflineQueue = async (): Promise<{ items: PixelQueuedSend[] | null; usage: PixelOfflineQueueUsage | null }> => {
    const list = window.dshPixel?.offlineListQueue
    const usage = window.dshPixel?.offlineQueueUsage
    const [items, used] = await Promise.all([
      list ? list().catch(() => [] as PixelQueuedSend[]) : Promise.resolve(null),
      usage ? usage().catch(() => null) : Promise.resolve(null)
    ])
    return { items, usage: used }
  }
  const applyOfflineQueue = (read: { items: readonly PixelQueuedSend[] | null; usage: PixelOfflineQueueUsage | null }): void => {
    if (read.items !== null) setOfflineQueue(read.items)
    if (read.usage !== null) setOfflineUsage(read.usage)
  }
  const refreshOfflineQueue = async (): Promise<void> => applyOfflineQueue(await readOfflineQueue())
  const retryQueued = async (localId: string): Promise<void> => {
    try {
      await window.dshPixel?.offlineRetryQueueItem?.(localId)
    } catch {
      // 本地操作失败不弹提示，刷新后状态如实显示
    }
    await refreshOfflineQueue()
  }
  const removeQueued = async (localId: string): Promise<void> => {
    try {
      await window.dshPixel?.offlineRemoveQueueItem?.(localId)
    } catch {
      // 同上
    }
    await refreshOfflineQueue()
  }
  const clearAttachmentQueue = async (): Promise<void> => {
    let ok = false
    try {
      ok = (await window.dshPixel?.offlineClearAttachmentQueue?.()) ?? false
    } catch {
      ok = false
    }
    if (ok) setOfflineAttachmentsCleared(true)
    await refreshOfflineQueue()
  }
  useEffect(() => {
    if (panel !== 'offline') return
    let cancelled = false
    const tick = async (): Promise<void> => {
      const read = await readOfflineQueue()
      if (!cancelled) applyOfflineQueue(read)
    }
    void tick()
    const timers = [1500, 4000].map((ms) => window.setTimeout(() => void tick(), ms))
    return () => {
      cancelled = true
      for (const timer of timers) window.clearTimeout(timer)
    }
  }, [panel, online])

  // 离线消息搜索（仅当前源）：输入即搜，迟到的旧结果丢弃
  useEffect(() => {
    const q = offlineQuery.trim()
    if (panel !== 'offline' || q === '') {
      setOfflineHits([])
      return
    }
    const run = window.dshPixel?.offlineSearch
    if (!run) return
    const seq = (offlineSearchSeq.current += 1)
    void run(q)
      .then((found) => {
        if (offlineSearchSeq.current === seq) setOfflineHits(found)
      })
      .catch(() => {})
  }, [offlineQuery, panel])

  // Canvas 重绘：小镇全景与建筑内部共用同一个常驻画布与同一段回调。调度器只在导航、图集或画布挂载变化时重建；场景、上一拍场景、
  // 动画相位、节拍进度、减少动态效果/quiet 与相机帧都经 ref 读取（它们每拍都在变，不进依赖），由各自的 effect 请求帧。
  // 取景由 camera.ts / town.ts 负责：小镇全景按取景街区取整镇 / 广场 / 街区，建筑内部推近到该建筑包围盒；目标不是布局里的建筑
  //（如 Bot 私聊）时画面仍是小镇全景。CameraFrame 经 frameViewport 换算成 drawTown / drawFloor 的 Viewport。
  useEffect(() => {
    const canvas = canvasRef.current
    if (canvas === null) return // canvas 尚未挂载：挂载后 canvasTick 变化会重跑
    const scheduler = createScheduler(browserEnv(), () => {
      const current = sceneRef.current
        const layout = townLayoutRef.current
        // 农场视图不依赖小镇布局（替身场景可以没有布局）；小镇全景与建筑内部没有布局就画不了
        if (current === null || (layout === undefined && !farmViewRef.current)) return
        // 农场视图：作物模型算出来之前不取景也不画——首帧若按空农场占位几何取景，过渡目标就定在了小几何上，
        // 随后长出来的垄会落在视口外（取景键不变，镜头不再重取景）
        if (farmViewRef.current && farmCropsRef.current === null) return
        // 取景目标：农场分支不读布局，没有小镇布局时用只含空 rooms 的占位；下方的农场分支返回后 layout 必已定义
        const navLayout = layout ?? (FARM_BASE_LAYOUT as unknown as FloorLayout)
        const state = navRef.current
      const room = state.level === 'room' && state.roomId !== null ? roomsOf(layout).find((box) => box.roomId === state.roomId) : undefined
      // 镜头：导航目标改变（或首次拿到小镇布局）时重新取景；目标没变（数据刷新、场景 tick）时保持用户的平移与缩放
      const target = cameraTarget(state, current, navLayout)
      if (cameraTargetRef.current?.key === target.key) {
        cameraTargetRef.current.rect = target.rect // 布局随数据变化时只刷新尺标与下次过渡的起点，相机帧不动
        if (lastRectRef.current !== null) lastRectRef.current = target.rect
      } else {
        retargetCamera(state, current, navLayout)
      }
      if (cameraRef.current === null) cameraRef.current = settleFrame(target.rect)
      const { cssW, cssH, dpr, viewW, viewH } = measureView(canvas.parentElement)
      const view = frameViewport(cameraRef.current, viewW, viewH)
      // 农场视图（pixel-town-farm-map）：同一画布改画农场，热区换成作物热区；气泡、信息面板与化身提示一律清空（化身不在取景里）
      if (farmViewRef.current) {
        const farm = farmCropsRef.current
        const geom = farmLayoutRef.current
        if (farm !== null && geom !== null) {
          // 收获（pixel-town-harvest）：隐藏的作物不出热区也不画，可收获的作物多一个右下角收获子热区；农场化身画在作物之上
          const harvest = farmHarvestRef.current ?? farmHarvestView(farm, farmHarvestedRef.current, daylightNowRef.current())
          syncHits(
            computeFarmHitTargets({
              farmLayout: geom,
              plots: farmPlotsRef.current,
              farm,
              camera: cameraRef.current,
              view: { cssW, cssH, dpr },
              harvestable: harvest.harvestable,
              hidden: harvest.hidden
            })
          )
          const avatar = farmAvatarRef.current
          paint(
            createSurface(canvas, cssW, cssH, dpr),
            drawFarm({
              layout: layout ?? FARM_BASE_LAYOUT,
              farm,
              order: farmOrderRef.current,
              atlas,
              view,
              background: SCENE_BACKGROUND,
              daylight: daylightRef.current,
              hidden: harvest.hidden,
              avatar: { cell: avatar.cell, facing: avatar.facing, moving: false, appearance: avatarLook },
              animPhase: animPhaseRef.current,
              staticFrames: staticRef.current
            })
          )
          // 农场化身相邻提示（pixel-town-harvest）：成熟作物「收获」/ 出货箱「看出货箱」，Enter 执行（与小镇化身同一提示条与确认语义）
          const first = farmAdjacentInteractables(geom, farmPlotsRef.current, farm, farmHarvestedRef.current, daylightNowRef.current(), avatar.cell)[0]
          syncAvatarPrompt(first === undefined ? null : farmPromptOf(first), avatar.cell)
        } else {
          syncAvatarPrompt(null, null)
        }
        syncBubbles([])
        syncInworld([])
        positionFarmSigns()
        return
      }
      if (layout === undefined) return
      // 小镇全景（导航在全景，或建筑内部的目标不是布局里的建筑）：每栋建筑一个热区；建筑内部：小人与四类对象热区
      const level = room === undefined ? 'overview' : 'room'
      const common = { roomId: state.roomId, layout, scene: current, camera: cameraRef.current, view: { cssW, cssH, dpr } }
      const motion = { prevScene: prevSceneRef.current, staticFrames: staticRef.current, stepProgress: stepRef.current, frame: atlas.characterFrame }
      syncHits(computeHitTargets({ ...common, ...motion, level }))
      // 房间内部的名字标签与说话气泡（electron-office-speech-bubbles）：同一帧、同一镜头口径；小镇全景返回空集，叠层随之清空
      syncBubbles(
        computeSceneBubbles({
          ...common,
          ...motion,
          level,
          work: bubbleDataRef.current.work,
          botTails: bubbleDataRef.current.botTails,
          fallbackName: fallbackNameRef.current
        })
      )
      // 建筑内部场景内的只读信息面板（electron-office-inworld-info）：图形层交给 drawFloor，文字层同步到 DOM；小镇全景与 Bot 私聊返回空集
      const inworldPanels = computeInworldPanels({ ...common, ...motion, level, roomRaw: inworldDataRef.current.roomRaw, work: inworldDataRef.current.work })
      syncInworld(inworldPanels)
      // 玩家化身：只在化身画在当前取景里时传绘制态（全景只画室外的化身，建筑内部只画当前房间里的化身），否则不传、一笔不画；
      // 相邻格有村民时在化身头顶挂「对话」提示条（文字层在 DOM，位置按镜头帧写入）
      const avatarRuntime = avatarRuntimeRef.current
      const avatarDraw = avatarRuntime !== null && avatarInCurrentView(avatarRuntime) ? avatarDrawState() : null
      // 公告栏的化身相邻交互（pixel-town-bulletin-board）：与 drawTown / 热区同一个全景判定（room === undefined，含 Bot 私聊仍画小镇全景）才登记，进入真实房间不登记
      const adjacent =
        avatarDraw === null
          ? null
          : findAdjacentInteractable(avatarDraw.cell, villagerInteractables(current, layout, { level, roomId: state.roomId }, room === undefined ? [...bulletinBoardInteractables(layout), ...calendarBoardInteractables(layout), ...projectBoardInteractables(layout), ...mailboxInteractables(layout)] : []))
      syncAvatarPrompt(adjacent, avatarDraw?.cell ?? null)
      const paintArgs = {
        scene: current,
        atlas,
        view,
        background: SCENE_BACKGROUND,
        reducedMotion: reducedRef.current,
        quiet: quietRef.current,
        animPhase: animPhaseRef.current,
        prevScene: prevSceneRef.current,
        stepProgress: stepRef.current,
        highlight: hoverRef.current,
        avatar: avatarDraw,
        bulletinBoardPending: bulletinBoardPendingRef.current
      }
      const buffer =
        room === undefined
          ? drawTown({ ...paintArgs, daylight: daylightRef.current, pendingRoomIds: pendingRoomsRef.current, workingRoomIds: workingRoomsRef.current, projects: projectsRef.current, totalCompleted: ledgerTotalRef.current, friendship: heartsByBotRef.current, mailboxUnread: mailboxUnreadRef.current })
          : drawFloor({ ...paintArgs, floorId: state.floorId ?? current.model.roomById.get(room.roomId)?.floorId ?? layout.floorId, inworld: toInworldDrawLayer(inworldPanels), friendship: heartsByBotRef.current })
      paint(createSurface(canvas, cssW, cssH, dpr), buffer)
      // 建筑招牌跟随镜头（只改位置）
      if (room === undefined) positionSigns()
    })
    schedulerRef.current = scheduler
    scheduler.request()
    return () => {
      scheduler.dispose()
      schedulerRef.current = null
    }
  }, [nav, atlas, canvasTick, farmView, farmCrops])

  /** 读一次本机已收获标记（与主进程的 30 天淘汰同一口径）：按当时的主机整体替换，不与上一主机的集合并集，失败静默。 */
  const loadFarmHarvested = (): void => {
    const api = window.dshPixel
    if (api?.getHarvested === undefined) return
    const hostId = farmHarvestHost
    api
      .getHarvested()
      .then((ids) => {
        // 读的是发起时的主机：期间已换主机就丢弃这份晚到的应答，不拿旧主机的标记当新主机的
        if (!Array.isArray(ids) || farmHarvestHostRef.current !== hostId) return
        setFarmHarvestedHost({ hostId, ids: new Set(ids.filter((id): id is string => typeof id === 'string')) })
      })
      .catch(() => {})
  }
  /** 进入农场（路牌热区、键盘激活或总览列表的入口按钮）：不改导航，回到小镇时仍在原来的取景；
   *  农场化身每次从 (1,2) 朝下出发，并读一次本机已收获标记。 */
  const enterFarm = (): void => {
    farmAvatarRef.current = { cell: FARM_SPAWN, facing: FARM_SPAWN_FACING }
    setFarmView(true)
    loadFarmHarvested()
  }
  /** 离开农场回到小镇：私聊任务卡、群任务面板与聚焦请求一并收起（面板开着离开时不抢焦点）。 */
  const exitFarm = (): void => {
    setFarmPrivateTaskId(null)
    setFarmPanelRoomId(null)
    setFarmFocusTaskId(null)
    setFarmBinOpen(false)
    setFarmEffects([])
    if (roomObjectTabRef.current !== null) {
      skipObjectsRestoreRef.current = true
      setRoomObjectTab(null)
    }
    setFarmView(false)
  }
  /** 收获一株可收获的成熟作物（pixel-town-harvest）：立即隐藏（土垄与几何保留）、乐观写本机标记、播 harvest 音效；
   *  正常动态效果下在作物格播收获动画、在出货箱格播新增物提示（约 450ms），减少动态效果 / quiet 直接消失；
   *  不调用任何 DS-Bot 端点或离线队列，只读宿主同样可用。 */
  const doFarmHarvest = (taskId: string): void => {
    const farm = farmCropsRef.current
    const geom = farmLayoutRef.current
    if (farm === null || geom === null) return
    const entry = farmCropEntries(geom, farmPlotsRef.current, farm).find((item) => item.crop.id === taskId)
    if (entry === undefined || cropHarvestState(entry.crop, farmHarvestedRef.current, daylightNowRef.current()) !== 'harvestable') return
    setFarmHarvested((prev) => new Set([...prev, taskId]))
    void window.dshPixel?.markHarvested?.({ id: taskId, updatedAt: entry.crop.updatedAt })?.catch(() => {})
    soundRef.current.play('harvest')
    if (!staticRef.current) {
      const seq = farmEffectSeqRef.current + 1
      farmEffectSeqRef.current = seq + 1
      setFarmEffects([
        { seq, x: entry.cell.x, y: entry.cell.y, kind: 'harvest' },
        { seq: seq + 1, x: geom.bin.x, y: geom.bin.y, kind: 'bin' }
      ])
      if (farmEffectTimerRef.current !== null) window.clearTimeout(farmEffectTimerRef.current)
      farmEffectTimerRef.current = window.setTimeout(() => {
        farmEffectTimerRef.current = null
        setFarmEffects([])
      }, FARM_EFFECT_MS)
    }
    schedulerRef.current?.request()
  }
  /** 出货箱关闭后的回焦落点：回焦舞台容器（画布的父元素，退而取外壳根节点）并令其可聚焦（tabIndex=-1）。 */
  const farmStageFocus = (): void => {
    const stage = canvasRef.current?.parentElement ?? shellRef.current
    if (stage === null || stage === undefined) return
    if (!stage.hasAttribute('tabindex')) stage.tabIndex = -1
    stage.focus()
  }
  /** 打开出货箱面板（热区、DOM 按钮或化身相邻 Enter）：记下触发控件供关闭后回焦。 */
  const openFarmBin = (trigger: HTMLElement | null): void => {
    const active = document.activeElement as HTMLElement | null
    // 触发控件为空、或当前焦点就是 body（化身相邻按 Enter 打开，没有触发控件）时不记：关闭后走 farmStageFocus 回焦舞台
    farmBinTriggerRef.current = trigger ?? (active !== null && active !== document.body ? active : null)
    setFarmBinOpen(true)
  }
  const closeFarmBin = (): void => {
    setFarmBinOpen(false)
    const trigger = farmBinTriggerRef.current
    farmBinTriggerRef.current = null
    if (trigger !== null && trigger.isConnected) trigger.focus()
    else farmStageFocus()
  }
  // 出货箱面板打开时焦点进入面板内的关闭按钮（键盘与读屏可达）。必须是 layout effect（DOM 提交后同步跑）：
  // 若用 passive effect（下一帧后刷），机器慢时 Escape 紧跟在打开之后，Preact 会在关闭那次重绘之前先补刷这个挂起的 effect，
  // 把焦点拉进即将卸载的面板，closeFarmBin 里同步的 trigger.focus() 被盖掉，面板卸载后焦点落到 body
  useLayoutEffect(() => {
    if (farmBinOpen) farmBinRef.current?.querySelector<HTMLElement>('[data-testid="farm-bin-close"]')?.focus()
  }, [farmBinOpen])
  useEffect(
    () => () => {
      if (farmEffectTimerRef.current !== null) window.clearTimeout(farmEffectTimerRef.current)
    },
    []
  )
  /** 点群垄上的作物（热区或列表按钮）：打开该群任务面板的 board 页签并聚焦到这一行。 */
  const openFarmBoard = (roomId: string, taskId: string, trigger: HTMLElement | null): void => {
    // 触发元素在这里同步记下：面板打开后 RoomObjectsPanel 会把焦点落到任务行，
    // 下方 effect 再读 document.activeElement 记到的就会是那一行（关闭时已卸载，焦点回不到作物）
    objectsTriggerOverrideRef.current = trigger ?? (document.activeElement as HTMLElement | null)
    setFarmFocusTaskId(taskId)
    setFarmPanelRoomId(roomId)
    setRoomObjectTab('board')
  }
  /** 点私聊菜园的作物：打开只读私聊任务卡，记下触发作物供关闭后回焦。 */
  const openFarmPrivateCard = (taskId: string, trigger: HTMLElement | null): void => {
    farmPrivateTriggerRef.current = trigger
    setFarmPrivateTaskId(taskId)
  }
  const enterRoom = (roomId: string, floorId: string | null): void => {
    // 从农场里跳转聊天（任务卡的「打开私聊」、提醒横幅、搜索结果）：先回到小镇，再进目标
    if (farmViewRef.current) exitFarm()
    const withFloor: NavState = { ...nav, floorId: floorId ?? nav.floorId }
    // 进入房间音（规格 pixel-office-sound-engine）：导航确实切到另一个房间级目标（房间或 Bot 私聊）才响；已在同一目标里重复进入不响
    if (nav.level !== 'room' || nav.roomId !== roomId || nav.floorId !== withFloor.floorId) soundRef.current.play('enter')
    setNav(navOpen(withFloor, 'room', roomId))
    // 本地未读标记：仅写本地状态文件，不触发远端端点调用，失败静默忽略以免阻塞浏览
    void window.dshPixel?.markRead?.(roomId)?.catch(() => {})
  }
  /** 主动打开聊天（点小人热区、搜索结果、需要你条目、提醒横幅、成员名、房间对象面板里的成员、管理面板的「进入聊天」）：强制展开该目标的
 *  页签回到聊天；从列表 / 建筑热区 / 面包屑的正常进入仍走 enterRoom、按记忆恢复收起状态。 */
  const openChatTarget = (targetId: string, floorId: string | null): void => {
    setDialogPrefs((prev) => updateDialogPrefs(withoutChatDialogCollapsed(prev, targetId)))
    setDialogTab('chat')
    enterRoom(targetId, floorId)
  }
  /** 场景热区的动作：与总览房间格、成员列表、侧栏按钮走同一套导航与面板状态（electron-office-scene-hit-targets）。 */
  const activateHit = (action: HitAction, trigger: HTMLElement | null = null): void => {
    // 执行热区动作即结束这次悬停：目标可能被导航或面板替换，指针不动也不会再有 pointerleave
    setHover(null)
    if (action.type === 'open-farm') {
      // 农场路牌（pixel-town-farm-map）：进入农场视图，不改导航
      enterFarm()
      return
    }
    if (action.type === 'farm-task') {
      // 农场作物：群垄上的打开该群任务面板的 board 页签并聚焦到那一行；私聊菜园的打开只读私聊任务卡
      if (action.roomId === null) openFarmPrivateCard(action.taskId, trigger)
      else openFarmBoard(action.roomId, action.taskId, trigger)
      return
    }
    if (action.type === 'farm-harvest') {
      // 收获按钮（pixel-town-harvest）：作物热区右下角的子热区与列表按钮都走这里，只触发本机收获
      doFarmHarvest(action.taskId)
      return
    }
    if (action.type === 'open-farm-bin') {
      // 出货箱（pixel-town-harvest）：热区、DOM 按钮与化身相邻 Enter 都打开出货箱面板
      openFarmBin(trigger)
      return
    }
    if (action.type === 'open-bulletin') {
      // 公告栏（pixel-town-bulletin-board）：打开浮层，不改导航
      setPanel('bulletin')
      return
    }
    if (action.type === 'open-projects') {
      setPanel('projects')
      return
    }
    if (action.type === 'open-calendar') {
      // 小镇日历（pixel-town-calendar）：热区与化身相邻确认走同一入口，打开日历浮层，不改导航
      setPanel('calendar')
      return
    }
    if (action.type === 'open-mailbox') {
      // 信箱（pixel-town-daily-news）：热区与化身相邻确认走同一入口——先写今日已读再打开日报浮层，不改导航
      openDailyNews()
      return
    }
    if (action.type === 'enter-room') {
      enterRoom(action.roomId, action.floorId)
      return
    }
    if (action.type === 'open-bot') {
      // 先关掉房间对象面板让 ApprovalDock 与 ChatPanel 挂载，再请求把焦点落到该 Bot 的首张待处理卡
      skipObjectsRestoreRef.current = roomObjectTabRef.current !== null
      setRoomObjectTab(null)
      dockFocusSeq.current += 1
      setDockFocus({ botId: action.botId, seq: dockFocusSeq.current })
      openChatTarget(action.botId, nav.floorId)
      return
    }
    // 【适配理由：pixel-town-calendar 起热区动作多了 open-calendar（日历浮层在 t2 接线），末行不再能靠类型收窄默认是房间对象】
    if (action.type === 'room-object') setRoomObjectTab(action.tab)
  }
  /** 「需要你」条目与公告栏纸条共用的跳转（pixel-town-bulletin-board）：只展示 + 跳转，跳到对应聊天并关面板；不含任何写操作与作答。 */
  const openPendingItem = (item: PendingItem): void => {
    openChatTarget(item.chatId, null)
    setPanel('none')
  }
  // ── 玩家化身的输入、步进、镜头跟随与保存（electron-office-player-avatar）──────────────────────────
  /** 化身是否画在当前取景里：小镇全景（含 Bot 私聊仍画全景的情形）要求化身在室外；建筑内部要求化身就在当前房间。 */
  const avatarInCurrentView = (runtime: AvatarRuntime): boolean => {
    // 农场视图里化身一律不在取景里：不画、不挂提示条；方向键 / WASD / Enter 与画布短按都先过这一道，所以也都不响应
    if (farmViewRef.current) return false
    const state = navRef.current
    const layout = townLayoutRef.current
    if (!avatarLayoutUsable(layout)) return false
    const room = state.level === 'room' && state.roomId !== null ? layout.rooms.find((box) => box.roomId === state.roomId) : undefined
    return room === undefined ? runtime.roomId === null : runtime.roomId === room.roomId
  }
  /** 传给 drawTown / drawFloor 的绘制态：移动中为本步目标格（从起点格插值、朝向取本步方向），否则为当前格。 */
  const avatarDrawState = (): AvatarDrawState | null => {
    const runtime = avatarRuntimeRef.current
    if (runtime === null) return null
    const step = runtime.moving ? runtime.path[0] : undefined
    return {
      cell: step?.to ?? runtime.cell,
      prevCell: step?.from ?? null,
      facing: step?.direction ?? runtime.facing,
      moving: runtime.moving,
      roomId: runtime.roomId,
      appearance: avatarLook
    }
  }
  /** 只写本机 userData/pixel-avatar.json（按主机隔离，形状由主进程校验）；失败静默，不弹提示、不打断浏览。 */
  const persistAvatar = (state: AvatarSaved): void => {
    void window.dshPixel?.saveAvatarState?.(state)?.catch(() => {})
  }
  /** 路径规则惰性读取：首次点击 / 按键时才解析场景规格（既有用法不带化身时零开销）。 */
  const avatarPathRules = (): PathfindingRules | null => {
    if (avatarPathRulesRef.current === null) {
      try {
        avatarPathRulesRef.current = readPathfindingRules(spec)
      } catch {
        return null
      }
    }
    return avatarPathRulesRef.current
  }
  /** 完成一步或直达后所在建筑变了：进了某栋建筑的门格就进入建筑内部，走出建筑就回小镇全景；都清空剩余路径。 */
  const settleAvatarRoom = (runtime: AvatarRuntime, previousRoomId: string | null): boolean => {
    if (runtime.roomId === previousRoomId) return false
    runtime.path = []
    runtime.moving = false
    runtime.stepStartedAt = null
    const layout = townLayoutRef.current
    if (runtime.roomId !== null && layout !== undefined) {
      const room = layout.rooms.find((box) => box.roomId === runtime.roomId)
      if (room !== undefined && room.door.x === runtime.cell.x && room.door.y === runtime.cell.y) {
        enterRoom(room.roomId, sceneRef.current?.model.roomById.get(room.roomId)?.floorId ?? null)
      }
    } else if (runtime.roomId === null) {
      setNav(initialNav())
    }
    return true
  }
  /** 镜头柔跟：一步之内按进度从本步起点的帧向「化身格居中」的目标帧线性插值后钳制（适配倍数不变；相机过渡中不抢镜头）。 */
  const followAvatarCamera = (cell: Cell, progress: number): void => {
    const from = avatarStepFromRef.current
    const target = cameraTargetRef.current
    if (from === null || target === null || transitionRef.current !== null) return
    const { viewW, viewH, inset } = measureView()
    const minScale = fitScaleRef.current ?? fitScale(target.rect, viewW, viewH, inset)
    cameraRef.current = avatarFollowFrame(from, { x: cell.x * TILE_PX + TILE_PX / 2, y: cell.y * TILE_PX + TILE_PX / 2 }, target.rect, viewW, viewH, minScale, inset, progress)
  }
  const stopAvatarLoop = (): void => {
    if (avatarRafRef.current === null) return
    cancelAnimationFrame(avatarRafRef.current)
    avatarRafRef.current = null
  }
  /** 正常模式的步进循环：rAF 推进当前步、更新插值进度、镜头柔跟；走完一步处理进出建筑并保存位置，路径走完停止。 */
  const avatarFrame = (now: number): void => {
    avatarRafRef.current = null
    const runtime = avatarRuntimeRef.current
    const layout = townLayoutRef.current
    const step = runtime === null ? undefined : runtime.path[0]
    if (runtime === null || !avatarLayoutUsable(layout) || step === undefined) {
      if (runtime !== null && runtime.moving) {
        runtime.moving = false
        runtime.stepStartedAt = null
      }
      return
    }
    // 化身不在当前取景里（用户中途切到别的画面）：走完当前这一步就停——不跟随镜头、不切换导航、不进出建筑，步结束时只更新所在建筑并保存
    const visible = avatarInCurrentView(runtime)
    const before = runtime.roomId
    const advance = advanceAvatar(runtime, now, layout)
    const completed = advance.progress >= 1
    avatarStepRef.current = completed ? { progress: 1, prevCell: null } : { progress: advance.progress, prevCell: advance.prevCell }
    if (!visible) {
      if (completed) {
        runtime.path = []
        runtime.moving = false
        runtime.stepStartedAt = null
        persistAvatar({ cell: runtime.cell, roomId: runtime.roomId })
        schedulerRef.current?.request()
        return
      }
      avatarRafRef.current = requestAnimationFrame(avatarFrame)
      return
    }
    if (!completed) {
      followAvatarCamera(step.to, advance.progress)
      schedulerRef.current?.request()
      avatarRafRef.current = requestAnimationFrame(avatarFrame)
      return
    }
    // 本步走完：镜头先跟到本步终点；还要继续走时把当前镜头记为下一步的起点帧（放大后多步不会每步跳回出发时的位置）
    followAvatarCamera(step.to, 1)
    avatarStepFromRef.current = cameraRef.current
    if (advance.roomChanged) settleAvatarRoom(runtime, before)
    // 只在到达终点停下或进出建筑时保存位置，中途每一步不写
    if (advance.roomChanged || !runtime.moving) persistAvatar({ cell: runtime.cell, roomId: runtime.roomId })
    schedulerRef.current?.request()
    if (runtime.moving) avatarRafRef.current = requestAnimationFrame(avatarFrame)
  }
  const startAvatarSteps = (runtime: AvatarRuntime): void => {
    if (runtime.path.length === 0 || runtime.moving) return
    runtime.moving = true
    runtime.stepStartedAt = performance.now()
    avatarStepFromRef.current = cameraRef.current
    avatarStepRef.current = { progress: 0, prevCell: runtime.path[0]!.from }
    schedulerRef.current?.request()
    if (avatarRafRef.current === null) avatarRafRef.current = requestAnimationFrame(avatarFrame)
  }
  /** 减少动态效果 / quiet：不播格间位移与走路帧，直接置为路径终点格（朝向取最后一段，进出建筑照常处理）、保存并直接重绘一帧。 */
  const jumpAvatar = (runtime: AvatarRuntime, layout: FloorLayout, path: readonly AvatarStep[]): void => {
    const last = path[path.length - 1]!
    const before = runtime.roomId
    runtime.cell = last.to
    runtime.facing = last.direction
    runtime.roomId = avatarRoomOfCell(layout, last.to)
    settleAvatarRoom(runtime, before)
    avatarStepRef.current = { progress: 1, prevCell: null }
    persistAvatar({ cell: runtime.cell, roomId: runtime.roomId })
    schedulerRef.current?.request()
  }
  /** 画布短按（拖拽之后的 click 在捕获阶段已拦下；热区 / 叠层是画布的兄弟节点，点它们不会落到这里）：反投影到格调 planClickMove；
   *  不可走、化身不在当前取景都忽略——不移动化身、不切导航、不动镜头。 */
  const onCanvasClick = (event: MouseEvent): void => {
    if (farmViewRef.current) return // 农场画布不承接化身穿行
    const runtime = avatarRuntimeRef.current
    const layout = townLayoutRef.current
    const frame = cameraRef.current
    if (runtime === null || avatarRestoringRef.current || !avatarLayoutUsable(layout) || frame === null || !avatarInCurrentView(runtime)) return
    const rules = avatarPathRules()
    if (rules === null) return
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
    const { viewW, viewH, dpr } = measureView()
    const view = frameViewport(frame, viewW, viewH)
    const cellPx = TILE_PX * view.scale
    const target = {
      x: Math.floor((view.scrollX + (event.clientX - box.left) * dpr) / cellPx),
      y: Math.floor((view.scrollY + (event.clientY - box.top) * dpr) / cellPx)
    }
    const path = planClickMove(rules, layout, runtime, target)
    if (path === null) return
    runtime.path = path
    if (staticRef.current) {
      jumpAvatar(runtime, layout, path)
      return
    }
    startAvatarSteps(runtime)
  }
  const AVATAR_KEY_DIRECTIONS: Record<string, AvatarDirection> = { ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right' }
  /** 焦点是否落在会自己吃按键的控件或浮层里（输入框、按钮、链接、可编辑区、对话框与面板）。 */
  const avatarKeyBlocked = (target: EventTarget | null): boolean =>
    target instanceof Element &&
    target.closest('input, textarea, select, button, a, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="tab"], [role="menuitem"], .pixel-chat-dialog, .pixel-panel, .pixel-floor__overlays') !== null
  /** 农场相邻候选 → 化身提示条条目（prompt 键与动作）：收获与看出货箱各一个，Enter 走 activateHit。 */
  const farmPromptOf = (item: FarmInteractable): AvatarInteractable =>
    item.kind === 'bin'
      ? { id: 'farm-bin', cell: item.cell, prompt: 'farmBinPrompt', action: { type: 'open-farm-bin' } }
      : { id: `farm-harvest:${item.taskId}`, cell: item.cell, prompt: 'farmHarvestPrompt', action: { type: 'farm-harvest', taskId: item.taskId } }
  /** 农场化身按键（pixel-town-harvest）：方向键 / WASD 在可通行格走一格（不可通行不动），Enter 执行相邻候选（收获 / 看出货箱）；
   *  面板、私聊卡、出货箱面板开着或焦点落在控件里时不响应。 */
  const onFarmAvatarKey = (e: KeyboardEvent): boolean => {
    const facing = farmFacingForKey(e.key)
    const confirm = e.code === 'Enter' || e.code === 'NumpadEnter'
    if (facing === null && !confirm) return false
    if (panelRef.current !== 'none' || roomObjectTabRef.current !== null || farmBinOpenRef.current || farmPrivateTaskIdRef.current !== null || avatarKeyBlocked(e.target)) return false
    const geom = farmLayoutRef.current
    if (geom === null || farmCropsRef.current === null) return false
    e.preventDefault()
    if (confirm) {
      const adjacent = avatarAdjacentRef.current
      if (adjacent !== null) activateHit(adjacent.action)
      return true
    }
    if (facing === null) return false
    farmAvatarRef.current = { cell: farmStep(geom, farmAvatarRef.current.cell, facing), facing }
    schedulerRef.current?.request()
    return true
  }
  const onAvatarKey = (e: KeyboardEvent): boolean => {
    if (e.ctrlKey || e.metaKey || e.altKey) return false
    if (farmViewRef.current) return onFarmAvatarKey(e)
    const direction = AVATAR_KEY_DIRECTIONS[e.code]
    const confirm = e.code === 'Enter' || e.code === 'NumpadEnter'
    if (direction === undefined && !confirm) return false
    if (panelRef.current !== 'none' || roomObjectTabRef.current !== null || avatarKeyBlocked(e.target)) return false
    const runtime = avatarRuntimeRef.current
    const layout = townLayoutRef.current
    if (runtime === null || avatarRestoringRef.current || !avatarLayoutUsable(layout) || !avatarInCurrentView(runtime)) return false
    e.preventDefault()
    if (confirm) {
      const adjacent = avatarAdjacentRef.current
      if (adjacent !== null) activateHit(adjacent.action)
      return true
    }
    const path = planKeyboardMove(layout, runtime, direction)
    if (path === null) return true // 不可走：不动
    runtime.path = path
    if (staticRef.current) jumpAvatar(runtime, layout, path)
    else startAvatarSteps(runtime)
    return true
  }
  /** 提示条定位：按镜头帧把化身头顶上方的位置（CSS 像素）写进 DOM；元素未挂上或没有镜头帧时跳过。只读 ref，建一次。 */
  const positionAvatarPrompt = useCallback((cell: Cell | null): void => {
    const el = avatarPromptRef.current
    const frame = cameraRef.current
    if (cell === null || el === null || frame === null) return
    const { dpr } = measureView()
    el.style.left = `${(((cell.x + 0.5) * TILE_PX - frame.x) * frame.scale) / dpr}px`
    el.style.top = `${((cell.y * TILE_PX - 32 - frame.y) * frame.scale) / dpr}px`
  }, [])
  /** 提示条状态：相邻交互物变了才重渲染；位置每帧按镜头帧写进 DOM（提示条在化身头顶上方，CSS 像素）。 */
  const syncAvatarPrompt = (adjacent: AvatarInteractable | null, cell: Cell | null): void => {
    avatarAdjacentRef.current = adjacent
    avatarPromptCellRef.current = cell
    const entry = adjacent === null ? undefined : avatarStringsRef.current[adjacent.prompt]
    const label = typeof entry === 'string' ? entry : null
    if (adjacent === null || label === null) {
      setAvatarPrompt((prev) => (prev === null ? prev : null))
      return
    }
    setAvatarPrompt((prev) => (prev !== null && prev.id === adjacent.id && prev.label === label ? prev : { id: adjacent.id, label }))
    // 元素已挂上时本帧直接写；首次挂载那一帧 ref 还是 null，由下面 avatarPrompt 的 effect 在挂载后立即补写
    positionAvatarPrompt(cell)
  }
  // 提示条首次挂载（或换了一条提示）的那一帧写不进位置：挂载即按最近记录的化身格补写，不等「后续重绘」——
  // 农场视图纯 tick 推进不重绘（fix-hidden-floor-redraw），否则「收获 / 看出货箱」会先出现在未定位的位置。
  // 用 layout effect：DOM 提交后、首帧绘制前同步写 left / top，提示条不会先在未定位处闪一帧
  useLayoutEffect(() => {
    if (avatarPrompt === null) return
    positionAvatarPrompt(avatarPromptCellRef.current)
  }, [avatarPrompt, positionAvatarPrompt])
  useEffect(
    () => () => {
      avatarMountedRef.current = false
      stopAvatarLoop()
    },
    []
  )
  // 就绪与恢复：首次收到团队数据（team 不为 null）后的布局才就绪——就绪前只用当前布局的广场中心，不读取恢复、不保存、不做布局回退；
  // 就绪时读一次本机保存并按当前布局校验恢复（非法或缺失回退广场中心），之后布局变化只用当前已持有的化身重新校验，
  // 非法则回广场中心与小镇全景并保存，不重读保存记录。
  useEffect(() => {
    const layout = townLayout
    if (!avatarLayoutUsable(layout)) return
    if (!avatarReadyRef.current) {
      if (team === null) {
        avatarRuntimeRef.current = { cell: spawnAvatarCell(layout), facing: 'down', moving: false, roomId: null, path: [], stepStartedAt: null }
        return
      }
      avatarReadyRef.current = true
      const restore = (raw: unknown): void => {
        if (!avatarMountedRef.current) return // 读取返回时组件已卸载：不再碰 state 与 document
        const saved = sanitizeAvatarSaved(raw)
        const target = restoreAvatar(layout, saved)
        avatarRuntimeRef.current = { cell: target.cell, facing: 'down', moving: false, roomId: target.roomId, path: [], stepStartedAt: null }
        avatarRestoringRef.current = false
        if (target.roomId !== null) {
          // 恢复在建筑内：直接切到该建筑内部取景（不走 enterRoom，不响进门音效、不标记已读）
          const room = layout.rooms.find((box) => box.roomId === target.roomId)
          if (room !== undefined) setNav(navOpen({ ...navRef.current, floorId: sceneRef.current?.model.roomById.get(room.roomId)?.floorId ?? null }, 'room', room.roomId))
        } else if (saved !== null && (saved.cell.x !== target.cell.x || saved.cell.y !== target.cell.y || saved.roomId !== target.roomId)) {
          // 记录在当前布局下不合法而回退广场中心：保存一次新状态
          persistAvatar({ cell: target.cell, roomId: target.roomId })
        }
        schedulerRef.current?.request()
      }
      const api = window.dshPixel
      if (api?.getAvatarState === undefined) {
        restore(null)
        return
      }
      // 读取返回前运行态可能还是空团队布局的广场中心：这段时间布局再变也不做回退（否则会把广场中心当合法位置保存）
      avatarRestoringRef.current = true
      api.getAvatarState().then(
        (raw) => restore(raw),
        () => restore(null)
      )
      return
    }
    const runtime = avatarRuntimeRef.current
    if (runtime === null || runtime.moving || avatarRestoringRef.current) return
    const revalidated = restoreAvatar(layout, { cell: runtime.cell, roomId: runtime.roomId })
    if (revalidated.roomId === runtime.roomId && revalidated.cell.x === runtime.cell.x && revalidated.cell.y === runtime.cell.y) return
    runtime.cell = revalidated.cell
    runtime.roomId = revalidated.roomId
    runtime.path = []
    runtime.moving = false
    runtime.stepStartedAt = null
    if (navRef.current.level !== 'overview') setNav(initialNav())
    persistAvatar({ cell: runtime.cell, roomId: runtime.roomId })
    schedulerRef.current?.request()
  }, [townLayout, team])
  /** 悬停时要在位图缓冲里画高亮框的目标：只有房间与小人，四类对象热区不高亮。 */
  const hoverTargetOf = (hit: HitTarget): Highlight | null => (hit.kind === 'room' || hit.kind === 'bot' ? { kind: hit.kind, id: hit.id } : null)
  /** 热区的可读名称：房间与 Bot 复用总览、成员列表的叫法（缺名用通用名称，绝不回退到原始 id），四类对象用各自的双语名称。 */
  const hitLabel = (hit: HitTarget): string => {
    if (hit.kind === 'room') {
      const name = roomFacts.names.get(hit.id)
      return s.roomEntry(name === undefined || name === '' ? s.roomFallback : name, roomFacts.counts.get(hit.id) ?? 0)
    }
    if (hit.kind === 'bot') {
      const name = botNames.get(hit.id) ?? sessionNames.get(hit.id)
      return s.botEntry(name === undefined || name === '' ? s.chatFallback : name)
    }
    if (hit.kind === 'whiteboard') return s.hitWhiteboard
    if (hit.kind === 'sticky-wall') return s.hitStickyWall
    if (hit.kind === 'goal-bar') return s.hitGoalBar
    if (hit.kind === 'bulletin-board') return s.bulletinBoardLabel(needsYou.total)
    if (hit.kind === 'calendar-board') return s.calendarBoardLabel
    if (hit.kind === 'project-board') return s.projectBoardLabel
    if (hit.kind === 'mailbox') return s.mailboxLabel
    if (hit.kind === 'farm-sign') return s.farmSignLabel
    if (hit.kind === 'farm-crop') {
      const anchor = farmAnchorMap.get(hit.id)
      if (anchor === undefined) return s.roomFallback
      // 私聊菜园的作物与它在列表里的行同一名称（状态 + 标题）；群垄上的作物是形态 + 目标
      return anchor.roomId === null
        ? s.farmCropAria(s.farmGardenLabel, farmStatusLabel(anchor.crop.status), farmGoalText(anchor))
        : s.farmCropAria(farmRoomName(anchor.roomId), farmCropFormLabel(anchor.crop), farmGoalText(anchor))
    }
    if (hit.kind === 'farm-harvest') {
      // 收获子热区（pixel-town-harvest）：与列表里的收获按钮同一可读名称（群名 / 菜园名 + 作物种类）
      const anchor = farmAnchorMap.get(hit.id.replace(/^harvest\//, ''))
      if (anchor === undefined) return s.roomFallback
      return s.farmHarvestAria(anchor.roomId === null ? s.farmGardenLabel : farmRoomName(anchor.roomId), s.farmSpecies[anchor.crop.species])
    }
    if (hit.kind === 'farm-bin') return s.farmBinButton
    return s.hitNameplate
  }

  /** 群的可读名称（农场列表、群名标签与作物可读名称共用）：缺失或空串用双语通用占位，不显示原始 id；私聊菜园用自己的名称。 */
  const farmRoomName = (roomId: string | null): string => {
    if (roomId === null) return s.farmGardenLabel
    const name = roomFacts.names.get(roomId)
    return name === undefined || name === '' ? s.roomFallback : name
  }
  /** 作物形态的可读名称：labelKey 经 I18n（farmCrop* 11 键之一）。 */
  const farmCropFormLabel = (crop: FarmCrop): string => farmFormLabel(s, crop.labelKey, s.roomFallback)
  /** 作物行显示的目标文本（数据，原样显示）：群任务取 goal，缺失回退任务 id；私聊任务取 title，缺失用占位。 */
  const farmGoalText = (anchor: FarmCropAnchor): string => {
    if (anchor.roomId === null) return findFarmPrivateTask(team, anchor.crop.id)?.title ?? s.farmPrivateUntitled
    return farmGoalOf(anchor.roomId, anchor.crop.id)
  }
  /** 群任务的目标文本（数据，原样显示）：缺失回退任务 id。 */
  const farmGoalOf = (roomId: string, taskId: string): string => farmGoals.get(`${roomId}\u0000${taskId}`) || taskId
  /** 任务状态的可读名称：复用房间对象面板的双语状态表。 */
  const farmStatusLabel = (status: string): string => ROOM_OBJECTS_STRINGS[lang].taskStatus[status] ?? status
  /** 农场列表的行：垄（buildFarmLayout）与该群的作物（orderedFarmPlots）按同一顺序对位。 */
  const farmRows: readonly { row: FarmPlotRow; plot: FarmPlot | null }[] =
    farmLayout === null ? [] : farmLayout.plots.map((row, index) => ({ row, plot: farmPlots[index] ?? null }))
  /** 私聊菜园的作物行。 */
  const farmGarden = farmAnchors.filter((anchor) => anchor.roomId === null)
  /** 空农场：没有任何作物、果树与私聊任务——显示「Bot 接到任务后这里会长出作物」。 */
  const farmEmpty = farmCrops !== null && farmCrops.garden.length === 0 && farmCrops.plots.every((plot) => plot.crops.length === 0 && plot.tree === null)
  /** 收获视图的集合（pixel-town-harvest）：隐藏的作物不出现在列表里；可收获的作物多一个收获按钮与「可收获」文字。 */
  const EMPTY_ID_SET: ReadonlySet<string> = new Set()
  const farmHiddenIds = farmHarvest?.hidden ?? EMPTY_ID_SET
  const farmHarvestableIds = farmHarvest?.harvestable ?? EMPTY_ID_SET
  const farmCropVisible = (taskId: string): boolean => !farmHiddenIds.has(taskId)
  const farmCropHarvestable = (taskId: string): boolean => farmHarvestableIds.has(taskId)
  /** 农场格 → 舞台 CSS 像素（与垄头标签同一投影）：收获动画 / 出货箱提示的落点。 */
  const farmCellStage = (gx: number, gy: number): { left: string; top: string } | undefined => {
    const frame = cameraRef.current
    if (frame === null) return undefined
    const k = frame.scale / (window.devicePixelRatio || 1)
    return { left: `${((gx + 0.5) * TILE_PX - frame.x) * k}px`, top: `${((gy + 0.5) * TILE_PX - frame.y) * k}px` }
  }
  /** 群任务面板所在的房间条目（团队数据原样，面板自己解码）。 */
  const farmRoomRaw =
    farmPanelRoomId === null ? undefined : (team?.rooms as { id: string }[] | undefined)?.find((room) => room.id === farmPanelRoomId)
  /** 只读私聊任务卡的数据：只取 bots[].tasks[] 里不带 roomId 且 id 匹配的条目。 */
  const farmPrivate = farmPrivateTaskId === null ? null : findFarmPrivateTask(team, farmPrivateTaskId)
  /** 卡片对应的菜园作物（归一化状态取自作物模型）。 */
  const farmPrivateCrop = farmPrivateTaskId === null ? undefined : farmGarden.find((anchor) => anchor.crop.id === farmPrivateTaskId)?.crop

  // ── 聊天对话框的动作与焦点（electron-office-fullscreen-scene，规格 focus-and-a11y）──
  /** 写回偏好并返回同一份：内存里的表与 localStorage 始终一致（存储不可用时只在本次会话生效）。 */
  const updateDialogPrefs = (next: ChatDialogPrefs): ChatDialogPrefs => {
    writeChatDialogPrefs(next)
    return next
  }
  const setDialogCollapsed = (collapsed: boolean): void => {
    const target = dialogTargetRef.current
    if (target === null) return
    setDialogPrefs((prev) => updateDialogPrefs(withChatDialogCollapsed(prev, target.id, collapsed)))
  }
  const toggleDialog = (): void => setDialogCollapsed(!dialogCollapsedRef.current)
  /** 展开后的焦点落点：消息区容器（chat-list，tabIndex=-1）。 */
  const focusMessageArea = (): void => {
    dialogFrameRef.current?.querySelector<HTMLElement>('[data-testid="chat-list"]')?.focus()
  }
  /** 焦点回落的兜底：对话框收起按钮 → 消息区 → 贴边把手（收起时前两者不可见）。都不存在时不动。 */
  const focusDialogFallback = (): void => {
    const toggle = dialogToggleRef.current
    if (toggle !== null && toggle.closest('[hidden]') === null) {
      toggle.focus()
      return
    }
    const list = dialogFrameRef.current?.querySelector<HTMLElement>('[data-testid="chat-list"]') ?? null
    if (list !== null && list.closest('[hidden]') === null) {
      list.focus()
      return
    }
    dialogHandleRef.current?.focus()
  }
  /** 关闭浮层后回到触发元素：已卸载、禁用或不可见（例如在收起的对话框里）则回对话框按钮或消息区。 */
  const restoreFocus = (trigger: HTMLElement | null): void => {
    if (trigger !== null && trigger.isConnected && !trigger.hasAttribute('disabled') && trigger.closest('[hidden]') === null) {
      trigger.focus()
      return
    }
    focusDialogFallback()
  }
  // 对话框标题与头像的数据：群聊显示建筑名与成员数、头像取 state.rooms[].avatar；Bot 私聊显示 Bot 名、头像取 state.bots[].avatar。
  // 头像只进对话框 DOM，不写场景只读字段、不进场景绘制。
  const dialogMemberCount = hasRoom && nav.roomId !== null ? (roomFacts.counts.get(nav.roomId) ?? 0) : 0
  const dialogTitle = hasRoom ? `${roomCrumb} · ${s.members(dialogMemberCount)}` : roomCrumb
  const dialogAvatarRaw: unknown = hasBot && currentBot ? (currentBot as { avatar?: unknown }).avatar : hasRoom && currentRoom ? (currentRoom as { avatar?: unknown }).avatar : null
  const dialogAppearance = hasBot && currentBot ? (scene.appearanceOf(currentBot.id) ?? null) : null
  // 对话框收起 / 展开：下一帧重绘回调看到含展开状态的相机目标 key 即重新取景
  useEffect(() => {
    schedulerRef.current?.request()
  }, [dialogCollapsed])
  // 收起 / 展开后的焦点：收起移到贴边把手，展开落到消息区；切换目标带来的状态变化不抢焦点
  useEffect(() => {
    const targetId = dialogTarget?.id ?? null
    const prev = prevDialogRef.current
    prevDialogRef.current = { collapsed: dialogCollapsed, targetId }
    if (prev === null || prev.targetId !== targetId || prev.collapsed === dialogCollapsed) return
    if (dialogCollapsed) dialogHandleRef.current?.focus()
    else focusMessageArea()
  }, [dialogCollapsed, dialogTarget?.id])
  // 房间对象浮层：打开时记下触发元素并聚焦首个可聚焦元素；关闭后回到触发元素（点小人热区导致的关闭除外，焦点交给待处理卡）
  useEffect(() => {
    const prev = prevObjectsTabRef.current
    prevObjectsTabRef.current = roomObjectTab
    if (roomObjectTab !== null) {
      if (prev !== null) return // 面板开着切页签：焦点留在用户点的那一页
      objectsTriggerRef.current = objectsTriggerOverrideRef.current ?? (document.activeElement as HTMLElement | null)
      objectsTriggerOverrideRef.current = undefined
      // 农场里带聚焦任务打开群任务面板（pixel-town-farm-map）：焦点由 RoomObjectsPanel 落到那一行，这里不再抢到首个控件
      if (!(farmViewRef.current && farmFocusTaskIdRef.current !== null)) objectsPanelRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus()
      return
    }
    if (prev === null) return
    const trigger = objectsTriggerRef.current
    objectsTriggerRef.current = null
    if (skipObjectsRestoreRef.current) {
      skipObjectsRestoreRef.current = false
      return
    }
    restoreFocus(trigger)
  }, [roomObjectTab])
  // 搜索 / 需要你 / 离线 / 管理 / 设置浮层：关闭后回到打开它的触发元素
  useEffect(() => {
    const prev = prevPanelRef.current
    prevPanelRef.current = panel
    if (panel !== 'none') {
      if (prev === 'none') {
        panelTriggerRef.current = document.activeElement as HTMLElement | null
        // 搜索 / 需要你 / 离线浮层（.pixel-panel）自己不管焦点：打开时焦点进入首个可聚焦元素（管理 / 设置面板各有自己的焦点处理）
        const overlay = shellRef.current?.querySelector<HTMLElement>('.pixel-panel') ?? null
        overlay?.querySelector<HTMLElement>(FOCUSABLE)?.focus()
      }
      return
    }
    if (prev === 'none') return
    const trigger = panelTriggerRef.current
    panelTriggerRef.current = null
    restoreFocus(trigger)
  }, [panel])

  return (
    <div class="pixel-shell" ref={shellRef} onClick={onShellClick} onPointerOver={onShellPointerOver} onPointerMove={onShellPointerMove}>
      <header class="pixel-shell__bar">
        <nav class="pixel-shell__crumbs" aria-label={s.breadcrumb}>
          <button
            type="button"
            class="pixel-shell__crumb"
            aria-current={nav.level === 'overview' && !farmView ? 'page' : undefined}
            onClick={() => {
              // 农场视图里面包屑「小镇」可点回全景（pixel-town-farm-map）：先离开农场，再回整镇取景
              if (farmViewRef.current) exitFarm()
              setNav(initialNav())
            }}
            data-testid="crumb-overview"
          >
            {s.townCrumb}
          </button>
          {/* 两级导航：建筑内部显示「小镇 › 建筑名」；农场视图显示「小镇 › 农场」（pixel-town-farm-map），分隔符是独立的视觉元素，对读屏隐藏 */}
          {(nav.level === 'room' || farmView) && (
            <span class="pixel-shell__crumb-sep" aria-hidden="true" data-testid="crumb-sep">
              {s.crumbSeparator}
            </span>
          )}
          {nav.level === 'room' && !farmView && (
            <span class="pixel-shell__crumb" aria-current="page" data-testid="crumb-room">
              {roomCrumb}
            </span>
          )}
          {farmView && (
            <span class="pixel-shell__crumb" aria-current="page" data-testid="crumb-farm">
              {s.farmCrumb}
            </span>
          )}
          {offlineShown && (
            // 离线提示同时在状态条与面包屑出现；像素场景内不画水印
            <span class="pixel-shell__crumb pixel-shell__crumb--offline" data-testid="crumb-offline">
              {s.offline}
            </span>
          )}
        </nav>
        <div class="pixel-shell__actions">
          {unread.total > 0 && (
            <span class="pixel-shell__unread" data-testid="unread-total">
              {s.unread(unread.total)}
            </span>
          )}
          {offlineShown && (
            <span class="pixel-shell__offline" data-testid="shell-offline-badge">
              {s.offline}
            </span>
          )}
          {statusLite !== null && snapshot !== undefined && <StatusLamp snapshot={snapshot} lang={lang} onAction={onStatusLampAction} />}
          <button
            type="button"
            class="pixel-icon-btn"
            data-testid="sound-mute-btn"
            aria-pressed={soundMuted}
            aria-label={soundMuted ? APPROVAL_STRINGS[lang].unmuteSound : APPROVAL_STRINGS[lang].muteSound}
            style={ICON_BUTTON_STYLE}
            onClick={() => {
              const next = !soundMuted
              setSoundMuted(next)
              soundRef.current.setMuted(next)
              // 与设置页双向一致（规格 pixel-office-sound-mute：顶栏按钮与设置页静音状态同步）：写同一份本机偏好（静音 + 当前音量），
              // 写成后派发事件，让正开着的设置面板立刻重读；存不了则不派发——外壳自己也监听这个事件，存储没变时重读会把本次静音回滚。
              if (!writeLocalSoundPrefs({ muted: next, volume: soundVolume })) return
              window.dispatchEvent(new Event('dsh-pixel-sound'))
            }}
          >
            <PixelIcon name="sound" />
          </button>
          <button
            type="button"
            class="pixel-icon-btn"
            onClick={() => setPanel('manage-bots')}
            data-testid="open-manage-bots"
            aria-label={MANAGE_STRINGS[lang].openManageBots}
            title={shortcutFor(platform, 'shift+b')}
            style={ICON_BUTTON_STYLE}
          >
            <PixelIcon name="bots" />
          </button>
          <button
            type="button"
            class="pixel-icon-btn"
            onClick={() => setPanel('manage-agents')}
            data-testid="open-manage-agents"
            aria-label={MANAGE_STRINGS[lang].openManageAgents}
            title={shortcutFor(platform, 'shift+a')}
            style={ICON_BUTTON_STYLE}
          >
            <PixelIcon name="agents" />
          </button>
          <button
            type="button"
            class="pixel-icon-btn"
            onClick={() => setPanel('manage-memory')}
            data-testid="open-manage-memory"
            aria-label={TOOLS_STRINGS[lang].openMemory}
            title={shortcutFor(platform, 'shift+m')}
            style={ICON_BUTTON_STYLE}
          >
            <PixelIcon name="memory" />
          </button>
          {hasBrowserField && (
            <button
              type="button"
              class="pixel-icon-btn"
              onClick={() => setPanel('manage-browser')}
              data-testid="open-manage-browser"
              aria-label={TOOLS_STRINGS[lang].openBrowser}
              title={shortcutFor(platform, 'shift+j')}
              style={ICON_BUTTON_STYLE}
            >
              <PixelIcon name="browser" />
            </button>
          )}
          <button
            type="button"
            class="pixel-icon-btn"
            onClick={() => {
              setSettingsTab('models')
              setSettingsIntSection(undefined)
              setSettingsScheduleId(null)
              setPanel('settings')
            }}
            data-testid="open-settings"
            aria-label={SETTINGS_STRINGS[lang].openSettings}
            title={shortcutFor(platform, 'shift+s')}
            style={ICON_BUTTON_STYLE}
          >
            <PixelIcon name="settings" />
          </button>
          <button
            type="button"
            class="pixel-icon-btn"
            onClick={() => setPanel('offline')}
            data-testid="open-offline"
            aria-label={s.offlinePanelTitle}
            title={s.offlinePanelTitle}
            style={ICON_BUTTON_STYLE}
          >
            <PixelIcon name="offline" />
          </button>
          {dialogTarget !== null && (
            // 对话气泡按钮（electron-office-fullscreen-scene）：room 级显示，与对话框收起按钮是同一动作；可读名称与快捷键提示
            <button
              type="button"
              class="pixel-icon-btn"
              onClick={toggleDialog}
              data-testid="chat-dialog-top-toggle"
              aria-expanded={!dialogCollapsed}
              aria-label={s.chatDialogToggle}
              title={s.chatDialogShortcutHint}
              style={ICON_BUTTON_STYLE}
            >
              <PixelIcon name="dialog" />
            </button>
          )}
          <button
            type="button"
            class="pixel-icon-btn"
            onClick={() => setPanel('search')}
            data-testid="open-search"
            aria-label={s.searchTitle}
            title={s.shortcutSearch}
            style={ICON_BUTTON_STYLE}
          >
            <PixelIcon name="search" />
          </button>
          <button
            type="button"
            class="pixel-icon-btn"
            onClick={() => setPanel('needsyou')}
            data-testid="open-needsyou"
            aria-label={s.needsYouButton(needsYou.total)}
            title={s.shortcutNeedsYou}
            style={ICON_BUTTON_STYLE}
          >
            <PixelIcon name="needsyou" />
            {needsYou.total > 0 && (
              <span class="pixel-icon-btn__badge" aria-hidden="true">
                {needsYou.total}
              </span>
            )}
          </button>
        </div>
      </header>

      {statusLite !== null && statusLite.versionHint !== null && (
        <div class="pixel-shell__version-hint" role="note" data-testid="version-hint">
          {statusLite.versionHint}
        </div>
      )}
      {statusLite !== null && statusLite.legacy !== null && (
        <div class="pixel-shell__legacy-hint" role="note" data-testid="legacy-hint">
          {statusLite.legacy}
        </div>
      )}

      {notices.length > 0 && (
        <div class="pixel-shell__banners" role="status" aria-live="polite" data-testid="notice-banners">
          {notices.map((n) => (
            <button
              type="button"
              class="pixel-shell__banner"
              key={`${n.seq}-${n.botId}`}
              data-testid="notice-banner"
              onClick={() => {
                const roomId = n.roomId
                const floor = roomId === undefined ? null : ((team?.rooms as { id: string; sectionId?: string }[] | undefined)?.find((r) => r.id === roomId)?.sectionId ?? null)
                openChatTarget(roomId ?? n.botId, floor)
                setPanel('none')
              }}
            >
              <span class="pixel-shell__banner-kind">{s.noticeKind[n.kind] ?? n.kind}</span>
              <span class="pixel-shell__banner-name">{n.title ?? n.name}</span>
              <span class="pixel-shell__banner-text">{n.text}</span>
              <span class="pixel-shell__banner-jump">{s.bannerJump}</span>
            </button>
          ))}
        </div>
      )}

      {/* 同一个 <main> 与同一个常驻画布：小镇全景（class pixel-overview / data-testid overview，画布 town-canvas）与建筑内部
          （class pixel-floor / data-testid floor-view / data-level room，画布 floor-canvas）之间只换属性与侧栏，不卸载画布，镜头 ref 不丢 */}
      {/* 农场视图（pixel-town-farm-map）：同一个常驻画布改画农场、热区换成作物热区、侧栏换成农场列表；小镇招牌、总览列表与房间面板都不渲染 */}
      <main class={farmView ? 'pixel-farm' : nav.level === 'overview' ? 'pixel-overview' : 'pixel-floor'} data-testid={farmView ? 'farm-view' : nav.level === 'overview' ? 'overview' : 'floor-view'} data-level={farmView ? 'farm' : nav.level}>
          <div class="pixel-floor__stage" ref={stageRef}>
            <canvas
              ref={canvasCallback}
              class="pixel-floor__canvas"
              role="img"
              aria-label={farmView ? s.farmViewLabel : townVisible ? s.townViewLabel : s.roomViewLabel(roomCrumb)}
              data-testid={farmView ? 'farm-canvas' : nav.level === 'overview' ? 'town-canvas' : 'floor-canvas'}
              style={{ touchAction: 'none' }}
              onClick={onCanvasClick}
            />
            {/* 玩家化身的交互提示（electron-office-player-avatar）：站在村民旁边时显示「对话」，Enter 确认；不接收指针事件、不进 Tab 顺序，
                位置由重绘回调按镜头帧写入（拖拽后的 click 在捕获阶段已被拦下，不会触发化身穿行） */}
            {avatarPrompt !== null && (
              <div class="pixel-avatar-prompt" data-testid="avatar-prompt" ref={avatarPromptRef} aria-hidden="true">
                {avatarPrompt.label}
              </div>
            )}
            {/* 建筑内部场景内的只读信息面板文字（electron-office-inworld-info）：面板图形画在位图缓冲里，这里只有文字，排在热区与气泡之下；
                位置由重绘回调每帧写 left / top / width / height。不接收指针事件，不进 Tab 顺序；任务、待办、目标与工具文本是数据，只进 DOM 文本与可读名称 */}
            <div class="pixel-inworld" ref={inworldRef} data-testid="inworld-layer">
              {inworldList.map((panel) => (
                <InworldPanelView key={panel.id} panel={panel} strings={INWORLD_STRINGS[lang]} taskStatus={ROOM_OBJECTS_STRINGS[lang].taskStatus} />
              ))}
            </div>
            {/* 场景可点热区：透明原生按钮叠在画布上方，位置由重绘回调按镜头帧写入；悬停房间或小人时在位图缓冲里画高亮框 */}
            <div class="pixel-floor__hits" ref={hitsRef}>
              {hitList.map((hit) => (
                <button
                  key={hitTargetKey(hit)}
                  type="button"
                  class="pixel-hit-target"
                  data-testid={hit.kind === 'farm-crop' ? 'farm-crop-hit' : hit.kind === 'farm-harvest' ? 'farm-harvest-hit' : hit.kind === 'farm-bin' ? 'farm-bin-hit' : 'scene-hit-target'}
                  data-hit-kind={hit.kind}
                  data-target-id={hit.id}
                  data-task-id={hit.kind === 'farm-crop' ? farmAnchorMap.get(hit.id)?.crop.id : undefined}
                  data-room-id={hit.kind === 'farm-crop' ? (farmAnchorMap.get(hit.id)?.roomId ?? '') : undefined}
                  data-form={hit.kind === 'farm-crop' ? farmAnchorMap.get(hit.id)?.crop.form : undefined}
                  data-status={hit.kind === 'farm-crop' ? farmAnchorMap.get(hit.id)?.crop.status : undefined}
                  data-species={hit.kind === 'farm-crop' ? farmAnchorMap.get(hit.id)?.crop.species : undefined}
                  aria-label={hitLabel(hit)}
                  onClick={(e) => activateHit(hit.action, e.currentTarget as HTMLElement)}
                  onPointerEnter={hoverTargetOf(hit) === null ? undefined : () => setHover(hoverTargetOf(hit))}
                  onPointerLeave={() => setHover(null)}
                />
              ))}
            </div>
            {/* 建筑招牌（pixel-town-map）：每栋建筑一块，显示群名与成员数；只作视觉呈现，不接收指针事件、不进 Tab 顺序，读屏信息由下方 DOM 列表承载 */}
            {nav.level === 'overview' && !farmView && (
              <div class="pixel-town-signs" ref={signsRef} aria-hidden="true" data-testid="town-signs">
                {town.blocks.flatMap((block) => block.buildings).map((building) => (
                  <div key={building.roomId} class="pixel-town-sign" data-testid="town-sign" data-room-id={building.roomId}>
                    <span class="pixel-town-sign__name">{building.name ?? s.roomFallback}</span>
                    <span class="pixel-town-sign__count">{s.members(building.memberCount)}</span>
                  </div>
                ))}
              </div>
            )}
            {/* 垄头群名标签（pixel-town-farm-map）：每条垄一块，盖在垄头木牌那一格上显示群名（缺名用双语占位，不显示原始 id）；
                随镜头对齐、与画布同坐标投影，只作视觉呈现，不接收指针事件、不进 Tab 顺序，读屏信息由农场 DOM 列表承载 */}
            {farmView && (
              <div class="pixel-farm__signs" ref={farmSignsRef} aria-hidden="true" data-testid="farm-signs">
                {farmLayout?.plots.map((row) => (
                  <div key={row.roomId} class="pixel-farm__sign" data-testid="farm-plot-sign" data-room-id={row.roomId}>
                    {farmRoomName(row.roomId)}
                  </div>
                ))}
              </div>
            )}
            {/* 收获动画与出货箱新增物提示（pixel-town-harvest，正常动态效果）：aria-hidden、不接收指针事件、不进 Tab；
                落点按镜头帧在渲染时算一次（收获后镜头不动），约 450ms 后由组件移除；减少动态效果 / quiet 不渲染 */}
            {farmView && farmEffects.length > 0 && (
              <div class="pixel-farm__effects" aria-hidden="true" data-testid="farm-effects">
                {farmEffects.map((fx) => {
                  const pos = farmCellStage(fx.x, fx.y)
                  return (
                    <div
                      key={fx.seq}
                      class={fx.kind === 'harvest' ? 'pixel-farm-harvest-effect' : 'pixel-farm-bin-cue'}
                      data-testid={fx.kind === 'harvest' ? 'farm-harvest-effect' : 'farm-bin-cue'}
                      style={pos}
                    >
                      {fx.kind === 'harvest' ? s.farmHarvestEffect : s.farmBinCue}
                    </div>
                  )
                })}
              </div>
            )}
            {/* 房间内部的名字标签与说话气泡（electron-office-speech-bubbles）：DOM 叠层，每帧由重绘回调按镜头帧写 left / top / maxWidth；
                平移与跳动由 CSS 按 data-side 完成（不写内联 transform）。不接收指针事件，不进 Tab 顺序；气泡文本是数据，只进 DOM 文本与可读名称 */}
            {/* 小镇发展烟花（pixel-town-development）：首次解锁项目时的小镇全景像素方块覆盖层，排在气泡叠层之前；aria-hidden、不接收指针事件、
                无焦点元素，约 1.2 秒后由组件移除；减少动态效果 / quiet 或不在小镇全景时不渲染 */}
            {!farmView && townVisible && fireworks !== null && (
              <div class="pixel-fireworks" data-testid="town-fireworks" data-project-ids={fireworks.ids.join(',')} aria-hidden="true">
                {FIREWORK_SPARKS.map((spark, index) => (
                  <i key={`${fireworks.seq}-${index}`} style={`left:${spark.left}%;top:${spark.top}%;--fw-dx:${spark.dx}px;--fw-dy:${spark.dy}px`} />
                ))}
              </div>
            )}
            <div class="pixel-floor__overlays" ref={overlaysRef} data-motion={staticFrames ? 'static' : 'normal'} data-testid="floor-overlays">
              {overlayList.map((overlay) =>
                overlay.kind === 'bubble' ? (
                  <div
                    key={bubbleKey(overlay)}
                    class="pixel-speech-bubble"
                    role="note"
                    data-testid="speech-bubble"
                    data-bot-id={overlay.botId}
                    data-overlay-kind="bubble"
                    data-text-source={overlay.textSource}
                    data-side={overlay.placement ?? 'above'}
                    aria-label={s.speechBubbleAria(overlay.name, overlay.text)}
                  >
                    {overlay.text}
                  </div>
                ) : (
                  <div
                    key={bubbleKey(overlay)}
                    class="pixel-name-tag"
                    role="note"
                    data-testid="name-tag"
                    data-bot-id={overlay.botId}
                    data-overlay-kind="name-tag"
                    aria-label={s.botEntry(overlay.name)}
                  >
                    {overlay.name}
                  </div>
                )
              )}
            </div>
          </div>
          {!farmView && nav.level === 'overview' && (
            <section class="pixel-overview__list" data-testid="block-list">
              <h1>{s.overviewTitle}</h1>
              {/* 农场入口（pixel-town-farm-map）：小镇全景列表始终提供，与东侧主路行最东格的路牌热区是同一动作 */}
              <div class="pixel-overview__farm">
                <button type="button" class="pixel-farm-entry" data-testid="open-farm" onClick={enterFarm}>
                  {s.farmEntry}
                </button>
              </div>
              {/* 街区跳转：整镇 / 广场 / 各街区；选中只移镜头，仍在小镇全景内 */}
              <div class="pixel-overview__jump">
                <select
                  data-testid="block-jump"
                  aria-label={s.blockJump}
                  value={nav.blockId ?? ''}
                  onChange={(e) => {
                    const value = (e.currentTarget as HTMLSelectElement).value
                    setNav(jumpToBlock(navRef.current, value === '' ? null : value))
                  }}
                >
                  <option value="">{s.townWhole}</option>
                  <option value="plaza">{s.plazaLabel}</option>
                  {town.blocks
                    .filter((block) => block.buildings.length > 0)
                    .map((block) => (
                      <option key={block.blockId} value={block.blockId}>
                        {s.blockEntry(block.name ?? s.blockFallback, block.buildings.length)}
                      </option>
                    ))}
                </select>
              </div>
              {/* DOM 街区与建筑列表（keyboard-scene-traversal-exemption 的等价入口）：唯一数据源是 town.ts 的视图模型；
                  没有建筑的分组不单列；列表区自身纵向滚动，始终留在窗口内 */}
              <div class="pixel-overview__blocks">
                {town.blocks
                  .filter((block) => block.buildings.length > 0)
                  .map((block) => {
                    const blockName = block.name ?? s.blockFallback
                    const scrolls = blockScrolls(block.buildings.length)
                    return (
                      <section class="pixel-overview__floor" key={block.blockId} data-floor={block.blockId} data-scrolls={scrolls ? 'true' : 'false'}>
                        <h2>{blockName}</h2>
                        <ul class="pixel-overview__rooms" aria-label={s.blockListLabel(blockName)} data-scrolls={scrolls ? 'true' : 'false'}>
                          {block.buildings.map((building) => {
                            const name = building.name ?? s.roomFallback
                            return (
                              <li key={building.roomId}>
                                <button
                                  type="button"
                                  class="pixel-overview__cell"
                                  data-pending={building.pending ? 'true' : 'false'}
                                  data-working={building.working ? 'true' : 'false'}
                                  aria-label={s.joinLabels([s.roomEntry(name, building.memberCount), building.working ? s.workingBadge : '', building.pending ? s.pendingBadge : ''])}
                                  onClick={() => enterRoom(building.roomId, building.floorId)}
                                  data-testid="room-cell"
                                >
                                  <span class="pixel-overview__cell-name">{name}</span>
                                  <span class="pixel-overview__cell-members">{s.members(building.memberCount)}</span>
                                  {building.working && <span class="pixel-overview__work">{s.workingBadge}</span>}
                                  {building.pending && (
                                    <span class="pixel-overview__badge" role="img" aria-label={s.pendingBadge}>
                                      {s.pendingBadge}
                                    </span>
                                  )}
                                </button>
                              </li>
                            )
                          })}
                        </ul>
                      </section>
                    )
                  })}
              </div>
            </section>
          )}
          {farmView && (
            <>
              {/* 农场列表（pixel-town-farm-map）：按 orderedFarmPlots 每群一垄。可见文字只有群名、形态、状态与任务目标数据——
                  农场画布与农场自身 DOM 不显示任务计数、完成率 / 百分比、数量或产出等数值指标（目标等数据文本按原样显示） */}
              <section class="pixel-farm__list" data-testid="farm-crop-list" aria-label={s.farmCropListLabel}>
                <h1>{s.farmViewLabel}</h1>
                {/* 出货箱（pixel-town-harvest）：DOM 入口，与画布 farm-bin 热区、化身相邻 Enter 打开同一面板 */}
                <button type="button" class="pixel-farm__bin-button" data-testid="farm-bin-button" onClick={(e) => openFarmBin(e.currentTarget as HTMLElement)}>
                  {s.farmBinButton}
                </button>
                {farmEmpty ? (
                  <p class="pixel-farm__empty" data-testid="farm-empty">
                    {s.farmEmpty}
                  </p>
                ) : (
                  <ul class="pixel-farm__plots">
                    {farmRows.map(({ row, plot }) => {
                      const name = farmRoomName(row.roomId)
                      return (
                        <li key={row.roomId} class="pixel-farm__plot" data-testid="farm-plot" data-room-id={row.roomId}>
                          <h2>
                            {s.farmPlotLabel(name)}
                            {plot?.tree != null ? ` · ${s.farmTreeLabel(name, farmFormLabel(s, plot.tree.labelKey, s.roomFallback))}` : ''}
                          </h2>
                          <ul class="pixel-farm__crops">
                            {/* 【适配理由：pixel-town-harvest 隐藏已收获 / 自动入箱的作物，可收获的作物旁多一个独立的收获按钮（按钮不能嵌套，所以一行两个按钮）】 */}
                            {(plot?.crops ?? []).filter((crop) => farmCropVisible(crop.id)).map((crop) => {
                              const harvestable = farmCropHarvestable(crop.id)
                              return (
                                <li key={crop.id} class="pixel-farm__crop-row">
                                  <button
                                    type="button"
                                    class="pixel-farm__crop"
                                    data-testid="farm-crop-item"
                                    data-task-id={crop.id}
                                    data-room-id={row.roomId}
                                    data-form={crop.form}
                                    data-status={crop.status}
                                    data-species={crop.species}
                                    data-harvestable={harvestable ? 'true' : 'false'}
                                    aria-label={s.farmCropAria(name, farmCropFormLabel(crop), farmGoalOf(row.roomId, crop.id))}
                                    onClick={(e) => openFarmBoard(row.roomId, crop.id, e.currentTarget as HTMLElement)}
                                  >
                                    <span class="pixel-farm__crop-name">{name}</span>
                                    <span class="pixel-farm__crop-form">{farmCropFormLabel(crop)}</span>
                                    <span class="pixel-farm__crop-status">{farmStatusLabel(crop.status)}</span>
                                    {harvestable && <span class="pixel-farm__crop-harvestable">{s.farmHarvestable}</span>}
                                    <span class="pixel-farm__crop-goal">{farmGoalOf(row.roomId, crop.id)}</span>
                                  </button>
                                  {harvestable && (
                                    <button
                                      type="button"
                                      class="pixel-farm__harvest"
                                      data-testid="farm-harvest-btn"
                                      data-task-id={crop.id}
                                      aria-label={s.farmHarvestAria(name, s.farmSpecies[crop.species])}
                                      onClick={() => doFarmHarvest(crop.id)}
                                    >
                                      {s.farmHarvestable}
                                    </button>
                                  )}
                                </li>
                              )
                            })}
                          </ul>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </section>
              {/* 私聊菜园：全团队的私聊任务一行一株（标题是数据、状态经 I18n）；点行打开只读私聊任务卡 */}
              <section class="pixel-farm__garden" data-testid="farm-garden" aria-label={s.farmGardenLabel}>
                <h2>{s.farmGardenLabel}</h2>
                {farmGarden.length > 0 && (
                  <ul class="pixel-farm__crops">
                    {farmGarden
                      .filter((anchor) => farmCropVisible(anchor.crop.id))
                      .map((anchor) => {
                        const harvestable = farmCropHarvestable(anchor.crop.id)
                        return (
                          <li key={anchor.id} class="pixel-farm__crop-row">
                            <button
                              type="button"
                              class="pixel-farm__crop"
                              data-testid="farm-garden-item"
                              data-task-id={anchor.crop.id}
                              data-status={anchor.crop.status}
                              data-harvestable={harvestable ? 'true' : 'false'}
                              aria-label={s.farmCropAria(s.farmGardenLabel, farmStatusLabel(anchor.crop.status), farmGoalText(anchor))}
                              onClick={(e) => openFarmPrivateCard(anchor.crop.id, e.currentTarget as HTMLElement)}
                            >
                              <span class="pixel-farm__crop-name">{farmGoalText(anchor)}</span>
                              <span class="pixel-farm__crop-status">{farmStatusLabel(anchor.crop.status)}</span>
                              {harvestable && <span class="pixel-farm__crop-harvestable">{s.farmHarvestable}</span>}
                            </button>
                            {harvestable && (
                              <button
                                type="button"
                                class="pixel-farm__harvest"
                                data-testid="farm-harvest-btn"
                                data-task-id={anchor.crop.id}
                                aria-label={s.farmHarvestAria(s.farmGardenLabel, s.farmSpecies[anchor.crop.species])}
                                onClick={() => doFarmHarvest(anchor.crop.id)}
                              >
                                {s.farmHarvestable}
                              </button>
                            )}
                          </li>
                        )
                      })}
                  </ul>
                )}
              </section>
              {/* 群任务面板：点群垄上的作物打开该群的 board 页签（只读宿主的写控件禁用，备注 / 取消走既有端点）并聚焦到那一行 */}
              {farmPanelRoomId !== null && roomObjectTab !== null && farmRoomRaw !== undefined && (
                <div class="pixel-floating-panel pixel-floating-panel--center" ref={objectsPanelRef}>
                  <RoomObjectsPanel
                    lang={lang}
                    roomId={farmPanelRoomId}
                    roomRaw={farmRoomRaw as Record<string, unknown>}
                    members={((farmRoomRaw as { members?: string[] }).members ?? []).map((botId) => {
                      const bot = (team?.bots as { id: string; name?: string }[] | undefined)?.find((b) => b.id === botId)
                      const sb = scene.bots.find((b) => b.botId === botId)
                      return { id: botId, name: bot?.name ?? botId, status: sb?.status ?? 'idle' }
                    })}
                    readOnly={readOnly}
                    activeTab={roomObjectTab}
                    onSelectTab={setRoomObjectTab}
                    onClose={() => setRoomObjectTab(null)}
                    focusTaskId={farmFocusTaskId}
                    friendships={friendships}
                    onOpenBot={(botId) => {
                      setRoomObjectTab(null)
                      exitFarm()
                      openChatTarget(botId, null)
                    }}
                  />
                </div>
              )}
              {/* 只读私聊任务卡：只显示标题、归一化状态、原始开始 / 更新时间（缺失占位，不回退 now，本地时区）与所属 Bot 可读名；
                  不显示 summary / error / result 与正文，不写日志、不调写端点；「打开私聊」复用既有 openChatTarget 并关闭浮层与农场 */}
              {farmPrivate !== null && (
                <div class="pixel-floating-panel pixel-farm-card" role="dialog" aria-label={s.farmPrivateCardTitle} data-testid="farm-private-task-card" ref={farmCardRef}>
                  <h2>{s.farmPrivateCardTitle}</h2>
                  <p class="pixel-farm-card__title" data-testid="farm-private-card-title">
                    {farmPrivate.title ?? s.farmPrivateUntitled}
                  </p>
                  <dl class="pixel-farm-card__facts">
                    {farmPrivateCrop !== undefined && (
                      <>
                        <dt>{s.farmStatusLabel}</dt>
                        <dd data-testid="farm-private-card-status">{farmStatusLabel(farmPrivateCrop.status)}</dd>
                      </>
                    )}
                    <dt>{s.farmTimeStarted}</dt>
                    <dd data-testid="farm-private-card-started">{farmPrivate.startedAt === null ? s.farmTimeUnknown : formatFarmTime(farmPrivate.startedAt)}</dd>
                    <dt>{s.farmTimeUpdated}</dt>
                    <dd data-testid="farm-private-card-updated">{farmPrivate.updatedAt === null ? s.farmTimeUnknown : formatFarmTime(farmPrivate.updatedAt)}</dd>
                    <dt>{s.farmOwnerBot}</dt>
                    <dd data-testid="farm-private-card-bot">{farmPrivate.botName ?? s.farmUnknownBot}</dd>
                  </dl>
                  <div class="pixel-farm-card__actions">
                    <button
                      type="button"
                      class="pixel-farm-card__open"
                      data-testid="farm-private-card-open-chat"
                      disabled={farmPrivate.botId === null}
                      onClick={() => {
                        const botId = farmPrivate.botId
                        setFarmPrivateTaskId(null)
                        exitFarm()
                        if (botId !== null) openChatTarget(botId, null)
                      }}
                    >
                      {s.farmOpenChat}
                    </button>
                    <button type="button" class="pixel-farm-card__close" data-testid="farm-private-card-close" onClick={() => setFarmPrivateTaskId(null)}>
                      {s.farmCloseCard}
                    </button>
                  </div>
                </div>
              )}
              {/* 出货箱面板（pixel-town-harvest）：今天 / 昨天两组按固定种类顺序列出 count>0 的作物计数（data-species / data-count），
                  空日显示空态；计数只由任务数据推导、不看本机收获标记；不显示金额、货币或其它数值——这是 farm-map 无计数条款的唯一例外；
                  role dialog 带可读名称，Escape 关闭后焦点回到触发控件 */}
              {farmBinOpen && farmBin !== null && (
                <div class="pixel-floating-panel pixel-farm-bin" role="dialog" aria-label={s.farmBinTitle} data-testid="farm-bin-panel" ref={farmBinRef}>
                  <h2>{s.farmBinTitle}</h2>
                  <button type="button" class="pixel-farm-bin__close" data-testid="farm-bin-close" onClick={closeFarmBin}>
                    {s.farmBinClose}
                  </button>
                  <h3 data-testid="farm-bin-today">{s.farmBinToday}</h3>
                  {farmBin.today.length === 0 ? (
                    <p class="pixel-farm-bin__empty" data-testid="farm-bin-today-empty">
                      {s.farmBinEmpty}
                    </p>
                  ) : (
                    <ul data-testid="farm-bin-today-list">
                      {farmBin.today.map((item) => (
                        <li key={item.species} data-species={item.species} data-count={item.count} data-testid="farm-bin-row">
                          {s.farmBinRow(s.farmSpecies[item.species], item.count)}
                        </li>
                      ))}
                    </ul>
                  )}
                  <h3 data-testid="farm-bin-yesterday">{s.farmBinYesterday}</h3>
                  {farmBin.yesterday.length === 0 ? (
                    <p class="pixel-farm-bin__empty" data-testid="farm-bin-yesterday-empty">
                      {s.farmBinEmpty}
                    </p>
                  ) : (
                    <ul data-testid="farm-bin-yesterday-list">
                      {farmBin.yesterday.map((item) => (
                        <li key={item.species} data-species={item.species} data-count={item.count} data-testid="farm-bin-row">
                          {s.farmBinRow(s.farmSpecies[item.species], item.count)}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </>
          )}
          {!farmView && nav.level === 'room' && nav.roomId !== null && (
            <>
              {/* 房间对象面板（白板 / 待办 / 目标 / 成员页签）：场景上方的居中浮层（electron-office-fullscreen-scene），打开时场景在周围仍可见、不挤压 stage；
                  关闭后焦点回到触发元素 */}
              {currentRoom !== undefined && roomObjectTab !== null && (
                <div class="pixel-floating-panel pixel-floating-panel--center" ref={objectsPanelRef}>
                  <RoomObjectsPanel
                    lang={lang}
                    roomId={nav.roomId}
                    roomRaw={currentRoom as Record<string, unknown>}
                    members={((currentRoom as { members?: string[] }).members ?? []).map((botId) => {
                      const bot = (team?.bots as { id: string; name?: string }[] | undefined)?.find((b) => b.id === botId)
                      const sb = scene.bots.find((b) => b.botId === botId)
                      return { id: botId, name: bot?.name ?? botId, status: sb?.status ?? 'idle' }
                    })}
                    readOnly={readOnly}
                    activeTab={roomObjectTab}
                    onSelectTab={setRoomObjectTab}
                    onClose={() => setRoomObjectTab(null)}
                    friendships={friendships}
                    onOpenBot={(botId) => {
                      setRoomObjectTab(null)
                      openChatTarget(botId, nav.floorId)
                    }}
                  />
                </div>
              )}
              {/* 聊天对话框（electron-office-fullscreen-scene）：浮在 stage 右侧、不占文档流、不挤压 stage 尺寸。外层 chat-placeholder 可见且带可读名称
                  （兼容既有断言），内层 chat-dialog 是带可读名称的区域：标题栏（头像、名称或建筑招牌与成员数、收起按钮）、页签栏、聊天承载区。
                  收起时内层整块隐藏但不卸载——ChatPanel 的草稿与流式状态都保留——只剩贴边把手；成员页签在对话框体内切换显示成员列表与管理入口。 */}
              <aside class="pixel-chat-dialog" data-testid="chat-placeholder" aria-label={s.chatPlaceholder(roomCrumb)} data-collapsed={dialogCollapsed ? 'true' : 'false'} ref={dialogColumnRef}>
                {/* 审批与写操作浮层（架构师裁定 A）：停在右侧浮动列顶、对话框上方，与对话框同列同宽；当前目标有待处理卡即显示，
                    不随聊天对话框收起而隐藏；无待处理时停靠区自己不渲染空壳（承载区为空即不占位）。镜头已为整列让位，房间热区与说话气泡不会被它盖住。 */}
                <div class="pixel-chat-dialog__dock" ref={dockWrapRef}>
                  <ApprovalDock
                    lang={lang}
                    readOnly={readOnly}
                    model={dock}
                    control={controlModel}
                    target={chatTarget}
                    botNames={botNames}
                    sessionNames={sessionNames}
                    sessionBots={sessionBots}
                    focusRequest={dockFocus}
                    onFocusHandled={handleFocusHandled}
                    onSoundEvent={(event) => {
                      soundRef.current.play(event)
                    }}
                    onOpenSettings={(tab, section) => {
                      setSettingsTab(tab)
                      setSettingsIntSection(section)
                      setSettingsScheduleId(null)
                      setPanel('settings')
                    }}
                    containerClass="pixel-floating-panel pixel-floating-panel--dock"
                  />
                </div>
                <div class="pixel-chat-dialog__frame" data-testid="chat-dialog" role="region" aria-label={s.chatDialogAria(roomCrumb)} hidden={dialogCollapsed} ref={dialogFrameRef}>
                  <header class="pixel-chat-dialog__header">
                    <DialogAvatar
                      lang={lang}
                      target={dialogTarget ?? { kind: 'bot', id: nav.roomId ?? '' }}
                      name={roomCrumb}
                      memberCount={dialogMemberCount}
                      avatarRaw={dialogAvatarRaw}
                      appearance={dialogAppearance}
                      atlas={atlas}
                    />
                    <h2 class="pixel-chat-dialog__title">{dialogTitle}</h2>
                    {/* 村民好感度（pixel-town-friendship）：只在 Bot 私聊的标题区显示这位村民的心数；群聊不显示单个村民的心数 */}
                    {dialogTarget?.kind === 'bot' && <FriendshipHearts lang={lang} hearts={heartsByBot.get(dialogTarget.id) ?? 0} testId="chat-hearts" />}
                    <button
                      type="button"
                      class="pixel-chat-dialog__toggle"
                      data-testid="chat-dialog-toggle"
                      aria-expanded={!dialogCollapsed}
                      aria-label={s.chatDialogCollapse}
                      title={s.chatDialogShortcutHint}
                      onClick={() => setDialogCollapsed(true)}
                      ref={dialogToggleRef}
                    >
                      »
                    </button>
                  </header>
                  <div class="pixel-chat-dialog__tabs" data-testid="room-objects-bar">
                    <div role="tablist" aria-label={s.chatDialogTabsLabel}>
                      <button type="button" role="tab" aria-selected={dialogTab === 'chat'} data-testid="chat-dialog-tab-chat" onClick={() => setDialogTab('chat')}>
                        {s.chatDialogChatTab}
                      </button>
                      <button type="button" role="tab" aria-selected={dialogTab === 'members'} data-testid="chat-dialog-tab-members" onClick={() => setDialogTab('members')}>
                        {s.chatDialogMembersTab}
                      </button>
                    </div>
                    {currentRoom !== undefined && (
                      <div role="group" aria-label={s.chatDialogObjectsTab}>
                        <button type="button" onClick={() => setRoomObjectTab('board')} data-testid="open-board">
                          {ROOM_OBJECTS_STRINGS[lang].boardTab}
                        </button>
                        <button type="button" onClick={() => setRoomObjectTab('todos')} data-testid="open-todos">
                          {ROOM_OBJECTS_STRINGS[lang].todosTab}
                        </button>
                        <button type="button" onClick={() => setRoomObjectTab('goal')} data-testid="open-goal">
                          {ROOM_OBJECTS_STRINGS[lang].goalTab}
                        </button>
                      </div>
                    )}
                  </div>
                  <div class="pixel-chat-dialog__content">
                    {/* ChatPanel 始终挂载：切到成员页签只是隐藏，草稿与流式状态不丢 */}
                    <div class="pixel-chat-dialog__chat" hidden={dialogTab !== 'chat'}>
                      <ChatPanel
                        lang={lang}
                        mode={currentRoom !== undefined ? 'room' : 'chat'}
                        targetId={nav.roomId}
                        sessionId={currentBot?.sessionId}
                        title={roomCrumb}
                        readOnly={readOnly}
                        roster={roster}
                        parts={currentBot?.parts ?? []}
                        imageLimits={decodeImageLimits(team)}
                        busy={canSteerWhenBusy(team, nav.roomId)}
                        online={online}
                        feedTick={feedTick}
                        hostId={isValidHostId(ledgerHostIdRaw) ? ledgerHostIdRaw : undefined}
                        onSendFailure={() => soundRef.current.play('error')}
                        botModel={(currentBot as { model?: string } | undefined)?.model ?? ''}
                        botEffort={(currentBot as { effort?: string } | undefined)?.effort ?? ''}
                        models={((team?.models ?? []) as { ref: string; name?: string }[])}
                        sideSessions={decodeSideChats((team as { sideChats?: unknown } | null)?.sideChats, currentBot?.sessionId ?? nav.roomId)}
                        views={(() => {
                          const rawViews = (team as { views?: Record<string, unknown> } | null)?.views
                          const sessionKey = currentBot?.sessionId ?? currentBot?.parts?.[0] ?? nav.roomId
                          const entry = rawViews?.[sessionKey] ?? rawViews?.[nav.roomId]
                          if (!entry || typeof entry !== 'object') return []
                          const list = Array.isArray(entry) ? entry : [entry]
                          return list
                            .filter((v): v is { id?: string; title?: string; view: unknown } => typeof v === 'object' && v !== null && 'view' in v)
                            .map((v, idx) => ({ id: v.id ?? `${sessionKey}-v-${idx}`, title: v.title, view: v.view }))
                        })()}
                      />
                    </div>
                    {dialogTab === 'members' && (
                      <ul class="pixel-floor__members" aria-label={s.memberListLabel(currentRoom?.name ?? '')}>
                        {((team?.rooms as { id: string; members?: string[] }[] | undefined)?.find((r) => r.id === nav.roomId)?.members ?? []).map((botId) => {
                          const bot = (team?.bots as { id: string; name?: string }[] | undefined)?.find((b) => b.id === botId)
                          return (
                            <li key={botId}>
                              <button type="button" onClick={() => openChatTarget(botId, nav.floorId)} aria-label={s.botEntry(bot?.name ?? botId)}>
                                {bot?.name ?? botId}
                              </button>
                            </li>
                          )
                        })}
                        <li>
                          <button type="button" onClick={() => setPanel('manage-bots')} data-testid="member-manage-bots">
                            {MANAGE_STRINGS[lang].openManageBots}
                          </button>
                        </li>
                        <li>
                          <button type="button" onClick={() => setPanel('manage-agents')} data-testid="member-manage-agents">
                            {MANAGE_STRINGS[lang].openManageAgents}
                          </button>
                        </li>
                        <li>
                          <button type="button" onClick={() => setPanel('manage-memory')} data-testid="member-manage-memory">
                            {TOOLS_STRINGS[lang].openMemory}
                          </button>
                        </li>
                        {hasBrowserField && (
                          <li>
                            <button type="button" onClick={() => setPanel('manage-browser')} data-testid="member-manage-browser">
                              {TOOLS_STRINGS[lang].openBrowser}
                            </button>
                          </li>
                        )}
                      </ul>
                    )}
                  </div>
                </div>
                {dialogCollapsed && (
                  // 收起后的贴边把手：可读名称、可点击展开
                  <button
                    type="button"
                    class="pixel-chat-dialog__handle"
                    data-testid="chat-dialog-handle"
                    aria-label={s.chatDialogExpand}
                    title={s.chatDialogShortcutHint}
                    onClick={() => setDialogCollapsed(false)}
                    ref={dialogHandleRef}
                  >
                    «
                  </button>
                )}
              </aside>
            </>
          )}
        </main>

      {panel === 'manage-bots' && (
        <ManageBotsPanel
          lang={lang}
          team={team}
          capabilities={helloCaps}
          readOnly={readOnly}
          onClose={() => setPanel('none')}
          onNavigateTarget={(_kind, id) => {
            // 管理面板里的「进入聊天」是主动打开：强制展开并清除该目标的收起记忆（与搜索 / 需要你等入口一致）
            openChatTarget(id, nav.floorId)
            setPanel('none')
          }}
        />
      )}

      {panel === 'manage-agents' && (
        <ManageAgentsPanel
          lang={lang}
          team={team}
          capabilities={helloCaps}
          readOnly={readOnly}
          online={online}
          onClose={() => setPanel('none')}
        />
      )}

      {panel === 'manage-memory' && (() => {
        const firstBot = (team?.bots as { id: string; name?: string }[] | undefined)?.[0]
        const memTarget = currentRoom
          ? { roomId: currentRoom.id }
          : currentBot
            ? { botId: currentBot.id }
            : firstBot
              ? { botId: firstBot.id }
              : null
        const memName = currentRoom?.name ?? currentBot?.name ?? firstBot?.name ?? ''
        return memTarget ? (
          <ManageMemoryPanel
            lang={lang}
            target={memTarget}
            targetName={memName}
            readOnly={readOnly}
            onClose={() => setPanel('none')}
          />
        ) : null
      })()}

      {panel === 'manage-browser' && hasBrowserField && (
        <ManageBrowserPanel
          lang={lang}
          team={team}
          initialBotId={currentBot?.id}
          online={online}
          readOnly={readOnly}
          onClose={() => setPanel('none')}
        />
      )}

      {panel === 'settings' && (
        <SettingsPanel
          lang={lang}
          team={team}
          readOnly={readOnly}
          initialTab={settingsTab}
          initialIntegrationSection={settingsIntSection}
          focusScheduleId={settingsScheduleId}
          onLanguageChange={(next) => setLangOverride(next === 'en' ? 'en' : next === 'zh-CN' ? 'zh' : null)}
          onClose={() => setPanel('none')}
        />
      )}

      {panel === 'calendar' && (
        // 小镇日历浮层（pixel-town-calendar）：只读查看与跳转，不含任何写操作；点日程关掉日历、打开既有设置面板的
        // 「集成与用量 → 定时日程」分区并聚焦目标行（新建 / 暂停 / 删除仍只在设置面板完成，写控件由其只读逻辑禁用）
        <CalendarPanel
          lang={lang}
          team={team}
          now={nowProp ?? ((): number => Date.now())}
          onClose={() => setPanel('none')}
          onOpenSchedule={(scheduleId) => {
            setSettingsTab('integrations')
            setSettingsIntSection('schedules')
            setSettingsScheduleId(scheduleId)
            setPanel('settings')
          }}
        />
      )}

      {panel === 'projects' && (
        // 社区告示浮层（pixel-town-development）：只读展示账本累计数、已完成项目与下一个项目进度；不调用端点、不写存储，只读宿主照常查看
        <TownProjectsPanel lang={lang} projects={projects} totalCompleted={ledgerTotal} onClose={() => setPanel('none')} />
      )}
      {panel === 'daily-news' && (
        // 小镇日报浮层（pixel-town-daily-news）：只读展示昨日收成 / 等你处理 / 今日日程 / 小镇新闻；打开只调既有只读 schedules {}，
        // 不调用写端点、不写正文存储（已读日期在打开信箱时已写），只读宿主照常查看
        <DailyNewsPanel
          lang={lang}
          now={dailyNewsNow}
          zone={dailyZone}
          rooms={team?.rooms}
          ledger={activeLedger}
          ledgerTasks={activeLedgerTasks}
          usage={ledgerUsage !== null && ledgerUsage.hostId === ledgerHostId ? ledgerUsage.usage : null}
          usageAvailable={ledgerUsage !== null && ledgerUsage.hostId === ledgerHostId && ledgerUsage.usage != null}
          projects={projects}
          pending={{ total: needsYou.total, earliestAt: earliestPendingAt(needsYou) }}
          botNames={botNames}
          onClose={() => setPanel('none')}
        />
      )}

      {panel === 'search' && (
        <section class="pixel-panel" role="dialog" aria-label={s.searchTitle} data-testid="search-panel">
          <h2>{s.searchTitle}</h2>
          <input type="search" value={query} placeholder={s.searchPlaceholder} aria-label={s.searchPlaceholder} onInput={(e) => setQuery((e.target as HTMLInputElement).value)} data-testid="search-input" autoFocus />
          <ul class="pixel-panel__list">
            {hits.length === 0 && <li class="pixel-panel__empty">{s.searchEmpty}</li>}
            {hits.map((h) => (
              <li key={`${h.kind}-${h.id}`}>
                <button
                  type="button"
                  data-testid="search-hit"
                  onClick={() => {
                    // 搜索结果打开的是该目标的聊天：强制展开对话框并清除收起记忆
                    openChatTarget(h.id, h.floorId)
                    setPanel('none')
                    setQuery('')
                  }}
                >
                  {h.kind === 'bot' ? s.botEntry(h.name) : h.name}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {panel === 'needsyou' && (
        <section class="pixel-panel" role="dialog" aria-label={s.needsYouTitle} data-testid="needsyou-panel">
          <h2>{s.needsYouTitle}</h2>
          <p data-testid="needsyou-total">{s.needsYouTotal(needsYou.total)}</p>
          {needsYou.total === 0 && <p class="pixel-panel__empty">{s.needsYouEmpty}</p>}
          {needsYou.sections.map((sec) => (
            <section key={sec.kind} class="pixel-panel__section" data-kind={sec.kind}>
              <h3>{s.pendingKind[sec.kind] ?? sec.kind}</h3>
              <ul class="pixel-panel__list">
                {sec.items.map((item, i) => (
                  <li key={`${sec.kind}-${item.chatId}-${i}`}>
                    <button
                      type="button"
                      data-testid="needsyou-item"
                      data-kind={sec.kind}
                      data-chat-id={item.chatId}
                      data-bot-id={item.botId ?? ''}
                      // 只展示 + 跳转：跳到对应聊天，面板先占位；不含任何写操作与作答。
                      // 与公告栏纸条共用 openPendingItem（pixel-town-bulletin-board），两个同源入口的行为完全一致
                      onClick={() => openPendingItem(item)}
                    >
                      {item.title}
                      {item.summary !== '' && `：${item.summary}`}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </section>
      )}

      {panel === 'bulletin' && (
        // 公告栏浮层（pixel-town-bulletin-board）：与「需要你」同一选择器、同一计数与排序（needsYou），纸条按分节顺序展平。
        // 只读宿主只查看与跳转：纸条不禁用，作答卡内的写入口由 ApprovalDock 的只读逻辑禁用，本面板不发起任何写调用
        <section class="pixel-panel" role="dialog" aria-label={s.bulletinTitle} data-testid="bulletin-panel">
          <h2>{s.bulletinTitle}</h2>
          <p data-testid="bulletin-total" data-total={needsYou.total}>
            {s.bulletinTotal(needsYou.total)}
          </p>
          {needsYou.total === 0 && (
            <p class="pixel-panel__empty" data-testid="bulletin-empty">
              {s.bulletinEmpty}
            </p>
          )}
          {readOnly && (
            <p class="pixel-bulletin-readonly" data-testid="bulletin-readonly-hint">
              {s.bulletinReadOnlyHint}
            </p>
          )}
          <ul class="pixel-bulletin-papers">
            {needsYou.sections.flatMap((sec) => {
              const kindLabel = s.pendingKind[sec.kind] ?? sec.kind
              return sec.items.map((item, i) => {
                // 摘要为空用种类文字；密钥请求的 summary 在 buildNeedsYou 里只取请求名，不含值
                const summary = item.summary !== '' ? item.summary : kindLabel
                const botId = item.botId
                const paperBot = botId === null ? undefined : (team?.bots as { id: string; avatar?: unknown }[] | undefined)?.find((b) => b.id === botId)
                return (
                  <li key={`${sec.kind}-${item.chatId}-${i}`} class="pixel-bulletin-papers__item">
                    <button
                      type="button"
                      class="pixel-bulletin-paper"
                      data-testid="bulletin-paper"
                      data-kind={sec.kind}
                      data-chat-id={item.chatId}
                      data-bot-id={botId ?? ''}
                      aria-label={s.bulletinPaperAria(item.title, kindLabel, summary)}
                      onClick={() => openPendingItem(item)}
                    >
                      {/* 头像位对读屏隐藏：可读名称由纸条的 aria-label 给出；Bot 不在团队数据里时用通用占位 */}
                      <span class="pixel-bulletin-paper__avatar" aria-hidden="true">
                        {botId === null || paperBot === undefined ? (
                          <span class="pixel-bulletin-paper__placeholder" />
                        ) : (
                          <DialogAvatar
                            lang={lang}
                            target={{ kind: 'bot', id: botId }}
                            name={item.title}
                            memberCount={0}
                            avatarRaw={paperBot.avatar}
                            appearance={scene.appearanceOf(botId) ?? null}
                            atlas={atlas}
                          />
                        )}
                      </span>
                      <PixelIcon name={pendingKindIcon(item.kind)} />
                      <span class="pixel-bulletin-paper__kind">{kindLabel}</span>
                      <span class="pixel-bulletin-paper__title">{item.title}</span>
                      <span class="pixel-bulletin-paper__summary">{summary}</span>
                    </button>
                  </li>
                )
              })
            })}
          </ul>
        </section>
      )}

      {panel === 'offline' && (
        <section class="pixel-panel" role="dialog" aria-label={s.offlinePanelTitle} data-testid="offline-panel">
          <h2>{s.offlinePanelTitle}</h2>
          {!online && (
            <p data-testid="offline-hint">{s.offlineHint}</p>
          )}
          <section class="pixel-panel__section" data-kind="queue">
            <h3>{s.offlineQueueTitle}</h3>
            {offlineUsage !== null && (
              <p class="pixel-panel__hint" data-testid="offline-queue-usage">
                {s.offlineQueueUsage(
                  offlineUsage.count,
                  offlineUsage.maxCount,
                  formatBytesText(offlineUsage.attachmentBytes),
                  formatBytesText(offlineUsage.maxAttachmentBytes)
                )}
              </p>
            )}
            {offlineQueue.length === 0 ? (
              <p class="pixel-panel__empty" data-testid="offline-queue-empty">
                {s.offlineQueueEmpty}
              </p>
            ) : (
              <ul class="pixel-panel__list" data-testid="offline-queue">
                {offlineQueue.map((item) => {
                  const names = (item.attachments ?? []).map((a) => a.name)
                  return (
                    <li key={item.localId} data-testid="offline-queue-row" data-status={item.status}>
                      {/* 兼容既有 e2e：本元素的完整文本严格是「{item.text} · {状态}」，附件名与操作按钮是它的兄弟元素 */}
                      <span data-testid="offline-queue-item">
                        {item.text} · {s.offlineStatus[item.status] ?? item.status}
                      </span>
                      {names.length > 0 && (
                        <span class="pixel-panel__hint" data-testid="offline-queue-item-attachments">
                          {s.offlineAttachmentsLabel}: {names.join(', ')}
                        </span>
                      )}
                      <span data-testid="offline-queue-actions">
                        {item.status === 'failed' && (
                          <button type="button" data-testid="offline-retry-btn" onClick={() => void retryQueued(item.localId)}>
                            {s.offlineRetry}
                          </button>
                        )}
                        {(item.status === 'failed' || item.status === 'queued') && (
                          <button type="button" data-testid="offline-remove-btn" onClick={() => void removeQueued(item.localId)}>
                            {s.offlineRemove}
                          </button>
                        )}
                      </span>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
          <section class="pixel-panel__section" data-kind="search">
            <h3>{s.offlineSearchTitle}</h3>
            <input
              type="search"
              value={offlineQuery}
              placeholder={s.offlineSearchPlaceholder}
              aria-label={s.offlineSearchPlaceholder}
              onInput={(e) => setOfflineQuery((e.target as HTMLInputElement).value)}
              data-testid="offline-search-input"
            />
            <ul class="pixel-panel__list">
              {offlineQuery.trim() !== '' && offlineHits.length === 0 && <li class="pixel-panel__empty">{s.offlineSearchEmpty}</li>}
              {offlineHits.map((hit) => (
                <li key={`${hit.chatId}-${hit.msgId}`}>
                  <button
                    type="button"
                    data-testid="offline-hit"
                  onClick={() => {
                    openChatTarget(hit.chatId, null)
                    setPanel('none')
                  }}
                  >
                    {hit.text}
                    <span class="pixel-panel__hint"> · {chatTitle(hit.chatId)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
          <button
            type="button"
            data-testid="offline-clear-btn"
            onClick={() => {
              // 清缓存只清读缓存、媒体与消息索引；离线发送队列不受影响
              void window.dshPixel
                ?.offlineClearCache?.()
                .then((ok) => {
                  if (ok) {
                    // 缓存已清：现有命中与在途的旧搜索响应都属于已删除的数据，立即清掉并作废（查询文本保留）
                    offlineSearchSeq.current += 1
                    setOfflineHits([])
                    setOfflineCleared(true)
                  }
                })
                .catch(() => {})
            }}
          >
            {s.offlineClear}
          </button>
          <button type="button" data-testid="offline-clear-attachments-btn" onClick={() => setOfflineConfirmClearAttachments(true)}>
            {s.offlineClearAttachments}
          </button>
          {offlineConfirmClearAttachments && (
            <span class="pixel-panel__confirm" data-testid="offline-clear-attachments-confirm" role="group" aria-label={s.offlineClearAttachmentsAsk}>
              <span>{s.offlineClearAttachmentsAsk}</span>
              <button
                type="button"
                data-testid="offline-clear-attachments-confirm-btn"
                onClick={() => {
                  setOfflineConfirmClearAttachments(false)
                  void clearAttachmentQueue()
                }}
              >
                {s.offlineClearAttachmentsConfirm}
              </button>
              <button type="button" data-testid="offline-clear-attachments-cancel-btn" onClick={() => setOfflineConfirmClearAttachments(false)}>
                {s.offlineCancel}
              </button>
            </span>
          )}
          {offlineAttachmentsCleared && <p data-testid="offline-attachments-cleared">{s.offlineAttachmentsCleared}</p>}
          {offlineCleared && <p data-testid="offline-cleared">{s.offlineCleared}</p>}
        </section>
      )}
    </div>
  )
}
