/**
 * 小人状态的判定（scene-spec 的 states 分区）。
 *
 * 所有集合都从 state 与 live 两份原始对象解析，字段缺失或类型不符一律按不成立处理、不报错（degrade-missing-field）。
 */

import { asArray, asBoolean, asInteger, asObject, nonEmptyString } from './json'
import type { SceneRoom } from './model'
import { codepointCompare, type SceneSpec, SceneSpecError } from './spec'

export const BOT_STATUSES = ['error', 'offline', 'paused', 'waiting', 'working', 'done', 'idle'] as const

export type BotStatus = (typeof BOT_STATUSES)[number]

/** Agent 小人的状态只取两值（states-agent）。 */
export const AGENT_STATUSES = ['working', 'idle'] as const

export type AgentStatus = (typeof AGENT_STATUSES)[number]

type UnknownObject = { [key: string]: unknown }

export interface StatusEvaluation {
  readonly status: BotStatus
  /** 委派 id 到首次观察到 done 的 tick（states-done）。 */
  readonly doneSeen: ReadonlyMap<string, number>
}

/** live.work.delegations[roomId][] 里的一条委派登记。 */
export interface Delegation {
  readonly id: string
  readonly roomId: string
  readonly botId: string
  readonly status: string | null
  readonly startedAt: number
}

/**
 * state 与 live 的只读视图。live 键优先取 live，缺失时回退 state：
 * 应用内只有 live 键并入顶层的合并全量对象时把 live 传 null。视图键以 state 为先。
 */
class SceneSource {
  constructor(
    private readonly state: UnknownObject | null,
    private readonly live: UnknownObject | null
  ) {}

  liveValue(key: string): unknown {
    return this.live?.[key] ?? this.state?.[key] ?? null
  }

  liveObject(key: string): UnknownObject | null {
    return asObject(this.liveValue(key))
  }

  viewValue(key: string): unknown {
    return this.state?.[key] ?? this.live?.[key] ?? null
  }

  viewObject(key: string): UnknownObject | null {
    return asObject(this.viewValue(key))
  }
}

/** 群轮次的 running 与 speaking：布尔取其真值，字符串取其是否非空，数组取长度大于零（degrade-round-shape）。 */
function roundFlag(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') return value.length > 0
  if (Array.isArray(value)) return value.length > 0
  return false
}

function nonEmpty(obj: UnknownObject | null): boolean {
  return obj !== null && Object.keys(obj).length > 0
}

function hasPending(entries: unknown): boolean {
  const items = asArray(entries)
  if (items === null) return false
  return items.some((entry) => {
    const request = asObject(entry)
    return request !== null && (nonEmptyString(request.status) ?? 'pending') === 'pending'
  })
}

/** 状态判定用到的一次性索引：对同一组 state 与 live 只解析一遍。 */
export class StatusContext {
  private readonly source: SceneSource
  private readonly priority: readonly string[]
  private readonly doneStatus: string
  private readonly doneTicks: number
  private readonly terminal = new Set<string>()
  private readonly errorBots = new Set<string>()
  private readonly offlineBots = new Set<string>()
  private readonly pausedTargets = new Set<string>()
  private readonly idlePausedRooms = new Set<string>()
  private readonly inbox: UnknownObject | null
  private readonly approvalWaiting = new Set<string>()
  private readonly requestWaiting = new Set<string>()
  private readonly workBots = new Set<string>()
  private readonly roomWorking = new Set<string>()
  private readonly speaking = new Set<string>()
  private readonly delegations = new Map<string, Delegation[]>()
  private readonly workingAgents = new Set<string>()

  constructor(spec: SceneSpec, state: unknown, live: unknown | null, rooms: readonly SceneRoom[]) {
    this.source = new SceneSource(asObject(state), asObject(live))
    const priority = spec.list('states', 'states-priority', 'priority')
    // 优先级清单里出现实现不认识的状态时抛错（scene-supported-values-asserted）：否则它会被当成恒不成立而静默跳过。
    for (const name of priority) {
      if (!(BOT_STATUSES as readonly string[]).includes(name)) {
        throw new SceneSpecError(`states-priority 的状态 ${name} 不在实现支持的七个状态之内`)
      }
    }
    this.priority = priority
    this.doneStatus = spec.string('states', 'states-done', 'doneStatus')
    this.doneTicks = spec.int('states', 'states-done', 'doneTicks')
    spec.assertSupported('visiting', 'visiting-delegation', 'pick', 'startedAt-max')
    spec.assertSupported('visiting', 'visiting-delegation', 'tieBreak', 'room-id-codepoint-asc')
    for (const status of spec.list('visiting', 'visiting-delegation', 'terminalStatuses')) this.terminal.add(status)

    for (const value of asArray(this.source.viewValue('bots')) ?? []) {
      const bot = asObject(value)
      const botId = nonEmptyString(bot?.id)
      if (bot === null || botId === null) continue
      if (nonEmpty(asObject(bot.blocked)) || nonEmpty(asObject(bot.failures))) this.errorBots.add(botId)
      if (asBoolean(bot.sessionMissing) === true) this.offlineBots.add(botId)
    }

    const work = this.source.liveObject('work')
    for (const value of asArray(work?.paused) ?? []) {
      const target = nonEmptyString(asObject(value)?.to)
      if (target !== null) this.pausedTargets.add(target)
    }
    for (const room of rooms) {
      if (room.idlePaused) this.idlePausedRooms.add(room.roomId)
    }

    this.inbox = this.source.liveObject('inbox')
    for (const value of asArray(work?.approvals) ?? []) {
      const approval = asObject(value)
      const botId = nonEmptyString(approval?.botId)
      if (approval === null || botId === null || asBoolean(approval.answerable) === false) continue
      if (nonEmptyString(asObject(approval.review)?.status) === 'reviewing') continue
      this.approvalWaiting.add(botId)
    }
    for (const key of ['secretRequests', 'connectorRequests', 'mailRequests']) {
      const requests = this.source.viewObject(key)
      if (requests === null) continue
      for (const [botId, entries] of Object.entries(requests)) {
        if (hasPending(entries)) this.requestWaiting.add(botId)
      }
    }

    const workingBots = asObject(work?.bots)
    if (workingBots !== null) for (const botId of Object.keys(workingBots)) this.workBots.add(botId)
    const workingRooms = asObject(work?.rooms)
    if (workingRooms !== null) {
      for (const entries of Object.values(workingRooms)) {
        for (const value of asArray(entries) ?? []) {
          const entry = asObject(value)
          const botId = nonEmptyString(entry?.botId)
          if (entry === null || botId === null) continue
          this.roomWorking.add(botId)
          if (roundFlag(entry.speaking)) this.speaking.add(botId)
        }
      }
    }

    const byRoom = asObject(work?.delegations)
    if (byRoom !== null) {
      for (const [roomId, entries] of Object.entries(byRoom)) {
        for (const value of asArray(entries) ?? []) {
          const entry = asObject(value)
          const id = nonEmptyString(entry?.id)
          const botId = nonEmptyString(entry?.botId)
          if (entry === null || id === null || botId === null) continue
          const list = this.delegations.get(botId)
          const delegation: Delegation = { id, roomId, botId, status: nonEmptyString(entry.status), startedAt: asInteger(entry.startedAt) ?? 0 }
          if (list === undefined) this.delegations.set(botId, [delegation])
          else list.push(delegation)
        }
      }
    }

    const agents = asObject(work?.agents)
    if (agents !== null) for (const agentId of Object.keys(agents)) this.workingAgents.add(agentId)
  }

  private delegationsOf(botId: string): readonly Delegation[] {
    return this.delegations.get(botId) ?? []
  }

  private isWaiting(botId: string, sessions: readonly string[]): boolean {
    // state.inbox 存在时只看 inbox.items；缺失时按其余来源逐项判定（states-waiting）。
    if (this.inbox !== null) {
      return (asArray(this.inbox.items) ?? []).some((item) => nonEmptyString(asObject(item)?.botId) === botId)
    }
    if (this.approvalWaiting.has(botId) || this.requestWaiting.has(botId)) return true
    const learning = asArray(this.source.liveObject('learning')?.[botId])
    if (learning !== null && learning.length > 0) return true
    const callId = nonEmptyString(asObject(this.source.liveObject('browserHolds')?.[botId])?.callId)
    if (callId !== null) return true
    for (const key of ['questions', 'views']) {
      const entries = this.source.viewObject(key)
      if (entries !== null && sessions.some((sessionId) => sessionId in entries)) return true
    }
    return (asArray(this.source.liveValue('userQuestions')) ?? []).some((item) => {
      const sessionId = nonEmptyString(asObject(item)?.sessionId)
      return sessionId !== null && sessions.includes(sessionId)
    })
  }

  /** 活动委派的目标房间（visiting-delegation）：startedAt 最大，并列取 roomId 码点最小。 */
  delegatedRoomId(botId: string, roomIds: ReadonlySet<string>): string | null {
    return this.activeDelegation(botId, roomIds)?.roomId ?? null
  }

  /**
   * 该 Bot 的有效活动委派：status 不在 terminalStatuses 内且目标房间有效，startedAt 最大，并列取 roomId 码点最小。
   * 目标房间的判定（visiting-delegation）与 delegationStartedAt（interaction-delegation-turn）同用这一次挑选。
   */
  activeDelegation(botId: string, roomIds: ReadonlySet<string>): Delegation | null {
    const active = this.delegationsOf(botId).filter((delegation) => delegation.status === null || !this.terminal.has(delegation.status))
    active.sort((a, b) => b.startedAt - a.startedAt || codepointCompare(a.roomId, b.roomId))
    return active.find((delegation) => roomIds.has(delegation.roomId)) ?? null
  }

  /** live.work.bots[botId].roomId 指向的有效房间。 */
  workRoomId(botId: string, roomIds: ReadonlySet<string>): string | null {
    const workRoom = nonEmptyString(asObject(asObject(this.source.liveObject('work')?.bots)?.[botId])?.roomId)
    return workRoom !== null && roomIds.has(workRoom) ? workRoom : null
  }

  /**
   * 当前所在房间（model-current-room）：优先取 live.work.bots[botId].roomId，
   * 其次取活动委派中 startedAt 最大者的 roomId（startedAt 并列时取 roomId 码点最小者），都没有时为家。
   */
  currentRoomId(botId: string, roomIds: ReadonlySet<string>, homeRoomId: string | null): string | null {
    return this.workRoomId(botId, roomIds) ?? this.delegatedRoomId(botId, roomIds) ?? homeRoomId
  }

  isSpeaking(botId: string): boolean {
    return this.speaking.has(botId)
  }

  /**
   * 按 states-priority 的顺序取第一个成立的判定；返回值带上本 tick 的 doneSeen。
   * previousDoneSeen 是上一场景为该 Bot 记录的 doneSeen，首帧没有上一场景时传 null。
   */
  evaluate(
    botId: string,
    sessions: readonly string[],
    currentRoomId: string | null,
    previousDoneSeen: ReadonlyMap<string, number> | null,
    tick: number
  ): StatusEvaluation {
    // 完成（states-done）：记下每条 done 委派首次观察到的 tick，只保留当前仍为 done 的委派。
    const doneSeen = new Map<string, number>()
    let isDone = false
    let isActive = false
    for (const delegation of this.delegationsOf(botId)) {
      if (delegation.status === this.doneStatus) {
        const firstSeen = previousDoneSeen?.get(delegation.id) ?? tick
        doneSeen.set(delegation.id, firstSeen)
        if (tick - firstSeen < this.doneTicks) isDone = true
      } else if (delegation.status === null || !this.terminal.has(delegation.status)) {
        isActive = true
      }
    }

    // 七个判定各查各的；idle 恒不命中，其余判定都不成立时才落到空闲（states-idle）。
    const holds: Record<BotStatus, () => boolean> = {
      error: () => this.errorBots.has(botId),
      offline: () => this.offlineBots.has(botId),
      paused: () => this.pausedTargets.has(botId) || (currentRoomId !== null && this.idlePausedRooms.has(currentRoomId)),
      waiting: () => this.isWaiting(botId, sessions),
      working: () => this.workBots.has(botId) || this.roomWorking.has(botId) || isActive,
      done: () => isDone,
      idle: () => false
    }
    for (const name of this.priority) {
      const status = name as BotStatus
      if (holds[status]()) return { status, doneSeen }
    }
    return { status: 'idle', doneSeen }
  }

  /** Agent 小人的状态（states-agent）：live.work.agents 含该 agentId 即 working。 */
  agentStatus(agentId: string): AgentStatus {
    return this.workingAgents.has(agentId) ? 'working' : 'idle'
  }
}
