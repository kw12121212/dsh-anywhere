package work.keepwriting.core

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * 房间内名字标签与说话气泡的几何（移植 Electron scene-bubbles.ts）：纯逻辑，零 android.* 依赖。
 * 按镜头帧、视口、房间布局与房间内小人算出叠在画布上方的名字标签与气泡的视口像素锚点、放置侧与最大宽度，
 * 以及气泡文本的优先级解析；元素的渲染、文案取值与每帧定位留在 app 层。不读写存储或日志。
 */

/** 叠层元素类别：每个房间内小人一个名字标签，speaking 为真的再加一个气泡。 */
enum class PixelBubbleKind(val key: String) { NAME_TAG("name-tag"), BUBBLE("bubble") }

/** 气泡放置侧：状态图标上方，或空间不足时贴头部一侧。 */
enum class PixelBubblePlacement(val key: String) { ABOVE("above"), RIGHT("right"), LEFT("left") }

/** 气泡文本来源（按优先级），NONE 为空白气泡底板。 */
enum class PixelBubbleTextSource(val key: String) { ROOM_SAID("room-said"), BOT_SAID("bot-said"), PREVIEW("preview"), NONE("none") }

/** 两级导航：只有 room 级输出叠层；总览返回空集。 */
enum class PixelViewLevel { OVERVIEW, ROOM }

/** 相对画布左上角的视口像素锚点。 */
data class PixelAnchor(val left: Double, val top: Double)

/** 视口：画布的像素尺寸与像素比（镜头的物理倍数除以它得到视口倍数）。 */
data class PixelView(val cssW: Double, val cssH: Double, val dpr: Double = 1.0)

/** 角色帧尺寸（源像素）；缺省 32×48。 */
data class PixelFrameSize(val width: Int = 32, val height: Int = 48) {
    companion object {
        val DEFAULT = PixelFrameSize(32, 48)
    }
}

/** 小人的最小形状：叠层与热区共用（id、楼层、当前格、是否在走、目标格、是否在说话）。 */
data class PixelSprite(
    val id: String,
    val floorId: String,
    val cell: PixelGridPoint?,
    val moving: Boolean = false,
    val targetCell: PixelGridPoint? = null,
    val speaking: Boolean = false
)

/** 世界源像素坐标。 */
data class PixelWorldPoint(val x: Int, val y: Int)

/**
 * 小人帧（32×48）里不透明身体所占的矩形（帧内源像素，半开区间）：小人热区与悬停高亮框共用。
 * 横向宽 16 源像素、对齐座位列宽；纵向避开头顶与脚底的全透明行。
 */
data class PixelSpriteBody(val x: Int, val y: Int, val width: Int, val height: Int)

val PIXEL_SPRITE_BODY = PixelSpriteBody(x = 8, y = 5, width = 16, height = 38)

/** 小人帧在世界源像素坐标里的落点，与小人层同一规则；叠层与热区共用。 */
object PixelSpriteGeometry {
    /** 静止小人的帧左上角：横向对齐格中心（32 宽的帧比一格向左伸出 8），纵向脚底落在格底边。 */
    fun worldOrigin(cellX: Int, cellY: Int, frame: PixelFrameSize = PixelFrameSize.DEFAULT): PixelWorldPoint = PixelWorldPoint(
        x = cellX * PIXEL_CAMERA_CELL_PX + ((PIXEL_CAMERA_CELL_PX - frame.width) / 2),
        y = (cellY + 1) * PIXEL_CAMERA_CELL_PX - frame.height
    )

    /**
     * 小人帧在世界源像素坐标（未缩放、不含镜头偏移）里的左上角：
     * 静态态下走动中的小人直接取目标格，否则按节拍进度在上一格与当前格之间插值（上一拍里找不到同一个小时不插值）。
     * 不在当前楼层或没有格时为 null。
     */
    fun worldOrigin(
        who: PixelSprite,
        previous: List<PixelSprite>?,
        staticFrames: Boolean,
        progress: Float,
        frame: PixelFrameSize = PixelFrameSize.DEFAULT
    ): PixelWorldPoint? {
        val cell = who.cell ?: return null
        if (!who.moving) return worldOrigin(cell.x, cell.y, frame)
        if (staticFrames) {
            val at = who.targetCell ?: cell
            return worldOrigin(at.x, at.y, frame)
        }
        val base = worldOrigin(cell.x, cell.y, frame)
        val prev = previous?.find { it.id == who.id }
        val offset = PixelAnimation.stepOffset(prev?.floorId, prev?.cell, who.floorId, cell, progress, PIXEL_CAMERA_CELL_PX)
        return PixelWorldPoint(x = base.x + offset.x, y = base.y + offset.y)
    }
}

/** 房间发言条目（团队数据里当前房间条目的 speaking / said）。 */
data class PixelRoomSpeech(val botId: String, val speaking: Boolean, val said: String?)

/** 气泡文本候选：当前房间的发言条目、各 Bot 的工作发言与各 Bot 的预览文本；缺失或空白按缺失。 */
data class PixelBubbleTexts(
    val roomSpeech: List<PixelRoomSpeech> = emptyList(),
    val botSaid: Map<String, String> = emptyMap(),
    val previews: Map<String, String> = emptyMap()
)

data class PixelSceneBubble(
    val kind: PixelBubbleKind,
    val botId: String,
    /** 名册名字，缺失时为通用名称；绝不回退原始 id。 */
    val name: String,
    /** 气泡文本（已 trim）；名字标签与空白底板为空字符串。 */
    val text: String,
    val textSource: PixelBubbleTextSource,
    /** 只有气泡有放置侧；名字标签为 null。 */
    val placement: PixelBubblePlacement?,
    val anchor: PixelAnchor,
    val maxWidth: Double
)

/** 放定后的气泡：放置侧、锚点与最大宽度。 */
data class PixelPlacedBubble(
    val placement: PixelBubblePlacement,
    val anchor: PixelAnchor,
    val maxWidth: Double
)

data class PixelBubbleInput(
    /** 两级导航：只有 room 级输出叠层。 */
    val level: PixelViewLevel,
    /** 房间 id；总览、Bot 私聊或不在布局里的 id 都不输出。 */
    val roomId: String?,
    val layout: PixelFloorLayout?,
    val sprites: List<PixelSprite>,
    val camera: PixelCameraFrame,
    val view: PixelView,
    /** 名册名字（botId → name）；缺失或空白用 fallbackName。 */
    val names: Map<String, String> = emptyMap(),
    val texts: PixelBubbleTexts = PixelBubbleTexts(),
    /** 上一拍的小人：走动中的小人跟随小人层的落点（与热区同一口径）。 */
    val previous: List<PixelSprite>? = null,
    val staticFrames: Boolean = false,
    val stepProgress: Float = 1f,
    val frame: PixelFrameSize = PixelFrameSize.DEFAULT,
    /** 名册缺名时的通用名称。 */
    val fallbackName: String = ""
)

/** 按码点比较两个字符串（与 Electron 的 codepointCompare 同序），叠层与热区的稳定排序共用。 */
internal fun pixelCodepointCompare(a: String, b: String): Int {
    var i = 0
    var j = 0
    while (i < a.length && j < b.length) {
        val ca = a.codePointAt(i)
        val cb = b.codePointAt(j)
        if (ca != cb) return ca.compareTo(cb)
        i += Character.charCount(ca)
        j += Character.charCount(cb)
    }
    return (a.length - i) - (b.length - j)
}

object PixelBubbles {
    /** 状态图标：画在小人帧上方的 16×16 源像素图标，横向居中。 */
    const val STATUS_ICON_PX = 16
    /** 气泡底边与状态图标顶之间留的间隙（源像素）。 */
    const val ICON_GAP_SRC = 2
    /** 气泡固定高度与纵向跳动的幅度（视口像素，与 pixel.css 一致）。 */
    const val BUBBLE_HEIGHT_CSS = 24.0
    const val BUBBLE_BOUNCE_CSS = 2.0
    const val NAME_TAG_MAX_WIDTH = 96.0
    const val BUBBLE_MAX_WIDTH = 160.0
    const val OVERLAY_MIN_WIDTH = 24.0
    /** 名字标签盒高：above 气泡避让其他小人的名字标签盒时用。 */
    const val NAME_TAG_HEIGHT_CSS = 16.0
    /** 叠层离视口边缘的边距。 */
    const val VIEW_MARGIN_CSS = 2.0
    /** 气泡锚点到视口顶的最小距离：固定高 24 + 顶边边距 2；小于它说明上方放不下。 */
    val ABOVE_MIN_TOP_CSS: Double = BUBBLE_HEIGHT_CSS + VIEW_MARGIN_CSS

    /** 贴头部一侧：气泡紧邻状态图标横向留的间隙（源像素）、锚点取头部（状态图标）的纵向中点。 */
    private const val SIDE_GAP_SRC = 2
    private const val SIDE_HEAD_OFFSET_SRC = 8
    /** 防遮挡留的间隙：above 气泡与同排邻座、与被避让的名字标签盒之间。 */
    private const val NEIGHBOR_GAP_CSS = 2.0
    /** 同排判定：其他房间内小人的精灵世界原点 y 与当前相差小于该值（源像素）。 */
    private const val SAME_ROW_EPS_SRC = 0.5
    /** 贴头部一侧时锚点的钳制范围：半高 12 + 跳动 2。 */
    private val SIDE_HALF_CSS = BUBBLE_HEIGHT_CSS / 2 + BUBBLE_BOUNCE_CSS

    /** 叠层元素的稳定标识：类别加 Bot id。 */
    fun bubbleKey(kind: PixelBubbleKind, botId: String): String = "${kind.key}:$botId"

    fun bubbleKey(overlay: PixelSceneBubble): String = bubbleKey(overlay.kind, overlay.botId)

    /**
     * 叠层集合的内容签名（与 Electron 的 JSON.stringify 同形）：只在内容（类别、Bot、名字、文本与来源）变化时才不同，
     * 锚点与宽度变化（镜头平移缩放、走动）不影响它。
     */
    fun signature(overlays: List<PixelSceneBubble>): String =
        overlays.joinToString(prefix = "[", postfix = "]", separator = ",") { o ->
            listOf(o.kind.key, o.botId, o.name, o.text, o.textSource.key)
                .joinToString(prefix = "[", postfix = "]", separator = ",", transform = ::jsonString)
        }

    private fun jsonString(value: String): String {
        val sb = StringBuilder("\"")
        for (ch in value) {
            when {
                ch == '"' -> sb.append("\\\"")
                ch == '\\' -> sb.append("\\\\")
                ch == '\n' -> sb.append("\\n")
                ch == '\r' -> sb.append("\\r")
                ch == '\t' -> sb.append("\\t")
                ch < ' ' -> sb.append("\\u").append(String.format("%04x", ch.code))
                else -> sb.append(ch)
            }
        }
        return sb.append('"').toString()
    }

    private fun nonEmptyText(value: String?): String? = value?.trim()?.takeIf { it.isNotEmpty() }

    /** 气泡文本的优先级：当前房间该 Bot 且 speaking 成立的条目 said → Bot 的工作发言 said → 预览 preview → 空白底板。 */
    fun resolveBubbleText(botId: String, texts: PixelBubbleTexts): Pair<String, PixelBubbleTextSource> {
        for (entry in texts.roomSpeech) {
            if (entry.botId != botId || !entry.speaking) continue
            val said = nonEmptyText(entry.said)
            if (said != null) return said to PixelBubbleTextSource.ROOM_SAID
        }
        nonEmptyText(texts.botSaid[botId])?.let { return it to PixelBubbleTextSource.BOT_SAID }
        nonEmptyText(texts.previews[botId])?.let { return it to PixelBubbleTextSource.PREVIEW }
        return "" to PixelBubbleTextSource.NONE
    }

    /** 同排邻座：其他房间内小人的精灵中心线与世界原点 y（源像素）。 */
    data class Neighbor(val centerX: Double, val originY: Double)

    /**
     * 气泡的放置：默认状态图标上方；上方放不下（气泡框顶边越过视口顶边距）时贴头部一侧，取可用宽度较大的一侧（相同取右），
     * 锚点钳在视口内。防遮挡：above 的 maxWidth 另受同排邻座（原点 y 相差 < 0.5 源像素）的中心距限制（上限 = 中心距 − 2）；
     * above 气泡盒与其他小人的名字标签盒相交时锚点上移到最高相交标签顶上方 2，上移后越出视口顶边距时改走侧贴。
     */
    fun placeBubble(
        centerX: Double,
        originY: Double,
        camera: PixelCameraFrame,
        k: Double,
        view: PixelView,
        others: List<Neighbor>,
        tagAnchors: List<PixelAnchor>
    ): PixelPlacedBubble {
        fun fit(available: Double): Double = min(BUBBLE_MAX_WIDTH, max(OVERLAY_MIN_WIDTH, available))
        val lo = SIDE_HALF_CSS
        val hi = max(lo, view.cssH - SIDE_HALF_CSS)
        val headTop = (originY - SIDE_HEAD_OFFSET_SRC - camera.y) * k
        val top = min(hi, max(lo, headTop))
        val right = PixelAnchor(left = (centerX + STATUS_ICON_PX / 2 + SIDE_GAP_SRC - camera.x) * k, top = top)
        val left = PixelAnchor(left = (centerX - STATUS_ICON_PX / 2 - SIDE_GAP_SRC - camera.x) * k, top = top)
        val rightAvailable = view.cssW - VIEW_MARGIN_CSS - right.left
        val leftAvailable = left.left - VIEW_MARGIN_CSS
        val useRight = rightAvailable >= leftAvailable
        fun beside(): PixelPlacedBubble = PixelPlacedBubble(
            placement = if (useRight) PixelBubblePlacement.RIGHT else PixelBubblePlacement.LEFT,
            anchor = if (useRight) right else left,
            maxWidth = fit(if (useRight) rightAvailable else leftAvailable)
        )
        val aboveLeft = (centerX - camera.x) * k
        val aboveTop = (originY - STATUS_ICON_PX - ICON_GAP_SRC - camera.y) * k
        if (aboveTop < ABOVE_MIN_TOP_CSS) return beside()
        val viewAvailable = 2 * min(aboveLeft - VIEW_MARGIN_CSS, view.cssW - VIEW_MARGIN_CSS - aboveLeft)
        var cap = viewAvailable
        for (other in others) {
            if (abs(other.originY - originY) < SAME_ROW_EPS_SRC) {
                cap = min(cap, max(0.0, abs(other.centerX - centerX) * k - NEIGHBOR_GAP_CSS))
            }
        }
        val maxWidth = fit(cap)
        // 每让开一个标签，锚点至少上移 2，且不会再碰到同一个标签：最多让开 tagAnchors.size 次
        var anchorTop = aboveTop
        for (guard in 0..tagAnchors.size) {
            val hit = tagAnchors.filter { tag ->
                abs(tag.left - aboveLeft) < maxWidth / 2 + NAME_TAG_MAX_WIDTH / 2 &&
                    tag.top < anchorTop && tag.top + NAME_TAG_HEIGHT_CSS > anchorTop - BUBBLE_HEIGHT_CSS
            }
            if (hit.isEmpty()) break
            anchorTop = hit.minOf { it.top } - NEIGHBOR_GAP_CSS
        }
        if (anchorTop - BUBBLE_HEIGHT_CSS < VIEW_MARGIN_CSS) return beside()
        return PixelPlacedBubble(
            placement = PixelBubblePlacement.ABOVE,
            anchor = PixelAnchor(left = aboveLeft, top = anchorTop),
            maxWidth = maxWidth
        )
    }

    /**
     * 算出房间内部当前画面上的名字标签与说话气泡。
     * 只有 level 为 room 且 roomId 命中布局里的房间时生效（总览、私聊、无布局均为空）；
     * 选入 cell 落在该房间 interior 内的小人，按 botId 码点序排列，同一 Bot 的名字标签在气泡之前。
     * 坐标换算与热区一致：left = (worldX − camera.x) × scale / dpr。不修改输入。
     */
    fun compute(input: PixelBubbleInput): List<PixelSceneBubble> {
        val layout = input.layout
        val roomId = input.roomId
        if (layout == null || input.level != PixelViewLevel.ROOM || roomId == null) return emptyList()
        val room = layout.rooms.find { it.roomId == roomId } ?: return emptyList()
        val interior = room.interior
        val frame = input.frame
        val k = input.camera.scale / (if (input.view.dpr > 0) input.view.dpr else 1.0)
        data class Seated(
            val sprite: PixelSprite,
            val name: String,
            val centerX: Double,
            val originY: Double,
            val tag: PixelSceneBubble
        )
        val seated = ArrayList<Seated>()
        for (sprite in input.sprites) {
            val cell = sprite.cell
            if (sprite.floorId != layout.floorId || cell == null) continue
            if (cell.x < interior.x || cell.x >= interior.x + interior.width || cell.y < interior.y || cell.y >= interior.y + interior.height) continue
            val origin = PixelSpriteGeometry.worldOrigin(sprite, input.previous, input.staticFrames, input.stepProgress, frame) ?: continue
            val name = nonEmptyText(input.names[sprite.id]) ?: input.fallbackName
            val centerX = origin.x + frame.width / 2.0
            seated.add(
                Seated(
                    sprite = sprite,
                    name = name,
                    centerX = centerX,
                    originY = origin.y.toDouble(),
                    tag = PixelSceneBubble(
                        kind = PixelBubbleKind.NAME_TAG,
                        botId = sprite.id,
                        name = name,
                        text = "",
                        textSource = PixelBubbleTextSource.NONE,
                        placement = null,
                        anchor = PixelAnchor(left = (centerX - input.camera.x) * k, top = (origin.y + frame.height - input.camera.y) * k),
                        maxWidth = NAME_TAG_MAX_WIDTH
                    )
                )
            )
        }
        val out = ArrayList<PixelSceneBubble>()
        // 先定下房间里每个人的名字标签，再放气泡：气泡要让开的是其他小人的名字标签盒与同排邻座
        for (seat in seated) {
            out.add(seat.tag)
            if (!seat.sprite.speaking) continue
            val (text, source) = resolveBubbleText(seat.sprite.id, input.texts)
            val others = seated.filter { it.sprite.id != seat.sprite.id }
            val placed = placeBubble(
                centerX = seat.centerX,
                originY = seat.originY,
                camera = input.camera,
                k = k,
                view = input.view,
                others = others.map { Neighbor(centerX = it.centerX, originY = it.originY) },
                tagAnchors = others.map { it.tag.anchor }
            )
            out.add(
                PixelSceneBubble(
                    kind = PixelBubbleKind.BUBBLE,
                    botId = seat.sprite.id,
                    name = seat.name,
                    text = text,
                    textSource = source,
                    placement = placed.placement,
                    anchor = placed.anchor,
                    maxWidth = placed.maxWidth
                )
            )
        }
        return out.sortedWith(
            Comparator { a, b ->
                val byId = pixelCodepointCompare(a.botId, b.botId)
                when {
                    byId != 0 -> byId
                    a.kind == b.kind -> 0
                    a.kind == PixelBubbleKind.NAME_TAG -> -1
                    else -> 1
                }
            }
        )
    }
}
