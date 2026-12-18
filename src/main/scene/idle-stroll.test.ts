/**
 * 空闲踱步（scene-spec 的 states-idle-stroll，变更 electron-office-idle-stroll）的参考实现测试：规则读取与硬失败、
 * 哈希向量与踱步计划、按规格参数推出的家具格与渲染层实摆格一致、允许格边界，以及三遍结算——起步与留原地、
 * 同 tick 重建原样沿用、不进其他 Bot 上一拍站位、先结算者占格、空闲走回家不被截停、非空闲回工位、广场半径、
 * Agent 不踱步与首帧静止。布局坐标取自真实规格与夹具，不在测试里另写一套布局。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { placeOpenAreaFurniture, placeRoomFurniture } from '../../renderer/pixel/draw-floor'
import {
  fnv1a32,
  IDLE_STROLL_FURNITURE_EFFECT,
  IDLE_STROLL_FURNITURE_FIT,
  IDLE_STROLL_FURNITURE_ORDER,
  IDLE_STROLL_FURNITURE_PLACEMENT,
  isStrollAllowedOpenCell,
  isStrollAllowedRoomCell,
  openAreaFurnitureCells,
  readIdleStrollRules,
  roomFurnitureCells,
  strollPlan
} from './idle-stroll'
import { CELL_OPEN_FLOOR, type Cell, cellKind, openAreaSeat } from './layout'
import { DIRECTION_DELTAS, type Direction, manhattan } from './pathfinding'
import { buildScene, encodeScene, parsePreviousScene, type Scene, type SceneBot } from './scene'
import { parseSceneSpec, SceneSpecError, type SceneSpec } from './spec'
import { envelopeValue, fixturePath, loadAtlas, loadSceneSpec, repoRoot } from './testkit'

const spec = loadSceneSpec()
const atlas = loadAtlas()
const rules = readIdleStrollRules(spec)
const TICKS = rules.intervalTicks

const EMPTY_WORK = { activeRooms: [], approvals: [], bots: {}, delegations: {}, paused: [], rooms: {}, steered: {}, turns: {}, waiting: {} }
const emptyLive = (): unknown => ({ work: { ...EMPTY_WORK } })

interface BotJson {
  id: string
  sessionId: string
  name: string
  sectionId?: string | null
  [key: string]: unknown
}
interface RoomJson {
  id: string
  members: string[]
  [key: string]: unknown
}
interface StateJson {
  bots: BotJson[]
  rooms: RoomJson[]
  mainBotId: string
  mainBotIds: string[]
  [key: string]: unknown
}

/** 夹具 state 的深拷贝，供用例改成员或 id。 */
function stateOf(fixtureId: string): StateJson {
  return JSON.parse(JSON.stringify(envelopeValue(fixturePath(fixtureId, 'state')))) as StateJson
}

function renameBot(state: StateJson, from: string, to: string): void {
  for (const bot of state.bots) {
    if (bot.id === from) {
      bot.id = to
      bot.sessionId = to
      bot.name = to
    }
  }
  for (const room of state.rooms) room.members = room.members.map((id) => (id === from ? to : id))
  if (state.mainBotId === from) state.mainBotId = to
  state.mainBotIds = state.mainBotIds.map((id) => (id === from ? to : id))
}

function firstFrame(state: unknown, live: unknown = emptyLive()): Scene {
  return buildScene(spec, atlas, state, live, null, 0)
}

/** 以上一场景推进到 tick（缺省下一 tick）。 */
function next(scene: Scene, state: unknown, live: unknown = emptyLive(), tick = scene.tick + 1): Scene {
  return buildScene(spec, atlas, state, live, { tick: scene.tick, bots: scene.bots }, tick)
}

function botOf(scene: Scene, botId: string): SceneBot {
  const bot = scene.bots.find((item) => item.botId === botId)
  if (bot === undefined) throw new Error(`场景里没有 ${botId}`)
  return bot
}

const at = (cell: Cell): string => `${cell.x},${cell.y}`
const sortedCells = (cells: readonly Cell[]): string[] => cells.map(at).sort()

function specWithParam(param: string, value: unknown): SceneSpec {
  const copy = JSON.parse(readFileSync(`${repoRoot}testdata/pixel-office/scene-spec.json`, 'utf8')) as {
    partitions: { states: { rules: { id: string; params: Record<string, unknown> }[] } }
  }
  const rule = copy.partitions.states.rules.find((item) => item.id === 'states-idle-stroll')
  if (rule === undefined) throw new Error('场景规格里没有规则 states-idle-stroll')
  rule.params[param] = value
  return parseSceneSpec(JSON.stringify(copy))
}

/** tick 1 起步、方向为 dir 的前 16 个 botId（踱步方向由哈希决定，用例只能挑 id）。 */
function walkingIds(dir: Direction): string[] {
  const found: string[] = []
  for (let n = 0; found.length < 16; n++) {
    const plan = strollPlan(rules, `stroll-bot-${n}`, 1)
    if (plan.starts && plan.direction === dir && plan.walking) found.push(`stroll-bot-${n}`)
  }
  return found
}

/** real 布局下 same-cell-conflict 的 state：session-room-1 工位 a@(8,2)、b@(10,2)，session-room-2 工位 c@(8,11)。 */
const BASE = stateOf('same-cell-conflict')
const TOWN = firstFrame(BASE).layouts.get('sec-alpha')!
const ROOM_1 = TOWN.rooms.find((room) => room.roomId === 'session-room-1')!

describe('states-idle-stroll 规则读取', () => {
  it('读出规格登记的踱步参数与家具参数', () => {
    expect(rules).toEqual({
      intervalTicks: 40,
      minSteps: 1,
      maxSteps: 3,
      directionOrder: ['up', 'right', 'down', 'left'],
      directionShift: 1,
      stepsShift: 3,
      openAreaRadius: 2
    })
    expect(spec.string('states', 'states-idle-stroll', 'furnitureOrder')).toBe(IDLE_STROLL_FURNITURE_ORDER)
    expect(spec.string('states', 'states-idle-stroll', 'furniturePlacement')).toBe(IDLE_STROLL_FURNITURE_PLACEMENT)
    expect(spec.string('states', 'states-idle-stroll', 'furnitureFit')).toBe(IDLE_STROLL_FURNITURE_FIT)
    expect(spec.string('states', 'states-idle-stroll', 'furnitureEffect')).toBe(IDLE_STROLL_FURNITURE_EFFECT)
    // layout-walkable：家具仍只作装饰、不改变寻路可走性；踱步的允许格另排除已摆放家具格
    expect(spec.string('layout', 'layout-walkable', 'furniture')).toBe('decorative')
    expect(spec.string('layout', 'layout-walkable', 'stroll')).toBe('exclude-placed-furniture-cells')
    expect(spec.rule('states', 'states-moving').statement).toContain('states-idle-stroll')
  })

  it.each([
    ['hash', 'md5'],
    ['hashEncoding', 'utf16'],
    ['hashInput', 'segmentIndex:botId'],
    ['startParity', 'odd'],
    ['directionOrder', 'up,right,down'],
    ['furniturePlacement', 'whiteboard@interior.top-left'],
    ['furnitureFit', 'anything-goes'],
    ['furnitureEffect', 'block-pathfinding'],
    ['maxSteps', 0],
    ['directionShift', 32]
  ] as const)('规格把 %s 改成实现不支持的取值时读规则即抛 SceneSpecError，不静默沿用', (param, value) => {
    expect(() => readIdleStrollRules(specWithParam(param, value))).toThrow(SceneSpecError)
  })
})

describe('哈希与踱步计划', () => {
  it('fnv1a32 是 UTF-8 字节流的 FNV-1a 32 位：标准向量', () => {
    expect(fnv1a32('')).toBe(0x811c9dc5)
    expect(fnv1a32('a')).toBe(0xe40c292c)
    expect(fnv1a32('foobar')).toBe(0xbf9cf968)
    // 非 ASCII 按 UTF-8 多字节参与，而不是把字符码截成低 8 位
    const wrongUtf16Bytes = (text: string): number => {
      let hash = 0x811c9dc5
      for (let k = 0; k < text.length; k++) hash = (Math.imul((hash ^ (text.charCodeAt(k) & 0xff)) >>> 0, 0x01000193) >>> 0) >>> 0
      return hash >>> 0
    }
    expect(fnv1a32('你好')).not.toBe(wrongUtf16Bytes('你好'))
  })

  it('计划只由 botId 与 tick 决定：段序号是 tick 除以 40 的整数商，偶数哈希才起步，方向与步数取自哈希位段，踱步 tick 只在本段前 steps 个', () => {
    for (let n = 0; n < 60; n++) {
      const id = `plan-bot-${n}`
      for (let tick = 0; tick < 3 * TICKS; tick++) {
        const plan = strollPlan(rules, id, tick)
        expect(plan, `${id}@${tick}`).toEqual(strollPlan(rules, id, tick))
        expect(plan.segment).toBe(Math.floor(tick / TICKS))
        expect(plan.hash).toBe(fnv1a32(`${id}:${plan.segment}`))
        expect(plan.starts).toBe(plan.hash % 2 === 0)
        expect(plan.steps).toBeGreaterThanOrEqual(rules.minSteps)
        expect(plan.steps).toBeLessThanOrEqual(rules.maxSteps)
        expect(rules.directionOrder).toContain(plan.direction)
        expect(plan.walking).toBe(plan.starts && tick % TICKS < plan.steps)
      }
    }
  })

  it('已知计划：session-bot-b 在段 0 哈希为 745318214，起步、向左 2 步；tick 1 踱步、tick 2 起留原地，tick 40 进入段 1', () => {
    const first = strollPlan(rules, 'session-bot-b', 1)
    expect(first).toMatchObject({ segment: 0, hash: 745318214, starts: true, walking: true, direction: 'left', steps: 2 })
    expect(strollPlan(rules, 'session-bot-b', 2).walking).toBe(false)
    expect(strollPlan(rules, 'session-bot-b', TICKS - 1)).toMatchObject({ segment: 0, walking: false })
    const nextSegment = strollPlan(rules, 'session-bot-b', TICKS)
    expect(nextSegment.segment).toBe(1)
    expect(nextSegment.hash).not.toBe(first.hash)
    // session-bot-a 与 session-bot-c 的段 0 哈希为奇数，整段不起步
    expect(strollPlan(rules, 'session-bot-a', 1).starts).toBe(false)
    expect(strollPlan(rules, 'session-bot-c', 1).starts).toBe(false)
  })
})

describe('已摆放家具格与允许格', () => {
  const STATES = ['same-cell-conflict', 'cross-block-delegation', 'over-12-rooms', 'degrade-missing-fields', 'agent-sprite', 'removed-from-room', 'main-bot-outfit']

  it('一致性：按规格参数推出的房间家具格等于渲染层 placeRoomFurniture 的实摆格（多份夹具的全部房间）', () => {
    let compared = 0
    for (const fixtureId of STATES) {
      const town = firstFrame(stateOf(fixtureId)).layouts.values().next().value
      if (town === undefined) continue
      for (const room of town.rooms) {
        const rendered = placeRoomFurniture(room).map((item) => ({ x: item.x, y: item.y }))
        expect(sortedCells(roomFurnitureCells(room)), `${fixtureId}/${room.roomId}`).toEqual(sortedCells(rendered))
        compared += 1
      }
    }
    expect(compared).toBeGreaterThan(5)
    // same-cell-conflict 的 session-room-1：绿植 (11,6)、沙发 (7,6)、目标条 (9,1)、便签墙 (11,1)、两个工位的桌与显示器、白板 (7,1)
    expect(sortedCells(roomFurnitureCells(ROOM_1))).toEqual(
      sortedCells([
        { x: 11, y: 1 },
        { x: 11, y: 3 },
        { x: 11, y: 6 },
        { x: 7, y: 1 },
        { x: 7, y: 6 },
        { x: 8, y: 3 },
        { x: 9, y: 1 },
        { x: 9, y: 3 },
        { x: 10, y: 3 }
      ])
    )
  })

  it('一致性：按规格参数推出的广场家具格等于渲染层 placeOpenAreaFurniture 的实摆格', () => {
    const open = stateOf('same-cell-conflict')
    // 把 session-bot-c 改成开放工位区的 Bot：广场有两个座位（它自己）与一对工位桌与显示器
    open.rooms[1]!.members = []
    for (const bot of open.bots) if (bot.id === 'session-bot-c') bot.sectionId = null
    for (const town of [firstFrame(BASE).layouts.get('sec-alpha')!, firstFrame(open).layouts.get('sec-alpha')!]) {
      const rendered = placeOpenAreaFurniture(town).map((item) => ({ x: item.x, y: item.y }))
      expect(sortedCells(openAreaFurnitureCells(town))).toEqual(sortedCells(rendered))
    }
    const town = firstFrame(open).layouts.get('sec-alpha')!
    expect(town.openSeatCount).toBe(1)
    expect(openAreaFurnitureCells(town).length).toBe(2)
  })

  it('房间允许格：内部地板格，排除访客位所在的顶行、全部工位、已摆放家具格、门格与房间之外', () => {
    // 允许：(9,2)（工位之间的空地板）、(7,4)、(11,5)
    for (const cell of [{ x: 9, y: 2 }, { x: 7, y: 4 }, { x: 11, y: 5 }]) expect(isStrollAllowedRoomCell(ROOM_1, cell), at(cell)).toBe(true)
    for (const cell of [
      { x: 8, y: 2 }, // 工位
      { x: 10, y: 2 }, // 工位
      { x: 7, y: 1 }, // 顶行（访客位，也是白板格）
      { x: 10, y: 1 }, // 顶行（访客位）
      { x: 8, y: 3 }, // 工位桌
      { x: 9, y: 3 }, // 显示器
      { x: 11, y: 6 }, // 绿植
      { x: 7, y: 6 }, // 沙发
      { x: 9, y: 7 }, // 门格
      { x: 6, y: 2 }, // 外墙
      { x: 12, y: 2 } // 外墙
    ]) {
      expect(isStrollAllowedRoomCell(ROOM_1, cell), at(cell)).toBe(false)
    }
  })

  it('广场允许格：开放区内距自己工位曼哈顿距离不超过 2 的格，排除全部开放工位（Bot 与 Agent）与广场家具格，不进道路', () => {
    const open = stateOf('same-cell-conflict')
    open.rooms[1]!.members = []
    for (const bot of open.bots) if (bot.id === 'session-bot-c') bot.sectionId = null
    const town = firstFrame(open).layouts.get('sec-alpha')!
    const seat = openAreaSeat(town, 0)!
    const area = town.openArea
    const openSeats = Array.from({ length: town.openSeatCount }, (_, index) => openAreaSeat(town, index)).filter((item): item is Cell => item !== null)
    for (let x = area.x - 2; x < area.x + area.width + 2; x++) {
      for (let y = area.y - 2; y < area.y + area.height + 2; y++) {
        const cell = { x, y }
        const inside = x >= area.x && x < area.x + area.width && y >= area.y && y < area.y + area.height
        const expected =
          inside &&
          cellKind(town, x, y) === CELL_OPEN_FLOOR &&
          manhattan(cell, seat) <= rules.openAreaRadius &&
          !openSeats.some((item) => at(item) === at(cell)) &&
          !openAreaFurnitureCells(town).some((item) => at(item) === at(cell))
        expect(isStrollAllowedOpenCell(town, seat, cell, rules.openAreaRadius), at(cell)).toBe(expected)
      }
    }
    // 开放区外围不是允许格（不进道路）；没有工位的 Bot 没有允许格
    expect(isStrollAllowedOpenCell(town, seat, { x: area.x - 1, y: area.y }, rules.openAreaRadius)).toBe(false)
    expect(isStrollAllowedOpenCell(town, null, seat, rules.openAreaRadius)).toBe(false)
    expect(manhattan(seat, seat)).toBe(0)
  })
})

describe('踱步结算：三遍与各条规则', () => {
  it('起步：空闲 Bot 在段首踱步 tick 沿哈希方向直行一格，moving 为假、朝向取踱步方向、waitTicks 为 0；targetCell、currentRoomId、homeRoomId、memberRoomIds 与状态不变，字段仍是 13 项', () => {
    const frame = firstFrame(BASE)
    expect(botOf(frame, 'session-bot-b').cell).toEqual({ x: 10, y: 2 })
    const scene = next(frame, BASE, emptyLive(), 1)
    const b = botOf(scene, 'session-bot-b')
    expect(b.cell).toEqual({ x: 9, y: 2 })
    expect(b.facing).toBe('left')
    expect(b.moving).toBe(false)
    expect(b.waitTicks).toBe(0)
    expect(b.status).toBe('idle')
    expect(b.targetCell).toEqual({ x: 10, y: 2 })
    expect(b.floorId).toBe('sec-alpha')
    for (const key of ['currentRoomId', 'homeRoomId', 'memberRoomIds'] as const) expect(b[key], key).toEqual(botOf(frame, 'session-bot-b')[key])
    // 【适配理由：electron-office-actor-interaction 的 SceneBot 新增 delegationStartedAt（states-scene-bot-shape 由 13 字段改为 14），
    //   期望列表加该字段；标题里的「13 项」是历史文案，「踱步后字段集合不变且等于规格登记的字段」的意图不变】
    expect(Object.keys(b).sort()).toEqual(
      ['botId', 'cell', 'currentRoomId', 'delegationStartedAt', 'doneSeen', 'facing', 'floorId', 'homeRoomId', 'memberRoomIds', 'moving', 'speaking', 'status', 'targetCell', 'waitTicks'].sort()
    )
    // 同一 tick 另两个 Bot 的哈希为奇数，留在工位
    expect(botOf(scene, 'session-bot-a').cell).toEqual({ x: 8, y: 2 })
    expect(botOf(scene, 'session-bot-c').cell).toEqual({ x: 8, y: 11 })
  })

  it('哈希为奇数的 Bot 整段不起步；走完步数后留在踱步后的格直到本段结束', () => {
    let scene = firstFrame(BASE)
    for (let tick = 1; tick <= TICKS - 1; tick++) {
      scene = next(scene, BASE, emptyLive(), tick)
      expect(botOf(scene, 'session-bot-a').cell, `a@${tick}`).toEqual({ x: 8, y: 2 })
      // b 的步数是 2：tick 1 走一步（tick 0 是首帧不走），之后留在 (9,2)
      expect(botOf(scene, 'session-bot-b').cell, `b@${tick}`).toEqual({ x: 9, y: 2 })
      expect(botOf(scene, 'session-bot-b').moving, `b@${tick}`).toBe(false)
    }
  })

  it('同 tick 重建（数据推送）：资格成立的踱步者原样沿用上一拍的 cell、facing、moving 与 waitTicks，不转寻路、不被拉回工位', () => {
    const strolled = next(firstFrame(BASE), BASE, emptyLive(), 1)
    expect(botOf(strolled, 'session-bot-b').cell).toEqual({ x: 9, y: 2 })
    const rebuilt = buildScene(spec, atlas, BASE, emptyLive(), { tick: 1, bots: strolled.bots }, 1)
    expect(encodeScene(rebuilt)).toEqual(encodeScene(strolled))
    expect(botOf(rebuilt, 'session-bot-b').cell).toEqual({ x: 9, y: 2 })
    expect(botOf(rebuilt, 'session-bot-b').targetCell).toEqual({ x: 10, y: 2 })
  })

  it('非空闲状态成立时下一 tick 由既有寻路走回工位：踱步后的 Bot 收到委派即 moving 为真走回，委派结束后停在那里', () => {
    const strolled = next(firstFrame(BASE), BASE, emptyLive(), 1)
    const delegation = { work: { ...EMPTY_WORK, delegations: { 'session-room-1': [{ id: 'delegation-b', botId: 'session-bot-b', startedAt: 100, status: 'running' }] } } }
    const walking = next(strolled, BASE, delegation, 2)
    const b = botOf(walking, 'session-bot-b')
    expect(b.status).toBe('working')
    expect(b.moving).toBe(true)
    expect(b.cell).toEqual({ x: 10, y: 2 })
    const rested = next(walking, BASE, emptyLive(), 3)
    expect(botOf(rested, 'session-bot-b')).toMatchObject({ status: 'idle', cell: { x: 10, y: 2 }, moving: false, waitTicks: 0 })
  })

  it('踱步者不进入其他 Bot 上一拍的站位，即使对方本 tick 已经走开', () => {
    const raw = {
      tick: 0,
      bots: [
        { botId: 'session-bot-a', floorId: 'sec-alpha', cell: { x: 8, y: 2 }, facing: 'down', status: 'idle', moving: false, speaking: false, targetCell: { x: 8, y: 2 }, waitTicks: 0, doneSeen: {}, homeRoomId: 'session-room-1', currentRoomId: 'session-room-1', memberRoomIds: ['session-room-1'] },
        { botId: 'session-bot-b', floorId: 'sec-alpha', cell: { x: 10, y: 2 }, facing: 'down', status: 'idle', moving: false, speaking: false, targetCell: { x: 10, y: 2 }, waitTicks: 0, doneSeen: {}, homeRoomId: 'session-room-1', currentRoomId: 'session-room-1', memberRoomIds: ['session-room-1'] },
        // session-bot-c 上一拍停在 (9,2)——正是 b 向左踱步的下一格——目标仍是 session-room-2 的工位
        { botId: 'session-bot-c', floorId: 'sec-alpha', cell: { x: 9, y: 2 }, facing: 'down', status: 'idle', moving: true, speaking: false, targetCell: { x: 8, y: 11 }, waitTicks: 0, doneSeen: {}, homeRoomId: 'session-room-2', currentRoomId: 'session-room-2', memberRoomIds: ['session-room-2'] }
      ]
    }
    const scene = buildScene(spec, atlas, BASE, emptyLive(), parsePreviousScene(raw), 1)
    expect(botOf(scene, 'session-bot-c').moving).toBe(true)
    expect(at(botOf(scene, 'session-bot-c').cell as Cell)).not.toBe('9,2')
    expect(botOf(scene, 'session-bot-b').cell).toEqual({ x: 10, y: 2 })
    expect(botOf(scene, 'session-bot-b').facing).toBe('down')
    // 对照：(9,2) 没有别人的上一拍站位时 b 走进去
    expect(botOf(next(firstFrame(BASE), BASE, emptyLive(), 1), 'session-bot-b').cell).toEqual({ x: 9, y: 2 })
  })

  it('两个踱步者同抢一格：先结算（botId 码点小）的进格，后结算的留在原格且 waitTicks 不增加', () => {
    // 工位按 botId 码点升序分配：码点小的 id 坐 (8,2)，要它向右起步；码点大的坐 (10,2)，要它向左起步，两人都想到 (9,2)
    const pair = walkingIds('right')
      .flatMap((right) => walkingIds('left').map((left) => [right, left] as const))
      .find(([right, left]) => right < left)
    if (pair === undefined) throw new Error('找不到码点序靠前且向右起步、码点序靠后且向左起步的一对 id')
    const [toRight, toLeft] = pair
    const state = stateOf('same-cell-conflict')
    renameBot(state, 'session-bot-a', toRight)
    renameBot(state, 'session-bot-b', toLeft)
    const frame = firstFrame(state)
    expect(botOf(frame, toRight).cell).toEqual({ x: 8, y: 2 })
    expect(botOf(frame, toLeft).cell).toEqual({ x: 10, y: 2 })
    const scene = next(frame, state, emptyLive(), 1)
    expect(botOf(scene, toRight).cell).toEqual({ x: 9, y: 2 })
    expect(botOf(scene, toLeft).cell).toEqual({ x: 10, y: 2 })
    for (const id of [toRight, toLeft]) expect(botOf(scene, id)).toMatchObject({ moving: false, waitTicks: 0 })
  })

  it('空闲走回家不被踱步截停（R2-B1）：被移出群的 Bot 途中每一 tick 都在走，直到停在目标工位', () => {
    const state = stateOf('removed-from-room')
    const live = envelopeValue(fixturePath('removed-from-room', 'live'))
    let previous = parsePreviousScene(JSON.parse(readFileSync(fixturePath('removed-from-room', 'previous-scene'), 'utf8')))
    const path: string[] = []
    let arrivedAt: number | null = null
    for (let tick = 1; tick <= 60; tick++) {
      const scene = buildScene(spec, atlas, state, live, previous, tick)
      const b = scene.bots.find((bot) => bot.status === 'idle' && bot.cell !== null && bot.targetCell !== null && !(bot.cell.x === bot.targetCell.x && bot.cell.y === bot.targetCell.y))
      if (arrivedAt === null) {
        if (b === undefined) {
          arrivedAt = tick
          break
        }
        expect(b.moving || b.waitTicks > 0, `tick ${tick} 的 ${b.botId} 停在 ${at(b.cell as Cell)}：既不在走也不在等待`).toBe(true)
        if (b.moving) path.push(at(b.cell as Cell))
      }
      previous = { tick, bots: scene.bots }
    }
    expect(arrivedAt).not.toBeNull()
    expect(path.length).toBeGreaterThan(3)
    expect(new Set(path).size).toBe(path.length) // 走动的每一 tick 都前进一格
  })

  it('广场踱步：开放工位区的 Bot 在自己工位半径内的允许格直行一格，不占开放工位、家具格与道路', () => {
    let picked: { id: string; state: StateJson; seat: Cell; target: Cell } | null = null
    for (let n = 0; n < 4000 && picked === null; n++) {
      const id = `plaza-bot-${n}`
      const state = stateOf('same-cell-conflict')
      renameBot(state, 'session-bot-c', id)
      state.rooms[1]!.members = []
      for (const bot of state.bots) if (bot.id === id) bot.sectionId = null
      const plan = strollPlan(rules, id, 1)
      if (!plan.walking) continue
      const frame = firstFrame(state)
      const town = frame.layouts.get('sec-alpha')!
      const seat = botOf(frame, id).targetCell as Cell | null
      if (seat === null) continue
      const delta = DIRECTION_DELTAS[plan.direction]
      const target = { x: seat.x + delta.x, y: seat.y + delta.y }
      if (isStrollAllowedOpenCell(town, seat, target, rules.openAreaRadius)) picked = { id, state, seat, target }
    }
    if (picked === null) throw new Error('4000 个候选 id 里没有 tick 1 在广场允许格起步的')
    const scene = next(firstFrame(picked.state), picked.state, emptyLive(), 1)
    const bot = botOf(scene, picked.id)
    expect(bot.cell).toEqual(picked.target)
    expect(bot.moving).toBe(false)
    expect(bot.targetCell).toEqual(picked.seat)
    expect(manhattan(bot.cell as Cell, picked.seat)).toBeLessThanOrEqual(rules.openAreaRadius)
    const town = scene.layouts.get('sec-alpha')!
    for (let index = 0; index < town.openSeatCount; index++) expect(at(openAreaSeat(town, index) as Cell)).not.toBe(at(bot.cell as Cell))
    expect(cellKind(town, (bot.cell as Cell).x, (bot.cell as Cell).y)).toBe(CELL_OPEN_FLOOR)
  })

  it('Agent 不踱步；首帧（没有上一场景）全员直接落位不动', () => {
    const state = stateOf('agent-sprite')
    const frame = firstFrame(state)
    expect(frame.agents.length).toBeGreaterThan(0)
    let scene = frame
    for (let tick = 1; tick <= 5; tick++) scene = next(scene, state)
    expect(scene.agents).toEqual(frame.agents)
    for (const bot of frame.bots) expect(bot.moving).toBe(false)
    for (const agent of frame.agents) expect(agent.moving).toBe(false)
    // 场景是 state、live、上一场景与 tick 的纯函数：同输入两次构建逐项相同（减少动态效果与 quiet 不是场景输入，输出不变）
    expect(encodeScene(next(frame, BASE, emptyLive(), 1))).toEqual(encodeScene(next(frame, BASE, emptyLive(), 1)))
  })
})
