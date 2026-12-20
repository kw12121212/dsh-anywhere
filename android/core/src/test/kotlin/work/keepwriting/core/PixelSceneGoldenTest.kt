package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import work.keepwriting.core.PixelSceneTestkit.assertNormalizedEquals
import work.keepwriting.core.PixelSceneTestkit.assertNormalizedNotEquals
import work.keepwriting.core.PixelSceneTestkit.envelopeValue
import work.keepwriting.core.PixelSceneTestkit.fixturePath
import work.keepwriting.core.PixelSceneTestkit.json
import work.keepwriting.core.PixelSceneTestkit.jsonObj
import work.keepwriting.core.PixelSceneTestkit.toJsonAny
import work.keepwriting.core.PixelSceneTestkit.readBytes

/**
 * golden 快照断言（对齐 Electron src/main/scene/golden.test.ts）：
 * testdata/pixel-office/expected 的冻结快照是两端共用的真相源，比较前按 Unicode 码点键序规范化后逐项一致；
 * 实现与快照冲突时改实现、不改快照。
 */
class PixelSceneGoldenTest {
    private val spec: SceneSpec = PixelSceneTestkit.loadSceneSpec()

    /** home-resolution：楼层与家的判定（model-home-resolution）。 */
    @Test
    fun homeResolutionMatchesFrozenSnapshot() {
        val expected = PixelSceneTestkit.loadExpected("home-resolution")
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
        val expected = PixelSceneTestkit.loadExpected("home-resolution")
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
        assertEquals(listOf("botId", "floorId", "roomId", "appliedStep"), (homes[0] as Json.Value.Object).members.keys.toList())
        assertEquals(listOf("floorId", "index", "name"), (floors[0] as Json.Value.Object).members.keys.toList())
        // 只换键序的快照算一致。
        val reordered = jsonObj(
            "homes" to model.homes.map {
                jsonObj("roomId" to it.roomId, "floorId" to it.floorId, "botId" to it.botId, "appliedStep" to it.appliedStep)
            },
            "floors" to floors
        )
        assertNormalizedEquals(PixelSceneTestkit.loadExpected("home-resolution").result, reordered)
    }

    @Test
    fun homeResolutionCoversRulesExistInTheSpec() {
        val expected = PixelSceneTestkit.loadExpected("home-resolution")
        val registered = (spec.partitions["model"].orEmpty() + spec.partitions["serialization"].orEmpty()).map { it.id }.toSet()
        for (ruleId in expected.coversRules) assert(registered.contains(ruleId)) { "规格 model / serialization 分区缺少规则 $ruleId" }
    }

    @Test
    fun homeResolutionFixturesAndSnapshotAreUtf8WithoutBom() {
        val entry = PixelSceneTestkit.manifestEntry("rule-home-resolution")
        val paths = entry.files.values + "testdata/pixel-office/expected/home-resolution.json"
        assertEquals(3, paths.size)
        for (path in paths) {
            val bytes = readBytes(path)
            val bom = bytes.size >= 3 && bytes[0] == 0xEF.toByte() && bytes[1] == 0xBB.toByte() && bytes[2] == 0xBF.toByte()
            assert(!bom) { "$path 不应带 UTF-8 BOM" }
        }
    }
}
