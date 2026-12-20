/**
 * 村民互动（scene-spec 的 interaction 分区，变更 electron-office-actor-interaction）的参考实现测试：规则读取与硬失败、
 * 朝向优先级、同建筑说话转向（最小 botId 说话者、多数方向与平局）、新委派与 delegationStartedAt、
 * 等你处理小人的举手格候选（排除访客顶行、成员工位与已摆放家具格）与分配、走到举手格与作答后回工位。
 * 布局坐标取自真实规格（twoRoomState：room-1 北侧建筑门 (9,7)、room-2 南侧建筑门 (9,9)），不在测试里另写一套布局。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { roomFurnitureCells } from './idle-stroll'
import {
  assignRaiseCells,
  delegationStartedAtOf,
  directionToward,
  FACING_PRIORITY,
  hasNewDelegation,
  inRoomBox,
  raiseCells,
  readInteractionRules,
  speakingFacing,
  finalFacing
} from './interaction'
import { type Cell, type RoomBox } from './layout'
import { directionBetween, manhattan } from './pathfinding'
import { buildScene, encodeScene, parsePreviousScene, type Scene, type SceneBot } from './scene'
import { parseSceneSpec, SceneSpecError, type SceneSpec } from './spec'
import { envelopeValue, fixturePath, loadAtlas, loadSceneSpec, repoRoot } from './testkit'

const spec = loadSceneSpec()
const atlas = loadAtlas()
const rules = readInteractionRules(spec)
const DEFAULT_FACING = spec.string('states', 'states-moving', 'defaultFacing')

const EMPTY_WORK = { activeRooms: [], approvals: [], bots: {}, delegations: {}, paused: [], rooms: {}, steered: {}, turns: {}, waiting: {} }
const emptyLive = (): unknown => ({ work: { ...EMPTY_WORK } })

interface StateJson {
  bots: { id: string; name: string; sessionId: string }[]
  rooms: { id: string; name: string; sectionId: string; members: string[] }[]
  sections: { id: string; name: string }[]
  inbox?: { items: { botId: string }[] }
  [key: string]: unknown
}

/** 一个街区两栋建筑：room-1 北侧（工位 (8,2)、(10,2)，门 (9,7)），room-2 南侧（工位 (8,11)，门 (9,9)），主路行 y 等于 8。 */
function twoRoomState(): StateJson {
  return {
    sections: [{ id: 'sec-a', name: 'Alpha' }],
    rooms: [
      { id: 'room-1', name: 'R1', sectionId: 'sec-a', members: ['bot-a', 'bot-b'] },
      { id: 'room-2', name: 'R2', sectionId: 'sec-a', members: ['bot-c'] }
    ],
    bots: [
      { id: 'bot-a', name: 'A', sessionId: 'bot-a' },
      { id: 'bot-b', name: 'B', sessionId: 'bot-b' },
      { id: 'bot-c', name: 'C', sessionId: 'bot-c' }
    ]
  }
}

function firstFrame(state: unknown, live: unknown = emptyLive()): Scene {
  return buildScene(spec, atlas, state, live, null, 0)
}

/** 以上一场景推进到下一 tick。 */
function next(scene: Scene, state: unknown, live: unknown = emptyLive(), tick = scene.tick + 1): Scene {
  return buildScene(spec, atlas, state, live, { tick: scene.tick, bots: scene.bots }, tick)
}

function botOf(scene: Scene, botId: string): SceneBot {
  const bot = scene.bots.find((item) => item.botId === botId)
  if (bot === undefined) throw new Error(`场景里没有 ${botId}`)
  return bot
}

function boxOf(scene: Scene, roomId: string): RoomBox {
  const box = scene.layouts.values().next().value!.rooms.find((item) => item.roomId === roomId)
  if (box === undefined) throw new Error(`布局里没有房间 ${roomId}`)
  return box
}

const at = (cell: Cell): string => `${cell.x},${cell.y}`
const sameCell = (a: Cell, b: Cell): boolean => a.x === b.x && a.y === b.y

function specWithParam(ruleId: string, param: string, value: unknown): SceneSpec {
  const copy = JSON.parse(readFileSync(`${repoRoot}testdata/pixel-office/scene-spec.json`, 'utf8')) as {
    partitions: { interaction: { rules: { id: string; params: Record<string, unknown> }[] } }
  }
  const rule = copy.partitions.interaction.rules.find((item) => item.id === ruleId)
  if (rule === undefined) throw new Error(`场景规格里没有规则 ${ruleId}`)
  rule.params[param] = value
  return parseSceneSpec(JSON.stringify(copy))
}

describe('规则读取与支持取值断言（scene-supported-values-asserted）', () => {
  it('interaction 分区四条规则的参数都是规格登记的唯一取值', () => {
    expect(spec.string('interaction', 'interaction-facing-priority', 'priority')).toBe('displacement,speaking,new-delegation,retain-previous')
    expect(FACING_PRIORITY).toBe('displacement,speaking,new-delegation,retain-previous')
    expect(rules.directionOrder).toEqual(['up', 'right', 'down', 'left'])
    expect(spec.list('interaction', 'interaction-speaking-turn', 'directionOrder')).toEqual(['up', 'right', 'down', 'left'])
    expect(spec.string('interaction', 'interaction-waiting-raise', 'exclude')).toBe('interior-excluding-top-visitor-row-room-seats-and-placed-furniture')
  })

  it('把实现不支持的取值写进 interaction 规则时读规则即抛 SceneSpecError 并点名参数，不静默沿用', () => {
    const cases: [string, string, unknown][] = [
      ['interaction-facing-priority', 'priority', 'speaking,displacement,new-delegation,retain-previous'],
      ['interaction-facing-priority', 'noPrevious', 'keep-zero'],
      ['interaction-speaking-turn', 'sameBuilding', 'same-floor'],
      ['interaction-speaking-turn', 'listenerFacing', 'away-from-speaker'],
      ['interaction-speaking-turn', 'multipleSpeakers', 'bot-id-codepoint-desc'],
      ['interaction-speaking-turn', 'speakerFacing', 'nearest-other-bot'],
      ['interaction-speaking-turn', 'directionToward', 'dominant-axis-y-first'],
      ['interaction-speaking-turn', 'noTarget', 'retain-previous'],
      ['interaction-delegation-turn', 'source', 'state.work.delegations'],
      ['interaction-delegation-turn', 'terminalStatuses', 'done,failed'],
      ['interaction-delegation-turn', 'pick', 'active-startedAt-min'],
      ['interaction-delegation-turn', 'target', 'target-room-seat'],
      ['interaction-delegation-turn', 'previousField', 'SceneBot.speaking'],
      ['interaction-delegation-turn', 'newWhen', 'startedAt-not-equal-previous'],
      ['interaction-delegation-turn', 'previousMissing', 'keep-previous'],
      ['interaction-waiting-raise', 'source', 'states-working'],
      ['interaction-waiting-raise', 'targetRoom', 'home-room-id'],
      ['interaction-waiting-raise', 'exclude', 'interior-only'],
      ['interaction-waiting-raise', 'order', 'manhattan-to-door-desc-then-y-asc-then-x-asc'],
      ['interaction-waiting-raise', 'assignment', 'waiting-bot-id-codepoint-desc'],
      ['interaction-waiting-raise', 'overflow', 'nearest-candidate'],
      ['interaction-waiting-raise', 'noRoom', 'plaza-center']
    ]
    for (const [ruleId, param, value] of cases) {
      expect(() => readInteractionRules(specWithParam(ruleId, param, value)), `${ruleId}.${param}`).toThrow(SceneSpecError)
      expect(() => readInteractionRules(specWithParam(ruleId, param, value)), `${ruleId}.${param}`).toThrow(param)
    }
    // 构建场景同样硬失败：不支持取值不会带着旧逻辑产出场景。
    expect(() => buildScene(specWithParam('interaction-waiting-raise', 'overflow', 'nearest-candidate'), atlas, twoRoomState(), emptyLive(), null, 0)).toThrow(
      SceneSpecError
    )
  })

  it('说话者平局方向表 directionOrder 必须是 up、right、down、left 各一次，否则抛错', () => {
    expect(() => readInteractionRules(specWithParam('interaction-speaking-turn', 'directionOrder', 'up,up,down,left'))).toThrow('directionOrder')
    expect(() => readInteractionRules(specWithParam('interaction-speaking-turn', 'directionOrder', 'up,right,down,sideways'))).toThrow('directionOrder')
    // 调整四个方向的先后是允许的：只影响说话者人数并列时取哪个方向。
    expect(readInteractionRules(specWithParam('interaction-speaking-turn', 'directionOrder', 'down,up,left,right')).directionOrder).toEqual(['down', 'up', 'left', 'right'])
  })
})

describe('directionToward（dominant-axis-x-first）', () => {
  const origin = { x: 5, y: 5 }
  it('四正方向与四斜角：两轴绝对值相等取水平轴 x 优先，不等取绝对值较大的轴', () => {
    expect(directionToward(origin, { x: 5, y: 3 })).toBe('up')
    expect(directionToward(origin, { x: 8, y: 5 })).toBe('right')
    expect(directionToward(origin, { x: 5, y: 9 })).toBe('down')
    expect(directionToward(origin, { x: 2, y: 5 })).toBe('left')
    // 斜角：|dx| 等于 |dy| 取水平轴
    expect(directionToward(origin, { x: 7, y: 3 })).toBe('right')
    expect(directionToward(origin, { x: 3, y: 7 })).toBe('left')
    // 斜角：竖直轴绝对值更大取竖直轴
    expect(directionToward(origin, { x: 6, y: 8 })).toBe('down')
    expect(directionToward(origin, { x: 4, y: 2 })).toBe('up')
    expect(directionToward(origin, { x: 9, y: 4 })).toBe('right')
    expect(directionToward(origin, { x: 0, y: 6 })).toBe('left')
    expect(directionToward(origin, { x: 3, y: 1 })).toBe('up')
    expect(directionToward(origin, { x: 7, y: 9 })).toBe('down')
  })

  it('同一格没有方向：返回 null', () => {
    expect(directionToward(origin, { x: 5, y: 5 })).toBeNull()
  })
})

describe('新委派判定与 delegationStartedAt（interaction-delegation-turn）', () => {
  it('delegationStartedAt 取所选有效活动委派的 startedAt，没有活动委派为 null', () => {
    expect(delegationStartedAtOf(null)).toBeNull()
    expect(delegationStartedAtOf({ startedAt: 0 })).toBe(0)
    expect(delegationStartedAtOf({ startedAt: 300 })).toBe(300)
  })

  it('本 tick 的值严格大于上一场景才算新委派：上一场景缺失或 null 按 0，相等或变小都不算，当前为 null 不算', () => {
    expect(hasNewDelegation(200, null)).toBe(true)
    expect(hasNewDelegation(200, 100)).toBe(true)
    expect(hasNewDelegation(200, 200)).toBe(false)
    expect(hasNewDelegation(100, 200)).toBe(false)
    expect(hasNewDelegation(null, 100)).toBe(false)
    expect(hasNewDelegation(null, null)).toBe(false)
    expect(hasNewDelegation(1, 0)).toBe(true)
    expect(hasNewDelegation(0, 0)).toBe(false)
  })

  it('多个活动委派取 startedAt 最大、并列取 roomId 码点最小者；终态委派与目标房间无效的委派不计', () => {
    const state = twoRoomState()
    const quiet = firstFrame(state)
    const picked = {
      work: {
        ...EMPTY_WORK,
        bots: { 'bot-c': {} },
        delegations: {
          'room-2': [
            { id: 'd-picked', botId: 'bot-c', status: 'running', startedAt: 300 },
            { id: 'd-old', botId: 'bot-c', status: 'stopped', startedAt: 900 },
            { id: 'd-small', botId: 'bot-c', status: 'running', startedAt: 100 }
          ],
          'room-not-exists': [{ id: 'd-void', botId: 'bot-c', status: 'running', startedAt: 800 }]
        }
      }
    }
    // startedAt 最大且目标房间有效的是 room-2 的 300（终态的 900 与目标房间无效的 800 都不计）；
    // 委派目标就是当前所在房间，bot-c 静止在工位并转向 room-2 的门 (9,9)。
    const scene = next(quiet, state, picked)
    expect(botOf(scene, 'bot-c').delegationStartedAt).toBe(300)
    expect(botOf(scene, 'bot-c').currentRoomId).toBe('room-2')
    expect(botOf(scene, 'bot-c')).toMatchObject({ cell: { x: 8, y: 11 }, moving: false, facing: 'up' })
    // 没有活动委派的 Bot 输出 null。
    expect(botOf(scene, 'bot-a').delegationStartedAt).toBeNull()
    expect(botOf(scene, 'bot-b').delegationStartedAt).toBeNull()
    // startedAt 并列（room-1 与 room-2 都是 300）时取 roomId 码点最小的 room-1：bot-c 成了 room-1 的访客。
    const tied = {
      work: {
        ...picked.work,
        delegations: { ...picked.work.delegations, 'room-1': [{ id: 'd-tie', botId: 'bot-c', status: 'running', startedAt: 300 }] }
      }
    }
    const tieScene = next(quiet, state, tied)
    expect(botOf(tieScene, 'bot-c')).toMatchObject({ currentRoomId: 'room-1', delegationStartedAt: 300 })
  })
})

describe('说话规则（interaction-speaking-turn）的纯函数', () => {
  const order = ['up', 'right', 'down', 'left'] as const
  const actor = (botId: string, x: number, y: number, speaking = false) => ({ botId, cell: { x, y }, currentRoomId: 'room-1', speaking })

  it('听者面向 botId 码点最小的说话者，不管说话者站在哪一侧', () => {
    const listener = actor('listener', 5, 5)
    expect(speakingFacing(listener, [actor('speaker-b', 8, 5, true), actor('speaker-a', 2, 5, true)], order)).toBe('left')
    expect(speakingFacing(listener, [actor('speaker-b', 8, 5, true), actor('speaker-a', 5, 1, true)], order)).toBe('up')
  })

  it('说话者面向其他小人中人数最多的方向', () => {
    const speaker = actor('speaker', 5, 5, true)
    expect(speakingFacing(speaker, [actor('p', 6, 5), actor('q', 9, 5), actor('r', 5, 9)], order)).toBe('right')
    expect(speakingFacing(speaker, [actor('p', 6, 5), actor('q', 5, 9), actor('r', 5, 12)], order)).toBe('down')
    // 其他说话者也计入人数
    expect(speakingFacing(speaker, [actor('p', 5, 1, true), actor('q', 4, 5), actor('r', 0, 5)], order)).toBe('left')
  })

  it('人数并列时按 directionOrder 取先出现的方向', () => {
    const speaker = actor('speaker', 5, 5, true)
    const others = [actor('p', 6, 5), actor('q', 5, 9)]
    expect(speakingFacing(speaker, others, ['up', 'right', 'down', 'left'])).toBe('right')
    expect(speakingFacing(speaker, others, ['down', 'up', 'left', 'right'])).toBe('down')
  })

  it('没有其他小人、与目标同格或方向无定义时不给出方向，落到下一优先级', () => {
    expect(speakingFacing(actor('speaker', 5, 5, true), [], order)).toBeNull()
    expect(speakingFacing(actor('speaker', 5, 5, true), [actor('p', 5, 5)], order)).toBeNull()
    expect(speakingFacing(actor('listener', 5, 5), [], order)).toBeNull()
    expect(speakingFacing(actor('listener', 5, 5), [actor('quiet', 8, 5)], order)).toBeNull()
    expect(speakingFacing(actor('listener', 5, 5), [actor('speaker', 5, 5, true)], order)).toBeNull()
  })
})

describe('举手格候选与分配（interaction-waiting-raise）', () => {
  it('候选按距门格曼哈顿升序、再 y 升序、x 升序排列，排除访客顶行、成员工位与 roomFurnitureCells 推出的家具格', () => {
    const scene = firstFrame(twoRoomState())
    const south = boxOf(scene, 'room-2')
    const cells = raiseCells(south)
    // 南侧建筑门在顶墙 (9,9)：候选依次是 (9,11)、(10,11)、(7,11)……工位 (8,11)、访客顶行 y 等于 10 与家具格都不在其中。
    expect(cells.slice(0, 3).map(at)).toEqual(['9,11', '10,11', '7,11'])
    const furniture = roomFurnitureCells(south).map(at)
    expect(furniture).toContain('9,12')
    expect(furniture).toContain('9,10')
    for (const cell of cells) {
      expect(cell.y, at(cell)).not.toBe(south.interior.y)
      expect(south.seats.some((seat) => sameCell(seat, cell)), at(cell)).toBe(false)
      expect(furniture, at(cell)).not.toContain(at(cell))
    }
    const sorted = [...cells].sort((a, b) => manhattan(a, south.door) - manhattan(b, south.door) || a.y - b.y || a.x - b.x)
    expect(cells.map(at)).toEqual(sorted.map(at))
  })

  it('同房间等待的小人按 botId 码点升序依次取第 k 个候选格，互不重叠；候选不足的小人分不到格', () => {
    const scene = firstFrame(twoRoomState())
    const south = boxOf(scene, 'room-2')
    const cells = raiseCells(south)
    const assigned = assignRaiseCells(['bot-c', 'bot-a', 'bot-b'], south)
    expect([...assigned.keys()]).toEqual(['bot-c', 'bot-a', 'bot-b'])
    expect(assigned.get('bot-c')).toEqual(cells[0])
    expect(assigned.get('bot-a')).toEqual(cells[1])
    expect(assigned.get('bot-b')).toEqual(cells[2])
    // 小房间：内部只有一列两行且都是工位，没有候选
    const tiny: RoomBox = {
      roomId: 'tiny',
      x: 0,
      y: 0,
      width: 3,
      height: 4,
      interior: { x: 1, y: 1, width: 1, height: 2 },
      door: { x: 1, y: 3 },
      seats: [
        { botId: 's1', x: 1, y: 2 },
        { botId: 's2', x: 1, y: 1 }
      ]
    }
    expect(raiseCells(tiny)).toEqual([])
    expect([...assignRaiseCells(['bot-a', 'bot-b'], tiny).keys()]).toEqual([])
    // 内部两列两行、右下角那格是绿植：顶行、工位与家具之外没有候选
    const narrow: RoomBox = { ...tiny, interior: { x: 1, y: 1, width: 2, height: 2 }, seats: [{ botId: 's1', x: 1, y: 2 }] }
    expect(roomFurnitureCells(narrow).map(at)).toContain('2,2')
    expect(raiseCells(narrow)).toEqual([])
    // 内部三列三行：家具是绿植 (3,3)、沙发 (1,3)、目标条 (2,1)、便签墙 (3,1)、白板 (1,1)，工位桌因沙发占了 (1,3) 整组省略；
    // 候选依次是距门 (2,4) 最近的 (2,3)、(2,2)、(3,2)，四个等待者只有前三个分到格。
    const wide: RoomBox = { ...tiny, width: 5, height: 6, interior: { x: 1, y: 1, width: 3, height: 3 }, door: { x: 2, y: 4 }, seats: [{ botId: 's1', x: 1, y: 2 }] }
    expect(roomFurnitureCells(wide).map(at)).toEqual(['3,3', '1,3', '2,1', '3,1', '1,1'])
    expect(raiseCells(wide).map(at)).toEqual(['2,3', '2,2', '3,2'])
    expect([...assignRaiseCells(['w-a', 'w-b', 'w-c', 'w-d'], wide).entries()].map(([botId, cell]) => `${botId}:${at(cell)}`)).toEqual(['w-a:2,3', 'w-b:2,2', 'w-c:3,2'])
  })

  it('inRoomBox：房间内部与门格算同建筑，外墙与房间外不算', () => {
    const scene = firstFrame(twoRoomState())
    const north = boxOf(scene, 'room-1')
    expect(inRoomBox(north, { x: 8, y: 2 })).toBe(true)
    expect(inRoomBox(north, north.door)).toBe(true)
    expect(inRoomBox(north, { x: 6, y: 0 })).toBe(false)
    expect(inRoomBox(north, { x: 9, y: 8 })).toBe(false)
  })
})

describe('朝向优先级（interaction-facing-priority）的纯函数', () => {
  const base = { hasPrevious: true, cell: { x: 5, y: 5 }, previousCell: { x: 5, y: 5 }, displacementFacing: 'down', speaking: null, delegation: null, previousFacing: 'left', defaultFacing: 'down' }

  it('位移 > speaking > new-delegation > 沿用上一拍；上一场景没有记录时取 defaultFacing', () => {
    expect(finalFacing({ ...base, cell: { x: 6, y: 5 }, displacementFacing: 'right', speaking: 'up', delegation: 'down' })).toBe('right')
    expect(finalFacing({ ...base, speaking: 'up', delegation: 'down' })).toBe('up')
    expect(finalFacing({ ...base, delegation: 'down' })).toBe('down')
    expect(finalFacing(base)).toBe('left')
    expect(finalFacing({ ...base, hasPrevious: false, speaking: 'up', delegation: 'down' })).toBe('down')
    // 格为 null 与上一场景不同也算位移格变，取位移结算给出的朝向
    expect(finalFacing({ ...base, cell: null, displacementFacing: 'up' })).toBe('up')
  })
})

describe('朝向优先级与说话转向进入场景输出', () => {
  it('首帧取 defaultFacing 且不应用说话与新委派朝向；Agent 小人的朝向不变', () => {
    const state = twoRoomState()
    const live = {
      work: {
        ...EMPTY_WORK,
        bots: { 'bot-a': {}, 'bot-b': {}, 'bot-c': {} },
        rooms: { 'room-1': [{ botId: 'bot-a', speaking: true }] },
        delegations: { 'room-2': [{ id: 'd1', botId: 'bot-c', status: 'running', startedAt: 200 }] }
      }
    }
    const scene = buildScene(spec, atlas, state, live, null, 0)
    for (const bot of scene.bots) expect(bot.facing, bot.botId).toBe(DEFAULT_FACING)
    // 首帧照样输出 delegationStartedAt，只是不应用互动朝向
    expect(botOf(scene, 'bot-c').delegationStartedAt).toBe(200)
    const withAgent = { ...state, agents: [{ id: 'agent-1', name: 'Agent' }] }
    const agentLive = { ...live, work: { ...live.work, agents: { 'agent-1': {} } } }
    expect(buildScene(spec, atlas, withAgent, agentLive, null, 0).agents[0]!.facing).toBe(DEFAULT_FACING)
  })

  it('同建筑有人发言：静止的听者面向说话者、说话者面向同建筑其他小人，广场与别处的小人不受影响', () => {
    const state = twoRoomState()
    const working = { work: { ...EMPTY_WORK, bots: { 'bot-a': {}, 'bot-b': {}, 'bot-c': {} } } }
    const quiet = firstFrame(state, working)
    expect([botOf(quiet, 'bot-a').cell, botOf(quiet, 'bot-b').cell, botOf(quiet, 'bot-c').cell]).toEqual([
      { x: 8, y: 2 },
      { x: 10, y: 2 },
      { x: 8, y: 11 }
    ])
    const talking = { work: { ...working.work, rooms: { 'room-1': [{ botId: 'bot-a', speaking: true }] } } }
    const scene = next(quiet, state, talking)
    expect(botOf(scene, 'bot-a')).toMatchObject({ cell: { x: 8, y: 2 }, facing: 'right', moving: false, speaking: true })
    expect(botOf(scene, 'bot-b')).toMatchObject({ cell: { x: 10, y: 2 }, facing: 'left', moving: false, speaking: false })
    // bot-c 在另一栋建筑里：没有同建筑的说话者，沿用上一场景 facing
    expect(botOf(scene, 'bot-c')).toMatchObject({ cell: { x: 8, y: 11 }, facing: DEFAULT_FACING })
  })

  it('位移优先于说话与新委派：本 tick 走动的小人取位移方向', () => {
    // idle-stroll 夹具：session-room-1 五名成员静止在工作中，工位按 botId 码点升序 (8,2)、(10,2)、(8,7)、(10,7)、(8,12)。
    const state = envelopeValue(fixturePath('idle-stroll', 'state'))
    const baseLive = envelopeValue(fixturePath('idle-stroll', 'live')) as { work: Record<string, unknown> & { delegations: Record<string, unknown[]> } }
    const quiet = firstFrame(state, baseLive)
    // 说话者 idle-b-stay-0 在 idle-a-up-2 右侧的工位 (10,2)：idle-a-up-2 若静止会面向 right。
    const talking = { work: { ...baseLive.work, rooms: { 'session-room-1': [{ botId: 'idle-b-stay-0', speaking: true }] } } }
    // 对照：没有被委派时静止，按说话规则面向右侧的说话者。
    const still = next(quiet, state, talking)
    expect(botOf(still, 'idle-a-up-2')).toMatchObject({ cell: { x: 8, y: 2 }, facing: 'right', moving: false })
    // 同时被委派去南侧的 session-room-2：第一步向下走，朝向取位移方向而不是说话方向。
    const live = { work: { ...talking.work, delegations: { 'session-room-2': [{ id: 'd-a', botId: 'idle-a-up-2', status: 'running', startedAt: 50 }] } } }
    const scene = next(quiet, state, live)
    const a = botOf(scene, 'idle-a-up-2')
    expect(a.moving).toBe(true)
    expect(a.facing).toBe(directionBetween({ x: 8, y: 2 }, a.cell as Cell))
    expect(a.facing).not.toBe('right')
    expect(a.delegationStartedAt).toBe(50)
    expect(botOf(scene, 'idle-b-stay-0')).toMatchObject({ cell: { x: 10, y: 2 }, moving: false, speaking: true })
  })

  it('上一场景没有该小人的记录时取 defaultFacing 且不应用互动朝向', () => {
    const state = twoRoomState()
    const working = { work: { ...EMPTY_WORK, bots: { 'bot-a': {}, 'bot-b': {}, 'bot-c': {} }, rooms: { 'room-1': [{ botId: 'bot-a', speaking: true }] } } }
    const quiet = firstFrame(state, working)
    // 上一场景里去掉 bot-b 的记录：它本 tick 重新出现，直接落在目标格
    const scene = buildScene(spec, atlas, state, working, { tick: quiet.tick, bots: quiet.bots.filter((bot) => bot.botId !== 'bot-b') }, 1)
    expect(botOf(scene, 'bot-b')).toMatchObject({ cell: { x: 10, y: 2 }, facing: DEFAULT_FACING })
  })
})

describe('新委派转向与举手格进入场景输出', () => {
  it('静止的小人出现新委派时转向目标建筑门格；旧委派不再转向；已站在门格时沿用上一拍', () => {
    const state = twoRoomState()
    const quiet = firstFrame(state)
    const delegated = { work: { ...EMPTY_WORK, bots: { 'bot-c': {} }, delegations: { 'room-2': [{ id: 'd-c', botId: 'bot-c', status: 'running', startedAt: 200 }] } } }
    const scene = next(quiet, state, delegated)
    // 委派目标就是当前所在房间：bot-c 留在工位 (8,11) 不走动，面向 room-2 的门 (9,9)。
    expect(botOf(scene, 'bot-c')).toMatchObject({ cell: { x: 8, y: 11 }, moving: false, facing: 'up', delegationStartedAt: 200 })
    // 旧委派：上一场景已记下 200 且 facing 为 left，本 tick 没有更新的委派，沿用上一拍。
    const stale = { tick: scene.tick, bots: scene.bots.map((bot) => (bot.botId === 'bot-c' ? { ...bot, facing: 'left' } : bot)) }
    const again = buildScene(spec, atlas, state, delegated, stale, 2)
    expect(botOf(again, 'bot-c')).toMatchObject({ facing: 'left', delegationStartedAt: 200 })
    // 已站在门格：目标门格与自身同格没有方向，落到下一优先级沿用上一拍（方向函数给出 null）。
    expect(directionToward({ x: 9, y: 9 }, boxOf(scene, 'room-2').door)).toBeNull()
  })

  it('同房间三名等你处理的小人按 botId 升序分到不同举手格：都不在访客顶行、成员工位与 roomFurnitureCells 内', () => {
    const state = twoRoomState()
    state.inbox = { items: [{ botId: 'bot-a' }, { botId: 'bot-b' }, { botId: 'bot-c' }] }
    const live = {
      work: {
        ...EMPTY_WORK,
        delegations: {
          'room-2': [
            { id: 'd-a', botId: 'bot-a', status: 'running', startedAt: 10 },
            { id: 'd-b', botId: 'bot-b', status: 'running', startedAt: 20 }
          ]
        }
      }
    }
    const scene = firstFrame(state, live)
    const south = boxOf(scene, 'room-2')
    const furniture = roomFurnitureCells(south).map(at)
    const targets = ['bot-a', 'bot-b', 'bot-c'].map((botId) => {
      const bot = botOf(scene, botId)
      expect(bot.status, botId).toBe('waiting')
      expect(bot.currentRoomId, botId).toBe('room-2')
      return bot.targetCell as Cell
    })
    expect(targets.map(at)).toEqual(['9,11', '10,11', '7,11'])
    expect(new Set(targets.map(at)).size).toBe(3)
    for (const cell of targets) {
      expect(cell.y, at(cell)).not.toBe(south.interior.y)
      expect(south.seats.some((seat) => sameCell(seat, cell)), at(cell)).toBe(false)
      expect(furniture, at(cell)).not.toContain(at(cell))
    }
    // 首帧直接落在目标格
    for (const botId of ['bot-a', 'bot-b', 'bot-c']) expect(botOf(scene, botId).cell, botId).toEqual(botOf(scene, botId).targetCell)
  })

  it('等你处理的小人沿既有寻路走到举手格并保持 waiting；作答后目标格回到工位并走回去', () => {
    const state = twoRoomState()
    const quiet = firstFrame(state)
    expect(botOf(quiet, 'bot-a')).toMatchObject({ cell: { x: 8, y: 2 }, targetCell: { x: 8, y: 2 }, status: 'idle' })
    const waitingState = { ...state, inbox: { items: [{ botId: 'bot-a' }, { botId: 'bot-b' }] } }
    let scene = next(quiet, waitingState)
    // 北侧建筑门在底墙 (9,7)：bot-a 取距门最近的 (9,6)，bot-b 取下一个候选 (9,5)。
    expect(botOf(scene, 'bot-a')).toMatchObject({ status: 'waiting', targetCell: { x: 9, y: 6 } })
    expect(botOf(scene, 'bot-b')).toMatchObject({ status: 'waiting', targetCell: { x: 9, y: 5 } })
    expect(botOf(scene, 'bot-c')).toMatchObject({ status: 'idle', targetCell: { x: 8, y: 11 } })
    const north = boxOf(scene, 'room-1')
    const furniture = roomFurnitureCells(north).map(at)
    expect(furniture).toContain('9,1')
    expect(furniture).not.toContain('9,6')
    for (const botId of ['bot-a', 'bot-b']) {
      let guard = 0
      while (botOf(scene, botId).moving && guard < 20) {
        scene = next(scene, waitingState)
        guard++
      }
      const bot = botOf(scene, botId)
      expect(bot.moving, `${botId} 走到举手格`).toBe(false)
      expect(bot.cell).toEqual(bot.targetCell)
      expect(bot.status).toBe('waiting')
    }
    // 作答：等待消失，目标格回到各自工位并沿寻路走回。
    scene = next(scene, state)
    expect(botOf(scene, 'bot-a').status).toBe('idle')
    expect(botOf(scene, 'bot-a').targetCell).toEqual({ x: 8, y: 2 })
    expect(botOf(scene, 'bot-b').targetCell).toEqual({ x: 10, y: 2 })
    let guard = 0
    while (botOf(scene, 'bot-a').moving && guard < 20) {
      scene = next(scene, state)
      guard++
    }
    expect(botOf(scene, 'bot-a')).toMatchObject({ cell: { x: 8, y: 2 }, targetCell: { x: 8, y: 2 }, moving: false })
  })

  it('没有所在房间（广场 Bot）或候选不足时沿用原目标格', () => {
    // agent-sprite 夹具的三名开放工位区 Bot：没有房间，等你处理时目标格仍是广场工位。
    const state = envelopeValue(fixturePath('agent-sprite', 'state')) as StateJson
    const liveValue = envelopeValue(fixturePath('agent-sprite', 'live')) as { work: Record<string, unknown> }
    const plaza = firstFrame(state, liveValue)
    const openBots = plaza.bots.filter((bot) => bot.currentRoomId === null)
    expect(openBots.length).toBeGreaterThan(0)
    const waiting = { ...state, inbox: { items: openBots.map((bot) => ({ botId: bot.botId })) } }
    const scene = next(plaza, waiting, liveValue)
    for (const prev of openBots) {
      const bot = botOf(scene, prev.botId)
      expect(bot.status, prev.botId).toBe('waiting')
      expect(bot.targetCell, prev.botId).toEqual(prev.targetCell)
    }
  })
})

describe('确定性与输出字段', () => {
  it('同一组 state、live、上一场景与 tick 重复构建输出逐项相同；每个小人恰有十四个字段', () => {
    const state = twoRoomState()
    state.inbox = { items: [{ botId: 'bot-a' }] }
    const live = {
      work: {
        ...EMPTY_WORK,
        bots: { 'bot-a': {}, 'bot-b': {}, 'bot-c': {} },
        rooms: { 'room-1': [{ botId: 'bot-b', speaking: true }] },
        delegations: { 'room-2': [{ id: 'd-c', botId: 'bot-c', status: 'running', startedAt: 200 }] }
      }
    }
    const previous = firstFrame(state)
    const first = JSON.stringify(encodeScene(buildScene(spec, atlas, state, live, previous, 1)))
    const second = JSON.stringify(encodeScene(buildScene(spec, atlas, state, live, previous, 1)))
    expect(second).toBe(first)
    for (const bot of buildScene(spec, atlas, state, live, previous, 1).bots) expect(Object.keys(bot).length, bot.botId).toBe(14)
  })

  it('旧夹具缺少 delegationStartedAt 时按 null 解析，新委派判定把 null 当作 0', () => {
    const state = twoRoomState()
    const quiet = firstFrame(state)
    const legacy = { tick: 0, bots: quiet.bots.map(({ delegationStartedAt: _dropped, ...rest }) => rest) }
    const delegated = { work: { ...EMPTY_WORK, bots: { 'bot-c': {} }, delegations: { 'room-2': [{ id: 'd-c', botId: 'bot-c', status: 'running', startedAt: 5 }] } } }
    const scene = buildScene(spec, atlas, state, delegated, parsePreviousScene(JSON.parse(JSON.stringify(legacy))), 1)
    expect(botOf(scene, 'bot-c')).toMatchObject({ facing: 'up', delegationStartedAt: 5 })
  })
})
