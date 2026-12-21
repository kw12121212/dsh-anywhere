package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.PixelSceneTestkit.assertNormalizedEquals
import work.keepwriting.core.PixelSceneTestkit.assertNormalizedNotEquals
import work.keepwriting.core.PixelSceneTestkit.envelopeValue
import work.keepwriting.core.PixelSceneTestkit.fixturePath
import work.keepwriting.core.PixelSceneTestkit.json
import work.keepwriting.core.PixelSceneTestkit.jsonObj
import work.keepwriting.core.PixelSceneTestkit.loadExpected
import work.keepwriting.core.PixelSceneTestkit.loadExpectedAt
import work.keepwriting.core.PixelSceneTestkit.manifestEntry
import work.keepwriting.core.PixelSceneTestkit.readBytes
import work.keepwriting.core.PixelSceneTestkit.readJson
import work.keepwriting.core.PixelSceneTestkit.toJsonAny

/**
 * golden 快照断言（对齐 Electron src/main/scene/golden.test.ts）：
 * testdata/pixel-office/expected 的 13 份冻结快照是两端共用的真相源，比较前按 Unicode 码点键序规范化后逐项一致；
 * 实现与快照冲突时改实现、不改快照。
 */
class PixelSceneGoldenTest {
    private val spec: SceneSpec = PixelSceneTestkit.loadSceneSpec()
    private val atlas: Atlas = PixelSceneTestkit.loadAtlas()

    private fun specWithParam(partition: String, ruleId: String, param: String, value: Any?): SceneSpec =
        PixelSceneTestkit.specWithParam(partition, ruleId, param, value)

    /** 夹具来源清单登记的一组输入（state / live 取 value 信封，previousScene 解析成上一场景快照）。 */
    private class Fixture(val state: Json.Value?, val live: Json.Value?, val previous: PreviousSceneSnapshot?, val tick: Int)

    private fun fixtureOf(fixtureId: String): Fixture {
        // manifestEntry 在来源清单里查不到时直接抛错：每份快照的输入都已登记。
        val entry = manifestEntry(fixtureId)
        return Fixture(
            state = envelopeValue(entry.files.getValue("state")),
            live = entry.files["live"]?.let { envelopeValue(it) },
            previous = entry.files["previousScene"]?.let { parsePreviousScene(readJson(it)) },
            tick = entry.tick
        )
    }

    /** 夹具登记的上一场景原文（多 tick 断言拿它比对）。 */
    private fun previousSceneFile(fixtureId: String): Json.Value.Object =
        readJson(manifestEntry(fixtureId).files.getValue("previousScene")) as Json.Value.Object

    private fun build(fixture: Fixture, specOverride: SceneSpec = spec, state: Json.Value? = fixture.state): PixelBuiltScene =
        buildScene(specOverride, atlas, state, fixture.live, fixture.previous, fixture.tick)

    private fun sceneJson(scene: PixelBuiltScene): Json.Value.Object =
        PixelSceneTestkit.normalize(encodeScene(scene)) as Json.Value.Object

    private fun botsOf(scene: Json.Value.Object): List<Json.Value.Object> =
        (scene.members["bots"] as Json.Value.Array).items.map { it as Json.Value.Object }

    private fun ambientOf(scene: Json.Value.Object): List<Json.Value.Object> =
        (scene.members["ambient"] as Json.Value.Array).items.map { it as Json.Value.Object }

    private fun botOf(bots: List<Json.Value.Object>, botId: String): Json.Value.Object =
        bots.firstOrNull { (it.members["botId"] as Json.Value.StringValue).value == botId }
            ?: error("快照里没有 $botId")

    private fun textOf(obj: Json.Value.Object, key: String): String? = (obj.members[key] as? Json.Value.StringValue)?.value

    private fun boolOf(obj: Json.Value.Object, key: String): Boolean = (obj.members[key] as Json.Value.BoolValue).value

    private fun intOf(obj: Json.Value.Object, key: String): Int = ((obj.members[key] as Json.Value.NumberValue).raw).toInt()

    private fun cellOf(obj: Json.Value.Object, key: String = "cell"): String =
        (obj.members[key] as? Json.Value.Object)?.let { "${intOf(it, "x")},${intOf(it, "y")}" } ?: "null"

    private fun cellOfSceneBot(bot: SceneBot): String = bot.cell?.let { "${it.x},${it.y}" } ?: "null"

    // ---------------------------------------------------------------- home-resolution

    /** home-resolution：楼层与家的判定（model-home-resolution）。 */
    @Test
    fun homeResolutionMatchesFrozenSnapshot() {
        val expected = loadExpected("home-resolution")
        val model = buildSceneModel(spec, envelopeValue(fixturePath("home-resolution", "state")))
        val result = jsonObj(
            "floors" to model.floors.map { jsonObj("floorId" to it.floorId, "index" to it.index, "name" to it.name) },
            "homes" to model.homes.map {
                jsonObj("botId" to it.botId, "floorId" to it.floorId, "roomId" to it.roomId, "appliedStep" to it.appliedStep)
            }
        )
        assertNormalizedEquals(expected.result, result)
    }

    @Test
    fun homeResolutionHitsStepsOneOneTwoThreeTwoTwo() {
        val model = buildSceneModel(spec, envelopeValue(fixturePath("home-resolution", "state")))
        assertEquals(listOf(1, 1, 2, 3, 2, 2), model.homes.map { it.appliedStep })
    }

    @Test
    fun comparisonIsSensitiveToChangedRoomIdOrStep() {
        val expected = loadExpected("home-resolution")
        val model = buildSceneModel(spec, envelopeValue(fixturePath("home-resolution", "state")))
        val result = jsonObj(
            "floors" to model.floors.map { jsonObj("floorId" to it.floorId, "index" to it.index, "name" to it.name) },
            "homes" to model.homes.map {
                jsonObj("botId" to it.botId, "floorId" to it.floorId, "roomId" to it.roomId, "appliedStep" to it.appliedStep)
            }
        )
        @Suppress("UNCHECKED_CAST")
        val changed = toJsonAny(expected.result) as MutableMap<String, Any?>
        @Suppress("UNCHECKED_CAST")
        (changed["homes"] as List<MutableMap<String, Any?>>)[0]["roomId"] = "session-room-9"
        assertNormalizedNotEquals(json(changed), result, "改一个 roomId")
        @Suppress("UNCHECKED_CAST")
        val stepChanged = toJsonAny(expected.result) as MutableMap<String, Any?>
        @Suppress("UNCHECKED_CAST")
        (stepChanged["homes"] as List<MutableMap<String, Any?>>)[3]["appliedStep"] = 2
        assertNormalizedNotEquals(json(stepChanged), result, "改一个步数")
    }

    @Test
    fun keyOrderCarriesNoMeaningAndOutputKeysAreWrittenInCodepointOrder() {
        val model = buildSceneModel(spec, envelopeValue(fixturePath("home-resolution", "state")))
        val homes = model.homes.map {
            jsonObj("botId" to it.botId, "floorId" to it.floorId, "roomId" to it.roomId, "appliedStep" to it.appliedStep)
        }
        val floors = model.floors.map { jsonObj("floorId" to it.floorId, "index" to it.index, "name" to it.name) }
        assertEquals(listOf("botId", "floorId", "roomId", "appliedStep"), homes[0].members.keys.toList())
        assertEquals(listOf("floorId", "index", "name"), floors[0].members.keys.toList())
        // 只换键序的快照算一致。
        val reordered = jsonObj(
            "homes" to model.homes.map {
                jsonObj("roomId" to it.roomId, "floorId" to it.floorId, "botId" to it.botId, "appliedStep" to it.appliedStep)
            },
            "floors" to floors
        )
        assertNormalizedEquals(loadExpected("home-resolution").result, reordered)
    }

    @Test
    fun homeResolutionCoversRulesExistInTheSpec() {
        val expected = loadExpected("home-resolution")
        val registered = (spec.partitions["model"].orEmpty() + spec.partitions["serialization"].orEmpty()).map { it.id }.toSet()
        for (ruleId in expected.coversRules) assert(registered.contains(ruleId)) { "规格 model / serialization 分区缺少规则 $ruleId" }
    }

    @Test
    fun homeResolutionFixturesAndSnapshotAreUtf8WithoutBom() {
        val entry = manifestEntry("rule-home-resolution")
        val paths = entry.files.values + "testdata/pixel-office/expected/home-resolution.json"
        assertEquals(3, paths.size)
        for (path in paths) {
            val bytes = readBytes(path)
            val bom = bytes.size >= 3 && bytes[0] == 0xEF.toByte() && bytes[1] == 0xBB.toByte() && bytes[2] == 0xBF.toByte()
            assert(!bom) { "$path 不应带 UTF-8 BOM" }
        }
    }

    // ---------------------------------------------------------------- 完整冻结场景快照集

    /** 冻结场景夹具：快照路径与来源清单 id（electron-office-walk 冻结，pixel-town-scene-spec 按小镇布局重冻）。 */
    private class Frozen(val id: String, val manifestId: String, val expectedPath: String)

    private val frozenFixtures = listOf(
        // 被移出群的小人从南侧建筑工位沿路走回家的第一 tick
        Frozen("removed-from-room", "rule-removed-from-room", "testdata/pixel-office/expected/removed-from-room.json"),
        // 两个委派去同一栋建筑的小人下一格相同，后结算者单个 tick 内触发错位
        Frozen("same-cell-conflict", "rule-same-cell-conflict", "testdata/pixel-office/expected/same-cell-conflict.json"),
        // 跨街区委派的第一 tick，只走到相邻格、floorId 指向目标街区，不跳入口格
        Frozen("cross-block-delegation", "rule-cross-block-delegation", "testdata/pixel-office/expected/cross-block-delegation.json"),
        // 13 栋建筑覆盖同一条街道 12 栋与第二条街道、支路
        Frozen("over-12-rooms", "rule-over-12-rooms", "testdata/pixel-office/expected/over-12-rooms.json"),
        // 外观派生、降级与 Agent 小人，坐标随小镇布局重冻
        Frozen("main-bot-outfit", "rule-main-bot-outfit", "testdata/pixel-office/expected/main-bot-outfit.json"),
        Frozen("degrade-missing-fields", "rule-degrade-missing-fields", "testdata/pixel-office/expected/degrade-missing-fields.json"),
        Frozen("agent-sprite", "rule-agent-sprite", "testdata/pixel-office/expected/agent-sprite.json"),
        // 空闲踱步的 tick 1：奇数不起步、步数 1 首段不走、工位桌阻挡、走一步、连走与广场半径
        Frozen("idle-stroll", "rule-idle-stroll", "testdata/pixel-office/expected/idle-stroll.json"),
        // 环境生物的 tick 60：两个街区的狗与蝴蝶各自第三次步进，狗撞外墙留在 (6,18)、蝴蝶飞到 (13,16)；猫与鸟在长椅旁、树旁不动
        Frozen("ambient-actors", "rule-ambient-actors", "testdata/pixel-office/expected/ambient-actors.json"),
        // 村民互动的 tick 1：同建筑发言的听者面向说话者、说话者平局取方向表先者，新委派的静止小人转向目标建筑门格、旧委派沿用上一拍，
        // 三名等你处理的小人各走向不同的举手格
        Frozen("actor-interaction", "rule-actor-interaction", "testdata/pixel-office/expected/actor-interaction.json")
    )

    @Test
    fun everyFrozenSceneMatchesItsSnapshot() {
        for (frozen in frozenFixtures) {
            val expected = loadExpectedAt(frozen.expectedPath)
            val scene = build(fixtureOf(frozen.manifestId))
            assertNormalizedEquals(expected.result, encodeScene(scene), frozen.id)
        }
    }

    @Test
    fun streetGapRowsZeroMovesOnlyTheThirteenthRoomBot() {
        val frozen = sceneJson(build(fixtureOf("rule-over-12-rooms")))
        val changed = sceneJson(build(fixtureOf("rule-over-12-rooms"), specWithParam("layout", "layout-block-streets", "streetGapRows", 0)))
        assertNormalizedNotEquals(frozen, changed, "streetGapRows=0")
        val frozenBots = botsOf(frozen)
        val changedBots = botsOf(changed)
        val moved = changedBots.filterIndexed { index, bot -> cellOf(bot) != cellOf(frozenBots[index]) }.map { textOf(it, "botId") }
        assertEquals(listOf("session-bot-13"), moved)
        val frozenCell = botOf(frozenBots, "session-bot-13").members["cell"] as Json.Value.Object
        val changedCell = botOf(changedBots, "session-bot-13").members["cell"] as Json.Value.Object
        assertEquals(intOf(frozenCell, "x"), intOf(changedCell, "x"))
        assertEquals(intOf(frozenCell, "y") - 1, intOf(changedCell, "y"))
    }

    @Test
    fun gapWidthTwoShiftsTheNextBlockRightByOneColumn() {
        val frozen = sceneJson(build(fixtureOf("rule-cross-block-delegation")))
        val changed = sceneJson(build(fixtureOf("rule-cross-block-delegation"), specWithParam("layout", "layout-block-street", "gapWidth", 2)))
        assertNormalizedNotEquals(frozen, changed, "gapWidth=2")
        // sec-alpha 只有 x 等于 6 的一栋建筑，间距不影响它；sec-beta 的建筑从 x 等于 14 右移到 15。
        assertEquals(cellOf(botOf(botsOf(frozen), "session-bot-a")), cellOf(botOf(botsOf(changed), "session-bot-a")))
        val frozenBeta = botOf(botsOf(frozen), "session-bot-b").members["cell"] as Json.Value.Object
        val beta = botOf(botsOf(changed), "session-bot-b").members["cell"] as Json.Value.Object
        assertEquals(intOf(frozenBeta, "x") + 1, intOf(beta, "x"))
        assertEquals(intOf(frozenBeta, "y"), intOf(beta, "y"))
    }

    @Test
    fun unsupportedDoorWallThrowsWhenTheLayoutIsRead() {
        val error = assertThrows(SceneSpecError::class.java) {
            build(fixtureOf("rule-actor-interaction"), specWithParam("layout", "layout-door", "wall", "bottom-only"))
        }
        assertTrue(error.message?.contains("layout-door") == true, error.message)
    }

    // ---------------------------------------------------------------- 空闲踱步

    /** 从夹具登记的上一场景起逐 tick 推进到 until（含），返回末场景的编码；踱步是多 tick 行为，只看登记的那一 tick 不够。 */
    private fun strollTo(fixtureId: String, specOverride: SceneSpec, until: Int): Json.Value.Object {
        val fixture = fixtureOf(fixtureId)
        var previous = fixture.previous
        var last: PixelBuiltScene? = null
        for (tick in ((previous?.tick ?: -1) + 1)..until) {
            last = buildScene(specOverride, atlas, fixture.state, fixture.live, previous, tick)
            previous = PreviousSceneSnapshot(tick, last.bots, null)
        }
        return sceneJson(last ?: error("夹具 $fixtureId 没有推进到 tick $until"))
    }

    @Test
    fun idleStrollFrozenSnapshotFacts() {
        val bots = botsOf(sceneJson(build(fixtureOf("rule-idle-stroll"))))
        // 走一步的与连走的 moving 为假、朝向取踱步方向；广场 Bot 在半径内走一格
        for ((id, facing, cell) in listOf(Triple("idle-c-left-2", "left", "7,7"), Triple("idle-f-up-27", "up", "8,11"), Triple("idle-e-plaza-1", "left", "0,17"))) {
            val bot = botOf(bots, id)
            assertEquals(cell, cellOf(bot), id)
            assertEquals(false, boolOf(bot, "moving"), id)
            assertEquals(facing, textOf(bot, "facing"), id)
            assertEquals(0, intOf(bot, "waitTicks"), id)
            assertEquals("idle", textOf(bot, "status"), id)
        }
        // 奇数哈希、步数 1 首段不走、工位桌阻挡与另一房间的都留在工位
        for ((id, cell) in listOf("idle-a-up-2" to "8,2", "idle-b-stay-0" to "10,2", "idle-d-desk-5" to "10,7", "session-bot-c" to "8,21")) {
            assertEquals(cell, cellOf(botOf(bots, id)), id)
        }
    }

    @Test
    fun idleStrollWalksAgainAtTickTwoThenStaysUntilTheSegmentEnds() {
        val at2 = strollTo("rule-idle-stroll", spec, 2)
        assertEquals("8,10", cellOf(botOf(botsOf(at2), "idle-f-up-27")))
        for (tick in listOf(3, 20, 39)) {
            val at = botsOf(strollTo("rule-idle-stroll", spec, tick))
            for (bot in botsOf(at2)) assertEquals(cellOf(bot), cellOf(botOf(at, textOf(bot, "botId")!!)), "${textOf(bot, "botId")}@$tick")
        }
        // idle-b-stay-0 在段 0 是奇数，到 tick 40 换了哈希后起步，离开工位
        assertNotEquals("10,2", cellOf(botOf(botsOf(strollTo("rule-idle-stroll", spec, 40)), "idle-b-stay-0")))
    }

    @Test
    fun idleStrollResultsFollowTheSpecParameters() {
        // 段长 intervalTicks 由 40 改 41 后 tick 41 落在不同的段，踱步结果不再等于按冻结规则推进的结果
        assertNormalizedNotEquals(strollTo("rule-idle-stroll", spec, 41), strollTo("rule-idle-stroll", specWithParam("states", "states-idle-stroll", "intervalTicks", 41), 41), "intervalTicks=41")
        // 方向位段 directionShift 由 1 改 2 后起步方向改变，tick 1 的结果不再等于冻结快照
        assertNormalizedNotEquals(loadExpected("idle-stroll").result, build(fixtureOf("rule-idle-stroll"), specWithParam("states", "states-idle-stroll", "directionShift", 2)).let(::encodeScene), "directionShift=2")
        // 步数位段 stepsShift 由 3 改 6 后连走的 Bot 步数改变
        assertNormalizedNotEquals(strollTo("rule-idle-stroll", spec, 2), strollTo("rule-idle-stroll", specWithParam("states", "states-idle-stroll", "stepsShift", 6), 2), "stepsShift=6")
        // 哈希输入 hashInput 的分隔符改成实现不支持的取值时读踱步规则即抛错，不静默沿用旧输入
        val error = assertThrows(SceneSpecError::class.java) {
            build(fixtureOf("rule-idle-stroll"), specWithParam("states", "states-idle-stroll", "hashInput", "segmentIndex:botId"))
        }
        assertTrue(error.message?.contains("hashInput") == true, error.message)
    }

    // ---------------------------------------------------------------- 环境生物

    /** 从首帧（没有上一场景）起逐 tick 推进到 until（含），上一场景连同环境生物一起带下去；返回末场景。 */
    private fun simulateTo(fixtureId: String, specOverride: SceneSpec, until: Int): PixelBuiltScene {
        val fixture = fixtureOf(fixtureId)
        var previous: PreviousSceneSnapshot? = null
        var last: PixelBuiltScene? = null
        for (tick in 0..until) {
            last = buildScene(specOverride, atlas, fixture.state, fixture.live, previous, tick)
            previous = PreviousSceneSnapshot(tick, last.bots, last.ambient)
        }
        return last ?: error("夹具 $fixtureId 没有推进到 tick $until")
    }

    @Test
    fun ambientActorsFrozenSnapshotFacts() {
        val ambient = ambientOf(sceneJson(build(fixtureOf("rule-ambient-actors"))))
        fun one(id: String) = ambient.first { textOf(it, "id") == id }
        // 狗在 tick 40 走到 (6,18)、tick 60 撞外墙留在原格且朝向沿用 right；蝴蝶飞到 (13,16) 朝 up；猫在长椅旁 (2,21)、鸟在树旁 (1,23) 不动
        assertEquals(listOf("ambient-block-0-dog", "ambient-block-1-butterfly", "ambient-plaza-bird", "ambient-plaza-cat"), ambient.map { textOf(it, "id") })
        assertEquals("6,18", cellOf(one("ambient-block-0-dog")))
        assertEquals("right", textOf(one("ambient-block-0-dog"), "facing"))
        assertEquals(false, boolOf(one("ambient-block-0-dog"), "moving"))
        assertEquals("13,16", cellOf(one("ambient-block-1-butterfly")))
        assertEquals("up", textOf(one("ambient-block-1-butterfly"), "facing"))
        assertEquals(true, boolOf(one("ambient-block-1-butterfly"), "moving"))
        for ((id, cell) in listOf("ambient-plaza-cat" to "2,21", "ambient-plaza-bird" to "1,23")) {
            assertEquals(cell, cellOf(one(id)), id)
            assertEquals("down", textOf(one(id), "facing"), id)
            assertEquals(false, boolOf(one(id), "moving"), id)
        }
    }

    @Test
    fun ambientActorsSimulationFromTheFirstFrameReproducesTheRecordedPreviousScene() {
        val scene = build(fixtureOf("rule-ambient-actors"))
        val town = scene.layouts.values.first()
        val rules = readAmbientRules(spec)
        fun creature(id: String) = scene.ambient.first { it.id == id }
        // 锚点与上一场景自洽：猫在第一张长椅右一格、鸟在最近的树格、狗在支路列与主路交点
        assertEquals(Cell(2, 21), creature("ambient-plaza-cat").cell)
        assertEquals(Cell(1, 21), benchCells(town)[0])
        assertTrue(treeCells(town, rules).contains(Cell(1, 23)))
        assertFalse(creature("ambient-block-0-dog").cell == null)
        val recorded = previousSceneFile("rule-ambient-actors")
        assertEquals(59, ((recorded.members["tick"] as Json.Value.NumberValue).raw).toInt())
        // 从首帧模拟到 tick 59 的记录就是登记的上一场景，到 tick 60 就是冻结快照
        val at59 = simulateTo("rule-ambient-actors", spec, 59)
        val encoded59 = encodeScene(at59)
        assertNormalizedEquals(recorded.members["ambient"], encoded59.members["ambient"], "tick 59 的环境生物")
        assertNormalizedEquals(recorded.members["bots"], encoded59.members["bots"], "tick 59 的小人")
        assertNormalizedEquals(loadExpected("ambient-actors").result, encodeScene(simulateTo("rule-ambient-actors", spec, 60)))
    }

    @Test
    fun ambientActorsResultsFollowTheSpecParameters() {
        val frozen = loadExpected("ambient-actors").result
        // 步长 stepIntervalTicks 由 20 改 21 后 tick 60 不再是步进时刻，蝴蝶留在 (13,17)，快照不再等于冻结结果
        val slower = build(fixtureOf("rule-ambient-actors"), specWithParam("ambient", "ambient-behavior", "stepIntervalTicks", 21))
        assertNormalizedNotEquals(frozen, encodeScene(slower), "stepIntervalTicks=21")
        fun one(scene: PixelBuiltScene, id: String) = scene.ambient.first { it.id == id }
        assertEquals(Cell(13, 17), one(slower, "ambient-block-1-butterfly").cell)
        assertEquals(false, one(slower, "ambient-block-1-butterfly").moving)
        assertEquals(Cell(6, 18), one(slower, "ambient-block-0-dog").cell)
        assertEquals(false, one(slower, "ambient-block-0-dog").moving)
        // 哈希输入 hashInput 的分隔符由 : 改 @ 后步进方向改变，从首帧模拟到 tick 60 的结果不再等于冻结快照
        assertNormalizedNotEquals(frozen, encodeScene(simulateTo("rule-ambient-actors", specWithParam("ambient", "ambient-behavior", "hashInput", "ambientId@stepIndex"), 60)), "hashInput=@")
        // 方向表 directionOrder 换成 down,up,left,right 后同一个哈希落到另一个方向
        assertNormalizedNotEquals(frozen, encodeScene(build(fixtureOf("rule-ambient-actors"), specWithParam("ambient", "ambient-behavior", "directionOrder", "down,up,left,right"))), "directionOrder")
        // 街区物种循环 blockSpeciesCycle 由 dog,butterfly 改 butterfly,dog 后两个街区的生物对调、id 改变
        val swapped = build(fixtureOf("rule-ambient-actors"), specWithParam("ambient", "ambient-spawn", "blockSpeciesCycle", "butterfly,dog"))
        assertNormalizedNotEquals(frozen, encodeScene(swapped), "blockSpeciesCycle")
        assertEquals(listOf("ambient-block-0-butterfly", "ambient-block-1-dog", "ambient-plaza-bird", "ambient-plaza-cat"), swapped.ambient.map { it.id })
    }

    // ---------------------------------------------------------------- 村民互动

    private val waiters = listOf("bot-visitor", "bot-waiter-a", "bot-waiter-b")

    /** 从夹具登记的上一场景起逐 tick 推进到 until（含）；state 可以换一份（作答后去掉待处理项）。 */
    private fun advanceTo(until: Int, stateOverride: Json.Value? = null): PixelBuiltScene {
        val fixture = fixtureOf("rule-actor-interaction")
        var previous = fixture.previous
        var last: PixelBuiltScene? = null
        for (tick in 1..until) {
            last = buildScene(spec, atlas, stateOverride ?: fixture.state, fixture.live, previous, tick)
            previous = PreviousSceneSnapshot(tick, last.bots, last.ambient)
        }
        return last ?: error("夹具没有推进到 tick $until")
    }

    private fun bot(scene: PixelBuiltScene, botId: String): SceneBot = scene.bots.first { it.botId == botId }

    @Test
    fun actorInteractionFrozenFacts() {
        val scene = build(fixtureOf("rule-actor-interaction"))
        // 说话转向：发言者面向其他小人中人数最多的方向（1 比 1 平局按方向表取 right），两名听者面向 botId 码点最小的说话者
        assertEquals(Cell(8, 2), bot(scene, "bot-a-speaker").cell)
        assertEquals("right", bot(scene, "bot-a-speaker").facing)
        assertEquals(false, bot(scene, "bot-a-speaker").moving)
        assertEquals(Cell(10, 2), bot(scene, "bot-b-listener").cell)
        assertEquals("left", bot(scene, "bot-b-listener").facing)
        assertEquals(Cell(8, 7), bot(scene, "bot-c-listener").cell)
        assertEquals("up", bot(scene, "bot-c-listener").facing)
        // room-3 里没有人发言，也不在等你处理：朝向只来自新委派规则或沿用上一拍
        assertEquals("left", bot(scene, "bot-y-delegate-old").facing)
        // 新委派转向与 delegationStartedAt：startedAt 由 100 变 200 的静止小人面向目标建筑门格，仍是 200 的旧委派沿用上一拍
        assertEquals(Cell(16, 7), bot(scene, "bot-x-delegate-new").cell)
        assertEquals(false, bot(scene, "bot-x-delegate-new").moving)
        assertEquals("down", bot(scene, "bot-x-delegate-new").facing)
        assertEquals(200L, bot(scene, "bot-x-delegate-new").delegationStartedAt)
        assertEquals("room-3", bot(scene, "bot-x-delegate-new").currentRoomId)
        assertEquals(Cell(18, 7), bot(scene, "bot-y-delegate-old").cell)
        assertEquals(200L, bot(scene, "bot-y-delegate-old").delegationStartedAt)
        assertEquals(50L, bot(scene, "bot-visitor").delegationStartedAt)
        for (botId in listOf("bot-a-speaker", "bot-b-listener", "bot-c-listener", "bot-waiter-a", "bot-waiter-b")) {
            assertEquals(null, bot(scene, botId).delegationStartedAt, botId)
        }
    }

    @Test
    fun waitingBotsWalkToDistinctRaiseCells() {
        val scene = build(fixtureOf("rule-actor-interaction"))
        val room = scene.layouts.values.first().rooms.first { it.roomId == "room-2" }
        val targets = waiters.map { botId ->
            val waiter = bot(scene, botId)
            assertEquals("waiting", waiter.status, botId)
            assertEquals("room-2", waiter.currentRoomId, botId)
            waiter.targetCell!!
        }
        assertEquals(listOf("9,16", "7,16", "11,16"), targets.map { "${it.x},${it.y}" })
        assertEquals(3, targets.toSet().size)
        val furniture = roomFurnitureCells(room).map { "${it.x},${it.y}" }
        assertTrue(furniture.contains("9,15"))
        for (cell in targets) {
            assertTrue(cell.y != room.interior.y, "$cell")
            assertTrue(room.seats.none { it.x == cell.x && it.y == cell.y }, "$cell")
            assertTrue("${cell.x},${cell.y}" !in furniture, "$cell")
        }
        // 沿既有寻路走过去：访客还在路上（从访客位向右走了一步），另两人本 tick 走到举手格；朝向取位移方向
        assertEquals(Cell(8, 15), bot(scene, "bot-visitor").cell)
        assertEquals(true, bot(scene, "bot-visitor").moving)
        assertEquals("right", bot(scene, "bot-visitor").facing)
        assertEquals(Cell(7, 16), bot(scene, "bot-waiter-a").cell)
        assertEquals("left", bot(scene, "bot-waiter-a").facing)
        assertEquals(Cell(11, 16), bot(scene, "bot-waiter-b").cell)
        assertEquals("right", bot(scene, "bot-waiter-b").facing)
    }

    @Test
    fun waitingBotsSettleAtTheRaiseCellsAndReturnHomeOnceAnswered() {
        val settled = advanceTo(6)
        for (botId in waiters) {
            assertEquals("waiting", bot(settled, botId).status, botId)
            assertEquals(false, bot(settled, botId).moving, botId)
            assertEquals(0, bot(settled, botId).waitTicks, botId)
            assertEquals(bot(settled, botId).targetCell, bot(settled, botId).cell, botId)
        }
        assertEquals(Cell(9, 16), bot(settled, "bot-visitor").cell)
        // 作答：去掉 state.inbox 后三人不再等你处理，目标格回到原位并沿寻路走回
        @Suppress("UNCHECKED_CAST")
        val answered = toJsonAny(fixtureOf("rule-actor-interaction").state) as MutableMap<String, Any?>
        answered.remove("inbox")
        val answeredState = json(answered)
        val afterOne = advanceTo(1, answeredState)
        assertEquals(Cell(7, 15), bot(afterOne, "bot-visitor").targetCell)
        assertEquals(Cell(8, 16), bot(afterOne, "bot-waiter-a").targetCell)
        assertEquals(Cell(10, 16), bot(afterOne, "bot-waiter-b").targetCell)
        assertNotEquals("waiting", bot(afterOne, "bot-waiter-a").status)
        val home = advanceTo(8, answeredState)
        assertEquals(Cell(7, 15), bot(home, "bot-visitor").cell)
        assertEquals(false, bot(home, "bot-visitor").moving)
        assertEquals(Cell(8, 16), bot(home, "bot-waiter-a").cell)
        assertEquals(false, bot(home, "bot-waiter-a").moving)
        assertEquals(Cell(10, 16), bot(home, "bot-waiter-b").cell)
        assertEquals(false, bot(home, "bot-waiter-b").moving)
    }

    @Test
    fun actorInteractionResultsFollowTheSpecParameters() {
        val frozen = sceneJson(build(fixtureOf("rule-actor-interaction")))
        // 说话者平局方向表 directionOrder 换成 down,up,left,right 后发言者改朝下；听者面向说话者与方向表无关
        val changed = sceneJson(build(fixtureOf("rule-actor-interaction"), specWithParam("interaction", "interaction-speaking-turn", "directionOrder", "down,up,left,right")))
        assertNormalizedNotEquals(frozen, changed, "directionOrder")
        assertEquals("down", textOf(botOf(botsOf(changed), "bot-a-speaker"), "facing"))
        assertEquals("left", textOf(botOf(botsOf(changed), "bot-b-listener"), "facing"))
        assertEquals("up", textOf(botOf(botsOf(changed), "bot-c-listener"), "facing"))
        // 互动规则写成实现不支持的取值时构建场景即抛 SceneSpecError 并点名参数，不静默沿用
        val cases = listOf(
            Triple("interaction-waiting-raise", "exclude", "interior-only"),
            Triple("interaction-waiting-raise", "assignment", "waiting-bot-id-codepoint-desc"),
            Triple("interaction-facing-priority", "priority", "speaking,displacement,new-delegation,retain-previous"),
            Triple("interaction-delegation-turn", "newWhen", "startedAt-not-equal-previous"),
            Triple("interaction-speaking-turn", "listenerFacing", "away-from-speaker")
        )
        for ((ruleId, param, value) in cases) {
            val error = assertThrows(SceneSpecError::class.java, { build(fixtureOf("rule-actor-interaction"), specWithParam("interaction", ruleId, param, value)) }, "$ruleId.$param")
            assertTrue(error.message?.contains(param) == true, "$ruleId.$param 应点名参数：${error.message}")
        }
    }
}
