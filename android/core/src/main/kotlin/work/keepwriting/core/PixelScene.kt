package work.keepwriting.core

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.PriorityQueue
import kotlin.math.abs

/**
 * Android 像素办公室纯 JVM 核心逻辑（零 android.*、零 javax.imageio 依赖）：
 * - 确定性网格 A* 寻路（上右下左展开、f -> h -> insertionOrder 平局打破、严格更小 g 才更新父节点）
 * - 调色板索引原始位图 atlas.bin 解析（不解码 PNG）
 * - 三级导航状态机（Overview -> Floor -> Room）与返回键逐级回退
 */
object PixelSceneTokens {
    const val TILE_PX = 16
    const val MIN_TOUCH_TARGET_DP = 48
}

data class PixelGridPoint(val x: Int, val y: Int)

object PixelPathfinder {
    private val DIRS = arrayOf(
        PixelGridPoint(0, -1), // 上
        PixelGridPoint(1, 0),  // 右
        PixelGridPoint(0, 1),  // 下
        PixelGridPoint(-1, 0)  // 左
    )

    private data class Node(
        val p: PixelGridPoint,
        val g: Int,
        val h: Int,
        val seq: Int
    ) : Comparable<Node> {
        val f: Int get() = g + h
        override fun compareTo(other: Node): Int {
            if (f != other.f) return f.compareTo(other.f)
            if (h != other.h) return h.compareTo(other.h)
            return seq.compareTo(other.seq)
        }
    }

    fun findPath(
        width: Int,
        height: Int,
        start: PixelGridPoint,
        goal: PixelGridPoint,
        isWalkable: (Int, Int) -> Boolean
    ): List<PixelGridPoint>? {
        if (start == goal) return listOf(start)
        if (!inBounds(start.x, start.y, width, height) || !inBounds(goal.x, goal.y, width, height)) {
            return null
        }
        val open = PriorityQueue<Node>()
        val bestG = HashMap<PixelGridPoint, Int>()
        val parent = HashMap<PixelGridPoint, PixelGridPoint>()
        val closed = HashSet<PixelGridPoint>()
        var seq = 0

        fun h(p: PixelGridPoint): Int = abs(p.x - goal.x) + abs(p.y - goal.y)

        bestG[start] = 0
        open.add(Node(start, 0, h(start), seq++))

        while (open.isNotEmpty()) {
            val cur = open.poll()
            if (!closed.add(cur.p)) continue
            if (cur.p == goal) {
                val path = ArrayList<PixelGridPoint>()
                var k: PixelGridPoint? = goal
                while (k != null) {
                    path.add(k)
                    k = parent[k]
                }
                path.reverse()
                return path
            }
            for (d in DIRS) {
                val nx = cur.p.x + d.x
                val ny = cur.p.y + d.y
                if (!inBounds(nx, ny, width, height) || !isWalkable(nx, ny)) continue
                val np = PixelGridPoint(nx, ny)
                if (np in closed) continue
                val ng = cur.g + 1
                val prev = bestG[np]
                if (prev == null || ng < prev) {
                    bestG[np] = ng
                    parent[np] = cur.p
                    open.add(Node(np, ng, h(np), seq++))
                }
            }
        }
        return null
    }

    private fun inBounds(x: Int, y: Int, w: Int, h: Int): Boolean =
        x in 0 until w && y in 0 until h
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

data class PixelFrameRect(val x: Int, val y: Int, val w: Int, val h: Int)

data class PixelCharacterSlot(
    val slot: String,
    val partTemplate: String,
    val dx: Int,
    val dy: Int,
    val requiredOutfit: String? = null,
    val requiresProp: Boolean = false
)

data class PixelFramesManifest(
    val width: Int,
    val height: Int,
    val paletteArgb: IntArray,
    val frames: Map<String, PixelFrameRect>,
    val characterFrameWidth: Int = 32,
    val characterFrameHeight: Int = 48,
    val characterAnchorX: Int = 16,
    val characterAnchorY: Int = 47,
    val characterDownSlots: List<PixelCharacterSlot> = emptyList()
) {
    fun resolveCharacterParts(
        dir: String = "down",
        body: String = "narrow",
        hair: String = "a",
        outfit: String = "default"
    ): List<Triple<String, Int, Int>> {
        val out = ArrayList<Triple<String, Int, Int>>()
        for (s in characterDownSlots) {
            if (s.requiresProp) continue
            if (s.requiredOutfit != null && s.requiredOutfit != outfit) continue
            val key = s.partTemplate
                .replace("{dir}", dir)
                .replace("{body}", body)
                .replace("{hair}", hair)
            out.add(Triple(key, s.dx, s.dy))
        }
        return out
    }

    companion object {
        private fun intOf(v: Json.Value?): Int? = (v as? Json.Value.NumberValue)?.raw?.toDoubleOrNull()?.toInt()
        private fun strOf(v: Json.Value?): String? = (v as? Json.Value.StringValue)?.value
        private fun boolOf(v: Json.Value?): Boolean = (v as? Json.Value.BoolValue)?.value == true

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
            val framesObj = root.members["frames"] as? Json.Value.Object
            if (framesObj != null) {
                for ((name, raw) in framesObj.members) {
                    val f = raw as? Json.Value.Object ?: continue
                    val x = intOf(f.members["x"]) ?: continue
                    val y = intOf(f.members["y"]) ?: continue
                    val w = intOf(f.members["w"]) ?: intOf(f.members["width"]) ?: continue
                    val h = intOf(f.members["h"]) ?: intOf(f.members["height"]) ?: continue
                    framesMap[name] = PixelFrameRect(x, y, w, h)
                }
            }
            val charObj = root.members["character"] as? Json.Value.Object
            val charFrame = charObj?.members?.get("frame") as? Json.Value.Object
            val charW = intOf(charFrame?.members?.get("width")) ?: 32
            val charH = intOf(charFrame?.members?.get("height")) ?: 48
            val charAnchor = charFrame?.members?.get("anchor") as? Json.Value.Object
            val anchorX = intOf(charAnchor?.members?.get("x")) ?: 16
            val anchorY = intOf(charAnchor?.members?.get("y")) ?: 47
            val layoutsObj = charObj?.members?.get("layouts") as? Json.Value.Object
            val downArr = (layoutsObj?.members?.get("down") as? Json.Value.Array)?.items ?: emptyList()
            val downSlots = downArr.mapNotNull { item ->
                val obj = item as? Json.Value.Object ?: return@mapNotNull null
                val slot = strOf(obj.members["slot"]) ?: return@mapNotNull null
                val part = strOf(obj.members["part"]) ?: return@mapNotNull null
                val dx = intOf(obj.members["dx"]) ?: 0
                val dy = intOf(obj.members["dy"]) ?: 0
                val req = obj.members["requires"] as? Json.Value.Object
                val reqOutfit = strOf(req?.members?.get("outfit"))
                val reqProp = boolOf(req?.members?.get("prop"))
                PixelCharacterSlot(slot, part, dx, dy, reqOutfit, reqProp)
            }
            return PixelFramesManifest(width, height, argb, framesMap, charW, charH, anchorX, anchorY, downSlots)
        }
    }
}
