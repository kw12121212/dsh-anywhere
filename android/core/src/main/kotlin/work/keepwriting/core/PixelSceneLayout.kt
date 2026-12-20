package work.keepwriting.core

import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

/**
 * 小镇布局（scene-spec 的 layout 分区）：镇中心广场、街区、街道与支路、建筑（包围盒、门、工位）、访客位与可走性。
 * 对齐 Electron src/main/scene/layout.ts。全部由规格参数与房间成员推出，不含视口或滚动位置（scale-visible-region）。
 * 规格把取值改成实现没跟上是硬失败（readLayoutRules 抛错），不静默降级。
 * 纯 JVM Kotlin，零 android.* 与零 javax.imageio 依赖。
 */

/** 小镇范围外的格。 */
const val PIXEL_CELL_VOID: Byte = 0
/** 建筑外墙，不可走。 */
const val PIXEL_CELL_WALL: Byte = 1
/** 建筑内部，可走。 */
const val PIXEL_CELL_FLOOR: Byte = 2
/** 门，可走。 */
const val PIXEL_CELL_DOOR: Byte = 3
/** 道路（主路、街道、支路），可走。 */
const val PIXEL_CELL_CORRIDOR: Byte = 4
/** 镇中心广场的开放区，可走。 */
const val PIXEL_CELL_OPEN_FLOOR: Byte = 5

/** 网格格（Electron 的 Cell）。 */
typealias Cell = PixelGridPoint

data class PixelRect(val x: Int, val y: Int, val width: Int, val height: Int)

/** 工位格：一个工位格只属于一个 botId（conflict-seat-exclusivity）。 */
data class PixelSeat(val botId: String, val x: Int, val y: Int)

data class PixelRoomBox(
    val roomId: String,
    val x: Int,
    val y: Int,
    val width: Int,
    val height: Int,
    val interior: PixelRect,
    val door: PixelGridPoint,
    val seats: List<PixelSeat>
)

/** 竖向道路：街区左侧的支路列（layout-block-streets）。 */
data class PixelCorridorColumn(val x: Int, val yFrom: Int, val yTo: Int)

/** 横向道路：主路行（layout-plaza-and-roads）与第 2 条起的街道行（layout-block-streets）；第 1 条街道与主路行合并。 */
data class PixelCorridorRow(val xFrom: Int, val xTo: Int, val y: Int)

/**
 * 小镇布局用到的规格参数，生产环境一律经 [readLayoutRules] 从场景规格读取。
 * 构造缺省值只服务单测里手工搭的合成布局（镜头、气泡、家具用例），不是运行时口径。
 */
data class PixelLayoutRules(
    val minSeatRows: Int = 1,
    val seatColumns: Int = 2,
    val seatColumnStride: Int = 2,
    val seatRowStride: Int = 5,
    val wallThickness: Int = 1,
    val openAreaX: Int = 0,
    val openAreaY: Int = 0,
    val openWallThickness: Int = 0,
    /** layout-block-street：每条街道每侧最多几栋、每条街道几栋、同侧相邻建筑的间隔列数。 */
    val maxPerSide: Int = 6,
    val maxPerStreet: Int = 12,
    val gapWidth: Int = 1,
    /** layout-block-streets：相邻两条街道之间的街间隔行数。 */
    val streetGapRows: Int = 1,
    /** layout-plaza-and-roads：广场与首个街区之间的道路列数。 */
    val plazaGapWidth: Int = 1
)

/** 房间尺寸（layout-room-size）。 */
data class PixelRoomSize(
    val memberCount: Int,
    val seatRows: Int,
    val interiorWidth: Int,
    val interiorHeight: Int,
    val boxWidth: Int,
    val boxHeight: Int
)

class PixelFloorLayout(
    val rules: PixelLayoutRules,
    val floorId: String,
    val width: Int,
    val height: Int,
    /** 小镇全部建筑，按 roomId 码点字典序升序（layout-room-order）。 */
    val rooms: List<PixelRoomBox>,
    /** 每个街区一条支路列，按街区顺序。 */
    val corridorColumns: List<PixelCorridorColumn>,
    /** 主路行在前，其后是各街区第 2 条起的街道行。 */
    val corridorRows: List<PixelCorridorRow>,
    /** 镇中心广场的开放区（无外墙），永远存在。 */
    val openArea: PixelRect,
    /** 广场的座位数：开放区 Bot 数加 Agent 数。 */
    val openSeatCount: Int,
    /** 小镇格的种类，按 y 乘 width 加 x 排列。 */
    val cells: ByteArray
) {
    fun cellKind(x: Int, y: Int): Byte = cellKind(layout = this, x = x, y = y)

    fun isWalkable(x: Int, y: Int): Boolean = isWalkable(layout = this, x = x, y = y)

    fun openAreaSeat(index: Int): PixelGridPoint? = openAreaSeat(layout = this, index = index)
}

private fun positiveInt(spec: SceneSpec, id: String, param: String): Int {
    val value = spec.int("layout", id, param)
    if (value < 1) throw SceneSpecError("场景规格规则 $id 的参数 $param 必须是正整数，实际为 $value")
    return value
}

private fun nonNegativeInt(spec: SceneSpec, id: String, param: String): Int {
    val value = spec.int("layout", id, param)
    if (value < 0) throw SceneSpecError("场景规格规则 $id 的参数 $param 不能为负，实际为 $value")
    return value
}

/** 从场景规格读出小镇布局用的全部参数；实现只支持的取值用 assertSupported 与数值检查锁定。 */
fun readLayoutRules(spec: SceneSpec): PixelLayoutRules {
    fun supported(id: String, param: String, expected: String): Unit = spec.assertSupported("layout", id, param, expected)
    supported("layout-room-order", "order", "room-id-codepoint-asc")
    supported("layout-block-order", "order", "section-array-order")
    supported("layout-block-order", "roomOrder", "room-id-codepoint-asc")
    supported("layout-block-order", "emptyBlock", "no-width")
    supported("layout-block-street", "sideOrder", "north-south")
    supported("layout-plaza-and-roads", "mainRoadRow", "plaza-middle-row")
    supported("layout-town-bounds", "origin", "normalize-min-to-zero")
    supported("layout-door", "wall", "street-facing")
    supported("layout-visitor-seats", "capacity", "interior-width")
    supported("layout-visitor-seats", "order", "bot-id-codepoint-asc")
    supported("layout-visitor-seats", "overflow", "queue-outside-door-along-street")
    supported("layout-agent-seat", "after", "open-floor-bots")
    supported("layout-agent-seat", "order", "agent-id-codepoint-asc")
    supported("layout-walkable", "furniture", "decorative")
    // 道路都是单行单列：街道行、支路列与主路行各只占一格宽（layout-block-streets、layout-plaza-and-roads）。
    for ((id, param) in listOf(
        "layout-block-streets" to "streetWidth",
        "layout-block-streets" to "branchRoadWidth",
        "layout-plaza-and-roads" to "mainRoadWidth"
    )) {
        if (spec.int("layout", id, param) != 1) throw SceneSpecError("场景规格规则 $id 的参数 $param 实现只支持 1")
    }
    val maxPerSide = positiveInt(spec, "layout-block-street", "maxPerSide")
    val maxPerStreet = positiveInt(spec, "layout-block-street", "maxPerStreet")
    if (maxPerStreet != 2 * maxPerSide) {
        throw SceneSpecError(
            "场景规格规则 layout-block-street 的 maxPerStreet 必须等于 2 乘 maxPerSide（上下交替、每侧最多 maxPerSide 栋），" +
                "实际为 $maxPerStreet 与 $maxPerSide"
        )
    }
    return PixelLayoutRules(
        minSeatRows = spec.int("layout", "layout-room-size", "minSeatRows"),
        seatColumns = spec.int("layout", "layout-room-size", "seatColumns"),
        seatColumnStride = spec.int("layout", "layout-room-size", "seatColumnStride"),
        seatRowStride = spec.int("layout", "layout-room-size", "seatRowStride"),
        wallThickness = spec.int("layout", "layout-room-size", "wallThickness"),
        openAreaX = spec.int("layout", "layout-open-floor", "openAreaX"),
        openAreaY = spec.int("layout", "layout-open-floor", "openAreaY"),
        openWallThickness = spec.int("layout", "layout-open-floor", "wallThickness"),
        maxPerSide = maxPerSide,
        maxPerStreet = maxPerStreet,
        gapWidth = nonNegativeInt(spec, "layout-block-street", "gapWidth"),
        streetGapRows = nonNegativeInt(spec, "layout-block-streets", "streetGapRows"),
        plazaGapWidth = nonNegativeInt(spec, "layout-plaza-and-roads", "plazaGapWidth")
    )
}

/** 房间尺寸：工位行数取最小行数与按列数上取整的较大者；包围盒在内部四周各加一道外墙。 */
fun measure(rules: PixelLayoutRules, memberCount: Int): PixelRoomSize {
    val seatRows = max(rules.minSeatRows, ceil(memberCount.toDouble() / rules.seatColumns).toInt())
    val interiorWidth = rules.seatColumns * rules.seatColumnStride + 1
    val interiorHeight = seatRows * rules.seatRowStride + 1
    return PixelRoomSize(
        memberCount = memberCount,
        seatRows = seatRows,
        interiorWidth = interiorWidth,
        interiorHeight = interiorHeight,
        boxWidth = interiorWidth + 2 * rules.wallThickness,
        boxHeight = interiorHeight + 2 * rules.wallThickness
    )
}

/** 第 k 个座位（k 从 0 起）相对包围盒左上角的格偏移（layout-seat-assignment）。 */
private fun seatOffset(rules: PixelLayoutRules, k: Int): Cell = Cell(
    x = rules.wallThickness + 1 + (k % rules.seatColumns) * rules.seatColumnStride,
    y = rules.wallThickness + 1 + (k / rules.seatColumns) * rules.seatRowStride
)

/** 街区序列（layout-block-order）：先取未归组房间组成的街区，再按 floors 顺序取有房间的分组；没有房间的分组跳过。 */
fun townBlockOrder(floorIds: List<String>, rooms: List<SceneRoom>, openFloorId: String): List<String> {
    val blocks = ArrayList<String>()
    if (rooms.any { it.floorId == openFloorId }) blocks.add(openFloorId)
    for (floorId in floorIds) {
        if (floorId == openFloorId || floorId in blocks) continue
        if (rooms.any { it.floorId == floorId }) blocks.add(floorId)
    }
    return blocks
}

private class PlacedRoom(val room: SceneRoom, val size: PixelRoomSize, val x: Int, val y: Int, val north: Boolean)

/**
 * 按规格排布整座小镇（design 决策 layout-rules-town）。floorIds 是模型楼层的顺序（分组按 state.sections 数组顺序，开放工位区恒在最后），
 * rooms 是全部房间（顺序不限，每个街区内按 roomId 码点升序处理），openSeatCount 是广场的座位数（开放区 Bot 数加 Agent 数）。
 * 全部街区、广场与道路共用这一张坐标网格；floorId 只是这份布局的标签（调用方为每个楼层键各贴一份）。
 */
fun layoutTown(
    rules: PixelLayoutRules,
    floorId: String,
    floorIds: List<String>,
    rooms: List<SceneRoom>,
    openFloorId: String,
    openSeatCount: Int
): PixelFloorLayout {
    val sizeOf = HashMap<String, PixelRoomSize>()
    for (room in rooms) sizeOf[room.roomId] = measure(rules, room.members.size)

    // 广场（layout-open-floor）永远存在；主路行是广场的中轴行（layout-plaza-and-roads）。
    val plazaSize = measure(rules, openSeatCount)
    val plaza = PixelRect(rules.openAreaX, rules.openAreaY, plazaSize.interiorWidth, plazaSize.interiorHeight)
    val mainRoadY = rules.openAreaY + (plazaSize.interiorHeight - 1) / 2

    val placed = ArrayList<PlacedRoom>()
    val columns = ArrayList<PixelCorridorColumn>()
    val rows = ArrayList<PixelCorridorRow>()
    var left = plaza.x + plaza.width + rules.plazaGapWidth
    var right = plaza.x + plaza.width
    for (blockId in townBlockOrder(floorIds, rooms, openFloorId)) {
        val ordered = rooms.filter { it.floorId == blockId }.sortedWith { a, b -> codepointCompare(a.roomId, b.roomId) }
        // 每 maxPerStreet 栋一条街道；槽位偶数在北侧、奇数在南侧（layout-block-street）。
        val streets = ordered.chunked(rules.maxPerStreet)
        fun northOf(street: List<SceneRoom>): List<SceneRoom> = street.filterIndexed { slot, _ -> slot % 2 == 0 }
        fun southOf(street: List<SceneRoom>): List<SceneRoom> = street.filterIndexed { slot, _ -> slot % 2 == 1 }
        fun maxHeight(list: List<SceneRoom>): Int = list.fold(0) { height, room -> max(height, sizeOf.getValue(room.roomId).boxHeight) }
        // 街道行（layout-block-streets）：第 1 条并为主路行；下一条在前一条南侧建筑、街间隔行与北侧建筑之下。
        val streetY = ArrayList<Int>()
        for (index in streets.indices) {
            streetY.add(
                if (index == 0) {
                    mainRoadY
                } else {
                    streetY[index - 1] + maxHeight(southOf(streets[index - 1])) + rules.streetGapRows + 1 + maxHeight(northOf(streets[index]))
                }
            )
        }
        // 同街同侧按 j 升序自左向右累加 x；两侧宽度各取该侧最右建筑右边界减街区左边界加 1。
        var blockWidth = 0
        for (index in streets.indices) {
            val y = streetY[index]
            fun place(list: List<SceneRoom>, north: Boolean, top: (boxHeight: Int) -> Int): Int {
                var x = left
                var width = 0
                for (room in list) {
                    val size = sizeOf.getValue(room.roomId)
                    placed.add(PlacedRoom(room, size, x, top(size.boxHeight), north))
                    x += size.boxWidth + rules.gapWidth
                    width += size.boxWidth + rules.gapWidth
                }
                return if (width > 0) width - rules.gapWidth else 0
            }
            // 先北侧后南侧：落位顺序决定后面画格子的先后。
            val northWidth = place(northOf(streets[index]), true) { boxHeight -> y - boxHeight }
            val southWidth = place(southOf(streets[index]), false) { y + 1 }
            blockWidth = maxOf(blockWidth, northWidth, southWidth)
        }
        val blockRight = left + blockWidth - 1
        // 街道行从街区左边界到右边界；第 1 条与主路行合并，不另记。
        for (y in streetY.drop(1)) rows.add(PixelCorridorRow(left, blockRight, y))
        // 支路列在街区左侧，从主路行连续铺到该街区最后一条街道行。
        columns.add(PixelCorridorColumn(left - 1, mainRoadY, streetY.last()))
        right = max(right, blockRight + 1)
        left = blockRight + 1 + rules.gapWidth
    }
    // 主路行从广场右边界起铺到小镇最右列。
    if (right - 1 >= plaza.x + plaza.width) rows.add(0, PixelCorridorRow(plaza.x + plaza.width, right - 1, mainRoadY))

    // 归一化（layout-town-bounds）：全部对象的最小 x、y 平移到 0，宽高取最右、最下边界。
    var minX = plaza.x
    var minY = plaza.y
    var maxX = plaza.x + plaza.width
    var maxY = plaza.y + plaza.height
    for (item in placed) {
        minX = min(minX, item.x)
        minY = min(minY, item.y)
        maxX = max(maxX, item.x + item.size.boxWidth)
        maxY = max(maxY, item.y + item.size.boxHeight)
    }
    for (row in rows) {
        minX = min(minX, row.xFrom)
        minY = min(minY, row.y)
        maxX = max(maxX, row.xTo + 1)
    }
    for (column in columns) {
        minX = min(minX, column.x)
        minY = min(minY, column.yFrom)
        maxX = max(maxX, column.x + 1)
        maxY = max(maxY, column.yTo + 1)
    }
    val dx = -minX
    val dy = -minY
    val width = maxX - minX
    val height = maxY - minY

    val cells = ByteArray(width * height)
    fun fill(x: Int, y: Int, w: Int, h: Int, kind: Byte) {
        for (row in y until y + h) {
            for (column in x until x + w) {
                if (column < 0 || row < 0 || column >= width || row >= height) continue
                cells[row * width + column] = kind
            }
        }
    }

    for (row in rows) fill(row.xFrom + dx, row.y + dy, row.xTo - row.xFrom + 1, 1, PIXEL_CELL_CORRIDOR)
    for (column in columns) fill(column.x + dx, column.yFrom + dy, 1, column.yTo - column.yFrom + 1, PIXEL_CELL_CORRIDOR)
    val openArea = PixelRect(plaza.x + dx, plaza.y + dy, plaza.width, plaza.height)
    fill(openArea.x, openArea.y, openArea.width, openArea.height, PIXEL_CELL_OPEN_FLOOR)

    val boxes = placed.map { item ->
        val boxX = item.x + dx
        val boxY = item.y + dy
        fill(boxX, boxY, item.size.boxWidth, item.size.boxHeight, PIXEL_CELL_WALL)
        val interior = PixelRect(boxX + rules.wallThickness, boxY + rules.wallThickness, item.size.interiorWidth, item.size.interiorHeight)
        fill(interior.x, interior.y, interior.width, interior.height, PIXEL_CELL_FLOOR)
        // 门开在朝向街道的外墙正中（layout-door）：北侧建筑在底墙，南侧建筑在顶墙。
        val doorX = boxX + rules.wallThickness + (item.size.interiorWidth - 1) / 2
        val door = Cell(doorX, if (item.north) boxY + item.size.boxHeight - 1 else boxY)
        fill(door.x, door.y, 1, 1, PIXEL_CELL_DOOR)
        val seats = item.room.members.mapIndexed { k, botId ->
            val offset = seatOffset(rules, k)
            PixelSeat(botId = botId, x = boxX + offset.x, y = boxY + offset.y)
        }
        PixelRoomBox(
            roomId = item.room.roomId,
            x = boxX,
            y = boxY,
            width = item.size.boxWidth,
            height = item.size.boxHeight,
            interior = interior,
            door = door,
            seats = seats
        )
    }.sortedWith { a, b -> codepointCompare(a.roomId, b.roomId) }

    return PixelFloorLayout(
        rules = rules,
        floorId = floorId,
        width = width,
        height = height,
        rooms = boxes,
        corridorColumns = columns.map { PixelCorridorColumn(it.x + dx, it.yFrom + dy, it.yTo + dy) },
        corridorRows = rows.map { PixelCorridorRow(it.xFrom + dx, it.xTo + dx, it.y + dy) },
        openArea = openArea,
        openSeatCount = openSeatCount,
        cells = cells
    )
}

/** 小镇范围外的格为 CELL_VOID。 */
fun cellKind(layout: PixelFloorLayout, x: Int, y: Int): Byte {
    if (x < 0 || y < 0 || x >= layout.width || y >= layout.height) return PIXEL_CELL_VOID
    return layout.cells[y * layout.width + x]
}

/** 可走性（layout-walkable）：建筑内部格、门格、道路格与广场开放区格可走，外墙与小镇范围外不可走。 */
fun isWalkable(layout: PixelFloorLayout, x: Int, y: Int): Boolean {
    val kind = cellKind(layout, x, y)
    return kind != PIXEL_CELL_VOID && kind != PIXEL_CELL_WALL
}

/** 成员工位：工位按成员顺序固定分配。 */
fun seatOf(layout: PixelFloorLayout, roomId: String, botId: String): PixelSeat? {
    for (room in layout.rooms) {
        if (room.roomId != roomId) continue
        for (seat in room.seats) {
            if (seat.botId == botId) return seat
        }
    }
    return null
}

/**
 * 访客位（layout-visitor-seats）：建筑内部最上一行按 x 递增依次占用；访客数超过内部宽时，
 * 超出部分在街道行上从门外朝向街道的一格起按 x 递增排队等待（北侧建筑是门格正下方一格，南侧建筑是门格正上方一格）。
 */
fun visitorCell(layout: PixelFloorLayout, roomId: String, index: Int): Cell? {
    val room = layout.rooms.firstOrNull { it.roomId == roomId }
    if (index < 0 || room == null) return null
    if (index < room.interior.width) return Cell(room.interior.x + index, room.interior.y)
    // 门在顶墙的是南侧建筑，门外在上方；否则是北侧建筑，门外在下方。
    val queue = Cell(room.door.x + (index - room.interior.width), if (room.door.y == room.y) room.door.y - 1 else room.door.y + 1)
    return if (isWalkable(layout, queue.x, queue.y)) queue else null
}

/**
 * 广场的第 index 个座位（与成员工位同一套座位规则）：序号 0 到 n-1 给开放区 Bot，
 * Agent 接着取序号 n、n+1 等（layout-agent-seat）。越过座位数时为 null。
 */
fun openAreaSeat(layout: PixelFloorLayout, index: Int): Cell? {
    if (index < 0 || index >= layout.openSeatCount) return null
    val rules = layout.rules
    val seat = Cell(
        x = layout.openArea.x + rules.openWallThickness + 1 + (index % rules.seatColumns) * rules.seatColumnStride,
        y = layout.openArea.y + rules.openWallThickness + 1 + (index / rules.seatColumns) * rules.seatRowStride
    )
    return if (isWalkable(layout, seat.x, seat.y)) seat else null
}

private fun encodeRect(rect: PixelRect): Json.Value.Object =
    jsonObject("x" to jsonInt(rect.x), "y" to jsonInt(rect.y), "width" to jsonInt(rect.width), "height" to jsonInt(rect.height))

private fun encodeCell(cell: Cell): Json.Value.Object =
    jsonObject("x" to jsonInt(cell.x), "y" to jsonInt(cell.y))

/**
 * 把小镇布局编码为期望快照同形的 JSON 值（scene-golden-structural-compare：结构比较，键序本身不携带语义）。
 * 键按码点字典序升序书写（serialization-key-order）。
 */
fun encodeLayout(layout: PixelFloorLayout): Json.Value.Object = jsonObject(
    "corridorColumns" to Json.Value.Array(
        layout.corridorColumns.map { jsonObject("x" to jsonInt(it.x), "yFrom" to jsonInt(it.yFrom), "yTo" to jsonInt(it.yTo)) }
    ),
    "corridorRows" to Json.Value.Array(
        layout.corridorRows.map { jsonObject("xFrom" to jsonInt(it.xFrom), "xTo" to jsonInt(it.xTo), "y" to jsonInt(it.y)) }
    ),
    "floorHeight" to jsonInt(layout.height),
    "floorId" to jsonString(layout.floorId),
    "floorWidth" to jsonInt(layout.width),
    "rooms" to Json.Value.Array(
        layout.rooms.map { room ->
            jsonObject(
                "door" to encodeCell(room.door),
                "height" to jsonInt(room.height),
                "interior" to encodeRect(room.interior),
                "roomId" to jsonString(room.roomId),
                "seats" to Json.Value.Array(
                    room.seats.map { jsonObject("botId" to jsonString(it.botId), "x" to jsonInt(it.x), "y" to jsonInt(it.y)) }
                ),
                "width" to jsonInt(room.width),
                "x" to jsonInt(room.x),
                "y" to jsonInt(room.y)
            )
        }
    )
)

/** 状态到表现映射（对齐 frames.json 的 statusIcons 与 character 动画）。 */
enum class PixelActorStatus(val iconKey: String, val anim: String) {
    ERROR("icon.error", "idle"),
    OFFLINE("icon.offline", "idle"),
    PAUSED("icon.paused", "idle"),
    WAITING("icon.waiting", "idle"),
    WORKING("icon.working", "work"),
    DONE("icon.done", "idle"),
    IDLE("icon.idle", "idle")
}

object PixelStatusMapper {
    /**
     * 七态映射，判定顺序 error → offline → paused → done → waiting → working → idle；
     * 新增的 paused / done 缺省为 false，既有四参调用的结果不变。
     */
    fun map(
        hasPending: Boolean,
        busy: Boolean,
        offline: Boolean = false,
        error: Boolean = false,
        paused: Boolean = false,
        done: Boolean = false
    ): PixelActorStatus = when {
        error -> PixelActorStatus.ERROR
        offline -> PixelActorStatus.OFFLINE
        paused -> PixelActorStatus.PAUSED
        done -> PixelActorStatus.DONE
        hasPending -> PixelActorStatus.WAITING
        busy -> PixelActorStatus.WORKING
        else -> PixelActorStatus.IDLE
    }
}
