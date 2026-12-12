/**
 * 房间装箱布局（scene-spec 的 layout 分区）：包围盒、门、工位、走廊、可走性与开放工位区。
 *
 * 全部由规格参数与房间成员推出，不含视口或滚动位置（scale-visible-region）。
 * 规格把取值改成实现没跟上是硬失败（readLayoutRules 抛错），不静默降级。
 */

import type { SceneRoom } from './model'
import { codepointCompare, type SceneSpec, SceneSpecError } from './spec'

export interface Cell {
  readonly x: number
  readonly y: number
}

export interface Rect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** 工位格：一个工位格只属于一个 botId（conflict-seat-exclusivity）。 */
export interface Seat {
  readonly botId: string
  readonly x: number
  readonly y: number
}

export interface RoomBox {
  readonly roomId: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly interior: Rect
  readonly door: Cell
  readonly seats: readonly Seat[]
}

export interface CorridorColumn {
  readonly x: number
  readonly yFrom: number
  readonly yTo: number
}

export interface CorridorRow {
  readonly xFrom: number
  readonly xTo: number
  readonly y: number
}

/** 楼层范围外的格。 */
export const CELL_VOID = 0
/** 房间外墙，不可走。 */
export const CELL_WALL = 1
/** 房间内部，可走。 */
export const CELL_FLOOR = 2
/** 门，可走。 */
export const CELL_DOOR = 3
/** 走廊，可走。 */
export const CELL_CORRIDOR = 4
/** 开放工位区的开放区，可走。 */
export const CELL_OPEN_FLOOR = 5

export type CellKind = typeof CELL_VOID | typeof CELL_WALL | typeof CELL_FLOOR | typeof CELL_DOOR | typeof CELL_CORRIDOR | typeof CELL_OPEN_FLOOR

/** 装箱、工位分配与访客位用到的规格参数，构造时一次性从场景规格读取。 */
export interface LayoutRules {
  readonly minSeatRows: number
  readonly seatColumns: number
  readonly seatColumnStride: number
  readonly seatRowStride: number
  readonly wallThickness: number
  readonly corridorWidth: number
  readonly leftCorridorX: number
  readonly rowWidth: number
  readonly firstRowTop: number
  readonly openAreaX: number
  readonly openAreaY: number
  readonly openWallThickness: number
}

/** 房间尺寸（layout-room-size）。 */
export interface RoomSize {
  readonly memberCount: number
  readonly seatRows: number
  readonly interiorWidth: number
  readonly interiorHeight: number
  readonly boxWidth: number
  readonly boxHeight: number
}

export interface FloorLayout {
  readonly rules: LayoutRules
  readonly floorId: string
  readonly width: number
  readonly height: number
  /** 房间包围盒，按 roomId 码点字典序升序（layout-room-order）。 */
  readonly rooms: readonly RoomBox[]
  readonly corridorColumns: readonly CorridorColumn[]
  readonly corridorRows: readonly CorridorRow[]
  /** 开放工位区的开放区（无外墙）；没有开放区时为 null。 */
  readonly openArea: Rect | null
  /** 开放区的座位数：开放区 Bot 数加 Agent 数。 */
  readonly openSeatCount: number
  /** 楼层格的种类，按 y 乘 width 加 x 排列。 */
  readonly cells: Uint8Array
}

function fill(cells: Uint8Array, width: number, x: number, y: number, w: number, h: number, kind: CellKind): void {
  for (let row = y; row < y + h; row++) {
    for (let column = x; column < x + w; column++) {
      if (column < 0 || row < 0 || column >= width || row * width + column >= cells.length) continue
      cells[row * width + column] = kind
    }
  }
}

/** 从场景规格读出装箱用的全部参数；实现只支持的取值用 assertSupported 锁定。 */
export function readLayoutRules(spec: SceneSpec): LayoutRules {
  const assertSupported = (id: string, param: string, expected: string): void => spec.assertSupported('layout', id, param, expected)
  assertSupported('layout-room-order', 'order', 'room-id-codepoint-asc')
  assertSupported('layout-seat-assignment', 'order', 'bot-id-codepoint-asc')
  assertSupported('layout-row-height', 'align', 'top')
  assertSupported('layout-door', 'wall', 'bottom')
  assertSupported('layout-visitor-seats', 'capacity', 'interior-width')
  assertSupported('layout-visitor-seats', 'order', 'bot-id-codepoint-asc')
  assertSupported('layout-visitor-seats', 'overflow', 'queue-below-door')
  assertSupported('layout-floor-bounds', 'heightFormula', 'sum(rowHeight+corridorWidth)')
  assertSupported('layout-floor-bounds', 'widthFormula', 'maxRowRight+1')
  assertSupported('layout-agent-seat', 'after', 'open-floor-bots')
  assertSupported('layout-agent-seat', 'order', 'agent-id-codepoint-asc')
  assertSupported('layout-walkable', 'furniture', 'decorative')
  const corridorWidth = spec.int('layout', 'layout-row-packing', 'corridorWidth')
  if (corridorWidth !== spec.int('layout', 'layout-corridor', 'corridorWidth')) {
    throw new SceneSpecError('layout-row-packing 与 layout-corridor 的 corridorWidth 不一致')
  }
  return {
    minSeatRows: spec.int('layout', 'layout-room-size', 'minSeatRows'),
    seatColumns: spec.int('layout', 'layout-room-size', 'seatColumns'),
    seatColumnStride: spec.int('layout', 'layout-room-size', 'seatColumnStride'),
    seatRowStride: spec.int('layout', 'layout-room-size', 'seatRowStride'),
    wallThickness: spec.int('layout', 'layout-room-size', 'wallThickness'),
    corridorWidth,
    leftCorridorX: spec.int('layout', 'layout-row-packing', 'leftCorridorX'),
    rowWidth: spec.int('layout', 'layout-row-packing', 'rowWidth'),
    firstRowTop: spec.int('layout', 'layout-row-top', 'firstRowTop'),
    openAreaX: spec.int('layout', 'layout-open-floor', 'openAreaX'),
    openAreaY: spec.int('layout', 'layout-open-floor', 'openAreaY'),
    openWallThickness: spec.int('layout', 'layout-open-floor', 'wallThickness')
  }
}

/** 房间尺寸：工位行数取最小行数与按列数上取整的较大者；包围盒在内部四周各加一道外墙。 */
export function measure(rules: LayoutRules, memberCount: number): RoomSize {
  const seatRows = Math.max(rules.minSeatRows, Math.ceil(memberCount / rules.seatColumns))
  const interiorWidth = rules.seatColumns * rules.seatColumnStride + 1
  const interiorHeight = seatRows * rules.seatRowStride + 1
  return {
    memberCount,
    seatRows,
    interiorWidth,
    interiorHeight,
    boxWidth: interiorWidth + 2 * rules.wallThickness,
    boxHeight: interiorHeight + 2 * rules.wallThickness
  }
}

/** 第 k 个座位（k 从 0 起）相对包围盒左上角的格偏移（layout-seat-assignment）。 */
function seatOffset(rules: LayoutRules, k: number): Cell {
  return {
    x: rules.wallThickness + 1 + (k % rules.seatColumns) * rules.seatColumnStride,
    y: rules.wallThickness + 1 + Math.floor(k / rules.seatColumns) * rules.seatRowStride
  }
}

/**
 * 按规格排布一个楼层。rooms 是该层全部房间（顺序不限，内部按 roomId 码点升序处理）；
 * openSeatCount 是开放区的座位数，等于不属于任何房间的 Bot 数加 Agent 数（layout-open-floor、layout-agent-seat）。
 */
export function layoutFloor(rules: LayoutRules, floorId: string, rooms: readonly SceneRoom[], openSeatCount: number): FloorLayout {
  type Placed = { room: SceneRoom; x: number }
  const ordered = [...rooms].sort((a, b) => codepointCompare(a.roomId, b.roomId))
  const sizes = new Map<string, RoomSize>(ordered.map((room) => [room.roomId, measure(rules, room.members.length)]))
  const boxWidthOf = (room: SceneRoom): number => (sizes.get(room.roomId) as RoomSize).boxWidth
  const boxHeightOf = (room: SceneRoom): number => (sizes.get(room.roomId) as RoomSize).boxHeight

  // 装箱（layout-row-packing）：行内放不下下一间房时另起一行，已用宽度归零。
  const rows: Placed[][] = []
  let current: Placed[] = []
  let used = 0
  for (const room of ordered) {
    const boxWidth = boxWidthOf(room)
    if (used > 0 && rules.leftCorridorX + 1 + used + rules.corridorWidth + boxWidth > rules.rowWidth) {
      rows.push(current)
      current = []
      used = 0
    }
    current.push({ room, x: rules.leftCorridorX + 1 + used })
    used += boxWidth + rules.corridorWidth
  }
  if (current.length > 0) rows.push(current)

  // 行高（layout-row-height）与楼层范围（layout-floor-bounds）。
  const rowHeights = rows.map((row) => Math.max(...row.map((item) => boxHeightOf(item.room))))
  const roomFloorHeight = rowHeights.reduce((sum, height) => sum + height + rules.corridorWidth, 0)
  const roomFloorWidth = rows.length === 0 ? 0 : Math.max(...rows.flat().map((item) => item.x + boxWidthOf(item.room)))

  // 开放区（layout-open-floor）：没有房间时在规格登记的左上角；未归组的房间也落在这一层时，开放区排在房间行与其下方走廊之后。
  let openArea: Rect | null = null
  let floorWidth = Math.max(rules.openAreaX, roomFloorWidth)
  let floorHeight = roomFloorHeight
  if (rooms.length === 0 || openSeatCount > 0) {
    const openSize = measure(rules, openSeatCount)
    openArea = {
      x: rules.openAreaX,
      y: rows.length > 0 ? roomFloorHeight : rules.openAreaY,
      width: openSize.interiorWidth,
      height: openSize.interiorHeight
    }
    floorWidth = Math.max(floorWidth, openArea.x + openArea.width)
    floorHeight = Math.max(floorHeight, openArea.y + openArea.height)
  }

  const cells = new Uint8Array(floorWidth * floorHeight)
  const boxes: RoomBox[] = []
  const columns: CorridorColumn[] = []
  const corridorRows: CorridorRow[] = []
  let rowTop = rules.firstRowTop
  for (const [index, row] of rows.entries()) {
    const rowHeight = rowHeights[index] as number
    for (const { room, x } of row) {
      const size = sizes.get(room.roomId) as RoomSize
      const interior = { x: x + rules.wallThickness, y: rowTop + rules.wallThickness, width: size.interiorWidth, height: rowHeight - 2 * rules.wallThickness }
      fill(cells, floorWidth, x, rowTop, size.boxWidth, rowHeight, CELL_WALL)
      fill(cells, floorWidth, interior.x, interior.y, interior.width, interior.height, CELL_FLOOR)
      // 门开在底边外墙上（layout-door）。
      const door = { x: x + rules.wallThickness + Math.floor((size.interiorWidth - 1) / 2), y: rowTop + rowHeight - 1 }
      fill(cells, floorWidth, door.x, door.y, 1, 1, CELL_DOOR)
      const seats: Seat[] = room.members.map((botId, k) => {
        const offset = seatOffset(rules, k)
        return { botId, x: x + offset.x, y: rowTop + offset.y }
      })
      boxes.push({ roomId: room.roomId, x, y: rowTop, width: size.boxWidth, height: rowHeight, interior, door, seats })
    }

    // 行内相邻房间之间的走廊列（y 覆盖该行的行高）。
    for (let i = 1; i < row.length; i++) {
      const previous = row[i - 1]
      const from = previous.x + boxWidthOf(previous.room)
      const to = row[i].x - 1
      for (let columnX = from; columnX <= to; columnX++) {
        fill(cells, floorWidth, columnX, rowTop, 1, rowHeight, CELL_CORRIDOR)
        columns.push({ x: columnX, yFrom: rowTop, yTo: rowTop + rowHeight - 1 })
      }
    }

    // 每行下方的走廊行（x 从左走廊列到该行最右房间包围盒的右边界）。
    const rightmost = Math.max(...row.map((item) => item.x + boxWidthOf(item.room))) - 1
    fill(cells, floorWidth, rules.leftCorridorX, rowTop + rowHeight, rightmost - rules.leftCorridorX + 1, rules.corridorWidth, CELL_CORRIDOR)
    for (let offsetY = 0; offsetY < rules.corridorWidth; offsetY++) {
      corridorRows.push({ xFrom: rules.leftCorridorX, xTo: rightmost, y: rowTop + rowHeight + offsetY })
    }
    rowTop += rowHeight + rules.corridorWidth
  }
  if (rows.length > 0) {
    // 左走廊列覆盖整个楼层高度（layout-corridor）：先铺满整列，其后的开放区叠在它上面，整列保持可走。
    fill(cells, floorWidth, rules.leftCorridorX, 0, 1, floorHeight, CELL_CORRIDOR)
    columns.unshift({ x: rules.leftCorridorX, yFrom: 0, yTo: floorHeight - 1 })
  }

  if (openArea !== null) fill(cells, floorWidth, openArea.x, openArea.y, openArea.width, openArea.height, CELL_OPEN_FLOOR)

  return { rules, floorId, width: floorWidth, height: floorHeight, rooms: boxes, corridorColumns: columns, corridorRows, openArea, openSeatCount, cells }
}

/** 楼层范围外的格为 CELL_VOID。 */
export function cellKind(layout: FloorLayout, x: number, y: number): CellKind {
  if (x < 0 || y < 0 || x >= layout.width || y >= layout.height) return CELL_VOID
  return layout.cells[y * layout.width + x] as CellKind
}

/** 可走性（layout-walkable）：房间内部格、门格、走廊格与开放区格可走，外墙与楼层范围外不可走。 */
export function isWalkable(layout: FloorLayout, x: number, y: number): boolean {
  const kind = cellKind(layout, x, y)
  return kind !== CELL_VOID && kind !== CELL_WALL
}

/** 成员工位：工位按成员顺序固定分配。 */
export function seatOf(layout: FloorLayout, roomId: string, botId: string): Seat | null {
  for (const room of layout.rooms) {
    if (room.roomId !== roomId) continue
    for (const seat of room.seats) {
      if (seat.botId === botId) return seat
    }
  }
  return null
}

/**
 * 访客位（layout-visitor-seats）：房间内部最上一行按 x 递增依次占用；访客数超过内部宽时，
 * 超出部分在走廊行上从门格正下方起按 x 递增排队等待。
 */
export function visitorCell(layout: FloorLayout, roomId: string, index: number): Cell | null {
  const room = layout.rooms.find((box) => box.roomId === roomId)
  if (index < 0 || room === undefined) return null
  if (index < room.interior.width) return { x: room.interior.x + index, y: room.interior.y }
  const queue = { x: room.door.x + (index - room.interior.width), y: room.door.y + 1 }
  return isWalkable(layout, queue.x, queue.y) ? queue : null
}

/**
 * 开放区的第 index 个座位（与成员工位同一套座位规则）：序号 0 到 n-1 给开放区 Bot，
 * Agent 接着取序号 n、n+1 等（layout-agent-seat）。越过座位数或该层没有开放区时为 null。
 */
export function openAreaSeat(layout: FloorLayout, index: number): Cell | null {
  if (index < 0 || index >= layout.openSeatCount || layout.openArea === null) return null
  const rules = layout.rules
  const seat = {
    x: layout.openArea.x + rules.openWallThickness + 1 + (index % rules.seatColumns) * rules.seatColumnStride,
    y: layout.openArea.y + rules.openWallThickness + 1 + Math.floor(index / rules.seatColumns) * rules.seatRowStride
  }
  return isWalkable(layout, seat.x, seat.y) ? seat : null
}

/**
 * 把楼层布局编码为期望快照同形的 JSON 值（scene-golden-structural-compare：结构比较，键序本身不携带语义）。
 * 键按码点字典序升序书写（serialization-key-order）。
 */
export function encodeLayout(layout: FloorLayout): Record<string, unknown> {
  const rect = (r: Rect): Record<string, unknown> => ({ x: r.x, y: r.y, width: r.width, height: r.height })
  const cell = (c: Cell): Record<string, unknown> => ({ x: c.x, y: c.y })
  return {
    corridorColumns: layout.corridorColumns.map((column) => ({ x: column.x, yFrom: column.yFrom, yTo: column.yTo })),
    corridorRows: layout.corridorRows.map((row) => ({ xFrom: row.xFrom, xTo: row.xTo, y: row.y })),
    floorHeight: layout.height,
    floorId: layout.floorId,
    floorWidth: layout.width,
    rooms: layout.rooms.map((room) => ({
      door: cell(room.door),
      height: room.height,
      interior: rect(room.interior),
      roomId: room.roomId,
      seats: room.seats.map((seat) => ({ botId: seat.botId, x: seat.x, y: seat.y })),
      width: room.width,
      x: room.x,
      y: room.y
    }))
  }
}
