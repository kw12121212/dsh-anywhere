package work.keepwriting.core

import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import java.time.Instant
import java.time.ZoneId
import work.keepwriting.core.PixelSceneTestkit.jsonObj
import work.keepwriting.core.PixelSceneTestkit.loadAtlas
import work.keepwriting.core.PixelSceneTestkit.loadSceneSpec

/**
 * 小镇日历纯逻辑测试（移植 Electron town-calendar.test.ts）：日历牌位置（标准与宽广场、多种布局下都是广场地板且不撞公告栏、
 * 宽不足时没有）、相邻交互物、schedules 应答四态解码与降级、可见任务与归属、月视图网格（周一起始）、月标记与日列表（跨时区跨日）、
 * 文案只复用 Schedules 的公共函数；并用哨兵 prompt 断言解码、视图与桥接都不带 prompt。
 */
class PixelTownCalendarTest {
    private val spec: SceneSpec = loadSceneSpec()
    private val atlas: Atlas = loadAtlas()

    @BeforeEach
    fun resetLang() {
        I18n.source = null
        I18n.lang = ChatBars.Lang.ZH
    }

    @AfterEach
    fun restoreLang() {
        I18n.lang = ChatBars.Lang.ZH
    }

    private data class TeamRoom(val id: String, val sectionId: String?, val members: List<String>)

    private data class Team(
        val sections: List<Pair<String, String?>>,
        val rooms: List<TeamRoom>,
        val open: List<String> = emptyList(),
        val agents: List<String> = emptyList()
    )

    private fun layoutOfTeam(team: Team): PixelFloorLayout {
        val bots = ArrayList<Json.Value.Object>()
        for (room in team.rooms) {
            for (member in room.members) {
                bots.add(jsonObj("id" to member, "name" to "Bot $member", "sectionId" to null, "sessionId" to member, "role" to "工程师"))
            }
        }
        for (openId in team.open) {
            bots.add(jsonObj("id" to openId, "name" to "Bot $openId", "sectionId" to null, "sessionId" to openId, "role" to "工程师"))
        }
        val state = jsonObj(
            "mainBotIds" to emptyList<String>(),
            "sections" to team.sections.map { (id, name) -> jsonObj("id" to id, "name" to name) },
            "rooms" to team.rooms.map { room ->
                jsonObj("id" to room.id, "members" to room.members, "sectionId" to room.sectionId, "sessionId" to room.id)
            },
            "bots" to bots,
            "agents" to team.agents.map { jsonObj("id" to it, "name" to "Agent $it") }
        )
        return buildScene(spec, atlas, state, null, null, 0).layouts.values.first()
    }

    private fun town(openCount: Int, roomCount: Int = 1, agents: Int = 0) = Team(
        sections = listOf("sec-a" to "研发"),
        rooms = List(roomCount) { index -> TeamRoom("room-$index", "sec-a", listOf("m-$index")) },
        open = List(openCount) { index -> "open-$index" },
        agents = List(agents) { index -> "agent-$index" }
    )

    /** 手写最小布局：只有广场开放区是给定值，格子全为开放区地板。 */
    private fun layoutWithOpenArea(x: Int, y: Int, width: Int, height: Int): PixelFloorLayout = PixelFloorLayout(
        rules = PixelLayoutRules(),
        floorId = "floor",
        width = width,
        height = height,
        rooms = emptyList(),
        corridorColumns = emptyList(),
        corridorRows = emptyList(),
        openArea = PixelRect(x, y, width, height),
        openSeatCount = 0,
        cells = ByteArray(width * height) { PIXEL_CELL_OPEN_FLOOR }
    )

    private fun key(cell: Cell): String = "${cell.x},${cell.y}"
    private fun keys(cells: List<Cell>): List<String> = cells.map(::key)

    @Test
    fun `standard five wide plaza puts the board at x plus four right of the bulletin board`() {
        val layout = layoutOfTeam(town(0))
        assertEquals(5, layout.openArea.width)
        val cell = calendarBoardCells(layout).single()
        assertEquals(Cell(layout.openArea.x + 4, layout.openArea.y), cell)
        val bulletin = bulletinBoardCells(layout)
        assertEquals(listOf(layout.openArea.x + 1, layout.openArea.x + 2), bulletin.map { it.x })
        assertFalse(keys(bulletin).contains(key(cell)))
        assertEquals(PixelRect(cell.x * 16, cell.y * 16, 16, 16), calendarBoardRect(layout))
    }

    @Test
    fun `wide plazas keep the board on the rightmost cell of the top row`() {
        for (openCount in listOf(1, 3, 6, 7, 12, 13, 25)) {
            val layout = layoutOfTeam(town(openCount))
            val cells = calendarBoardCells(layout)
            assertEquals(1, cells.size, "open=$openCount")
            assertEquals(Cell(layout.openArea.x + layout.openArea.width - 1, layout.openArea.y), cells[0], "open=$openCount")
            assertFalse(keys(bulletinBoardCells(layout)).contains(key(cells[0])), "open=$openCount")
            assertEquals(PixelRect(cells[0].x * 16, cells[0].y * 16, 16, 16), calendarBoardRect(layout), "open=$openCount")
        }
    }

    @Test
    fun `the board cell stays plaza floor away from seats furniture benches bulletin trees lamps alerts and buildings`() {
        val cases = listOf(Triple(0, 1, 0), Triple(1, 1, 0), Triple(3, 2, 0), Triple(7, 2, 1), Triple(12, 5, 0), Triple(25, 12, 2))
        for ((openCount, roomCount, agents) in cases) {
            val label = "open=$openCount rooms=$roomCount agents=$agents"
            val layout = layoutOfTeam(town(openCount, roomCount, agents))
            val cell = calendarBoardCells(layout).single()
            assertEquals(PIXEL_CELL_OPEN_FLOOR, layout.cellKind(cell.x, cell.y), "$label ${key(cell)}")
            for (index in 0 until layout.openSeatCount) {
                val seat = layout.openAreaSeat(index)
                if (seat != null) assertNotEq(key(cell), key(seat), "$label 工位 ${key(seat)}")
            }
            assertTrue(keys(PixelFurniturePlacer.placeOpenArea(layout).map { Cell(it.x, it.y) }).none { it == key(cell) }, "$label 家具")
            assertTrue(keys(benchCells(layout)).none { it == key(cell) }, "$label 长椅")
            assertTrue(keys(bulletinBoardCells(layout)).none { it == key(cell) }, "$label 公告栏")
            assertTrue(keys(townTreeCells(layout)).none { it == key(cell) }, "$label 树")
            assertTrue(keys(townLampCells(layout)).none { it == key(cell) }, "$label 路灯")
            assertTrue(keys(alertCells(layout)).none { it == key(cell) }, "$label 告警格")
            for (room in layout.rooms) {
                val inside = cell.x >= room.x && cell.x < room.x + room.width && cell.y >= room.y && cell.y < room.y + room.height
                assertFalse(inside, "$label ${room.roomId}")
            }
        }
    }

    private fun assertNotEq(expected: String, actual: String, message: String) {
        assertFalse(expected == actual, "$message：不该相等（$expected）")
    }

    @Test
    fun `no board without a plaza or narrower than three while width two is taken by the bulletin`() {
        assertTrue(calendarBoardCells(null).isEmpty())
        assertNull(calendarBoardRect(null))
        assertTrue(calendarBoardInteractables(null).isEmpty())
        val narrow = layoutWithOpenArea(1, 6, 2, 2)
        assertTrue(calendarBoardCells(narrow).isEmpty())
        assertNull(calendarBoardRect(narrow))
        assertEquals(listOf(1, 2), bulletinBoardCells(narrow).map { it.x }) // 公告栏占满顶行两格（x + 0、x + 1）
        val three = layoutWithOpenArea(1, 6, 3, 2)
        assertEquals(listOf(Cell(3, 6)), calendarBoardCells(three))
        assertEquals(listOf(Cell(1, 6), Cell(2, 6)), bulletinBoardCells(three))
    }

    @Test
    fun `interactable is one item with the open-calendar action and vanishes without a board`() {
        val layout = layoutOfTeam(town(0))
        assertEquals(
            listOf(AvatarInteractable("calendar-board", calendarBoardCells(layout)[0], AVATAR_PROMPT_CALENDAR, AvatarAction.OpenCalendar)),
            calendarBoardInteractables(layout)
        )
        assertTrue(calendarBoardInteractables(layoutWithOpenArea(1, 1, 2, 2)).isEmpty())
        assertEquals(AvatarAction.OpenCalendar, findAdjacentInteractable(Cell(layout.openArea.x + 4, layout.openArea.y + 1), calendarBoardInteractables(layout))?.action)
    }

    /** 与 Android core SchedulesTest 同一组夹具：0.3.10 schedulesView 形态；prompt 用哨兵串，任何输出里都不该出现它。 */
    private val sentinel = "SENTINEL-PROMPT-7f3a"
    private val answer: Json.Value = Json.parse(
        """
        {"available":true,"canPause":true,"tasks":[
          {"id":"t1","title":"晨报","prompt":"$sentinel","kind":"daily","time":"09:00:00","timeZone":"Asia/Shanghai","scheduledAt":"2026-11-25T01:00:00.000Z","status":"active","state":"scheduled","sessionId":"s-b1","botId":"b1"},
          {"id":"t2","title":"周报","prompt":"x","kind":"weekly","time":"18:30:00","timeZone":"America/New_York","weekdays":[1,2,3,4,5],"scheduledAt":"2026-11-24T23:30:00.000Z","status":"paused","state":"paused","sessionId":"s-b1","botId":"b1"},
          {"id":"t3","title":"提醒","prompt":"喝水","kind":"at","scheduledAt":"2026-11-24T03:00:00.000Z","status":"active","state":"overdue","sessionId":"s-b2","botId":"b2"},
          {"id":"t4","title":"巡检","prompt":"巡检","kind":"every","everySeconds":7200,"scheduledAt":"2026-11-24T06:00:00.000Z","status":"active","sessionId":"r1","roomId":"r1"},
          {"id":"t5","title":"旧任务","prompt":"x","kind":"cron","expression":"0 9 * * 1","timeZone":"Asia/Shanghai","scheduledAt":"2025-01-06T01:00:00.000Z","status":"ended","state":"finished","sessionId":"s-b2","botId":"b2"},
          {"title":"no id"}
        ]}
        """.trimIndent()
    )!!
    private val ready = decodeSchedulesState(DsbotApi.Result.Ok(answer)) as SchedulesState.Ready
    private fun t(id: String): CalendarTask = ready.tasks.first { it.id == id }

    @Test
    fun `ready decode prefers tasks drops idless items and never carries prompt`() {
        assertTrue(ready.canPause)
        assertEquals(listOf("t1", "t2", "t3", "t4", "t5"), ready.tasks.map { it.id })
        assertEquals(listOf(1, 2, 3, 4, 5), t("t2").weekdays)
        assertEquals(7200L, t("t4").everySeconds)
        assertEquals("r1", t("t4").roomId)
        assertEquals("scheduled", t("t1").state)
        assertEquals("b2", t("t3").botId)
        // 零泄漏：解码结果（数据类的全部字段）与桥接后的文案任务里都没有 prompt 文本，桥接的 prompt 固定空串
        assertFalse(ready.toString().contains(sentinel))
        for (task in ready.tasks) {
            assertFalse(task.toString().contains(sentinel), task.id)
            assertFalse(task.toString().contains("prompt"), task.id)
            assertEquals("", task.toScheduleTask().prompt, task.id)
        }
        assertFalse(t("t1").toScheduleTask().toString().contains(sentinel))
    }

    @Test
    fun `decode takes arrays directly falls back to schedules and items and defaults canPause to false`() {
        fun ok(json: String) = decodeSchedulesState(DsbotApi.Result.Ok(Json.parse(json)!!)) as SchedulesState.Ready
        assertEquals(listOf("a"), ok("""[{"id":"a"}]""").tasks.map { it.id })
        assertFalse(ok("""[{"id":"a"}]""").canPause)
        assertEquals(listOf("s1"), ok("""{"schedules":[{"id":"s1"}]}""").tasks.map { it.id })
        assertEquals(listOf("i1"), ok("""{"items":[{"id":"i1"}]}""").tasks.map { it.id })
        assertEquals(listOf("task"), ok("""{"tasks":[{"id":"task"}],"schedules":[{"id":"legacy"}]}""").tasks.map { it.id })
        assertEquals(SchedulesState.Ready(emptyList(), false), ok("""{"tasks":[]}"""))
        assertEquals(SchedulesState.Ready(emptyList(), false), ok("""{}"""))
        assertEquals(SchedulesState.Ready(emptyList(), false), ok("""null"""))
    }

    @Test
    fun `decode degrades to disabled unsupported or error`() {
        assertEquals(SchedulesState.Disabled, decodeSchedulesState(DsbotApi.Result.Ok(Json.parse("""{"available":false,"tasks":[]}""")!!)))
        assertTrue(decodeSchedulesState(DsbotApi.Result.Ok(Json.parse("""{"available":true,"tasks":[]}""")!!)) is SchedulesState.Ready)
        assertEquals(SchedulesState.Unsupported, decodeSchedulesState(DsbotApi.Result.BotError("bot/not-found", "Target not found")))
        assertEquals(SchedulesState.Error, decodeSchedulesState(DsbotApi.Result.BotError("bot/other", "boom")))
        assertEquals(SchedulesState.Error, decodeSchedulesState(DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK)))
        assertEquals(SchedulesState.Error, decodeSchedulesState(null))
    }

    @Test
    fun `only active or paused tasks with a parsable date are visible`() {
        val base = t("t1")
        fun task(id: String, status: String, scheduledAt: String?) = base.copy(id = id, status = status, scheduledAt = scheduledAt)
        val list = listOf(
            task("on", "active", "2026-11-25T01:00:00.000Z"),
            task("paused", "paused", "2026-11-25T01:00:00.000Z"),
            task("ended", "ended", "2025-01-06T01:00:00.000Z"),
            task("finished", "finished", "2026-11-25T01:00:00.000Z"),
            task("weird", "someday", "2026-11-25T01:00:00.000Z"),
            task("invalid", "active", "not a date"),
            task("missing", "active", null)
        )
        assertEquals(listOf("on", "paused"), calendarVisibleTasks(list).map { it.id })
        assertEquals(Instant.parse("2026-11-25T01:00:00.000Z").toEpochMilli(), epochOf("2026-11-25T01:00:00.000Z"))
        assertNull(epochOf("nope"))
        assertNull(epochOf(null))
        assertNull(epochOf(""))
    }

    @Test
    fun `owner prefers a non-empty bot id then the room id`() {
        assertEquals("b1", ownerIdOf(t("t1")))
        assertEquals("r1", ownerIdOf(t("t4")))
        assertEquals("r1", ownerIdOf(t("t1").copy(botId = "", roomId = "r1")))
        assertNull(ownerIdOf(t("t1").copy(botId = null, roomId = null)))
        assertEquals("b1", ownerIdOf(t("t1").copy(roomId = null)))
    }

    @Test
    fun `month grid starts on monday with nulls outside the month`() {
        val nov = calendarMonthGrid(2026, 11) // 2026-11-01 是周日
        assertEquals(42, nov.size)
        assertTrue(nov.take(6).all { it == null })
        assertEquals(CalendarDayCell(1, "2026-11-01"), nov[6])
        assertEquals(CalendarDayCell(30, "2026-11-30"), nov[35])
        assertTrue(nov.drop(36).all { it == null })
        val feb = calendarMonthGrid(2024, 2) // 闰年，2024-02-01 是周四
        assertEquals(35, feb.size)
        assertTrue(feb.take(3).all { it == null })
        assertEquals(CalendarDayCell(1, "2024-02-01"), feb[3])
        assertEquals(CalendarDayCell(29, "2024-02-29"), feb[31])
        val sep = calendarMonthGrid(2026, 9) // 2026-09-01 是周二
        assertEquals(35, sep.size)
        assertNull(sep[0])
        assertEquals(CalendarDayCell(1, "2026-09-01"), sep[1])
        assertEquals(CalendarDayCell(30, "2026-09-30"), sep[30])
        assertEquals(28, calendarMonthGrid(2027, 2).count { it != null }) // 平年二月
    }

    private val base = t("t1").copy(timeZone = null, weekdays = emptyList(), expression = null, everySeconds = null, state = "scheduled", sessionId = null)
    private val mixed = listOf(
        base.copy(id = "a", status = "active", scheduledAt = "2026-11-24T23:30:00.000Z", botId = "botA", roomId = null),
        base.copy(id = "b", status = "paused", scheduledAt = "2026-11-25T01:00:00.000Z", botId = "botB", roomId = null),
        base.copy(id = "a0", status = "active", scheduledAt = "2026-11-25T01:00:00.000Z", botId = "botB", roomId = "room-1"),
        base.copy(id = "d", status = "ended", scheduledAt = "2026-11-25T01:00:00.000Z", botId = "botB", roomId = null),
        base.copy(id = "none", status = "active", scheduledAt = "2026-11-25T01:00:00.000Z", botId = null, roomId = null)
    )
    private val shanghai = ZoneId.of("Asia/Shanghai")
    private val newYork = ZoneId.of("America/New_York")

    @Test
    fun `local date keys follow the zone across day and year boundaries`() {
        val ms = Instant.parse("2026-11-24T16:30:00.000Z").toEpochMilli()
        assertEquals("2026-11-25", localDateKey(ms, shanghai))
        assertEquals("2026-11-24", localDateKey(ms, newYork))
        assertEquals("00:30", localClock(ms, shanghai))
        assertEquals("11:30", localClock(ms, newYork))
        val nye = Instant.parse("2025-12-31T20:00:00.000Z").toEpochMilli()
        assertEquals("2026-01-01", localDateKey(nye, shanghai))
        assertEquals("2025-12-31", localDateKey(nye, newYork))
    }

    @Test
    fun `month counts and day lists follow the zone the owner filter and sort order`() {
        assertEquals(mapOf("2026-11-25" to 4), monthDayCounts(mixed, 2026, 11, shanghai))
        assertEquals(mapOf("2026-11-24" to 4), monthDayCounts(mixed, 2026, 11, newYork))
        assertEquals(mapOf("2026-11-25" to 2), monthDayCounts(mixed, 2026, 11, shanghai, "botB"))
        assertEquals(emptyMap<String, Int>(), monthDayCounts(mixed, 2026, 11, shanghai, "nobody"))
        assertEquals(emptyMap<String, Int>(), monthDayCounts(mixed, 2026, 12, shanghai))
        // 跨年：纽约的 12 月 31 日下午在上海已是次年 1 月 1 日
        val nye = listOf(base.copy(id = "nye", status = "active", scheduledAt = "2025-12-31T20:00:00.000Z", botId = null, roomId = null))
        assertEquals(emptyMap<String, Int>(), monthDayCounts(nye, 2025, 12, shanghai))
        assertEquals(mapOf("2026-01-01" to 1), monthDayCounts(nye, 2026, 1, shanghai))
        assertEquals(mapOf("2025-12-31" to 1), monthDayCounts(nye, 2025, 12, newYork))
        // 日列表按 scheduledAt 升序、同一时刻按 id 码点升序；已结束与未归属（过滤时）按规则处理
        assertEquals(listOf("a", "a0", "b", "none"), tasksOnDay(mixed, "2026-11-25", shanghai).map { it.id })
        assertEquals(listOf("a0", "b"), tasksOnDay(mixed, "2026-11-25", shanghai, "botB").map { it.id })
        assertEquals(listOf("a", "a0", "b", "none"), tasksOnDay(mixed, "2026-11-24", newYork).map { it.id })
        assertTrue(tasksOnDay(mixed, "2026-11-24", shanghai).isEmpty())
        assertTrue(tasksOnDay(mixed, "2026-11-25", shanghai, "none-such").isEmpty())
    }

    /** 与 Android core SchedulesTest 同一组注入值：2026-11-24 12:00 上海。 */
    private val now = Instant.parse("2026-11-24T04:00:00Z").toEpochMilli()

    @Test
    fun `timing and next texts reuse the Schedules public functions through an empty prompt bridge`() {
        fun timing(task: CalendarTask) = Schedules.timingText(task.toScheduleTask(), now, shanghai)
        fun next(task: CalendarTask) = Schedules.nextText(task.toScheduleTask(), now, shanghai)
        assertEquals("每天 09:00", timing(t("t1")))
        assertEquals("每个工作日 18:30（America/New_York）", timing(t("t2")))
        assertEquals("一次，11月24日 11:00", timing(t("t3")))
        assertEquals("每 2 小时", timing(t("t4")))
        assertEquals("按计划 0 9 * * 1", timing(t("t5")))
        assertEquals("每周一、周三 07:05", timing(t("t2").copy(weekdays = listOf(3, 1), time = "07:05:00", timeZone = null)))
        assertEquals("每个周末 07:05:30", timing(t("t2").copy(weekdays = listOf(6, 7), time = "07:05:30", timeZone = "Asia/Shanghai")))
        assertEquals("自定义计划", timing(t("t5").copy(kind = "rrule")))
        assertEquals("一次", timing(t("t3").copy(scheduledAt = "nope")))
        assertEquals("", timing(t("t1").copy(kind = "someday")))
        assertEquals("下次：11月25日 09:00", next(t("t1")))
        assertEquals("已暂停", next(t("t2")))
        assertEquals("已逾期：11月24日 11:00", next(t("t3")))
        assertEquals("已逾期：11月24日 11:00", next(t("t3").copy(state = null)))
        assertEquals("已结束", next(t("t5")))
        assertEquals("09:00", Schedules.clock(t("t1").time))
        assertEquals("每 2 小时", Schedules.everyText(t("t4").everySeconds!!))
        assertEquals("周一、周三", Schedules.weekdayNames(listOf(1, 3)))
        I18n.lang = ChatBars.Lang.EN
        assertEquals("Every day at 09:00", timing(t("t1")))
        assertEquals("Every weekday at 18:30 (America/New_York)", timing(t("t2")))
        assertEquals("Every Mon, Wed at 07:05", timing(t("t2").copy(weekdays = listOf(3, 1), time = "07:05:00", timeZone = null)))
        assertEquals("On the schedule 0 9 * * 1 (America/New_York)", timing(t("t5").copy(timeZone = "America/New_York")))
        assertEquals("Custom schedule", timing(t("t5").copy(kind = "rrule")))
        assertEquals("Once, Nov 24, 11:00", timing(t("t3")))
        assertEquals("Next: Nov 25, 09:00", next(t("t1")))
        assertEquals("Paused", next(t("t2")))
        assertEquals("Overdue: Nov 24, 11:00", next(t("t3")))
        assertEquals("Finished", next(t("t5")))
        assertEquals("Jan 6, 2025, 09:00", Schedules.dayAndTime(Instant.parse("2025-01-06T01:00:00Z").toEpochMilli(), now, shanghai))
    }
}
