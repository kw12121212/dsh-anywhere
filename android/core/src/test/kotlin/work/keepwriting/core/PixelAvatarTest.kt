package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import kotlin.math.abs
import work.keepwriting.core.PixelSceneTestkit.envelopeValue
import work.keepwriting.core.PixelSceneTestkit.fixturePath
import work.keepwriting.core.PixelSceneTestkit.jsonObj
import work.keepwriting.core.PixelSceneTestkit.loadAtlas
import work.keepwriting.core.PixelSceneTestkit.loadSceneSpec

/**
 * 玩家化身（pixel-office-player-avatar）纯逻辑测试（移植 Electron avatar.test.ts）：出生与所在建筑、持久化记录校验与恢复回退、
 * 点按 A* 寻路与键盘单步、150ms 步进与门格进出建筑、镜头柔跟、相邻格交互登记与确定性选择；
 * 另覆盖完成态动效、举手朝向覆盖、环境生物季节可见性与种子清洗。布局与坐标取自真实规格与夹具。
 */
class PixelAvatarTest {
    private val spec: SceneSpec = loadSceneSpec()
    private val atlas: Atlas = loadAtlas()
    private val rules: PathfindingRules = readPathfindingRules(spec)

    private fun stateOf(fixtureId: String): Json.Value? = envelopeValue(fixturePath(fixtureId, "state"))
    private fun liveOf(fixtureId: String): Json.Value? = envelopeValue(fixturePath(fixtureId, "live"))
    private fun sceneOf(fixtureId: String): PixelBuiltScene = buildScene(spec, atlas, stateOf(fixtureId), liveOf(fixtureId), null, 0)
    private fun layoutOf(scene: PixelBuiltScene): PixelFloorLayout = scene.layouts.values.first()

    /** 夹具 cross-block-delegation 的小镇：广场 (0,6) 5×6、主路 y=8（x=5..20）、两栋建筑各在 (9,7) 与 (17,7) 开门。 */
    private val town: PixelBuiltScene = sceneOf("cross-block-delegation")
    private val layout: PixelFloorLayout = layoutOf(town)

    private fun runtimeAt(cell: Cell, path: List<AvatarStep> = emptyList(), stepStartedAt: Long? = null): AvatarRuntime =
        AvatarRuntime(
            cell = cell,
            facing = "down",
            moving = path.isNotEmpty(),
            roomId = avatarRoomOfCell(layout, cell),
            path = path,
            stepStartedAt = stepStartedAt
        )

    private fun layoutWithCells(layout: PixelFloorLayout, cells: ByteArray): PixelFloorLayout = PixelFloorLayout(
        rules = layout.rules,
        floorId = layout.floorId,
        width = layout.width,
        height = layout.height,
        rooms = layout.rooms,
        corridorColumns = layout.corridorColumns,
        corridorRows = layout.corridorRows,
        openArea = layout.openArea,
        openSeatCount = layout.openSeatCount,
        cells = cells
    )

    private fun sceneBot(
        status: String,
        doneSeen: Map<String, Int> = emptyMap(),
        cell: Cell? = null,
        currentRoomId: String? = null,
        floorId: String = "floor"
    ): SceneBot = SceneBot(
        botId = "bot",
        floorId = floorId,
        cell = cell,
        facing = "down",
        status = status,
        moving = false,
        speaking = false,
        targetCell = null,
        waitTicks = 0,
        delegationStartedAt = null,
        doneSeen = doneSeen,
        homeRoomId = null,
        currentRoomId = currentRoomId,
        memberRoomIds = emptyList()
    )

    @Test
    fun `spawn at plaza centre and rooms own interior and door cells`() {
        assertEquals(PixelRect(0, 6, 5, 6), layout.openArea)
        assertEquals(Cell(2, 8), spawnAvatarCell(layout))
        assertEquals(PIXEL_CELL_OPEN_FLOOR, layout.cellKind(2, 8))
        assertEquals(PixelRect(7, 1, 5, 6), layout.rooms[0].interior)
        assertEquals("session-room-1", avatarRoomOfCell(layout, Cell(8, 3)))
        assertEquals(Cell(9, 7), layout.rooms[0].door)
        assertEquals("session-room-1", avatarRoomOfCell(layout, layout.rooms[0].door))
        assertEquals("session-room-2", avatarRoomOfCell(layout, Cell(17, 2)))
        for (cell in listOf(Cell(9, 8), Cell(2, 8), Cell(6, 0), Cell(0, 0), Cell(12, 1))) {
            assertNull(avatarRoomOfCell(layout, cell), "${cell.x},${cell.y}")
        }
        // 空团队首帧布局同样取中心
        val empty = layoutOf(buildScene(spec, atlas, jsonObj(), null, null, 0))
        assertEquals(PixelRect(0, 0, 5, 6), empty.openArea)
        assertEquals(Cell(2, 2), spawnAvatarCell(empty))
    }

    @Test
    fun `sanitize accepts exactly cell and roomId with bounded integer coords`() {
        assertEquals(AvatarSaved(Cell(9, 7), "session-room-1"), sanitizeAvatarSaved(Json.parse("""{"cell":{"x":9,"y":7},"roomId":"session-room-1"}""")))
        assertEquals(AvatarSaved(Cell(10000, 0), null), sanitizeAvatarSaved(Json.parse("""{"cell":{"x":10000,"y":0},"roomId":null}""")))
        val bad = listOf(
            null, "null", "\"x\"", "[]", "{}", """{"cell":{"x":1,"y":2}}""", """{"roomId":null}""",
            """{"cell":{"x":1,"y":2},"roomId":null,"extra":1}""", """{"cell":{"x":1},"roomId":null}""",
            """{"cell":{"x":1,"y":2,"z":3},"roomId":null}""", """{"cell":[1,2],"roomId":null}""",
            """{"cell":{"x":1.5,"y":2},"roomId":null}""", """{"cell":{"x":-1,"y":2},"roomId":null}""",
            """{"cell":{"x":1,"y":10001},"roomId":null}""", """{"cell":{"x":"1","y":2},"roomId":null}""",
            """{"cell":{"x":1,"y":2},"roomId":""}""", """{"cell":{"x":1,"y":2},"roomId":3}""",
            """{"cell":{"x":1,"y":2.5},"roomId":null}""", """{"cell":{"x":null,"y":2},"roomId":null}"""
        )
        for (raw in bad) assertNull(sanitizeAvatarSaved(raw?.let { Json.parse(it) }), raw)
    }

    @Test
    fun `restore keeps a valid record and otherwise falls back to plaza centre outdoors`() {
        val door = layout.rooms[0].door
        assertEquals(AvatarSaved(door, "session-room-1"), restoreAvatar(layout, AvatarSaved(door, "session-room-1")))
        assertEquals(AvatarSaved(Cell(2, 10), null), restoreAvatar(layout, AvatarSaved(Cell(2, 10), null)))
        val spawn = AvatarSaved(spawnAvatarCell(layout), null)
        assertEquals(spawn, restoreAvatar(layout, null))
        assertEquals(spawn, restoreAvatar(layout, AvatarSaved(Cell(6, 0), null)), "墙格不可走")
        assertEquals(spawn, restoreAvatar(layout, AvatarSaved(Cell(99, 99), null)), "越界")
        assertEquals(spawn, restoreAvatar(layout, AvatarSaved(door, "session-room-2")), "房间错配")
        assertEquals(spawn, restoreAvatar(layout, AvatarSaved(Cell(9, 8), "session-room-1")), "室外格却带着房间")
        assertEquals(spawn, restoreAvatar(layout, sanitizeAvatarSaved(Json.parse("""{"cell":{"x":1.5,"y":2},"roomId":null}"""))), "非法记录")
        // 布局变化：按空团队首帧保存的广场中心 (2,2)，在真实团队布局里是镇外草地（不可走）→ 回当前广场中心
        val empty = layoutOf(buildScene(spec, atlas, jsonObj(), null, null, 0))
        val savedOnEmpty = AvatarSaved(spawnAvatarCell(empty), null)
        assertEquals(Cell(2, 2), savedOnEmpty.cell)
        assertEquals(savedOnEmpty, restoreAvatar(empty, savedOnEmpty))
        assertFalse(isWalkable(layout, 2, 2))
        assertEquals(spawn, restoreAvatar(layout, savedOnEmpty))
    }

    @Test
    fun `click pathing returns adjacent walkable steps and null for walls or out of bounds`() {
        val runtime = runtimeAt(Cell(2, 8))
        assertNull(planClickMove(rules, layout, runtime, Cell(6, 0)))
        assertNull(planClickMove(rules, layout, runtime, Cell(99, 99)))
        assertNull(planClickMove(rules, layout, runtime, Cell(5, 9)), "广场东侧是草地")
        val path = planClickMove(rules, layout, runtime, Cell(14, 8))!!
        assertEquals(12, path.size)
        assertEquals(Cell(2, 8), path[0].from)
        assertTrue(path.all { it.direction == "right" })
        assertEquals(Cell(14, 8), path.last().to)
        // 进建筑：沿主路到门前，再上门格进室内
        val intoRoom = planClickMove(rules, layout, runtime, Cell(9, 6))!!
        assertEquals(Cell(9, 7), intoRoom[intoRoom.size - 2].to)
        assertEquals(Cell(9, 6), intoRoom.last().to)
        for ((index, step) in intoRoom.withIndex()) {
            assertEquals(1, abs(step.to.x - step.from.x) + abs(step.to.y - step.from.y), "第 $index 步走一格")
            assertTrue(isWalkable(layout, step.to.x, step.to.y), "第 $index 步落在可走格")
            if (index > 0) assertEquals(intoRoom[index - 1].to, step.from, "第 $index 步接上一步")
        }
        assertEquals(emptyList<AvatarStep>(), planClickMove(rules, layout, runtime, Cell(2, 8)), "点击自己所在的格")
    }

    @Test
    fun `click pathing returns null when the goal is unreachable`() {
        val cells = layout.cells.copyOf()
        cells[7 * layout.width + 9] = PIXEL_CELL_VOID
        val blocked = layoutWithCells(layout, cells)
        assertFalse(isWalkable(blocked, 9, 7))
        assertNull(planClickMove(rules, blocked, runtimeAt(Cell(2, 8)), Cell(9, 6)), "门格被堵死后建筑内部走不到")
    }

    @Test
    fun `click while walking replans from the queued goal and keeps the current step`() {
        val first = planClickMove(rules, layout, runtimeAt(Cell(2, 8)), Cell(6, 8))!!
        assertEquals(4, first.size)
        val walking = runtimeAt(Cell(2, 8), first, 0)
        val retarget = planClickMove(rules, layout, walking, Cell(9, 7))!!
        assertEquals(first[0], retarget[0])
        assertEquals(Cell(9, 7), retarget.last().to)
        assertEquals(first.last().to, retarget[1].from)
        assertEquals(listOf("right", "right", "right", "up"), retarget.drop(1).map { it.direction })
        assertNull(planClickMove(rules, layout, walking, Cell(6, 0)), "移动中点墙仍返回 null")
    }

    @Test
    fun `keyboard moves one cell only when idle and the neighbour is walkable`() {
        val still = runtimeAt(Cell(9, 8))
        assertEquals(listOf(AvatarStep(Cell(9, 8), Cell(9, 7), "up")), planKeyboardMove(layout, still, "up"))
        assertEquals(listOf(AvatarStep(Cell(9, 8), Cell(8, 8), "left")), planKeyboardMove(layout, still, "left"))
        assertEquals(listOf(AvatarStep(Cell(9, 8), Cell(10, 8), "right")), planKeyboardMove(layout, still, "right"))
        assertNull(planKeyboardMove(layout, still, "down"), "主路下方是草地")
        assertNull(planKeyboardMove(layout, runtimeAt(Cell(0, 8)), "left"), "广场西缘")
        assertNull(planKeyboardMove(layout, runtimeAt(Cell(8, 1)), "up"), "室内上沿是墙")
        val walking = runtimeAt(Cell(9, 9), listOf(AvatarStep(Cell(9, 8), Cell(8, 8), "left")), 0)
        for (direction in listOf("up", "right", "down", "left")) assertNull(planKeyboardMove(layout, walking, direction))
        assertNull(planKeyboardMove(layout, still, "diagonal"), "不是四个方向之一")
    }

    @Test
    fun `advance walks one cell per 150ms and reports room changes at the door`() {
        val below = Cell(9, 8)
        val door = layout.rooms[0].door
        val path = listOf(
            AvatarStep(below, door, "up"),
            AvatarStep(door, Cell(9, 6), "up"),
            AvatarStep(Cell(9, 6), Cell(8, 6), "left")
        )
        val runtime = runtimeAt(below, path, 1000)
        assertEquals(AvatarAdvance(0.0, below, false), advanceAvatar(runtime, 900, layout))
        assertEquals(AvatarAdvance(0.0, below, false), advanceAvatar(runtime, 1000, layout))
        assertEquals(AvatarAdvance(0.5, below, false), advanceAvatar(runtime, 1075, layout))
        assertEquals(below, runtime.cell)
        // 150ms 到点：进入门格，所在建筑由室外变为 session-room-1
        assertEquals(AvatarAdvance(1.0, below, true), advanceAvatar(runtime, 1150, layout))
        assertEquals(door, runtime.cell)
        assertEquals("up", runtime.facing)
        assertEquals("session-room-1", runtime.roomId)
        assertTrue(runtime.moving)
        assertEquals(2, runtime.path.size)
        assertEquals(1150L, runtime.stepStartedAt)
        // 再走一步仍在同一建筑：roomChanged 为假
        assertEquals(AvatarAdvance(1.0, door, false), advanceAvatar(runtime, 1300, layout))
        assertEquals(Cell(9, 6), runtime.cell)
        // 最后一步走完：moving 为假、计时清空
        assertEquals(AvatarAdvance(1.0, Cell(9, 6), false), advanceAvatar(runtime, 1450, layout))
        assertEquals(Cell(8, 6), runtime.cell)
        assertEquals("left", runtime.facing)
        assertEquals("session-room-1", runtime.roomId)
        assertFalse(runtime.moving)
        assertTrue(runtime.path.isEmpty())
        assertNull(runtime.stepStartedAt)
        assertEquals(AvatarAdvance(1.0, null, false), advanceAvatar(runtime, 2000, layout), "没有在走的步")
        // 超出的时间结转到下一步：第 1 步用了 300ms，第 2 步立即完成、只剩 10ms 的进度
        val two = runtimeAt(below, path.take(2), 0)
        assertTrue(advanceAvatar(two, BEAT_MS * 2L + 10, layout).roomChanged)
        assertEquals((BEAT_MS + 10).toLong(), two.stepStartedAt)
        assertEquals(door, two.cell)
        assertTrue(two.moving)
    }

    @Test
    fun `walking from the door back to the street becomes outdoors`() {
        val door = layout.rooms[0].door
        val runtime = runtimeAt(door, listOf(AvatarStep(door, Cell(9, 8), "down")), 0)
        assertEquals("session-room-1", runtime.roomId)
        assertEquals(AvatarAdvance(1.0, door, true), advanceAvatar(runtime, BEAT_MS.toLong(), layout))
        assertEquals(Cell(9, 8), runtime.cell)
        assertEquals("down", runtime.facing)
        assertNull(runtime.roomId)
        assertFalse(runtime.moving)
    }

    @Test
    fun `camera follow keeps scale centres on the avatar and clamps to bounds`() {
        val bounds = PixelFramingRect(0.0, 0.0, (layout.width * 16).toDouble(), (layout.height * 16).toDouble())
        val viewW = 800
        val viewH = 600
        // 未缩放的整镇取景：内容不大于视口，跟随结果与当前帧一致、scale 不变
        val minScale = PixelCamera.fitScale(bounds, viewW, viewH).toInt()
        val whole = PixelCamera.fitFrame(bounds, viewW, viewH)
        assertEquals(minScale.toDouble(), whole.scale, 0.0)
        val centre = PixelWorldPoint(9 * 16 + 8, 7 * 16 + 8)
        for (progress in listOf(0.0, 0.5, 1.0)) assertEquals(whole, avatarFollowFrame(whole, centre, bounds, viewW, viewH, minScale, 0, progress))
        // 放大后跟随化身格中心并钳在边界内，scale 不变；进度 0 是当前帧、1 是目标帧，中间线性插值
        val zoomed = PixelCameraFrame(x = 100.0, y = 60.0, scale = 8.0)
        assertTrue(viewW / zoomed.scale < bounds.width)
        val followed = avatarFollowFrame(zoomed, centre, bounds, viewW, viewH, minScale, 0, 1.0)
        assertEquals(zoomed.scale, followed.scale, 0.0)
        assertEquals(centre.x - viewW / (2 * zoomed.scale), followed.x, 1e-9)
        assertEquals(centre.y - viewH / (2 * zoomed.scale), followed.y, 1e-9)
        assertEquals(zoomed, avatarFollowFrame(zoomed, centre, bounds, viewW, viewH, minScale, 0, 0.0))
        val half = avatarFollowFrame(zoomed, centre, bounds, viewW, viewH, minScale, 0, 0.5)
        assertEquals(zoomed.x + (followed.x - zoomed.x) * 0.5, half.x, 1e-9)
        assertEquals(zoomed.y + (followed.y - zoomed.y) * 0.5, half.y, 1e-9)
        // 化身在镇角：目标帧被钳在边界内，不出镇
        val corner = avatarFollowFrame(zoomed, PixelWorldPoint(0, 0), bounds, viewW, viewH, minScale, 0, 1.0)
        assertEquals(0.0, corner.x, 0.0)
        assertEquals(0.0, corner.y, 0.0)
        val far = avatarFollowFrame(zoomed, PixelWorldPoint(bounds.width.toInt(), bounds.height.toInt()), bounds, viewW, viewH, minScale, 0, 1.0)
        assertEquals(bounds.width, far.x + viewW / zoomed.scale, 1e-9)
        assertEquals(bounds.height, far.y + viewH / zoomed.scale, 1e-9)
        // 对话框让位时在左侧可用区内居中
        val inset = avatarFollowFrame(zoomed, centre, bounds, viewW, viewH, minScale, 200, 1.0)
        assertEquals(centre.x - (viewW - 200) / (2 * zoomed.scale), inset.x, 1e-9)
        assertTrue(inset.x > followed.x)
    }

    @Test
    fun `adjacent pick prefers lowest y then x then id and ignores same or far cells`() {
        val cell = Cell(5, 5)
        fun item(id: String, x: Int, y: Int) = AvatarInteractable(id, Cell(x, y), AVATAR_PROMPT_TALK, AvatarAction.OpenBot(id))
        assertEquals(item("a", 5, 4), findAdjacentInteractable(cell, listOf(item("b", 6, 5), item("a", 5, 4), item("c", 4, 5), item("far", 7, 5), item("same", 5, 5))))
        assertEquals(item("c", 4, 5), findAdjacentInteractable(cell, listOf(item("b", 6, 5), item("c", 4, 5))))
        assertEquals("B", findAdjacentInteractable(cell, listOf(item("b", 6, 5), item("B", 6, 5)))!!.id)
        assertNull(findAdjacentInteractable(cell, emptyList()))
        assertNull(findAdjacentInteractable(cell, listOf(item("same", 5, 5), item("far", 5, 7))))
        assertTrue(AVATAR_EXTRA_INTERACTABLES.isEmpty())
    }

    @Test
    fun `villagers register outdoors in overview and per room indoors with the open-bot action`() {
        val strollScene = sceneOf("idle-stroll")
        val stroll = layoutOf(strollScene)
        val plazaBot = strollScene.bots.first { it.botId == "idle-e-plaza-1" }
        assertEquals(Cell(1, 17), plazaBot.cell)
        val overview = villagerInteractables(strollScene, stroll, AvatarView(AvatarViewLevel.OVERVIEW, null))
        assertEquals(listOf(AvatarInteractable("idle-e-plaza-1", plazaBot.cell!!, AVATAR_PROMPT_TALK, AvatarAction.OpenBot("idle-e-plaza-1"))), overview)
        assertEquals(emptyList<AvatarInteractable>(), villagerInteractables(town, layout, AvatarView(AvatarViewLevel.OVERVIEW, null)))
        // 建筑内部按所在楼层的布局登记：三个 Bot 都在 session-room-2 里
        val beta = town.layouts.getValue("sec-beta")
        val inRoom = villagerInteractables(town, beta, AvatarView(AvatarViewLevel.ROOM, "session-room-2"))
        assertEquals(listOf("session-bot-a", "session-bot-b", "session-bot-c"), inRoom.map { it.id })
        assertTrue(inRoom.all { it.action == AvatarAction.OpenBot(it.id) && it.prompt == AVATAR_PROMPT_TALK })
        assertEquals(emptyList<AvatarInteractable>(), villagerInteractables(town, layout, AvatarView(AvatarViewLevel.ROOM, "session-room-1")))
        assertEquals(emptyList<AvatarInteractable>(), villagerInteractables(town, beta, AvatarView(AvatarViewLevel.ROOM, "session-room-1")), "别的楼层的布局里没有这间房")
        assertEquals(emptyList<AvatarInteractable>(), villagerInteractables(town, layout, AvatarView(AvatarViewLevel.OVERVIEW, null), emptyList()))
        // 未来的交互物只要登记 cell、词条与动作，就能被同一个选择函数选中并执行它的动作（公告栏样例）
        val bulletin = AvatarInteractable("bulletin", Cell(2, 17), AVATAR_PROMPT_TALK, AvatarAction.OpenBulletin)
        val combined = villagerInteractables(strollScene, stroll, AvatarView(AvatarViewLevel.OVERVIEW, null), listOf(bulletin))
        assertEquals(listOf("idle-e-plaza-1", "bulletin"), combined.map { it.id })
        val nextToBulletin = findAdjacentInteractable(Cell(3, 17), combined)!!
        assertEquals(bulletin, nextToBulletin)
        assertEquals(AvatarAction.OpenBulletin, nextToBulletin.action)
        assertEquals("idle-e-plaza-1", findAdjacentInteractable(Cell(1, 18), combined)!!.id)
        assertEquals(emptyList<AvatarInteractable>(), villagerInteractables(strollScene, null, AvatarView(AvatarViewLevel.OVERVIEW, null)))
    }

    @Test
    fun `layout carries the avatar only when present`() {
        assertTrue(avatarLayoutUsable(layout))
        assertFalse(avatarLayoutUsable(null))
    }

    @Test
    fun `seed sanitizing falls back to the default for blank or oversized input`() {
        assertEquals("pixel-avatar", sanitizeAvatarSeed(null))
        assertEquals("pixel-avatar", sanitizeAvatarSeed(""))
        assertEquals("pixel-avatar", sanitizeAvatarSeed("   "))
        assertEquals("abc", sanitizeAvatarSeed(" abc "))
        assertEquals("a".repeat(64), sanitizeAvatarSeed("a".repeat(64)))
        assertEquals("pixel-avatar", sanitizeAvatarSeed("a".repeat(65)))
        assertEquals("a".repeat(64), sanitizeAvatarSeed("a".repeat(64) + " "))
        assertEquals("像素", sanitizeAvatarSeed("像素"))
        assertEquals(AVATAR_SEED_DEFAULT, sanitizeAvatarSeed("字".repeat(65)))
    }

    @Test
    fun `done effect derives icon offset and four particles from the latest done tick`() {
        val seen = mapOf("d1" to 10, "d2" to 12)
        assertNull(doneEffectFor(sceneBot("working", seen), 14, 32, 48, 16, 16))
        assertNull(doneEffectFor(sceneBot("done"), 14, 32, 48, 16, 16), "doneSeen 为空")
        // 年龄 = tick − doneSeen 的最大值：14 − 12 = 2 → 偏移循环第 3 项
        val effect = doneEffectFor(sceneBot("done", seen), 14, 32, 48, 16, 16)!!
        assertEquals(-1, effect.iconDy)
        // 图标水平居中 (32−16)/2 = 8、贴在帧顶上方 16；reach = 3 + 2×2 = 7；粒子 2×2 在图标四角外侧
        assertEquals(
            listOf(DoneParticle(-1, -26), DoneParticle(31, -26), DoneParticle(-1, 6), DoneParticle(31, 6)),
            effect.particles
        )
        // tick 早于 doneSeen：年龄至少为 0
        val fresh = doneEffectFor(sceneBot("done", seen), 5, 32, 48, 16, 16)!!
        assertEquals(0, fresh.iconDy)
        assertEquals(
            listOf(DoneParticle(3, -21), DoneParticle(27, -21), DoneParticle(3, 3), DoneParticle(27, 3)),
            fresh.particles
        )
        assertEquals(-2, doneEffectFor(sceneBot("done", seen), 17, 32, 48, 16, 16)!!.iconDy)
        assertEquals(0, doneEffectFor(sceneBot("done", seen), 16, 32, 48, 16, 16)!!.iconDy)
        assertEquals(0, doneEffectFor(sceneBot("done", seen), 9, 32, 48, 16, 16)!!.iconDy, "tick 早于 doneSeen 的最大值：年龄至少为 0")
        assertEquals(DONE_PARTICLE_SLOT, "status.done")
        assertEquals(listOf(0, -2, -1, 0), DONE_ICON_DY_CYCLE)
        assertEquals(2, DONE_PARTICLE_SIZE)
    }

    @Test
    fun `waiting bots indoors face the avatar in the same room and floor only`() {
        val avatar = AvatarDrawState(Cell(5, 7), "room-1")
        val bot = sceneBot("waiting", cell = Cell(5, 5), currentRoomId = "room-1", floorId = "floor")
        assertEquals("down", avatarFacingOverride(bot, avatar, "floor"), "化身的格子在小人下方")
        assertEquals("right", avatarFacingOverride(sceneBot("waiting", cell = Cell(5, 5), currentRoomId = "room-1"), avatar.copy(cell = Cell(8, 5)), "floor"))
        assertEquals("right", avatarFacingOverride(sceneBot("waiting", cell = Cell(5, 5), currentRoomId = "room-1"), avatar.copy(cell = Cell(6, 6)), "floor"), "两轴绝对值相等时 x 优先")
        assertNull(avatarFacingOverride(sceneBot("waiting", cell = Cell(5, 7), currentRoomId = "room-1"), avatar, "floor"), "同格没有方向")
        assertNull(avatarFacingOverride(sceneBot("working", cell = Cell(5, 5), currentRoomId = "room-1"), avatar, "floor"), "不是 waiting")
        assertNull(avatarFacingOverride(bot, null, "floor"), "没有化身")
        assertNull(avatarFacingOverride(bot, avatar.copy(roomId = null), "floor"), "化身在室外")
        assertNull(avatarFacingOverride(sceneBot("waiting", cell = Cell(5, 5), currentRoomId = "room-2"), avatar, "floor"), "不同房间")
        assertNull(avatarFacingOverride(sceneBot("waiting", cell = Cell(5, 5), currentRoomId = "room-1", floorId = "other"), avatar, "floor"), "不同楼层")
        assertNull(avatarFacingOverride(sceneBot("waiting", cell = null, currentRoomId = "room-1"), avatar, "floor"), "小人没有格")
        assertEquals("left", avatarFacingOverride(sceneBot("waiting", cell = Cell(9, 7), currentRoomId = "room-1"), avatar, "floor"))
        assertEquals("up", avatarFacingOverride(sceneBot("waiting", cell = Cell(5, 9), currentRoomId = "room-1"), avatar, "floor"))
    }

    @Test
    fun `butterflies hide in autumn and winter while other species always show`() {
        assertFalse(ambientVisibleInSeason("butterfly", Season.AUTUMN))
        assertFalse(ambientVisibleInSeason("butterfly", Season.WINTER))
        assertTrue(ambientVisibleInSeason("butterfly", Season.SPRING))
        assertTrue(ambientVisibleInSeason("butterfly", Season.SUMMER))
        assertTrue(ambientVisibleInSeason("butterfly", null), "没有季节信息按可见")
        for (season in Season.entries) {
            assertTrue(ambientVisibleInSeason("cat", season))
            assertTrue(ambientVisibleInSeason("dog", season))
            assertTrue(ambientVisibleInSeason("bird", season))
        }
    }
}
