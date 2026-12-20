package work.keepwriting.core

import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

/**
 * 房间视图场景可点热区几何（移植 Electron scene-hit-targets.ts 的建筑内部分支）：纯逻辑，零 android.* 依赖。
 * 按镜头帧与视口算出叠在画布上方的透明热区矩形（视口像素）并给出空间顺序；按钮的渲染、事件协调与文案留在 app 层。
 * 触屏专有：每个热区按调用方传入的最小触控边长（如 48dp 换算的像素）向外扩并钳制在视口内。
 */

/** 热区类别：房间内的小人与四类对象。 */
enum class PixelHitKind(val key: String) {
    BOT("bot"),
    WHITEBOARD("whiteboard"),
    STICKY_WALL("sticky-wall"),
    GOAL_BAR("goal-bar"),
    MEMBER_NAMEPLATE("member-nameplate")
}

/** 房间对象面板的页签。 */
enum class PixelRoomObjectTab { BOARD, TODOS, GOAL, MEMBERS }

enum class PixelHitActionType { OPEN_BOT, ROOM_OBJECT }

/** 激活热区要做的动作：打开某个 Bot（聊天），或打开房间对象面板的某个页签。 */
data class PixelHitAction(
    val type: PixelHitActionType,
    val botId: String? = null,
    val tab: PixelRoomObjectTab? = null
)

/** 相对画布左上角的视口像素矩形。 */
data class PixelCssRect(val x: Double, val y: Double, val width: Double, val height: Double)

data class PixelHitTarget(
    val kind: PixelHitKind,
    /** Bot id，或对象类别的固定 id（白板、便签墙、目标条、成员名牌各只有一个）。 */
    val id: String,
    val rect: PixelCssRect,
    val action: PixelHitAction
)

data class PixelHitInput(
    /** 房间视图的房间；总览、私聊等不是房间视图时传 null（Android 楼层视图点房间由镜头手势处理，不在此出热区）。 */
    val room: PixelRoomBox?,
    val floorId: String,
    val sprites: List<PixelSprite>,
    val camera: PixelCameraFrame,
    val view: PixelView,
    /** 上一拍的小人：走动中的小人热区跟随小人层的落点。 */
    val previous: List<PixelSprite>? = null,
    val staticFrames: Boolean = false,
    val stepProgress: Float = 1f,
    val frame: PixelFrameSize = PixelFrameSize.DEFAULT
)

object PixelHitTargets {
    /** 拖拽阈值（像素）：按下后位移超过它才算拖拽，否则视为短按（约 5 像素）。 */
    const val DRAG_THRESHOLD_PX = 5.0

    /** 按下点与当前点的位移是否超过拖拽阈值。 */
    fun isDragPast(startX: Double, startY: Double, x: Double, y: Double, threshold: Double = DRAG_THRESHOLD_PX): Boolean =
        hypot(x - startX, y - startY) > threshold

    /** 热区的稳定标识：类别加 id（同一类别内 id 唯一）。 */
    fun hitTargetKey(kind: PixelHitKind, id: String): String = "${kind.key}:$id"

    fun hitTargetKey(target: PixelHitTarget): String = hitTargetKey(target.kind, target.id)

    /** 热区集合的紧凑签名：只有集合变化时才不同，镜头平移缩放只改位置。 */
    fun signature(targets: List<PixelHitTarget>): String = targets.joinToString("|") { hitTargetKey(it) }

    /**
     * 房间内部的四类对象热区（世界源像素）：白板在内部左上、便签墙在内部右上、目标条在门同列的内部顶行（与家具层同一位置），
     * 成员名牌在内部底行中央（等价固定展示位）。
     */
    fun roomObjects(room: PixelRoomBox): List<PixelHitTarget> {
        val interior = room.interior
        val centre = interior.x + ((interior.width - 1) / 2)
        fun cell(x: Int, y: Int) = PixelCssRect(
            x = (x * PIXEL_CAMERA_CELL_PX).toDouble(),
            y = (y * PIXEL_CAMERA_CELL_PX).toDouble(),
            width = PIXEL_CAMERA_CELL_PX.toDouble(),
            height = PIXEL_CAMERA_CELL_PX.toDouble()
        )
        fun objectTarget(kind: PixelHitKind, x: Int, y: Int, tab: PixelRoomObjectTab) =
            PixelHitTarget(kind, kind.key, cell(x, y), PixelHitAction(PixelHitActionType.ROOM_OBJECT, tab = tab))
        return listOf(
            objectTarget(PixelHitKind.WHITEBOARD, interior.x, interior.y, PixelRoomObjectTab.BOARD),
            objectTarget(PixelHitKind.STICKY_WALL, interior.x + interior.width - 1, interior.y, PixelRoomObjectTab.TODOS),
            objectTarget(PixelHitKind.GOAL_BAR, room.door.x, interior.y, PixelRoomObjectTab.GOAL),
            objectTarget(PixelHitKind.MEMBER_NAMEPLATE, centre, interior.y + interior.height - 1, PixelRoomObjectTab.MEMBERS)
        )
    }

    /** 小人身体框在世界源像素里的矩形：帧左上角加身体偏移，走动中跟随小人层的落点规则。 */
    fun bodyWorldRect(who: PixelSprite, input: PixelHitInput): PixelCssRect? {
        val origin = PixelSpriteGeometry.worldOrigin(who, input.previous, input.staticFrames, input.stepProgress, input.frame) ?: return null
        return PixelCssRect(
            x = (origin.x + PIXEL_SPRITE_BODY.x).toDouble(),
            y = (origin.y + PIXEL_SPRITE_BODY.y).toDouble(),
            width = PIXEL_SPRITE_BODY.width.toDouble(),
            height = PIXEL_SPRITE_BODY.height.toDouble()
        )
    }

    /**
     * 算出房间视图当前画面上的全部热区，按空间顺序（y 升序、x 升序、id 码点序）排列：
     * 房间包围盒内的每个小人各一个身体框热区，外加白板、便签墙、目标条、成员名牌四个对象热区；不是房间视图时为空。
     * 坐标换算：left = (worldX − camera.x) × scale / dpr，宽高 = 世界尺寸 × scale / dpr；
     * 与视口没有交集的目标不生成，跨视口边界的裁剪到视口；最后按最小触控边长 minTouchPx 向外扩并钳在视口内。
     */
    fun compute(input: PixelHitInput, minTouchPx: Double = 0.0): List<PixelHitTarget> {
        val room = input.room ?: return emptyList()
        val raw = ArrayList<PixelHitTarget>()
        for (who in input.sprites) {
            val cell = who.cell
            if (who.floorId != input.floorId || cell == null) continue
            if (cell.x < room.x || cell.x >= room.x + room.width || cell.y < room.y || cell.y >= room.y + room.height) continue
            val rect = bodyWorldRect(who, input) ?: continue
            raw.add(PixelHitTarget(PixelHitKind.BOT, who.id, rect, PixelHitAction(PixelHitActionType.OPEN_BOT, botId = who.id)))
        }
        raw.addAll(roomObjects(room))
        return clipExpandSort(raw, input.camera, input.view, minTouchPx)
    }

    /**
     * 按最小触控边长向外扩（居中）并钳制在视口内；视口本身比最小边长还小时贴满视口。
     * minTouchPx 不大于原边长时只做钳制。
     */
    fun expandToTouch(rect: PixelCssRect, minPx: Double, view: PixelView): PixelCssRect {
        var w = max(rect.width, minPx)
        var h = max(rect.height, minPx)
        var x = rect.x - (w - rect.width) / 2
        var y = rect.y - (h - rect.height) / 2
        if (w > view.cssW) {
            w = view.cssW
            x = 0.0
        } else {
            x = min(max(0.0, x), view.cssW - w)
        }
        if (h > view.cssH) {
            h = view.cssH
            y = 0.0
        } else {
            y = min(max(0.0, y), view.cssH - h)
        }
        return PixelCssRect(x = x, y = y, width = w, height = h)
    }

    /** 把世界源像素矩形换算成视口像素并裁剪到视口，不足 1 像素的丢弃；外扩到最小触控边长后按 y 升序、x 升序、id 码点序排列。 */
    private fun clipExpandSort(raw: List<PixelHitTarget>, camera: PixelCameraFrame, view: PixelView, minTouchPx: Double): List<PixelHitTarget> {
        val k = camera.scale / (if (view.dpr > 0) view.dpr else 1.0)
        val out = ArrayList<PixelHitTarget>()
        for (target in raw) {
            val x = (target.rect.x - camera.x) * k
            val y = (target.rect.y - camera.y) * k
            val x0 = max(0.0, x)
            val y0 = max(0.0, y)
            val x1 = min(view.cssW, x + target.rect.width * k)
            val y1 = min(view.cssH, y + target.rect.height * k)
            // 裁剪后不足 1 像素的热区点不中，也不留脱离画面的不可见热区
            if (x1 - x0 < 1 || y1 - y0 < 1) continue
            val clipped = PixelCssRect(x = x0, y = y0, width = x1 - x0, height = y1 - y0)
            out.add(target.copy(rect = expandToTouch(clipped, minTouchPx, view)))
        }
        return out.sortedWith(
            Comparator { a, b ->
                val byY = a.rect.y.compareTo(b.rect.y)
                if (byY != 0) return@Comparator byY
                val byX = a.rect.x.compareTo(b.rect.x)
                if (byX != 0) return@Comparator byX
                pixelCodepointCompare(hitTargetKey(a), hitTargetKey(b))
            }
        )
    }
}
