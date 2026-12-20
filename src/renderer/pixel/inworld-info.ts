// 建筑内部场景内只读信息面板的纯逻辑（electron-office-inworld-info）：零 DOM / Electron 依赖，风格同 scene-bubbles.ts / scene-hit-targets.ts。
// 把房间数据（开放任务卡、群待办、群目标阶段进度、工位工具）按家具落定与固定面板几何算成面板：世界源像素矩形、要画进位图的色块标记、
// DOM 文字层的 CSS 锚点与行位、是否显示文字（与可见小人的身体框或状态图标相交时不显示）、缩放较小时的摘要标记。
// 任务目标、待办正文、群目标与阶段标题、工具名只进内存与返回值：不写日志、存储或网络，不修改输入。
// 规格依据：pixel-office-inworld-info（四类只读面板、字段缺失/空/畸形不显示、小镇全景不显示、不遮挡家具与小人、缩放较小时摘要单行）。

import type { FloorLayout, RoomBox } from '../../main/scene/layout'
import type { Scene } from '../../main/scene/scene'
import type { CameraFrame } from './camera'
import { placeRoomFurniture, SPRITE_BODY, spriteWorldOrigin, TILE_PX } from './draw-floor'
import { decodeRoomGoal, decodeRoomTasks, decodeRoomTodos, type RoomGoalStageState, type TaskStatus } from './room-objects'
import { STATUS_ICON_PX } from './scene-bubbles'

/**
 * 面板图形用的图集调色板槽位名（design 决策 inworld-bitmap-dom-split：色槽由本模块定义，draw-floor 按名取色）。
 * 只用既有槽位：面板底 wall.light / floor.light、边框 outline.ink、任务状态形状 status.working / waiting / error、
 * 已完成 status.done、未完成分段 wall.dark；不新增瓦片、图集、调色板、令牌或资产。
 */
export const INWORLD_PALETTE_SLOTS = {
  panel: 'wall.light',
  monitorPanel: 'floor.light',
  border: 'outline.ink',
  taskActive: 'status.working',
  taskReview: 'status.waiting',
  taskBlocked: 'status.error',
  done: 'status.done',
  pending: 'wall.dark'
} as const

export type InworldPaletteSlot = keyof typeof INWORLD_PALETTE_SLOTS

export type InworldPanelKind = 'whiteboard' | 'sticky-wall' | 'goal-bar' | 'monitor'

/** 世界源像素矩形（半开区间），与 layout 的 Rect 同形。 */
export interface InworldRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** 画进位图缓冲的一块纯色：世界源像素矩形加调色板槽位键。 */
export interface InworldMark {
  readonly rect: InworldRect
  readonly slot: InworldPaletteSlot
}

/** drawFloor 的可选信息绘制层：只是一组色块，不含文字。 */
export interface InworldDrawLayer {
  readonly marks: readonly InworldMark[]
}

/** 相对 stage 左上角、已钳在舞台内的 CSS 像素锚点。 */
export interface InworldAnchor {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/** 面板内一行文字的位置（世界源像素，相对面板左上角）；DOM 按比例换算成百分比，与位图里的形状对齐。 */
export interface InworldRow {
  readonly top: number
  readonly height: number
  /** 文字左缘相对面板左缘的偏移：让开位图里的状态形状或勾选框。 */
  readonly inset: number
}

export interface InworldTaskCard {
  readonly id: string
  readonly goal: string
  readonly status: TaskStatus
}

export interface InworldTodo {
  readonly id: string
  readonly text: string
  readonly done: boolean
}

export interface InworldGoalStage {
  readonly id: string | null
  readonly title: string
  readonly state: RoomGoalStageState
}

/** 群目标标题与阶段进度：passed / done 计已完成，active 为当前阶段，其余待开始。 */
export interface InworldGoalProgress {
  readonly title: string
  readonly stages: readonly InworldGoalStage[]
  readonly done: number
  readonly total: number
  /** 当前阶段在 stages 里的下标：goal.current 优先匹配阶段 id、其次阶段标题，都没有再取首个 active；仍没有为 null。 */
  readonly currentIndex: number | null
  readonly currentTitle: string | null
  readonly currentState: RoomGoalStageState | null
}

/** 一个房间解码后的信息面板数据；缺失、空集合或畸形一律是空值，不抛错。 */
export interface InworldInfo {
  readonly tasks: readonly InworldTaskCard[]
  readonly taskOverflow: number
  readonly todos: readonly InworldTodo[]
  readonly todoOverflow: number
  readonly goal: InworldGoalProgress | null
  /** 座位成员 botId → 工具名（work.rooms[roomId] 条目优先，缺失回退 work.bots[botId].tool），只含非空工具。 */
  readonly tools: ReadonlyMap<string, string>
}

interface InworldPanelBase {
  /** 稳定标识：白板 / 便签墙 / 目标条用类别名，显示器为 monitor:<botId>。 */
  readonly id: string
  /** 可读名称键：外壳按它取面板可读名称的双语文案。 */
  readonly labelKey: InworldPanelKind
  /** 世界源像素矩形。 */
  readonly rect: InworldRect
  /** CSS 像素锚点（按镜头换算并钳在舞台内）。 */
  readonly anchor: InworldAnchor
  /** 与可见小人的身体框或状态图标相交时为 false：只保留位图图形，不渲染 DOM 文字。 */
  readonly textVisible: boolean
  /** 镜头 CSS 倍数小于 3：每面板只显示摘要单行。 */
  readonly compact: boolean
  /** 文字行（世界源像素，相对面板左上角）。 */
  readonly rows: readonly InworldRow[]
  /** 位图色块：面板底、边框与状态形状 / 勾选框 / 进度分段 / 工具标记。 */
  readonly marks: readonly InworldMark[]
}

export interface InworldWhiteboardPanel extends InworldPanelBase {
  readonly kind: 'whiteboard'
  readonly tasks: readonly InworldTaskCard[]
  readonly overflow: number
}

export interface InworldStickyWallPanel extends InworldPanelBase {
  readonly kind: 'sticky-wall'
  readonly todos: readonly InworldTodo[]
  readonly overflow: number
}

export interface InworldGoalBarPanel extends InworldPanelBase {
  readonly kind: 'goal-bar'
  readonly goal: InworldGoalProgress
}

export interface InworldMonitorPanel extends InworldPanelBase {
  readonly kind: 'monitor'
  readonly botId: string
  readonly tool: string
}

export type InworldPanel = InworldWhiteboardPanel | InworldStickyWallPanel | InworldGoalBarPanel | InworldMonitorPanel

/** 算出锚点与避让之前的面板。 */
type PendingPanel =
  | Omit<InworldWhiteboardPanel, 'anchor' | 'textVisible'>
  | Omit<InworldStickyWallPanel, 'anchor' | 'textVisible'>
  | Omit<InworldGoalBarPanel, 'anchor' | 'textVisible'>
  | Omit<InworldMonitorPanel, 'anchor' | 'textVisible'>

export interface InworldView {
  readonly cssW: number
  readonly cssH: number
  readonly dpr: number
}

export interface InworldInput {
  /** 两级导航：只有 room 级且 roomId 命中布局里的房间时产出面板；小镇全景（含 Bot 私聊）返回空集。 */
  readonly level: 'overview' | 'room'
  readonly roomId: string | null
  readonly layout: FloorLayout | undefined
  readonly scene: Scene
  readonly camera: CameraFrame
  readonly view: InworldView
  /** 上一拍场景、静态态与节拍进度：走动中的小人跟随小人层的落点（与热区同一口径）。 */
  readonly prevScene?: Scene | null
  readonly staticFrames?: boolean
  readonly stepProgress?: number
  /** 角色帧尺寸（atlas.characterFrame）；缺省按 32×48。 */
  readonly frame?: { readonly width: number; readonly height: number }
  /** 团队数据里当前房间的条目（rooms[] 的一项，形状不保证）：tasks、todos、goal。 */
  readonly roomRaw?: unknown
  /** 团队数据里的 work：rooms[roomId][] 条目与 bots[botId] 的 tool。 */
  readonly work?: unknown
}

/**
 * 白板 / 便签墙 / 目标条面板：与各自家具同列，宽一格（draw-floor 的 TILE_PX，在函数内读取：本模块与 draw-floor 互相引用，模块顶层不读对方的值），
 * 自房间内部顶行起高 32 源像素（只占顶两行，不进入第三行的工位桌与显示器）。
 */
export const INWORLD_PANEL_HEIGHT = 32
/** 显示器面板：显示器正下方一格行内，16×12 源像素。 */
export const INWORLD_MONITOR_PANEL_HEIGHT = 12
/** 面板边框宽度（源像素）。 */
export const INWORLD_BORDER = 1
/** 白板任务卡与便签墙待办的条数上限，超出只显示溢出数量。 */
export const INWORLD_MAX_TASK_CARDS = 3
export const INWORLD_MAX_TODOS = 4
/** 镜头 CSS 倍数（camera.scale / dpr）小于它时进入摘要单行。 */
export const INWORLD_COMPACT_BELOW_CSS_SCALE = 3

/** 角色帧的缺省尺寸（源像素）。 */
const DEFAULT_FRAME = { width: 32, height: 48 }

/** 面板内形状的尺寸（世界源像素）：任务状态形状与显示器工具标记 4×4、待办勾选框 3×3、进度条高 3、未完成分段细线高 1。 */
const SHAPE = 4
const CHECK = 3
const PROGRESS_HEIGHT = 3
const PROGRESS_PENDING_HEIGHT = 1
/** 形状左缘离面板左缘的偏移；文字从形状右侧 2 源像素处开始。 */
const SHAPE_INSET = 3
const TEXT_GAP = 2
/** 进度条：面板底部边框之上留 1 源像素，左右各缩进 2。 */
const PROGRESS_BOTTOM_GAP = 1
const PROGRESS_SIDE_INSET = 2
/** 目标条面板底部留给进度条的高度（进度条高 3 加上下各 1 的留白）。 */
const GOAL_PROGRESS_RESERVE = PROGRESS_HEIGHT + 2

const EMPTY_INFO: InworldInfo = { tasks: [], taskOverflow: 0, todos: [], todoOverflow: 0, goal: null, tools: new Map<string, string>() }

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function nonEmptyText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

function inBox(cell: { readonly x: number; readonly y: number }, box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }): boolean {
  return cell.x >= box.x && cell.x < box.x + box.width && cell.y >= box.y && cell.y < box.y + box.height
}

function intersects(a: InworldRect, b: InworldRect): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}

/** 格 (x, y) 起高 heightInCells 格的矩形（世界源像素）。 */
function cellRect(x: number, y: number, heightInCells: number): InworldRect {
  return { x: x * TILE_PX, y: y * TILE_PX, width: TILE_PX, height: heightInCells * TILE_PX }
}

/**
 * 解码一个房间的信息面板数据。复用完整面板的解码与排序（任务卡按 startedAt 升序、待办未完成在前再按 createdAt 升序），
 * 再按条数上限截断并记下溢出数量；任务目标为空的任务不显示。不修改输入，不抛错。
 */
export function decodeInworldInfo(roomRaw: unknown, work: unknown, roomId: string): InworldInfo {
  const room = asRecord(roomRaw)
  if (room === null) return EMPTY_INFO
  const open = decodeRoomTasks(room['tasks']).open.filter((task) => task.goal.trim() !== '')
  const todos = decodeRoomTodos(room['todos'])
  const goal = decodeRoomGoal(room['goal'])
  return {
    tasks: open.slice(0, INWORLD_MAX_TASK_CARDS).map(({ id, goal: text, status }) => ({ id, goal: text, status })),
    taskOverflow: Math.max(0, open.length - INWORLD_MAX_TASK_CARDS),
    todos: todos.slice(0, INWORLD_MAX_TODOS).map(({ id, text, done }) => ({ id, text, done })),
    todoOverflow: Math.max(0, todos.length - INWORLD_MAX_TODOS),
    goal: goal === null ? null : goalProgressOf(goal),
    tools: decodeTools(work, roomId)
  }
}

/** 阶段进度：current 优先匹配阶段 id、其次阶段标题，都没有再取首个 active。 */
function goalProgressOf(goal: { readonly title: string; readonly current: string | null; readonly stages: readonly InworldGoalStage[] }): InworldGoalProgress {
  const stages = goal.stages
  const current = goal.current
  let index = current === null ? -1 : stages.findIndex((stage) => stage.id === current)
  if (index < 0 && current !== null) index = stages.findIndex((stage) => stage.title === current)
  if (index < 0) index = stages.findIndex((stage) => stage.state === 'active')
  const currentStage = index < 0 ? undefined : stages[index]
  return {
    title: goal.title,
    stages,
    done: stages.filter((stage) => stage.state === 'done').length,
    total: stages.length,
    currentIndex: currentStage === undefined ? null : index,
    currentTitle: currentStage?.title ?? null,
    currentState: currentStage?.state ?? null
  }
}

/** 座位成员的工具：work.rooms[roomId] 里该 botId 的首个非空 tool 优先，缺失回退 work.bots[botId].tool。 */
function decodeTools(work: unknown, roomId: string): ReadonlyMap<string, string> {
  const tools = new Map<string, string>()
  const workRecord = asRecord(work)
  if (workRecord === null) return tools
  const roomEntries = asRecord(workRecord['rooms'])?.[roomId]
  if (Array.isArray(roomEntries)) {
    for (const raw of roomEntries) {
      const entry = asRecord(raw)
      const botId = nonEmptyText(entry?.['botId'])
      const tool = nonEmptyText(entry?.['tool'])
      if (botId === null || tool === null || tools.has(botId)) continue
      tools.set(botId, tool)
    }
  }
  const bots = asRecord(workRecord['bots'])
  if (bots !== null) {
    for (const [botId, raw] of Object.entries(bots)) {
      const tool = nonEmptyText(asRecord(raw)?.['tool'])
      if (tool !== null && !tools.has(botId)) tools.set(botId, tool)
    }
  }
  return tools
}

/** 把世界源像素矩形换算成 CSS 像素并钳在舞台内；裁剪后不足 1 CSS 像素返回 null。 */
function toAnchor(rect: InworldRect, camera: CameraFrame, k: number, view: InworldView): InworldAnchor | null {
  const x = (rect.x - camera.x) * k
  const y = (rect.y - camera.y) * k
  const left = Math.max(0, x)
  const top = Math.max(0, y)
  const right = Math.min(view.cssW, x + rect.width * k)
  const bottom = Math.min(view.cssH, y + rect.height * k)
  if (right - left < 1 || bottom - top < 1) return null
  return { left, top, width: right - left, height: bottom - top }
}

/**
 * 算出建筑内部当前画面上的信息面板。
 * 只有 level 为 room 且 roomId 命中布局里的房间时生效（楼层、小镇全景、Bot 私聊、无布局均为空）。
 * 面板只在对应家具瓦片已由 placeRoomFurniture 落定时产出（design 决策 inworld-panel-geometry）：
 * 白板在内部左上、便签墙在内部右上、目标条在门同列的内部顶行，各宽一格、高 32 源像素（只占顶两行）；
 * 显示器面板在该座位显示器（seat.x+1, seat.y+1）的正下方一格行内，16×12 源像素。
 * 避让：房间里每个可见小人（含访客与 Agent）取 SPRITE_BODY 身体框与头顶状态图标框，面板与其中任一相交则 textVisible=false。
 * 坐标换算与热区一致：left = (worldX − camera.x) × scale / dpr。不修改输入，不读写存储或日志。
 */
export function computeInworldPanels(input: InworldInput): InworldPanel[] {
  const { layout, camera, view } = input
  if (layout === undefined || input.level !== 'room' || input.roomId === null) return []
  const room = (layout.rooms ?? []).find((box) => box.roomId === input.roomId)
  // 楼层替身的房间可以没有 interior：按没有面板处理
  if (room === undefined || (room as { interior?: unknown }).interior === undefined) return []
  const info = decodeInworldInfo(input.roomRaw, input.work, room.roomId)
  const furniture = placeRoomFurniture(room)
  const frame = input.frame ?? DEFAULT_FRAME
  const k = camera.scale / (view.dpr > 0 ? view.dpr : 1)
  const compact = k < INWORLD_COMPACT_BELOW_CSS_SCALE
  const obstacles = characterObstacles(room, input, frame)
  const pending: PendingPanel[] = []
  const cellOf = (id: string): { readonly x: number; readonly y: number } | undefined => furniture.find((item) => item.id === id)
  const whiteboard = cellOf('whiteboard')
  if (whiteboard !== undefined && info.tasks.length > 0) pending.push(whiteboardPanel(cellRect(whiteboard.x, whiteboard.y, 2), info, compact))
  const stickyWall = cellOf('sticky-wall')
  if (stickyWall !== undefined && info.todos.length > 0) pending.push(stickyWallPanel(cellRect(stickyWall.x, stickyWall.y, 2), info, compact))
  const goalBar = cellOf('goal-bar')
  if (goalBar !== undefined && info.goal !== null) pending.push(goalBarPanel(cellRect(goalBar.x, goalBar.y, 2), info.goal, compact))
  for (const seat of room.seats) {
    const tool = info.tools.get(seat.botId)
    if (tool === undefined) continue
    const monitor = furniture.find((item) => item.id === 'seat-desk' && item.x === seat.x + 1 && item.y === seat.y + 1 && item.tiles.includes('monitor'))
    if (monitor === undefined) continue
    // 显示器正下方一格的行内（第四行），不压显示器与工位桌
    pending.push(monitorPanel({ x: monitor.x * TILE_PX, y: (monitor.y + 1) * TILE_PX, width: TILE_PX, height: INWORLD_MONITOR_PANEL_HEIGHT }, seat.botId, tool, compact))
  }
  const out: InworldPanel[] = []
  for (const panel of pending) {
    const anchor = toAnchor(panel.rect, camera, k, view)
    if (anchor === null) continue
    out.push({ ...panel, anchor, textVisible: !obstacles.some((box) => intersects(box, panel.rect)) })
  }
  return out
}

type Sprite = { readonly id: string; readonly floorId: string; readonly cell: { readonly x: number; readonly y: number } | null; readonly moving: boolean; readonly targetCell: { readonly x: number; readonly y: number } | null }

/** 房间里每个可见小人的身体框与状态图标框（世界源像素）：cell 落在房间包围盒内的 Bot 与 Agent，走动中跟随小人层的落点。 */
function characterObstacles(room: RoomBox, input: InworldInput, frame: { readonly width: number; readonly height: number }): InworldRect[] {
  const layout = input.layout
  if (layout === undefined) return []
  const boxes: InworldRect[] = []
  const push = (who: Sprite): void => {
    if (who.floorId !== layout.floorId || who.cell === null || !inBox(who.cell, room)) return
    const origin = spriteWorldOrigin(who, input.prevScene ?? null, input.staticFrames === true, input.stepProgress ?? 1, frame)
    if (origin === null) return
    // 身体框：小人热区与悬停高亮共用的 SPRITE_BODY（不是整帧：手臂与道具伸出的 2–4 源像素不算身体）
    boxes.push({ x: origin.x + SPRITE_BODY.x, y: origin.y + SPRITE_BODY.y, width: SPRITE_BODY.width, height: SPRITE_BODY.height })
    // 状态图标：画在帧顶正上方、横向居中（与 draw-floor 的落点一致）
    boxes.push({ x: origin.x + ((frame.width - STATUS_ICON_PX) / 2 | 0), y: origin.y - STATUS_ICON_PX, width: STATUS_ICON_PX, height: STATUS_ICON_PX })
  }
  // spriteWorldOrigin 按 who.id 在上一拍场景里找同一个 Bot：传它与热区、气泡相同的最小形状
  for (const bot of input.scene.bots) push({ id: bot.botId, floorId: bot.floorId, cell: bot.cell, moving: bot.moving, targetCell: bot.targetCell })
  for (const agent of input.scene.agents) push({ id: agent.agentId, floorId: agent.floorId, cell: agent.cell, moving: agent.moving, targetCell: null })
  return boxes
}

/** 面板的位图色块：底一整块、四边各 1 源像素边框。 */
function panelMarks(rect: InworldRect, background: InworldPaletteSlot): InworldMark[] {
  const { x, y, width, height } = rect
  const b = INWORLD_BORDER
  return [
    { rect: { x, y, width, height }, slot: background },
    { rect: { x, y, width, height: b }, slot: 'border' },
    { rect: { x, y: y + height - b, width, height: b }, slot: 'border' },
    { rect: { x, y: y + b, width: b, height: height - 2 * b }, slot: 'border' },
    { rect: { x: x + width - b, y: y + b, width: b, height: height - 2 * b }, slot: 'border' }
  ]
}

/** 面板内文字区的行：自顶边框起、到保留区之上均分。 */
function textRows(rect: InworldRect, count: number, inset: number, reserveBottom = 0): InworldRow[] {
  const top = INWORLD_BORDER
  const height = rect.height - 2 * INWORLD_BORDER - reserveBottom
  const rows: InworldRow[] = []
  for (let index = 0; index < count; index += 1) rows.push({ top: top + (index * height) / count, height: height / count, inset })
  return rows
}

/** 行内垂直居中的一块形状（世界源像素），水平离面板左缘 SHAPE_INSET。 */
function shapeInRow(rect: InworldRect, row: InworldRow, size: number): InworldRect {
  return { x: rect.x + SHAPE_INSET, y: rect.y + row.top + (row.height - size) / 2, width: size, height: size }
}

/** 实心方块：任务 active、已完成的待办、显示器工具标记。 */
function solid(marks: InworldMark[], box: InworldRect, slot: InworldPaletteSlot): void {
  marks.push({ rect: box, slot })
}

/** 空心方框（1 源像素边）：任务 review 与未完成待办的勾选框。 */
function outline(marks: InworldMark[], box: InworldRect, slot: InworldPaletteSlot): void {
  const { x, y, width, height } = box
  marks.push({ rect: { x, y, width, height: 1 }, slot }, { rect: { x, y: y + height - 1, width, height: 1 }, slot })
  marks.push({ rect: { x, y: y + 1, width: 1, height: height - 2 }, slot }, { rect: { x: x + width - 1, y: y + 1, width: 1, height: height - 2 }, slot })
}

/** 叉形（两条对角线各一源像素宽）：任务 blocked。 */
function cross(marks: InworldMark[], box: InworldRect, slot: InworldPaletteSlot): void {
  const last = box.width - 1
  for (let index = 0; index < box.width; index += 1) {
    marks.push({ rect: { x: box.x + index, y: box.y + index, width: 1, height: 1 }, slot })
    marks.push({ rect: { x: box.x + last - index, y: box.y + index, width: 1, height: 1 }, slot })
  }
}

function whiteboardPanel(rect: InworldRect, info: InworldInfo, compact: boolean): PendingPanel {
  const rows = textRows(rect, compact ? 1 : info.tasks.length + (info.taskOverflow > 0 ? 1 : 0), SHAPE_INSET + SHAPE + TEXT_GAP)
  const marks = panelMarks(rect, 'panel')
  if (!compact) {
    info.tasks.forEach((task, index) => {
      const row = rows[index]
      if (row === undefined) return
      const box = shapeInRow(rect, row, SHAPE)
      // 状态形状各异，不只靠颜色：active 实心方块、review 空心方框、blocked 叉形
      if (task.status === 'active') solid(marks, box, 'taskActive')
      else if (task.status === 'review') outline(marks, box, 'taskReview')
      else cross(marks, box, 'taskBlocked')
    })
  }
  return { kind: 'whiteboard', id: 'whiteboard', labelKey: 'whiteboard', rect, rows, marks, compact, tasks: info.tasks, overflow: info.taskOverflow }
}

function stickyWallPanel(rect: InworldRect, info: InworldInfo, compact: boolean): PendingPanel {
  const rows = textRows(rect, compact ? 1 : info.todos.length + (info.todoOverflow > 0 ? 1 : 0), SHAPE_INSET + CHECK + TEXT_GAP)
  const marks = panelMarks(rect, 'panel')
  if (!compact) {
    info.todos.forEach((todo, index) => {
      const row = rows[index]
      if (row === undefined) return
      const box = shapeInRow(rect, row, CHECK)
      // 勾选形状：已完成是实心方块，未完成是空心方框
      if (todo.done) solid(marks, box, 'done')
      else outline(marks, box, 'border')
    })
  }
  return { kind: 'sticky-wall', id: 'sticky-wall', labelKey: 'sticky-wall', rect, rows, marks, compact, todos: info.todos, overflow: info.todoOverflow }
}

function goalBarPanel(rect: InworldRect, goal: InworldGoalProgress, compact: boolean): PendingPanel {
  const hasStages = goal.stages.length > 0
  // 有阶段时面板底部留给进度条；摘要单行、或标题与进度文字两行都排在进度条之上
  const rows = textRows(rect, compact ? 1 : 2, INWORLD_BORDER, hasStages ? GOAL_PROGRESS_RESERVE : 0)
  const marks = panelMarks(rect, 'panel')
  if (hasStages) {
    const barY = rect.y + rect.height - INWORLD_BORDER - PROGRESS_BOTTOM_GAP - PROGRESS_HEIGHT
    const barX = rect.x + PROGRESS_SIDE_INSET
    const barWidth = rect.width - 2 * PROGRESS_SIDE_INSET
    const total = goal.stages.length
    goal.stages.forEach((stage, index) => {
      const x0 = barX + (index * barWidth) / total
      const x1 = barX + ((index + 1) * barWidth) / total
      // 已完成分段是 3 源像素高的条，未完成分段是居中的 1 源像素细线：形状本身区分完成状态，不只靠颜色
      if (stage.state === 'done') marks.push({ rect: { x: x0, y: barY, width: x1 - x0, height: PROGRESS_HEIGHT }, slot: 'done' })
      else marks.push({ rect: { x: x0, y: barY + 1, width: x1 - x0, height: PROGRESS_PENDING_HEIGHT }, slot: 'pending' })
    })
  }
  return { kind: 'goal-bar', id: 'goal-bar', labelKey: 'goal-bar', rect, rows, marks, compact, goal }
}

function monitorPanel(rect: InworldRect, botId: string, tool: string, compact: boolean): PendingPanel {
  const rows = textRows(rect, 1, SHAPE_INSET + SHAPE + TEXT_GAP)
  const marks = panelMarks(rect, 'monitorPanel')
  const row = rows[0]
  if (row !== undefined) solid(marks, shapeInRow(rect, row, SHAPE), 'taskActive')
  return { kind: 'monitor', id: `monitor:${botId}`, labelKey: 'monitor', botId, tool, rect, rows, marks, compact }
}

/** 全部面板的位图色块（drawFloor 的信息绘制层）。 */
export function toInworldDrawLayer(panels: readonly InworldPanel[]): InworldDrawLayer {
  return { marks: panels.flatMap((panel) => panel.marks) }
}

/**
 * 面板集合的内容签名：类别、数据、是否显示文字与摘要标记变化时才不同；锚点变化（镜头平移缩放、走动）不影响它。
 * 外壳据此决定重建文字元素还是只更新位置。
 */
export function inworldPanelsSignature(panels: readonly InworldPanel[]): string {
  return JSON.stringify(
    panels.map((panel) => {
      const base = [panel.id, panel.textVisible, panel.compact]
      if (panel.kind === 'whiteboard') return [...base, panel.tasks.map((task) => [task.id, task.goal, task.status]), panel.overflow]
      if (panel.kind === 'sticky-wall') return [...base, panel.todos.map((todo) => [todo.id, todo.text, todo.done]), panel.overflow]
      if (panel.kind === 'goal-bar') return [...base, panel.goal.title, panel.goal.stages.map((stage) => [stage.id, stage.title, stage.state]), panel.goal.currentIndex]
      return [...base, panel.botId, panel.tool]
    })
  )
}
