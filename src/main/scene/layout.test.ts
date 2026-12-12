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
  layoutFloor,
  measure,
  openAreaSeat,
  readLayoutRules,
  seatOf,
  visitorCell,
  type FloorLayout
} from './layout'
import { buildSceneModel } from './model'
import { envelopeValue, fixturePath, loadSceneSpec } from './testkit'

const spec = loadSceneSpec()
const rules = readLayoutRules(spec)
const openFloorId = spec.string('model', 'model-floors-from-sections', 'openFloorId')

const simplePacking = (): FloorLayout => {
  const model = buildSceneModel(spec, envelopeValue(fixturePath('simple-packing', 'state')))
  return layoutFloor(rules, 'sec-alpha', model.rooms, 0)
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

describe('简单装箱的可走性、工位与访客位（layout-walkable、layout-seat-assignment、layout-visitor-seats）', () => {
  const layout = simplePacking()

  it('外墙不可走，房间内部、门、左走廊列、行间隔列与行下走廊行可走', () => {
    expect(cellKind(layout, 1, 0)).toBe(CELL_WALL)
    expect(cellKind(layout, 7, 7)).toBe(CELL_WALL)
    expect(isWalkable(layout, 1, 0)).toBe(false)
    expect(cellKind(layout, 2, 1)).toBe(CELL_FLOOR)
    expect(cellKind(layout, 4, 7)).toBe(CELL_DOOR)
    expect(cellKind(layout, 0, 3)).toBe(CELL_CORRIDOR)
    expect(cellKind(layout, 8, 3)).toBe(CELL_CORRIDOR)
    expect(cellKind(layout, 5, 8)).toBe(CELL_CORRIDOR)
    for (const [x, y] of [[2, 1], [4, 7], [0, 3], [8, 3], [5, 8]]) expect(isWalkable(layout, x, y), `${x},${y}`).toBe(true)
  })

  it('楼层范围外的格一律不可走（layout-floor-bounds）', () => {
    for (const [x, y] of [[-1, 0], [16, 0], [0, 9], [15, 9], [100, 100]]) {
      expect(cellKind(layout, x, y), `${x},${y}`).toBe(CELL_VOID)
      expect(isWalkable(layout, x, y), `${x},${y}`).toBe(false)
    }
  })

  it('成员工位按 botId 码点升序取第 k 个', () => {
    expect(seatOf(layout, 'session-room-a', 'session-bot-1')).toEqual({ botId: 'session-bot-1', x: 3, y: 2 })
    expect(seatOf(layout, 'session-room-a', 'session-bot-2')).toEqual({ botId: 'session-bot-2', x: 5, y: 2 })
    expect(seatOf(layout, 'session-room-b', 'session-bot-3')).toEqual({ botId: 'session-bot-3', x: 11, y: 2 })
    expect(seatOf(layout, 'session-room-a', 'session-bot-3')).toBeNull()
    expect(seatOf(layout, 'no-such-room', 'session-bot-1')).toBeNull()
  })

  it('访客位先占房间内部最上一行，超出内部宽后在走廊行上从门格正下方排队', () => {
    expect(visitorCell(layout, 'session-room-a', 0)).toEqual({ x: 2, y: 1 })
    expect(visitorCell(layout, 'session-room-a', 4)).toEqual({ x: 6, y: 1 })
    expect(visitorCell(layout, 'session-room-a', 5)).toEqual({ x: 4, y: 8 })
    expect(visitorCell(layout, 'session-room-a', 6)).toEqual({ x: 5, y: 8 })
    expect(visitorCell(layout, 'session-room-a', 16)).toEqual({ x: 15, y: 8 })
    // 排到走廊行右端之外就是楼层范围外，不再给格。
    expect(visitorCell(layout, 'session-room-a', 17)).toBeNull()
    expect(visitorCell(layout, 'session-room-a', -1)).toBeNull()
    expect(visitorCell(layout, 'no-such-room', 0)).toBeNull()
  })

  it('布局编码的键按码点升序书写（serialization-key-order）', () => {
    const encoded = encodeLayout(layout) as Record<string, unknown>
    expect(Object.keys(encoded)).toEqual(['corridorColumns', 'corridorRows', 'floorHeight', 'floorId', 'floorWidth', 'rooms'])
    const room = (encoded.rooms as Record<string, unknown>[])[0] as Record<string, unknown>
    expect(Object.keys(room)).toEqual(['door', 'height', 'interior', 'roomId', 'seats', 'width', 'x', 'y'])
  })
})

describe('行高与顶部对齐（layout-row-height、layout-row-top）', () => {
  const layout = layoutFloor(
    rules,
    'f',
    [
      { roomId: 'r-big', floorId: 'f', name: null, members: ['m1', 'm2', 'm3', 'm4', 'm5'], idlePaused: false },
      { roomId: 'r-small', floorId: 'f', name: null, members: ['m6'], idlePaused: false }
    ],
    0
  )

  it('行高取该行最大包围盒高，矮房间拉到行高且工位排在内部顶部', () => {
    const big = layout.rooms[0]
    const small = layout.rooms[1]
    expect([big?.x, big?.y, big?.width, big?.height]).toEqual([1, 0, 7, 18])
    expect([small?.x, small?.y, small?.width, small?.height]).toEqual([9, 0, 7, 18])
    expect(small?.interior).toEqual({ x: 10, y: 1, width: 5, height: 16 })
    expect(small?.seats).toEqual([{ botId: 'm6', x: 11, y: 2 }])
    expect(big?.seats.map((seat) => [seat.x, seat.y])).toEqual([[3, 2], [5, 2], [3, 7], [5, 7], [3, 12]])
    expect(layout.height).toBe(19)
  })

  it('下一行的顶边等于前面各行行高加走廊宽的累加', () => {
    const model = buildSceneModel(spec, envelopeValue(fixturePath('over-12-rooms', 'state')))
    const wide = layoutFloor(rules, 'sec-alpha', model.rooms, 0)
    const roomsByRow = new Map<number, number[]>()
    for (const room of wide.rooms) roomsByRow.set(room.y, [...(roomsByRow.get(room.y) ?? []), room.x])
    expect(roomsByRow.get(0)).toEqual([1, 9, 17, 25, 33])
    expect(roomsByRow.get(9)).toEqual([1, 9, 17, 25, 33])
    expect(roomsByRow.get(18)).toEqual([1, 9, 17])
  })
})

describe('开放工位区（layout-open-floor、layout-agent-seat）', () => {
  it('没有房间时开放区在规格登记的左上角，成员数取开放区 Bot 数加 Agent 数', () => {
    const four = layoutFloor(rules, openFloorId, [], 4)
    expect(four.openArea).toEqual({ x: 0, y: 0, width: 5, height: 11 })
    expect([four.width, four.height]).toEqual([5, 11])
    expect(four.rooms).toEqual([])
    expect([0, 1, 2, 3].map((index) => openAreaSeat(four, index))).toEqual([
      { x: 1, y: 1 },
      { x: 3, y: 1 },
      { x: 1, y: 6 },
      { x: 3, y: 6 }
    ])
    expect(openAreaSeat(four, 4)).toBeNull()
    expect(openAreaSeat(four, -1)).toBeNull()
    for (let y = 0; y < four.height; y++) {
      for (let x = 0; x < four.width; x++) expect(cellKind(four, x, y)).toBe(CELL_OPEN_FLOOR)
    }
    expect(measure(rules, 2).interiorHeight).toBe(6)
    expect(layoutFloor(rules, openFloorId, [], 2).openArea).toEqual({ x: 0, y: 0, width: 5, height: 6 })
  })

  it('未归组的房间也落在开放工位区时，开放区排在房间行与其下方走廊之后', () => {
    const mixed = layoutFloor(rules, openFloorId, [{ roomId: 'r1', floorId: openFloorId, name: null, members: ['m1', 'm2'], idlePaused: false }], 3)
    expect(mixed.openArea).toEqual({ x: 0, y: 9, width: 5, height: 11 })
    expect([mixed.width, mixed.height]).toEqual([8, 20])
    expect(openAreaSeat(mixed, 0)).toEqual({ x: 1, y: 10 })
    expect(mixed.rooms[0]?.height).toBe(8)
    // 左走廊列覆盖整个楼层高度，开放区叠在它上面，整列保持可走。
    expect(mixed.corridorColumns[0]).toEqual({ x: 0, yFrom: 0, yTo: 19 })
    for (let y = 0; y < mixed.height; y++) expect(isWalkable(mixed, 0, y), `0,${y}`).toBe(true)
  })

  it('有房间且没有开放区成员时不设开放区', () => {
    const layout = simplePacking()
    expect(layout.openArea).toBeNull()
    expect(openAreaSeat(layout, 0)).toBeNull()
  })
})
