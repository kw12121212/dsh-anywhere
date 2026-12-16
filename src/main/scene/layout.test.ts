import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  CELL_CORRIDOR,
  CELL_DOOR,
  CELL_FLOOR,
  CELL_OPEN_FLOOR,
  CELL_VOID,
  CELL_WALL,
  cellKind,
  encodeLayout,
  isWalkable,
  layoutTown,
  measure,
  openAreaSeat,
  readLayoutRules,
  seatOf,
  townBlockOrder,
  visitorCell,
  type Cell,
  type FloorLayout
} from './layout'
import { buildSceneModel, type SceneModel, type SceneRoom } from './model'
import { parseSceneSpec, type SceneSpec } from './spec'
import { envelopeValue, fixturePath, loadSceneSpec, repoRoot } from './testkit'

const spec = loadSceneSpec()
const rules = readLayoutRules(spec)
const openFloorId = spec.string('model', 'model-floors-from-sections', 'openFloorId')

type SpecCopy = { partitions: { layout: { rules: { id: string; params: Record<string, unknown> }[] } } }
const raw = readFileSync(`${repoRoot}testdata/pixel-office/scene-spec.json`, 'utf8')
/** 改一个规格参数后的规格副本（scene-spec-single-source 的敏感性断言用）。 */
const mutated = (id: string, param: string, value: unknown): SceneSpec => {
  const copy = JSON.parse(raw) as SpecCopy
  copy.partitions.layout.rules.find((rule) => rule.id === id)!.params[param] = value
  return parseSceneSpec(JSON.stringify(copy))
}

const room = (roomId: string, floorId: string, members: string[]): SceneRoom => ({ roomId, floorId, name: null, members, idlePaused: false })
const townOf = (model: SceneModel, floorId = openFloorId): FloorLayout =>
  layoutTown(rules, floorId, model.floors.map((floor) => floor.floorId), model.rooms, openFloorId, model.openMembers.length + model.agents.length)
const modelOf = (fixtureId: string): SceneModel => buildSceneModel(spec, envelopeValue(fixturePath(fixtureId, 'state')))

/** 从广场左上角出发可达的可走格数。 */
function reachable(layout: FloorLayout): number {
  const start: Cell = { x: layout.openArea.x, y: layout.openArea.y }
  const seen = new Set<number>([start.y * layout.width + start.x])
  const queue: Cell[] = [start]
  while (queue.length > 0) {
    const current = queue.shift() as Cell
    for (const [dx, dy] of [
      [0, -1],
      [1, 0],
      [0, 1],
      [-1, 0]
    ]) {
      const next = { x: current.x + dx!, y: current.y + dy! }
      const key = next.y * layout.width + next.x
      if (seen.has(key) || !isWalkable(layout, next.x, next.y)) continue
      seen.add(key)
      queue.push(next)
    }
  }
  return seen.size
}
function walkableCount(layout: FloorLayout): number {
  let count = 0
  for (let y = 0; y < layout.height; y++) for (let x = 0; x < layout.width; x++) if (isWalkable(layout, x, y)) count++
  return count
}

describe('房间尺寸（layout-room-size）', () => {
  it('成员数决定工位行数，内部与包围盒尺寸随之推出', () => {
    const one = measure(rules, 1)
    expect([one.seatRows, one.interiorWidth, one.interiorHeight, one.boxWidth, one.boxHeight]).toEqual([1, 5, 6, 7, 8])
    expect(measure(rules, 0)).toEqual({ memberCount: 0, seatRows: 1, interiorWidth: 5, interiorHeight: 6, boxWidth: 7, boxHeight: 8 })
    expect(measure(rules, 2).seatRows).toBe(1)
    const five = measure(rules, 5)
    expect([five.memberCount, five.seatRows, five.interiorWidth, five.interiorHeight, five.boxWidth, five.boxHeight]).toEqual([5, 3, 5, 16, 7, 18])
  })
})

describe('小镇布局：广场、主路与首个街区（layout-open-floor、layout-plaza-and-roads、layout-door、layout-walkable）', () => {
  const layout = townOf(modelOf('simple-packing'), 'sec-alpha')

  it('广场永远存在并以主路行为中轴上下居中；首个街区在广场右侧隔一列支路，主路从广场右边界铺到小镇最右列', () => {
    expect(layout.openSeatCount).toBe(0)
    expect(layout.openArea).toEqual({ x: 0, y: 6, width: 5, height: 6 })
    // 主路行等于广场顶边加 floor((ih − 1) / 2)：归一化后是第 8 行，广场占 6 到 11 行
    expect(layout.openArea!.y + Math.floor((layout.openArea!.height - 1) / 2)).toBe(8)
    expect(layout.corridorRows).toEqual([{ xFrom: 5, xTo: 12, y: 8 }])
    expect(layout.corridorColumns).toEqual([{ x: 5, yFrom: 8, yTo: 8 }])
    expect([layout.width, layout.height]).toEqual([13, 17])
  })

  it('北侧建筑在街道上方、门在底墙；南侧建筑在街道下方、门在顶墙；门都在朝街外墙正中，建筑高宽不拉伸', () => {
    const [north, south] = layout.rooms
    expect(north).toMatchObject({ roomId: 'session-room-a', x: 6, y: 0, width: 7, height: 8, interior: { x: 7, y: 1, width: 5, height: 6 }, door: { x: 9, y: 7 } })
    expect(south).toMatchObject({ roomId: 'session-room-b', x: 6, y: 9, width: 7, height: 8, interior: { x: 7, y: 10, width: 5, height: 6 }, door: { x: 9, y: 9 } })
    // 北侧底边行是街道行的上一行，南侧顶边行是街道行的下一行
    expect(north!.y + north!.height - 1).toBe(7)
    expect(south!.y).toBe(9)
  })

  it('可走性：建筑内部、门、道路与广场可走；外墙、支路列以外的主路上下方与小镇范围外不可走', () => {
    const kinds: Array<[number, number, number]> = [
      [6, 0, CELL_WALL],
      [12, 7, CELL_WALL],
      [7, 1, CELL_FLOOR],
      [10, 15, CELL_FLOOR],
      [9, 7, CELL_DOOR],
      [9, 9, CELL_DOOR],
      [5, 8, CELL_CORRIDOR],
      [12, 8, CELL_CORRIDOR],
      [0, 6, CELL_OPEN_FLOOR],
      [4, 11, CELL_OPEN_FLOOR],
      [5, 7, CELL_VOID],
      [5, 9, CELL_VOID],
      [0, 5, CELL_VOID],
      [0, 12, CELL_VOID],
      [13, 8, CELL_VOID],
      [-1, 0, CELL_VOID],
      [0, 17, CELL_VOID],
      [100, 100, CELL_VOID]
    ]
    for (const [x, y, kind] of kinds) expect(cellKind(layout, x, y), `${x},${y}`).toBe(kind)
    for (const [x, y] of [[7, 1], [9, 7], [9, 9], [5, 8], [12, 8], [0, 6]]) expect(isWalkable(layout, x!, y!), `${x},${y}`).toBe(true)
    for (const [x, y] of [[6, 0], [12, 7], [5, 7], [13, 8]]) expect(isWalkable(layout, x!, y!), `${x},${y}`).toBe(false)
  })

  it('成员工位按 botId 码点升序取第 k 个，排在建筑内部顶部（layout-seat-assignment）', () => {
    expect(seatOf(layout, 'session-room-a', 'session-bot-1')).toEqual({ botId: 'session-bot-1', x: 8, y: 2 })
    expect(seatOf(layout, 'session-room-a', 'session-bot-2')).toEqual({ botId: 'session-bot-2', x: 10, y: 2 })
    expect(seatOf(layout, 'session-room-b', 'session-bot-3')).toEqual({ botId: 'session-bot-3', x: 8, y: 11 })
    expect(seatOf(layout, 'session-room-a', 'session-bot-3')).toBeNull()
    expect(seatOf(layout, 'no-such-room', 'session-bot-1')).toBeNull()
  })

  it('访客位先占建筑内部最上一行，超出内部宽后从门外朝向街道的一格起沿街向右排队，排到街区右边界之外不再给格（layout-visitor-seats）', () => {
    // 北侧建筑：门外是门格正下方一格（街道行 y 等于 8）
    expect(visitorCell(layout, 'session-room-a', 0)).toEqual({ x: 7, y: 1 })
    expect(visitorCell(layout, 'session-room-a', 4)).toEqual({ x: 11, y: 1 })
    expect(visitorCell(layout, 'session-room-a', 5)).toEqual({ x: 9, y: 8 })
    expect(visitorCell(layout, 'session-room-a', 6)).toEqual({ x: 10, y: 8 })
    expect(visitorCell(layout, 'session-room-a', 8)).toEqual({ x: 12, y: 8 })
    expect(visitorCell(layout, 'session-room-a', 9)).toBeNull()
    // 南侧建筑：门外是门格正上方一格（同一条街道行）
    expect(visitorCell(layout, 'session-room-b', 5)).toEqual({ x: 9, y: 8 })
    expect(visitorCell(layout, 'session-room-b', 6)).toEqual({ x: 10, y: 8 })
    expect(visitorCell(layout, 'session-room-a', -1)).toBeNull()
    expect(visitorCell(layout, 'no-such-room', 0)).toBeNull()
  })

  it('全部可走格从广场出发都连通：广场经主路、支路与街道通到每栋建筑的门与内部', () => {
    expect(reachable(layout)).toBe(walkableCount(layout))
  })

  it('布局编码的键按码点升序书写（serialization-key-order）', () => {
    const encoded = encodeLayout(layout) as Record<string, unknown>
    expect(Object.keys(encoded)).toEqual(['corridorColumns', 'corridorRows', 'floorHeight', 'floorId', 'floorWidth', 'rooms'])
    const room = (encoded.rooms as Record<string, unknown>[])[0] as Record<string, unknown>
    expect(Object.keys(room)).toEqual(['door', 'height', 'interior', 'roomId', 'seats', 'width', 'x', 'y'])
    expect(encoded.floorId).toBe('sec-alpha')
  })
})

describe('街区顺序、空街区与同街同侧累加（layout-block-order、layout-block-street、layout-block-streets）', () => {
  const floors = ['sec-alpha', 'sec-gamma', 'sec-beta', openFloorId]
  const rooms = [room('r-u', openFloorId, ['u']), room('r-a1', 'sec-alpha', ['a1', 'a2']), room('r-a2', 'sec-alpha', ['a3']), room('r-b1', 'sec-beta', ['b1', 'b2', 'b3'])]
  const layout = layoutTown(rules, openFloorId, floors, rooms, openFloorId, 2)

  it('街区序列先取未归组房间，再按 sections 数组顺序；没有房间的分组不占宽度', () => {
    expect(townBlockOrder(floors, rooms, openFloorId)).toEqual([openFloorId, 'sec-alpha', 'sec-beta'])
    // sec-gamma 没有房间：sec-beta 仍紧跟 sec-alpha，左边界是 14 加 1 加 1 再加 7
    expect(layout.rooms.find((box) => box.roomId === 'r-b1')).toMatchObject({ x: 22, y: 0, width: 7, height: 13, door: { x: 25, y: 12 } })
  })

  it('同街同侧按 j 升序自左向右累加，相邻街区之间隔一列支路；每条支路从主路行铺到该街区最后一条街道行', () => {
    const box = (roomId: string) => layout.rooms.find((item) => item.roomId === roomId)
    expect(box('r-u')).toMatchObject({ x: 6, y: 5, width: 7, height: 8, door: { x: 9, y: 12 } })
    expect(box('r-a1')).toMatchObject({ x: 14, y: 5, width: 7, height: 8, door: { x: 17, y: 12 } })
    // 同一街区的第 2 栋在南侧：顶边是街道行的下一行，门在顶墙
    expect(box('r-a2')).toMatchObject({ x: 14, y: 14, width: 7, height: 8, door: { x: 17, y: 14 } })
    // 3 个成员的建筑高 13：底边仍贴街道行（12），不拉伸别的建筑
    expect(box('r-b1')!.y + box('r-b1')!.height - 1).toBe(12)
    expect(layout.corridorColumns).toEqual([
      { x: 5, yFrom: 13, yTo: 13 },
      { x: 13, yFrom: 13, yTo: 13 },
      { x: 21, yFrom: 13, yTo: 13 }
    ])
    expect(layout.corridorRows).toEqual([{ xFrom: 5, xTo: 28, y: 13 }])
    expect(layout.openArea).toEqual({ x: 0, y: 11, width: 5, height: 6 })
    expect([layout.width, layout.height]).toEqual([29, 22])
    // rooms 数组整体按 roomId 码点升序
    expect(layout.rooms.map((item) => item.roomId)).toEqual(['r-a1', 'r-a2', 'r-b1', 'r-u'])
  })

  it('工位跟着建筑走：3 个成员的建筑有两排工位，都在建筑内部顶部', () => {
    expect(layout.rooms.find((box) => box.roomId === 'r-b1')?.seats).toEqual([
      { botId: 'b1', x: 24, y: 2 },
      { botId: 'b2', x: 26, y: 2 },
      { botId: 'b3', x: 24, y: 7 }
    ])
  })

  it('全部可走格连通', () => {
    expect(reachable(layout)).toBe(walkableCount(layout))
  })
})

describe('超过 12 栋：第二街与支路（over-12-rooms 夹具）', () => {
  const layout = townOf(modelOf('over-12-rooms'), 'sec-alpha')
  const at = (y: number) => layout.rooms.filter((box) => box.y === y).map((box) => box.roomId)

  it('前 12 栋排成一条街道上下交替、每侧 6 栋；第 13 栋在下方第二条街道的北侧，小镇宽 53 高 27', () => {
    expect(layout.rooms).toHaveLength(13)
    expect(at(0)).toEqual(['session-room-01', 'session-room-03', 'session-room-05', 'session-room-07', 'session-room-09', 'session-room-11'])
    expect(at(9)).toEqual(['session-room-02', 'session-room-04', 'session-room-06', 'session-room-08', 'session-room-10', 'session-room-12'])
    expect(layout.rooms.filter((box) => box.y === 0).map((box) => box.x)).toEqual([6, 14, 22, 30, 38, 46])
    // 第 13 栋（j 等于 12，落在第 2 条街道的北侧）：街道行 y 等于 8 加 8 加 1 加 1 再加 8 等于 26，建筑顶边 18，门在底墙通向第二街
    expect(layout.rooms[12]).toMatchObject({ roomId: 'session-room-13', x: 6, y: 18, width: 7, height: 8, door: { x: 9, y: 25 } })
    expect(layout.corridorRows).toEqual([
      { xFrom: 5, xTo: 52, y: 8 },
      { xFrom: 6, xTo: 52, y: 26 }
    ])
    expect(layout.corridorColumns).toEqual([{ x: 5, yFrom: 8, yTo: 26 }])
    expect([layout.width, layout.height]).toEqual([53, 27])
  })

  it('街间隔行上只有支路列可走；第二街经支路与主路连通', () => {
    for (let x = 0; x < layout.width; x++) expect(isWalkable(layout, x, 17), `${x},17`).toBe(x === 5)
    expect(isWalkable(layout, 5, 26)).toBe(true)
    expect(isWalkable(layout, 6, 26)).toBe(true)
    expect(isWalkable(layout, 5, 16)).toBe(true)
  })

  it('全部可走格连通', () => {
    expect(reachable(layout)).toBe(walkableCount(layout))
  })
})

describe('规格参数敏感性与取值断言（scene-spec-single-source、scene-supported-values-asserted）', () => {
  const model = modelOf('over-12-rooms')
  const roomX = (layoutRules: ReturnType<typeof readLayoutRules>, roomId: string): { x: number; y: number } => {
    const box = layoutTown(layoutRules, openFloorId, model.floors.map((floor) => floor.floorId), model.rooms, openFloorId, 0).rooms.find((item) => item.roomId === roomId)
    return { x: box!.x, y: box!.y }
  }

  it('布局参数读自规格而不是写死：改同侧间隔、街间隔行或广场支路宽度，建筑位置随之改变', () => {
    expect(roomX(readLayoutRules(spec), 'session-room-03')).toEqual({ x: 14, y: 0 })
    expect(roomX(readLayoutRules(spec), 'session-room-13')).toEqual({ x: 6, y: 18 })
    expect(roomX(readLayoutRules(mutated('layout-block-street', 'gapWidth', 2)), 'session-room-03')).toEqual({ x: 15, y: 0 })
    expect(roomX(readLayoutRules(mutated('layout-block-streets', 'streetGapRows', 2)), 'session-room-13')).toEqual({ x: 6, y: 19 })
    expect(roomX(readLayoutRules(mutated('layout-plaza-and-roads', 'plazaGapWidth', 2)), 'session-room-01')).toEqual({ x: 7, y: 0 })
    expect(roomX(readLayoutRules(mutated('layout-plaza-and-roads', 'plazaGapWidth', 0)), 'session-room-01')).toEqual({ x: 5, y: 0 })
  })

  it('实现只支持的取值有相等断言：道路宽度不是 1、每街栋数不是每侧两倍、门不朝街、访客不沿街排队时读规格抛错', () => {
    expect(() => readLayoutRules(mutated('layout-block-streets', 'streetWidth', 2))).toThrow('streetWidth')
    expect(() => readLayoutRules(mutated('layout-block-streets', 'branchRoadWidth', 2))).toThrow('branchRoadWidth')
    expect(() => readLayoutRules(mutated('layout-plaza-and-roads', 'mainRoadWidth', 2))).toThrow('mainRoadWidth')
    expect(() => readLayoutRules(mutated('layout-block-street', 'maxPerStreet', 10))).toThrow('maxPerStreet')
    expect(() => readLayoutRules(mutated('layout-block-street', 'maxPerSide', 0))).toThrow('maxPerSide')
    expect(() => readLayoutRules(mutated('layout-door', 'wall', 'bottom'))).toThrow('layout-door')
    expect(() => readLayoutRules(mutated('layout-visitor-seats', 'overflow', 'queue-below-door'))).toThrow('layout-visitor-seats')
    expect(() => readLayoutRules(mutated('layout-block-order', 'emptyBlock', 'keeps-width'))).toThrow('layout-block-order')
    expect(() => readLayoutRules(mutated('layout-town-bounds', 'origin', 'as-is'))).toThrow('layout-town-bounds')
    expect(readLayoutRules(spec)).toMatchObject({ maxPerSide: 6, maxPerStreet: 12, gapWidth: 1, streetGapRows: 1, plazaGapWidth: 1 })
  })
})

describe('广场与 Agent 工位（layout-open-floor、layout-agent-seat）', () => {
  it('没有街区时小镇只有广场：座位按与成员工位同一套规则排两行，没有道路', () => {
    const four = layoutTown(rules, openFloorId, [openFloorId], [], openFloorId, 4)
    expect(four.openArea).toEqual({ x: 0, y: 0, width: 5, height: 11 })
    expect([four.width, four.height]).toEqual([5, 11])
    expect(four.rooms).toEqual([])
    expect([four.corridorRows, four.corridorColumns]).toEqual([[], []])
    expect([0, 1, 2, 3].map((index) => openAreaSeat(four, index))).toEqual([
      { x: 1, y: 1 },
      { x: 3, y: 1 },
      { x: 1, y: 6 },
      { x: 3, y: 6 }
    ])
    expect(openAreaSeat(four, 4)).toBeNull()
    expect(openAreaSeat(four, -1)).toBeNull()
    for (let y = 0; y < four.height; y++) for (let x = 0; x < four.width; x++) expect(cellKind(four, x, y)).toBe(CELL_OPEN_FLOOR)
    expect(layoutTown(rules, openFloorId, [openFloorId], [], openFloorId, 2).openArea).toEqual({ x: 0, y: 0, width: 5, height: 6 })
  })

  it('有街区时广场随归一化下移，主路仍是广场的中轴行；广场成员数为 0 时也按 measure(0) 占位', () => {
    const town = layoutTown(rules, openFloorId, ['s'], [room('r', 's', ['m'])], openFloorId, 4)
    expect(town.openArea).toEqual({ x: 0, y: 3, width: 5, height: 11 })
    expect(town.openArea!.y + Math.floor((town.openArea!.height - 1) / 2)).toBe(8)
    expect(town.corridorRows).toEqual([{ xFrom: 5, xTo: 12, y: 8 }])
    expect(town.rooms[0]).toMatchObject({ x: 6, y: 0, width: 7, height: 8, door: { x: 9, y: 7 } })
    expect([town.width, town.height]).toEqual([13, 14])
    expect(openAreaSeat(town, 3)).toEqual({ x: 3, y: 9 })
    const empty = townOf(modelOf('simple-packing'))
    expect(empty.openArea).toEqual({ x: 0, y: 6, width: 5, height: 6 })
    expect(openAreaSeat(empty, 0)).toBeNull()
  })
})
