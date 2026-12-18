/**
 * 玩家化身（pixel-office-player-avatar）的渲染层纯逻辑：不依赖 DOM、Electron 与 React。
 * 化身状态只存在渲染层（不进 Scene 与 encodeScene，golden 不变）：出生在广场开放区中心格；
 * 点击可走格沿 A* 路径逐格走（每步 BEAT_MS），方向键 / WASD 单格移动，移动中再按键忽略；只按可走格碰撞，
 * 不参与 Bot 的冲突结算；位置与所在建筑按主机存本机，恢复与布局变化时按当前布局重新校验；
 * 相邻格交互走通用登记表（村民 + 未来的交互物），提示与确认复用热区的 HitAction。
 */
import { isWalkable, type Cell, type FloorLayout } from '../../main/scene/layout'
import { DIRECTION_DELTAS, directionBetween, findPath, type Direction, type PathfindingRules } from '../../main/scene/pathfinding'
import type { Scene } from '../../main/scene/scene'
import { codepointCompare } from '../../main/scene/spec'
import { availableWidth, clampFrame, type CameraFrame, type FramingRect } from './camera'
import { isIndoors } from './draw-town'
import type { ShellStrings } from './i18n'
import type { HitAction } from './scene-hit-targets'

export type AvatarDirection = Direction
export const BEAT_MS = 150
/** 持久化坐标的上界（与主进程 pixel-avatar 的校验同一口径）。 */
export const AVATAR_MAX_COORD = 10000

/** 按主机存本机的化身状态：格与所在建筑（室外为 null）。 */
export interface AvatarSaved {
  readonly cell: Cell
  readonly roomId: string | null
}

/** 一步移动：从 from 到 to 的相邻格与朝向。 */
export interface AvatarStep {
  readonly from: Cell
  readonly to: Cell
  readonly direction: AvatarDirection
}

/** 化身的运行态（渲染层 ref）：逻辑终点在移动中是队列最后一个 to，否则是 cell。 */
export interface AvatarRuntime {
  cell: Cell
  facing: AvatarDirection
  moving: boolean
  roomId: string | null
  /** 尚未走完的步（第一项是正在走的一步）。 */
  path: AvatarStep[]
  stepStartedAt: number | null
}

/** 相邻格可交互物：提示词条与确认时要执行的、与热区相同的动作。 */
export interface AvatarInteractable {
  readonly id: string
  readonly cell: Cell
  readonly prompt: keyof ShellStrings
  readonly action: HitAction
}

/** 未来的交互物（公告栏、日历牌、作物等）登记在这里；本变更为空，机制由单测以样例验证。 */
export const AVATAR_EXTRA_INTERACTABLES: readonly AvatarInteractable[] = []

const inRect = (cell: Cell, rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }): boolean =>
  cell.x >= rect.x && cell.x < rect.x + rect.width && cell.y >= rect.y && cell.y < rect.y + rect.height

const inBounds = (layout: FloorLayout, cell: Cell): boolean => cell.x >= 0 && cell.y >= 0 && cell.x < layout.width && cell.y < layout.height

const isCoord = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= AVATAR_MAX_COORD

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** 出生点：广场开放区中心格。 */
/** 布局带广场与房间包围盒时才能承载化身：缺这两项的（半成品布局、只给镜头用的布局替身）不画化身、不响应输入。 */
export function avatarLayoutUsable(layout: FloorLayout | undefined): layout is FloorLayout {
  return layout !== undefined && layout.openArea !== undefined && Array.isArray(layout.rooms)
}

export function spawnAvatarCell(layout: FloorLayout): Cell {
  const area = layout.openArea
  return { x: area.x + Math.floor((area.width - 1) / 2), y: area.y + Math.floor((area.height - 1) / 2) }
}

/** 格所在的建筑：在房间内部或正好是门格时返回 roomId，否则 null（室外）。 */
export function avatarRoomOfCell(layout: FloorLayout, cell: Cell): string | null {
  for (const room of layout.rooms) {
    if (inRect(cell, room.interior) || (cell.x === room.door.x && cell.y === room.door.y)) return room.roomId
  }
  return null
}

/** 持久化记录的严格校验：恰含 cell{x,y} 与 roomId，坐标为 0..10000 的整数，roomId 为非空字符串或 null；否则 null。 */
export function sanitizeAvatarSaved(raw: unknown): AvatarSaved | null {
  if (!isPlainObject(raw) || Object.keys(raw).length !== 2 || !('cell' in raw) || !('roomId' in raw)) return null
  const cell = raw.cell
  if (!isPlainObject(cell) || Object.keys(cell).length !== 2 || !('x' in cell) || !('y' in cell)) return null
  if (!isCoord(cell.x) || !isCoord(cell.y)) return null
  const roomId = raw.roomId
  if (roomId !== null && (typeof roomId !== 'string' || roomId.length === 0)) return null
  return { cell: { x: cell.x, y: cell.y }, roomId }
}

/** 恢复：记录合法、格在当前布局可走且 roomId 与当前布局一致才采用，否则回广场中心与室外。 */
export function restoreAvatar(layout: FloorLayout, saved: AvatarSaved | null): AvatarSaved {
  if (saved !== null && inBounds(layout, saved.cell) && isWalkable(layout, saved.cell.x, saved.cell.y) && saved.roomId === avatarRoomOfCell(layout, saved.cell)) {
    return { cell: { x: saved.cell.x, y: saved.cell.y }, roomId: saved.roomId }
  }
  return { cell: spawnAvatarCell(layout), roomId: null }
}

const steps = (start: Cell, rest: readonly Cell[]): AvatarStep[] => {
  const out: AvatarStep[] = []
  let from = start
  for (const to of rest) {
    const direction = directionBetween(from, to)
    if (direction === null) return out
    out.push({ from, to, direction })
    from = to
  }
  return out
}

/**
 * 点击寻路：目标越界或不可走返回 null；从当前逻辑终点（移动中取队列最后一个 to，否则 cell）用 findPath 求路，
 * 去掉起点后替换尚未开始的剩余队列（正在走的一步保留）；不可达返回 null。
 */
export function planClickMove(rules: PathfindingRules, layout: FloorLayout, runtime: AvatarRuntime, target: Cell): AvatarStep[] | null {
  if (!inBounds(layout, target) || !isWalkable(layout, target.x, target.y)) return null
  const walking = runtime.moving && runtime.path.length > 0
  const start = walking ? runtime.path[runtime.path.length - 1]!.to : runtime.cell
  const path = findPath(rules, layout, start, target)
  if (path === null) return null
  return [...(walking ? runtime.path.slice(0, 1) : []), ...steps(start, path.slice(1))]
}

/** 键盘单步：移动中忽略（返回 null）；否则邻格可走时生成单步路径，不可走返回 null。 */
export function planKeyboardMove(layout: FloorLayout, runtime: AvatarRuntime, direction: AvatarDirection): AvatarStep[] | null {
  if (runtime.moving) return null
  const delta = DIRECTION_DELTAS[direction]
  const to = { x: runtime.cell.x + delta.x, y: runtime.cell.y + delta.y }
  if (!inBounds(layout, to) || !isWalkable(layout, to.x, to.y)) return null
  return [{ from: runtime.cell, to, direction }]
}

export interface AvatarAdvance {
  /** 当前这一步的进度 0..1（没有在走的步时为 1）。 */
  readonly progress: number
  /** 正在走的步的起点格（插值用），没有时为 null。 */
  readonly prevCell: Cell | null
  /** 这一步是否让所在建筑发生变化（供门格进出建筑判定）。 */
  readonly roomChanged: boolean
}

/** 推进一步：每步 BEAT_MS；进度钳到 [0,1]。走完一步后 cell=to、facing=移动方向、roomId 重算；路径剩余就开始下一步。 */
export function advanceAvatar(runtime: AvatarRuntime, now: number, layout: FloorLayout): AvatarAdvance {
  const step = runtime.path[0]
  if (step === undefined || runtime.stepStartedAt === null) return { progress: 1, prevCell: null, roomChanged: false }
  const elapsed = now - runtime.stepStartedAt
  const progress = Math.min(1, Math.max(0, elapsed / BEAT_MS))
  if (progress < 1) return { progress, prevCell: step.from, roomChanged: false }
  const before = runtime.roomId
  runtime.cell = step.to
  runtime.facing = step.direction
  runtime.roomId = avatarRoomOfCell(layout, step.to)
  runtime.path.shift()
  if (runtime.path.length > 0) runtime.stepStartedAt = now - Math.min(Math.max(elapsed - BEAT_MS, 0), BEAT_MS)
  else {
    runtime.moving = false
    runtime.stepStartedAt = null
  }
  return { progress: 1, prevCell: step.from, roomChanged: before !== runtime.roomId }
}

/**
 * 镜头柔跟：保持当前 scale，把化身格中心平移到视口中心（水平方向在扣除对话框 inset 的可用区内）并钳到边界；
 * 再按 progress 在当前帧与目标帧之间线性插值 x / y 后重新钳制。内容不大于视口时钳制的居中结果与当前帧一致。
 */
export function avatarFollowFrame(
  current: CameraFrame,
  avatarCellCentreWorld: { readonly x: number; readonly y: number },
  bounds: FramingRect,
  viewW: number,
  viewH: number,
  minScale: number,
  insetRight = 0,
  progress = 1
): CameraFrame {
  const scale = current.scale
  const target = clampFrame({ x: avatarCellCentreWorld.x - availableWidth(viewW, insetRight) / (2 * scale), y: avatarCellCentreWorld.y - viewH / (2 * scale), scale }, bounds, viewW, viewH, minScale, insetRight)
  return clampFrame({ x: current.x + (target.x - current.x) * progress, y: current.y + (target.y - current.y) * progress, scale }, bounds, viewW, viewH, minScale, insetRight)
}

/** 相邻格交互：取曼哈顿距离恰为 1 的候选里 y 升序、x 升序、id 码点序最小的一项；同格不相邻。 */
export function findAdjacentInteractable<T extends AvatarInteractable>(avatarCell: Cell, interactables: readonly T[]): T | null {
  let best: T | null = null
  for (const item of interactables) {
    if (Math.abs(item.cell.x - avatarCell.x) + Math.abs(item.cell.y - avatarCell.y) !== 1) continue
    if (best === null || item.cell.y < best.cell.y || (item.cell.y === best.cell.y && (item.cell.x < best.cell.x || (item.cell.x === best.cell.x && codepointCompare(item.id, best.id) < 0)))) best = item
  }
  return best
}

/** 当前取景：overview 为小镇全景（含 Bot 私聊仍画全景的情形），room 为建筑内部。 */
export interface AvatarView {
  readonly level: 'overview' | 'room'
  readonly roomId: string | null
}

/**
 * 当前取景可见的村民登记为相邻交互物（动作与热区相同：open-bot），再叠加未来的交互物 extras。
 * 小镇全景取 cell 非 null 且不在任何建筑包围盒内的 Bot 与 Agent；建筑内部取所在楼层且在房间包围盒内的小人。
 */
export function villagerInteractables(scene: Scene, layout: FloorLayout | undefined, view: AvatarView, extras: readonly AvatarInteractable[] = AVATAR_EXTRA_INTERACTABLES): AvatarInteractable[] {
  if (layout === undefined) return []
  const room = view.level === 'overview' || view.roomId === null ? undefined : layout.rooms.find((box) => box.roomId === view.roomId)
  const visible = (who: { readonly floorId: string; readonly cell: Cell | null }): who is { readonly floorId: string; readonly cell: Cell } =>
    who.cell !== null && (room === undefined ? !isIndoors(layout, who.cell) : who.floorId === layout.floorId && inRect(who.cell, room))
  const out: AvatarInteractable[] = []
  for (const bot of scene.bots) if (visible(bot)) out.push({ id: bot.botId, cell: bot.cell, prompt: 'avatarTalk', action: { type: 'open-bot', botId: bot.botId } })
  for (const agent of scene.agents) if (visible(agent)) out.push({ id: agent.agentId, cell: agent.cell, prompt: 'avatarTalk', action: { type: 'open-bot', botId: agent.agentId } })
  return [...out, ...extras]
}
