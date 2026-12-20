package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.PixelSceneTestkit.baseState
import work.keepwriting.core.PixelSceneTestkit.bot
import work.keepwriting.core.PixelSceneTestkit.changed
import work.keepwriting.core.PixelSceneTestkit.idleLive
import work.keepwriting.core.PixelSceneTestkit.json
import work.keepwriting.core.PixelSceneTestkit.manifestEntry
import work.keepwriting.core.PixelSceneTestkit.readJson
import work.keepwriting.core.PixelSceneTestkit.room
import work.keepwriting.core.PixelSceneTestkit.work

/**
 * 场景构建与逐 tick 推进（对齐 Electron src/main/scene/states.test.ts 的场景级用例；
 * 冻结快照的逐项比对在 PixelSceneGoldenTest）。
 */
class PixelSceneBuildTest {
    private val spec: SceneSpec = PixelSceneTestkit.loadSceneSpec()
    private val atlas: Atlas = PixelSceneTestkit.loadAtlas()
    private val doneTicks: Int = spec.int("states", "states-done", "doneTicks")
    private val doneStatus: String = spec.string("states", "states-done", "doneStatus")

    private fun sceneOf(
        state: Json.Value.Object,
        live: Json.Value.Object? = idleLive(),
        previous: PreviousSceneSnapshot? = null,
        tick: Int = 0
    ): PixelBuiltScene = buildScene(spec, atlas, state, live, previous, tick)

    private fun botOf(scene: PixelBuiltScene, botId: String = "b"): SceneBot =
        scene.bots.firstOrNull { it.botId == botId } ?: error("场景里没有 $botId")

    private fun statusOf(state: Json.Value.Object, live: Json.Value.Object? = idleLive()): String = botOf(sceneOf(state, live)).status

    /** 从夹具登记的上一场景起逐 tick 推进到 until（含），返回每一 tick 的场景。 */
    private fun advance(fixtureId: String, until: Int): List<PixelBuiltScene> {
        val entry = manifestEntry(fixtureId)
        val state = PixelSceneTestkit.envelopeValue(entry.files.getValue("state"))
        val live = entry.files["live"]?.let { PixelSceneTestkit.envelopeValue(it) }
        var previous = entry.files["previousScene"]?.let { parsePreviousScene(readJson(it)) }
        val scenes = ArrayList<PixelBuiltScene>()
        for (tick in 1..until) {
            val scene = buildScene(spec, atlas, state, live, previous, tick)
            scenes.add(scene)
            previous = PreviousSceneSnapshot(tick, scene.bots, scene.ambient)
        }
        return scenes
    }

    @Test
    fun firstFramePlacesBotsOnTheirSeatsWithoutMoving() {
        val bot = botOf(sceneOf(baseState()))
        // 小镇布局：r1 是 s1 街区（广场右侧首个街区）的北侧建筑，工位在 (8,2)。
        assertEquals(listOf("idle", Cell(8, 2), Cell(8, 2), false, 0, false, "down"), listOf(bot.status, bot.cell, bot.targetCell, bot.moving, bot.waitTicks, bot.speaking, bot.facing))
        assertEquals(listOf("s1", "r1", "r1", listOf("r1")), listOf(bot.floorId, bot.homeRoomId, bot.currentRoomId, bot.memberRoomIds))
        assertEquals(emptyMap<String, Int>(), bot.doneSeen)
        assertEquals(0, sceneOf(baseState()).tick)
    }

    @Test
    fun botRecordsHaveExactlyFourteenFieldsAndAgentsSix() {
        val scene = sceneOf(baseState())
        val encoded = encodeScene(scene)
        // 字段集合恰等于规格登记的字段（states-scene-bot-shape / states-scene-agent-shape）
        val registered = spec.list("states", "states-scene-bot-shape", "fields")
        val bot = (encoded.members["bots"] as Json.Value.Array).items[0] as Json.Value.Object
        assertEquals(registered.sortedWith(CodepointOrder), bot.members.keys.toList())
        assertEquals(14, bot.members.size)
        assertEquals(spec.list("states", "states-scene-agent-shape", "fields").sortedWith(CodepointOrder), sampleAgentKeys())
        assertEquals(6, sampleAgentKeys().size)
        // 小人按 botId 码点升序
        assertEquals(listOf("b", "x"), scene.bots.map { it.botId })
        // 名册外的成员 x 坐在 r2 的工位上：r2 在下一个街区 s2（街区左边界 x 等于 14）的北侧建筑里。
        assertEquals(Cell(16, 2), botOf(scene, "x").cell)
        assertEquals("s2", botOf(scene, "x").floorId)
        assertEquals(listOf("agents", "ambient", "bots", "floors", "tick"), encoded.members.keys.toList())
    }

    private fun sampleAgentKeys(): List<String> {
        val state = baseState().changed { it["agents"] = listOf(mapOf("id" to "a1")) }
        val encoded = encodeScene(sceneOf(state))
        return ((encoded.members["agents"] as Json.Value.Array).items[0] as Json.Value.Object).members.keys.toList()
    }

    @Test
    fun agentSpritesSitInThePlazaAfterTheOpenFloorBots() {
        val state = baseState().changed { it["agents"] = listOf(mapOf("id" to "a2", "name" to "甲"), mapOf("id" to "a1")) }
        val live = idleLive().changed { it.work()["agents"] = mapOf("a1" to mapOf<String, Any?>()) }
        val scene = sceneOf(state, live)
        assertEquals(listOf("a1", "a2"), scene.agents.map { it.agentId })
        // Agent 按 agentId 码点升序接着开放区 Bot 的序号坐广场工位；working 的 Agent 只在 live.work.agents 里
        assertEquals(Cell(1, 7), scene.agents[0].cell)
        assertEquals(Cell(3, 7), scene.agents[1].cell)
        assertEquals("open-floor", scene.agents[0].floorId)
        assertEquals("working", scene.agents[0].status)
        assertEquals("idle", scene.agents[1].status)
    }

    @Test
    fun withoutActiveDelegationsTheSceneIsIndependentOfTheTick() {
        assertEquals(encodeScene(sceneOf(baseState(), idleLive(), null, 99)).members["bots"], encodeScene(sceneOf(baseState())).members["bots"])
        assertEquals(99, sceneOf(baseState(), idleLive(), null, 99).tick)
    }

    @Test
    fun mergedFullObjectWithNullLiveReadsLiveKeysFromState() {
        val merged = baseState().changed {
            it["work"] = mapOf("bots" to mapOf("b" to mapOf("roomId" to "r1")), "rooms" to mapOf("r1" to listOf(mapOf("botId" to "b", "speaking" to true))), "delegations" to mapOf<String, Any?>(), "paused" to listOf<Any?>(), "approvals" to listOf<Any?>())
        }
        val bot = botOf(sceneOf(merged, live = null))
        assertEquals(listOf("working", true), listOf(bot.status, bot.speaking))
    }

    @Test
    fun currentRoomPrefersTheWorkRoomAndVisitorsTakeTheTopRowInCodepointOrder() {
        // 优先取 live.work.bots 的 roomId，不是成员时坐访客位；访客位从建筑内部最上一行起按 x 递增：r2 的内部左上角是 (15,1)。
        val visitor = sceneOf(baseState(), idleLive().changed { it.work()["bots"] = mapOf("b" to mapOf("roomId" to "r2")) })
        assertEquals(listOf("r2", "s2", "r1"), listOf(botOf(visitor).currentRoomId, botOf(visitor).floorId, botOf(visitor).homeRoomId))
        assertEquals(Cell(15, 1), botOf(visitor).cell)
        // roomId 指向不存在的房间时落到家
        assertEquals("r1", botOf(sceneOf(baseState(), idleLive().changed { it.work()["bots"] = mapOf("b" to mapOf("roomId" to "no-such-room")) })).currentRoomId)
        // 多个访客按 botId 码点升序依次占访客位
        val twoVisitors = baseState().changed { it["bots"] = (it["bots"] as List<Any?>) + listOf(mapOf("id" to "a")) }
        val scene = sceneOf(twoVisitors, idleLive().changed { it.work()["bots"] = mapOf("b" to mapOf("roomId" to "r2"), "a" to mapOf("roomId" to "r2")) })
        assertEquals(listOf(Cell(15, 1), Cell(16, 1)), listOf(botOf(scene, "a").cell, botOf(scene, "b").cell))
    }

    @Test
    fun sceneIsAPureFunctionOfItsInputsAndTick() {
        val state = baseState().changed { it["inbox"] = mapOf("items" to listOf(mapOf("botId" to "b"))) }
        val live = idleLive().changed { it.work()["rooms"] = mapOf("r1" to listOf(mapOf("botId" to "b", "speaking" to true))) }
        val first = sceneOf(state, live, null, 3)
        val second = sceneOf(json(PixelSceneTestkit.toJsonAny(state)) as Json.Value.Object, json(PixelSceneTestkit.toJsonAny(live)) as Json.Value.Object, null, 3)
        assertEquals(encodeScene(first), encodeScene(second))
        assertEquals(first.layouts.keys.toList(), second.layouts.keys.toList())
        // 每个楼层键各贴一份只差 floorId 标签的同一个小镇布局
        assertEquals(listOf("s1", "s2", "open-floor"), first.layouts.keys.toList())
        assertEquals(Cell(8, 2), first.layouts.getValue("open-floor").rooms.first { it.roomId == "r1" }.seats[0].let { Cell(it.x, it.y) })
        assertTrue(first.layouts.values.all { it.cells === first.layouts.getValue("s1").cells })
        assertNotEquals("s1", first.layouts.getValue("open-floor").floorId)
    }

    @Test
    fun doneIsTrackedThroughDoneSeenAcrossTicks() {
        val done = idleLive().changed {
            it.work()["delegations"] = mapOf("r1" to listOf(mapOf("id" to "d1", "botId" to "b", "status" to doneStatus, "startedAt" to 1)))
        }
        // 首次观察到的 done 委派记下当前 tick，并在 doneTicks 内保持完成
        val first = botOf(sceneOf(baseState(), done, null, 5))
        assertEquals("done", first.status)
        assertEquals(mapOf("d1" to 5), first.doneSeen)
        fun withSeen(seen: Map<String, Int>): PreviousSceneSnapshot =
            PreviousSceneSnapshot(5, sceneOf(baseState(), done, null, 5).bots.map { if (it.botId == "b") it.copy(doneSeen = seen) else it }, null)
        // 首次观察 tick 取自上一场景：差值小于 doneTicks 才算完成，否则落到后续状态
        assertEquals("idle", botOf(sceneOf(baseState(), done, withSeen(mapOf("d1" to -doneTicks)), 0)).status)
        assertEquals("done", botOf(sceneOf(baseState(), done, withSeen(mapOf("d1" to 1 - doneTicks)), 0)).status)
        // doneSeen 只保留当前仍为 done 的委派
        assertEquals(mapOf("d1" to 1 - doneTicks), botOf(sceneOf(baseState(), done, withSeen(mapOf("d0" to -1, "d1" to 1 - doneTicks)), 0)).doneSeen)
        val stopped = idleLive().changed {
            it.work()["delegations"] = mapOf("r1" to listOf(mapOf("id" to "d1", "botId" to "b", "status" to "stopped", "startedAt" to 1)))
        }
        val gone = botOf(sceneOf(baseState(), stopped, withSeen(mapOf("d1" to -1)), 0))
        assertEquals(emptyMap<String, Int>(), gone.doneSeen)
        assertEquals("idle", gone.status)
        // 完成的优先级低于工作中：同时有活动委派时显示工作中
        val both = idleLive().changed {
            it.work()["delegations"] = mapOf(
                "r1" to listOf(
                    mapOf("id" to "d1", "botId" to "b", "status" to doneStatus, "startedAt" to 1),
                    mapOf("id" to "d2", "botId" to "b", "status" to "running", "startedAt" to 2)
                )
            )
        }
        assertEquals("working", statusOf(baseState(), both))
    }

    private fun assertStepsAlongAdjacentWalkableCells(scenes: List<PixelBuiltScene>, botId: String, target: Cell) {
        val town = scenes.first().layouts.values.first()
        var previousCell: Cell? = null
        for (scene in scenes) {
            val bot = botOf(scene, botId)
            val cell = bot.cell ?: error("$botId 不应没有格")
            assertTrue(isWalkable(town, cell.x, cell.y), "$botId 走到不可走格 $cell")
            // 每个 tick 至多走一格（留在原格是等待或已到达，不要求移动）
            if (previousCell != null && cell != previousCell) {
                assertEquals(1, manhattan(previousCell, cell), "$botId 从 $previousCell 到 $cell 不是逐格相邻")
            }
            previousCell = cell
        }
        assertEquals(target, previousCell)
        assertFalse(scenes.last().bots.first { it.botId == botId }.moving)
    }

    @Test
    fun crossBlockDelegationWalksTheRoadAndSwitchesFloorOnTheFirstMovingTick() {
        val scenes = advance("rule-cross-block-delegation", 40)
        val town = scenes.first().layouts.values.first()
        // 第 1 拍只走到相邻一格（从工位 (8,2) 到 (9,2)），floorId 已指向目标街区，不跳入口格
        assertEquals(Cell(9, 2), botOf(scenes[0], "session-bot-a").cell)
        assertEquals("sec-beta", botOf(scenes[0], "session-bot-a").floorId)
        assertEquals("sec-alpha", scenes[0].model.roomById.getValue("session-room-1").floorId)
        assertEquals("sec-beta", scenes[0].model.roomById.getValue("session-room-2").floorId)
        assertEquals(Cell(15, 1), botOf(scenes[0], "session-bot-a").targetCell)
        assertEquals("working", botOf(scenes[0], "session-bot-a").status)
        assertEquals(300L, botOf(scenes[0], "session-bot-a").delegationStartedAt)
        assertStepsAlongAdjacentWalkableCells(scenes, "session-bot-a", Cell(15, 1))
        // 到达后 floorId 指向目标街区
        assertEquals("sec-beta", scenes.last().bots.first { it.botId == "session-bot-a" }.floorId)
    }

    @Test
    fun removedMemberWalksHomeAlongTheRoad() {
        val scenes = advance("rule-removed-from-room", 30)
        // 被移出群的小人从南侧建筑工位出发走回家（目标回到自己所在房间的工位）
        assertEquals(Cell(10, 2), botOf(scenes[0], "session-bot-b").targetCell)
        assertEquals("session-room-1", botOf(scenes[0], "session-bot-b").currentRoomId)
        assertStepsAlongAdjacentWalkableCells(scenes, "session-bot-b", Cell(10, 2))
    }

    @Test
    fun sameCellConflictNeverSharesACellAndBothArrive() {
        val scenes = advance("rule-same-cell-conflict", 40)
        for (scene in scenes) {
            val cells = scene.bots.mapNotNull { it.cell }
            assertEquals(cells.size, cells.toSet().size, "tick ${scene.tick} 有小人同格：$cells")
        }
        assertStepsAlongAdjacentWalkableCells(scenes, "session-bot-a", Cell(7, 10))
        assertStepsAlongAdjacentWalkableCells(scenes, "session-bot-b", Cell(8, 10))
    }

    @Test
    fun sameTickRebuildKeepsAStrollerWhereItIs() {
        val first = sceneOf(baseState(), idleLive(), null, 1)
        // 上一拍：b 空闲、离开了工位停在允许格 (8,4)（踱步资格成立）
        val strolling = first.bots.map { if (it.botId == "b") it.copy(cell = Cell(8, 4), facing = "left", moving = false, waitTicks = 0) else it }
        // 同 tick 重建（数据推送）：原样沿用上一拍的格与朝向，不转寻路、不被拉回工位
        val rebuilt = sceneOf(baseState(), idleLive(), PreviousSceneSnapshot(5, strolling, null), 5)
        val bot = botOf(rebuilt)
        assertEquals(listOf(Cell(8, 4), "left", false, 0), listOf(bot.cell, bot.facing, bot.moving, bot.waitTicks))
        // 下一 tick 按踱步规则决定走还是留：走也只走一格，朝向取踱步方向；留则保持在原格
        val next = botOf(sceneOf(baseState(), idleLive(), PreviousSceneSnapshot(5, strolling, null), 6))
        val plan = strollPlan(readIdleStrollRules(spec), "b", 6)
        val delta = DIRECTION_DELTAS.getValue(plan.direction)
        val expectedCell = if (plan.walking) Cell(8 + delta.x, 4 + delta.y) else Cell(8, 4)
        assertEquals(expectedCell, next.cell)
        assertEquals(if (plan.walking) plan.direction else "left", next.facing)
        assertFalse(next.moving)
    }

    @Test
    fun missingFieldsDegradeToIdleBotsAtTheirSeats() {
        for (state in listOf(null, json(42), json(emptyList<Any?>()))) {
            val scene = buildScene(spec, atlas, state, idleLive(), null, 0)
            assertEquals(emptyList<SceneBot>(), scene.bots)
            assertEquals(emptyList<SceneAgentSprite>(), scene.agents)
            assertEquals(listOf("open-floor"), scene.model.floors.map { it.floorId })
        }
    }

    @Test
    fun appearancesComeFromTheAtlasPerBotAndAgent() {
        val fixture = manifestEntry("rule-main-bot-outfit")
        val scene = buildScene(
            spec,
            atlas,
            PixelSceneTestkit.envelopeValue(fixture.files.getValue("state")),
            fixture.files["live"]?.let { PixelSceneTestkit.envelopeValue(it) },
            null,
            0
        )
        assertEquals(listOf("main", "book"), listOf(scene.appearanceOf("session-bot-main-1").outfit, scene.appearanceOf("session-bot-main-1").prop))
        assertEquals(listOf("main", "book"), listOf(scene.appearanceOf("session-bot-main-2").outfit, scene.appearanceOf("session-bot-main-2").prop))
        // session-bot-plain 的角色命中「运维」的帽子造型，没有道具
        assertEquals("hat", scene.appearanceOf("session-bot-plain").outfit)
        assertEquals(null, scene.appearanceOf("session-bot-plain").prop)
        val agents = sceneOf(baseState().changed { it["agents"] = listOf(mapOf("id" to "a1")) })
        assertEquals(agentAppearance(atlas, "a1"), agents.agentAppearanceOf("a1"))
    }
}
