/**
 * 空闲踱步（scene-spec 的 states-idle-stroll，变更 electron-office-idle-stroll）：无状态的确定性规则、
 * 按规格参数推出的已摆放家具格与允许踱步的格。
 *
 * 踱步位置不另存字段：每个 tick 由 botId、段序号与 tick 重新算出是否起步、方向与步数，不读墙钟与随机数（model-scene-purity）。
 * 家具格按 states-idle-stroll 的 furnitureOrder / furniturePlacement / furnitureFit 还原摆放与省略，与渲染层
 * placeRoomFurniture / placeOpenAreaFurniture 是同一套规则（一致性由 idle-stroll.test.ts 锁定）；家具只影响踱步的允许格，
 * 不改变寻路可走性（layout-walkable）。
 */

import { type Cell, type FloorLayout, openAreaSeat, type RoomBox } from './layout'
import { type Direction, manhattan, parseDirectionList } from './pathfinding'
import { type SceneSpec, SceneSpecError } from './spec'

const RULE_ID = 'states-idle-stroll'

/** 实现支持的家具参数取值：规格写成别的写法即硬失败，不静默沿用。 */
export const IDLE_STROLL_FURNITURE_ORDER = 'plant,sofa,goal-bar,sticky-wall,seat-desk,whiteboard'
export const IDLE_STROLL_FURNITURE_PLACEMENT =
  'plant@interior.bottom-right;sofa@interior.bottom-left;goal-bar@door.x,interior.top;sticky-wall@interior.top-right;seat-desk@seat(seat.x,seat.y+1)+monitor(seat.x+1,seat.y+1);whiteboard@interior.top-left'
export const IDLE_STROLL_FURNITURE_FIT = 'inside-room-interior-not-door;priority-first-come;already-occupied-omitted;seat-desk-pair-both-or-none'
export const IDLE_STROLL_FURNITURE_EFFECT = 'exclude-placed-furniture-cells-from-stroll-only'

/** 踱步规则用到的规格参数，构造时一次性从场景规格读取。 */
export interface IdleStrollRules {
  /** 多少 tick 为一段。 */
  readonly intervalTicks: number
  readonly minSteps: number
  readonly maxSteps: number
  /** 方向表：哈希的 directionShift 位段对表长取模得到踱步方向。 */
  readonly directionOrder: readonly Direction[]
  readonly directionShift: number
  readonly stepsShift: number
  /** 广场踱步离自己工位的最大曼哈顿距离。 */
  readonly openAreaRadius: number
}

function positiveParam(spec: SceneSpec, param: string): number {
  const value = spec.int('states', RULE_ID, param)
  if (value < 1) throw new SceneSpecError(`场景规格规则 ${RULE_ID} 的参数 ${param} 必须是正整数，实际为 ${value}`)
  return value
}

function nonNegativeParam(spec: SceneSpec, param: string): number {
  const value = spec.int('states', RULE_ID, param)
  if (value < 0) throw new SceneSpecError(`场景规格规则 ${RULE_ID} 的参数 ${param} 不能为负，实际为 ${value}`)
  return value
}

/** 从场景规格读出踱步规则；哈希、编码、起步奇偶、方向表与家具参数只支持登记的取值，取值改成实现没跟上是硬失败。 */
export function readIdleStrollRules(spec: SceneSpec): IdleStrollRules {
  const supported = (param: string, expected: string): void => spec.assertSupported('states', RULE_ID, param, expected)
  supported('hash', 'fnv1a32')
  supported('hashEncoding', 'utf8')
  supported('hashInput', 'botId:segmentIndex')
  supported('startParity', 'even')
  supported('furnitureOrder', IDLE_STROLL_FURNITURE_ORDER)
  supported('furniturePlacement', IDLE_STROLL_FURNITURE_PLACEMENT)
  supported('furnitureFit', IDLE_STROLL_FURNITURE_FIT)
  supported('furnitureEffect', IDLE_STROLL_FURNITURE_EFFECT)
  const intervalTicks = positiveParam(spec, 'intervalTicks')
  const minSteps = positiveParam(spec, 'minSteps')
  const maxSteps = positiveParam(spec, 'maxSteps')
  if (maxSteps < minSteps) throw new SceneSpecError(`场景规格规则 ${RULE_ID} 的 maxSteps 不能小于 minSteps，实际为 ${maxSteps} 与 ${minSteps}`)
  const directionShift = nonNegativeParam(spec, 'directionShift')
  const stepsShift = nonNegativeParam(spec, 'stepsShift')
  for (const [param, value] of [
    ['directionShift', directionShift],
    ['stepsShift', stepsShift]
  ] as const) {
    if (value > 31) throw new SceneSpecError(`场景规格规则 ${RULE_ID} 的参数 ${param} 必须在 0 到 31 之间，实际为 ${value}`)
  }
  const openAreaRadius = nonNegativeParam(spec, 'openAreaRadius')
  const directionOrder = parseDirectionList(spec.list('states', RULE_ID, 'directionOrder'), `${RULE_ID}.directionOrder`)
  if (directionOrder.length !== 4 || new Set(directionOrder).size !== 4) {
    throw new SceneSpecError(`场景规格规则 ${RULE_ID} 的 directionOrder 必须是 up、right、down、left 各一次，实际为 ${directionOrder.join(',')}`)
  }
  return { intervalTicks, minSteps, maxSteps, directionOrder, directionShift, stepsShift, openAreaRadius }
}

/** UTF-8 字节流的 FNV-1a 32 位哈希，结果为无符号 32 位整数（hash=fnv1a32、hashEncoding=utf8）。 */
export function fnv1a32(text: string): number {
  let hash = 0x811c9dc5
  for (const byte of new TextEncoder().encode(text)) {
    hash = (Math.imul((hash ^ byte) >>> 0, 0x01000193) >>> 0) >>> 0
  }
  return hash >>> 0
}

/** 某 Bot 在某个 tick 的踱步计划：全部由 botId 与 tick 决定，同一输入恒有同一结果。 */
export interface StrollPlan {
  /** 段序号 = floor(tick / intervalTicks)。 */
  readonly segment: number
  /** fnv1a32(botId + ":" + 段序号)。 */
  readonly hash: number
  /** 本段是否起步：哈希为偶数才起步。 */
  readonly starts: boolean
  /** 本 tick 是否是踱步 tick：起步，且 tick % intervalTicks 小于本段步数。 */
  readonly walking: boolean
  readonly direction: Direction
  /** 本段步数：minSteps 加哈希 stepsShift 位段对（maxSteps - minSteps + 1）取模。 */
  readonly steps: number
}

export function strollPlan(rules: IdleStrollRules, botId: string, tick: number): StrollPlan {
  const segment = Math.floor(tick / rules.intervalTicks)
  const hash = fnv1a32(`${botId}:${segment}`)
  const starts = hash % 2 === 0
  const steps = rules.minSteps + ((hash >>> rules.stepsShift) % (rules.maxSteps - rules.minSteps + 1))
  const direction = rules.directionOrder[(hash >>> rules.directionShift) % rules.directionOrder.length] as Direction
  return { segment, hash, starts, walking: starts && tick % rules.intervalTicks < steps, direction, steps }
}

interface RectLike {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

function inRect(cell: Cell, rect: RectLike): boolean {
  return cell.x >= rect.x && cell.x < rect.x + rect.width && cell.y >= rect.y && cell.y < rect.y + rect.height
}

function sameCell(a: Cell, b: Cell): boolean {
  return a.x === b.x && a.y === b.y
}

interface FurnitureGroup {
  readonly id: string
  /** 一组不可分割的目标格：单件家具一格，工位桌与显示器两格，整组都可用才落定。 */
  readonly cells: readonly Cell[]
}

/**
 * 按保留优先级逐组分配格子（furnitureFit=priority-first-come、already-occupied-omitted、seat-desk-pair-both-or-none）：
 * 一组内的每一格都通过 free 检查且未被占用才整组落定，任一格不通过则整组省略、一格也不占。
 */
function allocateFurniture(groupsByPriority: readonly FurnitureGroup[], free: (cell: Cell) => boolean): Cell[] {
  const occupied = new Set<string>()
  const placed: Cell[] = []
  for (const group of groupsByPriority) {
    if (!group.cells.every((cell) => free(cell) && !occupied.has(`${cell.x},${cell.y}`))) continue
    for (const cell of group.cells) {
      occupied.add(`${cell.x},${cell.y}`)
      placed.push(cell)
    }
  }
  return placed
}

/**
 * 一间房按 furniturePlacement 的候选组（按 furnitureOrder 排优先级）：绿植在内部右下、沙发在内部左下、目标条在门同列的内部顶行、
 * 便签墙在内部右上、每个工位正下方一格工位桌加桌右侧一格显示器、白板在内部左上。
 */
function roomFurnitureGroups(room: RoomBox): FurnitureGroup[] {
  const ix = room.interior.x
  const iy = room.interior.y
  const w = room.interior.width
  const h = room.interior.height
  return [
    { id: 'plant', cells: [{ x: ix + w - 1, y: iy + h - 1 }] },
    { id: 'sofa', cells: [{ x: ix, y: iy + h - 1 }] },
    { id: 'goal-bar', cells: [{ x: room.door.x, y: iy }] },
    { id: 'sticky-wall', cells: [{ x: ix + w - 1, y: iy }] },
    ...room.seats.map((seat) => ({ id: 'seat-desk', cells: [{ x: seat.x, y: seat.y + 1 }, { x: seat.x + 1, y: seat.y + 1 }] })),
    { id: 'whiteboard', cells: [{ x: ix, y: iy }] }
  ]
}

/** 一间房已摆放的家具格：目标格须在房间内部且不是门格（furnitureFit=inside-room-interior-not-door）。 */
export function roomFurnitureCells(room: RoomBox): readonly Cell[] {
  return allocateFurniture(
    roomFurnitureGroups(room),
    (cell) => inRect(cell, room.interior) && !(cell.x === room.door.x && cell.y === room.door.y)
  )
}

/** 开放工位区已摆放的家具格：每个开放区座位正下方一格工位桌加桌右侧一格显示器，两格都须落在开放区内。 */
export function openAreaFurnitureCells(layout: FloorLayout): readonly Cell[] {
  const groups: FurnitureGroup[] = []
  for (let index = 0; index < layout.openSeatCount; index++) {
    const seat = openAreaSeat(layout, index)
    if (seat === null) continue
    groups.push({ id: 'open-seat-desk', cells: [{ x: seat.x, y: seat.y + 1 }, { x: seat.x + 1, y: seat.y + 1 }] })
  }
  return allocateFurniture(groups, (cell) => inRect(cell, layout.openArea))
}

/**
 * 建筑内允许踱步的格：目标房间内部的地板格，排除该房间全部工位、访客位所在的内部顶行与已摆放的家具格。
 * 踱步资格里的「上一拍在允许格」也用它判断。
 */
export function isStrollAllowedRoomCell(room: RoomBox, cell: Cell): boolean {
  if (!inRect(cell, room.interior)) return false
  if (cell.y === room.interior.y) return false
  if (room.seats.some((seat) => sameCell(seat, cell))) return false
  return !roomFurnitureCells(room).some((furniture) => sameCell(furniture, cell))
}

/**
 * 广场允许踱步的格：开放区内距自己工位曼哈顿距离不超过半径的格，排除全部开放工位（Bot 与 Agent）与已摆放的广场家具格。
 * 没有工位（seat 为 null）的 Bot 没有允许格。
 */
export function isStrollAllowedOpenCell(layout: FloorLayout, seat: Cell | null, cell: Cell, radius: number): boolean {
  if (seat === null || !inRect(cell, layout.openArea) || manhattan(cell, seat) > radius) return false
  for (let index = 0; index < layout.openSeatCount; index++) {
    const openSeat = openAreaSeat(layout, index)
    if (openSeat !== null && sameCell(openSeat, cell)) return false
  }
  return !openAreaFurnitureCells(layout).some((furniture) => sameCell(furniture, cell))
}
