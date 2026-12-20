import { describe, expect, it } from 'vitest'
import { codepointCompare } from './spec'
import { BOT_STATUSES } from './states'
import { buildScene, type Scene, type SceneBot } from './scene'
import { loadAtlas, loadSceneSpec } from './testkit'

const spec = loadSceneSpec()
const atlas = loadAtlas()
const defaultFacing = spec.string('states', 'states-moving', 'defaultFacing')
const doneTicks = spec.int('states', 'states-done', 'doneTicks')
const doneStatus = spec.string('states', 'states-done', 'doneStatus')

type State = Record<string, unknown>
type Live = Record<string, unknown>

/** 一个 Bot b：没有 sectionId，是房间 r1 的成员；r2 的成员是名册外的 x。 */
const baseState = (): State => ({
  sections: [{ id: 's1', name: '一' }, { id: 's2', name: '二' }],
  bots: [{ id: 'b', sessionId: 's-b', parts: ['p-1'], name: 'B' }],
  rooms: [
    { id: 'r1', sectionId: 's1', members: ['b'] },
    { id: 'r2', sectionId: 's2', members: ['x'] }
  ]
})
const idleLive = (): Live => ({ work: { bots: {}, rooms: {}, delegations: {}, paused: [], approvals: [] } })
const sceneOf = (state: State, live: Live | null = idleLive(), previous: Scene | null = null, tick = 0): Scene =>
  buildScene(spec, atlas, state, live, previous, tick)
const botOf = (scene: Scene, botId = 'b'): SceneBot => {
  const bot = scene.bots.find((item) => item.botId === botId)
  if (bot === undefined) throw new Error(`场景里没有 ${botId}`)
  return bot
}
const statusOf = (state: State, live: Live | null = idleLive()): string => botOf(sceneOf(state, live)).status

/** 按需打开各状态的触发条件。 */
function conditions(on: Record<string, boolean>): { state: State; live: Live } {
  const state = baseState()
  const live = idleLive()
  const work = live.work as Record<string, unknown>
  const bot = state.bots as Record<string, unknown>[]
  if (on.error) bot[0]!.blocked = { task: 't1' }
  if (on.offline) bot[0]!.sessionMissing = true
  if (on.paused) work.paused = [{ to: 'b' }]
  if (on.waiting) state.inbox = { items: [{ botId: 'b' }] }
  if (on.working) work.bots = { b: {} }
  return { state, live }
}

describe('首帧形态（visiting-first-scene、states-scene-bot-shape）', () => {
  const scene = sceneOf(baseState())

  it('小人直接位于当前所在房间的工位，moving 为假，waitTicks 为 0，没有上一场景时朝向取默认值', () => {
    const bot = botOf(scene)
    // 小镇布局：r1 是 s1 街区（广场右侧首个街区）的北侧建筑，工位在 (8,2)。
    expect([bot.status, bot.cell, bot.targetCell, bot.moving, bot.waitTicks, bot.speaking, bot.facing]).toEqual([
      'idle',
      { x: 8, y: 2 },
      { x: 8, y: 2 },
      false,
      0,
      false,
      defaultFacing
    ])
    expect([bot.floorId, bot.homeRoomId, bot.currentRoomId, bot.memberRoomIds]).toEqual(['s1', 'r1', 'r1', ['r1']])
    expect(bot.doneSeen.size).toBe(0)
    expect(scene.tick).toBe(0)
  })

  it('记录字段恰为十三个，小人按 botId 码点升序', () => {
    const bot = botOf(scene)
    // 【适配理由：electron-office-actor-interaction 的 SceneBot 新增 delegationStartedAt（states-scene-bot-shape 由 13 字段改为 14），
    //   期望列表加该字段、字段数 13 → 14；标题里的「十三个」是历史文案，「字段集合恰等于规格登记的字段」的意图不变】
    expect(Object.keys(bot).sort(codepointCompare)).toEqual(
      ['botId', 'cell', 'currentRoomId', 'delegationStartedAt', 'doneSeen', 'facing', 'floorId', 'homeRoomId', 'memberRoomIds', 'moving', 'speaking', 'status', 'targetCell', 'waitTicks'].sort(
        codepointCompare
      )
    )
    expect(Object.keys(bot).length).toBe(14)
    expect(scene.bots.map((item) => item.botId)).toEqual(['b', 'x'])
    // 名册外的成员 x 坐在 r2 的工位上：r2 在下一个街区 s2（街区左边界 x 等于 14）的北侧建筑里。
    expect(botOf(scene, 'x').cell).toEqual({ x: 16, y: 2 })
    expect(botOf(scene, 'x').floorId).toBe('s2')
  })

  it('没有活动委派时状态与 tick 无关', () => {
    const later = sceneOf(baseState(), idleLive(), null, 99)
    expect(later.bots).toEqual(scene.bots)
    expect(later.tick).toBe(99)
  })
})

describe('七态互斥且按优先级取第一个成立的（states-priority）', () => {
  const all = { error: true, offline: true, paused: true, waiting: true, working: true }

  it('同时成立时依次取 error、offline、paused、waiting、working，都不成立时为 idle', () => {
    const expected: [Record<string, boolean>, string][] = [
      [all, 'error'],
      [{ ...all, error: false }, 'offline'],
      [{ ...all, error: false, offline: false }, 'paused'],
      [{ ...all, error: false, offline: false, paused: false }, 'waiting'],
      [{ ...all, error: false, offline: false, paused: false, waiting: false }, 'working'],
      [{}, 'idle']
    ]
    for (const [on, status] of expected) {
      const { state, live } = conditions(on)
      expect(statusOf(state, live), JSON.stringify(on)).toBe(status)
    }
  })

  it('优先级顺序读自规格的 priority 参数', () => {
    expect(spec.list('states', 'states-priority', 'priority')).toEqual(['error', 'offline', 'paused', 'waiting', 'working', 'done', 'idle'])
  })

  it('异常：blocked 是非空对象，或 failures 是含至少一个键的对象（states-error）', () => {
    const empty = baseState()
    ;(empty.bots as Record<string, unknown>[])[0]!.blocked = {}
    expect(statusOf(empty)).toBe('idle')
    const failures = baseState()
    ;(failures.bots as Record<string, unknown>[])[0]!.failures = { f1: { message: 'x' } }
    expect(statusOf(failures)).toBe('error')
    const noFailures = baseState()
    ;(noFailures.bots as Record<string, unknown>[])[0]!.failures = {}
    expect(statusOf(noFailures)).toBe('idle')
    const malformed = baseState()
    ;(malformed.bots as Record<string, unknown>[])[0]!.blocked = 'yes'
    expect(statusOf(malformed)).toBe('idle')
  })

  it('暂停：委派暂停指向它，或它当前所在房间 idlePaused；别的房间不影响（states-paused）', () => {
    const paused = baseState()
    const live = idleLive()
    ;(live.work as Record<string, unknown>).paused = [{ to: 'someone-else' }]
    expect(statusOf(paused, live)).toBe('idle')
    const idleRoom = baseState()
    ;(idleRoom.rooms as Record<string, unknown>[])[0]!.idlePaused = true
    expect(statusOf(idleRoom)).toBe('paused')
    const otherRoom = baseState()
    ;(otherRoom.rooms as Record<string, unknown>[])[1]!.idlePaused = true
    expect(statusOf(otherRoom)).toBe('idle')
  })

  it('工作中：live.work.bots 有它、房间轮次含它，或它有活动委派（states-working）', () => {
    const inBot = idleLive()
    ;(inBot.work as Record<string, unknown>).bots = { b: { roomId: 'r1' } }
    expect(statusOf(baseState(), inBot)).toBe('working')
    const inRoom = idleLive()
    ;(inRoom.work as Record<string, unknown>).rooms = { r2: [{ botId: 'b' }] }
    expect(statusOf(baseState(), inRoom)).toBe('working')
    for (const status of ['running', undefined]) {
      const delegated = idleLive()
      ;(delegated.work as Record<string, unknown>).delegations = { r2: [{ id: 'dA', botId: 'b', status, startedAt: 1 }] }
      expect(statusOf(baseState(), delegated), String(status)).toBe('working')
    }
    for (const status of spec.list('visiting', 'visiting-delegation', 'terminalStatuses')) {
      const terminal = idleLive()
      ;(terminal.work as Record<string, unknown>).delegations = { r2: [{ id: 'dA', botId: 'b', status, startedAt: 1 }] }
      expect(statusOf(baseState(), terminal), status).toBe(status === doneStatus ? 'done' : 'idle')
    }
  })
})

describe('等你处理的来源（states-waiting）', () => {
  it('inbox 存在时只看 inbox.items，不再看其余来源', () => {
    const state = baseState()
    state.inbox = { items: [{ botId: 'other' }] }
    const live = idleLive()
    ;(live.work as Record<string, unknown>).approvals = [{ botId: 'b' }]
    expect(statusOf(state, live)).toBe('idle')
    state.inbox = { items: [{ botId: 'b' }] }
    expect(statusOf(state, live)).toBe('waiting')
  })

  it('inbox 缺失时按审批、待处理请求、学习、浏览器占用、提问与用户问题逐项判定', () => {
    const cases: [State, Live, string][] = []
    const approval = idleLive()
    ;(approval.work as Record<string, unknown>).approvals = [{ botId: 'b', answerable: true }]
    cases.push([baseState(), approval, 'waiting'])
    const notAnswerable = idleLive()
    ;(notAnswerable.work as Record<string, unknown>).approvals = [{ botId: 'b', answerable: false }]
    cases.push([baseState(), notAnswerable, 'idle'])
    const reviewing = idleLive()
    ;(reviewing.work as Record<string, unknown>).approvals = [{ botId: 'b', review: { status: 'reviewing' } }]
    cases.push([baseState(), reviewing, 'idle'])
    for (const key of ['secretRequests', 'connectorRequests', 'mailRequests']) {
      const pending = baseState()
      pending[key] = { b: [{ id: 'q1', status: 'pending' }] }
      cases.push([pending, idleLive(), 'waiting'])
      const answered = baseState()
      answered[key] = { b: [{ id: 'q1', status: 'answered' }] }
      cases.push([answered, idleLive(), 'idle'])
    }
    const learning = idleLive()
    learning.learning = { b: [{ id: 'l1' }] }
    cases.push([baseState(), learning, 'waiting'])
    const emptyLearning = idleLive()
    emptyLearning.learning = { b: [] }
    cases.push([baseState(), emptyLearning, 'idle'])
    const browser = idleLive()
    browser.browserHolds = { b: { callId: 'c1' } }
    cases.push([baseState(), browser, 'waiting'])
    const noCall = idleLive()
    noCall.browserHolds = { b: { callId: '' } }
    cases.push([baseState(), noCall, 'idle'])
    for (const sessionKey of ['s-b', 'p-1']) {
      for (const key of ['questions', 'views']) {
        const bySession: State = { ...baseState() }
        bySession[key] = { [sessionKey]: { id: 'q' } }
        cases.push([bySession, idleLive(), 'waiting'])
      }
    }
    const questions = baseState()
    questions.questions = { 'other-session': {} }
    cases.push([questions, idleLive(), 'idle'])
    const userQuestions = idleLive()
    userQuestions.userQuestions = [{ sessionId: 'p-1' }]
    cases.push([baseState(), userQuestions, 'waiting'])
    const otherUserQuestions = idleLive()
    otherUserQuestions.userQuestions = [{ sessionId: 'nope' }]
    cases.push([baseState(), otherUserQuestions, 'idle'])
    for (const [state, liveValue, expected] of cases) expect(statusOf(state, liveValue), JSON.stringify(liveValue)).toBe(expected)
  })
})

describe('完成与 doneSeen（states-done）', () => {
  const done = (status = doneStatus): Live => {
    const value = idleLive()
    ;(value.work as Record<string, unknown>).delegations = { r1: [{ id: 'd1', botId: 'b', status, startedAt: 1 }] }
    return value
  }
  const previousWith = (seen: Record<string, number>): Scene => {
    const first = sceneOf(baseState(), done())
    return { ...first, bots: first.bots.map((bot) => ({ ...bot, doneSeen: new Map(Object.entries(seen)) })) }
  }

  it('首次观察到的 done 委派记下当前 tick，并在 doneTicks 内保持完成', () => {
    const bot = botOf(sceneOf(baseState(), done(), null, 5))
    expect([bot.status, [...bot.doneSeen]]).toEqual(['done', [['d1', 5]]])
    expect(doneTicks).toBeGreaterThan(0)
  })

  it('首次观察 tick 取自上一场景：差值小于 doneTicks 才算完成，否则落到后续状态', () => {
    const fresh = botOf(sceneOf(baseState(), done(), previousWith({ d1: -doneTicks }), 0))
    expect([...fresh.doneSeen]).toEqual([['d1', -doneTicks]])
    expect(fresh.status).toBe('idle')
    const recent = botOf(sceneOf(baseState(), done(), previousWith({ d1: 1 - doneTicks }), 0))
    expect(recent.status).toBe('done')
  })

  it('doneSeen 只保留当前仍为 done 的委派', () => {
    const retained = botOf(sceneOf(baseState(), done(), previousWith({ d0: -1, d1: 1 - doneTicks }), 0))
    expect([...retained.doneSeen]).toEqual([['d1', 1 - doneTicks]])
    const gone = botOf(sceneOf(baseState(), done('stopped'), previousWith({ d1: -1 }), 0))
    expect([...gone.doneSeen]).toEqual([])
    expect(gone.status).toBe('idle')
  })

  it('完成的优先级低于工作中：同时有活动委派时显示工作中', () => {
    const both = idleLive()
    ;(both.work as Record<string, unknown>).delegations = {
      r1: [
        { id: 'd1', botId: 'b', status: doneStatus, startedAt: 1 },
        { id: 'd2', botId: 'b', status: 'running', startedAt: 2 }
      ]
    }
    expect(statusOf(baseState(), both)).toBe('working')
  })
})

describe('群内发言是独立于状态的标志（states-speaking、degrade-round-shape）', () => {
  const speakingWith = (value: unknown): boolean => {
    const liveValue = idleLive()
    ;(liveValue.work as Record<string, unknown>).rooms = { r1: [{ botId: 'b', speaking: value }] }
    return botOf(sceneOf(baseState(), liveValue)).speaking
  }

  it('布尔取真值，字符串取是否非空，数组取长度大于零，其余为假', () => {
    expect([true, false, 'yes', '', ['a'], [], null, 3].map(speakingWith)).toEqual([true, false, true, false, true, false, false, false])
  })

  it('发言是独立标志，不是第八个状态：轮次条目本身让 Bot 处于工作中', () => {
    const liveValue = idleLive()
    ;(liveValue.work as Record<string, unknown>).rooms = { r1: [{ botId: 'b', speaking: true }] }
    const bot = botOf(sceneOf(baseState(), liveValue))
    expect([bot.status, bot.speaking]).toEqual(['working', true])
    expect(BOT_STATUSES).not.toContain('speaking')
    expect(botOf(sceneOf(baseState())).speaking).toBe(false)
  })
})

describe('当前所在房间（model-current-room、visiting-delegation）', () => {
  it('优先取 live.work.bots 的 roomId，不是成员时坐访客位', () => {
    const liveValue = idleLive()
    ;(liveValue.work as Record<string, unknown>).bots = { b: { roomId: 'r2' } }
    const bot = botOf(sceneOf(baseState(), liveValue))
    expect([bot.currentRoomId, bot.floorId, bot.homeRoomId]).toEqual(['r2', 's2', 'r1'])
    // 访客位从建筑内部最上一行起按 x 递增：r2 的内部左上角是 (15,1)。
    expect(bot.cell).toEqual({ x: 15, y: 1 })
  })

  it('roomId 指向不存在的房间时落到家', () => {
    const liveValue = idleLive()
    ;(liveValue.work as Record<string, unknown>).bots = { b: { roomId: 'no-such-room' } }
    expect(botOf(sceneOf(baseState(), liveValue)).currentRoomId).toBe('r1')
  })

  // live.work.delegations 的形态是房间 id 到委派数组的映射（tech/dsbot-api 的 0.4.7 登记）：房间是外层的键，条目不带 roomId。
  const delegated = (entries: { room: string; id: string; status?: string; startedAt?: number }[]): string | null => {
    const byRoom: Record<string, Record<string, unknown>[]> = {}
    for (const entry of entries) {
      const { room, ...fields } = entry
      byRoom[room] = [...(byRoom[room] ?? []), { botId: 'b', ...fields }]
    }
    const liveValue = idleLive()
    ;(liveValue.work as Record<string, unknown>).delegations = byRoom
    return botOf(sceneOf(baseState(), liveValue)).currentRoomId
  }

  it('其次取活动委派中 startedAt 最大者所在的房间（visiting-delegation、model-current-room）', () => {
    expect(delegated([{ room: 'r2', id: 'dA', status: 'running', startedAt: 5 }, { room: 'r1', id: 'dB', status: 'running', startedAt: 9 }])).toBe('r1')
    expect(delegated([{ room: 'r2', id: 'dA', status: 'running', startedAt: 9 }, { room: 'r1', id: 'dB', status: 'running', startedAt: 5 }])).toBe('r2')
    expect(delegated([{ room: 'r2', id: 'dA', status: 'running' }, { room: 'r1', id: 'dB', status: 'running', startedAt: 1 }])).toBe('r1')
  })

  it('startedAt 并列时取 roomId 码点最小者；缺失的 startedAt 按 0', () => {
    expect(delegated([{ room: 'r2', id: 'dA', status: 'running', startedAt: 9 }, { room: 'r1', id: 'dB', status: 'running', startedAt: 9 }])).toBe('r1')
    expect(delegated([{ room: 'r2', id: 'dA', status: 'running' }, { room: 'r1', id: 'dB', status: 'running', startedAt: 0 }])).toBe('r1')
    expect(delegated([{ room: 'r2', id: 'dA', status: 'running' }])).toBe('r2')
  })

  it('并列按码点序：U+E000 小于 U+10000，而 UTF-16 码元序恰好相反（serialization-codepoint-order）', () => {
    expect('\u{10000}' < '\uE000').toBe(true)
    const state = baseState()
    state.rooms = [...(state.rooms as Record<string, unknown>[]), { id: '\u{10000}', members: [] }, { id: '\uE000', members: [] }]
    const liveValue = idleLive()
    ;(liveValue.work as Record<string, unknown>).delegations = {
      '\u{10000}': [{ id: 'dA', botId: 'b', status: 'running', startedAt: 3 }],
      '\uE000': [{ id: 'dB', botId: 'b', status: 'running', startedAt: 3 }]
    }
    expect(botOf(sceneOf(state, liveValue)).currentRoomId).toBe('\uE000')
  })

  it('活动委派指向已不存在的房间、或委派已到终态时都不采纳，落回家', () => {
    expect(delegated([{ room: 'no-such-room', id: 'dA', status: 'running', startedAt: 9 }])).toBe('r1')
    for (const status of spec.list('visiting', 'visiting-delegation', 'terminalStatuses')) {
      expect(delegated([{ room: 'r2', id: 'dA', status, startedAt: 9 }]), status).toBe('r1')
    }
    expect(delegated([{ room: 'no-such-room', id: 'dA', status: 'running', startedAt: 9 }, { room: 'r2', id: 'dB', status: 'running', startedAt: 1 }])).toBe('r2')
    // 条目缺 botId 或缺 id 时整条不采纳。
    const orphan = idleLive()
    ;(orphan.work as Record<string, unknown>).delegations = { r2: [{ id: 'dA', status: 'running', startedAt: 9 }, { botId: 'b', status: 'running', startedAt: 9 }] }
    expect(botOf(sceneOf(baseState(), orphan)).currentRoomId).toBe('r1')
  })

  it('多个访客按 botId 码点升序依次占访客位', () => {
    const state = baseState()
    state.bots = [...(state.bots as Record<string, unknown>[]), { id: 'a' }]
    const liveValue = idleLive()
    ;(liveValue.work as Record<string, unknown>).bots = { b: { roomId: 'r2' }, a: { roomId: 'r2' } }
    const scene = sceneOf(state, liveValue)
    expect([botOf(scene, 'a').cell, botOf(scene, 'b').cell]).toEqual([
      { x: 15, y: 1 },
      { x: 16, y: 1 }
    ])
  })
})

describe('场景是输入与 tick 的纯函数（model-scene-purity）', () => {
  it('同一组输入与同一 tick 产出逐项相同的场景', () => {
    const state = baseState()
    state.inbox = { items: [{ botId: 'b' }] }
    const liveValue = idleLive()
    ;(liveValue.work as Record<string, unknown>).rooms = { r1: [{ botId: 'b', speaking: true }] }
    const first = sceneOf(state, liveValue, null, 3)
    const second = sceneOf(structuredClone(state), structuredClone(liveValue), null, 3)
    expect(JSON.parse(JSON.stringify(second.bots, (_, value) => (value instanceof Map ? [...value] : value)))).toEqual(
      JSON.parse(JSON.stringify(first.bots, (_, value) => (value instanceof Map ? [...value] : value)))
    )
    expect(second.agents).toEqual(first.agents)
    expect([...second.layouts.keys()]).toEqual([...first.layouts.keys()])
  })

  it('只有合并后的全量对象时 live 传 null，live 键从 state 顶层读取', () => {
    const merged = baseState()
    merged.work = { bots: { b: { roomId: 'r1' } }, rooms: { r1: [{ botId: 'b', speaking: true }] }, delegations: {}, paused: [], approvals: [] }
    const bot = botOf(sceneOf(merged, null))
    expect([bot.status, bot.speaking]).toEqual(['working', true])
  })
})
