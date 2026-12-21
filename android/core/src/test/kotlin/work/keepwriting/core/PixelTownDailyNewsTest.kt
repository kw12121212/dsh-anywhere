package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.ZonedDateTime

/**
 * 小镇日报纯逻辑测试（移植 Electron town-daily-news.test.ts）：日界按注入时区、最近 7 天、已读记录形态、信箱位置与化身交互物、
 * 等你处理最早时间戳、目标截断，以及四栏（昨日收成 / 等你处理 / 今日日程 / 小镇新闻）的确定性推算与降级——全部注入 now / 时区，
 * 不读系统时钟，不写存储（本机存储由 app 层承担）。
 */
class PixelTownDailyNewsTest {
    companion object {
        private const val TODAY = "2026-12-20"
        private const val YESTERDAY = "2026-12-19"
        private const val TWO_DAYS_AGO = "2026-12-18"
    }

    private val zone: ZoneId = ZoneId.of("Asia/Shanghai")

    /** 2026-12-20 00:30（Asia/Shanghai）= 2026-12-19T16:30Z。 */
    private val now: Long = utc(2026, 12, 19, 16, 30)

    private fun utc(year: Int, month: Int, day: Int, hour: Int, minute: Int = 0, second: Int = 0): Long =
        ZonedDateTime.of(year, month, day, hour, minute, second, 0, ZoneOffset.UTC).toInstant().toEpochMilli()

    private fun json(text: String): Json.Value = Json.parse(text)!!
    private fun num(text: String): Json.Value = Json.Value.NumberValue(text)
    private fun str(value: Json.Value?): String? = (value as? Json.Value.StringValue)?.value

    private val projects: List<TownProject> = parseTownProjects(
        json(
            """{"schema":"pixel-office-town-projects/v1","projects":[
                {"id":"fountain","nameKey":"townProjectFountain","placement":"plaza-bottom-center","threshold":10,"tiles":["town-fountain"]},
                {"id":"slabs","nameKey":"townProjectSlabs","placement":"main-road-row","threshold":30,"tiles":["town-slab-straight"]},
                {"id":"lamps","nameKey":"townProjectLamps","placement":"lamp-cells","threshold":60,"tiles":["town-lamp-lit"]},
                {"id":"flowerbeds","nameKey":"townProjectFlowerbeds","placement":"plaza-bottom-corners","threshold":100,"tiles":["town-flowerbed"]},
                {"id":"signs","nameKey":"townProjectSigns","placement":"building-sign-rows","threshold":150,"tiles":["town-sign-gold"]},
                {"id":"arch","nameKey":"townProjectArch","placement":"main-road-entry","threshold":250,"tiles":["town-arch-left","town-arch-right"]}
            ]}"""
        )
    )

    private class TaskFixture(val id: String, val botId: String?, val date: String, val goal: String? = null)

    /** 按夹具生成账本任务记录与账本（byDay / byBot 与 computeTownLedger 同口径）。 */
    private fun ledgerOf(tasks: List<TaskFixture>, usage: Json.Value?): Pair<TownLedger, Map<String, LedgerTaskRecord>> {
        val ledgerTasks = LinkedHashMap<String, LedgerTaskRecord>()
        val byDay = LinkedHashMap<String, Int>()
        val completed = LinkedHashMap<String, Int>()
        for (task in tasks) {
            ledgerTasks[task.id] = LedgerTaskRecord(task.botId, "room-1", task.date)
            byDay[task.date] = (byDay[task.date] ?: 0) + 1
            if (task.botId != null) completed[task.botId] = (completed[task.botId] ?: 0) + 1
        }
        val days = HashMap<String, MutableSet<String>>()
        for (row in usageBotDays(usage)) days.getOrPut(row.botId) { HashSet() }.add(row.date)
        val byBot = LinkedHashMap<String, LedgerBot>()
        for (botId in (completed.keys + days.keys).toSortedSet { a, b -> codepointCompare(a, b) }) {
            val entry = LedgerBot(completed[botId] ?: 0, days[botId]?.size ?: 0)
            if (entry.completed == 0 && entry.interactionDays == 0) continue
            byBot[botId] = entry
        }
        return TownLedger(tasks.size, byBot, byDay) to ledgerTasks
    }

    private fun roomsOf(tasks: List<TaskFixture>): Json.Value = Json.Value.Array(
        listOf(
            Json.Value.Object(
                mapOf(
                    "id" to Json.Value.StringValue("room-1"),
                    "tasks" to Json.Value.Object(
                        tasks.associate {
                            it.id to Json.Value.Object(
                                mapOf(
                                    "id" to Json.Value.StringValue(it.id),
                                    "goal" to (it.goal?.let(Json.Value::StringValue) ?: Json.Value.NullValue),
                                    "status" to Json.Value.StringValue("done")
                                )
                            )
                        }
                    )
                )
            )
        )
    )

    private fun task(id: String, title: String, scheduledAt: String?): CalendarTask = CalendarTask(
        id = id, title = title, kind = "once", scheduledAt = scheduledAt, everySeconds = null, time = null, timeZone = null,
        weekdays = emptyList(), expression = null, status = "active", state = null, sessionId = null, botId = null, roomId = null
    )

    private fun iso(ms: Long): String = java.time.Instant.ofEpochMilli(ms).toString()

    private fun input(
        dayKey: String = TODAY,
        ledger: TownLedger? = null,
        ledgerTasks: Map<String, LedgerTaskRecord>? = null,
        rooms: Json.Value? = null,
        usage: Json.Value? = null,
        usageAvailable: Boolean = false,
        projects: List<TownProject>? = this.projects,
        pending: DailyNewsPending? = null,
        schedules: SchedulesState? = null,
        live: Boolean = true
    ) = DailyNewsInput(dayKey, now, zone, rooms, ledger, ledgerTasks, usage, usageAvailable, projects, pending, schedules, live)

    /** usage 应答：owners 里每个 Bot 一项，rows 的 (hour, owner, kind, calls) 由调用方给。 */
    private fun usageOf(vararg rows: List<Any>): Json.Value {
        val owners = rows.map { it[1] as String }.distinct()
        val kinds = listOf("chat", "group")
        val encoded = rows.joinToString(",") { r -> """["${r[0]}",${owners.indexOf(r[1])},0,${kinds.indexOf(r[2])},1,0,0,1,${r[3]}]""" }
        return json("""{"owners":[${owners.joinToString(",") { """{"kind":"bot","id":"$it"}""" }}],"models":["m"],"kinds":["chat","group"],"rows":[$encoded],"now":"2026-04-15 13"}""")
    }

    // —— 日界与日历算术 ——

    @Test
    fun dayBoundaryFollowsTheInjectedZone() {
        val shanghaiMidnight = utc(2026, 12, 19, 16, 0)
        assertEquals(TODAY, localDayKey(shanghaiMidnight, zone))
        assertEquals(YESTERDAY, localDayKey(shanghaiMidnight, ZoneOffset.UTC))
        val shanghaiLastMinute = utc(2026, 12, 20, 15, 59, 59)
        assertEquals(TODAY, localDayKey(shanghaiLastMinute, zone))
        assertEquals("2026-12-21", localDayKey(shanghaiLastMinute + 1000, zone))
        // 跨时区：上海 2026-12-20 00:30 在纽约还是 12-19
        assertEquals(TODAY, localDayKey(now, zone))
        assertEquals(YESTERDAY, localDayKey(now, ZoneId.of("America/New_York")))
    }

    @Test
    fun previousDayKeyCrossesMonthYearAndLeapDay() {
        assertEquals("2026-02-28", previousDayKey("2026-03-01"))
        assertEquals("2024-02-29", previousDayKey("2024-03-01"))
        assertEquals("2025-12-31", previousDayKey("2026-01-01"))
        assertEquals("2025-12-30", previousDayKey("2025-12-31"))
        assertEquals(YESTERDAY, previousDayKey(TODAY))
        for (bad in listOf("", "x", "2026-2-3", "2026-02-30", "2026-13-01", "20261220", " 2026-12-19", "0099-01-01")) assertEquals("", previousDayKey(bad), bad)
    }

    @Test
    fun recentNewsDaysAreTodayThenSixDaysBack() {
        assertEquals(7, DAILY_NEWS_DAYS)
        assertEquals(listOf("2026-12-20", "2026-12-19", "2026-12-18", "2026-12-17", "2026-12-16", "2026-12-15", "2026-12-14"), recentNewsDays(TODAY))
        assertEquals(listOf("2026-01-03", "2026-01-02", "2026-01-01", "2025-12-31", "2025-12-30", "2025-12-29", "2025-12-28"), recentNewsDays("2026-01-03"))
        assertEquals(3, recentNewsDays(TODAY, 3).size)
        assertEquals(emptyList<String>(), recentNewsDays("bad"))
    }

    @Test
    fun publishDayFollowsTheInjectedZone() {
        val (ledger, ledgerTasks) = ledgerOf(listOf(TaskFixture("t-sh", "bot-a", YESTERDAY), TaskFixture("t-utc", "bot-a", TWO_DAYS_AGO)), null)
        val inShanghai = buildDailyNews(input(dayKey = localDayKey(now, zone), ledger = ledger, ledgerTasks = ledgerTasks, projects = emptyList()))
        val utcZone = ZoneOffset.UTC
        val inUtc = buildDailyNews(input(dayKey = localDayKey(now, utcZone), ledger = ledger, ledgerTasks = ledgerTasks, projects = emptyList()).copy(zone = utcZone))
        assertEquals(TODAY, inShanghai.dayKey)
        assertEquals(YESTERDAY, inShanghai.harvest?.day)
        assertEquals(1, inShanghai.harvest?.total)
        assertEquals(YESTERDAY, inUtc.dayKey)
        assertEquals(TWO_DAYS_AGO, inUtc.harvest?.day)
        assertEquals(1, inUtc.harvest?.total)
    }

    // —— 已读记录 ——

    @Test
    fun readDayRecordIsExactlyVersionAndDay() {
        assertEquals(1, DAILY_NEWS_VERSION)
        assertEquals("""{"version":1,"day":"$TODAY"}""", serializeDailyReadDay(TODAY))
        assertEquals(TODAY, parseDailyNewsReadDay(json(serializeDailyReadDay(TODAY))))
        val bad = listOf<String?>(
            null, "", "{", "null", "[]", """"$TODAY"""",
            """{"version":2,"day":"$TODAY"}""", """{"version":1}""", """{"day":"$TODAY"}""",
            """{"version":1,"day":"$TODAY","extra":1}""", """{"version":"1","day":"$TODAY"}""",
            """{"version":1,"day":"2026/12/20"}""", """{"version":1,"day":20261220}""", """{"version":1,"day":null}"""
        )
        for (raw in bad) assertNull(parseDailyNewsReadDay(raw?.takeIf { it.isNotEmpty() }?.let { Json.parse(it) }), raw)
    }

    @Test
    fun unreadUnlessReadDayEqualsToday() {
        assertFalse(isDailyNewsUnread(TODAY, TODAY))
        assertTrue(isDailyNewsUnread(YESTERDAY, TODAY))
        assertTrue(isDailyNewsUnread("2026-12-21", TODAY))
        assertTrue(isDailyNewsUnread(null, TODAY))
        assertTrue(isDailyNewsUnread("", TODAY))
    }

    // —— 信箱位置、瓦片与化身交互物 ——

    private fun area(width: Int, x: Int = 2, y: Int = 3, height: Int = 4): PixelFloorLayout {
        val w = 24
        val h = 12
        val cells = ByteArray(w * h)
        for (yy in y until y + height) for (xx in x until x + width) cells[yy * w + xx] = PIXEL_CELL_OPEN_FLOOR
        return PixelFloorLayout(PixelLayoutRules(), "stub", w, h, emptyList(), emptyList(), emptyList(), PixelRect(x, y, width, height), 0, cells)
    }

    @Test
    fun mailboxIsTheSecondToLastCellOfThePlazaTopRow() {
        assertEquals(Cell(2 + 5 - 2, 3), mailboxCell(area(5)))
        assertEquals(Cell(4, 0), mailboxCell(area(6, 0, 0)))
        assertEquals(Cell(15, 5), mailboxCell(area(7, 10, 5)))
        // 宽 2 撞社区告示、宽 3 / 4 撞公告栏、宽 1 候选格落在开放区外：都省略
        assertNull(mailboxCell(area(2)))
        assertNull(mailboxCell(area(3)))
        assertNull(mailboxCell(area(4)))
        assertNull(mailboxCell(area(1)))
    }

    @Test
    fun noMailboxWithoutAnOpenArea() {
        assertNull(mailboxCell(null))
        val zero = area(5, height = 0)
        assertNull(mailboxCell(zero))
    }

    @Test
    fun mailboxTileRectAndInteractable() {
        assertEquals("town-mailbox", MAILBOX_TILE)
        assertEquals("town-mailbox-flag", MAILBOX_FLAG_TILE)
        assertEquals(MAILBOX_FLAG_TILE, mailboxTile(true))
        assertEquals(MAILBOX_TILE, mailboxTile(false))
        assertEquals(PixelRect(5 * 16, 3 * 16, 16, 16), mailboxRect(area(5)))
        assertNull(mailboxRect(area(3)))
        assertEquals(listOf(AvatarInteractable("mailbox", Cell(5, 3), "avatarMailbox", AvatarAction.OpenMailbox)), mailboxInteractables(area(5)))
        assertEquals(mailboxCell(area(5)), mailboxInteractables(area(5)).first().cell)
        assertEquals(emptyList<AvatarInteractable>(), mailboxInteractables(area(4)))
        assertEquals(emptyList<AvatarInteractable>(), mailboxInteractables(null))
    }

    // —— 等你处理最早时间戳 ——

    @Test
    fun earliestPendingAtTakesTheSmallestFinitePositiveTimestamp() {
        fun needsYou(ats: List<String>) = json("""{"total":${ats.size},"sections":[{"kind":"mixed","items":[${ats.joinToString(",") { """{"kind":"k","at":$it}""" }}]}]}""")
        assertEquals(120L, earliestPendingAt(needsYou(listOf("500", "null", "120", """"x"""", "300"))))
        assertNull(earliestPendingAt(needsYou(listOf("0", "-3", "1e999", "null"))))
        assertNull(earliestPendingAt(needsYou(emptyList())))
        assertNull(earliestPendingAt(json("""{"total":0,"sections":[]}""")))
        assertNull(earliestPendingAt(null))
        val multi = json("""{"total":3,"sections":[{"kind":"approval","items":[{"at":900}]},{"kind":"question","items":[{"at":null}]},{"kind":"secret","items":[{"at":899}]}]}""")
        assertEquals(899L, earliestPendingAt(multi))
    }

    // —— 目标截断 ——

    @Test
    fun goalIsCompactedAndCutToFortyCodePoints() {
        assertEquals(40, DAILY_NEWS_GOAL_LIMIT)
        assertEquals("多个 空白", truncateGoal("  多个   空白  "))
        assertEquals("a b", truncateGoal("\ta\n\r\ufeffb"))
        assertEquals("a b", truncateGoal("a\u00A0\u1680\u2000\u200A\u2028\u2029\u202F\u205F\u3000\uFEFFb"))
        assertEquals("a b", truncateGoal("\u00A0\u2000a\u202F\uFEFFb\u3000\u00A0"))
        val forty = "字".repeat(40)
        assertEquals(forty, truncateGoal(forty))
        assertEquals(forty + "…", truncateGoal("字".repeat(41)))
        // 增补平面的字符按码点计，不会切坏
        val emoji = "\uD83C\uDF3E".repeat(41)
        assertEquals("\uD83C\uDF3E".repeat(40) + "…", truncateGoal(emoji))
    }

    // —— 四栏 ——

    @Test
    fun harvestGroupsYesterdayByBotWithUnassignedLastAndTruncatedGoals() {
        val tasks = listOf(
            TaskFixture("t-b", "bot-b", YESTERDAY, "目标 b"),
            TaskFixture("t-a", "bot-a", YESTERDAY, "目标 a"),
            TaskFixture("t-u", null, YESTERDAY),
            TaskFixture("t-x", "bot-a", TWO_DAYS_AGO),
            TaskFixture("t-long", "bot-a", YESTERDAY, "长".repeat(45))
        )
        val (ledger, ledgerTasks) = ledgerOf(tasks, null)
        val issue = buildDailyNews(input(ledger = ledger, ledgerTasks = ledgerTasks, rooms = roomsOf(tasks), projects = emptyList()))
        val harvest = issue.harvest!!
        assertEquals(YESTERDAY, harvest.day)
        assertEquals(4, harvest.total)
        assertEquals(listOf("bot-a", "bot-b", null), harvest.groups.map { it.botId })
        assertEquals(listOf(2, 1, 1), harvest.groups.map { it.count })
        // 组内按 task id 码点序；目标缺失的只计数
        assertEquals(listOf(DailyNewsHarvestGoal("t-a", "目标 a"), DailyNewsHarvestGoal("t-long", "长".repeat(40) + "…")), harvest.groups[0].goals)
        assertEquals(listOf(DailyNewsHarvestGoal("t-b", "目标 b")), harvest.groups[1].goals)
        assertEquals(emptyList<DailyNewsHarvestGoal>(), harvest.groups[2].goals)
    }

    @Test
    fun harvestIsNullWithoutLedgerOrTaskRecords() {
        assertNull(buildDailyNews(input(projects = emptyList())).harvest)
        val (ledger, _) = ledgerOf(listOf(TaskFixture("t-a", "bot-a", YESTERDAY)), null)
        assertNull(buildDailyNews(input(ledger = ledger, ledgerTasks = null, projects = emptyList())).harvest)
        // 任务记录为空映射（不是 null）：收成为空而非缺失
        assertEquals(DailyNewsHarvest(YESTERDAY, 0, emptyList()), buildDailyNews(input(ledger = ledger, ledgerTasks = emptyMap(), projects = emptyList())).harvest)
        // 非法发布日没有前一日
        assertNull(buildDailyNews(input(dayKey = "2026-02-30", ledger = ledger, ledgerTasks = emptyMap(), projects = emptyList())).harvest)
    }

    @Test
    fun waitingIsLiveOnlyAndClampsWaitToZero() {
        val live = buildDailyNews(input(projects = emptyList(), pending = DailyNewsPending(3, now - 5000)))
        assertEquals(DailyNewsWaiting(3, now - 5000, 5000), live.waiting)
        assertEquals(DailyNewsWaiting(2, null, null), buildDailyNews(input(projects = emptyList(), pending = DailyNewsPending(2, null))).waiting)
        // 未来时间戳：等待不小于 0；非法（0）时间戳按没有
        assertEquals(DailyNewsWaiting(1, null, null), buildDailyNews(input(projects = emptyList(), pending = DailyNewsPending(1, 0))).waiting)
        assertEquals(DailyNewsWaiting(1, now + 5000, 0), buildDailyNews(input(projects = emptyList(), pending = DailyNewsPending(1, now + 5000))).waiting)
        assertEquals(DailyNewsWaiting(0, null, null), buildDailyNews(input(projects = emptyList(), pending = DailyNewsPending(-4, null))).waiting)
        assertNull(buildDailyNews(input(projects = emptyList())).waiting)
        assertNull(buildDailyNews(input(projects = emptyList(), pending = DailyNewsPending(3, now), live = false)).waiting)
    }

    @Test
    fun scheduleCountsTodaysVisibleTasksAndPicksTheNearest() {
        val morning = task("t-morning", "晨会", iso(utc(2026, 12, 19, 23, 0))) // 上海 07:00 今天
        val evening = task("t-evening", "复盘", iso(utc(2026, 12, 20, 12, 0))) // 上海 20:00 今天
        val tomorrow = task("t-tomorrow", "明天", iso(utc(2026, 12, 20, 17, 0))) // 上海 次日 01:00
        val paused = task("t-paused", "已暂停", iso(utc(2026, 12, 20, 2, 0))).copy(status = "paused")
        val ready = SchedulesState.Ready(listOf(morning, evening, tomorrow, paused), canPause = true)
        val schedule = buildDailyNews(input(projects = emptyList(), schedules = ready)).schedule!!
        // 暂停的日程也算可见（与日历同一口径）：今天 3 条；距 now（00:30）最近的是 07:00
        assertEquals(3, schedule.count)
        assertEquals(DailyNewsNearest("晨会", utc(2026, 12, 19, 23, 0)), schedule.nearest)
        // 没有今日日程
        val none = buildDailyNews(input(projects = emptyList(), schedules = SchedulesState.Ready(emptyList(), false))).schedule!!
        assertEquals(DailyNewsSchedule(0, null), none)
        // 并列取较早：now 是上海 00:30，前后各 30 分钟都还在今天
        val tie = SchedulesState.Ready(listOf(task("t-late", "晚", iso(now + 1_800_000)), task("t-early", "早", iso(now - 1_800_000))), false)
        assertEquals(DailyNewsNearest("早", now - 1_800_000), buildDailyNews(input(projects = emptyList(), schedules = tie)).schedule!!.nearest)
        // 回看日或日程未就绪：null
        assertNull(buildDailyNews(input(projects = emptyList(), schedules = ready, live = false)).schedule)
        assertNull(buildDailyNews(input(projects = emptyList(), schedules = SchedulesState.Disabled)).schedule)
        assertNull(buildDailyNews(input(projects = emptyList())).schedule)
    }

    @Test
    fun newsReportsProjectsAndHeartsNewlyUnlockedYesterday() {
        // 前前日累计 9、前一日累计 11：喷泉（10）在前一日新解锁；slabs（30）没有
        val tasks = listOf(
            TaskFixture("a1", "bot-a", TWO_DAYS_AGO), TaskFixture("a2", "bot-a", TWO_DAYS_AGO), TaskFixture("a3", "bot-a", TWO_DAYS_AGO),
            TaskFixture("a4", "bot-a", TWO_DAYS_AGO), TaskFixture("b1", "bot-b", TWO_DAYS_AGO), TaskFixture("b2", "bot-b", TWO_DAYS_AGO),
            TaskFixture("a5", "bot-a", YESTERDAY), TaskFixture("a6", "bot-a", YESTERDAY), TaskFixture("c1", null, TWO_DAYS_AGO),
            TaskFixture("b3", "bot-b", YESTERDAY), TaskFixture("b4", "bot-b", YESTERDAY)
        )
        // bot-a 前前日 4 个任务 + 2 个往来日 = 10 点（1 心）；前一日 6 个任务 + 3 个往来日 = 15 点（1 心）→ 没有新心
        // bot-b 前前日 2 个任务 = 4 点（0 心）；前一日 4 个任务 + 1 个往来日 = 9 点（0 心）→ 没有新心
        val usage = usageOf(
            listOf("2026-12-17 10", "bot-a", "chat", 1), listOf("2026-12-17 11", "bot-a", "group", 1), listOf("2026-12-16 10", "bot-a", "chat", 1),
            listOf("2026-12-19 10", "bot-b", "chat", 1)
        )
        val (ledger, ledgerTasks) = ledgerOf(tasks, usage)
        val issue = buildDailyNews(input(ledger = ledger, ledgerTasks = ledgerTasks, rooms = roomsOf(tasks), usage = usage, usageAvailable = true))
        val news = issue.news!!
        assertEquals(listOf("fountain"), news.projects!!.map { it.id })
        // bot-a：前一日 5 个任务 + 3 个往来日 = 13 点 → 1 心，与前一日之前（4 任务 + 3 往来日 = 11 点 → 1 心）相同
        // bot-b：前一日之前 2 任务 + 1 往来日 = 5 点 → 0 心；前一日 4 任务 + 1 往来日 = 9 点 → 0 心
        assertEquals(emptyList<DailyNewsHeartNews>(), news.hearts)
    }

    @Test
    fun newsDegradesPerSource() {
        val tasks = listOf(TaskFixture("a1", "bot-a", YESTERDAY), TaskFixture("a2", "bot-a", TWO_DAYS_AGO))
        val (ledger, ledgerTasks) = ledgerOf(tasks, null)
        // usage 不可用：心隐藏，项目仍可算
        val noUsage = buildDailyNews(input(ledger = ledger, ledgerTasks = ledgerTasks)).news!!
        assertTrue(noUsage.projects != null)
        assertNull(noUsage.hearts)
        // 项目表为空：项目隐藏，心仍可算（usage 可用）
        val usage = usageOf(listOf("2026-12-18 10", "bot-a", "chat", 1), listOf("2026-12-19 10", "bot-a", "chat", 1))
        val (ledgerU, tasksU) = ledgerOf(tasks, usage)
        val noProjects = buildDailyNews(input(ledger = ledgerU, ledgerTasks = tasksU, usage = usage, usageAvailable = true, projects = emptyList())).news!!
        assertNull(noProjects.projects)
        assertTrue(noProjects.hearts != null)
        // 都不可用：news 为 null
        assertNull(buildDailyNews(input(projects = emptyList())).news)
        assertNull(buildDailyNews(input(ledger = ledger, projects = emptyList())).news)
        // 缺账本：项目与心都隐藏
        assertNull(buildDailyNews(input(ledgerTasks = tasksU, usage = usage, usageAvailable = true)).news)
    }

    @Test
    fun heartsNewlyUnlockedAreReportedWithFromAndTo() {
        // bot-a：前一日之前 4 个任务（8 点）+ 1 个往来日 = 9 点 → 0 心；前一日 5 个任务（10 点）+ 2 个往来日 = 12 点 → 1 心
        val tasks = listOf(
            TaskFixture("a1", "bot-a", TWO_DAYS_AGO), TaskFixture("a2", "bot-a", TWO_DAYS_AGO), TaskFixture("a3", "bot-a", TWO_DAYS_AGO), TaskFixture("a4", "bot-a", TWO_DAYS_AGO),
            TaskFixture("a5", "bot-a", YESTERDAY)
        )
        val usage = usageOf(listOf("2026-12-17 10", "bot-a", "chat", 1), listOf("2026-12-19 10", "bot-a", "chat", 1))
        val (ledger, ledgerTasks) = ledgerOf(tasks, usage)
        val news = buildDailyNews(input(ledger = ledger, ledgerTasks = ledgerTasks, usage = usage, usageAvailable = true, projects = emptyList())).news!!
        assertEquals(listOf(DailyNewsHeartNews("bot-a", 0, 1)), news.hearts)
        assertNull(news.projects)
    }

    @Test
    fun lookbackDaysHaveNoWaitingOrSchedule() {
        val (ledger, ledgerTasks) = ledgerOf(listOf(TaskFixture("t", "bot-a", "2026-12-17")), null)
        val issue = buildDailyNews(input(dayKey = "2026-12-18", ledger = ledger, ledgerTasks = ledgerTasks, projects = emptyList(), pending = DailyNewsPending(1, now), schedules = SchedulesState.Ready(listOf(task("t", "标题", iso(now))), false), live = false))
        assertEquals("2026-12-18", issue.dayKey)
        assertEquals("2026-12-17", issue.harvest!!.day)
        assertNull(issue.waiting)
        assertNull(issue.schedule)
        // 同样的输入作为今日：两栏都有
        val live = buildDailyNews(input(dayKey = "2026-12-18", ledger = ledger, ledgerTasks = ledgerTasks, projects = emptyList(), pending = DailyNewsPending(1, now), schedules = SchedulesState.Ready(listOf(task("t", "标题", iso(now))), false)))
        assertTrue(live.waiting != null)
        // now 不在 12-18 这天：日程为空而非 null
        assertEquals(DailyNewsSchedule(0, null), live.schedule)
    }
}
