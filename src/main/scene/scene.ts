/**
 * 一个 tick 的场景：把场景模型、布局、状态、外观与逐 tick 走动/冲突错位合成小人记录（model-scene-purity）。
 *
 * 场景是 state、live、上一场景与 tick 的纯函数：不读取墙钟时间、随机数、环境变量或平台库，
 * 同一组输入与同一 tick 必须产出逐项相同的场景。
 * - 首帧（previous === null）：所有小人直接位于家或当前所在房间的目标格（visiting-first-scene）。
 * - 后续 tick（previous !== null）：按 visiting-priority 确定目标房间与目标格，
 *   按 conflict-processing-order 依次执行跨层切换或网格 A 星寻路与冲突错位结算。
 */

import { type Appearance, agentAppearance, botAppearance } from './appearance'
import type { Atlas } from './atlas'
import { asArray, asBoolean, asInteger, asObject, nonEmptyString } from './json'
import { type Cell, type FloorLayout, type LayoutRules, isWalkable, layoutFloor, openAreaSeat, readLayoutRules, seatOf, visitorCell } from './layout'
import { buildSceneModel, type Home, type SceneAgent, type SceneModel } from './model'
import {
  cellKey,
  DIRECTION_DELTAS,
  type Direction,
  directionBetween,
  findPath,
  parseDirectionList,
  readPathfindingRules
} from './pathfinding'
import { byCodepoint, type SceneSpec, sortedDistinct } from './spec'
import { type AgentStatus, type BotStatus, StatusContext } from './states'

/** 场景中每个小人的记录，字段集合固定为这十三项（states-scene-bot-shape）。 */
export interface SceneBot {
  readonly botId: string
  readonly floorId: string
  readonly cell: Cell | null
  readonly facing: string
  readonly status: BotStatus
  readonly moving: boolean
  readonly speaking: boolean
  readonly targetCell: Cell | null
  readonly waitTicks: number
  readonly doneSeen: ReadonlyMap<string, number>
  readonly homeRoomId: string | null
  readonly currentRoomId: string | null
  readonly memberRoomIds: readonly string[]
}

/** 场景 agents 数组中每个 Agent 小人的记录，字段集合固定为这六项（states-scene-agent-shape）。 */
export interface SceneAgentSprite {
  readonly agentId: string
  readonly floorId: string
  readonly cell: Cell | null
  readonly facing: string
  readonly moving: boolean
  readonly status: AgentStatus
}

export interface PreviousSceneSnapshot {
  readonly tick: number
  readonly bots: readonly SceneBot[]
}

export interface Scene {
  readonly tick: number
  readonly model: SceneModel
  readonly layoutRules: LayoutRules
  /** 楼层 id 到格布局。 */
  readonly layouts: ReadonlyMap<string, FloorLayout>
  /** 按 botId 码点字典序升序。 */
  readonly bots: readonly SceneBot[]
  /** 按 agentId 码点字典序升序。 */
  readonly agents: readonly SceneAgentSprite[]
  /** 该 Bot 在本场景的外观。 */
  appearanceOf(botId: string): Appearance
  /** 该 Agent 小人在本场景的外观。 */
  agentAppearanceOf(agentId: string): Appearance
}

interface ConflictRules {
  readonly waitIncrement: number
  readonly maxWaitTicks: number
  readonly sidestepOrder: readonly Direction[]
}

function readConflictRules(spec: SceneSpec): ConflictRules {
  spec.assertSupported('conflict', 'conflict-processing-order', 'order', 'bot-id-codepoint-asc')
  spec.assertSupported('conflict', 'conflict-seat-exclusivity', 'seatOwner', 'first-assigned')
  spec.assertSupported('conflict', 'conflict-occupancy-scope', 'scope', 'per-floor')
  spec.assertSupported('visiting', 'visiting-priority', 'priority', 'delegation,work-room-change,joined-room,removed-from-room')
  return {
    waitIncrement: spec.int('conflict', 'conflict-occupied-cell', 'waitIncrement'),
    maxWaitTicks: spec.int('conflict', 'conflict-sidestep', 'maxWaitTicks'),
    sidestepOrder: parseDirectionList(spec.list('conflict', 'conflict-sidestep', 'sidestepOrder'), 'conflict-sidestep.sidestepOrder')
  }
}

function parseCell(raw: unknown): Cell | null {
  const obj = asObject(raw)
  if (obj === null) return null
  const x = asInteger(obj.x)
  const y = asInteger(obj.y)
  return x === null || y === null ? null : { x, y }
}

/** 解析夹具中的 previous-scene.json 为 buildScene 可消费的上一场景快照。 */
export function parsePreviousScene(raw: unknown): PreviousSceneSnapshot | null {
  const root = asObject(raw)
  if (root === null) return null
  const tick = asInteger(root.tick) ?? 0
  const bots: SceneBot[] = []
  for (const item of asArray(root.bots) ?? []) {
    const obj = asObject(item)
    const botId = nonEmptyString(obj?.botId)
    const floorId = nonEmptyString(obj?.floorId)
    if (obj === null || botId === null || floorId === null) continue
    const doneSeen = new Map<string, number>()
    const rawDone = asObject(obj.doneSeen)
    if (rawDone !== null) {
      for (const [k, v] of Object.entries(rawDone)) {
        const n = asInteger(v)
        if (n !== null) doneSeen.set(k, n)
      }
    }
    const memberRoomIds = sortedDistinct(
      (asArray(obj.memberRoomIds) ?? []).map((id) => nonEmptyString(id)).filter((id): id is string => id !== null)
    )
    bots.push({
      botId,
      floorId,
      cell: parseCell(obj.cell),
      facing: nonEmptyString(obj.facing) ?? 'down',
      status: (nonEmptyString(obj.status) ?? 'idle') as BotStatus,
      moving: asBoolean(obj.moving) ?? false,
      speaking: asBoolean(obj.speaking) ?? false,
      targetCell: parseCell(obj.targetCell),
      waitTicks: asInteger(obj.waitTicks) ?? 0,
      doneSeen,
      homeRoomId: nonEmptyString(obj.homeRoomId),
      currentRoomId: nonEmptyString(obj.currentRoomId),
      memberRoomIds
    })
  }
  return { tick, bots }
}

/** 把单个场景编码为可序列化、键序按码点字典序的纯 JSON 对象（用于 golden 快照冻结与断言）。 */
export function encodeScene(scene: Scene): Record<string, unknown> {
  const cell = (c: Cell | null): Record<string, unknown> | null => (c === null ? null : { x: c.x, y: c.y })
  return {
    agents: scene.agents.map((agent) => ({
      agentId: agent.agentId,
      cell: cell(agent.cell),
      facing: agent.facing,
      floorId: agent.floorId,
      moving: agent.moving,
      status: agent.status
    })),
    bots: scene.bots.map((bot) => {
      const doneEntries = [...bot.doneSeen.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      return {
        botId: bot.botId,
        cell: cell(bot.cell),
        currentRoomId: bot.currentRoomId,
        doneSeen: Object.fromEntries(doneEntries),
        facing: bot.facing,
        floorId: bot.floorId,
        homeRoomId: bot.homeRoomId,
        memberRoomIds: [...bot.memberRoomIds],
        moving: bot.moving,
        speaking: bot.speaking,
        status: bot.status,
        targetCell: cell(bot.targetCell),
        waitTicks: bot.waitTicks
      }
    }),
    floors: scene.model.floors.map((floor) => ({
      floorId: floor.floorId,
      index: floor.index,
      name: floor.name
    })),
    tick: scene.tick
  }
}

/**
 * 构建场景。state 与 live 是两份原始对象的 value（不含 ok 与 value 信封）；
 * 应用内只有 live 键并入顶层的合并全量对象时把 live 传 null。previous 是上一场景，首帧传 null。
 */
export function buildScene(
  spec: SceneSpec,
  atlas: Atlas,
  state: unknown,
  live: unknown | null,
  previous: PreviousSceneSnapshot | null,
  tick: number
): Scene {
  const model = buildSceneModel(spec, state)
  const status = new StatusContext(spec, state, live, model.rooms)
  const rules = readLayoutRules(spec)
  const pathRules = readPathfindingRules(spec)
  const conflictRules = readConflictRules(spec)
  const defaultFacing = spec.string('states', 'states-moving', 'defaultFacing')
  const openFloorId = model.openFloorId
  const openSeatCount = model.openMembers.length + model.agents.length
  const layouts = new Map<string, FloorLayout>(
    model.floors.map((floor) => [
      floor.floorId,
      layoutFloor(
        rules,
        floor.floorId,
        model.rooms.filter((room) => room.floorId === floor.floorId),
        floor.floorId === openFloorId ? openSeatCount : 0
      )
    ])
  )

  const roomIds = new Set(model.rooms.map((room) => room.roomId))
  const previousBots = new Map((previous?.bots ?? []).map((bot) => [bot.botId, bot]))

  // 目标房间判定：首帧按 model-current-room；有上一场景时按 visiting-priority（delegation → work-room-change → joined-room → removed-from-room → 默认）。
  const targetRoomOf = new Map<string, string | null>()
  for (const bot of model.botFacts) {
    const botId = bot.botId
    const homeRoomId = model.homeOf.get(botId)?.roomId ?? null
    const previousBot = previousBots.get(botId)
    if (previous === null || previousBot === undefined) {
      targetRoomOf.set(botId, status.currentRoomId(botId, roomIds, homeRoomId))
      continue
    }
    const delegated = status.delegatedRoomId(botId, roomIds)
    if (delegated !== null) {
      targetRoomOf.set(botId, delegated)
      continue
    }
    const workRoom = status.workRoomId(botId, roomIds)
    if (workRoom !== null) {
      targetRoomOf.set(botId, workRoom)
      continue
    }
    const currentMembers = sortedDistinct(model.membership.get(botId) ?? [])
    const prevSet = new Set(previousBot.memberRoomIds)
    const joined = currentMembers.find((id) => !prevSet.has(id) && roomIds.has(id))
    if (joined !== undefined) {
      targetRoomOf.set(botId, joined)
      continue
    }
    const currentSet = new Set(currentMembers)
    const removed = previousBot.memberRoomIds.some((id) => !currentSet.has(id))
    if (removed) {
      targetRoomOf.set(botId, homeRoomId)
      continue
    }
    targetRoomOf.set(botId, homeRoomId)
  }

  // 访客位按 botId 码点升序依次占用（layout-visitor-seats）：访客是目标房间不含它为成员的 Bot。
  const residentsByRoom = new Map<string, string[]>()
  for (const [botId, roomId] of targetRoomOf) {
    if (roomId === null) continue
    const list = residentsByRoom.get(roomId)
    if (list === undefined) residentsByRoom.set(roomId, [botId])
    else list.push(botId)
  }
  const visitorOrder = new Map<string, Map<string, number>>()
  for (const [roomId, botIds] of residentsByRoom) {
    const room = model.roomById.get(roomId)
    const order = new Map<string, number>()
    for (const botId of byCodepoint(botIds)) {
      if (!room?.members.includes(botId)) order.set(botId, order.size)
    }
    visitorOrder.set(roomId, order)
  }

  // Agent 小人坐在开放工位区，不走动，工位格计入开放工位区楼层占用表（layout-agent-seat）。
  const openLayout = layouts.get(openFloorId) as FloorLayout
  const agents: SceneAgentSprite[] = model.agents.map((agent: SceneAgent, index) => ({
    agentId: agent.agentId,
    floorId: openFloorId,
    cell: openAreaSeat(openLayout, model.openMembers.length + index),
    facing: defaultFacing,
    moving: false,
    status: status.agentStatus(agent.agentId)
  }))

  interface BotGoal {
    readonly botId: string
    readonly home: Home | undefined
    readonly targetRoomId: string | null
    readonly targetFloorId: string
    readonly targetCell: Cell | null
    readonly memberRoomIds: readonly string[]
  }

  const goals: BotGoal[] = model.botFacts.map((fact) => {
    const botId = fact.botId
    const home = model.homeOf.get(botId)
    const targetRoomId = targetRoomOf.get(botId) ?? null
    const room = targetRoomId === null ? undefined : model.roomById.get(targetRoomId)
    const targetFloorId = room?.floorId ?? openFloorId
    const layout = layouts.get(targetFloorId) as FloorLayout
    let targetCell: Cell | null
    if (targetRoomId === null) {
      targetCell = openAreaSeat(layout, model.openMembers.indexOf(botId))
    } else if (room?.members.includes(botId)) {
      const seat = seatOf(layout, targetRoomId, botId)
      targetCell = seat === null ? null : { x: seat.x, y: seat.y }
    } else {
      targetCell = visitorCell(layout, targetRoomId, visitorOrder.get(targetRoomId)?.get(botId) ?? -1)
    }
    return {
      botId,
      home,
      targetRoomId,
      targetFloorId,
      targetCell,
      memberRoomIds: sortedDistinct(model.membership.get(botId) ?? [])
    }
  })

  // 首帧（visiting-first-scene）：直接落位，不走动。
  if (previous === null) {
    const bots: SceneBot[] = goals.map((goal) => {
      const evaluated = status.evaluate(goal.botId, model.sessions.get(goal.botId) ?? [], goal.targetRoomId, null, tick)
      return {
        botId: goal.botId,
        floorId: goal.targetFloorId,
        cell: goal.targetCell,
        facing: defaultFacing,
        status: evaluated.status,
        moving: false,
        speaking: status.isSpeaking(goal.botId),
        targetCell: goal.targetCell,
        waitTicks: 0,
        doneSeen: evaluated.doneSeen,
        homeRoomId: goal.home?.roomId ?? null,
        currentRoomId: goal.targetRoomId,
        memberRoomIds: goal.memberRoomIds
      }
    })
    return makeScene(tick, model, rules, layouts, bots, agents, atlas)
  }

  // 逐 tick 移动与冲突错位结算（conflict-processing-order、conflict-occupied-cell、conflict-sidestep、conflict-occupancy-scope）。
  const occupiedByFloor = new Map<string, Set<number>>()
  const occupiedSet = (floorId: string): Set<number> => {
    let set = occupiedByFloor.get(floorId)
    if (set === undefined) {
      set = new Set<number>()
      occupiedByFloor.set(floorId, set)
    }
    return set
  }
  const markOccupied = (floorId: string, c: Cell | null): void => {
    if (c !== null) occupiedSet(floorId).add(cellKey(c.x, c.y))
  }
  const isOccupied = (floorId: string, x: number, y: number): boolean => occupiedSet(floorId).has(cellKey(x, y))

  for (const agent of agents) markOccupied(agent.floorId, agent.cell)

  interface ResolvedMove {
    readonly floorId: string
    readonly cell: Cell | null
    readonly facing: string
    readonly moving: boolean
    readonly waitTicks: number
  }
  const resolved = new Map<string, ResolvedMove>()
  const movers: { goal: BotGoal; prev: SceneBot }[] = []

  for (const goal of goals) {
    const prev = previousBots.get(goal.botId)
    if (prev === undefined || prev.cell === null) {
      resolved.set(goal.botId, { floorId: goal.targetFloorId, cell: goal.targetCell, facing: defaultFacing, moving: false, waitTicks: 0 })
      markOccupied(goal.targetFloorId, goal.targetCell)
      continue
    }
    const arrived =
      prev.floorId === goal.targetFloorId &&
      goal.targetCell !== null &&
      prev.cell.x === goal.targetCell.x &&
      prev.cell.y === goal.targetCell.y
    if (arrived || goal.targetCell === null) {
      resolved.set(goal.botId, { floorId: prev.floorId, cell: prev.cell, facing: prev.facing, moving: false, waitTicks: 0 })
      markOccupied(prev.floorId, prev.cell)
      continue
    }
    movers.push({ goal, prev })
  }

  // movers 已按 botId 码点升序（goals 来自按 botId 升序的 model.botFacts）。
  for (const { goal, prev } of movers) {
    const prevCell = prev.cell as Cell
    // 跨层移动（pathfinding-cross-floor）：同 tick 切到目标楼层入口格。
    if (prev.floorId !== goal.targetFloorId) {
      const entrance = { x: pathRules.entrance.x, y: pathRules.entrance.y }
      resolved.set(goal.botId, { floorId: goal.targetFloorId, cell: entrance, facing: prev.facing, moving: true, waitTicks: 0 })
      markOccupied(goal.targetFloorId, entrance)
      continue
    }

    const layout = layouts.get(prev.floorId)
    const targetCell = goal.targetCell as Cell
    const path = layout === undefined ? null : findPath(pathRules, layout, prevCell, targetCell)
    if (path === null || path.length < 2) {
      // 目标不可达（pathfinding-goal-unreachable）：停在原格等待。
      resolved.set(goal.botId, { floorId: prev.floorId, cell: prevCell, facing: prev.facing, moving: false, waitTicks: prev.waitTicks })
      markOccupied(prev.floorId, prevCell)
      continue
    }

    const nextCell = path[1]!
    if (!isOccupied(prev.floorId, nextCell.x, nextCell.y)) {
      const dir = directionBetween(prevCell, nextCell) ?? prev.facing
      resolved.set(goal.botId, { floorId: prev.floorId, cell: nextCell, facing: dir, moving: true, waitTicks: 0 })
      markOccupied(prev.floorId, nextCell)
      continue
    }

    // 下一格被占用（conflict-occupied-cell）
    const nextWait = prev.waitTicks + conflictRules.waitIncrement
    if (nextWait >= conflictRules.maxWaitTicks && layout !== undefined) {
      // 达到 maxWaitTicks 执行错开（conflict-sidestep）：在下一格的四个邻格中按 sidestepOrder 取第一个可走且未占用格。
      let chosen: Cell | null = null
      for (const dir of conflictRules.sidestepOrder) {
        const delta = DIRECTION_DELTAS[dir]
        const cx = nextCell.x + delta.x
        const cy = nextCell.y + delta.y
        if (cx === prevCell.x && cy === prevCell.y) continue
        if (isWalkable(layout, cx, cy) && !isOccupied(prev.floorId, cx, cy)) {
          chosen = { x: cx, y: cy }
          break
        }
      }
      if (chosen !== null) {
        const dir = directionBetween(prevCell, chosen) ?? directionBetween(nextCell, chosen) ?? prev.facing
        resolved.set(goal.botId, { floorId: prev.floorId, cell: chosen, facing: dir, moving: true, waitTicks: 0 })
        markOccupied(prev.floorId, chosen)
      } else {
        resolved.set(goal.botId, { floorId: prev.floorId, cell: prevCell, facing: prev.facing, moving: false, waitTicks: conflictRules.maxWaitTicks })
        markOccupied(prev.floorId, prevCell)
      }
      continue
    }

    resolved.set(goal.botId, { floorId: prev.floorId, cell: prevCell, facing: prev.facing, moving: false, waitTicks: nextWait })
    markOccupied(prev.floorId, prevCell)
  }

  const bots: SceneBot[] = goals.map((goal) => {
    const move = resolved.get(goal.botId)!
    const prev = previousBots.get(goal.botId)
    const evaluated = status.evaluate(goal.botId, model.sessions.get(goal.botId) ?? [], goal.targetRoomId, prev?.doneSeen ?? null, tick)
    return {
      botId: goal.botId,
      floorId: move.floorId,
      cell: move.cell,
      facing: move.facing,
      status: evaluated.status,
      moving: move.moving,
      speaking: status.isSpeaking(goal.botId),
      targetCell: goal.targetCell,
      waitTicks: move.waitTicks,
      doneSeen: evaluated.doneSeen,
      homeRoomId: goal.home?.roomId ?? null,
      currentRoomId: goal.targetRoomId,
      memberRoomIds: goal.memberRoomIds
    }
  })

  return makeScene(tick, model, rules, layouts, bots, agents, atlas)
}

function makeScene(
  tick: number,
  model: SceneModel,
  layoutRules: LayoutRules,
  layouts: ReadonlyMap<string, FloorLayout>,
  bots: readonly SceneBot[],
  agents: readonly SceneAgentSprite[],
  atlas: Atlas
): Scene {
  const facts = model.factOf
  return {
    tick,
    model,
    layoutRules,
    layouts,
    bots,
    agents,
    appearanceOf(botId) {
      const fact = facts.get(botId)
      return botAppearance(atlas, botId, fact?.role ?? null, fact?.capabilities ?? [], fact?.isMainBot ?? false)
    },
    agentAppearanceOf(agentId) {
      return agentAppearance(atlas, agentId)
    }
  }
}
