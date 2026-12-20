package work.keepwriting.core

import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs

/**
 * Android 像素办公室纯 JVM 核心逻辑（零 android.*、零 javax.imageio 依赖）：
 * - 确定性网格 A* 寻路（scene-spec 的 pathfinding 分区：按规格的邻接顺序展开、f -> h -> insertion 平局打破、
 *   出队后不重开、严格更小 g 才更新父节点；全部街区与广场共用一张小镇地图，跨街区沿道路逐格走）
 * - 调色板索引原始位图 atlas.bin 解析（不解码 PNG）
 * - 三级导航状态机（Overview -> Floor -> Room）与返回键逐级回退
 * 对齐 Electron src/main/scene/pathfinding.ts。
 */
object PixelSceneTokens {
    const val TILE_PX = 16
    const val MIN_TOUCH_TARGET_DP = 48
}

data class PixelGridPoint(val x: Int, val y: Int)

/** 方向名（up / right / down / left）；与 Electron 的 Direction 同义。 */
val DIRECTION_DELTAS: Map<String, Cell> = linkedMapOf(
    "up" to Cell(0, -1),
    "right" to Cell(1, 0),
    "down" to Cell(0, 1),
    "left" to Cell(-1, 0)
)

private val VALID_DIRECTIONS: Set<String> = setOf("up", "right", "down", "left")

/** 寻路用到的规格参数，构造时一次性从场景规格读取。 */
data class PathfindingRules(
    val stepCost: Int,
    val neighborOrder: List<String>,
    val firstInsertion: Int
)

/** 方向清单：不能为空，且每一项都是实现支持的四个方向之一。 */
fun parseDirectionList(raw: List<String>, label: String): List<String> {
    if (raw.isEmpty()) throw SceneSpecError("$label 不能为空")
    for (item in raw) {
        if (item !in VALID_DIRECTIONS) throw SceneSpecError("$label 包含不支持的方向：$item")
    }
    return raw
}

/** 从场景规格读出寻路用的全部参数；实现只支持的取值用 assertSupported 锁定。 */
fun readPathfindingRules(spec: SceneSpec): PathfindingRules {
    fun supported(id: String, param: String, expected: String): Unit = spec.assertSupported("pathfinding", id, param, expected)
    supported("pathfinding-astar", "connectivity", "four")
    supported("pathfinding-heuristic", "heuristic", "manhattan")
    supported("pathfinding-tie-break", "tieBreak", "f,h,insertion")
    supported("pathfinding-parent-update", "closedReopen", "never")
    supported("pathfinding-parent-update", "parentUpdate", "strictly-better-only")
    supported("pathfinding-path-form", "includesStart", "true")
    supported("pathfinding-path-form", "includesGoal", "true")
    supported("pathfinding-goal-unreachable", "behavior", "wait-and-retry")
    supported("pathfinding-cross-block", "movement", "town-map-step")
    supported("pathfinding-cross-block", "floorSwitch", "target-block")
    supported("pathfinding-cross-block", "teleport", "none")
    return PathfindingRules(
        stepCost = spec.int("pathfinding", "pathfinding-astar", "stepCost"),
        neighborOrder = parseDirectionList(
            spec.list("pathfinding", "pathfinding-neighbor-order", "neighborOrder"),
            "pathfinding-neighbor-order.neighborOrder"
        ),
        firstInsertion = spec.int("pathfinding", "pathfinding-insertion-order", "firstInsertion")
    )
}

fun manhattan(a: Cell, b: Cell): Int = abs(a.x - b.x) + abs(a.y - b.y)

fun cellKey(x: Int, y: Int): Int = (y shl 16) xor x

/** 相邻两格的位移方向；不相邻或重合时返回 null。 */
fun directionBetween(from: Cell, to: Cell): String? {
    val dx = to.x - from.x
    val dy = to.y - from.y
    return when {
        dx == 0 && dy == -1 -> "up"
        dx == 1 && dy == 0 -> "right"
        dx == 0 && dy == 1 -> "down"
        dx == -1 && dy == 0 -> "left"
        else -> null
    }
}

private class PathNode(
    val x: Int,
    val y: Int,
    var g: Int,
    val h: Int,
    var f: Int,
    val insertion: Int,
    var parent: PathNode?,
    var closed: Boolean
)

/**
 * 确定性网格 A 星寻路：
 * - 四邻接，按 rules.neighborOrder 展开
 * - 启发式为曼哈顿距离
 * - 开放集出队按 (f, h, insertion) 升序打破平局
 * - 同一节点被重复发现时保留最小 insertion，只有严格更小代价才更新父节点
 * - 出队后永不重入开放集
 * - 不可达或起终点不可走时返回 null（pathfinding-goal-unreachable），调用方下一 tick 重试
 */
fun findPath(rules: PathfindingRules, layout: PixelFloorLayout, start: Cell, goal: Cell): List<Cell>? {
    if (!isWalkable(layout, start.x, start.y) || !isWalkable(layout, goal.x, goal.y)) return null
    if (start.x == goal.x && start.y == goal.y) return listOf(Cell(start.x, start.y))

    val nodes = HashMap<Int, PathNode>()
    val open = ArrayList<PathNode>()
    var nextInsertion = rules.firstInsertion

    val startH = manhattan(start, goal)
    val startNode = PathNode(start.x, start.y, 0, startH, startH, nextInsertion++, null, false)
    nodes[cellKey(start.x, start.y)] = startNode
    open.add(startNode)

    while (open.isNotEmpty()) {
        // 选出 (f, h, insertion) 最小的节点出队
        var bestIdx = 0
        for (i in 1 until open.size) {
            val a = open[i]
            val b = open[bestIdx]
            if (a.f < b.f || (a.f == b.f && (a.h < b.h || (a.h == b.h && a.insertion < b.insertion)))) bestIdx = i
        }
        val current = open[bestIdx]
        open[bestIdx] = open[open.size - 1]
        open.removeAt(open.size - 1)
        current.closed = true

        if (current.x == goal.x && current.y == goal.y) {
            val path = ArrayList<Cell>()
            var cursor: PathNode? = current
            while (cursor != null) {
                path.add(Cell(cursor.x, cursor.y))
                cursor = cursor.parent
            }
            path.reverse()
            return path
        }

        for (dir in rules.neighborOrder) {
            val delta = DIRECTION_DELTAS.getValue(dir)
            val nx = current.x + delta.x
            val ny = current.y + delta.y
            if (!isWalkable(layout, nx, ny)) continue
            val key = cellKey(nx, ny)
            val tentativeG = current.g + rules.stepCost
            val existing = nodes[key]
            if (existing == null) {
                val h = manhattan(Cell(nx, ny), goal)
                val node = PathNode(nx, ny, tentativeG, h, tentativeG + h, nextInsertion++, current, false)
                nodes[key] = node
                open.add(node)
            } else if (!existing.closed && tentativeG < existing.g) {
                existing.g = tentativeG
                existing.f = tentativeG + existing.h
                existing.parent = current
            }
        }
    }

    return null
}

object PixelAtlasBin {
    /**
     * 读取纯调色板索引原始位图 atlas.bin（每像素 1 字节，无文件头，不依赖 javax.imageio）。
     */
    fun pixelIndexAt(bytes: ByteArray, width: Int, height: Int, x: Int, y: Int): Int {
        require(width > 0 && height > 0) { "非法尺寸: ${width}x${height}" }
        require(bytes.size >= width * height) { "atlas.bin 字节不足: ${bytes.size} < ${width * height}" }
        require(x in 0 until width && y in 0 until height) { "坐标越界: ($x, $y)" }
        return bytes[y * width + x].toInt() and 0xFF
    }
}

sealed class PixelNavLevel {
    data object Classic : PixelNavLevel()
    data object Overview : PixelNavLevel()
    data class Floor(val floorId: String) : PixelNavLevel()
    data class Room(val floorId: String, val roomId: String) : PixelNavLevel()
}

object PixelNavReducer {
    fun back(current: PixelNavLevel): PixelNavLevel = when (current) {
        is PixelNavLevel.Room -> PixelNavLevel.Floor(current.floorId)
        is PixelNavLevel.Floor -> PixelNavLevel.Overview
        PixelNavLevel.Overview -> PixelNavLevel.Classic
        PixelNavLevel.Classic -> PixelNavLevel.Classic
    }
}

enum class PixelShellMode {
    CLASSIC,
    PIXEL
}

interface PixelSwitchableConnection {
    fun start()
    fun stop()
}

/**
 * 经典界面与像素办公室切换器：只切换展示模式并复用同一连接，绝不调用 start()/stop()。
 */
class PixelShellSwitcher(
    val connection: PixelSwitchableConnection,
    initialPixelEnabled: Boolean = false
) {
    var mode: PixelShellMode = if (initialPixelEnabled) PixelShellMode.PIXEL else PixelShellMode.CLASSIC
        private set

    fun setPixelOfficeEnabled(enabled: Boolean): PixelShellMode {
        mode = if (enabled) PixelShellMode.PIXEL else PixelShellMode.CLASSIC
        return mode
    }
}

/** 图集里一幅图像（瓦片 / 家具 / 图标 / 部件）在 atlas.bin 里的矩形：x / y 为左上角，w / h 为像素尺寸。 */
data class PixelFrameRect(val x: Int, val y: Int, val w: Int, val h: Int)

/**
 * 帧清单的画面层摘要（frames.json 的 canvas、palette 与 images）：app 用它把 atlas.bin 的调色板下标位图解成 ImageBitmap
 * 并按矩形画瓦片与家具。姿态帧、布局槽位、外观派生、状态图标与环境生物一律走核心图集 [Atlas]（PixelAtlas.kt），
 * 这里不再保留第二套取帧与部件解析。
 */
class PixelFramesManifest(
    val width: Int,
    val height: Int,
    /** 调色板下标 → ARGB（alpha 在最高字节）。 */
    val paletteArgb: IntArray,
    /** images 的 id → 在 atlas.bin 里的矩形。 */
    val frames: Map<String, PixelFrameRect>
) {
    companion object {
        private fun intOf(v: Json.Value?): Int? = (v as? Json.Value.NumberValue)?.raw?.toDoubleOrNull()?.toInt()

        /** 解析 frames.json：缺 canvas 直接拒绝（没有画布尺寸就无法解位图）；palette 与 images 缺键或个别条目残缺按缺失处理。 */
        fun parse(jsonText: String): PixelFramesManifest {
            val root = Json.parse(jsonText) as? Json.Value.Object
                ?: throw IllegalArgumentException("frames.json 必须是 JSON 对象")
            val canvas = root.members["canvas"] as? Json.Value.Object
                ?: throw IllegalArgumentException("frames.json 缺少 canvas")
            val width = intOf(canvas.members["width"])
                ?: throw IllegalArgumentException("frames.json 缺少 canvas.width")
            val height = intOf(canvas.members["height"])
                ?: throw IllegalArgumentException("frames.json 缺少 canvas.height")
            val paletteArr = (root.members["palette"] as? Json.Value.Array)?.items ?: emptyList()
            val maxIdx = paletteArr.mapNotNull {
                intOf((it as? Json.Value.Object)?.members?.get("index"))
            }.maxOrNull() ?: 0
            val argb = IntArray(maxIdx + 1)
            for (item in paletteArr) {
                val obj = item as? Json.Value.Object ?: continue
                val idx = intOf(obj.members["index"]) ?: continue
                val rgba = (obj.members["rgba"] as? Json.Value.Array)?.items ?: continue
                if (idx in argb.indices && rgba.size >= 4) {
                    val r = (intOf(rgba[0]) ?: 0) and 0xFF
                    val g = (intOf(rgba[1]) ?: 0) and 0xFF
                    val b = (intOf(rgba[2]) ?: 0) and 0xFF
                    val a = (intOf(rgba[3]) ?: 255) and 0xFF
                    argb[idx] = (a shl 24) or (r shl 16) or (g shl 8) or b
                }
            }
            val framesMap = LinkedHashMap<String, PixelFrameRect>()
            val imagesObj = root.members["images"] as? Json.Value.Object
            if (imagesObj != null) {
                for ((name, raw) in imagesObj.members) {
                    val f = raw as? Json.Value.Object ?: continue
                    val x = intOf(f.members["x"]) ?: continue
                    val y = intOf(f.members["y"]) ?: continue
                    val w = intOf(f.members["width"]) ?: intOf(f.members["w"]) ?: continue
                    val h = intOf(f.members["height"]) ?: intOf(f.members["h"]) ?: continue
                    framesMap[name] = PixelFrameRect(x, y, w, h)
                }
            }
            return PixelFramesManifest(width, height, argb, framesMap)
        }
    }
}
