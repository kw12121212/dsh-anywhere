/**
 * 网格 A 星寻路（scene-spec 的 pathfinding 分区）：全部街区与广场共用一张小镇地图，
 * 跨街区移动也在同一张地图上逐 tick 沿道路走（pathfinding-cross-block），没有跨层入口格。
 *
 * 全部参数从场景规格读取，实现只支持的取值用 assertSupported 锁定（scene-spec-single-source、scene-supported-values-asserted）。
 */

import { type Cell, type FloorLayout, isWalkable } from './layout'
import { type SceneSpec, SceneSpecError } from './spec'

export type Direction = 'up' | 'right' | 'down' | 'left'

export const DIRECTION_DELTAS: Readonly<Record<Direction, Cell>> = {
  up: { x: 0, y: -1 },
  right: { x: 1, y: 0 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 }
}

const VALID_DIRECTIONS = new Set<string>(['up', 'right', 'down', 'left'])

/** 寻路用到的规格参数，构造时一次性从场景规格读取。 */
export interface PathfindingRules {
  readonly stepCost: number
  readonly neighborOrder: readonly Direction[]
  readonly firstInsertion: number
}

export function parseDirectionList(raw: readonly string[], label: string): readonly Direction[] {
  if (raw.length === 0) throw new SceneSpecError(`${label} 不能为空`)
  for (const item of raw) {
    if (!VALID_DIRECTIONS.has(item)) throw new SceneSpecError(`${label} 包含不支持的方向：${item}`)
  }
  return raw as readonly Direction[]
}

/** 从场景规格读出寻路用的全部参数；实现只支持的取值用 assertSupported 锁定。 */
export function readPathfindingRules(spec: SceneSpec): PathfindingRules {
  spec.assertSupported('pathfinding', 'pathfinding-astar', 'connectivity', 'four')
  spec.assertSupported('pathfinding', 'pathfinding-heuristic', 'heuristic', 'manhattan')
  spec.assertSupported('pathfinding', 'pathfinding-tie-break', 'tieBreak', 'f,h,insertion')
  spec.assertSupported('pathfinding', 'pathfinding-parent-update', 'closedReopen', 'never')
  spec.assertSupported('pathfinding', 'pathfinding-parent-update', 'parentUpdate', 'strictly-better-only')
  spec.assertSupported('pathfinding', 'pathfinding-path-form', 'includesStart', 'true')
  spec.assertSupported('pathfinding', 'pathfinding-path-form', 'includesGoal', 'true')
  spec.assertSupported('pathfinding', 'pathfinding-goal-unreachable', 'behavior', 'wait-and-retry')
  spec.assertSupported('pathfinding', 'pathfinding-cross-block', 'movement', 'town-map-step')
  spec.assertSupported('pathfinding', 'pathfinding-cross-block', 'floorSwitch', 'target-block')
  spec.assertSupported('pathfinding', 'pathfinding-cross-block', 'teleport', 'none')
  return {
    stepCost: spec.int('pathfinding', 'pathfinding-astar', 'stepCost'),
    neighborOrder: parseDirectionList(spec.list('pathfinding', 'pathfinding-neighbor-order', 'neighborOrder'), 'pathfinding-neighbor-order.neighborOrder'),
    firstInsertion: spec.int('pathfinding', 'pathfinding-insertion-order', 'firstInsertion')
  }
}

export function manhattan(a: Cell, b: Cell): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y)
}

export function cellKey(x: number, y: number): number {
  return (y << 16) ^ x
}

/** 相邻两格的位移方向；不相邻或重合时返回 null。 */
export function directionBetween(from: Cell, to: Cell): Direction | null {
  const dx = to.x - from.x
  const dy = to.y - from.y
  if (dx === 0 && dy === -1) return 'up'
  if (dx === 1 && dy === 0) return 'right'
  if (dx === 0 && dy === 1) return 'down'
  if (dx === -1 && dy === 0) return 'left'
  return null
}

interface Node {
  readonly x: number
  readonly y: number
  g: number
  readonly h: number
  f: number
  readonly insertion: number
  parent: Node | null
  closed: boolean
}

/**
 * 确定性网格 A 星寻路：
 * - 四邻接，按 rules.neighborOrder 展开
 * - 启发式为曼哈顿距离
 * - 开放集出队按 (f, h, insertion) 升序打破平局
 * - 同一节点被重复发现时保留最小 insertion，只有严格更小代价才更新父节点
 * - 出队后永不重入开放集
 * - 不可达或起终点不可走时返回 null（pathfinding-goal-unreachable）
 */
export function findPath(rules: PathfindingRules, layout: FloorLayout, start: Cell, goal: Cell): readonly Cell[] | null {
  if (!isWalkable(layout, start.x, start.y) || !isWalkable(layout, goal.x, goal.y)) return null
  if (start.x === goal.x && start.y === goal.y) return [{ x: start.x, y: start.y }]

  const nodes = new Map<number, Node>()
  const open: Node[] = []
  let nextInsertion = rules.firstInsertion

  const startH = manhattan(start, goal)
  const startNode: Node = {
    x: start.x,
    y: start.y,
    g: 0,
    h: startH,
    f: startH,
    insertion: nextInsertion++,
    parent: null,
    closed: false
  }
  nodes.set(cellKey(start.x, start.y), startNode)
  open.push(startNode)

  while (open.length > 0) {
    // 选出 (f, h, insertion) 最小的节点出队
    let bestIdx = 0
    for (let i = 1; i < open.length; i++) {
      const a = open[i]!
      const b = open[bestIdx]!
      if (a.f < b.f || (a.f === b.f && (a.h < b.h || (a.h === b.h && a.insertion < b.insertion)))) {
        bestIdx = i
      }
    }
    const current = open[bestIdx]!
    open[bestIdx] = open[open.length - 1]!
    open.pop()
    current.closed = true

    if (current.x === goal.x && current.y === goal.y) {
      const path: Cell[] = []
      let cursor: Node | null = current
      while (cursor !== null) {
        path.push({ x: cursor.x, y: cursor.y })
        cursor = cursor.parent
      }
      path.reverse()
      return path
    }

    for (const dir of rules.neighborOrder) {
      const delta = DIRECTION_DELTAS[dir]
      const nx = current.x + delta.x
      const ny = current.y + delta.y
      if (!isWalkable(layout, nx, ny)) continue
      const key = cellKey(nx, ny)
      const tentativeG = current.g + rules.stepCost
      const existing = nodes.get(key)
      if (existing === undefined) {
        const h = manhattan({ x: nx, y: ny }, goal)
        const node: Node = {
          x: nx,
          y: ny,
          g: tentativeG,
          h,
          f: tentativeG + h,
          insertion: nextInsertion++,
          parent: current,
          closed: false
        }
        nodes.set(key, node)
        open.push(node)
      } else if (!existing.closed && tentativeG < existing.g) {
        existing.g = tentativeG
        existing.f = tentativeG + existing.h
        existing.parent = current
      }
    }
  }

  return null
}
