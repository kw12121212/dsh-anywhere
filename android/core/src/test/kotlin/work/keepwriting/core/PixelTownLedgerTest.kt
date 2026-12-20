package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import work.keepwriting.core.PixelSceneTestkit.readText
import work.keepwriting.core.Json
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.ZonedDateTime

/**
 * 小镇账本纯逻辑测试（移植 Electron town-ledger.test.ts）：roomTaskList 只提取五个字段；完成收成的去重、时区与跳过规则；
 * usage 往来日与降级（解析复用既有 Usage.decode）；缓存合并、版本与只少不多；确定性序列化。
 * 末尾读取跨端对齐夹具（testdata/pixel-office/ledger/）逐例对比期望。本机存储由 app 层承担，这里不测适配器。
 */
class PixelTownLedgerTest {
    companion object {
        private const val SENT = "SENTINEL-LEDGER-BODY-7d2a"
        private const val SH = "Asia/Shanghai"
        private val LEDGER_CASE_IDS = listOf(
            "cache-preserves-cleaned-tasks",
            "corrupt-cache-recompute",
            "done-dedupe-and-timezone",
            "stale-version-recompute",
            "usage-days-and-invalid-rows",
            "usage-missing-degrade"
        )
        private const val MODEL = """{"key":"p/m","model":"m","name":"M","provider":"p"}"""
        private const val BOT = """{"id":"bot-alice","key":"bot-alice","kind":"bot","name":"Alice"}"""
    }

    private val sh: ZoneId = ZoneId.of(SH)

    /** 02:00Z = 10:00 Asia/Shanghai of the same day. */
    private fun at(day: Int, hour: Int = 2): Long = ZonedDateTime.of(2026, 4, day, hour, 0, 0, 0, ZoneOffset.UTC).toInstant().toEpochMilli()
    private fun num(v: Long): Json.Value = Json.Value.NumberValue(v.toString())
    private fun raw(text: String): Json.Value = Json.Value.NumberValue(text)
    private fun done(id: String, roomId: String, updatedAt: Json.Value?, botId: String? = null) = RoomTaskEntry(id, botId, roomId, "done", updatedAt)
    private fun task(id: String, roomId: String, updatedAt: Json.Value?, botId: String?, status: String) = RoomTaskEntry(id, botId, roomId, status, updatedAt)
    private fun json(text: String): Json.Value = Json.parse(text)!!
    private fun obj(text: String): Json.Value.Object = json(text) as Json.Value.Object
    private fun member(value: Json.Value?, key: String): Json.Value? = (value as? Json.Value.Object)?.members?.get(key)
    private fun str(value: Json.Value?): String? = (value as? Json.Value.StringValue)?.value
    private fun items(value: Json.Value?): List<Json.Value> = (value as? Json.Value.Array)?.items ?: emptyList()

    private fun usageOf(owners: String, kinds: String, rows: String, models: String = "[$MODEL]"): String =
        """{"owners":$owners,"models":$models,"kinds":$kinds,"rows":$rows,"now":"2026-04-15 13","scanning":false}"""

    private fun compute(tasks: List<RoomTaskEntry>, usage: String? = null, cache: String? = null, zone: ZoneId = sh): TownLedgerOutput =
        computeTownLedger(tasks, usage?.let(::json), cache?.let(::json), zone)

    private fun ledgerJson(ledger: TownLedger): Json.Value.Object = ledgerValue(ledger)
    private fun ledgerJson(out: TownLedgerOutput): Json.Value.Object = ledgerJson(out.ledger)

    private val remembered = """{"version":1,"tasks":{"t-gone":{"botId":"bot-bob","roomId":"room-2","date":"2026-03-20"}},
        "ledger":{"totalCompleted":1,"byBot":{"bot-bob":{"completed":1,"interactionDays":0}},"byDay":{"2026-03-20":1}}}"""

    // —— roomTaskList：只从 rooms[].tasks 提取五个字段 ——

    @Test
    fun roomTaskListReadsOnlyTheFiveFields() {
        val rooms = json(
            """[
                {"id":"room-1","name":"研发","tasks":{"t-1":{"id":"t-1","botId":"bot-alice","status":"done","updatedAt":1,"goal":"$SENT","summary":"$SENT"},"t-2":{"status":"active","updatedAt":2},"bad":"nope"}},
                {"id":"room-2","tasks":{"":{"status":"done","updatedAt":3}}},
                {"id":"room-3","tasks":[]},
                "not-a-room",
                {"id":"room-4","tasks":{"t-4":{"id":"   ","status":"done","updatedAt":4},"t-5":{"id":"t-5","botId":"","status":"review","updatedAt":5}}}
            ]"""
        )
        assertEquals(
            listOf(
                RoomTaskEntry("t-1", "bot-alice", "room-1", "done", num(1)),
                RoomTaskEntry("t-2", null, "room-1", "active", num(2)),
                RoomTaskEntry("t-4", null, "room-4", "done", num(4)),
                RoomTaskEntry("t-5", null, "room-4", "review", num(5))
            ),
            roomTaskList(rooms)
        )
        assertEquals(emptyList<RoomTaskEntry>(), roomTaskList(null))
        assertEquals(emptyList<RoomTaskEntry>(), roomTaskList(json("""{"rooms":[]}""")))
    }

    @Test
    fun roomTaskListCarriesNoTaskBody() {
        val rooms = json("""[{"id":"r","tasks":{"t":{"id":"t","status":"done","updatedAt":1,"goal":"$SENT","summary":"$SENT","title":"$SENT","notes":"$SENT","result":"$SENT"}}}]""")
        val text = roomTaskList(rooms).toString()
        for (key in listOf("goal", "summary", "title", "notes", "result")) assertFalse(text.contains("$key="), key)
        assertFalse(text.contains(SENT))
    }

    // —— computeTownLedger：完成收成 ——

    @Test
    fun onlyDoneIsCountedAndDuplicateIdsResolveDeterministically() {
        val tasks = listOf(
            done("t-dup", "room-2", num(at(4)), "bot-bob"),
            done("t-dup", "room-1", num(at(3)), "bot-alice"),
            done("t-dup", "room-1", num(at(3)), "bot-aa"),
            done("t-a", "room-1", num(at(3)), "bot-alice")
        )
        val first = compute(tasks)
        // room-1 的两条按 botId 码点序：bot-aa < bot-alice，取 bot-aa
        assertEquals(
            obj("""{"totalCompleted":2,"byBot":{"bot-aa":{"completed":1,"interactionDays":0},"bot-alice":{"completed":1,"interactionDays":0}},"byDay":{"2026-04-03":2}}"""),
            ledgerJson(first)
        )
        assertEquals(first, compute(tasks.reversed()))
        assertEquals(first, compute(tasks))
    }

    @Test
    fun completionDateUsesTheInjectedZoneAndInvalidZoneFallsBackToUtc() {
        val tasks = listOf(done("t-m", "room-1", num(ZonedDateTime.of(2026, 3, 31, 17, 0, 0, 0, ZoneOffset.UTC).toInstant().toEpochMilli()), "bot-alice"))
        assertEquals(obj("""{"2026-04-01":1}"""), member(ledgerJson(compute(tasks)), "byDay"))
        assertEquals(obj("""{"2026-03-31":1}"""), member(ledgerJson(compute(tasks, zone = resolveZone("Mars/Olympus"))), "byDay"))
        assertEquals("2026-03-31", localDayKey(ZonedDateTime.of(2026, 3, 31, 17, 0, 0, 0, ZoneOffset.UTC).toInstant().toEpochMilli(), ZoneOffset.UTC))
        assertEquals(ZoneOffset.UTC, resolveZone("Mars/Olympus"))
        assertEquals(ZoneOffset.UTC, resolveZone(null))
        assertEquals(ZoneOffset.UTC, resolveZone("  "))
        assertEquals(sh, resolveZone(SH))
    }

    @Test
    fun missingBotIdCountsInTotalsButInvalidTasksAreSkipped() {
        val tasks = listOf(
            done("t-nobot", "room-1", num(at(3))),
            done("t-null", "room-1", Json.Value.NullValue, "bot-alice"),
            done("t-str", "room-1", Json.Value.StringValue("2026-04-03"), "bot-alice"),
            done("t-nan", "room-1", raw("NaN"), "bot-alice"),
            done("t-inf", "room-1", raw("1e999"), "bot-alice"),
            task("t-active", "room-1", num(at(3)), "bot-alice", "active"),
            task("t-review", "room-1", num(at(3)), "bot-alice", "review"),
            task("t-blocked", "room-1", num(at(3)), "bot-alice", "blocked"),
            task("t-cancelled", "room-1", num(at(3)), "bot-alice", "cancelled"),
            done("", "room-1", num(at(3)), "bot-alice"),
            done("t-no-room", "", num(at(3)), "bot-alice")
        )
        assertEquals(obj("""{"totalCompleted":1,"byBot":{},"byDay":{"2026-04-03":1}}"""), ledgerJson(compute(tasks)))
    }

    @Test
    fun byDayAndByBotAreCodepointOrderedAndOnlyNonZero() {
        val tasks = listOf(done("b", "room-1", num(at(9)), "bot-zeta"), done("a", "room-1", num(at(3)), "bot-alpha"), done("c", "room-1", num(at(3)), "bot-alpha"))
        val ledger = compute(tasks).ledger
        assertEquals(listOf("2026-04-03", "2026-04-09"), ledger.byDay.keys.toList())
        assertEquals(listOf("bot-alpha", "bot-zeta"), ledger.byBot.keys.toList())
        assertEquals(LedgerBot(2, 0), ledger.byBot["bot-alpha"])
    }

    // —— computeTownLedger：usage 往来日与降级 ——

    @Test
    fun usageRowsCountInteractionDaysAndInvalidRowsAreSkipped() {
        val usage = usageOf(
            owners = """[$BOT,{"id":"room-1","key":"room-1","kind":"room","name":"R"},{"id":"agent-1","key":"agent-1","kind":"agent","name":"A"},{"id":"","key":"x","kind":"bot","name":"N"}]""",
            kinds = """["chat","group","other"]""",
            rows = """[
                ["2026-04-06 10",0,0,0,1,0,0,1,2],
                ["2026-04-06 11",0,0,0,1,0,0,1,1],
                ["2026-04-07 09",0,0,1,1,0,0,1,3],
                ["2026-04-07 10",0,0,2,1,0,0,1,3],
                ["2026-04-07 11",1,0,0,1,0,0,1,3],
                ["2026-04-07 12",2,0,0,1,0,0,1,3],
                ["2026-04-07 13",3,0,0,1,0,0,1,3],
                ["2026-04-07 14",0,0,0,1,0,0,1,0],
                ["2026-04-07 15",0,0,0,1,0,0,1,-1],
                ["2026-04-07 16",0,0,0,1,0,0,1,1.5],
                ["2026-04-07 17",0,0,0,1,0,0,1,"4"],
                ["2026-04-07 18",0,0,0,1,0,0,1],
                ["2026-04-07 19",99,0,0,1,0,0,1,1],
                ["2026-04-07 20",0,0,-1,1,0,0,1,1],
                ["2026-04-07 21",0,99,0,1,0,0,1,1],
                ["2026-04-07 22",0,-1,0,1,0,0,1,1],
                ["2026-04-07 23",0,0.5,0,1,0,0,1,1],
                ["2026/04/07 21",0,0,0,1,0,0,1,1],
                ["2026-04-08 08",0,0,0,1,0,0,1,1],
                ["2026-04-09 08",0,"0",0,1,0,0,1,1],
                ["2026-04-10 08",0,null,0,1,0,0,1,1],
                "not-a-row"
            ]"""
        )
        assertEquals(obj("""{"totalCompleted":0,"byBot":{"bot-alice":{"completed":0,"interactionDays":3}},"byDay":{}}"""), ledgerJson(compute(emptyList(), usage)))
    }

    @Test
    fun modelIndexIsValidatedAndOtherRowsStillCount() {
        val rows = """[
            ["2026-04-06 10",0,0,0,1,0,0,1,1],
            ["2026-04-06 11",0,1,0,1,0,0,1,1],
            ["2026-04-07 10",0,-1,0,1,0,0,1,1],
            ["2026-04-07 11",0,1.5,0,1,0,0,1,1],
            ["2026-04-08 10",0,"0",0,1,0,0,1,1],
            ["2026-04-09 10",0,null,0,1,0,0,1,1]
        ]"""
        // models 只有一项：下标 0 合法，1 越界
        assertEquals(LedgerBot(0, 1), compute(emptyList(), usageOf("[$BOT]", """["chat"]""", rows)).ledger.byBot["bot-alice"])
        // models 两项时下标 1 也合法，多出 04-06 一天仍去重为 1 天；04-07 / 04-08 / 04-09 仍全跳过
        val two = usageOf("[$BOT]", """["chat"]""", rows, """[$MODEL,{"key":"p/m2","model":"m","name":"M","provider":"p"}]""")
        assertEquals(LedgerBot(0, 1), compute(emptyList(), two).ledger.byBot["bot-alice"])
    }

    @Test
    fun missingModelsDropsEveryRow() {
        val tasks = listOf(done("t-1", "room-1", num(at(3)), "bot-alice"))
        val rows = """[["2026-04-06 10",0,0,0,1,0,0,1,1]]"""
        val expected = obj("""{"totalCompleted":1,"byBot":{"bot-alice":{"completed":1,"interactionDays":0}},"byDay":{"2026-04-03":1}}""")
        val variants = listOf(
            usageOf("[$BOT]", """["chat"]""", rows, "[]"),
            """{"owners":[$BOT],"models":"m","kinds":["chat"],"rows":$rows,"now":"2026-04-15 13"}""",
            """{"owners":[$BOT],"models":null,"kinds":["chat"],"rows":$rows,"now":"2026-04-15 13"}""",
            """{"owners":[$BOT],"kinds":["chat"],"rows":$rows,"now":"2026-04-15 13"}"""
        )
        for (usage in variants) assertEquals(expected, ledgerJson(compute(tasks, usage)), usage)
    }

    @Test
    fun missingOrMalformedUsageDegradesToTasksOnly() {
        val tasks = listOf(done("t-1", "room-1", num(at(3)), "bot-alice"))
        val expected = obj("""{"totalCompleted":1,"byBot":{"bot-alice":{"completed":1,"interactionDays":0}},"byDay":{"2026-04-03":1}}""")
        val degraded = listOf(null, "null", """"x"""", "7", "[]", """{"owners":null,"kinds":[],"rows":[]}""", """{"owners":[],"kinds":"chat","rows":[]}""", """{"owners":[],"kinds":[],"rows":{}}""")
        for (usage in degraded) assertEquals(expected, ledgerJson(compute(tasks, usage)), usage)
    }

    @Test
    fun validRowsWithMissingOrInvalidNowDegradeToNoInteractionDays() {
        // 合法的 owners / kinds / rows 只缺 now 或 now 非法：usageBotDays 为空，账本按「无 usage」口径只剩任务（NIT 1）
        val tasks = listOf(done("t-1", "room-1", num(at(3)), "bot-alice"))
        val expected = obj("""{"totalCompleted":1,"byBot":{"bot-alice":{"completed":1,"interactionDays":0}},"byDay":{"2026-04-03":1}}""")
        val owners = """[{"id":"bot-alice","key":"bot-alice","kind":"bot","name":"A"}]"""
        val rows = """[["2026-04-03 10",0,0,0,0,0,0,1,2]]"""
        val head = """{"owners":$owners,"models":["m"],"kinds":["chat"],"rows":$rows"""
        // now 只校验格式：缺 now 或格式非法（"bad"）降级；格式合法的日历值不在本用例范围
        for (usage in listOf("$head}", "$head,\"now\":\"bad\"}", "$head,\"now\":\"2026-04-15\"}")) {
            assertTrue(usageBotDays(Json.parse(usage)).isEmpty(), usage)
            assertEquals(expected, ledgerJson(compute(tasks, usage)), usage)
        }
        // 同一行配上合法 now：计 1 个往来日
        assertEquals(1, usageBotDays(Json.parse("$head,\"now\":\"2026-04-15 13\"}")).size)
    }

    @Test
    fun usageRowsReadOnlyOwnerKindIdAndKindsAndCalls() {
        val usage = usageOf("""[{"id":"bot-alice","key":"bot-alice","kind":"bot","name":"$SENT"}]""", """["chat"]""", """[["2026-04-06 10",0,0,0,1,0,0,1,1]]""")
        val out = compute(emptyList(), usage)
        assertFalse(Json.encode(ledgerValue(out.cache.ledger)).contains(SENT))
        assertFalse(Json.encode(serializeValue(out.cache)).contains(SENT))
        assertEquals(emptyMap<String, LedgerTaskRecord>(), out.cache.tasks)
    }

    private fun serializeValue(cache: TownLedgerCache): Json.Value.Object = Json.parse(serializeTownLedgerCache(cache)) as Json.Value.Object

    // —— computeTownLedger：缓存、版本与只少不多 ——

    @Test
    fun validCacheMergesWithRemoteAndWinsForTheSameId() {
        val cache = """{"version":1,"tasks":{"t-gone":{"botId":"bot-bob","roomId":"room-2","date":"2026-03-20"},"t-dup":{"botId":"bot-cache","roomId":"room-9","date":"2026-01-01"}},
            "ledger":{"totalCompleted":1,"byBot":{"bot-bob":{"completed":1,"interactionDays":0}},"byDay":{"2026-03-20":1}}}"""
        val out = compute(listOf(done("t-dup", "room-1", num(at(3)), "bot-alice"), done("t-new", "room-1", num(at(4)), "bot-alice")), cache = cache)
        assertEquals(
            obj("""{"totalCompleted":3,"byBot":{"bot-alice":{"completed":1,"interactionDays":0},"bot-bob":{"completed":1,"interactionDays":0},"bot-cache":{"completed":1,"interactionDays":0}},"byDay":{"2026-01-01":1,"2026-03-20":1,"2026-04-04":1}}"""),
            ledgerJson(out)
        )
        assertEquals(LedgerTaskRecord("bot-cache", "room-9", "2026-01-01"), out.cache.tasks["t-dup"])
        assertEquals(TOWN_LEDGER_VERSION, out.cache.version)
    }

    @Test
    fun recomputingWithoutCacheNeverCountsMoreAndOwnCacheIsIdempotent() {
        val usage = usageOf("[$BOT]", """["chat"]""", """[["2026-04-03 10",0,0,0,1,0,0,1,1]]""")
        val tasks = listOf(done("t-keep", "room-1", num(at(3)), "bot-alice"))
        val withCache = compute(tasks, usage, remembered)
        val without = compute(tasks, usage)
        assertTrue(without.ledger.totalCompleted <= withCache.ledger.totalCompleted)
        for ((day, count) in without.ledger.byDay) assertTrue(count <= (withCache.ledger.byDay[day] ?: 0), day)
        for ((botId, bot) in without.ledger.byBot) {
            assertTrue(bot.completed <= (withCache.ledger.byBot[botId]?.completed ?: 0), botId)
            assertTrue(bot.interactionDays <= (withCache.ledger.byBot[botId]?.interactionDays ?: 0), botId)
        }
        // 再用自己写出的缓存重算：结果相同（幂等）
        assertEquals(withCache, compute(tasks, usage, serializeTownLedgerCache(withCache.cache)))
    }

    @Test
    fun staleVersionOrMalformedCacheIsDroppedAsAWhole() {
        val tasks = listOf(done("t-new", "room-1", num(at(5)), "bot-alice"))
        val expected = obj("""{"totalCompleted":1,"byBot":{"bot-alice":{"completed":1,"interactionDays":0}},"byDay":{"2026-04-05":1}}""")
        val expectedCache = obj("""{"version":1,"tasks":{"t-new":{"botId":"bot-alice","roomId":"room-1","date":"2026-04-05"}},"ledger":{"totalCompleted":1,"byBot":{"bot-alice":{"completed":1,"interactionDays":0}},"byDay":{"2026-04-05":1}}}""")
        val broken = listOf(
            """{"version":0,"tasks":{"t-gone":{"botId":"bot-bob","roomId":"room-2","date":"2026-03-20"}},"ledger":{"totalCompleted":1,"byBot":{"bot-bob":{"completed":1,"interactionDays":0}},"byDay":{"2026-03-20":1}}}""",
            """{"version":"1","tasks":{},"ledger":{"totalCompleted":0,"byBot":{},"byDay":{}}}""",
            """{"version":1,"extra":1,"tasks":{},"ledger":{"totalCompleted":0,"byBot":{},"byDay":{}}}""",
            """{"version":1,"tasks":{"t-gone":{"botId":"bot-bob","roomId":"room-2"}},"ledger":{"totalCompleted":0,"byBot":{},"byDay":{}}}""",
            """{"version":1,"tasks":{"t-gone":{"botId":"bot-bob","roomId":"room-2","date":"2026/03/20"}},"ledger":{"totalCompleted":0,"byBot":{},"byDay":{}}}""",
            """{"version":1,"tasks":{"t-gone":{"botId":7,"roomId":"room-2","date":"2026-03-20"}},"ledger":{"totalCompleted":0,"byBot":{},"byDay":{}}}""",
            """{"version":1,"tasks":{},"ledger":{"totalCompleted":"one","byBot":{},"byDay":{}}}""",
            """{"version":1,"tasks":{},"ledger":{"totalCompleted":1,"byBot":{},"byDay":{"2026-03-20":0}}}""",
            """{"version":1,"tasks":{},"ledger":{"totalCompleted":1,"byBot":{"bot-bob":{"completed":1,"interactionDays":-1}},"byDay":{}}}""",
            """"nope"""", "42", "[]"
        )
        for (cache in broken) {
            assertNull(parseTownLedgerCache(json(cache)), cache)
            val out = compute(tasks, cache = cache)
            assertEquals(expected, ledgerJson(out), cache)
            assertEquals(expectedCache, serializeValue(out.cache), cache)
        }
        assertEquals(json(remembered), serializeValue(parseTownLedgerCache(json(remembered))!!))
    }

    @Test
    fun outputAndSerializedCacheCarryOnlyIdsCountsDatesAndVersion() {
        val rooms = json("""[{"id":"room-1","tasks":{"t-b":{"id":"t-b","botId":"bot-zeta","status":"done","updatedAt":${at(9)},"goal":"$SENT"},"t-a":{"id":"t-a","botId":"bot-alpha","status":"done","updatedAt":${at(3)},"summary":"$SENT"}}}]""")
        val out = compute(roomTaskList(rooms))
        val text = serializeTownLedgerCache(out.cache)
        assertFalse(text.contains(SENT))
        for (key in listOf("goal", "summary", "title", "notes", "result", "status", "updatedAt")) assertFalse(text.contains("\"$key\":"), key)
        assertEquals(listOf("t-a", "t-b"), out.cache.tasks.keys.toList())
        assertEquals("""{"version":1,"tasks":{},"ledger":{"totalCompleted":0,"byBot":{},"byDay":{}}}""", serializeTownLedgerCache(TownLedgerCache(1, emptyMap(), TownLedger(0, emptyMap(), emptyMap()))))
        val parsed = parseTownLedgerCache(json(text))
        assertEquals(text, serializeTownLedgerCache(parsed!!))
    }

    @Test
    fun serializedTextIsByteExactForASmallCache() {
        val cache = TownLedgerCache(
            1,
            linkedMapOf("t-1" to LedgerTaskRecord("bot-alice", "room-1", "2026-04-03")),
            TownLedger(1, linkedMapOf("bot-alice" to LedgerBot(1, 0)), linkedMapOf("2026-04-03" to 1))
        )
        assertEquals(
            """{"version":1,"tasks":{"t-1":{"botId":"bot-alice","roomId":"room-1","date":"2026-04-03"}},"ledger":{"totalCompleted":1,"byBot":{"bot-alice":{"completed":1,"interactionDays":0}},"byDay":{"2026-04-03":1}}}""",
            serializeTownLedgerCache(cache)
        )
    }

    // —— 跨端对齐夹具（testdata/pixel-office/ledger：与 Electron 参考实现断言同一份期望） ——

    private fun entryOf(task: Json.Value): RoomTaskEntry {
        val o = task as Json.Value.Object
        val botId = str(o.members["botId"])
        return RoomTaskEntry(
            id = str(o.members["id"])!!,
            botId = if (botId == null || o.members["botId"] is Json.Value.NullValue) null else botId.takeIf { it.isNotBlank() },
            roomId = str(o.members["roomId"]) ?: "",
            status = str(o.members["status"]) ?: "",
            updatedAt = o.members["updatedAt"]
        )
    }

    @Test
    fun sixFixtureCasesMatchTheSharedExpectationInOrder() {
        val cases = obj(readText("testdata/pixel-office/ledger/cases.json"))
        val expected = obj(readText("testdata/pixel-office/ledger/expected.json"))
        assertEquals("pixel-office-ledger-cases/v1", str(cases.members["schema"]))
        assertEquals("pixel-office-ledger-expected/v1", str(expected.members["schema"]))
        assertEquals(LEDGER_CASE_IDS, items(cases.members["cases"]).map { str(member(it, "id")) })
        assertEquals(LEDGER_CASE_IDS, items(expected.members["results"]).map { str(member(it, "id")) })
        items(cases.members["cases"]).forEachIndexed { index, raw ->
            val fixture = raw as Json.Value.Object
            val id = str(fixture.members["id"])!!
            val tasks = items(fixture.members["tasks"]).map(::entryOf)
            val out = compute(tasks, Json.encode(fixture.members["usage"] ?: Json.Value.NullValue), Json.encode(fixture.members["cache"] ?: Json.Value.NullValue), resolveZone(str(fixture.members["timeZone"])))
            val want = (items(expected.members["results"])[index] as Json.Value.Object).members.filterKeys { it != "id" }
            assertEquals(Json.Value.Object(want), ledgerJson(out), id)
            assertFalse(Json.encode(ledgerValue(out.cache.ledger)).contains("SENTINEL-LEDGER"), id)
            assertEquals(1, out.cache.version, id)
        }
    }

    @Test
    fun fixtureIsPresentAndSentinelOnlyLivesInTheInput() {
        assertTrue(readText("testdata/pixel-office/ledger/cases.json").contains("SENTINEL-LEDGER"))
        assertFalse(readText("testdata/pixel-office/ledger/expected.json").contains("SENTINEL-LEDGER"))
    }
}
