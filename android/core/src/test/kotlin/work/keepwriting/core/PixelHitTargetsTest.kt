package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/**
 * 房间视图热区几何（数值照 Electron scene-hit-targets.test.ts 的建筑内部用例）加触屏最小触控边长：
 * 坐标换算（平移、缩放、像素比）、小人身体框与四类对象热区及空间顺序、零水平重叠、视口裁剪、走动插值、拖拽阈值、外扩与钳制。
 */
class PixelHitTargetsTest {
    /** 标准双人房（simple-packing 的 session-room-a）：包围盒 (1,0) 7×8、内部 (2,1) 5×6、门 (4,7)、工位 (3,2) 与 (5,2)。 */
    private val roomA = PixelRoomBox(
        roomId = "room-a",
        x = 1,
        y = 0,
        width = 7,
        height = 8,
        interior = PixelRect(2, 1, 5, 6),
        door = PixelGridPoint(4, 7),
        seats = listOf(PixelSeat("bot-1", 3, 2), PixelSeat("bot-2", 5, 2))
    )
    private val roomB = PixelRoomBox(
        roomId = "room-b",
        x = 9,
        y = 0,
        width = 7,
        height = 8,
        interior = PixelRect(10, 1, 5, 6),
        door = PixelGridPoint(12, 7),
        seats = listOf(PixelSeat("bot-3", 11, 2))
    )

    private fun sprite(
        id: String,
        x: Int,
        y: Int,
        floorId: String = "sec-a",
        moving: Boolean = false,
        target: PixelGridPoint? = null,
        cell: PixelGridPoint? = PixelGridPoint(x, y)
    ) = PixelSprite(id = id, floorId = floorId, cell = cell, moving = moving, targetCell = target)

    private fun input(
        sprites: List<PixelSprite>,
        room: PixelRoomBox? = roomA,
        camera: PixelCameraFrame = PixelCameraFrame(0.0, 0.0, 1.0),
        view: PixelView = PixelView(800.0, 500.0),
        previous: List<PixelSprite>? = null,
        staticFrames: Boolean = false,
        stepProgress: Float = 1f
    ) = PixelHitInput(room, "sec-a", sprites, camera, view, previous, staticFrames, stepProgress, PixelFrameSize.DEFAULT)

    private fun keys(targets: List<PixelHitTarget>) = targets.map { PixelHitTargets.hitTargetKey(it) }
    private fun byKey(targets: List<PixelHitTarget>, kind: PixelHitKind, id: String): PixelHitTarget =
        targets.find { it.kind == kind && it.id == id } ?: error("missing ${kind.key}:$id in ${keys(targets)}")

    private fun rect(x: Double, y: Double, w: Double, h: Double) = PixelCssRect(x, y, w, h)

    private val fourObjects = listOf("whiteboard:whiteboard", "goal-bar:goal-bar", "sticky-wall:sticky-wall", "member-nameplate:member-nameplate")

    @Test
    fun roomGivesEachSpriteABodyBoxAndFourObjectsInSpatialOrder() {
        val targets = PixelHitTargets.compute(input(listOf(sprite("bot-0", 3, 2), sprite("bot-1", 5, 2))))
        // 身体框顶在 y = 5，先于内部顶行 y = 16 的三个对象；成员名牌在底行 y = 96
        assertEquals(listOf("bot:bot-0", "bot:bot-1") + fourObjects, keys(targets))
        assertEquals(rect(48.0, 5.0, 16.0, 38.0), byKey(targets, PixelHitKind.BOT, "bot-0").rect)
        assertEquals(rect(80.0, 5.0, 16.0, 38.0), byKey(targets, PixelHitKind.BOT, "bot-1").rect)
        assertEquals(PixelHitAction(PixelHitActionType.OPEN_BOT, botId = "bot-0"), byKey(targets, PixelHitKind.BOT, "bot-0").action)
        // 四类对象与家具层同一位置：白板左上 (2,1)、目标条门列顶行 (4,1)、便签墙右上 (6,1)、成员名牌在底行中央 (4,6)
        assertEquals(rect(32.0, 16.0, 16.0, 16.0), byKey(targets, PixelHitKind.WHITEBOARD, "whiteboard").rect)
        assertEquals(rect(64.0, 16.0, 16.0, 16.0), byKey(targets, PixelHitKind.GOAL_BAR, "goal-bar").rect)
        assertEquals(rect(96.0, 16.0, 16.0, 16.0), byKey(targets, PixelHitKind.STICKY_WALL, "sticky-wall").rect)
        assertEquals(rect(64.0, 96.0, 16.0, 16.0), byKey(targets, PixelHitKind.MEMBER_NAMEPLATE, "member-nameplate").rect)
        assertEquals(
            listOf(
                PixelHitAction(PixelHitActionType.ROOM_OBJECT, tab = PixelRoomObjectTab.BOARD),
                PixelHitAction(PixelHitActionType.ROOM_OBJECT, tab = PixelRoomObjectTab.TODOS),
                PixelHitAction(PixelHitActionType.ROOM_OBJECT, tab = PixelRoomObjectTab.GOAL),
                PixelHitAction(PixelHitActionType.ROOM_OBJECT, tab = PixelRoomObjectTab.MEMBERS)
            ),
            listOf(
                byKey(targets, PixelHitKind.WHITEBOARD, "whiteboard"),
                byKey(targets, PixelHitKind.STICKY_WALL, "sticky-wall"),
                byKey(targets, PixelHitKind.GOAL_BAR, "goal-bar"),
                byKey(targets, PixelHitKind.MEMBER_NAMEPLATE, "member-nameplate")
            ).map { it.action }
        )
    }

    @Test
    fun bodyBoxesAndTopRowObjectsNeverOverlapHorizontallyAtAnyScale() {
        for ((scale, dpr) in listOf(1.0 to 1.0, 3.0 to 1.0, 4.0 to 2.0, 6.0 to 2.0)) {
            val k = scale / dpr
            val targets = PixelHitTargets.compute(
                input(listOf(sprite("bot-0", 3, 2), sprite("bot-1", 5, 2)), camera = PixelCameraFrame(0.0, 0.0, scale), view = PixelView(2000.0, 2000.0, dpr))
            )
            val strip = targets.filter { it.kind != PixelHitKind.MEMBER_NAMEPLATE }.sortedBy { it.rect.x }
            assertEquals(
                listOf("whiteboard:whiteboard", "bot:bot-0", "goal-bar:goal-bar", "bot:bot-1", "sticky-wall:sticky-wall"),
                keys(strip)
            )
            // 横向：白板 ix、bot0 ix+1、目标条 ix+2（门列）、bot1 ix+3、便签墙 ix+4，各占一格
            assertEquals(2 * 16 * k, byKey(targets, PixelHitKind.WHITEBOARD, "whiteboard").rect.x, 0.0)
            assertEquals(3 * 16 * k, byKey(targets, PixelHitKind.BOT, "bot-0").rect.x, 0.0)
            assertEquals(4 * 16 * k, byKey(targets, PixelHitKind.GOAL_BAR, "goal-bar").rect.x, 0.0)
            assertEquals(5 * 16 * k, byKey(targets, PixelHitKind.BOT, "bot-1").rect.x, 0.0)
            assertEquals(6 * 16 * k, byKey(targets, PixelHitKind.STICKY_WALL, "sticky-wall").rect.x, 0.0)
            for (target in strip) assertEquals(16 * k, target.rect.width, 0.0)
            for (i in 1 until strip.size) {
                assertTrue(strip[i].rect.x >= strip[i - 1].rect.x + strip[i - 1].rect.width, "${keys(strip)[i - 1]} 与 ${keys(strip)[i]} 零水平重叠")
            }
            // 纵向：身体框高 38 源像素，顶在座位格上方 27 源像素
            assertEquals(PIXEL_SPRITE_BODY.height * k, byKey(targets, PixelHitKind.BOT, "bot-0").rect.height, 0.0)
            assertEquals((2 * 16 - 32 + PIXEL_SPRITE_BODY.y) * k, byKey(targets, PixelHitKind.BOT, "bot-0").rect.y, 0.0)
        }
    }

    @Test
    fun movingSpritesFollowTheStepProgressAndStaticFramesTakeTheTargetCell() {
        val moving = listOf(sprite("walker", 4, 2, moving = true, target = PixelGridPoint(4, 2)))
        val prev = listOf(sprite("walker", 3, 2))
        // 当前格 (4,2)：不插值时身体框左边在 4×16 = 64
        assertEquals(64.0, byKey(PixelHitTargets.compute(input(moving)), PixelHitKind.BOT, "walker").rect.x, 0.0)
        // 进度 0.5：从上一格 (3,2) 向当前格走了一半，身体框左移 8 源像素
        assertEquals(56.0, byKey(PixelHitTargets.compute(input(moving, previous = prev, stepProgress = 0.5f)), PixelHitKind.BOT, "walker").rect.x, 0.0)
        assertEquals(64.0, byKey(PixelHitTargets.compute(input(moving, previous = prev, stepProgress = 1f)), PixelHitKind.BOT, "walker").rect.x, 0.0)
        // 减少动态效果：走动中的小人直接画在目标格
        val fromOld = listOf(sprite("walker", 3, 2, moving = true, target = PixelGridPoint(4, 2)))
        assertEquals(64.0, byKey(PixelHitTargets.compute(input(fromOld, previous = prev, stepProgress = 0.2f, staticFrames = true)), PixelHitKind.BOT, "walker").rect.x, 0.0)
    }

    @Test
    fun otherFloorsMissingCellsAndSpritesOutsideTheRoomBoxAreLeftOut() {
        val targets = PixelHitTargets.compute(
            input(
                listOf(
                    sprite("bot-1", 3, 2),
                    sprite("other-floor", 4, 3, floorId = "sec-b"),
                    sprite("no-cell", 4, 3, cell = null),
                    sprite("next-room", 11, 2)
                )
            )
        )
        assertEquals(listOf("bot:bot-1") + fourObjects, keys(targets))
        assertEquals(listOf("bot:bot-3") + fourObjects, keys(PixelHitTargets.compute(input(listOf(sprite("bot-3", 11, 2)), room = roomB))))
        // 不是房间视图：没有小人与对象热区
        assertEquals(emptyList<PixelHitTarget>(), PixelHitTargets.compute(input(listOf(sprite("bot-1", 3, 2)), room = null)))
    }

    @Test
    fun targetsAreConvertedClippedAndDroppedAgainstTheViewport() {
        val sprites = listOf(sprite("bot-0", 3, 2))
        // 平移：镜头右移 40、下移 5，内容左移 40、上移 5；白板跨左边界被裁成宽 8
        val panned = PixelHitTargets.compute(input(sprites, camera = PixelCameraFrame(40.0, 5.0, 1.0)))
        assertEquals(rect(8.0, 0.0, 16.0, 38.0), byKey(panned, PixelHitKind.BOT, "bot-0").rect)
        assertEquals(rect(0.0, 11.0, 8.0, 16.0), byKey(panned, PixelHitKind.WHITEBOARD, "whiteboard").rect)
        // 镜头再右移到 48：白板（源像素 x 32–48）完全在视口左侧之外，不生成
        val gone = PixelHitTargets.compute(input(sprites, camera = PixelCameraFrame(48.0, 0.0, 1.0)))
        assertFalse(gone.any { it.kind == PixelHitKind.WHITEBOARD })
        // 小视口裁剪：只留下白板与左上角的小人身体框一角
        val small = PixelHitTargets.compute(input(sprites, view = PixelView(50.0, 20.0)))
        assertEquals(listOf("bot:bot-0", "whiteboard:whiteboard"), keys(small))
        assertEquals(rect(48.0, 5.0, 2.0, 15.0), byKey(small, PixelHitKind.BOT, "bot-0").rect)
        assertEquals(rect(32.0, 16.0, 16.0, 4.0), byKey(small, PixelHitKind.WHITEBOARD, "whiteboard").rect)
        // 像素比 2：倍数 4 ÷ 2 = 2，与像素比 1 的 2 倍相同
        fun whiteboardAt(scale: Double, dpr: Double) = byKey(
            PixelHitTargets.compute(input(sprites, camera = PixelCameraFrame(0.0, 0.0, scale), view = PixelView(800.0, 500.0, dpr))),
            PixelHitKind.WHITEBOARD,
            "whiteboard"
        ).rect
        assertEquals(whiteboardAt(2.0, 1.0), whiteboardAt(4.0, 2.0))
        assertEquals(rect(64.0, 32.0, 32.0, 32.0), whiteboardAt(2.0, 1.0))
    }

    @Test
    fun minimumTouchSizeExpandsAroundTheCenterAndClampsInsideTheViewport() {
        val sprites = listOf(sprite("bot-0", 3, 2))
        val targets = PixelHitTargets.compute(input(sprites, view = PixelView(200.0, 200.0)), minTouchPx = 96.0)
        // 白板 (32,16,16,16) 外扩到 96×96 后左上为负 → 钳到视口左上角
        assertEquals(rect(0.0, 0.0, 96.0, 96.0), byKey(targets, PixelHitKind.WHITEBOARD, "whiteboard").rect)
        // 身体框 (48,5,16,38)：宽外扩后左缘 8，高外扩后上缘为负 → 钳到 0
        assertEquals(rect(8.0, 0.0, 96.0, 96.0), byKey(targets, PixelHitKind.BOT, "bot-0").rect)
        // 成员名牌 (64,96,16,16)：外扩后右缘、下缘越界 → 钳到视口右下角
        assertEquals(rect(24.0, 56.0, 96.0, 96.0), byKey(targets, PixelHitKind.MEMBER_NAMEPLATE, "member-nameplate").rect)
        for (target in targets) {
            assertTrue(target.rect.width >= 96.0 - 1e-9 && target.rect.height >= 96.0 - 1e-9, "${PixelHitTargets.hitTargetKey(target)} 触控区不小于 96")
            assertTrue(target.rect.x >= 0.0 && target.rect.y >= 0.0)
            assertTrue(target.rect.x + target.rect.width <= 200.0 + 1e-9 && target.rect.y + target.rect.height <= 200.0 + 1e-9)
        }
        // 外扩后的顺序仍按 y 升序、x 升序：顶行三者 y 都是 0，按 x 排白板（0）、身体框（8）、目标条
        assertEquals(listOf("whiteboard:whiteboard", "bot:bot-0", "goal-bar:goal-bar", "sticky-wall:sticky-wall", "member-nameplate:member-nameplate"), keys(targets))
        // 不大于原边长的最小值只钳制、不改变矩形；视口比最小边长还小时贴满视口
        assertEquals(rect(32.0, 16.0, 16.0, 16.0), PixelHitTargets.expandToTouch(rect(32.0, 16.0, 16.0, 16.0), 0.0, PixelView(200.0, 200.0)))
        assertEquals(rect(0.0, 0.0, 40.0, 40.0), PixelHitTargets.expandToTouch(rect(10.0, 12.0, 8.0, 8.0), 96.0, PixelView(40.0, 40.0)))
    }

    @Test
    fun dragThresholdKeysAndSignature() {
        assertFalse(PixelHitTargets.isDragPast(100.0, 100.0, 104.0, 103.0)) // 5
        assertFalse(PixelHitTargets.isDragPast(100.0, 100.0, 103.0, 104.0)) // 5
        assertFalse(PixelHitTargets.isDragPast(100.0, 100.0, 100.0, 105.0))
        assertTrue(PixelHitTargets.isDragPast(100.0, 100.0, 100.0, 106.0))
        assertTrue(PixelHitTargets.isDragPast(100.0, 100.0, 105.0, 104.0)) // ≈5.1
        assertFalse(PixelHitTargets.isDragPast(0.0, 0.0, 8.0, 0.0, 10.0)) // 自定义阈值
        assertEquals("bot:bot-1", PixelHitTargets.hitTargetKey(PixelHitKind.BOT, "bot-1"))
        val targets = PixelHitTargets.compute(input(listOf(sprite("bot-0", 3, 2), sprite("bot-1", 5, 2))))
        assertEquals("bot:bot-0|bot:bot-1|whiteboard:whiteboard|goal-bar:goal-bar|sticky-wall:sticky-wall|member-nameplate:member-nameplate", PixelHitTargets.signature(targets))
        assertEquals("", PixelHitTargets.signature(emptyList()))
        assertEquals(5.0, PixelHitTargets.DRAG_THRESHOLD_PX, 0.0)
    }
}
