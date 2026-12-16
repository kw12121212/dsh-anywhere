/**
 * 小镇布局（scene-spec 的 layout 分区）：镇中心广场、街区、街道与支路、建筑（包围盒、门、工位）、访客位与可走性。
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

/** 竖向道路：街区左侧的支路列（layout-block-streets）。 */
export interface CorridorColumn {
  readonly x: number
  readonly yFrom: number
  readonly yTo: number
}

/** 横向道路：主路行（layout-plaza-and-roads）与第 2 条起的街道行（layout-block-streets）；第 1 条街道与主路行合并。 */
export interface CorridorRow {
  readonly xFrom: number
  readonly xTo: number
  readonly y: number
}

/** 小镇范围外的格。 */
export const CELL_VOID = 0
/** 建筑外墙，不可走。 */
export const CELL_WALL = 1
/** 建筑内部，可走。 */
export const CELL_FLOOR = 2
/** 门，可走。 */
export const CELL_DOOR = 3
/** 道路（主路、街道、支路），可走。 */
export const CELL_CORRIDOR = 4
/** 镇中心广场的开放区，可走。 */
export const CELL_OPEN_FLOOR = 5

export type CellKind = typeof CELL_VOID | typeof CELL_WALL | typeof CELL_FLOOR | typeof CELL_DOOR | typeof CELL_CORRIDOR | typeof CELL_OPEN_FLOOR

/** 小镇布局用到的规格参数，构造时一次性从场景规格读取。 */
export interface LayoutRules {
  readonly minSeatRows: number
  readonly seatColumns: number
  readonly seatColumnStride: number
  readonly seatRowStride: number
  readonly wallThickness: number
  readonly openAreaX: number
  readonly openAreaY: number
  readonly openWallThickness: number
  /** layout-block-street：每条街道每侧最多几栋、每条街道几栋、同侧相邻建筑的间隔列数。 */
  readonly maxPerSide: number
  readonly maxPerStreet: number
  readonly gapWidth: number
  /** layout-block-streets：相邻两条街道之间的街间隔行数。 */
  readonly streetGapRows: number
  /** layout-plaza-and-roads：广场与首个街区之间的道路列数。 */
  readonly plazaGapWidth: number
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
  /** 小镇全部建筑，按 roomId 码点字典序升序（layout-room-order）。 */
  readonly rooms: readonly RoomBox[]
  /** 每个街区一条支路列，按街区顺序。 */
  readonly corridorColumns: readonly CorridorColumn[]
  /** 主路行在前，其后是各街区第 2 条起的街道行。 */
  readonly corridorRows: readonly CorridorRow[]
  /** 镇中心广场的开放区（无外墙），永远存在。 */
  readonly openArea: Rect
  /** 广场的座位数：开放区 Bot 数加 Agent 数。 */
  readonly openSeatCount: number
  /** 小镇格的种类，按 y 乘 width 加 x 排列。 */
  readonly cells: Uint8Array
}

function fill(cells: Uint8Array, width: number, height: number, x: number, y: number, w: number, h: number, kind: CellKind): void {
  for (let row = y; row < y + h; row++) {
    for (let column = x; column < x + w; column++) {
      if (column < 0 || row < 0 || column >= width || row >= height) continue
      cells[row * width + column] = kind
    }
  }
}

function positiveInt(spec: SceneSpec, id: string, param: string): number {
  const value = spec.int('layout', id, param)
  if (value < 1) throw new SceneSpecError(`场景规格规则 ${id} 的参数 ${param} 必须是正整数，实际为 ${value}`)
  return value
}

function nonNegativeInt(spec: SceneSpec, id: string, param: string): number {
  const value = spec.int('layout', id, param)
  if (value < 0) throw new SceneSpecError(`场景规格规则 ${id} 的参数 ${param} 不能为负，实际为 ${value}`)
  return value
}

/** 从场景规格读出小镇布局用的全部参数；实现只支持的取值用 assertSupported 与数值检查锁定。 */
export function readLayoutRules(spec: SceneSpec): LayoutRules {
  const assertSupported = (id: string, param: string, expected: string): void => spec.assertSupported('layout', id, param, expected)
  assertSupported('layout-room-order', 'order', 'room-id-codepoint-asc')
  assertSupported('layout-block-order', 'order', 'section-array-order')
  assertSupported('layout-block-order', 'roomOrder', 'room-id-codepoint-asc')
  assertSupported('layout-block-order', 'emptyBlock', 'no-width')
  assertSupported('layout-block-street', 'sideOrder', 'north-south')
  assertSupported('layout-plaza-and-roads', 'mainRoadRow', 'plaza-middle-row')
  assertSupported('layout-town-bounds', 'origin', 'normalize-min-to-zero')
  assertSupported('layout-door', 'wall', 'street-facing')
  assertSupported('layout-visitor-seats', 'capacity', 'interior-width')
  assertSupported('layout-visitor-seats', 'order', 'bot-id-codepoint-asc')
  assertSupported('layout-visitor-seats', 'overflow', 'queue-outside-door-along-street')
  assertSupported('layout-agent-seat', 'after', 'open-floor-bots')
  assertSupported('layout-agent-seat', 'order', 'agent-id-codepoint-asc')
  assertSupported('layout-walkable', 'furniture', 'decorative')
  // 道路都是单行单列：街道行、支路列与主路行各只占一格宽（layout-block-streets、layout-plaza-and-roads）。
  for (const [id, param] of [
    ['layout-block-streets', 'streetWidth'],
    ['layout-block-streets', 'branchRoadWidth'],
    ['layout-plaza-and-roads', 'mainRoadWidth']
  ] as const) {
    if (spec.int('layout', id, param) !== 1) throw new SceneSpecError(`场景规格规则 ${id} 的参数 ${param} 实现只支持 1`)
  }
  const maxPerSide = positiveInt(spec, 'layout-block-street', 'maxPerSide')
  const maxPerStreet = positiveInt(spec, 'layout-block-street', 'maxPerStreet')
  if (maxPerStreet !== 2 * maxPerSide) {
    throw new SceneSpecError(`场景规格规则 layout-block-street 的 maxPerStreet 必须等于 2 乘 maxPerSide（上下交替、每侧最多 maxPerSide 栋），实际为 ${maxPerStreet} 与 ${maxPerSide}`)
  }
  return {
    minSeatRows: spec.int('layout', 'layout-room-size', 'minSeatRows'),
    seatColumns: spec.int('layout', 'layout-room-size', 'seatColumns'),
    seatColumnStride: spec.int('layout', 'layout-room-size', 'seatColumnStride'),
    seatRowStride: spec.int('layout', 'layout-room-size', 'seatRowStride'),
    wallThickness: spec.int('layout', 'layout-room-size', 'wallThickness'),
    openAreaX: spec.int('layout', 'layout-open-floor', 'openAreaX'),
    openAreaY: spec.int('layout', 'layout-open-floor', 'openAreaY'),
    openWallThickness: spec.int('layout', 'layout-open-floor', 'wallThickness'),
    maxPerSide,
    maxPerStreet,
    gapWidth: nonNegativeInt(spec, 'layout-block-street', 'gapWidth'),
    streetGapRows: nonNegativeInt(spec, 'layout-block-streets', 'streetGapRows'),
    plazaGapWidth: nonNegativeInt(spec, 'layout-plaza-and-roads', 'plazaGapWidth')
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

/** 街区序列（layout-block-order）：先取未归组房间组成的街区，再按 floors 顺序取有房间的分组；没有房间的分组跳过。 */
export function townBlockOrder(floorIds: readonly string[], rooms: readonly SceneRoom[], openFloorId: string): string[] {
  const blocks: string[] = []
  if (rooms.some((room) => room.floorId === openFloorId)) blocks.push(openFloorId)
  for (const floorId of floorIds) {
    if (floorId === openFloorId || blocks.includes(floorId)) continue
    if (rooms.some((room) => room.floorId === floorId)) blocks.push(floorId)
  }
  return blocks
}

interface PlacedRoom {
  readonly room: SceneRoom
  readonly size: RoomSize
  readonly x: number
  readonly y: number
  /** 北侧建筑的门在底墙，南侧的在顶墙（layout-door）。 */
  readonly north: boolean
}

/**
 * 按规格排布整座小镇（design 决策 layout-rules-town）。floorIds 是模型楼层的顺序（分组按 state.sections 数组顺序，开放工位区恒在最后），
 * rooms 是全部房间（顺序不限，每个街区内按 roomId 码点升序处理），openSeatCount 是广场的座位数（开放区 Bot 数加 Agent 数）。
 * 全部街区、广场与道路共用这一张坐标网格；floorId 只是这份布局的标签（调用方为每个楼层键各贴一份）。
 */
export function layoutTown(
  rules: LayoutRules,
  floorId: string,
  floorIds: readonly string[],
  rooms: readonly SceneRoom[],
  openFloorId: string,
  openSeatCount: number
): FloorLayout {
  const sizeOf = new Map<string, RoomSize>()
  for (const room of rooms) sizeOf.set(room.roomId, measure(rules, room.members.length))

  // 广场（layout-open-floor）永远存在；主路行是广场的中轴行（layout-plaza-and-roads）。
  const plazaSize = measure(rules, openSeatCount)
  const plaza = { x: rules.openAreaX, y: rules.openAreaY, width: plazaSize.interiorWidth, height: plazaSize.interiorHeight }
  const mainRoadY = rules.openAreaY + Math.floor((plazaSize.interiorHeight - 1) / 2)

  const placed: PlacedRoom[] = []
  const columns: CorridorColumn[] = []
  const rows: CorridorRow[] = []
  let left = plaza.x + plaza.width + rules.plazaGapWidth
  let right = plaza.x + plaza.width
  for (const blockId of townBlockOrder(floorIds, rooms, openFloorId)) {
    const ordered = rooms.filter((room) => room.floorId === blockId).sort((a, b) => codepointCompare(a.roomId, b.roomId))
    // 每 maxPerStreet 栋一条街道；槽位偶数在北侧、奇数在南侧（layout-block-street）。
    const streets: SceneRoom[][] = []
    for (let index = 0; index < ordered.length; index += rules.maxPerStreet) streets.push(ordered.slice(index, index + rules.maxPerStreet))
    const northOf = (street: SceneRoom[]): SceneRoom[] => street.filter((_, slot) => slot % 2 === 0)
    const southOf = (street: SceneRoom[]): SceneRoom[] => street.filter((_, slot) => slot % 2 === 1)
    const maxHeight = (list: readonly SceneRoom[]): number => list.reduce((height, room) => Math.max(height, (sizeOf.get(room.roomId) as RoomSize).boxHeight), 0)
    // 街道行（layout-block-streets）：第 1 条并为主路行；下一条在前一条南侧建筑、街间隔行与北侧建筑之下。
    const streetY: number[] = []
    for (let index = 0; index < streets.length; index++) {
      streetY.push(index === 0 ? mainRoadY : (streetY[index - 1] as number) + maxHeight(southOf(streets[index - 1] as SceneRoom[])) + rules.streetGapRows + 1 + maxHeight(northOf(streets[index] as SceneRoom[])))
    }
    // 同街同侧按 j 升序自左向右累加 x；两侧宽度各取该侧最右建筑右边界减街区左边界加 1。
    let blockWidth = 0
    streets.forEach((street, index) => {
      const y = streetY[index] as number
      const place = (list: readonly SceneRoom[], north: boolean, top: (boxHeight: number) => number): number => {
        let x = left
        let width = 0
        for (const room of list) {
          const size = sizeOf.get(room.roomId) as RoomSize
          placed.push({ room, size, x, y: top(size.boxHeight), north })
          x += size.boxWidth + rules.gapWidth
          width += size.boxWidth + rules.gapWidth
        }
        return width > 0 ? width - rules.gapWidth : 0
      }
      blockWidth = Math.max(
        blockWidth,
        place(northOf(street), true, (boxHeight) => y - boxHeight),
        place(southOf(street), false, () => y + 1)
      )
    })
    const blockRight = left + blockWidth - 1
    // 街道行从街区左边界到右边界；第 1 条与主路行合并，不另记。
    for (const y of streetY.slice(1)) rows.push({ xFrom: left, xTo: blockRight, y })
    // 支路列在街区左侧，从主路行连续铺到该街区最后一条街道行。
    columns.push({ x: left - 1, yFrom: mainRoadY, yTo: streetY[streetY.length - 1] as number })
    right = Math.max(right, blockRight + 1)
    left = blockRight + 1 + rules.gapWidth
  }
  // 主路行从广场右边界起铺到小镇最右列。
  if (right - 1 >= plaza.x + plaza.width) rows.unshift({ xFrom: plaza.x + plaza.width, xTo: right - 1, y: mainRoadY })

  // 归一化（layout-town-bounds）：全部对象的最小 x、y 平移到 0，宽高取最右、最下边界。
  let minX = plaza.x
  let minY = plaza.y
  let maxX = plaza.x + plaza.width
  let maxY = plaza.y + plaza.height
  for (const item of placed) {
    minX = Math.min(minX, item.x)
    minY = Math.min(minY, item.y)
    maxX = Math.max(maxX, item.x + item.size.boxWidth)
    maxY = Math.max(maxY, item.y + item.size.boxHeight)
  }
  for (const row of rows) {
    minX = Math.min(minX, row.xFrom)
    minY = Math.min(minY, row.y)
    maxX = Math.max(maxX, row.xTo + 1)
  }
  for (const column of columns) {
    minX = Math.min(minX, column.x)
    minY = Math.min(minY, column.yFrom)
    maxX = Math.max(maxX, column.x + 1)
    maxY = Math.max(maxY, column.yTo + 1)
  }
  const dx = -minX
  const dy = -minY
  const width = maxX - minX
  const height = maxY - minY

  const cells = new Uint8Array(width * height)
  for (const row of rows) fill(cells, width, height, row.xFrom + dx, row.y + dy, row.xTo - row.xFrom + 1, 1, CELL_CORRIDOR)
  for (const column of columns) fill(cells, width, height, column.x + dx, column.yFrom + dy, 1, column.yTo - column.yFrom + 1, CELL_CORRIDOR)
  const openArea = { x: plaza.x + dx, y: plaza.y + dy, width: plaza.width, height: plaza.height }
  fill(cells, width, height, openArea.x, openArea.y, openArea.width, openArea.height, CELL_OPEN_FLOOR)

  const boxes: RoomBox[] = placed
    .map(({ room, size, x, y, north }): RoomBox => {
      const box = { x: x + dx, y: y + dy }
      fill(cells, width, height, box.x, box.y, size.boxWidth, size.boxHeight, CELL_WALL)
      const interior = { x: box.x + rules.wallThickness, y: box.y + rules.wallThickness, width: size.interiorWidth, height: size.interiorHeight }
      fill(cells, width, height, interior.x, interior.y, interior.width, interior.height, CELL_FLOOR)
      // 门开在朝向街道的外墙正中（layout-door）：北侧建筑在底墙，南侧建筑在顶墙。
      const doorX = box.x + rules.wallThickness + Math.floor((size.interiorWidth - 1) / 2)
      const door = { x: doorX, y: north ? box.y + size.boxHeight - 1 : box.y }
      fill(cells, width, height, door.x, door.y, 1, 1, CELL_DOOR)
      const seats: Seat[] = room.members.map((botId, k) => {
        const offset = seatOffset(rules, k)
        return { botId, x: box.x + offset.x, y: box.y + offset.y }
      })
      return { roomId: room.roomId, ...box, width: size.boxWidth, height: size.boxHeight, interior, door, seats }
    })
    .sort((a, b) => codepointCompare(a.roomId, b.roomId))

  return {
    rules,
    floorId,
    width,
    height,
    rooms: boxes,
    corridorColumns: columns.map((column) => ({ x: column.x + dx, yFrom: column.yFrom + dy, yTo: column.yTo + dy })),
    corridorRows: rows.map((row) => ({ xFrom: row.xFrom + dx, xTo: row.xTo + dx, y: row.y + dy })),
    openArea,
    openSeatCount,
    cells
  }
}

/** 小镇范围外的格为 CELL_VOID。 */
export function cellKind(layout: FloorLayout, x: number, y: number): CellKind {
  if (x < 0 || y < 0 || x >= layout.width || y >= layout.height) return CELL_VOID
  return layout.cells[y * layout.width + x] as CellKind
}

/** 可走性（layout-walkable）：建筑内部格、门格、道路格与广场开放区格可走，外墙与小镇范围外不可走。 */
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
 * 访客位（layout-visitor-seats）：建筑内部最上一行按 x 递增依次占用；访客数超过内部宽时，
 * 超出部分在街道行上从门外朝向街道的一格起按 x 递增排队等待（北侧建筑是门格正下方一格，南侧建筑是门格正上方一格）。
 */
export function visitorCell(layout: FloorLayout, roomId: string, index: number): Cell | null {
  const room = layout.rooms.find((box) => box.roomId === roomId)
  if (index < 0 || room === undefined) return null
  if (index < room.interior.width) return { x: room.interior.x + index, y: room.interior.y }
  // 门在顶墙的是南侧建筑，门外在上方；否则是北侧建筑，门外在下方。
  const queue = { x: room.door.x + (index - room.interior.width), y: room.door.y === room.y ? room.door.y - 1 : room.door.y + 1 }
  return isWalkable(layout, queue.x, queue.y) ? queue : null
}

/**
 * 广场的第 index 个座位（与成员工位同一套座位规则）：序号 0 到 n-1 给开放区 Bot，
 * Agent 接着取序号 n、n+1 等（layout-agent-seat）。越过座位数时为 null。
 */
export function openAreaSeat(layout: FloorLayout, index: number): Cell | null {
  if (index < 0 || index >= layout.openSeatCount) return null
  const rules = layout.rules
  const seat = {
    x: layout.openArea.x + rules.openWallThickness + 1 + (index % rules.seatColumns) * rules.seatColumnStride,
    y: layout.openArea.y + rules.openWallThickness + 1 + Math.floor(index / rules.seatColumns) * rules.seatRowStride
  }
  return isWalkable(layout, seat.x, seat.y) ? seat : null
}

/**
 * 把小镇布局编码为期望快照同形的 JSON 值（scene-golden-structural-compare：结构比较，键序本身不携带语义）。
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
