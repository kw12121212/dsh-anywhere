/**
 * 一个 tick 的场景：把场景模型、布局、状态、外观与逐 tick 走动/冲突错位合成小人记录（model-scene-purity）。
 *
 * 场景是 state、live、上一场景与 tick 的纯函数：不读取墙钟时间、随机数、环境变量或平台库，
 * 同一组输入与同一 tick 必须产出逐项相同的场景。
 * - 首帧（previous === null）：所有小人直接位于家或当前所在房间的目标格（visiting-first-scene）。
 * - 后续 tick（previous !== null）：按 visiting-priority 确定目标房间与目标格，
 *   按 conflict-processing-order 依次在同一张小镇地图上做网格 A 星寻路与冲突错位结算；
 *   跨街区移动也从当前格沿道路逐 tick 走过去，floorId 在开始移动的 tick 指向目标街区（pathfinding-cross-block）。
 * - 村民互动（interaction 分区）：等你处理的小人把目标格改为所在建筑门口内侧的举手格；
 *   朝向按位移、同建筑发言、新委派、沿用上一拍的固定优先级计算（interaction-facing-priority）。
 */

import { type Appearance, agentAppearance, botAppearance } from './appearance'
import type { Atlas } from './atlas'
import { ambientBlocks, deriveAmbient, readAmbientRules, stepAmbient, type SceneAmbient } from './ambient'
import {
  assignRaiseCells,
  delegationStartedAtOf,
  directionToward,
  finalFacing,
  hasNewDelegation,
  inRoomBox,
  readInteractionRules,
  speakingFacing,
  type FacingActor
} from './interaction'
import { isStrollAllowedOpenCell, isStrollAllowedRoomCell, readIdleStrollRules, strollPlan } from './idle-stroll'
import { asArray, asBoolean, asInteger, asObject, nonEmptyString } from './json'
import { CELL_FLOOR, CELL_OPEN_FLOOR, type Cell, cellKind, type FloorLayout, type LayoutRules, isWalkable, layoutTown, openAreaSeat, readLayoutRules, seatOf, visitorCell } from './layout'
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
import { type AgentStatus, type BotStatus, type Delegation, type StatusEvaluation, StatusContext } from './states'

/** 场景中每个小人的记录，字段集合固定为这十四项（states-scene-bot-shape）。 */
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
  /** 该 Bot 当前有效活动委派的 startedAt，没有有效活动委派为 null（interaction-delegation-turn）。 */
  readonly delegationStartedAt: number | null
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
  /** 上一场景的环境生物（pixel-office-ambient-actors）；旧夹具没有 ambient 时缺省，生物落在各自锚点。 */
  readonly ambient?: readonly SceneAmbient[]
}

export interface Scene {
  readonly tick: number
  readonly model: SceneModel
  readonly layoutRules: LayoutRules
  /** 每个楼层 id（街区 / 开放区标识）指向同一张小镇布局，只有 floorId 标签不同（town-single-map-layout）。 */
  readonly layouts: ReadonlyMap<string, FloorLayout>
  /** 按 botId 码点字典序升序。 */
  readonly bots: readonly SceneBot[]
  /** 按 agentId 码点字典序升序。 */
  readonly agents: readonly SceneAgentSprite[]
  /** 环境生物（纯装饰），按 id 码点升序；cell 为 null 表示本 tick 不显示（pixel-office-ambient-actors）。 */
  readonly ambient: readonly SceneAmbient[]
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
  spec.assertSupported('conflict', 'conflict-occupancy-scope', 'scope', 'town')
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
      // 旧夹具缺少 delegationStartedAt 时按 null 解析（新委派判定把 null 当作 0）。
      delegationStartedAt: asInteger(obj.delegationStartedAt),
      doneSeen,
      homeRoomId: nonEmptyString(obj.homeRoomId),
      currentRoomId: nonEmptyString(obj.currentRoomId),
      memberRoomIds
    })
  }
  const ambient: SceneAmbient[] = []
  for (const item of asArray(root.ambient) ?? []) {
    const obj = asObject(item)
    const id = nonEmptyString(obj?.id)
    const species = nonEmptyString(obj?.species)
    if (obj === null || id === null || species === null) continue
    ambient.push({ id, species: species as SceneAmbient['species'], cell: parseCell(obj.cell), facing: nonEmptyString(obj.facing) ?? 'down', moving: asBoolean(obj.moving) ?? false })
  }
  return { tick, bots, ambient }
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
    ambient: scene.ambient.map((creature) => ({
      cell: cell(creature.cell),
      facing: creature.facing,
      id: creature.id,
      moving: creature.moving,
      species: creature.species
    })),
    bots: scene.bots.map((bot) => {
      const doneEntries = [...bot.doneSeen.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      return {
        botId: bot.botId,
        cell: cell(bot.cell),
        currentRoomId: bot.currentRoomId,
        delegationStartedAt: bot.delegationStartedAt,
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
  const strollRules = readIdleStrollRules(spec)
  const interactionRules = readInteractionRules(spec)
  const defaultFacing = spec.string('states', 'states-moving', 'defaultFacing')
  const openFloorId = model.openFloorId
  const openSeatCount = model.openMembers.length + model.agents.length
  // 一张小镇布局（town-single-map-layout）：广场、全部街区与道路共用同一坐标网格，每个楼层键各贴一份只差 floorId 标签的副本。
  const town = layoutTown(
    rules,
    openFloorId,
    model.floors.map((floor) => floor.floorId),
    model.rooms,
    openFloorId,
    openSeatCount
  )
  const layouts = new Map<string, FloorLayout>(
    model.floors.map((floor) => [floor.floorId, floor.floorId === town.floorId ? town : { ...town, floorId: floor.floorId }])
  )
  // 环境生物（pixel-office-ambient-actors）：由小镇规模派生，在 Bot 与 Agent 结算之后按 id 码点升序结算，不进入占用表。
  const ambientRules = readAmbientRules(spec)
  const ambientCreatures = deriveAmbient(ambientRules, town, ambientBlocks(model.floors.map((floor) => floor.floorId), model.rooms, openFloorId))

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

  // 状态评估提前到目标格计算之前：等你处理的小人要把目标格改成举手格，踱步资格也要看是否空闲。
  // evaluate 是纯函数，与原先在组装时调用的结果一致（currentRoomId 取目标房间，首帧没有上一场景时 doneSeen 传 null）。
  const evaluatedOf = new Map<string, StatusEvaluation>()
  const activeOf = new Map<string, Delegation | null>()
  for (const fact of model.botFacts) {
    const botId = fact.botId
    evaluatedOf.set(botId, status.evaluate(botId, model.sessions.get(botId) ?? [], targetRoomOf.get(botId) ?? null, previousBots.get(botId)?.doneSeen ?? null, tick))
    activeOf.set(botId, status.activeDelegation(botId, roomIds))
  }

  // 等你处理的小人走到所在建筑门口内侧的举手格（interaction-waiting-raise）：同房间的等待者按 botId 码点升序
  // （model.botFacts 的顺序）依次取候选格；候选不足或没有所在房间的沿用原目标格。
  const boxOf = new Map(town.rooms.map((box) => [box.roomId, box] as const))
  const raiseCellOf = new Map<string, Cell>()
  const waitingByRoom = new Map<string, string[]>()
  for (const fact of model.botFacts) {
    const roomId = targetRoomOf.get(fact.botId)
    if (roomId === null || roomId === undefined || evaluatedOf.get(fact.botId)!.status !== 'waiting') continue
    const list = waitingByRoom.get(roomId)
    if (list === undefined) waitingByRoom.set(roomId, [fact.botId])
    else list.push(fact.botId)
  }
  for (const [roomId, botIds] of waitingByRoom) {
    const box = boxOf.get(roomId)
    if (box === undefined) continue
    for (const [botId, cell] of assignRaiseCells(botIds, box)) raiseCellOf.set(botId, cell)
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

  // Agent 小人坐在镇中心广场，不走动，工位格计入小镇占用表（layout-agent-seat）。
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
    const raiseCell = raiseCellOf.get(botId)
    if (raiseCell !== undefined) {
      // 等你处理的小人沿既有寻路走到举手格，状态保持 waiting；等待消失后目标格自动回到工位或访客位。
      targetCell = raiseCell
    } else if (targetRoomId === null) {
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
        delegationStartedAt: delegationStartedAtOf(activeOf.get(goal.botId) ?? null),
        homeRoomId: goal.home?.roomId ?? null,
        currentRoomId: goal.targetRoomId,
        memberRoomIds: goal.memberRoomIds
      }
    })
    // 没有上一场景：环境生物落在各自锚点不动。
    const ambient = stepAmbient(ambientRules, town, ambientCreatures, undefined, tick, tick, [])
    return makeScene(tick, model, rules, layouts, bots, agents, ambient, atlas)
  }

  // 逐 tick 结算固定分三遍（conflict-processing-order、states-idle-stroll）：① 静止者与新出现的 Bot，② 踱步者，③ 寻路者。
  // 占用表全镇只有一张（conflict-occupancy-scope 的 scope 为 town）：不同街区的小人与 Agent 在同一格同样互斥。
  const occupied = new Set<number>()
  const markOccupied = (c: Cell | null): void => {
    if (c !== null) occupied.add(cellKey(c.x, c.y))
  }
  const isOccupied = (x: number, y: number): boolean => occupied.has(cellKey(x, y))

  for (const agent of agents) markOccupied(agent.cell)

  // 其他 Bot 上一拍的站位：踱步者不得进入，即使对方本 tick 已经离开。
  const previousPositions: { botId: string; cell: Cell }[] = []
  for (const bot of previous?.bots ?? []) {
    if (bot.cell !== null) previousPositions.push({ botId: bot.botId, cell: bot.cell })
  }
  const isOthersPreviousCell = (botId: string, cell: Cell): boolean =>
    previousPositions.some((item) => item.botId !== botId && item.cell.x === cell.x && item.cell.y === cell.y)

  // 踱步允许格：建筑内是目标房间内部排除工位、访客位顶行与已摆放家具格；广场是开放区内距自己工位半径内、排除开放工位与广场家具格。
  const isStrollAllowed = (goal: BotGoal, cell: Cell): boolean => {
    if (goal.targetRoomId === null) {
      return goal.targetCell !== null && cellKind(town, cell.x, cell.y) === CELL_OPEN_FLOOR && isStrollAllowedOpenCell(town, goal.targetCell, cell, strollRules.openAreaRadius)
    }
    const room = town.rooms.find((box) => box.roomId === goal.targetRoomId)
    return room !== undefined && cellKind(town, cell.x, cell.y) === CELL_FLOOR && isStrollAllowedRoomCell(room, cell)
  }

  const sameOptionalCell = (a: Cell | null, b: Cell | null): boolean => (a === null || b === null ? a === b : a.x === b.x && a.y === b.y)
  const sameRoomIdList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((id, index) => id === b[index])
  // 目标未变：currentRoomId、homeRoomId、targetCell 与 memberRoomIds 都与上一场景一致。
  const targetUnchanged = (goal: BotGoal, prev: SceneBot): boolean =>
    sameOptionalCell(prev.targetCell, goal.targetCell) &&
    prev.homeRoomId === (goal.home?.roomId ?? null) &&
    prev.currentRoomId === goal.targetRoomId &&
    sameRoomIdList(prev.memberRoomIds, goal.memberRoomIds)

  // 踱步资格（states-idle-stroll）：空闲、目标未变，且上一拍在目标工位，或上一拍在允许格且没在走、也没在等。
  // 走回家或进门途中的空闲 Bot（在走、在等待或在道路与门格上）不满足资格，归第③遍寻路，最终停在工位。
  const strollEligible = (goal: BotGoal, prev: SceneBot, statusNow: BotStatus): boolean => {
    if (statusNow !== 'idle' || prev.cell === null || !targetUnchanged(goal, prev)) return false
    if (goal.targetCell !== null && prev.cell.x === goal.targetCell.x && prev.cell.y === goal.targetCell.y) return true
    return prev.moving === false && prev.waitTicks === 0 && isStrollAllowed(goal, prev.cell)
  }

  interface ResolvedMove {
    readonly floorId: string
    readonly cell: Cell | null
    readonly facing: string
    readonly moving: boolean
    readonly waitTicks: number
  }
  const resolved = new Map<string, ResolvedMove>()
  const strollers: { goal: BotGoal; prev: SceneBot }[] = []
  const movers: { goal: BotGoal; prev: SceneBot }[] = []

  // ① 静止者与新出现的 Bot 先占格。
  for (const goal of goals) {
    const prev = previousBots.get(goal.botId)
    if (prev === undefined || prev.cell === null) {
      resolved.set(goal.botId, { floorId: goal.targetFloorId, cell: goal.targetCell, facing: defaultFacing, moving: false, waitTicks: 0 })
      markOccupied(goal.targetCell)
      continue
    }
    // 踱步资格成立的小人不在这里占格：留给第②遍按踱步规则决定走还是留。
    if (strollEligible(goal, prev, evaluatedOf.get(goal.botId)!.status)) {
      strollers.push({ goal, prev })
      continue
    }
    const arrived = goal.targetCell !== null && prev.cell.x === goal.targetCell.x && prev.cell.y === goal.targetCell.y
    if (arrived || goal.targetCell === null) {
      // 已在目标格：floorId 指向目标街区（跨街区移动在目标格收尾时不再有走动 tick）。
      resolved.set(goal.botId, { floorId: arrived ? goal.targetFloorId : prev.floorId, cell: prev.cell, facing: prev.facing, moving: false, waitTicks: 0 })
      markOccupied(prev.cell)
      continue
    }
    movers.push({ goal, prev })
  }

  // ② 踱步者（botId 码点升序）。
  for (const { goal, prev } of strollers) {
    const prevCell = prev.cell as Cell
    if (previous.tick >= tick) {
      // 同 tick 重建（数据推送）：原样沿用上一拍的格、朝向、走动与等待计数，不转寻路、不被拉回工位。
      resolved.set(goal.botId, { floorId: prev.floorId, cell: prevCell, facing: prev.facing, moving: prev.moving, waitTicks: prev.waitTicks })
      markOccupied(prevCell)
      continue
    }
    const stay = (): void => {
      resolved.set(goal.botId, { floorId: prev.floorId, cell: prevCell, facing: prev.facing, moving: false, waitTicks: 0 })
      markOccupied(prevCell)
    }
    const plan = strollPlan(strollRules, goal.botId, tick)
    if (!plan.walking) {
      stay()
      continue
    }
    const delta = DIRECTION_DELTAS[plan.direction]
    const nextCell = { x: prevCell.x + delta.x, y: prevCell.y + delta.y }
    // 下一格须是允许格、未被占用、也不是其他 Bot 上一拍的站位；不满足则本 tick 留在原格，不增加等待计数、不触发错位。
    if (!isStrollAllowed(goal, nextCell) || isOccupied(nextCell.x, nextCell.y) || isOthersPreviousCell(goal.botId, nextCell)) {
      stay()
      continue
    }
    // 踱步一格：floorId 保持上一拍所在街区，朝向取踱步方向，moving 为 false（不播走路帧），targetCell 保持目标工位。
    resolved.set(goal.botId, { floorId: prev.floorId, cell: nextCell, facing: plan.direction, moving: false, waitTicks: 0 })
    markOccupied(nextCell)
  }

  // movers 已按 botId 码点升序（goals 来自按 botId 升序的 model.botFacts）。
  for (const { goal, prev } of movers) {
    const prevCell = prev.cell as Cell
    if (previous.tick >= tick) {
      // 同 tick 重建（数据推送）：原样沿用上一拍的格、朝向、走动与等待计数，不重新寻路、不再走一步。
      resolved.set(goal.botId, { floorId: prev.floorId, cell: prevCell, facing: prev.facing, moving: prev.moving, waitTicks: prev.waitTicks })
      markOccupied(prevCell)
      continue
    }
    // 跨街区移动（pathfinding-cross-block）：不跳入口格，在同一张小镇地图上从当前格寻路；
    // 开始走动的 tick 把 floorId 置为目标街区，停在原格等待时仍留在原街区。
    const layout = town
    const targetCell = goal.targetCell as Cell
    const path = layout === undefined ? null : findPath(pathRules, layout, prevCell, targetCell)
    if (path === null || path.length < 2) {
      // 目标不可达（pathfinding-goal-unreachable）：停在原格等待。
      resolved.set(goal.botId, { floorId: prev.floorId, cell: prevCell, facing: prev.facing, moving: false, waitTicks: prev.waitTicks })
      markOccupied(prevCell)
      continue
    }

    const floorId = prev.floorId === goal.targetFloorId ? prev.floorId : goal.targetFloorId
    const nextCell = path[1]!
    if (!isOccupied(nextCell.x, nextCell.y)) {
      const dir = directionBetween(prevCell, nextCell) ?? prev.facing
      resolved.set(goal.botId, { floorId, cell: nextCell, facing: dir, moving: true, waitTicks: 0 })
      markOccupied(nextCell)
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
        if (isWalkable(layout, cx, cy) && !isOccupied(cx, cy)) {
          chosen = { x: cx, y: cy }
          break
        }
      }
      if (chosen !== null) {
        const dir = directionBetween(prevCell, chosen) ?? directionBetween(nextCell, chosen) ?? prev.facing
        resolved.set(goal.botId, { floorId, cell: chosen, facing: dir, moving: true, waitTicks: 0 })
        markOccupied(chosen)
      } else {
        resolved.set(goal.botId, { floorId: prev.floorId, cell: prevCell, facing: prev.facing, moving: false, waitTicks: conflictRules.maxWaitTicks })
        markOccupied(prevCell)
      }
      continue
    }

    resolved.set(goal.botId, { floorId: prev.floorId, cell: prevCell, facing: prev.facing, moving: false, waitTicks: nextWait })
    markOccupied(prevCell)
  }

  // 同建筑（interaction-speaking-turn 的 sameBuilding）：currentRoomId 非 null 且格在该房间内部或门格。
  const actors: FacingActor[] = []
  for (const goal of goals) {
    const cell = resolved.get(goal.botId)!.cell
    if (cell !== null) actors.push({ botId: goal.botId, cell, currentRoomId: goal.targetRoomId, speaking: status.isSpeaking(goal.botId) })
  }
  const inBuilding = (actor: FacingActor): boolean => {
    const box = actor.currentRoomId === null ? undefined : boxOf.get(actor.currentRoomId)
    return box !== undefined && inRoomBox(box, actor.cell)
  }
  // 每个小人按说话规则得到的方向；没有目标、同格或方向无定义为 null，落到下一优先级。
  const speakingDirectionOf = new Map<string, Direction | null>()
  for (const actor of actors) {
    if (!inBuilding(actor)) continue
    const roommates = actors.filter((other) => other.botId !== actor.botId && other.currentRoomId === actor.currentRoomId && inBuilding(other))
    speakingDirectionOf.set(actor.botId, speakingFacing(actor, roommates, interactionRules.directionOrder))
  }

  const bots: SceneBot[] = goals.map((goal) => {
    const move = resolved.get(goal.botId)!
    const evaluated = evaluatedOf.get(goal.botId)!
    const prev = previousBots.get(goal.botId)
    const active = activeOf.get(goal.botId) ?? null
    const delegationStartedAt = delegationStartedAtOf(active)
    // 位移结算给出的朝向（move.facing）原样保留：寻路一步取上一格指向本格，冲突错位取上一格指向错位格，
    // 不相邻时取原下一格指向错位格，仍无定义沿用上一拍；踱步取踱步方向。
    let speaking: Direction | null = null
    let delegation: Direction | null = null
    if (prev !== undefined && sameOptionalCell(move.cell, prev.cell)) {
      speaking = speakingDirectionOf.get(goal.botId) ?? null
      // 新委派转向只在说话规则没有给出方向时生效：转向该委派目标房间的门格，已站在门格或方向无定义时落到下一优先级。
      const targetBox = active === null ? undefined : boxOf.get(active.roomId)
      if (speaking === null && targetBox !== undefined && move.cell !== null && hasNewDelegation(delegationStartedAt, prev.delegationStartedAt)) {
        delegation = directionToward(move.cell, targetBox.door)
      }
    }
    const facing = finalFacing({
      hasPrevious: prev !== undefined,
      cell: move.cell,
      previousCell: prev?.cell ?? null,
      displacementFacing: move.facing,
      speaking,
      delegation,
      previousFacing: prev?.facing ?? defaultFacing,
      defaultFacing
    })
    return {
      botId: goal.botId,
      floorId: move.floorId,
      cell: move.cell,
      facing,
      status: evaluated.status,
      moving: move.moving,
      speaking: status.isSpeaking(goal.botId),
      targetCell: goal.targetCell,
      waitTicks: move.waitTicks,
      doneSeen: evaluated.doneSeen,
      delegationStartedAt,
      homeRoomId: goal.home?.roomId ?? null,
      currentRoomId: goal.targetRoomId,
      memberRoomIds: goal.memberRoomIds
    }
  })
  // 环境生物在 Bot 与 Agent 结算之后结算：村民本 tick 的结算格由它们让行，生物从不进入占用表。
  const ambient = stepAmbient(ambientRules, town, ambientCreatures, previous.ambient, previous.tick, tick, [...bots, ...agents].map((item) => item.cell).filter((cell): cell is Cell => cell !== null))
  return makeScene(tick, model, rules, layouts, bots, agents, ambient, atlas)
}

function makeScene(
  tick: number,
  model: SceneModel,
  layoutRules: LayoutRules,
  layouts: ReadonlyMap<string, FloorLayout>,
  bots: readonly SceneBot[],
  agents: readonly SceneAgentSprite[],
  ambient: readonly SceneAmbient[],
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
    ambient,
    appearanceOf(botId) {
      const fact = facts.get(botId)
      return botAppearance(atlas, botId, fact?.role ?? null, fact?.capabilities ?? [], fact?.isMainBot ?? false)
    },
    agentAppearanceOf(agentId) {
      return agentAppearance(atlas, agentId)
    }
  }
}
