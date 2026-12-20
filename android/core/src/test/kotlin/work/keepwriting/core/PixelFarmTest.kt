package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.PixelSceneTestkit.envelopeValue
import work.keepwriting.core.PixelSceneTestkit.fixturePath
import work.keepwriting.core.PixelSceneTestkit.loadAtlas
import work.keepwriting.core.PixelSceneTestkit.loadSceneSpec
import work.keepwriting.core.PixelSceneTestkit.readJson
import work.keepwriting.core.PixelSceneTestkit.readText
import work.keepwriting.core.PixelSceneTestkit.repoRoot
import java.io.File
import java.time.ZoneId
import java.time.ZonedDateTime

/**
 * 农场纯逻辑测试（移植 Electron farm-crops.test.ts / farm-map.test.ts / farm-harvest.test.ts）：
 * 作物模型的五态、时长分档、回退、排序、种类与菜园；农场地图几何、垄序与瓦片映射；收获状态、出货箱计数、可通行格与相邻候选；
 * 另覆盖 Android 点按寻路 planFarmPath 与本机已收获标记的解析 / 序列化。末尾读取跨端对齐夹具（testdata/pixel-office/farm/）逐例对比期望。
 */
class PixelFarmTest {
    private val spec: SceneSpec = loadSceneSpec()
    private val atlas: Atlas = loadAtlas()
    private val zone: ZoneId = ZoneId.of("Asia/Shanghai")

    companion object {
        private const val NOW = 1_760_000_000_000L
        private const val HOUR = 3_600_000L
        private const val DAY = 86_400_000L
        private const val SENTINEL = "SENTINEL-FARM-PRIVATE-5c1e"
        private val FARM_CASE_IDS = listOf("room-statuses-and-durations", "species-and-ordering", "private-garden", "goal-trees", "missing-and-malformed")
    }

    // —— 构造与取值 ——

    private fun member(value: Json.Value?, key: String): Json.Value? = (value as? Json.Value.Object)?.members?.get(key)
    private fun items(value: Json.Value?): List<Json.Value> = (value as? Json.Value.Array)?.items ?: emptyList()
    private fun str(value: Json.Value?): String? = (value as? Json.Value.StringValue)?.value

    private fun farmOf(input: String): FarmCrops {
        val o = Json.parse(input) as Json.Value.Object
        val now = (o.members["now"] as? Json.Value.NumberValue)?.raw?.toDoubleOrNull()?.toLong() ?: 0L
        return buildFarmCrops(o.members["rooms"], o.members["bots"], now)
    }

    private fun plotOf(farm: FarmCrops, roomId: String): FarmPlot? = farm.plots.firstOrNull { it.roomId == roomId }
    private fun cropsOf(farm: FarmCrops, roomId: String): List<FarmCrop> = plotOf(farm, roomId)?.crops ?: emptyList()
    private fun cropOf(farm: FarmCrops, roomId: String, id: String): FarmCrop = cropsOf(farm, roomId).first { it.id == id }
    private fun ids(crops: List<FarmCrop>): List<String> = crops.map { it.id }
    private fun formsOf(crops: List<FarmCrop>): List<String> = crops.map { it.form }
    private fun allCrops(farm: FarmCrops): List<FarmCrop> = farm.plots.flatMap { it.crops } + farm.garden
    private fun allTrees(farm: FarmCrops): List<FarmTree> = farm.plots.mapNotNull { it.tree }

    private val crop = { id: String, status: String, updatedAt: Long, species: String ->
        FarmCrop(id, species, status, if (status == "done") "mature" else "seedling", null, "key-$status", updatedAt)
    }
    private val tree = { FarmTree("leafy", "key-tree", false) }
    private fun plot(roomId: String, crops: List<FarmCrop>, withTree: FarmTree? = null) = FarmPlot(roomId, crops, withTree)
    private fun farm(plots: List<FarmPlot>, garden: List<FarmCrop> = emptyList()) = FarmCrops(plots, garden)
    private fun at(cell: Cell?): String = if (cell == null) "null" else "${cell.x},${cell.y}"
    private fun cellsOf(cells: List<Cell>): List<String> = cells.map { at(it) }
    private fun sorted(values: Set<String>): List<String> = values.sorted()

    /** 没有任何房间的最小布局：buildFarmLayout 与 orderedFarmPlots 只读 layout.rooms。 */
    private fun emptyLayout(): PixelFloorLayout =
        PixelFloorLayout(PixelLayoutRules(), "farm", 0, 0, emptyList(), emptyList(), emptyList(), PixelRect(0, 0, 0, 0), 0, ByteArray(0))

    private fun layoutOf(f: FarmCrops, order: List<String>): FarmLayout = buildFarmLayout(emptyLayout(), f, order)

    /** 本地日历日构造：注入固定时区，今天 / 昨天 / 跨月都用 java.time 构造。 */
    private fun local(year: Int, month0: Int, day: Int, hour: Int = 12): Long =
        ZonedDateTime.of(year, month0 + 1, day, hour, 0, 0, 0, zone).toInstant().toEpochMilli()

    private fun idsOf(items: List<FarmInteractable>): List<String> =
        items.map { if (it is FarmInteractable.Bin) "bin@${at(it.cell)}" else "${(it as FarmInteractable.Harvest).taskId}@${at(it.cell)}" }

    private fun interactables(layout: FarmLayout, plots: List<FarmPlot>, f: FarmCrops, harvested: Set<String>, now: Long, x: Int, y: Int): List<FarmInteractable> =
        farmAdjacentInteractables(layout, plots, f, harvested, now, Cell(x, y))

    // —— 常量与固定键 ——

    @Test
    fun cropSpeciesIsFixedTableAndThresholdsAreTheOnlyParameters() {
        assertEquals(listOf("wheat", "carrot", "tomato", "corn", "pumpkin", "radish"), CROP_SPECIES)
        assertEquals(3_600_000L, SEEDLING_UNTIL_MS)
        assertEquals(21_600_000L, SPROUT_UNTIL_MS)
        assertEquals(86_400_000L, WITHER_KEEP_MS)
        assertEquals(0.25, TREE_SAPLING_BELOW, 0.0)
        assertEquals(0.5, TREE_LEAFY_BELOW, 0.0)
        assertEquals(0.75, TREE_BLOSSOM_BELOW, 0.0)
    }

    @Test
    fun labelKeysAreFixedMappingsWithDistinctValues() {
        assertEquals(
            listOf("farmCropSeedling", "farmCropSprout", "farmCropLarge", "farmCropHeading", "farmCropMature", "farmCropYellowing", "farmCropWithered"),
            CROP_LABEL_KEYS.values.toList()
        )
        assertEquals(listOf("farmTreeSapling", "farmTreeLeafy", "farmTreeBlossom", "farmTreeFruiting"), TREE_LABEL_KEYS.values.toList())
        assertEquals(11, (CROP_LABEL_KEYS.values + TREE_LABEL_KEYS.values).toSet().size)
        for (key in CROP_LABEL_KEYS.values + TREE_LABEL_KEYS.values) assertFalse(Regex("[\\u4e00-\\u9fff]").containsMatchIn(key))
    }

    // —— 群任务：五态与 active 时长分档 ——

    @Test
    fun activeIsSplitByDurationSinceEffectiveStart() {
        val f = farmOf(
            """{"now":$NOW,"rooms":[{"id":"room-1","tasks":{
                "under-1h":{"status":"active","startedAt":${NOW - HOUR + 1}},
                "at-1h":{"status":"active","startedAt":${NOW - HOUR}},
                "under-6h":{"status":"active","startedAt":${NOW - 6 * HOUR + 1}},
                "at-6h":{"status":"active","startedAt":${NOW - 6 * HOUR}},
                "just-now":{"status":"active","startedAt":$NOW},
                "future":{"status":"active","startedAt":${NOW + 5 * DAY}},
                "days-old":{"status":"active","startedAt":${NOW - 3 * DAY}}
            }}]}"""
        )
        assertEquals(listOf("seedling", "sprout", "sprout", "large", "seedling", "seedling", "large"),
            listOf("under-1h", "at-1h", "under-6h", "at-6h", "just-now", "future", "days-old").map { cropOf(f, "room-1", it).form })
        for (id in listOf("under-1h", "at-1h", "under-6h", "at-6h", "just-now", "future", "days-old")) assertNull(cropOf(f, "room-1", id).marker)
    }

    @Test
    fun reviewBlockedDoneHaveFixedFormsAndMarkers() {
        val f = farmOf(
            """{"now":$NOW,"rooms":[{"id":"room-1","tasks":{
                "blocked":{"status":"blocked","startedAt":${NOW - 10 * HOUR}},
                "done":{"status":"done"},
                "review":{"status":"review"}
            }}]}"""
        )
        val review = cropOf(f, "room-1", "review")
        assertEquals("heading", review.form)
        assertEquals("farmCropHeading", review.labelKey)
        assertEquals("question", review.marker)
        assertEquals("review", review.status)
        val blocked = cropOf(f, "room-1", "blocked")
        assertEquals("yellowing", blocked.form)
        assertEquals("farmCropYellowing", blocked.labelKey)
        assertEquals("water", blocked.marker)
        assertEquals("blocked", blocked.status)
        val done = cropOf(f, "room-1", "done")
        assertEquals("mature", done.form)
        assertEquals("farmCropMature", done.labelKey)
        assertNull(done.marker)
        assertEquals("done", done.status)
    }

    @Test
    fun cancelledWithersAndDisappearsTwentyFourHoursAfterEffectiveUpdate() {
        val withered = farmOf(
            """{"now":$NOW,"rooms":[{"id":"room-1","tasks":{
                "still-there":{"status":"cancelled","startedAt":${NOW - 5 * DAY},"updatedAt":${NOW - DAY + 1}},
                "at-24h":{"status":"cancelled","startedAt":${NOW - 5 * DAY},"updatedAt":${NOW - DAY}},
                "long-gone":{"status":"cancelled","startedAt":${NOW - 5 * DAY},"updatedAt":${NOW - 2 * DAY}}
            }}]}"""
        )
        assertEquals(listOf("still-there"), ids(cropsOf(withered, "room-1")))
        assertEquals(FarmCrop("still-there", "pumpkin", "cancelled", "withered", null, "farmCropWithered", NOW - DAY + 1), cropOf(withered, "room-1", "still-there"))
        val cancelled = farmOf(
            """{"now":$NOW,"rooms":[{"id":"room-1","tasks":{
                "fresh":{"status":"cancelled","createdAt":${NOW - HOUR}},
                "old":{"status":"cancelled","createdAt":${NOW - DAY}}
            }}]}"""
        )
        assertEquals(listOf("fresh"), ids(cropsOf(cancelled, "room-1")))
        assertEquals(NOW - HOUR, cropOf(cancelled, "room-1", "fresh").updatedAt)
    }

    @Test
    fun missingOrUnknownRoomTaskStatusIs_ACTIVE() {
        val degraded = farmOf(
            """{"now":$NOW,"rooms":[{"id":"room-1","tasks":{
                "missing":{"startedAt":${NOW - 7 * HOUR}},
                "empty":{"status":"","startedAt":${NOW - 7 * HOUR}},
                "unknown":{"status":"paused","startedAt":${NOW - 7 * HOUR}},
                "numeric":{"startedAt":${NOW - 7 * HOUR},"status":42}
            }}]}"""
        )
        for (id in listOf("missing", "empty", "unknown", "numeric")) {
            assertEquals("large", cropOf(degraded, "room-1", id).form, id)
            assertEquals("active", cropOf(degraded, "room-1", id).status, id)
        }
    }

    @Test
    fun malformedItemsAreSkippedAndIdFallsBackToTheMappingKey() {
        val decoded = farmOf(
            """{"now":$NOW,"rooms":[{"id":"room-1","tasks":{
                "null-item":null,"array-item":[{"status":"done"}],"string-item":"done","number-item":7,
                "":{"status":"done"},"key-only":{"status":"done"},"key-vs-id":{"status":"done","id":"real-id"},"empty-id":{"status":"done","id":""}
            }}]}"""
        )
        // 空键且没有 id 的条目被跳过；key-only 取映射键；key-vs-id 取 obj.id；empty-id 的 id 是空串，回退到映射键
        assertEquals(listOf("empty-id", "key-only", "real-id"), ids(cropsOf(decoded, "room-1")))
    }

    @Test
    fun effectiveStartFallsBackFromStartedAtToCreatedAtToNowAndUpdateFromUpdatedAtToStart() {
        val f = farmOf(
            """{"now":$NOW,"rooms":[{"id":"room-1","tasks":{
                "started":{"status":"active","startedAt":${NOW - 4 * HOUR},"createdAt":${NOW - 9 * HOUR}},
                "created":{"status":"active","createdAt":${NOW - 2 * HOUR}},
                "queued":{"status":"active"},
                "string-start":{"status":"active","startedAt":"2026-01-01T00:00:00Z","createdAt":${NOW - 3 * HOUR}}
            }}]}"""
        )
        // 字符串的 startedAt 视作缺失，按 createdAt 排在 started 与 created 之间
        assertEquals(listOf("started", "string-start", "created", "queued"), ids(cropsOf(f, "room-1")))
        assertEquals(NOW - 4 * HOUR, cropOf(f, "room-1", "started").updatedAt)
        assertEquals(NOW - 2 * HOUR, cropOf(f, "room-1", "created").updatedAt)
        assertEquals(NOW, cropOf(f, "room-1", "queued").updatedAt)
        assertEquals(listOf("sprout", "sprout", "sprout", "seedling"), formsOf(cropsOf(f, "room-1")))
    }

    @Test
    fun zeroIsAFiniteTime() {
        val f = farmOf("""{"now":$NOW,"rooms":[{"id":"room-1","tasks":{"zero":{"status":"active","startedAt":0,"updatedAt":"x"}}}]}""")
        assertEquals("large", cropOf(f, "room-1", "zero").form)
        assertEquals(0L, cropOf(f, "room-1", "zero").updatedAt)
    }

    // —— 排序与 plots ——

    @Test
    fun cropsAreOrderedByEffectiveStartThenIdUtf16CodeUnits() {
        val f = farmOf(
            """{"now":$NOW,"rooms":[{"id":"room-1","tasks":{
                "a-2":{"status":"active","startedAt":${NOW - 3 * HOUR}},
                "aB":{"status":"active","startedAt":${NOW - HOUR}},
                "a-10":{"status":"active","startedAt":${NOW - 3 * HOUR}},
                "late":{"status":"active","startedAt":${NOW - 60000}},
                "ab":{"status":"active","startedAt":${NOW - HOUR}},
                "zz-earliest":{"status":"active","createdAt":${NOW - 9 * HOUR}}
            }}]}"""
        )
        assertEquals(listOf("zz-earliest", "a-10", "a-2", "aB", "ab", "late"), ids(cropsOf(f, "room-1")))
    }

    @Test
    fun plotsFollowRoomInputOrderAndKeepEmptyOnes() {
        val f = farmOf(
            """{"now":$NOW,"rooms":[
                {"id":"room-b","tasks":{}},null,{"id":"room-a","tasks":{"x":{"status":"done"}}},
                {"id":"","tasks":{}},"room-c",{"tasks":{"y":{"status":"done"}}},{"id":"room-c","tasks":[],"goal":null}
            ]}"""
        )
        assertEquals(listOf("room-b", "room-a", "room-c"), f.plots.map { it.roomId })
        assertEquals(FarmPlot("room-b", emptyList(), null), plotOf(f, "room-b"))
        assertEquals(listOf("x"), ids(cropsOf(f, "room-a")))
        assertEquals(FarmPlot("room-c", emptyList(), null), plotOf(f, "room-c"))
    }

    @Test
    fun nonObjectTasksYieldAnEmptyPlotWithoutThrowing() {
        val f = farmOf("""{"now":$NOW,"rooms":[{"id":"room-1","tasks":[{"status":"done"}]},{"id":"room-2","tasks":null},{"id":"room-3","tasks":"text"}]}""")
        for (roomId in listOf("room-1", "room-2", "room-3")) assertEquals(emptyList<FarmCrop>(), cropsOf(f, roomId))
    }

    @Test
    fun duplicateIdsAreKeptInInputOrderWhenTimesMatch() {
        val f = farmOf(
            """{"now":$NOW,"rooms":[{"id":"room-1","tasks":{
                "first":{"status":"done","id":"dup","startedAt":${NOW - HOUR}},
                "second":{"status":"review","id":"dup","startedAt":${NOW - HOUR}}
            }}]}"""
        )
        assertEquals(listOf("dup" to "done", "dup" to "review"), cropsOf(f, "room-1").map { it.id to it.status })
    }

    // —— 作物种类（FNV-1a 模 6；期望是独立手算的，不借实现） ——

    @Test
    fun speciesIsPickedFromTheFixedTableByIdHash() {
        val expected = listOf("task-1" to "wheat", "task-2" to "carrot", "task-3" to "tomato", "task-6" to "corn", "task-7" to "pumpkin", "task-0" to "radish")
        val tasks = expected.joinToString(",") { (id, _) -> "\"$id\":{\"status\":\"done\"}" }
        val f = farmOf("""{"now":$NOW,"rooms":[{"id":"room-1","tasks":{$tasks}}]}""")
        for ((id, species) in expected) assertEquals(species, cropOf(f, "room-1", id).species, id)
        assertEquals(CROP_SPECIES.toSet(), allCrops(f).map { it.species }.toSet())
    }

    @Test
    fun hashOnlyDependsOnTheIdItselfAndGardenUsesTheSameTable() {
        val expected = listOf("seedling-task" to "tomato", "review-task" to "corn", "blocked-task" to "radish", "done-task" to "carrot", "cancelled-task" to "wheat", "g-1" to "pumpkin")
        val tasks = expected.joinToString(",") { (id, _) -> "\"$id\":{\"status\":\"done\"}" }
        val gardenTasks = expected.joinToString(",") { (id, _) -> "{\"id\":\"$id\",\"status\":\"running\"}" }
        val f = farmOf("""{"now":$NOW,"rooms":[{"id":"room-1","tasks":{$tasks}}],"bots":[{"tasks":[$gardenTasks]}]}""")
        for ((id, species) in expected) {
            assertEquals(species, cropOf(f, "room-1", id).species, "plot $id")
            assertEquals(species, f.garden.first { it.id == id }.species, "garden $id")
        }
    }

    // —— 私聊菜园 ——

    @Test
    fun gardenMapsPrivateTaskStatuses() {
        val statuses = listOf("running", "waiting_work", "waiting_approval", "completed", "done", "failed", "stopped", "interrupted", "cancelled")
        val gardenTasks = statuses.map { s -> """{"id":"p-$s","status":"$s","startedAt":${NOW - 2 * HOUR}}""" }
        val f = farmOf("""{"now":$NOW,"bots":[{"tasks":[${gardenTasks.joinToString(",")}]}]}""")
        // 同一开始时间：按 id 的 UTF-16 码元序
        assertEquals(
            listOf("p-cancelled", "p-completed", "p-done", "p-failed", "p-interrupted", "p-running", "p-stopped", "p-waiting_approval", "p-waiting_work"),
            ids(f.garden)
        )
        assertEquals(listOf("cancelled", "done", "done", "cancelled", "cancelled", "active", "cancelled", "active", "active"), f.garden.map { it.status })
        assertEquals("sprout", f.garden.first { it.id == "p-running" }.form)
        assertEquals("mature", f.garden.first { it.id == "p-done" }.form)
        assertEquals("withered", f.garden.first { it.id == "p-failed" }.form)
    }

    @Test
    fun onlyTasksWithoutRoomIdGoToTheGarden() {
        val f = farmOf(
            """{"now":$NOW,"bots":[{"tasks":[
                {"id":"p-group","status":"running","roomId":"room-1","startedAt":${NOW - HOUR}},
                {"id":"p-empty","status":"running","roomId":"","startedAt":${NOW - HOUR}},
                {"id":"p-null","status":"running","roomId":null,"startedAt":${NOW - HOUR}},
                {"id":"p-number","status":"running","roomId":7,"startedAt":${NOW - HOUR}},
                {"id":"p-missing","status":"running","startedAt":${NOW - HOUR}}
            ]}]}"""
        )
        assertEquals(listOf("p-empty", "p-missing", "p-null", "p-number"), ids(f.garden))
    }

    @Test
    fun gardenSkipsUnknownStatusMissingIdAndMalformedItems() {
        val f = farmOf(
            """{"now":$NOW,"bots":[
                {"tasks":[{"status":"running","startedAt":${NOW - HOUR}},{"id":"p-unknown","status":"paused"},{"id":"p-ok","status":"running"},"text",null,{"id":"p-no-status"}]},
                {"tasks":"not-an-array"},
                null,
                {"tasks":[{"id":"p-late","status":"running","startedAt":${NOW - 60000}}]}
            ]}"""
        )
        // 统一按有效开始时间排序：p-late 的 startedAt 更早，排在没有开始时间的 p-ok 之前
        assertEquals(listOf("p-late", "p-ok"), ids(f.garden))
    }

    @Test
    fun gardenFallsBackToCreatedAtThenNow() {
        val f = farmOf(
            """{"now":$NOW,"bots":[{"tasks":[
                {"id":"p-created","status":"running","createdAt":${NOW - 10 * HOUR}},
                {"id":"p-queued","status":"running"}
            ]}]}"""
        )
        assertEquals(listOf("p-created", "p-queued"), ids(f.garden))
        assertEquals("large", f.garden[0].form)
        assertEquals(NOW - 10 * HOUR, f.garden[0].updatedAt)
        assertEquals("seedling", f.garden[1].form)
        assertEquals(NOW, f.garden[1].updatedAt)
    }

    @Test
    fun missingBotsYieldAnEmptyGarden() {
        assertEquals(emptyList<FarmCrop>(), farmOf("""{"now":$NOW,"rooms":[]}""").garden)
        assertEquals(emptyList<FarmCrop>(), farmOf("""{"now":$NOW,"bots":null,"rooms":[]}""").garden)
        assertEquals(emptyList<FarmCrop>(), farmOf("""{"now":$NOW,"bots":{"tasks":[]},"rooms":[]}""").garden)
    }

    // —— 目标果树 ——

    @Test
    fun goalTreeStagesProgressAndCompletion() {
        val f = farmOf(
            """{"now":$NOW,"rooms":[
                {"id":"r-none","tasks":{},"goal":null},
                {"id":"r-empty","tasks":{},"goal":{"title":"g","stages":[]}},
                {"id":"r-pending","tasks":{},"goal":{"title":"g","stages":[{"title":"a","status":"pending"},{"title":"b"}]}},
                {"id":"r-current-id","tasks":{},"goal":{"title":"g","current":"s2","stages":[{"id":"s1","title":"a","status":"done"},{"id":"s2","title":"b","status":"active"}]}},
                {"id":"r-current-title","tasks":{},"goal":{"objective":"g","current":"b","stages":[{"title":"a","status":"done"},{"title":"b","status":"active"}]}},
                {"id":"r-first-active","tasks":{},"goal":{"title":"g","current":"zzz","stages":[{"title":"a","status":"done"},{"title":"b","status":"active"}]}},
                {"id":"r-half","tasks":{},"goal":{"title":"g","stages":[{"title":"a","status":"passed"},{"title":"b","status":"pending"},{"title":"c","status":"pending"},{"title":"d","status":"pending"}]}},
                {"id":"r-all-done","tasks":{},"goal":{"title":"g","stages":[{"title":"a","status":"done"},{"title":"b","status":"done"}]}},
                {"id":"r-complete","tasks":{},"goal":{"title":"g","status":"complete","stages":[{"title":"a","status":"pending"}]}},
                {"id":"r-no-title","tasks":{},"goal":{"objective":"only"}},
                {"id":"r-untitled-stages","tasks":{},"goal":{"title":"g","stages":[{"status":"done"},null,{"title":"ok","status":"done"}]}}
            ]}"""
        )
        assertNull(plotOf(f, "r-none")!!.tree)
        assertEquals(FarmTree("sapling", "farmTreeSapling", false), plotOf(f, "r-empty")!!.tree)
        assertEquals(FarmTree("sapling", "farmTreeSapling", false), plotOf(f, "r-pending")!!.tree)
        // current 命中第 2 个（共 2 个）阶段：(1 + 1) / 2 = 1 → 满树结果
        assertEquals(FarmTree("fruiting", "farmTreeFruiting", false), plotOf(f, "r-current-id")!!.tree)
        assertEquals(FarmTree("fruiting", "farmTreeFruiting", false), plotOf(f, "r-current-title")!!.tree)
        assertEquals(FarmTree("fruiting", "farmTreeFruiting", false), plotOf(f, "r-first-active")!!.tree)
        assertEquals(FarmTree("leafy", "farmTreeLeafy", false), plotOf(f, "r-half")!!.tree)
        assertEquals(FarmTree("fruiting", "farmTreeFruiting", true), plotOf(f, "r-all-done")!!.tree)
        assertEquals(FarmTree("fruiting", "farmTreeFruiting", true), plotOf(f, "r-complete")!!.tree)
        assertEquals(FarmTree("sapling", "farmTreeSapling", false), plotOf(f, "r-no-title")!!.tree)
        assertEquals(FarmTree("fruiting", "farmTreeFruiting", true), plotOf(f, "r-untitled-stages")!!.tree)
    }

    @Test
    fun outputNeverCarriesTaskBodyText() {
        val f = farmOf(
            """{"now":$NOW,"bots":[{"tasks":[{"status":"running","goal":"$SENTINEL","id":"p1","notes":[{"text":"$SENTINEL"}],"progress":"$SENTINEL","result":"$SENTINEL","startedAt":${NOW - HOUR},"title":"$SENTINEL"}]}],
                "rooms":[{"id":"room-1","goal":{"current":"$SENTINEL","objective":"$SENTINEL","stages":[{"id":"$SENTINEL","title":"$SENTINEL"}],"status":"active","title":"$SENTINEL"},
                "tasks":{"t1":{"blocked":{"cause":"$SENTINEL"},"botId":"$SENTINEL","goal":"$SENTINEL","id":"t1","notes":[{"text":"$SENTINEL"}],"progress":"$SENTINEL","result":"$SENTINEL","startedAt":${NOW - 2 * HOUR},"status":"review"},
                          "t2":{"cancelled":true,"id":"t2","reason":"$SENTINEL","startedAt":${NOW - DAY},"status":"cancelled","title":"$SENTINEL","updatedAt":${NOW - 2 * DAY}}}}]}"""
        )
        assertFalse(encodeFarm(f).toString().contains(SENTINEL))
        assertFalse(f.toString().contains(SENTINEL))
    }

    // —— 入口路牌格（farm-map-entry-and-navigation） ——

    private fun fixtureIds(): List<String> =
        File(repoRoot(), "testdata/pixel-office/fixtures").listFiles { dir, name -> File(dir, name).isDirectory }!!
            .map { it.name }.filter { File(repoRoot(), fixturePath(it, "state")).exists() }.sorted()

    private fun layoutOfState(state: Json.Value?, live: Json.Value?): PixelFloorLayout =
        buildScene(spec, atlas, state, live, null, 0).layouts.values.first()

    @Test
    fun farmSignCellTakesTheEastEndOfTheFirstCorridorRowOrNothing() {
        val ids = fixtureIds()
        assertEquals(12, ids.size)
        var withRow = 0
        var withoutRow = 0
        for (fixtureId in ids) {
            val livePath = File(repoRoot(), fixturePath(fixtureId, "live"))
            val layout = layoutOfState(envelopeValue(fixturePath(fixtureId, "state")), if (livePath.exists()) envelopeValue(fixturePath(fixtureId, "live")) else null)
            val row = layout.corridorRows.firstOrNull()
            if (row == null) {
                withoutRow++
                assertNull(farmSignCell(layout), fixtureId)
            } else {
                withRow++
                assertEquals(Cell(row.xTo, row.y), farmSignCell(layout), fixtureId)
            }
        }
        assertEquals(12, withRow + withoutRow)
        assertTrue(withRow > 0)
    }

    @Test
    fun farmSignCellIsNullWithoutRowOrOutOfTown() {
        val layout = layoutOfState(envelopeValue(fixturePath("simple-packing", "state")), null)
        fun variant(width: Int, height: Int, vararg rows: PixelCorridorRow): PixelFloorLayout = PixelFloorLayout(
            layout.rules, layout.floorId, width, height, layout.rooms, layout.corridorColumns, rows.toList(), layout.openArea, layout.openSeatCount, layout.cells
        )
        assertNull(farmSignCell(variant(layout.width, layout.height)))
        assertNull(farmSignCell(variant(layout.width, layout.height, PixelCorridorRow(0, layout.width, 3))))
        assertNull(farmSignCell(variant(layout.width, layout.height, PixelCorridorRow(0, 2, layout.height))))
        assertNull(farmSignCell(variant(layout.width, layout.height, PixelCorridorRow(0, -1, 3))))
        assertNull(farmSignCell(variant(layout.width, layout.height, PixelCorridorRow(0, 2, -4))))
        // 边界内：最东一列与最下一行仍算在范围内
        assertEquals(Cell(layout.width - 1, layout.height - 1), farmSignCell(variant(layout.width, layout.height, PixelCorridorRow(0, layout.width - 1, layout.height - 1))))
    }

    // —— 垄序同建筑顺序 ——

    /**
     * 两个街区，且 roomId 的全局码点序与街区顺序相反：分组顺序是乙（sec-b）在前、甲（sec-a）在后。
     * 建筑顺序是 未归组 → 乙 → 甲，即 room-open、room-a、room-c、room-b、room-d、room-empty；
     * 而 layout.rooms 的全局 roomId 序是 room-a、room-b、room-c、room-d、room-empty、room-open。
     */
    private fun twoBlocks(): PixelBuiltScene {
        val members = mapOf("room-a" to "m-a", "room-c" to "m-c", "room-b" to "m-b", "room-d" to "m-d", "room-empty" to "m-e", "room-open" to "m-o")
        val sections = """[{"id":"sec-b","name":"乙"},{"id":"sec-a","name":"甲"}]"""
        val rooms = listOf(
            """{"id":"room-a","members":["m-a"],"sectionId":"sec-b","sessionId":"room-a"}""",
            """{"id":"room-c","members":["m-c"],"sectionId":"sec-b","sessionId":"room-c"}""",
            """{"id":"room-b","members":["m-b"],"sectionId":"sec-a","sessionId":"room-b"}""",
            """{"id":"room-d","members":["m-d"],"sectionId":"sec-a","sessionId":"room-d"}""",
            """{"id":"room-empty","members":["m-e"],"sectionId":"sec-a","sessionId":"room-empty"}""",
            """{"id":"room-open","members":["m-o"],"sectionId":null,"sessionId":"room-open"}"""
        )
        val bots = members.entries.joinToString(",") { """{"id":"${it.value}","name":"Bot ${it.value}","sectionId":null,"sessionId":"${it.value}","role":"工程师"}""" }
        val state = Json.parse("""{"mainBotIds":[],"sections":$sections,"rooms":[${rooms.joinToString(",")}],"bots":[$bots],"agents":[]}""")
        return buildScene(spec, atlas, state, null, null, 0)
    }

    @Test
    fun farmBuildingOrderFollowsBlocksThenRoomIdCodepoints() {
        val scene = twoBlocks()
        val layout = scene.layouts.values.first()
        assertEquals(listOf("room-a", "room-b", "room-c", "room-d", "room-empty", "room-open"), layout.rooms.map { it.roomId })
        val order = farmBuildingOrder(scene.model)
        assertEquals(listOf("room-open", "room-a", "room-c", "room-b", "room-d", "room-empty"), order)
        assertNotEquals(layout.rooms.map { it.roomId }, order)
        assertEquals(order, buildingIndexMap(layout, scene).keys.toList())
    }

    @Test
    fun orderedFarmPlotsKeepsEmptyPlotsAndAppendsExtraRoomsInInputOrder() {
        val scene = twoBlocks()
        val layout = scene.layouts.values.first()
        val order = farmBuildingOrder(scene.model)
        val input = listOf(plot("room-d", listOf(crop("t", "done", 0, "wheat"))), plot("room-a", listOf(crop("t", "done", 0, "wheat"))), plot("room-x", listOf(crop("t", "done", 0, "wheat"))), plot("room-c", listOf(crop("t", "done", 0, "wheat"))), plot("room-b", listOf(crop("t", "done", 0, "wheat"))), plot("room-empty", emptyList()))
        val snapshot = input.map { it.roomId }
        val ordered = orderedFarmPlots(layout, farm(input), order)
        assertEquals(listOf("room-a", "room-c", "room-b", "room-d", "room-empty", "room-x"), ordered.map { it.roomId })
        assertEquals(emptyList<FarmCrop>(), ordered.first { it.roomId == "room-empty" }.crops)
        assertSame(input[1], ordered[0])
        assertEquals(snapshot, input.map { it.roomId })
    }

    @Test
    fun orderingByLayoutRoomsWouldGiveADifferentOrder() {
        val scene = twoBlocks()
        val layout = scene.layouts.values.first()
        val order = farmBuildingOrder(scene.model)
        val f = farm(listOf("room-d", "room-a", "room-c", "room-b").map { plot(it, listOf(crop("t", "done", 0, "wheat"))) })
        val byLayoutRooms = layout.rooms.map { it.roomId }.filter { roomId -> f.plots.any { it.roomId == roomId } }
        assertEquals(listOf("room-a", "room-b", "room-c", "room-d"), byLayoutRooms)
        assertEquals(listOf("room-a", "room-c", "room-b", "room-d"), orderedFarmPlots(layout, f, order).map { it.roomId })
    }

    @Test
    fun roomsOnlyInTheLayoutArePlacedAfterKnownBuildingsByCodepoints() {
        fun box(roomId: String) = PixelRoomBox(roomId, 0, 0, 3, 3, PixelRect(1, 1, 1, 1), Cell(1, 2), emptyList())
        val layout = PixelFloorLayout(PixelLayoutRules(), "f", 0, 0, listOf("room-z", "room-k", "room-a").map(::box), emptyList(), emptyList(), PixelRect(0, 0, 0, 0), 0, ByteArray(0))
        val f = farm(listOf("room-x", "room-k", "room-z", "room-a").map { plot(it, listOf(crop("t", "done", 0, "wheat"))) })
        assertEquals(listOf("room-a", "room-k", "room-z", "room-x"), orderedFarmPlots(layout, f, listOf("room-a")).map { it.roomId })
    }

    // —— 农场几何（确定性） ——

    private fun n(roomId: String, count: Int, withTree: FarmTree? = null) =
        plot(roomId, List(count) { crop("t-$roomId-$it", "active", 0, "wheat") }, withTree)

    @Test
    fun houseBinAndGardenAreFixedAndEachPlotTakesTwoRows() {
        val few = buildFarmLayout(emptyLayout(), farm(listOf(n("r-1", 2), n("r-2", 0, tree()), n("r-3", 3))), listOf("r-1", "r-2", "r-3"))
        val many = buildFarmLayout(emptyLayout(), farm(listOf(n("r-1", 1), n("r-2", 1), n("r-3", 1), n("r-4", 1), n("r-5", 1))), listOf("r-1", "r-2", "r-3", "r-4", "r-5"))
        assertEquals(2, FARM_PLOT_STRIDE)
        assertEquals("0,0", at(few.house))
        assertEquals("0,0", at(many.house))
        assertEquals("2,0", at(few.bin))
        assertEquals("2,0", at(many.bin))
        assertEquals(1, few.garden.y)
        assertEquals(listOf(FARM_FIRST_PLOT_ROW, 5, 7), few.plots.map { it.y })
        assertEquals(3, FARM_FIRST_PLOT_ROW)
        assertEquals("0,3", at(few.plots[0].sign))
        assertEquals(listOf("1,3", "2,3"), cellsOf(few.plots[0].crops))
        assertNull(few.plots[0].tree)
        assertEquals(listOf("1,3", "2,3"), cellsOf(few.plots[0].soil))
        assertEquals(3, few.plots[0].length)
        assertEquals(emptyList<Cell>(), few.plots[1].crops)
        assertEquals("1,5", at(few.plots[1].tree))
        assertEquals(listOf("1,5"), cellsOf(few.plots[1].soil))
        assertEquals(2, few.plots[1].length)
        assertEquals(listOf("1,7", "2,7", "3,7"), cellsOf(few.plots[2].crops))
        assertEquals(4, few.plots[2].length)
        assertNull(few.emptyField)
    }

    @Test
    fun gardenRowStartsAtTheLeftAndSoilIsAtLeastFourCells() {
        fun garden(count: Int): FarmLayout = buildFarmLayout(emptyLayout(), farm(emptyList(), List(count) { crop("g-$it", "active", 0, "wheat") }), emptyList())
        assertEquals(4, FARM_GARDEN_MIN_LENGTH)
        assertEquals(listOf("0,1", "1,1", "2,1", "3,1"), cellsOf(garden(3).garden.soil))
        assertEquals(listOf("0,1", "1,1", "2,1"), cellsOf(garden(3).garden.crops))
        assertEquals(listOf("0,1", "1,1", "2,1", "3,1", "4,1"), cellsOf(garden(5).garden.soil))
        assertEquals(5, garden(5).garden.crops.size)
    }

    @Test
    fun treeSitsAtTheEndOfThePlotAfterTheCrops() {
        val layout = buildFarmLayout(emptyLayout(), farm(listOf(plot("r-1", List(4) { crop("c$it", "active", 0, "wheat") }, FarmTree("fruiting", "k", false)))), listOf("r-1"))
        assertEquals(listOf("1,3", "2,3", "3,3", "4,3"), cellsOf(layout.plots[0].crops))
        assertEquals("5,3", at(layout.plots[0].tree))
        assertEquals(listOf("1,3", "2,3", "3,3", "4,3", "5,3"), cellsOf(layout.plots[0].soil))
        assertEquals(6, layout.plots[0].length)
    }

    @Test
    fun widthGrowsWithTheLongestPlotAndHeightWithPlotRows() {
        assertEquals(8, FARM_MIN_WIDTH)
        val short = buildFarmLayout(emptyLayout(), farm(listOf(n("r", 2))), listOf("r"))
        assertEquals(8, short.width)
        // 一垄：农舍行、菜园行、走道行、垄行、垄后走道行 = 5
        assertEquals(5, short.height)
        val twenty = buildFarmLayout(emptyLayout(), farm(listOf(n("r", 20))), listOf("r"))
        assertEquals(21, twenty.plots[0].length)
        assertEquals(22, twenty.width)
        assertEquals(5, twenty.height)
        val thirty = buildFarmLayout(emptyLayout(), farm(listOf(n("r", 30))), listOf("r"))
        assertEquals(32, thirty.width)
        val fiveRows = buildFarmLayout(emptyLayout(), farm(listOf(n("r-1", 1), n("r-2", 1), n("r-3", 1), n("r-4", 1), n("r-5", 1))), listOf("r-1", "r-2", "r-3", "r-4", "r-5"))
        assertEquals(13, fiveRows.height)
        assertEquals(FarmRect(-1, -1, 34, 7), thirty.framing)
    }

    @Test
    fun emptyFarmGetsOneEmptyFieldRowAndKeepsTheFixedScenery() {
        assertEquals(6, FARM_EMPTY_FIELD_LENGTH)
        val nothing = buildFarmLayout(emptyLayout(), farm(emptyList()), emptyList())
        assertEquals(emptyList<FarmPlotRow>(), nothing.plots)
        assertNotNull(nothing.emptyField)
        assertEquals(listOf("0,3", "1,3", "2,3", "3,3", "4,3", "5,3"), cellsOf(nothing.emptyField!!))
        assertEquals(8, nothing.width)
        assertEquals(4, nothing.height)
        assertEquals("0,0", at(nothing.house))
        assertEquals("2,0", at(nothing.bin))
        // 有群但都空 tasks、也没有树：仍是空农场，空群保留一条只有木牌的垄
        val bare = buildFarmLayout(emptyLayout(), farm(listOf(n("r-1", 0), n("r-2", 0))), listOf("r-1", "r-2"))
        assertNotNull(bare.emptyField)
        assertEquals("0,7", at(bare.emptyField!![0]))
        assertEquals(listOf(1, 1), bare.plots.map { it.length })
        assertEquals(8, bare.height)
        assertNull(buildFarmLayout(emptyLayout(), farm(listOf(n("r-1", 0, tree()))), listOf("r-1")).emptyField)
        assertNull(buildFarmLayout(emptyLayout(), farm(emptyList(), listOf(crop("g-0", "active", 0, "wheat"))), emptyList()).emptyField)
    }

    @Test
    fun sameInputGivesTheSameLayoutInTheGivenOrder() {
        val scene = twoBlocks()
        val layout = scene.layouts.values.first()
        val order = farmBuildingOrder(scene.model)
        val f = farm(listOf(n("room-d", 2), n("room-a", 1), plot("room-b", listOf(crop("t", "active", 0, "wheat")), tree()), n("room-c", 1)), listOf(crop("g-0", "active", 0, "wheat")))
        val first = buildFarmLayout(layout, f, order)
        val second = buildFarmLayout(layout, f, order)
        assertEquals(first, second)
        assertEquals(listOf("room-a", "room-c", "room-b", "room-d"), first.plots.map { it.roomId })
        assertEquals("2,7", at(first.plots[2].tree))
    }

    // —— 瓦片映射 ——

    private fun tileIds(): List<String> {
        val text = readText("assets/pixel/tiles.json")
        return items(member(Json.parse(text), "tiles")).map { str(member(it, "id"))!! }
    }

    @Test
    fun cropTilesAreDistinctAndAllDefined() {
        val forms = listOf("seedling", "sprout", "large", "heading", "mature")
        val ids = CROP_SPECIES.flatMap { species -> forms.map { form -> cropTileId(FarmCrop("t-$species-$form", species, "active", form, null, "k", 0)) } }
        assertEquals(30, ids.size)
        assertEquals(30, ids.toSet().size)
        assertEquals(emptyList<String>(), ids.filter { it !in tileIds() })
        assertEquals(listOf("farm-crop-wheat-seedling", "farm-crop-wheat-sprout", "farm-crop-wheat-large", "farm-crop-wheat-heading", "farm-crop-wheat-mature"), ids.subList(0, 5))
    }

    @Test
    fun yellowingAndWitheredUseGenericTilesAndMarkersDoNotChangeTheTile() {
        assertEquals("farm-crop-yellowing", cropTileId(FarmCrop("a", "wheat", "blocked", "yellowing", "water", "k", 0)))
        assertEquals("farm-crop-withered", cropTileId(FarmCrop("b", "pumpkin", "cancelled", "withered", null, "k", 0)))
        assertTrue(isGenericCropForm("yellowing"))
        assertTrue(isGenericCropForm("withered"))
        assertFalse(isGenericCropForm("mature"))
        assertEquals("farm-crop-tomato-heading", cropTileId(FarmCrop("c", "tomato", "review", "heading", "question", "k", 0)))
        assertEquals("farm-crop-tomato-large", cropTileId(FarmCrop("d", "tomato", "active", "large", "water", "k", 0)))
        val tiles = tileIds()
        assertTrue("farm-crop-yellowing" in tiles)
        assertTrue("farm-crop-withered" in tiles)
    }

    @Test
    fun treeTilesAndSceneryTilesAreAllDefined() {
        val ids = listOf("sapling", "leafy", "blossom", "fruiting").map(::treeTileId)
        assertEquals(listOf("farm-tree-sapling", "farm-tree-leafy", "farm-tree-blossom", "farm-tree-fruiting"), ids)
        val tiles = tileIds()
        assertEquals(emptyList<String>(), ids.filter { it !in tiles })
        for (id in listOf("farm-soil", "farm-sign", "farm-house", "farm-bin", "town-farm-sign", "town-mailbox", "town-mailbox-flag")) assertTrue(id in tiles, id)
    }

    @Test
    fun framingIsConvertedToSourcePixelsWithOneCellPad() {
        val layout = buildFarmLayout(emptyLayout(), farm(emptyList()), emptyList())
        assertEquals(FarmRect(-1, -1, 10, 6), layout.framing)
        assertEquals(FarmRect(-16, -16, 160, 96), farmFramingPx(layout))
    }

    // —— 收获：时长常量与边界 ——

    private val harvestNow = local(2026, 11, 19, 15)

    @Test
    fun harvestDurationsAreThreeDaysAndThirtyDays() {
        assertEquals(3 * DAY, HARVEST_AUTOBIN_MS)
        assertEquals(30 * DAY, HARVEST_KEEP_MS)
        assertEquals(3, HARVEST_AUTOBIN_DAYS)
        assertEquals(30, HARVEST_KEEP_DAYS)
    }

    @Test
    fun doneCropIsHarvestableUntilExactlyThreeDays() {
        assertEquals(CropHarvestState.HARVESTABLE, cropHarvestState(crop("c", "done", harvestNow - 3 * DAY + 1, "wheat"), emptySet(), harvestNow))
        assertEquals(CropHarvestState.AUTOBIN, cropHarvestState(crop("c", "done", harvestNow - 3 * DAY, "wheat"), emptySet(), harvestNow))
        assertEquals(CropHarvestState.AUTOBIN, cropHarvestState(crop("c", "done", harvestNow - 4 * DAY, "wheat"), emptySet(), harvestNow))
    }

    @Test
    fun localMarkIsKeptUntilExactlyThirtyDays() {
        assertTrue(harvestMarkKept(harvestNow - 30 * DAY + 1, harvestNow))
        assertFalse(harvestMarkKept(harvestNow - 30 * DAY, harvestNow))
        assertFalse(harvestMarkKept(harvestNow - 31 * DAY, harvestNow))
    }

    @Test
    fun nonDoneCropsNeverHaveAHarvestEntry() {
        for (status in listOf("active", "review", "blocked", "cancelled")) {
            assertEquals(CropHarvestState.NONE, cropHarvestState(crop("x", status, harvestNow - HOUR, "wheat"), setOf("x"), harvestNow), status)
            assertEquals(CropHarvestState.NONE, cropHarvestState(crop("x", status, harvestNow - 100 * DAY, "wheat"), emptySet(), harvestNow), status)
        }
    }

    @Test
    fun localMarkWinsOverAutobin() {
        assertEquals(CropHarvestState.MARKED, cropHarvestState(crop("m", "done", harvestNow - 10 * DAY, "wheat"), setOf("m"), harvestNow))
        assertEquals(CropHarvestState.AUTOBIN, cropHarvestState(crop("m", "done", harvestNow - 10 * DAY, "wheat"), emptySet(), harvestNow))
    }

    // —— 收获视图 ——

    private val viewFarm = farm(
        listOf(
            plot("r-1", listOf(crop("fresh", "done", harvestNow - HOUR, "wheat"), crop("active", "active", harvestNow - HOUR, "wheat"), crop("marked", "done", harvestNow - HOUR, "wheat"), crop("autobin", "done", harvestNow - 3 * DAY, "wheat"))),
            plot("r-2", emptyList())
        ),
        listOf(crop("g-fresh", "done", harvestNow - HOUR, "wheat"), crop("g-autobin", "done", harvestNow - 9 * DAY, "wheat"))
    )

    @Test
    fun harvestViewSplitsHarvestableHiddenAndAutobinned() {
        val view = farmHarvestView(viewFarm, setOf("marked"), harvestNow)
        assertEquals(listOf("fresh", "g-fresh"), sorted(view.harvestable))
        assertEquals(listOf("autobin", "g-autobin", "marked"), sorted(view.hidden))
        assertEquals(listOf("autobin", "g-autobin"), sorted(view.autobinned))
        assertFalse("active" in view.hidden)
        assertFalse("active" in view.harvestable)
    }

    @Test
    fun clearingLocalMarksRestoresOnlyCropsNotYetAutobinned() {
        val view = farmHarvestView(viewFarm, emptySet(), harvestNow)
        assertEquals(listOf("fresh", "g-fresh", "marked"), sorted(view.harvestable))
        assertEquals(listOf("autobin", "g-autobin"), sorted(view.hidden))
    }

    @Test
    fun emptyOrGrowingFarmHasEmptyViewSet() {
        val view = farmHarvestView(farm(emptyList()), emptySet(), harvestNow)
        assertEquals(0, view.harvestable.size)
        assertEquals(0, view.hidden.size)
        assertEquals(0, view.autobinned.size)
        val growing = farmHarvestView(farm(listOf(plot("r", listOf(crop("a", "active", 0, "wheat"), crop("b", "review", 0, "wheat"), crop("c", "blocked", 0, "wheat"))))), emptySet(), harvestNow)
        assertEquals(0, growing.harvestable.size + growing.hidden.size)
    }

    // —— 出货箱今天 / 昨天计数（固定时区） ——

    @Test
    fun localDayKeysHandleMonthAndYearBoundaries() {
        assertEquals("2026-11-19", farmLocalDayKey(local(2026, 11, 19), zone))
        assertEquals("2026-11-18", farmPreviousDayKey(local(2026, 11, 19), zone))
        assertEquals("2026-1-28", farmPreviousDayKey(local(2026, 2, 1), zone))
        assertEquals("2026-11-31", farmPreviousDayKey(local(2027, 0, 1), zone))
        assertEquals("2024-1-29", farmPreviousDayKey(local(2024, 2, 1), zone))
    }

    @Test
    fun binCountsOnlyDoneCropsUpdatedTodayOrYesterday() {
        val f = farm(
            listOf(
                plot(
                    "r-1",
                    listOf(
                        crop("today", "done", local(2026, 11, 19, 0), "wheat"),
                        crop("yesterday", "done", local(2026, 11, 18, 23), "wheat"),
                        crop("two-days", "done", local(2026, 11, 17, 23), "wheat"),
                        crop("tomorrow", "done", local(2026, 11, 20, 1), "wheat"),
                        crop("not-done", "active", local(2026, 11, 19, 10), "wheat")
                    )
                )
            ),
            listOf(crop("g-yesterday", "done", local(2026, 11, 18, 1), "carrot"))
        )
        val counts = farmBinCounts(f, harvestNow, zone)
        assertEquals(listOf(BinCount("wheat", 1)), counts.today)
        // 种类顺序固定为 CROP_SPECIES（wheat 在 carrot 之前），不按出现先后
        assertEquals(listOf(BinCount("wheat", 1), BinCount("carrot", 1)), counts.yesterday)
    }

    @Test
    fun binCountsFollowTheFixedSpeciesOrderAndAccumulate() {
        val crops = listOf("radish", "wheat", "pumpkin", "wheat", "corn", "tomato", "carrot", "radish").mapIndexed { i, s -> crop("c$i", "done", harvestNow, s) }
        assertEquals(listOf(BinCount("wheat", 2), BinCount("carrot", 1), BinCount("tomato", 1), BinCount("corn", 1), BinCount("pumpkin", 1), BinCount("radish", 2)),
            farmBinCounts(farm(listOf(plot("r", crops))), harvestNow, zone).today)
    }

    @Test
    fun binCountsAcrossAMonthBoundary() {
        val now = local(2026, 2, 1, 9)
        val f = farm(listOf(plot("r", listOf(crop("feb", "done", local(2026, 1, 28, 20), "wheat"), crop("mar", "done", local(2026, 2, 1, 0), "wheat")))))
        assertEquals(FarmBinCounts(listOf(BinCount("wheat", 1)), listOf(BinCount("wheat", 1))), farmBinCounts(f, now, zone))
    }

    @Test
    fun emptyDaysYieldEmptyGroupsAndLateNightBelongsToItsOwnDay() {
        assertEquals(FarmBinCounts(emptyList(), emptyList()), farmBinCounts(farm(listOf(plot("r", listOf(crop("old", "done", harvestNow - 5 * DAY, "wheat"))))), harvestNow, zone))
        assertEquals(FarmBinCounts(emptyList(), emptyList()), farmBinCounts(farm(emptyList()), harvestNow, zone))
        assertEquals(FarmBinCounts(listOf(BinCount("wheat", 1)), emptyList()), farmBinCounts(farm(listOf(plot("r", listOf(crop("today", "done", harvestNow, "wheat"))))), harvestNow, zone))
        val late = local(2026, 11, 19, 23)
        val next = local(2026, 11, 20, 0)
        assertEquals(listOf(BinCount("wheat", 1)), farmBinCounts(farm(listOf(plot("r", listOf(crop("l", "done", late, "wheat"))))), next, zone).yesterday)
        assertEquals(emptyList<BinCount>(), farmBinCounts(farm(listOf(plot("r", listOf(crop("l", "done", late, "wheat"))))), next, zone).today)
    }

    // —— 可通行格与农场化身 ——

    private val walkFarm = farm(listOf(plot("r-1", listOf(crop("a", "done", 0, "wheat"), crop("b", "active", 0, "wheat"))), plot("r-2", emptyList(), tree()), n("r-3", 3)), listOf(crop("g-0", "done", 0, "wheat")))
    private val walkLayout: FarmLayout = layoutOf(walkFarm, listOf("r-1", "r-2", "r-3"))

    @Test
    fun spawnIsFixedOnTheWalkwayAfterTheGarden() {
        assertEquals(Cell(1, 2), FARM_SPAWN)
        assertEquals(FarmFacing.DOWN, FARM_SPAWN_FACING)
        assertEquals(3, FARM_FIRST_PLOT_ROW)
        assertTrue(farmWalkable(walkLayout, FARM_SPAWN))
    }

    @Test
    fun blockedCellsCoverScenerySignsSoilGardenAndEmptyField() {
        val blocked = farmBlockedCells(walkLayout)
        for (key in listOf("0,0", "2,0", "0,3", "1,3", "2,3", "0,5", "1,5", "0,7", "1,7", "3,7", "0,1", "1,1", "3,1")) assertTrue(key in blocked, key)
        for (cell in listOf(Cell(0, 2), Cell(1, 4), Cell(5, 4), Cell(2, 5), Cell(1, 6), Cell(1, 0), Cell(4, 1))) assertTrue(farmWalkable(walkLayout, cell), at(cell))
    }

    @Test
    fun outOfBoundsAndEdgesAreNotWalkableButTheLastRowAndColumnAre() {
        assertFalse(farmWalkable(walkLayout, Cell(-1, 2)))
        assertFalse(farmWalkable(walkLayout, Cell(0, -1)))
        assertFalse(farmWalkable(walkLayout, Cell(walkLayout.width, 2)))
        assertFalse(farmWalkable(walkLayout, Cell(0, walkLayout.height)))
        assertTrue(farmWalkable(walkLayout, Cell(walkLayout.width - 1, walkLayout.height - 1)))
        val empty = layoutOf(farm(emptyList()), emptyList())
        assertFalse(farmWalkable(empty, Cell(2, 3)))
        assertTrue(farmWalkable(empty, Cell(6, 3)))
    }

    @Test
    fun stepMovesOneCellWhenWalkableOtherwiseStays() {
        assertEquals(Cell(2, 2), farmStep(walkLayout, Cell(1, 2), FarmFacing.RIGHT))
        assertEquals(Cell(0, 2), farmStep(walkLayout, Cell(1, 2), FarmFacing.LEFT))
        // 上方是菜园土垄、下方是 r-1 的作物：都不动
        assertEquals(Cell(1, 2), farmStep(walkLayout, Cell(1, 2), FarmFacing.UP))
        assertEquals(Cell(1, 2), farmStep(walkLayout, Cell(1, 2), FarmFacing.DOWN))
        assertEquals(Cell(2, 5), farmStep(walkLayout, Cell(2, 4), FarmFacing.DOWN))
        assertEquals(Cell(2, 6), farmStep(walkLayout, Cell(2, 5), FarmFacing.DOWN))
        // 从 (1,4) 往下是果树：不动
        assertEquals(Cell(1, 4), farmStep(walkLayout, Cell(1, 4), FarmFacing.DOWN))
        assertEquals(Cell(walkLayout.width - 1, 2), farmStep(walkLayout, Cell(walkLayout.width - 1, 2), FarmFacing.RIGHT))
    }

    @Test
    fun facingForKeyboardKeys() {
        assertEquals(FarmFacing.DOWN, farmFacingForKey("ArrowDown"))
        assertEquals(FarmFacing.DOWN, farmFacingForKey("s"))
        assertEquals(FarmFacing.DOWN, farmFacingForKey("S"))
        assertEquals(FarmFacing.UP, farmFacingForKey("ArrowUp"))
        assertEquals(FarmFacing.UP, farmFacingForKey("w"))
        assertEquals(FarmFacing.UP, farmFacingForKey("W"))
        assertEquals(FarmFacing.LEFT, farmFacingForKey("ArrowLeft"))
        assertEquals(FarmFacing.LEFT, farmFacingForKey("a"))
        assertEquals(FarmFacing.LEFT, farmFacingForKey("A"))
        assertEquals(FarmFacing.RIGHT, farmFacingForKey("ArrowRight"))
        assertEquals(FarmFacing.RIGHT, farmFacingForKey("d"))
        assertEquals(FarmFacing.RIGHT, farmFacingForKey("D"))
        assertEquals(FarmFacing.UP, farmFacingForKey("KeyW"))
        assertEquals(FarmFacing.LEFT, farmFacingForKey("KeyA"))
        assertEquals(FarmFacing.DOWN, farmFacingForKey("KeyS"))
        assertEquals(FarmFacing.RIGHT, farmFacingForKey("KeyD"))
        for (key in listOf("Enter", "Escape", " ", "x", "arrowdown", "")) assertNull(farmFacingForKey(key), key)
    }

    // —— 作物对位与相邻交互候选 ——

    private val adjFarm = farm(
        listOf(
            plot("r-1", listOf(crop("t-a", "done", harvestNow - HOUR, "wheat"), crop("t-b", "active", harvestNow - HOUR, "wheat"), crop("t-c", "done", harvestNow - HOUR, "wheat"))),
            plot("r-2", listOf(crop("t-d", "done", harvestNow - 4 * DAY, "wheat"))),
            plot("r-3", listOf(crop("t-e", "done", harvestNow - HOUR, "wheat"), crop("t-f", "done", harvestNow - HOUR, "wheat")))
        ),
        listOf(crop("g-0", "done", harvestNow - 2 * HOUR, "wheat"), crop("g-1", "done", harvestNow - HOUR, "wheat"), crop("g-2", "done", harvestNow - HOUR, "wheat"))
    )
    private val adjOrder = listOf("r-1", "r-2", "r-3")
    private val adjLayout: FarmLayout = layoutOf(adjFarm, adjOrder)
    private val adjPlots: List<FarmPlot> = orderedFarmPlots(emptyLayout(), adjFarm, adjOrder)

    @Test
    fun cropEntriesListGardenFirstThenEachPlotRowInOrder() {
        val entries = farmCropEntries(adjLayout, adjPlots, adjFarm)
        assertEquals(
            listOf("g-0@0,1/null", "g-1@1,1/null", "g-2@2,1/null", "t-a@1,3/r-1", "t-b@2,3/r-1", "t-c@3,3/r-1", "t-d@1,5/r-2", "t-e@1,7/r-3", "t-f@2,7/r-3"),
            entries.map { "${it.crop.id}@${at(it.cell)}/${it.roomId}" }
        )
    }

    @Test
    fun adjacentHarvestableCropsGiveCandidatesAndHiddenOnesDoNot() {
        val harvested = setOf("t-c")
        assertEquals(listOf("t-a@1,3"), idsOf(interactables(adjLayout, adjPlots, adjFarm, harvested, harvestNow, 1, 4)))
        assertEquals(emptyList<String>(), idsOf(interactables(adjLayout, adjPlots, adjFarm, harvested, harvestNow, 2, 4)))
        assertEquals(emptyList<String>(), idsOf(interactables(adjLayout, adjPlots, adjFarm, harvested, harvestNow, 3, 4)))
        assertEquals(listOf("t-e@1,7"), idsOf(interactables(adjLayout, adjPlots, adjFarm, harvested, harvestNow, 1, 6)))
        assertEquals(listOf("t-f@2,7"), idsOf(interactables(adjLayout, adjPlots, adjFarm, harvested, harvestNow, 2, 6)))
        assertEquals(listOf("t-c@3,3"), idsOf(interactables(adjLayout, adjPlots, adjFarm, emptySet(), harvestNow, 3, 4)))
    }

    @Test
    fun adjacentBinGivesABinCandidate() {
        val harvested = setOf("t-c")
        // (1,0)：右邻出货箱、下方是菜园里成熟的 g-1 → 按 y 升序 bin 在前
        assertEquals(listOf("bin@2,0", "g-1@1,1"), idsOf(interactables(adjLayout, adjPlots, adjFarm, harvested, harvestNow, 1, 0)))
        assertEquals(listOf("bin@2,0"), idsOf(interactables(adjLayout, adjPlots, adjFarm, harvested, harvestNow, 3, 0)))
        assertEquals(listOf("bin@2,0", "g-1@1,1"), idsOf(interactables(adjLayout, adjPlots, adjFarm, harvested, harvestNow, 2, 1)))
        assertEquals(listOf("g-2@2,1"), idsOf(interactables(adjLayout, adjPlots, adjFarm, harvested, harvestNow, 2, 2)))
        assertFalse("bin@2,0" in idsOf(interactables(adjLayout, adjPlots, adjFarm, harvested, harvestNow, 0, 1)))
    }

    @Test
    fun candidatesAreSortedByYThenX() {
        assertEquals(listOf("g-0@0,1", "g-2@2,1"), idsOf(interactables(adjLayout, adjPlots, adjFarm, emptySet(), harvestNow, 1, 1)))
        assertEquals(listOf("g-1@1,1", "t-a@1,3"), idsOf(interactables(adjLayout, adjPlots, adjFarm, emptySet(), harvestNow, 1, 2)))
        assertEquals(emptyList<String>(), interactables(adjLayout, adjPlots, adjFarm, setOf("t-c"), harvestNow, 5, 6))
        assertTrue(FarmInteractable.Bin(Cell(2, 0)).cell == Cell(2, 0))
    }

    // —— Android 点按寻路（没有键盘方向键） ——

    @Test
    fun planFarmPathReturnsTheShortestWalkableRouteWithoutTheStart() {
        // 从出生格到 r-1 垄后走道：第 3 行只有 x>=3 的空地可走，唯一最短路径
        assertEquals(listOf(Cell(2, 2), Cell(3, 2), Cell(3, 3), Cell(3, 4), Cell(2, 4), Cell(1, 4)), planFarmPath(walkLayout, Cell(1, 2), Cell(1, 4)))
        // 开阔地上的等长候选里固定取先上、右、下、左扩展到的那条
        assertEquals(listOf(Cell(1, 2), Cell(2, 2), Cell(3, 2), Cell(3, 3), Cell(3, 4), Cell(2, 4)), planFarmPath(walkLayout, Cell(0, 2), Cell(2, 4)))
        assertEquals(planFarmPath(walkLayout, Cell(0, 2), Cell(2, 4)), planFarmPath(walkLayout, Cell(0, 2), Cell(2, 4)))
        // 路径上除起点外每一格都可通行，且相邻
        val path = planFarmPath(walkLayout, Cell(1, 2), Cell(1, 6))
        assertEquals(Cell(1, 6), path.last())
        var previous = Cell(1, 2)
        for (cell in path) {
            assertTrue(farmWalkable(walkLayout, cell), at(cell))
            assertEquals(1, Math.abs(cell.x - previous.x) + Math.abs(cell.y - previous.y), "$previous→$cell")
            previous = cell
        }
    }

    @Test
    fun planFarmPathIsEmptyForSameBlockedOrUnreachableTargets() {
        assertEquals(emptyList<Cell>(), planFarmPath(walkLayout, Cell(1, 2), Cell(1, 2)))
        // 作物格、木牌、农舍与越界的终点不可通行
        assertEquals(emptyList<Cell>(), planFarmPath(walkLayout, Cell(1, 2), Cell(1, 3)))
        assertEquals(emptyList<Cell>(), planFarmPath(walkLayout, Cell(1, 2), Cell(0, 3)))
        assertEquals(emptyList<Cell>(), planFarmPath(walkLayout, Cell(1, 2), Cell(0, 0)))
        assertEquals(emptyList<Cell>(), planFarmPath(walkLayout, Cell(1, 2), Cell(-1, 2)))
        assertEquals(emptyList<Cell>(), planFarmPath(walkLayout, Cell(1, 2), Cell(walkLayout.width, 2)))
        // 空农场的空田土垄不可通行
        val empty = layoutOf(farm(emptyList()), emptyList())
        assertEquals(emptyList<Cell>(), planFarmPath(empty, Cell(1, 2), Cell(2, 3)))
    }

    // —— 本机已收获标记 ——

    @Test
    fun harvestMarksAreParsedStrictlyAndExpiredOnesAreDropped() {
        val raw = Json.parse(
            """{"kept":${harvestNow - DAY},"expired":${harvestNow - 30 * DAY},"edge":${harvestNow - 30 * DAY + 1},
                "negative":-1,"fraction":1.5,"text":"1","missing":null,"":${harvestNow - DAY},"${"x".repeat(513)}":${harvestNow - DAY},
                "future":${harvestNow + DAY}}"""
        )
        val marks = parseHarvestMarks(raw, harvestNow)
        assertEquals(setOf("kept", "edge", "future"), marks.keys)
        assertEquals(harvestNow - DAY, marks["kept"])
        assertEquals(emptyMap<String, Long>(), parseHarvestMarks(null, harvestNow))
        assertEquals(emptyMap<String, Long>(), parseHarvestMarks(Json.Value.Array(emptyList()), harvestNow))
        assertEquals(emptyMap<String, Long>(), parseHarvestMarks(Json.parse("[1,2]"), harvestNow))
    }

    @Test
    fun harvestMarksRoundTripInCodepointOrder() {
        val marks = mapOf("b-task" to 10L, "a-task" to 20L, "Z-task" to 30L, "" to 40L, "neg" to -1L)
        val encoded = serializeHarvestMarks(marks)
        assertEquals(listOf("Z-task", "a-task", "b-task"), encoded.members.keys.toList())
        assertEquals(Json.encode(Json.parse("""{"Z-task":30,"a-task":20,"b-task":10}""")!!), Json.encode(encoded))
        val back = parseHarvestMarks(encoded, 40L + 29 * DAY)
        assertEquals(mapOf("Z-task" to 30L, "a-task" to 20L, "b-task" to 10L), back)
    }

    // —— 跨端对齐夹具（testdata/pixel-office/farm：与 Electron 参考实现断言同一份期望） ——

    private fun encodeFarm(f: FarmCrops): Json.Value.Object = Json.Value.Object(
        linkedMapOf(
            "plots" to Json.Value.Array(
                f.plots.map { plot ->
                    Json.Value.Object(
                        linkedMapOf(
                            "crops" to Json.Value.Array(plot.crops.map(::encodeCrop)),
                            "roomId" to Json.Value.StringValue(plot.roomId),
                            "tree" to (plot.tree?.let { Json.Value.Object(linkedMapOf("complete" to jsonBool(it.complete), "form" to Json.Value.StringValue(it.form), "labelKey" to Json.Value.StringValue(it.labelKey))) } ?: Json.Value.NullValue)
                        )
                    )
                }
            ),
            "garden" to Json.Value.Array(f.garden.map(::encodeCrop))
        )
    )

    private fun encodeCrop(crop: FarmCrop): Json.Value.Object = Json.Value.Object(
        linkedMapOf(
            "form" to Json.Value.StringValue(crop.form),
            "id" to Json.Value.StringValue(crop.id),
            "labelKey" to Json.Value.StringValue(crop.labelKey),
            "marker" to (crop.marker?.let(Json.Value::StringValue) ?: Json.Value.NullValue),
            "species" to Json.Value.StringValue(crop.species),
            "status" to Json.Value.StringValue(crop.status),
            "updatedAt" to jsonLong(crop.updatedAt)
        )
    )

    private fun caseOf(cases: Json.Value.Object, id: String): Json.Value.Object =
        items(cases.members["cases"]).first { str(member(it, "id")) == id }.let { it as Json.Value.Object }

    private fun expectedOf(expected: Json.Value.Object, id: String): Json.Value.Object =
        items(expected.members["results"]).first { str(member(it, "id")) == id }.let { it as Json.Value.Object }

    private fun buildFromCase(c: Json.Value.Object): FarmCrops {
        val now = (c.members["now"] as? Json.Value.NumberValue)?.raw?.toLong() ?: 0L
        return buildFarmCrops(c.members["rooms"], c.members["bots"], now)
    }

    @Test
    fun fixtureFilesHaveTheSchemasAndRequiredCaseIdsInOrder() {
        val casesText = readText("testdata/pixel-office/farm/cases.json")
        val expectedText = readText("testdata/pixel-office/farm/expected.json")
        val cases = Json.parse(casesText) as Json.Value.Object
        val expected = Json.parse(expectedText) as Json.Value.Object
        assertEquals("pixel-office-farm-cases/v1", str(cases.members["schema"]))
        assertEquals("pixel-office-farm-expected/v1", str(expected.members["schema"]))
        val caseIds = items(cases.members["cases"]).map { str(member(it, "id")) }
        val resultIds = items(expected.members["results"]).map { str(member(it, "id")) }
        assertEquals(FARM_CASE_IDS, caseIds)
        assertEquals(caseIds, resultIds)
    }

    @Test
    fun eachFixtureCaseMatchesTheSharedExpectation() {
        val cases = Json.parse(readText("testdata/pixel-office/farm/cases.json")) as Json.Value.Object
        val expected = Json.parse(readText("testdata/pixel-office/farm/expected.json")) as Json.Value.Object
        for (id in FARM_CASE_IDS) {
            val output = buildFromCase(caseOf(cases, id))
            val want = expectedOf(expected, id)
            val encoded = encodeFarm(output)
            assertEquals(want.members["plots"], encoded.members["plots"], id)
            assertEquals(want.members["garden"], encoded.members["garden"], id)
        }
    }

    @Test
    fun expectationCoversEveryFormStatusMarkerSpeciesAndBothCompleteValues() {
        val cases = Json.parse(readText("testdata/pixel-office/farm/cases.json")) as Json.Value.Object
        val farm = buildFromCase(caseOf(cases, "room-statuses-and-durations"))
        assertEquals(setOf("seedling", "sprout", "large", "heading", "mature", "yellowing", "withered"), allCrops(farm).map { it.form }.toSet())
        assertEquals(setOf("active", "review", "blocked", "done", "cancelled"), allCrops(farm).map { it.status }.toSet())
        assertTrue(null in allCrops(farm).map { it.marker })
        val trees = buildFromCase(caseOf(cases, "goal-trees"))
        assertEquals(setOf("sapling", "leafy", "blossom", "fruiting"), allTrees(trees).map { it.form }.toSet())
        assertEquals(setOf(true, false), allTrees(trees).map { it.complete }.toSet())
        val species = buildFromCase(caseOf(cases, "species-and-ordering"))
        assertEquals(CROP_SPECIES.toSet(), allCrops(species).map { it.species }.toSet())
    }

    @Test
    fun fixtureInputCarriesSentinelsButOutputAndExpectationDoNot() {
        val casesText = readText("testdata/pixel-office/farm/cases.json")
        val expectedText = readText("testdata/pixel-office/farm/expected.json")
        val cases = Json.parse(casesText) as Json.Value.Object
        assertTrue(casesText.contains(SENTINEL))
        assertFalse(expectedText.contains(SENTINEL))
        for (id in FARM_CASE_IDS) assertFalse(Json.encode(encodeFarm(buildFromCase(caseOf(cases, id)))).contains(SENTINEL), id)
    }

    @Test
    fun gardenFixtureHasBothFallbacksAndExcludesGroupTasks() {
        val cases = Json.parse(readText("testdata/pixel-office/farm/cases.json")) as Json.Value.Object
        val garden = buildFromCase(caseOf(cases, "private-garden")).garden
        assertEquals("large", garden.first { it.id == "p-queued" }.form)
        assertEquals(NOW - 10 * HOUR, garden.first { it.id == "p-queued" }.updatedAt)
        assertEquals("seedling", garden.first { it.id == "p-just-queued" }.form)
        assertEquals(NOW, garden.first { it.id == "p-just-queued" }.updatedAt)
        assertFalse("p-group" in garden.map { it.id })
    }
}
