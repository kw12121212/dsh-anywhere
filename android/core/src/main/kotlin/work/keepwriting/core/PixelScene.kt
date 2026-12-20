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

data class PixelFrameRect(val x: Int, val y: Int, val w: Int, val h: Int)

data class PixelCharacterSlot(
    val slot: String,
    val partTemplate: String,
    val dx: Int,
    val dy: Int,
    val requiredOutfit: String? = null,
    val requiresProp: Boolean = false
)

/** 姿态帧里某槽位相对布局位置的位移（帧清单 character.frames[].deltas）。 */
data class PixelFrameDelta(val dx: Int, val dy: Int)

/**
 * 姿态帧（帧清单 character.frames[]）：动作、朝向、所用布局、清单登记的水平镜像标记（朝右的帧登记为 left 布局加 flip）、
 * 整体起伏 bob 与各槽位的位移，以及解析部件用的布局朝向。
 * flip 与 deltas 只保留清单登记值供查表，渲染不读（绘制只取布局槽位 + bob、按 resolvedDir 取部件，与 Electron drawSprite 一致）。
 */
data class PixelCharacterFrame(
    val id: String,
    val anim: String,
    val dir: String,
    val index: Int,
    val layout: String,
    val flip: Boolean,
    val showProp: Boolean,
    val bob: Int,
    val deltas: Map<String, PixelFrameDelta>,
    val resolvedDir: String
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
    val characterDownSlots: List<PixelCharacterSlot> = emptyList(),
    /** character.layouts：三个朝向（down / up / left；清单里朝右的帧登记为 left 布局加 flip 标记）各自的槽位，缺键为空。 */
    val characterSlots: Map<String, List<PixelCharacterSlot>> = emptyMap(),
    /** character.frames：姿态帧清单（按登记顺序）。 */
    val characterFrames: List<PixelCharacterFrame> = emptyList(),
    /** character.derivation.stateAnims：状态 → 动作名。 */
    val stateAnims: Map<String, String> = emptyMap(),
    /** statusIcons：状态 → 头顶图标图像 id。 */
    val statusIcons: Map<String, String> = emptyMap()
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

    /** 某布局（朝向）登记的槽位；没有登记时为空（旧清单只有 down）。 */
    fun slotsFor(layout: String): List<PixelCharacterSlot> =
        characterSlots[layout] ?: if (layout == "down") characterDownSlots else emptyList()

    /**
     * 解析叠层槽位的部件图像 id：占位符 {dir} 取帧的朝向、{body} / {hair} / {outfit} 取外观；
     * 需要道具（外观没有道具）或服装不符的槽位不画，返回 null。
     */
    fun resolvePart(slot: PixelCharacterSlot, facing: String, body: String, hair: String, outfit: String): String? {
        if (slot.requiresProp) return null
        if (slot.requiredOutfit != null && slot.requiredOutfit != outfit) return null
        val part = slot.partTemplate
            .replace("{dir}", facing)
            .replace("{body}", body)
            .replace("{hair}", hair)
            .replace("{outfit}", outfit)
            .replace("{prop}", "")
        return if (part.isEmpty() || part.contains('{')) null else part
    }

    /**
     * 某动作在指定朝向可用的帧（按登记顺序）：先取 dir 恰为该朝向的帧，没有再退回 resolvedDir（布局朝向）等于该朝向的帧——
     * 朝左只取左帧、朝右只取镜像的右帧，同一朝向不混入镜像帧。
     */
    fun framesFor(anim: String, facing: String): List<PixelCharacterFrame> {
        val frames = characterFrames.filter { it.anim == anim }
        val exact = frames.filter { it.dir == facing }
        return if (exact.isNotEmpty()) exact else frames.filter { it.resolvedDir == facing }
    }

    /** 某动作在指定朝向登记的帧数；没登记该朝向为 0。 */
    fun frameCountOf(anim: String, facing: String): Int = framesFor(anim, facing).size

    /** 取某动作在指定朝向的首帧（登记顺序第一）：首帧形态不播放动画。 */
    fun firstFrame(anim: String, facing: String): PixelCharacterFrame? = framesFor(anim, facing).firstOrNull()

    /** 按动作、朝向与帧序号选帧（帧序号由 PixelAnimation.frameIndexFor 取模得到）。 */
    fun selectFrame(anim: String, facing: String, index: Int): PixelCharacterFrame? {
        val frames = framesFor(anim, facing)
        if (frames.isEmpty()) return null
        return frames[abs(index) % frames.size]
    }

    /** 状态对应的动作名（帧清单 stateAnims）；没登记的状态按待机。 */
    fun animFor(state: String): String = stateAnims[state] ?: "idle"

    /** 状态对应的头顶图标图像 id（帧清单 statusIcons）；没登记时按既有的 icon.<状态> 约定。 */
    fun statusIconKey(state: String): String = statusIcons[state] ?: "icon.$state"

    companion object {
        private fun intOf(v: Json.Value?): Int? = (v as? Json.Value.NumberValue)?.raw?.toDoubleOrNull()?.toInt()
        private fun strOf(v: Json.Value?): String? = (v as? Json.Value.StringValue)?.value
        private fun boolOf(v: Json.Value?): Boolean = (v as? Json.Value.BoolValue)?.value == true

        private fun parseSlot(item: Json.Value?): PixelCharacterSlot? {
            val obj = item as? Json.Value.Object ?: return null
            val slot = strOf(obj.members["slot"]) ?: return null
            val part = strOf(obj.members["part"]) ?: return null
            val req = obj.members["requires"] as? Json.Value.Object
            return PixelCharacterSlot(
                slot = slot,
                partTemplate = part,
                dx = intOf(obj.members["dx"]) ?: 0,
                dy = intOf(obj.members["dy"]) ?: 0,
                requiredOutfit = strOf(req?.members?.get("outfit")),
                requiresProp = boolOf(req?.members?.get("prop"))
            )
        }

        /** 姿态帧：id / anim / dir / layout 缺任一即跳过该帧（缺键降级不崩）。 */
        private fun parseCharacterFrame(item: Json.Value?): PixelCharacterFrame? {
            val obj = item as? Json.Value.Object ?: return null
            val id = strOf(obj.members["id"]) ?: return null
            val anim = strOf(obj.members["anim"]) ?: return null
            val dir = strOf(obj.members["dir"]) ?: return null
            val layout = strOf(obj.members["layout"]) ?: return null
            val deltas = LinkedHashMap<String, PixelFrameDelta>()
            ((obj.members["deltas"] as? Json.Value.Object)?.members ?: emptyMap()).forEach { (slot, raw) ->
                val d = raw as? Json.Value.Object ?: return@forEach
                deltas[slot] = PixelFrameDelta(dx = intOf(d.members["dx"]) ?: 0, dy = intOf(d.members["dy"]) ?: 0)
            }
            return PixelCharacterFrame(
                id = id,
                anim = anim,
                dir = dir,
                index = intOf(obj.members["index"]) ?: 0,
                layout = layout,
                flip = boolOf(obj.members["flip"]),
                showProp = boolOf(obj.members["showProp"]),
                bob = intOf(obj.members["bob"]) ?: 0,
                deltas = deltas,
                resolvedDir = strOf(obj.members["resolvedDir"]) ?: layout
            )
        }

        /** 字符串到字符串的对象（stateAnims / statusIcons 的 state → image 等表）。 */
        private fun stringMap(v: Json.Value?, valueKey: String? = null): Map<String, String> {
            val out = LinkedHashMap<String, String>()
            when (v) {
                is Json.Value.Object -> for ((k, raw) in v.members) strOf(raw)?.let { out[k] = it }
                is Json.Value.Array -> for (raw in v.items) {
                    val obj = raw as? Json.Value.Object ?: continue
                    val state = strOf(obj.members["state"]) ?: continue
                    val value = strOf(obj.members[valueKey ?: "image"]) ?: continue
                    out[state] = value
                }
                else -> {}
            }
            return out
        }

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
            // 全部朝向的布局都解析（down / up / left；清单里朝右的帧登记为 left 布局加 flip 标记），旧清单只有 down 时其余为空
            val slotsByLayout = LinkedHashMap<String, List<PixelCharacterSlot>>()
            layoutsObj?.members?.forEach { (dir, raw) ->
                val slots = (raw as? Json.Value.Array)?.items?.mapNotNull { parseSlot(it) } ?: return@forEach
                slotsByLayout[dir] = slots
            }
            val downSlots = slotsByLayout["down"] ?: emptyList()
            // 姿态帧清单与状态动画（缺键降级为空，不影响既有字段）
            val characterFrames = ((charObj?.members?.get("frames") as? Json.Value.Array)?.items ?: emptyList())
                .mapNotNull { parseCharacterFrame(it) }
            val derivationObj = charObj?.members?.get("derivation") as? Json.Value.Object
            val stateAnims = stringMap(derivationObj?.members?.get("stateAnims"))
            val statusIcons = stringMap(root.members["statusIcons"])
            return PixelFramesManifest(
                width, height, argb, framesMap, charW, charH, anchorX, anchorY, downSlots,
                slotsByLayout, characterFrames, stateAnims, statusIcons
            )
        }
    }
}
