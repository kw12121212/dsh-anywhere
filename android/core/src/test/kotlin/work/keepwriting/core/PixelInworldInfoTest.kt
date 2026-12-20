package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.PixelSceneTestkit.jsonObj

/**
 * 建筑内部只读信息面板的纯逻辑（对齐 Electron src/renderer/pixel/inworld-info.test.ts）：
 * 解码与上限/溢出、目标阶段归一化与 current、工具优先级、家具落定、缺失/空/畸形降级、面板几何与避让、
 * compact 阈值、全景与私聊为空、不修改输入。
 */
class PixelInworldInfoTest {
    companion object {
        // 标准双人房（与热区测试同一夹具，simple-packing 的 session-room-a）：包围盒 (1,0) 7×8、内部 (2,1) 5×6、门 (4,7)、工位 (3,2) 与 (5,2)
        private val ROOM_A = PixelRoomBox(
            roomId = "room-a",
            x = 1,
            y = 0,
            width = 7,
            height = 8,
            interior = PixelRect(x = 2, y = 1, width = 5, height = 6),
            door = PixelGridPoint(x = 4, y = 7),
            seats = listOf(PixelSeat(botId = "bot-1", x = 3, y = 2), PixelSeat(botId = "bot-2", x = 5, y = 2))
        )

        // 门在内部左列正下方的房间：目标条（门同列的内部顶行）与白板（左上）争同一格，目标条先占格，白板被省略
        private val ROOM_LOW_DOOR = PixelRoomBox(
            roomId = "room-low-door",
            x = 1,
            y = 10,
            width = 5,
            height = 7,
            interior = PixelRect(x = 2, y = 11, width = 3, height = 4),
            door = PixelGridPoint(x = 2, y = 15),
            seats = emptyList()
        )

        private val LAYOUT = PixelFloorLayout(
            rules = PixelLayoutRules(),
            floorId = "sec-a",
            width = 16,
            height = 20,
            rooms = listOf(ROOM_A, ROOM_LOW_DOOR),
            corridorColumns = emptyList(),
            corridorRows = emptyList(),
            openArea = PixelRect(x = 0, y = 0, width = 1, height = 1),
            openSeatCount = 0,
            cells = ByteArray(16 * 20)
        )

        private val FULL_ROOM: Json.Value.Object = jsonObj(
            "id" to "room-a",
            "tasks" to jsonObj(
                "t_1" to jsonObj("id" to "t_1", "botId" to "bot-1", "goal" to "first task", "status" to "active", "startedAt" to 100),
                "t_2" to jsonObj("id" to "t_2", "botId" to "bot-2", "goal" to "second task", "status" to "blocked", "startedAt" to 200),
                "t_3" to jsonObj("id" to "t_3", "botId" to "bot-1", "goal" to "third task", "status" to "review", "startedAt" to 300)
            ),
            "todos" to listOf(
                jsonObj("id" to "d1", "text" to "done todo", "done" to true, "createdAt" to 10),
                jsonObj("id" to "o2", "text" to "open todo b", "done" to false, "createdAt" to 30),
                jsonObj("id" to "o1", "text" to "open todo a", "done" to false, "createdAt" to 20)
            ),
            "goal" to jsonObj(
                "title" to "Ship v2",
                "status" to "active",
                "current" to "s2",
                "stages" to listOf(
                    jsonObj("id" to "s1", "title" to "Design", "status" to "done"),
                    jsonObj("id" to "s2", "title" to "Build", "status" to "active")
                )
            )
        )

        private val WORK: Json.Value.Object = jsonObj(
            "rooms" to jsonObj("room-a" to listOf(jsonObj("botId" to "bot-1", "tool" to "cargo"))),
            "bots" to jsonObj("bot-1" to jsonObj("tool" to "bash"), "bot-2" to jsonObj("tool" to "git"))
        )
    }

    private val seated: List<PixelSprite> = listOf(bot("bot-1", 3, 2), bot("bot-2", 5, 2))

    private fun bot(botId: String, x: Int, y: Int, floorId: String = "sec-a"): PixelSprite =
        PixelSprite(id = botId, floorId = floorId, cell = PixelGridPoint(x, y))

    private fun agent(agentId: String, x: Int, y: Int): PixelSprite =
        PixelSprite(id = agentId, floorId = "sec-a", cell = PixelGridPoint(x, y))

    private fun base(
        level: PixelViewLevel = PixelViewLevel.ROOM,
        roomId: String? = "room-a",
        layout: PixelFloorLayout? = LAYOUT,
        sprites: List<PixelSprite> = seated,
        camera: PixelCameraFrame = PixelCameraFrame(x = 0.0, y = 0.0, scale = 4.0),
        view: PixelView = PixelView(cssW = 800.0, cssH = 500.0, dpr = 1.0),
        roomRaw: Json.Value? = FULL_ROOM,
        work: Json.Value? = WORK
    ): InworldInput = InworldInput(
        level = level,
        roomId = roomId,
        layout = layout,
        sprites = sprites,
        camera = camera,
        view = view,
        roomRaw = roomRaw,
        work = work
    )

    private inline fun <reified T : InworldPanel> byKind(panels: List<InworldPanel>): T =
        panels.filterIsInstance<T>().firstOrNull() ?: error("missing ${T::class.simpleName}")

    private fun box(rect: InworldRect): List<Double> = listOf(rect.x, rect.y, rect.width, rect.height)

    private fun sameBox(a: List<Double>, b: InworldRect): Boolean = a[0] < b.x + b.width && a[0] + a[2] > b.x && a[1] < b.y + b.height && a[1] + a[3] > b.y

    private fun slotName(mark: InworldMark): String? = INWORLD_PALETTE_SLOTS[mark.slot]

    @Test
    fun tasksSortByStartedAtWithOverflowAndTodosUndoneFirst() {
        val info = decodeInworldInfo(
            jsonObj(
                "tasks" to jsonObj(
                    "a" to jsonObj("id" to "a", "goal" to "a", "status" to "active", "startedAt" to 50),
                    "b" to jsonObj("id" to "b", "goal" to "b", "status" to "active", "startedAt" to 10),
                    "c" to jsonObj("id" to "c", "goal" to "c", "status" to "review", "startedAt" to 30),
                    "d" to jsonObj("id" to "d", "goal" to "d", "status" to "blocked", "startedAt" to 20),
                    "e" to jsonObj("id" to "e", "goal" to "e", "status" to "done", "startedAt" to 1),
                    "f" to jsonObj("id" to "f", "goal" to "   ", "status" to "active", "startedAt" to 5)
                ),
                "todos" to (1..6).map { n -> jsonObj("id" to "t$n", "text" to "todo $n", "done" to (n > 3), "createdAt" to n) }
            ),
            null,
            "room-a"
        )
        assertEquals(
            listOf("b" to "active", "d" to "blocked", "c" to "review"),
            info.tasks.map { it.id to it.status }
        )
        assertEquals(1, info.taskOverflow)
        assertEquals(
            listOf("t1" to false, "t2" to false, "t3" to false, "t4" to true),
            info.todos.map { it.id to it.done }
        )
        assertEquals(2, info.todoOverflow)
        assertNull(info.goal)
        assertEquals(0, info.tools.size)
    }

    @Test
    fun decodeFallsBackToKeyForMissingIdAndActiveForMissingStatus() {
        val info = decodeInworldInfo(
            jsonObj("tasks" to jsonObj("key-only" to jsonObj("goal" to "by key", "startedAt" to 1))),
            null,
            "room-a"
        )
        assertEquals(listOf(InworldTaskCard("key-only", "by key", "active")), info.tasks)
        // 未知状态按 active（仍是开放任务）
        val unknown = decodeInworldInfo(jsonObj("tasks" to jsonObj("x" to jsonObj("id" to "x", "goal" to "g", "status" to "mystery"))), null, "room-a")
        assertEquals(listOf(InworldTaskCard("x", "g", "active")), unknown.tasks)
    }

    @Test
    fun goalProgressNormalizesStatesAndMatchesCurrentByIdThenTitleThenActive() {
        fun decode(goal: Json.Value?): InworldGoalProgress? = decodeInworldInfo(jsonObj("goal" to goal), null, "room-a").goal
        val byId = decode(
            jsonObj(
                "title" to "Ship",
                "current" to "s2",
                "stages" to listOf(
                    jsonObj("id" to "s1", "title" to "A", "status" to "passed"),
                    jsonObj("id" to "s2", "title" to "B", "status" to "active"),
                    jsonObj("id" to "s3", "title" to "C", "status" to "todo")
                )
            )
        )
        assertEquals(listOf(1, 3, 1, "B", RoomGoalStageState.ACTIVE), listOf(byId?.done, byId?.total, byId?.currentIndex, byId?.currentTitle, byId?.currentState))
        val byTitle = decode(
            jsonObj(
                "title" to "Ship",
                "current" to "C",
                "stages" to listOf(jsonObj("id" to "s1", "title" to "A", "status" to "done"), jsonObj("id" to "s2", "title" to "C", "status" to "pending"))
            )
        )
        assertEquals(listOf(1, 1, "C", RoomGoalStageState.PENDING), listOf(byTitle?.done, byTitle?.currentIndex, byTitle?.currentTitle, byTitle?.currentState))
        val firstActive = decode(
            jsonObj("title" to "Ship", "stages" to listOf(jsonObj("id" to "s1", "title" to "A", "status" to "pending"), jsonObj("id" to "s2", "title" to "B", "status" to "active")))
        )
        assertEquals(listOf(1, "B"), listOf(firstActive?.currentIndex, firstActive?.currentTitle))
        val none = decode(jsonObj("title" to "Ship", "stages" to emptyList<Any?>()))
        assertEquals(listOf(0, 0, null, null, null), listOf(none?.done, none?.total, none?.currentIndex, none?.currentTitle, none?.currentState))
        // 阶段状态归一化：passed / done 计已完成
        assertEquals(RoomGoalStageState.DONE, stageStateOf("passed"))
        assertEquals(RoomGoalStageState.DONE, stageStateOf("done"))
        assertEquals(RoomGoalStageState.ACTIVE, stageStateOf("active"))
        assertEquals(RoomGoalStageState.PENDING, stageStateOf("anything-else"))
        // 标题取 title 或 objective；两者都没有不出目标条
        assertNull(decode(jsonObj("stages" to emptyList<Any?>())))
        assertEquals("Alt", decode(jsonObj("objective" to "Alt"))?.title)
    }

    @Test
    fun toolsPreferRoomEntriesThenFallBackToBotTools() {
        val tools = decodeInworldInfo(
            jsonObj(),
            jsonObj(
                "rooms" to jsonObj(
                    "room-a" to listOf(
                        jsonObj("botId" to "bot-1", "tool" to ""),
                        jsonObj("botId" to "bot-1", "tool" to "cargo"),
                        jsonObj("botId" to "bot-1", "tool" to "later"),
                        jsonObj("tool" to "no-bot")
                    )
                ),
                "bots" to jsonObj("bot-1" to jsonObj("tool" to "bash"), "bot-2" to jsonObj("tool" to "git"), "bot-3" to jsonObj())
            ),
            "room-a"
        ).tools
        assertEquals(mapOf("bot-1" to "cargo", "bot-2" to "git"), tools)
        // 换一个房间：别的工作房间条目与 work.bots 的回退互不串台
        val other = decodeInworldInfo(jsonObj(), jsonObj("rooms" to jsonObj("room-z" to listOf(jsonObj("botId" to "bot-9", "tool" to "npm"))), "bots" to jsonObj("bot-1" to jsonObj("tool" to "bash"))), "room-a").tools
        assertEquals(mapOf("bot-1" to "bash"), other)
    }

    @Test
    fun standardRoomProducesFourPanelKindsAtTheFurnitureColumns() {
        val panels = computeInworldPanels(base())
        assertEquals(listOf("whiteboard", "sticky-wall", "goal-bar", "monitor:bot-1", "monitor:bot-2"), panels.map { it.id })
        assertEquals(listOf(32.0, 16.0, 16.0, 32.0), box(byKind<InworldPanel.Whiteboard>(panels).rect))
        assertEquals(listOf(64.0, 16.0, 16.0, 32.0), box(byKind<InworldPanel.GoalBar>(panels).rect))
        assertEquals(listOf(96.0, 16.0, 16.0, 32.0), box(byKind<InworldPanel.StickyWall>(panels).rect))
        assertEquals(listOf(64.0, 64.0, 16.0, 12.0), box(panels.filterIsInstance<InworldPanel.Monitor>().first().rect))
        assertEquals(listOf(96.0, 64.0, 16.0, 12.0), box(panels[4].rect))
        // 高度封顶：不进入第三行（y 48 起）的工位桌与显示器
        for (panel in panels.take(3)) {
            assertEquals(32.0, panel.rect.height)
            assertTrue(panel.rect.y + panel.rect.height <= 48.0)
        }
        // 本房间四类面板用到全部 8 个槽位名，都是图集调色板里已有的名字（assets/pixel/generated/frames.json 的 palette）
        val used = toInworldDrawLayer(panels).marks.mapNotNull { slotName(it) }.toSet()
        assertEquals(
            listOf("floor.light", "outline.ink", "status.done", "status.error", "status.waiting", "status.working", "wall.dark", "wall.light"),
            used.sorted()
        )
        assertEquals(
            listOf("floor.light", "outline.ink", "status.done", "status.error", "status.waiting", "status.working", "wall.dark", "wall.light"),
            INWORLD_PALETTE_SLOTS.values.sorted()
        )
        assertEquals("status.done", INWORLD_PALETTE_SLOTS[InworldPaletteSlot.DONE])
        // 槽位名确实都在图集调色板里
        val paletteNames = PixelSceneTestkit.loadAtlas().palette.map { it.name }.toSet()
        assertTrue(paletteNames.containsAll(INWORLD_PALETTE_SLOTS.values), "图集调色板缺槽位：${INWORLD_PALETTE_SLOTS.values - paletteNames}")
        // 状态形状各异：active 实心方块 1 块、blocked 叉形 8 块、review 空心方框 4 块；进度条 2 段（1 已完成 1 未完成）
        val whiteboardMarks = byKind<InworldPanel.Whiteboard>(panels).marks
        assertEquals(1, whiteboardMarks.count { it.slot == InworldPaletteSlot.TASK_ACTIVE })
        assertEquals(8, whiteboardMarks.count { it.slot == InworldPaletteSlot.TASK_BLOCKED })
        assertEquals(4, whiteboardMarks.count { it.slot == InworldPaletteSlot.TASK_REVIEW })
        val goalMarks = byKind<InworldPanel.GoalBar>(panels).marks
        assertEquals(1, goalMarks.count { it.slot == InworldPaletteSlot.DONE })
        assertEquals(1, goalMarks.count { it.slot == InworldPaletteSlot.PENDING })
        // 已完成分段高 3、未完成分段是高 1 的细线：形状本身区分，不只靠颜色
        assertEquals(3.0, goalMarks.first { it.slot == InworldPaletteSlot.DONE }.rect.height)
        assertEquals(1.0, goalMarks.first { it.slot == InworldPaletteSlot.PENDING }.rect.height)
        // 待办勾选：已完成实心方块、未完成空心方框（夹具里 2 条未完成各 4 块边框，另 4 块是面板自身的边框）
        val stickyMarks = byKind<InworldPanel.StickyWall>(panels).marks
        assertEquals(1, stickyMarks.count { it.slot == InworldPaletteSlot.DONE })
        assertEquals(2 * 4, stickyMarks.count { it.slot == InworldPaletteSlot.BORDER } - 4)
    }

    @Test
    fun panelsAvoidFurnitureAndShowTextWhenMembersDoNotOverlap() {
        val panels = computeInworldPanels(base())
        // 全部落定的家具格（placeRoom）：白板 (2,1)、目标条 (4,1)、便签墙 (6,1)、工位桌 (3,3) (5,3)、显示器 (4,3) (6,3)、沙发 (2,6)、绿植 (6,6)
        val furnitureCells = listOf(2 to 1, 4 to 1, 6 to 1, 3 to 3, 5 to 3, 4 to 3, 6 to 3, 2 to 6, 6 to 6)
        // 家具落定顺序即优先级：绿植、沙发、目标条、便签墙、工位桌与显示器（逐座位成对）、白板
        assertEquals(
            listOf(
                PixelFurniturePlacer.ID_PLANT to (6 to 6),
                PixelFurniturePlacer.ID_SOFA to (2 to 6),
                PixelFurniturePlacer.ID_GOAL_BAR to (4 to 1),
                PixelFurniturePlacer.ID_STICKY_WALL to (6 to 1),
                PixelFurniturePlacer.ID_SEAT_DESK to (3 to 3),
                PixelFurniturePlacer.ID_SEAT_DESK to (4 to 3),
                PixelFurniturePlacer.ID_SEAT_DESK to (5 to 3),
                PixelFurniturePlacer.ID_SEAT_DESK to (6 to 3),
                PixelFurniturePlacer.ID_WHITEBOARD to (2 to 1)
            ),
            PixelFurniturePlacer.placeRoom(ROOM_A).map { it.id to (it.x to it.y) }
        )
        val furniture = furnitureCells.map { (x, y) -> listOf((x * 16).toDouble(), (y * 16).toDouble(), 16.0, 16.0) }
        // 顶两行的三块面板各只盖住自己那一格家具瓦片，不碰工位桌、显示器、沙发与绿植
        fun overlapsOf(panel: InworldPanel): List<Pair<Int, Int>> =
            furnitureCells.filter { (x, y) -> sameBox(listOf((x * 16).toDouble(), (y * 16).toDouble(), 16.0, 16.0), panel.rect) }
        assertEquals(listOf(2 to 1), overlapsOf(byKind<InworldPanel.Whiteboard>(panels)))
        assertEquals(listOf(4 to 1), overlapsOf(byKind<InworldPanel.GoalBar>(panels)))
        assertEquals(listOf(6 to 1), overlapsOf(byKind<InworldPanel.StickyWall>(panels)))
        // 显示器面板在显示器正下方一格行内：不压任何家具
        for (panel in panels.filterIsInstance<InworldPanel.Monitor>()) assertEquals(emptyList<Pair<Int, Int>>(), overlapsOf(panel))
        assertEquals(9, furniture.size)
        // 坐着的成员：身体框在座位列 x 48..64 与 80..96，状态图标同列；三块面板各在 x 32..48 / 64..80 / 96..112，相邻不相交
        assertTrue(panels.all { it.textVisible })
    }

    @Test
    fun omittedFurnitureProducesNoPanelAndToolsComeOnlyFromWork() {
        val lowDoor = base(roomId = "room-low-door", view = PixelView(cssW = 800.0, cssH = 2000.0, dpr = 1.0))
        val panels = computeInworldPanels(lowDoor)
        assertEquals(listOf(InworldPanelKind.STICKY_WALL, InworldPanelKind.GOAL_BAR), panels.map { it.kind })
        assertEquals(listOf(32.0, 176.0, 16.0, 32.0), box(byKind<InworldPanel.GoalBar>(panels).rect))
        assertEquals(listOf(64.0, 176.0, 16.0, 32.0), box(byKind<InworldPanel.StickyWall>(panels).rect))
        // 没有工具的成员不出显示器面板；空集合不画空态面板
        val noTools = computeInworldPanels(base(work = null))
        assertEquals(listOf(InworldPanelKind.WHITEBOARD, InworldPanelKind.STICKY_WALL, InworldPanelKind.GOAL_BAR), noTools.map { it.kind })
        // 房间条目里只有群目标、也没有工具数据：只出目标条（显示器面板的数据源是 work，与房间条目无关）
        val onlyGoal = computeInworldPanels(base(roomRaw = jsonObj("goal" to FULL_ROOM.members["goal"]), work = null))
        assertEquals(listOf(InworldPanelKind.GOAL_BAR), onlyGoal.map { it.kind })
    }

    @Test
    fun overlappingSpritesHideTextButKeepMarks() {
        // 访客在白板列顶行 (2,1)：身体框 x 32..48 与白板相交
        val withVisitor = computeInworldPanels(base(sprites = seated + bot("bot-v", 2, 1)))
        assertFalse(byKind<InworldPanel.Whiteboard>(withVisitor).textVisible)
        assertTrue(byKind<InworldPanel.GoalBar>(withVisitor).textVisible)
        assertTrue(byKind<InworldPanel.StickyWall>(withVisitor).textVisible)
        // 位图图形仍在（被避让的面板照样有色块），签名随 textVisible 变化
        assertTrue(byKind<InworldPanel.Whiteboard>(withVisitor).marks.isNotEmpty())
        assertTrue(inworldPanelsSignature(withVisitor) != inworldPanelsSignature(computeInworldPanels(base())))
        // 小人站在白板下方一格行 (2,5)：身体框在 y 53 起不相交，头顶状态图标 y 32..48 伸进白板
        val iconOnly = computeInworldPanels(base(sprites = seated + bot("bot-w", 2, 5)))
        assertFalse(byKind<InworldPanel.Whiteboard>(iconOnly).textVisible)
        // Agent 小人同样参与避让
        val withAgent = computeInworldPanels(base(sprites = seated + agent("agent-1", 6, 1)))
        assertFalse(byKind<InworldPanel.StickyWall>(withAgent).textVisible)
        assertTrue(byKind<InworldPanel.Whiteboard>(withAgent).textVisible)
        // 别的楼层的小人即使同格也不参与避让（不在当前楼层）
        val otherFloor = computeInworldPanels(base(sprites = seated + bot("bot-far", 2, 1, floorId = "sec-b")))
        assertTrue(byKind<InworldPanel.Whiteboard>(otherFloor).textVisible)
    }

    @Test
    fun anchorsFollowTheCameraAndAreClippedToTheCanvas() {
        val panels = computeInworldPanels(base(camera = PixelCameraFrame(x = 16.0, y = 16.0, scale = 4.0)))
        assertEquals(InworldAnchor(64.0, 0.0, 64.0, 128.0), byKind<InworldPanel.Whiteboard>(panels).anchor)
        // 镜头越过面板左上：裁剪到画布左上角
        val clipped = computeInworldPanels(base(camera = PixelCameraFrame(x = 40.0, y = 20.0, scale = 4.0)))
        assertEquals(InworldAnchor(0.0, 0.0, 32.0, 112.0), byKind<InworldPanel.Whiteboard>(clipped).anchor)
        // DPR 2：CSS 像素是物理像素的一半
        val hidpi = computeInworldPanels(base(view = PixelView(cssW = 800.0, cssH = 500.0, dpr = 2.0)))
        assertEquals(InworldAnchor(64.0, 32.0, 32.0, 64.0), byKind<InworldPanel.Whiteboard>(hidpi).anchor)
        // 镜头推到别的街区：面板落在视口外
        assertEquals(emptyList<InworldPanel>(), computeInworldPanels(base(camera = PixelCameraFrame(x = 4000.0, y = 0.0, scale = 4.0))))
    }

    @Test
    fun compactBelowThreeCssScaleKeepsOneSummaryRow() {
        val normal = computeInworldPanels(base(camera = PixelCameraFrame(x = 0.0, y = 0.0, scale = 3.0)))
        assertTrue(normal.none { it.compact })
        assertEquals(3, byKind<InworldPanel.Whiteboard>(normal).rows.size)
        val compact = computeInworldPanels(base(camera = PixelCameraFrame(x = 0.0, y = 0.0, scale = 2.0)))
        assertTrue(compact.all { it.compact })
        assertTrue(compact.all { it.rows.size == 1 })
        assertFalse(byKind<InworldPanel.Whiteboard>(compact).marks.any { it.slot == InworldPaletteSlot.TASK_ACTIVE })
        // DPR 2 下 scale 5 的 CSS 倍数是 2.5
        val hidpi = computeInworldPanels(base(camera = PixelCameraFrame(x = 0.0, y = 0.0, scale = 5.0), view = PixelView(cssW = 800.0, cssH = 500.0, dpr = 2.0)))
        assertTrue(hidpi.all { it.compact })
        // 摘要只改行与标记，数据仍在面板上
        assertEquals(3, byKind<InworldPanel.Whiteboard>(compact).tasks.size)
        assertTrue(inworldPanelsSignature(compact) != inworldPanelsSignature(normal))
        // 有溢出时多一行放溢出数量
        val overflow = computeInworldPanels(
            base(roomRaw = jsonObj("todos" to (1..6).map { n -> jsonObj("id" to "t$n", "text" to "todo $n", "done" to (n > 3), "createdAt" to n) }))
        )
        val sticky = byKind<InworldPanel.StickyWall>(overflow)
        assertEquals(5, sticky.rows.size)
        assertEquals(2, sticky.overflow)
    }

    @Test
    fun overviewPrivateChatAndMissingLayoutReturnNothing() {
        assertEquals(emptyList<InworldPanel>(), computeInworldPanels(base(level = PixelViewLevel.OVERVIEW, roomId = null)))
        assertEquals(emptyList<InworldPanel>(), computeInworldPanels(base(roomId = "bot-private")))
        assertEquals(emptyList<InworldPanel>(), computeInworldPanels(base(layout = null)))
        assertEquals(emptyList<InworldPanel>(), computeInworldPanels(base(roomId = null)))
    }

    @Test
    fun missingEmptyOrMalformedDataProducesNoPanelAndDoesNotThrow() {
        val bads: List<Json.Value?> = listOf(null, Json.Value.StringValue("text"), Json.Value.NumberValue("42"), Json.Value.Array(emptyList()), jsonObj())
        for (roomRaw in bads) {
            assertEquals(emptyList<InworldPanel>(), computeInworldPanels(base(roomRaw = roomRaw, work = null)), "roomRaw=$roomRaw")
        }
        val empty = decodeInworldInfo(null, null, "room-a")
        assertEquals(listOf(emptyList<InworldTaskCard>(), emptyList<InworldTodo>(), null), listOf(empty.tasks, empty.todos, empty.goal))
        val malformed = computeInworldPanels(
            base(
                roomRaw = jsonObj(
                    "tasks" to "bad",
                    "todos" to listOf(null, jsonObj("id" to "ok", "text" to "only todo"), 7),
                    "goal" to jsonObj("stages" to "bad")
                ),
                work = jsonObj("rooms" to "bad", "bots" to listOf(1, 2))
            )
        )
        assertEquals(listOf(InworldPanelKind.STICKY_WALL), malformed.map { it.kind })
    }

    @Test
    fun decodingAndComputingDoNotModifyInputs() {
        val roomBefore = Json.encode(FULL_ROOM)
        val workBefore = Json.encode(WORK)
        val layoutRoomsBefore = LAYOUT.rooms.map { it.roomId }
        decodeInworldInfo(FULL_ROOM, WORK, "room-a")
        computeInworldPanels(base())
        assertEquals(roomBefore, Json.encode(FULL_ROOM))
        assertEquals(workBefore, Json.encode(WORK))
        assertEquals(layoutRoomsBefore, LAYOUT.rooms.map { it.roomId })
    }

    @Test
    fun decodedOverloadMatchesFullComputation() {
        val input = base()
        val full = computeInworldPanels(input)
        val decoded = decodeInworldInfo(input.roomRaw, input.work, requireNotNull(input.roomId))
        // 渲染层每一帧按镜头与小人重算面板：用已解码的信息走同一套几何，结果（含签名）与完整计算逐项一致
        val reused = computeInworldPanels(input, decoded)
        assertEquals(full.size, reused.size)
        assertEquals(full.map { it.base }, reused.map { it.base })
        assertEquals(inworldPanelsSignature(full), inworldPanelsSignature(reused))
        // 小镇全景（非 room 级）即使用已解码的信息也不出面板
        assertEquals(emptyList<InworldPanel>(), computeInworldPanels(base(level = PixelViewLevel.OVERVIEW, roomId = null), decoded))
    }

    @Test
    fun signatureIgnoresAnchorChangesAndTracksDataAndFlags() {
        val a = computeInworldPanels(base())
        val moved = computeInworldPanels(base(camera = PixelCameraFrame(x = 16.0, y = 16.0, scale = 4.0)))
        assertEquals(inworldPanelsSignature(a), inworldPanelsSignature(moved))
        assertTrue(inworldPanelsSignature(a).contains("first task"))
        assertTrue(inworldPanelsSignature(a).contains("monitor:bot-1"))
        val noTool = computeInworldPanels(base(work = null))
        assertTrue(inworldPanelsSignature(a) != inworldPanelsSignature(noTool))
        assertEquals("", inworldPanelsSignature(emptyList()))
    }
}
