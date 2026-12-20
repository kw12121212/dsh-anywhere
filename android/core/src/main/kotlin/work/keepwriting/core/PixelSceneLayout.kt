package work.keepwriting.core

import kotlin.math.ceil
import kotlin.math.max

/**
 * 房间装箱布局、状态到表现映射与同格冲突错位规则（对齐 scene-spec.json 与 Electron src/main/scene/layout.ts）。
 * 纯 JVM Kotlin，零 android.* 与零 javax.imageio 依赖。
 */
const val PIXEL_CELL_VOID: Byte = 0
const val PIXEL_CELL_WALL: Byte = 1
const val PIXEL_CELL_FLOOR: Byte = 2
const val PIXEL_CELL_DOOR: Byte = 3
const val PIXEL_CELL_CORRIDOR: Byte = 4
const val PIXEL_CELL_OPEN_FLOOR: Byte = 5

data class PixelRect(val x: Int, val y: Int, val width: Int, val height: Int)

data class PixelSeat(val botId: String, val x: Int, val y: Int)

data class PixelRoomInput(val roomId: String, val members: List<String>)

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

data class PixelCorridorColumn(val x: Int, val yFrom: Int, val yTo: Int)

data class PixelCorridorRow(val xFrom: Int, val xTo: Int, val y: Int)

data class PixelLayoutRules(
    val minSeatRows: Int = 1,
    val seatColumns: Int = 2,
    val seatColumnStride: Int = 2,
    val seatRowStride: Int = 5,
    val wallThickness: Int = 1,
    val corridorWidth: Int = 1,
    val leftCorridorX: Int = 0,
    val rowWidth: Int = 48,
    val firstRowTop: Int = 0,
    val openAreaX: Int = 0,
    val openAreaY: Int = 0,
    val openWallThickness: Int = 0
) {
    companion object {
        /** 从 scene-spec.json 的 partitions.layout.rules 解析装箱参数。 */
        fun parse(sceneSpecJson: String): PixelLayoutRules {
            fun intParam(ruleId: String, key: String, fallback: Int): Int {
                val idx = sceneSpecJson.indexOf("\"$ruleId\"")
                if (idx < 0) return fallback
                val end = sceneSpecJson.indexOf("}", sceneSpecJson.indexOf("\"params\"", idx).coerceAtLeast(idx))
                if (end < 0) return fallback
                val slice = sceneSpecJson.substring(idx, end)
                val m = Regex("\"$key\"\\s*:\\s*(-?\\d+)").find(slice)
                return m?.groupValues?.get(1)?.toIntOrNull() ?: fallback
            }
            return PixelLayoutRules(
                minSeatRows = intParam("layout-room-size", "minSeatRows", 1),
                seatColumns = intParam("layout-room-size", "seatColumns", 2),
                seatColumnStride = intParam("layout-room-size", "seatColumnStride", 2),
                seatRowStride = intParam("layout-room-size", "seatRowStride", 5),
                wallThickness = intParam("layout-room-size", "wallThickness", 1),
                corridorWidth = intParam("layout-row-packing", "corridorWidth", 1),
                leftCorridorX = intParam("layout-row-packing", "leftCorridorX", 0),
                rowWidth = intParam("layout-row-packing", "rowWidth", 48),
                firstRowTop = intParam("layout-row-top", "firstRowTop", 0),
                openAreaX = intParam("layout-open-floor", "openAreaX", 0),
                openAreaY = intParam("layout-open-floor", "openAreaY", 0),
                openWallThickness = intParam("layout-open-floor", "wallThickness", 0)
            )
        }
    }
}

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
    val rooms: List<PixelRoomBox>,
    val corridorColumns: List<PixelCorridorColumn>,
    val corridorRows: List<PixelCorridorRow>,
    val openArea: PixelRect?,
    val openSeatCount: Int,
    val cells: ByteArray
) {
    fun cellKind(x: Int, y: Int): Byte {
        if (x < 0 || y < 0 || x >= width || y >= height) return PIXEL_CELL_VOID
        return cells[y * width + x]
    }

    fun isWalkable(x: Int, y: Int): Boolean {
        val k = cellKind(x, y)
        return k != PIXEL_CELL_VOID && k != PIXEL_CELL_WALL
    }

    fun openAreaSeat(index: Int): PixelGridPoint? {
        if (index < 0 || index >= openSeatCount || openArea == null) return null
        val x = openArea.x + rules.openWallThickness + 1 + (index % rules.seatColumns) * rules.seatColumnStride
        val y = openArea.y + rules.openWallThickness + 1 + (index / rules.seatColumns) * rules.seatRowStride
        return if (isWalkable(x, y)) PixelGridPoint(x, y) else null
    }
}

object PixelFloorPacker {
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

    fun layoutFloor(
        rules: PixelLayoutRules,
        floorId: String,
        rooms: List<PixelRoomInput>,
        openSeatCount: Int
    ): PixelFloorLayout {
        val ordered = rooms.sortedBy { it.roomId }
        val sizes = ordered.associate { it.roomId to measure(rules, it.members.distinct().size) }

        data class Placed(val room: PixelRoomInput, val x: Int)
        val rows = ArrayList<List<Placed>>()
        var current = ArrayList<Placed>()
        var used = 0
        for (room in ordered) {
            val bw = sizes.getValue(room.roomId).boxWidth
            if (used > 0 && rules.leftCorridorX + 1 + used + rules.corridorWidth + bw > rules.rowWidth) {
                rows.add(current)
                current = ArrayList()
                used = 0
            }
            current.add(Placed(room, rules.leftCorridorX + 1 + used))
            used += bw + rules.corridorWidth
        }
        if (current.isNotEmpty()) rows.add(current)

        val rowHeights = rows.map { row -> row.maxOf { sizes.getValue(it.room.roomId).boxHeight } }
        val roomFloorHeight = rowHeights.sumOf { it + rules.corridorWidth }
        val roomFloorWidth = if (rows.isEmpty()) 0 else rows.flatten().maxOf { it.x + sizes.getValue(it.room.roomId).boxWidth }

        var openArea: PixelRect? = null
        var floorWidth = max(rules.openAreaX, roomFloorWidth)
        var floorHeight = roomFloorHeight
        if (rooms.isEmpty() || openSeatCount > 0) {
            val openSize = measure(rules, openSeatCount)
            openArea = PixelRect(
                x = rules.openAreaX,
                y = if (rows.isNotEmpty()) roomFloorHeight else rules.openAreaY,
                width = openSize.interiorWidth,
                height = openSize.interiorHeight
            )
            floorWidth = max(floorWidth, openArea.x + openArea.width)
            floorHeight = max(floorHeight, openArea.y + openArea.height)
        }

        val cells = ByteArray(floorWidth * floorHeight)
        fun fill(x: Int, y: Int, w: Int, h: Int, kind: Byte) {
            for (r in y until y + h) {
                for (c in x until x + w) {
                    if (c in 0 until floorWidth && r in 0 until floorHeight) {
                        cells[r * floorWidth + c] = kind
                    }
                }
            }
        }

        val boxes = ArrayList<PixelRoomBox>()
        val columns = ArrayList<PixelCorridorColumn>()
        val corridorRows = ArrayList<PixelCorridorRow>()
        var rowTop = rules.firstRowTop
        for ((idx, row) in rows.withIndex()) {
            val rowHeight = rowHeights[idx]
            for (placed in row) {
                val room = placed.room
                val size = sizes.getValue(room.roomId)
                val interior = PixelRect(
                    x = placed.x + rules.wallThickness,
                    y = rowTop + rules.wallThickness,
                    width = size.interiorWidth,
                    height = rowHeight - 2 * rules.wallThickness
                )
                fill(placed.x, rowTop, size.boxWidth, rowHeight, PIXEL_CELL_WALL)
                fill(interior.x, interior.y, interior.width, interior.height, PIXEL_CELL_FLOOR)
                val door = PixelGridPoint(
                    x = placed.x + rules.wallThickness + (size.interiorWidth - 1) / 2,
                    y = rowTop + rowHeight - 1
                )
                fill(door.x, door.y, 1, 1, PIXEL_CELL_DOOR)
                val membersSorted = room.members.distinct().sorted()
                val seats = membersSorted.mapIndexed { k, botId ->
                    val sx = placed.x + rules.wallThickness + 1 + (k % rules.seatColumns) * rules.seatColumnStride
                    val sy = rowTop + rules.wallThickness + 1 + (k / rules.seatColumns) * rules.seatRowStride
                    PixelSeat(botId = botId, x = sx, y = sy)
                }
                boxes.add(PixelRoomBox(room.roomId, placed.x, rowTop, size.boxWidth, rowHeight, interior, door, seats))
            }
            for (i in 1 until row.size) {
                val prev = row[i - 1]
                val from = prev.x + sizes.getValue(prev.room.roomId).boxWidth
                val to = row[i].x - 1
                for (cx in from..to) {
                    fill(cx, rowTop, 1, rowHeight, PIXEL_CELL_CORRIDOR)
                    columns.add(PixelCorridorColumn(cx, rowTop, rowTop + rowHeight - 1))
                }
            }
            val rightmost = row.maxOf { it.x + sizes.getValue(it.room.roomId).boxWidth } - 1
            fill(rules.leftCorridorX, rowTop + rowHeight, rightmost - rules.leftCorridorX + 1, rules.corridorWidth, PIXEL_CELL_CORRIDOR)
            for (oy in 0 until rules.corridorWidth) {
                corridorRows.add(PixelCorridorRow(rules.leftCorridorX, rightmost, rowTop + rowHeight + oy))
            }
            rowTop += rowHeight + rules.corridorWidth
        }
        if (rows.isNotEmpty()) {
            fill(rules.leftCorridorX, 0, 1, floorHeight, PIXEL_CELL_CORRIDOR)
            columns.add(0, PixelCorridorColumn(rules.leftCorridorX, 0, floorHeight - 1))
        }
        if (openArea != null) {
            fill(openArea.x, openArea.y, openArea.width, openArea.height, PIXEL_CELL_OPEN_FLOOR)
        }

        return PixelFloorLayout(rules, floorId, floorWidth, floorHeight, boxes, columns, corridorRows, openArea, openSeatCount, cells)
    }
}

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
