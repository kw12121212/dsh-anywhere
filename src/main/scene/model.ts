/**
 * 场景模型（scene-spec 的 model 分区）：楼层、房间、名册、家的判定与 DSH Agent。
 *
 * 全部规则与参数从场景规格读取（tech/pixel-scene 的 scene-spec-single-source）。
 * 字段缺失或类型不符一律按缺失处理、不报错（degrade-missing-field）。
 */

import { asArray, asBoolean, asObject, nonEmptyString, stringList } from './json'
import { byCodepoint, codepointCompare, sortedDistinct, type SceneSpec } from './spec'

export interface SceneFloor {
  readonly floorId: string
  readonly index: number
  /** 分组名；开放工位区取规格登记的名称（model-floors-from-sections 的 openFloorName），英文名由界面按界面语言取。 */
  readonly name: string | null
}

export interface SceneRoom {
  readonly roomId: string
  readonly floorId: string
  /** 群名缺失时由界面显示通用名称，不显示原始 session id。 */
  readonly name: string | null
  /** 去重后按码点字典序升序的成员。 */
  readonly members: readonly string[]
  readonly idlePaused: boolean
}

/** 名册事实：名称、角色、颜色与能力取自 state.bots；名册里没有的群成员只有 id。 */
export interface BotFact {
  readonly botId: string
  readonly name: string | null
  readonly role: string | null
  readonly color: string | null
  readonly capabilities: readonly string[]
  readonly isMainBot: boolean
}

/** 家的确定结果（model-home-resolution）：appliedStep 记录命中的是三步中的哪一步。 */
export interface Home {
  readonly botId: string
  readonly floorId: string
  readonly roomId: string | null
  readonly appliedStep: 1 | 2 | 3
}

/** DSH Agent 小人（model-agent-sprite）：不进入 bots 数组，不参与家的确定。 */
export interface SceneAgent {
  readonly agentId: string
  readonly name: string | null
}

export interface SceneModel {
  readonly openFloorId: string
  /** 分组按 state.sections 数组顺序，开放工位区恒排最后。 */
  readonly floors: readonly SceneFloor[]
  readonly rooms: readonly SceneRoom[]
  readonly roomById: ReadonlyMap<string, SceneRoom>
  /** 按 botId 码点字典序升序。 */
  readonly homes: readonly Home[]
  readonly homeOf: ReadonlyMap<string, Home>
  /** 按 botId 码点字典序升序，含名册外只有 id 的群成员。 */
  readonly botFacts: readonly BotFact[]
  readonly factOf: ReadonlyMap<string, BotFact>
  /** Bot 的归属楼层（model-bot-floor-by-section-id）。 */
  readonly botFloor: ReadonlyMap<string, string>
  /** Bot 的会话 id 集合（model-bot-sessions）。 */
  readonly sessions: ReadonlyMap<string, readonly string[]>
  /** Bot 所属房间 id，去重后按码点字典序升序。 */
  readonly membership: ReadonlyMap<string, readonly string[]>
  /** 家在开放工位区且没有房间的 Bot，按 botId 码点字典序升序。 */
  readonly openMembers: readonly string[]
  /** DSH Agent，按 agentId 码点字典序升序；floorId 恒为开放工位区楼层。 */
  readonly agents: readonly SceneAgent[]
}

function mainBotIds(state: { [key: string]: unknown }): Set<string> {
  // 主 Bot 集合取 state.mainBotIds 数组；该键缺失时取 state.mainBotId 单值（model-main-bot）。
  const ids = asArray(state.mainBotIds)
  if (ids !== null) return new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0))
  const single = nonEmptyString(state.mainBotId)
  return single === null ? new Set() : new Set([single])
}

/** Bot 的会话 id 集合：sessionId 与 parts 的并集，去重后按码点升序。 */
function botSessions(bot: { [key: string]: unknown }): readonly string[] {
  const values = stringList(bot.parts)
  const sessionId = nonEmptyString(bot.sessionId)
  if (sessionId !== null) values.push(sessionId)
  return sortedDistinct(values)
}

/** 构建场景模型。state 是 DS-Bot 全量 state 应答的 value 对象（不含 ok 与 value 信封）。 */
export function buildSceneModel(spec: SceneSpec, state: unknown): SceneModel {
  const root = asObject(state) ?? {}
  const openFloorId = spec.string('model', 'model-floors-from-sections', 'openFloorId')
  const openFloorName = spec.string('model', 'model-floors-from-sections', 'openFloorName')
  // 实现只支持下面这些取值（scene-supported-values-asserted）：规格改成别的取值时在这里抛错，不带着旧逻辑静默产出。
  const supported = (id: string, param: string, expected: string): void => spec.assertSupported('model', id, param, expected)
  supported('model-home-resolution', 'step1', 'floor-of-bot-has-room')
  supported('model-home-resolution', 'step2', 'min-room-id-global')
  supported('model-home-resolution', 'step3', 'open-floor')
  supported('model-home-resolution', 'tieBreak', 'room-id-codepoint-asc')
  supported('model-current-room', 'fallback', 'home')
  supported('model-agent-sprite', 'dedupe', 'first-occurrence')
  supported('model-agent-sprite', 'order', 'agent-id-codepoint-asc')
  supported('model-agent-sprite', 'sectionId', 'ignored')

  // 楼层（model-floors-from-sections）：分组按数组顺序；与开放工位区同名的分组不单列，其房间与 Bot 归入开放工位区。
  const floors: SceneFloor[] = []
  const floorIndex = new Set<string>()
  for (const value of asArray(root.sections) ?? []) {
    const section = asObject(value)
    const sectionId = nonEmptyString(section?.id)
    if (section === null || sectionId === null || sectionId === openFloorId || floorIndex.has(sectionId)) continue
    floorIndex.add(sectionId)
    floors.push({ floorId: sectionId, index: floors.length, name: nonEmptyString(section.name) })
  }
  floors.push({ floorId: openFloorId, index: floors.length, name: openFloorName })

  const floorOf = (sectionId: string | null): string => (sectionId !== null && floorIndex.has(sectionId) ? sectionId : openFloorId)

  // 房间（model-room-floor-by-section-id）：sectionId 缺失、为空或指向不存在的分组时归入开放工位区。
  const rooms: SceneRoom[] = []
  const roomById = new Map<string, SceneRoom>()
  for (const value of asArray(root.rooms) ?? []) {
    const room = asObject(value)
    const roomId = nonEmptyString(room?.id)
    if (room === null || roomId === null || roomById.has(roomId)) continue
    const entry: SceneRoom = {
      roomId,
      floorId: floorOf(nonEmptyString(room.sectionId)),
      name: nonEmptyString(room.name),
      members: sortedDistinct(stringList(room.members)),
      idlePaused: asBoolean(room.idlePaused) === true
    }
    rooms.push(entry)
    roomById.set(roomId, entry)
  }

  // 名册（model-bot-floor-by-section-id、model-main-bot）。
  const facts = new Map<string, BotFact>()
  const botFloor = new Map<string, string>()
  const sessions = new Map<string, readonly string[]>()
  const mainIds = mainBotIds(root)
  for (const value of asArray(root.bots) ?? []) {
    const bot = asObject(value)
    const botId = nonEmptyString(bot?.id)
    if (bot === null || botId === null || facts.has(botId)) continue
    botFloor.set(botId, floorOf(nonEmptyString(bot.sectionId)))
    sessions.set(botId, botSessions(bot))
    facts.set(botId, {
      botId,
      name: nonEmptyString(bot.name),
      role: nonEmptyString(bot.role),
      color: nonEmptyString(bot.color),
      capabilities: stringList(bot.capabilities),
      isMainBot: mainIds.has(botId)
    })
  }
  // 名册里没有的群成员只有 id，归属楼层为开放工位区（model-member-attribution）。
  for (const room of rooms) {
    for (const member of room.members) {
      if (facts.has(member)) continue
      facts.set(member, { botId: member, name: null, role: null, color: null, capabilities: [], isMainBot: false })
      botFloor.set(member, openFloorId)
      sessions.set(member, [])
    }
  }

  const membership = new Map<string, string[]>()
  for (const room of rooms) {
    for (const member of room.members) {
      const list = membership.get(member)
      if (list === undefined) membership.set(member, [room.roomId])
      else list.push(room.roomId)
    }
  }

  // 家（model-home-resolution）：严格按三步取第一个命中的结果。
  const homes: Home[] = []
  const homeOf = new Map<string, Home>()
  for (const botId of facts.keys()) {
    const own = sortedDistinct(membership.get(botId) ?? [])
    const floor = botFloor.get(botId) ?? openFloorId
    const floorOfRoom = (roomId: string): string => roomById.get(roomId)?.floorId ?? openFloorId
    const onOwnFloor = own.find((roomId) => floorOfRoom(roomId) === floor)
    let home: Home
    if (onOwnFloor !== undefined) {
      home = { botId, floorId: floor, roomId: onOwnFloor, appliedStep: 1 }
    } else if (own.length > 0) {
      // 第二步：roomId 码点最小的所属房间所在的楼层，再在该楼层取含它的房间中 roomId 最小者。
      const minFloor = floorOfRoom(own[0])
      home = { botId, floorId: minFloor, roomId: own.find((roomId) => floorOfRoom(roomId) === minFloor) ?? null, appliedStep: 2 }
    } else {
      home = { botId, floorId: openFloorId, roomId: null, appliedStep: 3 }
    }
    homes.push(home)
    homeOf.set(botId, home)
  }
  homes.sort((a, b) => codepointCompare(a.botId, b.botId))

  // DSH Agent（model-agent-sprite）：缺 id 的条目跳过，同一 agentId 只取数组中第一条，sectionId 不参与楼层判定。
  const agents: SceneAgent[] = []
  const agentIds = new Set<string>()
  for (const value of asArray(root.agents) ?? []) {
    const agent = asObject(value)
    const agentId = nonEmptyString(agent?.id)
    if (agent === null || agentId === null || agentIds.has(agentId)) continue
    agentIds.add(agentId)
    agents.push({ agentId, name: nonEmptyString(agent.name) })
  }
  agents.sort((a, b) => codepointCompare(a.agentId, b.agentId))

  return {
    openFloorId,
    floors,
    rooms,
    roomById,
    homes,
    homeOf,
    botFacts: byCodepoint([...facts.keys()]).map((botId) => facts.get(botId) as BotFact),
    factOf: facts,
    botFloor,
    sessions,
    membership,
    openMembers: homes.filter((home) => home.roomId === null).map((home) => home.botId),
    agents
  }
}
