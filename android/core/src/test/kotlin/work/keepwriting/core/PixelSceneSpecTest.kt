package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.PixelSceneTestkit.jsonObj

/** 场景规格解析与取参（对齐 Electron src/main/scene/spec.test.ts）。 */
class PixelSceneSpecTest {
    private val spec: SceneSpec = PixelSceneTestkit.loadSceneSpec()

    private fun assertError(fragment: String, run: () -> Any?) {
        val error = assertThrows(SceneSpecError::class.java) { run() }
        assertTrue(
            error.message?.contains(fragment) == true,
            "报错应点名 $fragment，实际：${error.message}"
        )
    }

    @Test
    fun partitionsAreCompleteAndRuleIdsDistinct() {
        for (name in SCENE_SPEC_PARTITION_NAMES) {
            val rules = spec.partitions[name] ?: error("缺少分区 $name")
            val ids = rules.map { it.id }
            assertEquals(ids.size, ids.toSet().size, "分区 $name 的规则 id 应互异")
            for (id in ids) assertTrue(Regex("^[a-z0-9]+(-[a-z0-9]+)*$").matches(id), "$name $id")
        }
        assertEquals(11, SCENE_SPEC_PARTITION_NAMES.size)
    }

    @Test
    fun missingPartitionIsNamedInTheError() {
        assertError("pathfinding") { parseSceneSpec(PixelSceneTestkit.specWithoutPartition("pathfinding")) }
    }

    @Test
    fun blankMissingOrDuplicateRuleIdAndMissingRulesArrayAreRejected() {
        assertError("model") { parseSceneSpec(PixelSceneTestkit.specWithRuleId("model", "model-tick", "")) }
        assertError("model") { parseSceneSpec(PixelSceneTestkit.specWithRuleId("model", "model-tick", null)) }
        assertError("重复") { parseSceneSpec(PixelSceneTestkit.specWithRuleId("layout", "layout-door", "layout-walkable")) }
        assertError("states") { parseSceneSpec(PixelSceneTestkit.specWithoutRules("states")) }
    }

    @Test
    fun invalidJsonOrMissingPartitionsIsRejected() {
        assertError("合法 JSON") { parseSceneSpec("{") }
        assertError("partitions") { parseSceneSpec("[]") }
        assertError("partitions") { parseSceneSpec("""{"partitions":[]}""") }
    }

    @Test
    fun stringIntAndListParams() {
        assertEquals("open-floor", spec.string("model", "model-floors-from-sections", "openFloorId"))
        assertEquals(2, spec.int("layout", "layout-room-size", "seatColumns"))
        assertEquals(
            listOf("error", "offline", "paused", "waiting", "working", "done", "idle"),
            spec.list("states", "states-priority", "priority")
        )
        assertEquals(listOf("done", "failed", "stopped"), spec.list("visiting", "visiting-delegation", "terminalStatuses"))
        val arrayForm = parseSceneSpec(
            PixelSceneTestkit.specWithParamValue("model", "model-tick", "listParam", listOf("b", "a", "", 3, " a "))
        )
        assertEquals(listOf("b", "a", "a"), arrayForm.list("model", "model-tick", "listParam"))
        assertTrue(spec.rule("layout", "layout-door").statement.contains("门开在朝向所在街道的一侧外墙正中"))
    }

    @Test
    fun fractionalOrStringNumbersAreNotIntegers() {
        val fractional = parseSceneSpec(PixelSceneTestkit.specWithParamValue("layout", "layout-room-size", "seatColumns", 1.5))
        assertError("seatColumns") { fractional.int("layout", "layout-room-size", "seatColumns") }
        val textual = parseSceneSpec(PixelSceneTestkit.specWithParamValue("layout", "layout-room-size", "seatColumns", "2"))
        assertError("seatColumns") { textual.int("layout", "layout-room-size", "seatColumns") }
    }

    @Test
    fun missingOrMistypedParamsAndUnknownRulesAreRejected() {
        assertError("wall") { spec.int("layout", "layout-door", "wall") }
        assertError("seatColumns") { spec.string("layout", "layout-room-size", "seatColumns") }
        assertError("notThere") { spec.int("layout", "layout-room-size", "notThere") }
        assertError("notThere") { spec.string("layout", "layout-door", "notThere") }
        assertError("seatColumns") { spec.list("layout", "layout-room-size", "seatColumns") }
        assertError("not-a-rule") { spec.rule("layout", "not-a-rule") }
        assertError("not-a-partition") { spec.rule("not-a-partition", "layout-door") }
    }

    @Test
    fun assertSupportedPassesOnEqualValueAndNamesBothSidesOtherwise() {
        spec.assertSupported("layout", "layout-door", "wall", "street-facing")
        assertError("street-facing") { spec.assertSupported("layout", "layout-door", "wall", "bottom") }
        assertError("bottom") { spec.assertSupported("layout", "layout-door", "wall", "bottom") }
    }

    @Test
    fun unsupportedModelValuesMakeModelBuildingThrow() {
        val cases = listOf(
            Triple("model-home-resolution", "step2", "min-room-name"),
            Triple("model-home-resolution", "tieBreak", "room-name-asc"),
            Triple("model-current-room", "fallback", "first-room"),
            Triple("model-agent-sprite", "dedupe", "last-occurrence"),
            Triple("model-agent-sprite", "order", "agent-name-asc")
        )
        for ((id, param, value) in cases) {
            val mutated = PixelSceneTestkit.specWithParam("model", id, param, value)
            assertError("$id 的参数 $param") { buildSceneModel(mutated, null) }
        }
        val unchanged = buildSceneModel(
            PixelSceneTestkit.specWithParam("model", "model-home-resolution", "step1", "floor-of-bot-has-room"),
            null
        )
        assertEquals(1, unchanged.floors.size)
    }

    @Test
    fun codepointCompareIsLexicographic() {
        assertTrue(codepointCompare("a", "b") < 0)
        assertTrue(codepointCompare("b", "a") > 0)
        assertTrue(codepointCompare("ab", "abc") < 0)
        assertTrue(codepointCompare("abc", "ab") > 0)
        assertEquals(0, codepointCompare("same", "same"))
        assertTrue(codepointCompare("session-room-2", "session-room-10") > 0)
    }

    @Test
    fun comparesByCodePointNotUtf16CodeUnit() {
        // UTF-16 码元序恰好相反：代理项 D800 小于 E000。
        assertFalse("\uE000" < "\uD800\uDC00")
        assertTrue(codepointCompare("\uE000", "\uD800\uDC00") < 0)
        assertTrue(codepointCompare("\uD800\uDC00", "\uE000") > 0)
        assertTrue(codepointCompare("\uD800\uDC00a", "\uD800\uDC00b") < 0)
    }

    @Test
    fun sortedDistinctDropsEmptyAndDuplicatesAndByCodepointReturnsSortedCopy() {
        assertEquals(listOf("B", "a", "b"), sortedDistinct(listOf("b", "a", "", "a", "B")))
        assertEquals(emptyList<String>(), sortedDistinct(emptyList()))
        val source = mutableListOf("room-10", "room-2", "room-1")
        assertEquals(listOf("room-1", "room-10", "room-2"), byCodepoint(source))
        assertEquals(listOf("room-10", "room-2", "room-1"), source)
    }

    @Test
    fun jsonHelpersTreatMalformedValuesAsMissing() {
        assertEquals(null, asObject(PixelSceneTestkit.json(emptyList<Any?>())))
        assertEquals(null, asObject(PixelSceneTestkit.json(3)))
        assertEquals(null, asObject(null))
        assertEquals(null, asArray(jsonObj()))
        assertEquals(2, asArray(Json.Value.Array(listOf(Json.Value.NullValue, Json.Value.NullValue)))?.size)
        assertEquals("x", nonEmptyString(PixelSceneTestkit.json("x")))
        assertEquals(null, nonEmptyString(PixelSceneTestkit.json("   ")))
        assertEquals(null, nonEmptyString(null))
        assertEquals(listOf("a", "b"), stringList(PixelSceneTestkit.json(listOf("a", "", 1, "b"))))
        assertEquals(emptyList<String>(), stringList(jsonObj()))
        assertEquals(true, asBoolean(PixelSceneTestkit.json(true)))
        assertEquals(null, asBoolean(PixelSceneTestkit.json("true")))
        assertEquals(3L, asInteger(PixelSceneTestkit.json(3.0)))
        assertEquals(null, asInteger(PixelSceneTestkit.json(3.5)))
        assertEquals(null, asInteger(PixelSceneTestkit.json("3")))
        assertEquals(null, asInteger(null))
    }
}
