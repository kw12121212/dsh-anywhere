/**
 * 一个 tick 的场景：把场景模型、布局、状态与外观合成小人记录（model-scene-purity）。
 *
 * 场景是 state、live、上一场景与 tick 的纯函数：不读取墙钟时间、随机数、环境变量或平台库，
 * 同一组输入与同一 tick 必须产出逐项相同的场景。逐 tick 的走动、等待与错位由 electron-office-walk 承接，
 * 这里给出的是首帧形态：没有上一场景时所有小人直接位于家或当前所在房间的目标格（visiting-first-scene）。
 */

import { type Appearance, agentAppearance, botAppearance } from './appearance'
import type { Atlas } from './atlas'
import { byCodepoint, type SceneSpec, sortedDistinct } from './spec'
import { type Cell, layoutFloor, openAreaSeat, readLayoutRules, seatOf, visitorCell, type FloorLayout, type LayoutRules } from './layout'
import { buildSceneModel, type Home, type SceneAgent, type SceneModel } from './model'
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

/**
 * 构建场景。state 与 live 是两份原始对象的 value（不含 ok 与 value 信封）；
 * 应用内只有 live 键并入顶层的合并全量对象时把 live 传 null。previous 是上一场景，首帧传 null。
 */
export function buildScene(spec: SceneSpec, atlas: Atlas, state: unknown, live: unknown | null, previous: Scene | null, tick: number): Scene {
  const model = buildSceneModel(spec, state)
  const status = new StatusContext(spec, state, live, model.rooms)
  const rules = readLayoutRules(spec)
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
  const currentRoomOf = new Map<string, string | null>()
  for (const bot of model.botFacts) {
    currentRoomOf.set(bot.botId, status.currentRoomId(bot.botId, roomIds, model.homeOf.get(bot.botId)?.roomId ?? null))
  }

  // 访客位按 botId 码点升序依次占用（layout-visitor-seats）：访客是当前所在房间不含它为成员的 Bot。
  const residentsByRoom = new Map<string, string[]>()
  for (const [botId, roomId] of currentRoomOf) {
    if (roomId === null) continue
    const list = residentsByRoom.get(roomId)
    if (list === undefined) residentsByRoom.set(roomId, [botId])
    else list.push(botId)
  }
  // visitorOrder：房间 id 到「访客 botId 到访客序号」的映射。
  const visitorOrder = new Map<string, Map<string, number>>()
  for (const [roomId, botIds] of residentsByRoom) {
    const room = model.roomById.get(roomId)
    const order = new Map<string, number>()
    for (const botId of byCodepoint(botIds)) {
      if (!room?.members.includes(botId)) order.set(botId, order.size)
    }
    visitorOrder.set(roomId, order)
  }

  const previousBots = new Map((previous?.bots ?? []).map((bot) => [bot.botId, bot]))
  const bots: SceneBot[] = model.botFacts.map((fact) => {
    const botId = fact.botId
    const home: Home | undefined = model.homeOf.get(botId)
    const currentRoomId = currentRoomOf.get(botId) ?? null
    const room = currentRoomId === null ? undefined : model.roomById.get(currentRoomId)
    const floorId = room?.floorId ?? openFloorId
    const layout = layouts.get(floorId) as FloorLayout
    let cell: Cell | null
    if (currentRoomId === null) {
      cell = openAreaSeat(layout, model.openMembers.indexOf(botId))
    } else if (room?.members.includes(botId)) {
      const seat = seatOf(layout, currentRoomId, botId)
      cell = seat === null ? null : { x: seat.x, y: seat.y }
    } else {
      cell = visitorCell(layout, currentRoomId, visitorOrder.get(currentRoomId)?.get(botId) ?? -1)
    }
    const previousBot = previousBots.get(botId)
    const evaluated = status.evaluate(botId, model.sessions.get(botId) ?? [], currentRoomId, previousBot?.doneSeen ?? null, tick)
    return {
      botId,
      floorId,
      cell,
      facing: previousBot?.facing ?? defaultFacing,
      status: evaluated.status,
      moving: false,
      speaking: status.isSpeaking(botId),
      targetCell: cell,
      waitTicks: 0,
      doneSeen: evaluated.doneSeen,
      homeRoomId: home?.roomId ?? null,
      currentRoomId,
      memberRoomIds: sortedDistinct(model.membership.get(botId) ?? [])
    }
  })

  // Agent 小人坐在开放工位区：开放区 Bot 取序号 0 到 n-1 之后，Agent 接着取序号 n、n+1 等（layout-agent-seat）；
  // model.agents 已按 agentId 码点升序，数组顺序即工位序号的顺序。
  const openLayout = layouts.get(openFloorId) as FloorLayout
  const agents: SceneAgentSprite[] = model.agents.map((agent: SceneAgent, index) => ({
    agentId: agent.agentId,
    floorId: openFloorId,
    cell: openAreaSeat(openLayout, model.openMembers.length + index),
    facing: defaultFacing,
    moving: false,
    status: status.agentStatus(agent.agentId)
  }))

  const facts = model.factOf
  return {
    tick,
    model,
    layoutRules: rules,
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
