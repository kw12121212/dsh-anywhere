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
