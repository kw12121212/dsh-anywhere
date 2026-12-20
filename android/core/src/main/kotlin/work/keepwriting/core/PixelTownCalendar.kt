package work.keepwriting.core

import java.time.Instant
import java.time.LocalDateTime
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * 小镇日历的纯逻辑（pixel-office-town-calendar）：对齐 Electron src/renderer/pixel/town-calendar.ts。
 * - 日历牌在广场开放区顶行最右一格（位置只由布局决定，不改布局、可走性与寻路）
 * - schedules 应答独立解码与降级：日历任务 [CalendarTask] 有意不带 prompt 字段，解码不读取、视图不显示、不记录它
 * - 月 / 日视图的分组；时刻与时区一律注入
 *
 * 时间规则与下次运行文案不另写：只复用 [Schedules] 的公共函数，日历任务经 [toScheduleTask] 桥接（prompt 固定空串，文案函数也不读它）。
 */

/** 相邻提示词条 id：查看日历。 */
const val AVATAR_PROMPT_CALENDAR = "avatarCalendar"

/** 日历牌瓦片 id（单片，不随数据变；帧清单 images 的 id）。 */
const val CALENDAR_BOARD_TILE = "town-calendar-board"

/**
 * 日历牌一格：广场开放区顶行最右一格 x = openArea.x + openArea.width − 1、y = openArea.y。
 * 布局缺或宽小于 3 时没有日历牌（空列表）：宽 2 时公告栏占满顶行两格，最右格会撞上它。
 */
fun calendarBoardCells(layout: PixelFloorLayout?): List<Cell> {
    val area = layout?.openArea ?: return emptyList()
    if (area.width < 3) return emptyList()
    return listOf(Cell(area.x + area.width - 1, area.y))
}

/** 日历牌一格的世界像素矩形（16×16）；没有日历牌时为 null。 */
fun calendarBoardRect(layout: PixelFloorLayout?): PixelRect? {
    val cell = calendarBoardCells(layout).firstOrNull() ?: return null
    return PixelRect(
        x = cell.x * PIXEL_CAMERA_CELL_PX,
        y = cell.y * PIXEL_CAMERA_CELL_PX,
        width = PIXEL_CAMERA_CELL_PX,
        height = PIXEL_CAMERA_CELL_PX
    )
}

/** 化身相邻交互物（复用 player-avatar 的通用登记表）：站在日历牌上下左右相邻格出提示 [AVATAR_PROMPT_CALENDAR]，动作与热区同为打开日历面板。 */
fun calendarBoardInteractables(layout: PixelFloorLayout?): List<AvatarInteractable> =
    calendarBoardCells(layout).map { cell ->
        AvatarInteractable(id = "calendar-board", cell = cell, prompt = AVATAR_PROMPT_CALENDAR, action = AvatarAction.OpenCalendar)
    }

/**
 * 定时任务（schedules 应答的任务项）。`prompt` 有意不在里面：日历不读取、不显示、不记录它。
 * 字段取值与 [Schedules.Task] 的其余字段一一对应，方便经 [toScheduleTask] 复用文案函数。
 */
data class CalendarTask(
    val id: String,
    val title: String,
    val kind: String,
    val scheduledAt: String?,
    val everySeconds: Long?,
    val time: String?,
    val timeZone: String?,
    val weekdays: List<Int>,
    val expression: String?,
    val status: String,
    val state: String?,
    val sessionId: String?,
    val botId: String?,
    val roomId: String?
)

/** schedules 应答解码后的状态：可用 / 远端未开启 Automation tasks / 此远端不支持 / 其它失败。 */
sealed interface SchedulesState {
    data class Ready(val tasks: List<CalendarTask>, val canPause: Boolean) : SchedulesState
    data object Disabled : SchedulesState
    data object Unsupported : SchedulesState
    data object Error : SchedulesState
}

private fun Json.Value?.str(): String? = (this as? Json.Value.StringValue)?.value

/** 应答里的数值字段：只认整数（小数、非数字按缺失）。 */
private fun Json.Value?.num(): Long? = asInteger(this)

private fun decodeTask(value: Json.Value?): CalendarTask? {
    val record = value as? Json.Value.Object ?: return null
    val id = record.members["id"].str()?.takeIf { it.isNotEmpty() } ?: return null
    val weekdays = (record.members["weekdays"] as? Json.Value.Array)?.items?.mapNotNull { asInteger(it)?.toInt() } ?: emptyList()
    return CalendarTask(
        id = id,
        title = record.members["title"].str() ?: "",
        kind = record.members["kind"].str() ?: "",
        scheduledAt = record.members["scheduledAt"].str(),
        everySeconds = record.members["everySeconds"].num(),
        time = record.members["time"].str(),
        timeZone = record.members["timeZone"].str(),
        weekdays = weekdays,
        expression = record.members["expression"].str(),
        status = record.members["status"].str() ?: "",
        state = record.members["state"].str(),
        sessionId = record.members["sessionId"].str(),
        botId = record.members["botId"].str(),
        roomId = record.members["roomId"].str()
    )
}

/** 日历列入的任务只读这些字段：解码后的 [CalendarTask] 没有 prompt，桥接到文案函数时 prompt 也固定给空串。 */
fun CalendarTask.toScheduleTask(): Schedules.Task = Schedules.Task(
    id = id,
    title = title,
    prompt = "",
    kind = kind,
    scheduledAt = scheduledAt,
    everySeconds = everySeconds,
    time = time,
    timeZone = timeZone,
    weekdays = weekdays,
    expression = expression,
    status = status,
    state = state,
    sessionId = sessionId,
    botId = botId,
    roomId = roomId
)

/**
 * 按 ds-bot API 应答解码 schedules：失败且 code 为 bot/not-found → unsupported，其它失败 → error；
 * 成功但 available === false → disabled；否则 tasks 优先于 schedules / items（数组直接取），canPause 只在显式为 true 时成立。
 * 只按字段取值，不走 [Schedules] 的视图解码（那条路会把任务的 prompt 读进内存）；应答里的 prompt 字段在此被丢弃。
 */
fun decodeSchedulesState(result: DsbotApi.Result?): SchedulesState = when (result) {
    null -> SchedulesState.Error
    is DsbotApi.Result.BotError -> if (result.code == "bot/not-found") SchedulesState.Unsupported else SchedulesState.Error
    is DsbotApi.Result.Failure -> SchedulesState.Error
    is DsbotApi.Result.Ok -> when (val value = result.value.nonNil()) {
        is Json.Value.Array -> SchedulesState.Ready(value.items.mapNotNull(::decodeTask), canPause = false)
        is Json.Value.Object -> {
            if ((value.members["available"] as? Json.Value.BoolValue)?.value == false) {
                SchedulesState.Disabled
            } else {
                val list = value.members["tasks"] ?: value.members["schedules"] ?: value.members["items"]
                val items = (list as? Json.Value.Array)?.items ?: emptyList()
                SchedulesState.Ready(items.mapNotNull(::decodeTask), canPause = (value.members["canPause"] as? Json.Value.BoolValue)?.value == true)
            }
        }
        else -> SchedulesState.Ready(emptyList(), canPause = false)
    }
}

/** scheduledAt 的 epoch 毫秒；不可解析时为 null。 */
fun epochOf(iso: String?): Long? {
    if (iso.isNullOrEmpty()) return null
    return runCatching { Instant.parse(iso).toEpochMilli() }.getOrNull()
}

/** 日历列入的任务：status 为 active / paused 且 scheduledAt 可解析（ended / finished 与无效排期不列入）。 */
fun calendarVisibleTasks(tasks: List<CalendarTask>): List<CalendarTask> =
    tasks.filter { (it.status == "active" || it.status == "paused") && epochOf(it.scheduledAt) != null }

/** 归属：非空 botId 优先，其次非空 roomId，否则 null（未归属）。 */
fun ownerIdOf(task: CalendarTask): String? {
    if (!task.botId.isNullOrEmpty()) return task.botId
    if (!task.roomId.isNullOrEmpty()) return task.roomId
    return null
}

private fun localAt(ms: Long, zone: ZoneId): LocalDateTime = LocalDateTime.ofInstant(Instant.ofEpochMilli(ms), zone)

private fun dateKey(year: Int, month: Int, day: Int): String = String.format(Locale.ROOT, "%04d-%02d-%02d", year, month, day)

/** 某时刻在给定时区的本地日期键 YYYY-MM-DD。 */
fun localDateKey(ms: Long, zone: ZoneId): String {
    val at = localAt(ms, zone)
    return dateKey(at.year, at.monthValue, at.dayOfMonth)
}

/** 某时刻在给定时区的本地时刻 HH:mm（日列表用）。 */
fun localClock(ms: Long, zone: ZoneId): String {
    val at = localAt(ms, zone)
    return String.format(Locale.ROOT, "%02d:%02d", at.hour, at.minute)
}

data class CalendarDayCell(
    val day: Int,
    val dateKey: String
)

/** 月视图网格（周一起始、每行 7 格）：月外为 null，月内为日期格；行数刚好容纳整月。 */
fun calendarMonthGrid(year: Int, month: Int): List<CalendarDayCell?> {
    val daysInMonth = YearMonth.of(year, month).lengthOfMonth()
    // 周一 = 0 … 周日 = 6
    val offset = Math.floorMod(LocalDate.of(year, month, 1).dayOfWeek.value + 6, 7)
    val cells = ArrayList<CalendarDayCell?>()
    repeat(offset) { cells.add(null) }
    for (day in 1..daysInMonth) cells.add(CalendarDayCell(day, dateKey(year, month, day)))
    while (cells.size % 7 != 0) cells.add(null)
    return cells
}

private fun matchesOwner(task: CalendarTask, ownerId: String): Boolean = ownerId.isEmpty() || ownerIdOf(task) == ownerId

/**
 * 某年某月（给定时区）每个本地日期键上的可见任务数；只含有日程的日子。按归属过滤（空串为全部）。
 * 结果保持插入顺序；无效排期的任务已在 [calendarVisibleTasks] 被排除。
 */
fun monthDayCounts(tasks: List<CalendarTask>, year: Int, month: Int, zone: ZoneId, ownerId: String = ""): Map<String, Int> {
    val prefix = String.format(Locale.ROOT, "%04d-%02d-", year, month)
    val counts = LinkedHashMap<String, Int>()
    for (task in calendarVisibleTasks(tasks)) {
        if (!matchesOwner(task, ownerId)) continue
        val at = epochOf(task.scheduledAt) ?: continue
        val key = localDateKey(at, zone)
        if (!key.startsWith(prefix)) continue
        counts[key] = (counts[key] ?: 0) + 1
    }
    return counts
}

/** 某本地日期键上的可见任务：按 scheduledAt 的 epoch 升序，平局按 id 码点升序。按归属过滤（空串为全部）。 */
fun tasksOnDay(tasks: List<CalendarTask>, dateKey: String, zone: ZoneId, ownerId: String = ""): List<CalendarTask> =
    calendarVisibleTasks(tasks)
        .filter { matchesOwner(it, ownerId) && epochOf(it.scheduledAt)?.let { at -> localDateKey(at, zone) } == dateKey }
        .sortedWith(compareBy<CalendarTask> { epochOf(it.scheduledAt) ?: Long.MAX_VALUE }.thenComparator { a, b -> codepointCompare(a.id, b.id) })
