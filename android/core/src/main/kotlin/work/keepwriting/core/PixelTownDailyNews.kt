package work.keepwriting.core

import java.time.LocalDate
import java.time.ZoneId

/**
 * 小镇日报纯逻辑（pixel-town-daily-news，对齐 Electron src/renderer/pixel/town-daily-news.ts）：日界与日历算术、已读记录形态、
 * 信箱位置与化身交互物、待处理项最早时间戳，以及 buildDailyNews 四栏（昨日收成 / 等你处理 / 今日日程 / 小镇新闻）的确定性推算与降级。
 * 不读系统时钟、不用随机、不写日志、不含可见文案：时刻与时区一律注入；同一输入重复推算结果相同。
 * 任务目标与日程标题只在返回值里供界面显示——本文件不写任何存储、缓存或日志（已读记录只存日期，由 app 层按主机承载）。
 */
const val DAILY_NEWS_DAYS = 7
/** 昨日收成里每个任务目标最多显示的码点数，超长加省略号。 */
const val DAILY_NEWS_GOAL_LIMIT = 40
/** 已读记录的版本号；版本不符按未读。 */
const val DAILY_NEWS_VERSION = 1
/** 信箱瓦片（已读 / 缺省）。 */
const val MAILBOX_TILE = "town-mailbox"
/** 信箱瓦片（未读，带红旗）。 */
const val MAILBOX_FLAG_TILE = "town-mailbox-flag"
/** 信箱的相邻提示词条 id。 */
const val AVATAR_PROMPT_MAILBOX = "avatarMailbox"

private const val TILE_PX = 16
private val DAY_KEY = Regex("^(\\d{4})-(\\d{2})-(\\d{2})$")
// API 28 的 Pattern 不接受 UNICODE_CHARACTER_CLASS（flag 256，Unsupported flags）；改用无 flag 的显式 Unicode 空白字符类，与 JS \s 对齐。
private val BLANK_RUN = Regex("[\\s\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+")

private fun Json.Value?.asObj(): Json.Value.Object? = this as? Json.Value.Object

private fun Json.Value?.asNonEmptyStr(): String? = (this as? Json.Value.StringValue)?.value?.takeIf { it.isNotBlank() }

/** 日键 YYYY-MM-DD 对应的日期；不是真实日历日期（如 2 月 30 日、月 13）、格式不符或年份少于四位有效数字（JS 把 0–99 当 1900 起）时为 null。 */
private fun parseDay(dayKey: String): LocalDate? {
    if (!DAY_KEY.matches(dayKey)) return null
    val year = dayKey.substring(0, 4).toInt()
    if (year < 100) return null
    return runCatching { LocalDate.of(year, dayKey.substring(5, 7).toInt(), dayKey.substring(8, 10).toInt()) }.getOrNull()
}

// —— 日键与日历算术（纯日期，不用本机时区）——

/** 前一日的日键：纯日期减 1 天（跨月 / 跨年正确）；非法日键返回空串。 */
fun previousDayKey(dayKey: String): String = parseDay(dayKey)?.minusDays(1)?.toString() ?: ""

/** 最近几天：今天 → 前 days−1 天（新 → 旧）；今天非法时为空列表。 */
fun recentNewsDays(todayKey: String, days: Int = DAILY_NEWS_DAYS): List<String> {
    if (parseDay(todayKey) == null) return emptyList()
    val out = ArrayList<String>()
    var key = todayKey
    while (out.size < days && key.isNotEmpty()) {
        out.add(key)
        key = previousDayKey(key)
    }
    return out
}

// —— 已读记录：按主机只存一个日期 ——

/** 已读记录只接受恰含 version 与 day 两个键、版本相符、day 形如 YYYY-MM-DD 的对象；其余为 null。 */
fun parseDailyNewsReadDay(value: Json.Value?): String? {
    val record = value.asObj() ?: return null
    if (record.members.size != 2 || "version" !in record.members || "day" !in record.members) return null
    val version = (record.members["version"] as? Json.Value.NumberValue)?.raw?.toDoubleOrNull() ?: return null
    if (version != DAILY_NEWS_VERSION.toDouble()) return null
    val day = (record.members["day"] as? Json.Value.StringValue)?.value ?: return null
    return if (DAY_KEY.matches(day)) day else null
}

/** 已读记录写回存储的形态：值固定为 {version:1, day}（键序与 Electron 一致）。 */
fun serializeDailyReadDay(day: String): String =
    Json.encode(Json.Value.Object(linkedMapOf("version" to jsonInt(DAILY_NEWS_VERSION), "day" to Json.Value.StringValue(day))))

/** 未读条件：已读日期不等于本机今日（没有记录、昨日、未来日期都算未读）。 */
fun isDailyNewsUnread(readDay: String?, todayKey: String): Boolean = readDay != todayKey

// —— 信箱：广场开放区顶行倒数第二格 ——

/**
 * 信箱格：开放区顶行 W-2 格（宽 5 的广场为 x=3）。缺 openArea、候选格落在开放区外（宽 1），或与公告栏两格、
 * 日历牌、社区告示牌任一重合（宽 2 / 3 / 4）时为 null——位置只读布局，不改格子与可走性。
 */
fun mailboxCell(layout: PixelFloorLayout?): Cell? {
    val area = layout?.openArea ?: return null
    if (area.height < 1) return null
    val x = area.x + area.width - 2
    if (x < area.x) return null
    val cell = Cell(x, area.y)
    val taken = ArrayList<Cell>(bulletinBoardCells(layout) + calendarBoardCells(layout))
    projectBoardCell(layout)?.let(taken::add)
    return if (taken.any { it.x == cell.x && it.y == cell.y }) null else cell
}

/** 信箱瓦片：未读 town-mailbox-flag（带红旗），否则 town-mailbox。 */
fun mailboxTile(unread: Boolean): String = if (unread) MAILBOX_FLAG_TILE else MAILBOX_TILE

/** 信箱一格的世界像素矩形（16×16）；没有信箱时为 null。 */
fun mailboxRect(layout: PixelFloorLayout?): PixelRect? {
    val cell = mailboxCell(layout) ?: return null
    return PixelRect(cell.x * TILE_PX, cell.y * TILE_PX, TILE_PX, TILE_PX)
}

/** 信箱的化身相邻交互物：没有信箱格时为空列表；站在信箱格上下左右相邻时提示 avatarMailbox，动作为打开小镇日报。 */
fun mailboxInteractables(layout: PixelFloorLayout?): List<AvatarInteractable> {
    val cell = mailboxCell(layout) ?: return emptyList()
    return listOf(AvatarInteractable(id = "mailbox", cell = cell, prompt = AVATAR_PROMPT_MAILBOX, action = AvatarAction.OpenMailbox))
}

// —— 等你处理：最早一条的等待时长 ——

/** 合法的待处理时间戳：有限正数；其它（非数值、NaN、无穷、0、负数）为 null。 */
fun pendingItemAt(value: Json.Value?): Long? {
    val d = (value as? Json.Value.NumberValue)?.raw?.toDoubleOrNull() ?: return null
    if (d.isNaN() || d.isInfinite() || d <= 0) return null
    return d.toLong()
}

/** 全部待处理项（needsYou.sections[].items[].at）里最小的时间戳；没有任何带合法时间戳的条目时为 null。 */
fun earliestPendingAt(needsYou: Json.Value?): Long? {
    var earliest: Long? = null
    for (section in (needsYou.asObj()?.members?.get("sections") as? Json.Value.Array)?.items ?: emptyList()) {
        for (item in (section.asObj()?.members?.get("items") as? Json.Value.Array)?.items ?: emptyList()) {
            val at = pendingItemAt(item.asObj()?.members?.get("at")) ?: continue
            if (earliest == null || at < earliest) earliest = at
        }
    }
    return earliest
}

// —— 日报四栏 ——

data class DailyNewsHarvestGoal(
    val taskId: String,
    /** 压缩空白后的前 40 个码点，超长带省略号。 */
    val text: String
)

data class DailyNewsHarvestGroup(
    /** null 为未归属组（排在最后）。 */
    val botId: String?,
    val count: Int,
    /** 有目标的任务（按 task id 码点序）；目标缺失的任务只计入 count。 */
    val goals: List<DailyNewsHarvestGoal>
)

data class DailyNewsHarvest(
    /** 收成日（发布日前一日）的日键。 */
    val day: String,
    val total: Int,
    val groups: List<DailyNewsHarvestGroup>
)

data class DailyNewsWaiting(
    val total: Int,
    val earliestAt: Long?,
    /** now − 最早时间戳，不小于 0；没有任何合法时间戳时为 null。 */
    val waitMs: Long?
)

data class DailyNewsNearest(val title: String, val at: Long)

data class DailyNewsSchedule(
    val count: Int,
    /** 距 now 最近的一条（并列取较早）；今天没有日程时为 null。 */
    val nearest: DailyNewsNearest?
)

data class DailyNewsHeartNews(val botId: String, val from: Int, val to: Int)

data class DailyNewsNews(
    /** 发布日前一日新解锁的项目（按项目表顺序）；项目表为空或账本缺失时为 null。 */
    val projects: List<TownProject>?,
    /** 发布日前一日新解锁的心；usage 不可用、账本或任务记录缺失时为 null。 */
    val hearts: List<DailyNewsHeartNews>?
)

data class DailyNewsIssue(
    /** 发布日日键。 */
    val dayKey: String,
    /** 昨日收成：账本或任务记录缺失时为 null。 */
    val harvest: DailyNewsHarvest?,
    /** 等你处理：仅今日；回看日为 null。 */
    val waiting: DailyNewsWaiting?,
    /** 今日日程：仅今日且 schedules 就绪；回看日或降级时为 null。 */
    val schedule: DailyNewsSchedule?,
    /** 小镇新闻：项目与心都不可用时为 null。 */
    val news: DailyNewsNews?
)

/** 当前待处理项的总数与最早时间戳；回看日传 null。 */
data class DailyNewsPending(val total: Int, val earliestAt: Long?)

data class DailyNewsInput(
    /** 发布日日键（今天或回看日）。 */
    val dayKey: String,
    val now: Long,
    val zone: ZoneId,
    /** 当前团队数据的 rooms[]：只读 rooms[].tasks 的 id 与 goal。 */
    val rooms: Json.Value?,
    val ledger: TownLedger?,
    val ledgerTasks: Map<String, LedgerTaskRecord>?,
    /** usage 原始应答（只读 rows）。 */
    val usage: Json.Value?,
    /** usage 来源可用（主机一致且值非 null）；false 时无法可靠重算心数，隐藏新解锁的心。 */
    val usageAvailable: Boolean,
    val projects: List<TownProject>?,
    /** 当前待处理项；回看日传 null。 */
    val pending: DailyNewsPending?,
    /** 今日日程的解码状态；回看日传 null。 */
    val schedules: SchedulesState?,
    /** 是否今日（实时两栏只在今日输出）。 */
    val live: Boolean
)

/** 任务目标：去首尾、连续空白压为单空格后取前 40 个码点，超长加省略号。 */
fun truncateGoal(goal: String): String {
    // 与 JS 一致：U+FEFF 在 JS 的 trim 与 \s 里都算空白
    val compact = BLANK_RUN.replace(goal.trim { it.isWhitespace() || it == '\uFEFF' }, " ")
    if (compact.codePointCount(0, compact.length) <= DAILY_NEWS_GOAL_LIMIT) return compact
    return compact.substring(0, compact.offsetByCodePoints(0, DAILY_NEWS_GOAL_LIMIT)) + "…"
}

/** 当前 rooms[].tasks 的 id → 非空 goal（id 取 task.id，缺失取映射键；与群任务看板的解码同一规则）。 */
private fun taskGoals(rooms: Json.Value?): Map<String, String> {
    val out = HashMap<String, String>()
    for (rawRoom in (rooms as? Json.Value.Array)?.items ?: emptyList()) {
        val tasks = rawRoom.asObj()?.members?.get("tasks").asObj() ?: continue
        for ((key, rawTask) in tasks.members) {
            val task = rawTask.asObj() ?: continue
            val id = task.members["id"].asNonEmptyStr() ?: key.takeIf { it.isNotBlank() } ?: continue
            val goal = task.members["goal"].asNonEmptyStr() ?: continue
            out[id] = goal
        }
    }
    return out
}

/** 昨日收成：账本任务记录里完成日期为发布日前一日的记录，按 botId 分组（未归属组排最后，组内按 task id 码点序）。 */
private fun buildHarvest(dayKey: String, rooms: Json.Value?, ledger: TownLedger?, ledgerTasks: Map<String, LedgerTaskRecord>?): DailyNewsHarvest? {
    if (ledger == null || ledgerTasks == null) return null
    val day = previousDayKey(dayKey)
    if (day.isEmpty()) return null
    val goals = taskGoals(rooms)
    class Matched(val botId: String?, val goal: DailyNewsHarvestGoal?)
    // 按 task id 码点序取发布日前一日的记录；账本里仍在、远端已清理的任务照常计入（没有目标可列时只计数量）
    val matched = ArrayList<Matched>()
    for (id in ledgerTasks.keys.sortedWith { a, b -> codepointCompare(a, b) }) {
        val record = ledgerTasks.getValue(id)
        if (record.date != day) continue
        val goal = goals[id]
        matched.add(Matched(record.botId?.takeIf { it.isNotBlank() }, goal?.let { DailyNewsHarvestGoal(id, truncateGoal(it)) }))
    }
    class Group(val botId: String?, var count: Int = 0, val goals: ArrayList<DailyNewsHarvestGoal> = ArrayList())
    val byBot = LinkedHashMap<String, Group>()
    var unassigned: Group? = null
    for (item in matched) {
        val group = if (item.botId == null) unassigned ?: Group(null).also { unassigned = it } else byBot.getOrPut(item.botId) { Group(item.botId) }
        group.count += 1
        item.goal?.let(group.goals::add)
    }
    val groups = ArrayList<DailyNewsHarvestGroup>()
    for (botId in byBot.keys.sortedWith { a, b -> codepointCompare(a, b) }) byBot.getValue(botId).let { DailyNewsHarvestGroup(it.botId, it.count, it.goals) }.let(groups::add)
    unassigned?.let { groups.add(DailyNewsHarvestGroup(null, it.count, it.goals)) }
    return DailyNewsHarvest(day, matched.size, groups)
}

/** 某日及以前账本 byDay 的累计完成数（只累加正计数）。 */
private fun completedUpTo(byDay: Map<String, Int>, day: String): Int =
    byDay.entries.filter { it.key <= day && it.value > 0 }.sumOf { it.value }

/** 今日日程：与小镇日历同源的可见任务里 scheduledAt 落在发布日（给定时区）的那些。 */
private fun buildSchedule(dayKey: String, input: DailyNewsInput): DailyNewsSchedule? {
    val ready = input.schedules as? SchedulesState.Ready ?: return null
    if (!input.live) return null
    class Today(val title: String, val at: Long)
    val today = ArrayList<Today>()
    for (task in calendarVisibleTasks(ready.tasks)) {
        val at = epochOf(task.scheduledAt) ?: continue
        if (localDateKey(at, input.zone) == dayKey) today.add(Today(task.title, at))
    }
    var nearest: Today? = null
    for (task in today) {
        // 距 now 最近的一条；并列时取较早的
        val best = nearest
        if (best == null || Math.abs(task.at - input.now) < Math.abs(best.at - input.now) ||
            (Math.abs(task.at - input.now) == Math.abs(best.at - input.now) && task.at < best.at)
        ) nearest = task
    }
    return DailyNewsSchedule(today.size, nearest?.let { DailyNewsNearest(it.title, it.at) })
}

/** botId → 该 Bot 的账本任务完成日期，与 botId → 该 Bot 去重后的往来日。 */
private class NewsSources(val taskDates: Map<String, List<String>>, val usageDays: Map<String, Set<String>>)

private fun newsSources(ledgerTasks: Map<String, LedgerTaskRecord>?, usage: Json.Value?): NewsSources {
    val taskDates = HashMap<String, MutableList<String>>()
    if (ledgerTasks != null) {
        for (record in ledgerTasks.values) {
            val botId = record.botId?.takeIf { it.isNotBlank() } ?: continue
            taskDates.getOrPut(botId) { ArrayList() }.add(record.date)
        }
    }
    val usageDays = HashMap<String, MutableSet<String>>()
    for (row in usageBotDays(usage)) usageDays.getOrPut(row.botId) { HashSet() }.add(row.date)
    return NewsSources(taskDates, usageDays)
}

/** 截至 day 的心数：该日及以前完成的任务数与该日及以前去重后的往来日数代入 town-friendship 的 heartCount。 */
private fun heartsUpTo(botId: String, sources: NewsSources, day: String): Int {
    var completed = 0
    for (date in sources.taskDates[botId] ?: emptyList()) if (date <= day) completed += 1
    var interactionDays = 0
    for (date in sources.usageDays[botId] ?: emptySet()) if (date <= day) interactionDays += 1
    return heartCount(completed, interactionDays)
}

/**
 * 生成一期日报。昨日收成只取账本任务记录；等你处理与今日日程只在 live（今日）输出；小镇新闻按发布日前一日
 * 相对其前一日重算（项目按 byDay 累计差集，心按任务逐日 completed 与 usage 逐日往来日重算 heartCount）。
 * 各栏按数据源可用性返回 null 让界面隐藏，不报错；不写任何存储与日志。
 */
fun buildDailyNews(input: DailyNewsInput): DailyNewsIssue {
    val harvest = buildHarvest(input.dayKey, input.rooms, input.ledger, input.ledgerTasks)

    var waiting: DailyNewsWaiting? = null
    if (input.live && input.pending != null) {
        val earliestAt = if (input.pending.earliestAt != null && input.pending.earliestAt > 0) input.pending.earliestAt else null
        val total = maxOf(0, input.pending.total)
        waiting = DailyNewsWaiting(total, earliestAt, earliestAt?.let { maxOf(0L, input.now - it) })
    }

    val schedule = buildSchedule(input.dayKey, input)

    // 小镇新闻：发布日前一日 day 相对其前一日 dayBefore
    val day = previousDayKey(input.dayKey)
    val dayBefore = previousDayKey(day)
    val hasDays = day.isNotEmpty() && dayBefore.isNotEmpty()
    var projects: List<TownProject>? = null
    val ledger = input.ledger
    if (ledger != null && !input.projects.isNullOrEmpty() && hasDays) {
        val before = unlockedProjects(input.projects, completedUpTo(ledger.byDay, dayBefore)).map { it.id }.toHashSet()
        projects = unlockedProjects(input.projects, completedUpTo(ledger.byDay, day)).filter { it.id !in before }
    }
    var hearts: List<DailyNewsHeartNews>? = null
    if (input.usageAvailable && ledger != null && input.ledgerTasks != null && hasDays) {
        val sources = newsSources(input.ledgerTasks, input.usage)
        val ids = HashSet<String>()
        ids.addAll(sources.taskDates.keys)
        ids.addAll(sources.usageDays.keys)
        ids.addAll(ledger.byBot.keys.filter { it.isNotBlank() })
        val out = ArrayList<DailyNewsHeartNews>()
        for (botId in ids.sortedWith { a, b -> codepointCompare(a, b) }) {
            val from = heartsUpTo(botId, sources, dayBefore)
            val to = heartsUpTo(botId, sources, day)
            if (to > from) out.add(DailyNewsHeartNews(botId, from, to))
        }
        hearts = out
    }
    val news = if (projects == null && hearts == null) null else DailyNewsNews(projects, hearts)

    return DailyNewsIssue(input.dayKey, harvest, waiting, schedule, news)
}

/** 某时刻在给定时区的本地日历日（给日报调用方把注入的时区名折算成日期键；非法时区名回退 UTC）。 */
fun dailyNewsDayKey(epochMs: Long, timeZone: String?): String = localDateKey(epochMs, resolveZone(timeZone))
