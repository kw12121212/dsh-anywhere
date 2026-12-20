package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/**
 * 房间内名字标签与说话气泡几何（数值照 Electron scene-bubbles.test.ts 锁定）：
 * 选入与排除、文本优先级与空白底板、名字回退、镜头平移缩放与像素比换算、走动插值、above / right / left 与视口钳制、排序。
 */
class PixelBubblesTest {
    private fun room(interior: PixelRect, door: PixelGridPoint, height: Int, seats: List<PixelSeat> = emptyList()) = PixelRoomBox(
        roomId = "room-a",
        x = interior.x - 1,
        y = interior.y - 1,
        width = interior.width + 2,
        height = height,
        interior = interior,
        door = door,
        seats = seats
    )

    /** 标准双人房（simple-packing 的 session-room-a）：包围盒 (1,0) 7×8、内部 (2,1) 5×6、门 (4,7)、工位 (3,2) 与 (5,2)。 */
    private val roomA = room(PixelRect(2, 1, 5, 6), PixelGridPoint(4, 7), 8, listOf(PixelSeat("alice", 3, 2), PixelSeat("bob", 5, 2)))

    /** 高房间：内部 (2,1) 5×12。 */
    private val tallRoom = room(PixelRect(2, 1, 5, 12), PixelGridPoint(4, 13), 14)

    private fun layout(height: Int, vararg rooms: PixelRoomBox): PixelFloorLayout = PixelFloorLayout(
        rules = PixelLayoutRules(),
        floorId = "sec-a",
        width = 16,
        height = height,
        rooms = rooms.toList(),
        corridorColumns = emptyList(),
        corridorRows = emptyList(),
        openArea = PixelRect(0, 0, 0, 0),
        openSeatCount = 0,
        cells = ByteArray(16 * height)
    )

    private val layoutA = layout(9, roomA)
    private val layoutTall = layout(15, tallRoom)
    private val cam = PixelCameraFrame(x = 0.0, y = -64.0, scale = 2.0)
    private val view = PixelView(cssW = 800.0, cssH = 500.0)

    private fun sprite(
        id: String,
        x: Int,
        y: Int,
        floorId: String = "sec-a",
        moving: Boolean = false,
        target: PixelGridPoint? = null,
        speaking: Boolean = false
    ) = PixelSprite(id = id, floorId = floorId, cell = PixelGridPoint(x, y), moving = moving, targetCell = target, speaking = speaking)

    private fun alice(speaking: Boolean = false) = sprite("alice", 3, 2, speaking = speaking)
    private fun bob(speaking: Boolean = false) = sprite("bob", 5, 2, speaking = speaking)

    /** 内部顶行中列的访客位 (interior.x + 2, interior.y)。 */
    private fun carol(speaking: Boolean = false) = sprite("carol", 4, 1, speaking = speaking)

    /** 内部顶行右列的访客位。 */
    private fun dave(speaking: Boolean = false) = sprite("dave", 6, 1, speaking = speaking)

    private fun base(
        sprites: List<PixelSprite>,
        camera: PixelCameraFrame = cam,
        view: PixelView = this.view,
        layout: PixelFloorLayout = layoutA,
        level: PixelViewLevel = PixelViewLevel.ROOM,
        roomId: String? = "room-a",
        names: Map<String, String> = emptyMap(),
        texts: PixelBubbleTexts = PixelBubbleTexts(),
        previous: List<PixelSprite>? = null,
        staticFrames: Boolean = false,
        stepProgress: Float = 1f,
        fallbackName: String = "Bot"
    ): PixelBubbleInput = PixelBubbleInput(
        level = level,
        roomId = roomId,
        layout = layout,
        sprites = sprites,
        camera = camera,
        view = view,
        names = names,
        texts = texts,
        previous = previous,
        staticFrames = staticFrames,
        stepProgress = stepProgress,
        frame = PixelFrameSize.DEFAULT,
        fallbackName = fallbackName
    )

    private fun of(list: List<PixelSceneBubble>, kind: PixelBubbleKind, botId: String): PixelSceneBubble =
        list.find { it.kind == kind && it.botId == botId } ?: error("missing ${kind.key}:$botId in ${keys(list)}")

    private fun keys(list: List<PixelSceneBubble>): List<String> = list.map { PixelBubbles.bubbleKey(it) }

    @Test
    fun roomGivesEverySpriteANameTagAndOnlySpeakingOnesABubble() {
        val list = PixelBubbles.compute(base(listOf(alice(speaking = true), bob()), names = mapOf("alice" to "Alice", "bob" to "Bob")))
        assertEquals(listOf("name-tag:alice", "bubble:alice", "name-tag:bob"), keys(list))
        // 名字标签在脚下：k = 2 → left = 56×2 = 112、top = (48 + 64)×2 = 224
        assertEquals(
            PixelSceneBubble(
                PixelBubbleKind.NAME_TAG, "alice", "Alice", "", PixelBubbleTextSource.NONE, null, PixelAnchor(112.0, 224.0), 96.0
            ),
            of(list, PixelBubbleKind.NAME_TAG, "alice")
        )
        assertEquals(PixelAnchor(176.0, 224.0), of(list, PixelBubbleKind.NAME_TAG, "bob").anchor)
        // 气泡在状态图标上方：(56, 0 − 16 − 2) → top = (−18 + 64)×2 = 92；bob 是同排邻座（中心距 32 源像素 × 2 = 64）→ 宽度上限 64 − 2 = 62
        val bubble = of(list, PixelBubbleKind.BUBBLE, "alice")
        assertEquals(PixelBubblePlacement.ABOVE, bubble.placement)
        assertEquals(PixelAnchor(112.0, 92.0), bubble.anchor)
        assertEquals(62.0, bubble.maxWidth, 0.0)
        assertEquals("", bubble.text)
        assertFalse(list.any { it.kind == PixelBubbleKind.BUBBLE && it.botId == "bob" })
    }

    @Test
    fun overviewUnknownRoomAndMissingLayoutProduceNothing() {
        val inRoom = base(listOf(alice(speaking = true)))
        assertEquals(2, PixelBubbles.compute(inRoom).size)
        assertEquals(emptyList<PixelSceneBubble>(), PixelBubbles.compute(inRoom.copy(level = PixelViewLevel.OVERVIEW)))
        assertEquals(emptyList<PixelSceneBubble>(), PixelBubbles.compute(inRoom.copy(roomId = "alice")))
        assertEquals(emptyList<PixelSceneBubble>(), PixelBubbles.compute(inRoom.copy(roomId = null)))
        assertEquals(emptyList<PixelSceneBubble>(), PixelBubbles.compute(inRoom.copy(layout = null)))
    }

    @Test
    fun otherFloorsMissingCellsAndCellsOutsideTheInteriorAreLeftOut() {
        val noCell = sprite("no-cell", 4, 3).copy(cell = null)
        val bots = listOf(
            alice(),
            sprite("other-floor", 4, 3, floorId = "sec-b", speaking = true),
            noCell,
            sprite("on-wall", 1, 0),
            sprite("at-door", 4, 7)
        )
        assertEquals(listOf("name-tag:alice"), keys(PixelBubbles.compute(base(bots))))
    }

    @Test
    fun textPriorityIsRoomSaidThenBotSaidThenPreviewThenBlankPlate() {
        fun run(texts: PixelBubbleTexts): PixelSceneBubble = of(
            PixelBubbles.compute(base(listOf(alice(speaking = true)), texts = texts)),
            PixelBubbleKind.BUBBLE,
            "alice"
        )
        val full = PixelBubbleTexts(
            roomSpeech = listOf(PixelRoomSpeech("alice", speaking = true, said = "房间说")),
            botSaid = mapOf("alice" to "Bot 说"),
            previews = mapOf("alice" to "预览")
        )
        assertEquals("房间说" to PixelBubbleTextSource.ROOM_SAID, run(full).let { it.text to it.textSource })
        // 房间条目不 speaking 时不取
        val notSpeaking = full.copy(
            roomSpeech = listOf(PixelRoomSpeech("alice", speaking = false, said = "不算"), PixelRoomSpeech("bob", speaking = true, said = "别人的"))
        )
        assertEquals("Bot 说" to PixelBubbleTextSource.BOT_SAID, run(notSpeaking).let { it.text to it.textSource })
        // 空白串按缺失，取到的文本已 trim
        val blankSaid = PixelBubbleTexts(botSaid = mapOf("alice" to "  "), previews = mapOf("alice" to " 预览 "))
        assertEquals("预览" to PixelBubbleTextSource.PREVIEW, run(blankSaid).let { it.text to it.textSource })
        val allBlank = PixelBubbleTexts(
            roomSpeech = listOf(PixelRoomSpeech("alice", speaking = true, said = "")),
            botSaid = mapOf("alice" to "   "),
            previews = mapOf("alice" to " \n ")
        )
        val blank = run(allBlank)
        assertEquals("" to PixelBubbleTextSource.NONE, blank.text to blank.textSource)
        assertEquals(PixelBubblePlacement.ABOVE, blank.placement)
        assertEquals("" to PixelBubbleTextSource.NONE, run(PixelBubbleTexts()).let { it.text to it.textSource })
    }

    @Test
    fun namesComeFromTheRosterAndFallBackToAGenericNameNeverTheId() {
        val list = PixelBubbles.compute(
            base(listOf(alice(speaking = true), bob(), carol()), names = mapOf("alice" to "Alice", "bob" to "   "))
        )
        assertEquals("Alice", of(list, PixelBubbleKind.NAME_TAG, "alice").name)
        assertEquals("Alice", of(list, PixelBubbleKind.BUBBLE, "alice").name)
        assertEquals("Bot", of(list, PixelBubbleKind.NAME_TAG, "bob").name)
        assertEquals("Bot", of(list, PixelBubbleKind.NAME_TAG, "carol").name)
        for (o in list) assertNotEquals(o.botId, o.name)
        // 没有名册也不抛错
        assertEquals("Bot", of(PixelBubbles.compute(base(listOf(alice()))), PixelBubbleKind.NAME_TAG, "alice").name)
    }

    @Test
    fun anchorsFollowCameraPanZoomAndPixelRatio() {
        fun aliceTag(input: PixelBubbleInput) = of(PixelBubbles.compute(input), PixelBubbleKind.NAME_TAG, "alice").anchor
        val sprites = listOf(alice())
        // 平移：镜头右移 8 源像素，内容左移 16；镜头上移 16，内容下移 32
        assertEquals(PixelAnchor(96.0, 224.0), aliceTag(base(sprites, camera = PixelCameraFrame(8.0, -64.0, 2.0))))
        assertEquals(PixelAnchor(112.0, 256.0), aliceTag(base(sprites, camera = PixelCameraFrame(0.0, -80.0, 2.0))))
        // 缩放：8 倍 → left = 56×8 = 448、top = (48 + 64)×8 = 896
        assertEquals(PixelAnchor(448.0, 896.0), aliceTag(base(sprites, camera = PixelCameraFrame(0.0, -64.0, 8.0))))
        // 像素比 2：倍数 4 ÷ 2 = 2，与像素比 1 的 2 倍相同；像素比非法时按 1
        assertEquals(PixelAnchor(112.0, 224.0), aliceTag(base(sprites, camera = PixelCameraFrame(0.0, -64.0, 4.0), view = view.copy(dpr = 2.0))))
        assertEquals(PixelAnchor(112.0, 224.0), aliceTag(base(sprites, view = view.copy(dpr = 0.0))))
    }

    @Test
    fun movingSpritesInterpolateBetweenCellsAndStaticFramesTakeTheTargetCell() {
        val moving = sprite("alice", 4, 2, moving = true, target = PixelGridPoint(4, 2), speaking = true)
        val prev = listOf(alice())
        fun run(progress: Float, staticFrames: Boolean = false) = PixelBubbles.compute(
            base(listOf(moving), previous = prev, stepProgress = progress, staticFrames = staticFrames)
        )
        // 当前格 (4,2)：中心 x = 72 → 144；进度 0.5：从 (3,2) 走了一半，左移 8 源像素 → 128；进度 1 回到 144
        assertEquals(128.0, of(run(0.5f), PixelBubbleKind.NAME_TAG, "alice").anchor.left, 0.0)
        assertEquals(144.0, of(run(1f), PixelBubbleKind.NAME_TAG, "alice").anchor.left, 0.0)
        assertEquals(144.0, of(run(0.5f, staticFrames = true), PixelBubbleKind.NAME_TAG, "alice").anchor.left, 0.0)
        // speaking 的气泡跟随同一落点
        assertEquals(PixelAnchor(128.0, 92.0), of(run(0.5f), PixelBubbleKind.BUBBLE, "alice").anchor)
        assertEquals(160.0, of(run(0.5f), PixelBubbleKind.BUBBLE, "alice").maxWidth, 0.0)
        // 签名只随内容变化：走动（锚点变化）不改签名，文本变化才改
        val a = run(0.5f)
        assertEquals(PixelBubbles.signature(a), PixelBubbles.signature(run(1f)))
        assertEquals(listOf("name-tag:alice", "bubble:alice"), keys(a))
        val withText = PixelBubbles.compute(
            base(listOf(moving), previous = prev, stepProgress = 0.5f, texts = PixelBubbleTexts(botSaid = mapOf("alice" to "你好")))
        )
        assertNotEquals(PixelBubbles.signature(a), PixelBubbles.signature(withText))
    }

    @Test
    fun sameRowNeighborsCapAboveBubbleWidthSoBoxesDoNotOverlap() {
        val both = PixelBubbles.compute(base(listOf(alice(speaking = true), bob(speaking = true))))
        val a = of(both, PixelBubbleKind.BUBBLE, "alice")
        val b = of(both, PixelBubbleKind.BUBBLE, "bob")
        assertEquals(PixelBubblePlacement.ABOVE, a.placement)
        assertEquals(PixelAnchor(112.0, 92.0), a.anchor)
        assertEquals(62.0, a.maxWidth, 0.0)
        assertEquals(PixelAnchor(176.0, 92.0), b.anchor)
        assertEquals(62.0, b.maxWidth, 0.0)
        // 两盒各以锚点为中心：[81, 143] 与 [145, 207]，中间留 2
        assertEquals(2.0, b.anchor.left - b.maxWidth / 2 - (a.anchor.left + a.maxWidth / 2), 1e-9)
        // 没有同排邻居：仍取 160 上限
        assertEquals(160.0, of(PixelBubbles.compute(base(listOf(alice(speaking = true)))), PixelBubbleKind.BUBBLE, "alice").maxWidth, 0.0)
        // 邻居在上一排（原点 y 相差 16 源像素）不算同排
        val rows = PixelBubbles.compute(base(listOf(alice(speaking = true), carol(speaking = true))))
        assertEquals(160.0, of(rows, PixelBubbleKind.BUBBLE, "alice").maxWidth, 0.0)
        assertEquals(160.0, of(rows, PixelBubbleKind.BUBBLE, "carol").maxWidth, 0.0)
    }

    @Test
    fun aboveBubbleMovesUpOverNameTagsOrFallsBackToTheSide() {
        val upper = sprite("upper", 3, 2)
        val speaker = sprite("alice", 3, 7, speaking = true)
        val list = PixelBubbles.compute(
            base(
                listOf(upper, speaker),
                layout = layoutTall,
                camera = PixelCameraFrame(0.0, 0.0, 1.0),
                names = mapOf("upper" to "Upper", "alice" to "Alice")
            )
        )
        val bubble = of(list, PixelBubbleKind.BUBBLE, "alice")
        val upperTag = of(list, PixelBubbleKind.NAME_TAG, "upper")
        assertEquals(PixelAnchor(56.0, 48.0), upperTag.anchor)
        assertEquals(PixelBubblePlacement.ABOVE, bubble.placement)
        // 底边 = 标签顶 − 2
        assertEquals(PixelAnchor(56.0, 46.0), bubble.anchor)
        assertEquals(upperTag.anchor.top - 2, bubble.anchor.top, 0.0)
        assertTrue(bubble.anchor.top - 24 >= 2)
        // 没有上一排的人：气泡停在状态图标上方 2 源像素
        val alone = base(listOf(speaker), layout = layoutTall, camera = PixelCameraFrame(0.0, 0.0, 1.0))
        assertEquals(PixelAnchor(56.0, 62.0), of(PixelBubbles.compute(alone), PixelBubbleKind.BUBBLE, "alice").anchor)
        // 镜头上移 30：上移后盒顶越出视口顶 → 走侧贴（右 732 > 左 44）
        val pushedCamera = PixelCameraFrame(0.0, 30.0, 1.0)
        val pushed = of(
            PixelBubbles.compute(base(listOf(upper, speaker), layout = layoutTall, camera = pushedCamera)),
            PixelBubbleKind.BUBBLE,
            "alice"
        )
        assertEquals(PixelBubblePlacement.RIGHT, pushed.placement)
        assertEquals(PixelAnchor(66.0, 42.0), pushed.anchor)
        assertEquals(160.0, pushed.maxWidth, 0.0)
        assertEquals("Bot", pushed.name)
        // 同一镜头下没有上一排的人：仍是 above
        assertEquals(
            PixelAnchor(56.0, 32.0),
            of(PixelBubbles.compute(alone.copy(camera = pushedCamera)), PixelBubbleKind.BUBBLE, "alice").anchor
        )
    }

    @Test
    fun aboveBubbleBottomStaysAboveTheStatusIconBandOnTheSameCenterLine() {
        for ((camera, dpr) in listOf(
            PixelCameraFrame(0.0, -64.0, 2.0) to 1.0,
            PixelCameraFrame(12.0, -100.0, 5.0) to 1.0,
            PixelCameraFrame(0.0, -48.0, 6.0) to 2.0
        )) {
            val k = camera.scale / dpr
            val list = PixelBubbles.compute(base(listOf(alice(speaking = true)), camera = camera, view = view.copy(dpr = dpr)))
            val bubble = of(list, PixelBubbleKind.BUBBLE, "alice")
            // alice 的工位 (3,2)：帧原点 y = 0、中心 x = 56
            val iconTop = (0 - PixelBubbles.STATUS_ICON_PX - camera.y) * k
            val iconBottom = (0 - camera.y) * k
            assertEquals(PixelBubblePlacement.ABOVE, bubble.placement)
            // 气泡底边落在锚点上 = 图标顶上方 2×k，整个图标带不被盖住
            assertEquals(iconTop - 2 * k, bubble.anchor.top, 1e-9)
            assertTrue(bubble.anchor.top < iconTop)
            assertTrue(bubble.anchor.top < iconBottom)
            assertEquals((56 - camera.x) * k, bubble.anchor.left, 1e-9)
            assertEquals(of(list, PixelBubbleKind.NAME_TAG, "alice").anchor.left, bubble.anchor.left, 1e-9)
        }
    }

    @Test
    fun topRowVisitorFallsBackToTheSideOfTheHeadAndClampsInsideTheViewport() {
        val camera = PixelCamera.fitFrame(PixelCamera.roomFraming(roomA), 800, 500)
        val k = camera.scale
        val list = PixelBubbles.compute(base(listOf(alice(speaking = true), carol(speaking = true)), camera = camera))
        assertEquals(PixelBubblePlacement.ABOVE, of(list, PixelBubbleKind.BUBBLE, "alice").placement)
        val visitor = of(list, PixelBubbleKind.BUBBLE, "carol")
        // 访客 (4,1)：帧原点 y = 2×16 − 48 = −16；above 锚点 y = −34，在房间取景里离视口顶不足 26
        assertTrue((-16 - PixelBubbles.STATUS_ICON_PX - 2 - camera.y) * k < PixelBubbles.ABOVE_MIN_TOP_CSS)
        assertEquals(PixelBubblePlacement.RIGHT, visitor.placement)
        assertTrue(visitor.anchor.top >= 14)
        assertTrue(visitor.anchor.top <= 500 - 14)
        assertEquals((-16 - 8 - camera.y) * k, visitor.anchor.top, 1e-9)
        // 气泡左缘在图标带右缘（中心 + 8 源像素）右侧 2 源像素之外
        val iconRight = (72 + PixelBubbles.STATUS_ICON_PX / 2 - camera.x) * k
        assertEquals(iconRight + 2 * k, visitor.anchor.left, 1e-9)
        assertTrue(visitor.anchor.left > iconRight)
        assertEquals(160.0, visitor.maxWidth, 0.0)
        // 钳制下界：镜头下移让一侧锚点为负 → 取 14（半高 12 + 跳动 2）
        val low = of(
            PixelBubbles.compute(base(listOf(carol(speaking = true)), camera = PixelCameraFrame(0.0, -20.0, 2.0))),
            PixelBubbleKind.BUBBLE,
            "carol"
        )
        assertEquals(PixelBubblePlacement.RIGHT, low.placement)
        assertEquals(14.0, low.anchor.top, 0.0)
        // 钳制上界：视口只有 70 高时，一侧锚点 64 被钳到 70 − 14 = 56
        val high = of(
            PixelBubbles.compute(base(listOf(carol(speaking = true)), camera = PixelCameraFrame(0.0, -40.0, 4.0), view = PixelView(800.0, 70.0))),
            PixelBubbleKind.BUBBLE,
            "carol"
        )
        assertEquals(PixelBubblePlacement.RIGHT, high.placement)
        assertEquals(56.0, high.anchor.top, 0.0)
    }

    @Test
    fun sidePlacementTakesTheWiderSidePrefersRightOnTiesAndClampsWidth() {
        val sideCam = PixelCameraFrame(0.0, -40.0, 2.0)
        fun side(cssW: Double, who: PixelSprite, camera: PixelCameraFrame = sideCam): PixelSceneBubble =
            of(PixelBubbles.compute(base(listOf(who), camera = camera, view = PixelView(cssW, 500.0))), PixelBubbleKind.BUBBLE, who.id)
        // 访客 (4,1)：中心 x = 72 → 144；右锚点 164、左锚点 124
        val right = side(300.0, carol(speaking = true))
        assertEquals(PixelBubblePlacement.RIGHT, right.placement)
        assertEquals(164.0, right.anchor.left, 0.0)
        assertEquals(134.0, right.maxWidth, 0.0) // 右 134 > 左 122
        val tie = side(288.0, carol(speaking = true))
        assertEquals(PixelBubblePlacement.RIGHT, tie.placement)
        assertEquals(122.0, tie.maxWidth, 0.0) // 左右各 122：相同取右
        // 内部右列的访客 (6,1)：中心 x = 104 → 208；右 70 < 左 186 → 取左，宽度取 160 上限
        val left = side(300.0, dave(speaking = true))
        assertEquals(PixelBubblePlacement.LEFT, left.placement)
        assertEquals(188.0, left.anchor.left, 0.0)
        assertEquals(160.0, left.maxWidth, 0.0)
        // 舞台很窄、小人居中：左右各 8 → 取右，宽度抬到下限 24（一侧锚点为负被钳到 14）
        val narrow = side(40.0, carol(speaking = true), PixelCameraFrame(52.0, 0.0, 1.0))
        assertEquals(PixelBubblePlacement.RIGHT, narrow.placement)
        assertEquals(PixelAnchor(30.0, 14.0), narrow.anchor)
        assertEquals(24.0, narrow.maxWidth, 0.0)
        // above：舞台 130 宽时右侧只剩 16 → 2×16 = 32；800 宽时取 160 上限
        fun aboveWidth(cssW: Double) =
            of(PixelBubbles.compute(base(listOf(alice(speaking = true)), view = PixelView(cssW, 500.0))), PixelBubbleKind.BUBBLE, "alice").maxWidth
        assertEquals(32.0, aboveWidth(130.0), 0.0)
        assertEquals(160.0, aboveWidth(800.0), 0.0)
    }

    @Test
    fun outputIsSortedByBotIdWithNameTagBeforeBubbleAndInputsAreUntouched() {
        val zed = sprite("zed", 4, 3, speaking = true)
        val bots = listOf(zed, alice(speaking = true), bob())
        val names = mapOf("alice" to "Alice", "bob" to "Bob", "zed" to "   ")
        val input = base(bots, names = names)
        val list = PixelBubbles.compute(input)
        assertEquals(listOf("name-tag:alice", "bubble:alice", "name-tag:bob", "name-tag:zed", "bubble:zed"), keys(list))
        assertEquals("Bot", of(list, PixelBubbleKind.BUBBLE, "zed").name)
        assertEquals("", of(list, PixelBubbleKind.BUBBLE, "zed").text)
        assertEquals(PixelBubbleTextSource.NONE, of(list, PixelBubbleKind.BUBBLE, "zed").textSource)
        // 输入不被修改
        assertEquals(listOf(zed, alice(speaking = true), bob()), input.sprites)
        assertEquals(names, input.names)
        assertEquals("[]", PixelBubbles.signature(emptyList()))
        assertEquals(
            "[[\"name-tag\",\"alice\",\"Alice\",\"\",\"none\"],[\"bubble\",\"alice\",\"Alice\",\"\",\"none\"]," +
                "[\"name-tag\",\"bob\",\"Bob\",\"\",\"none\"],[\"name-tag\",\"zed\",\"Bot\",\"\",\"none\"],[\"bubble\",\"zed\",\"Bot\",\"\",\"none\"]]",
            PixelBubbles.signature(list)
        )
    }
}
