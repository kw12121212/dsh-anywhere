package work.keepwriting.dshanywhere

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.dialog
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import work.keepwriting.core.DailyNewsInput
import work.keepwriting.core.DailyNewsIssue
import work.keepwriting.core.DailyNewsPending
import work.keepwriting.core.I18n
import work.keepwriting.core.Json
import work.keepwriting.core.LedgerTaskRecord
import work.keepwriting.core.Schedules
import work.keepwriting.core.SchedulesState
import work.keepwriting.core.TeamHome
import work.keepwriting.core.TownLedger
import work.keepwriting.core.TownProject
import work.keepwriting.core.buildDailyNews
import work.keepwriting.core.dailyNewsDayKey
import work.keepwriting.core.decodeSchedulesState
import work.keepwriting.core.recentNewsDays
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

/**
 * 小镇日报面板（android-pixel-farm-growth t6，对齐 Electron DailyNewsPanel 与 town-daily-news 的视图部分）：
 * - 顶部最近 7 天的日期切换（core recentNewsDays；跨日 / 拨钟滚出窗口时回今天）；
 * - 今日显示四栏：昨日收成、等你处理、今日日程、小镇新闻；回看日只显示昨日收成与小镇新闻并显示注记；
 * - 各栏按 core buildDailyNews 返回 null 隐藏（数据源不可用：账本 / 任务记录 / usage / 项目表缺失或 usage 不可用）；
 * - 今日日程复用既有只读 schedules 端点 + core decodeSchedulesState，仅在打开 / 刷新时读一次，不轮询；
 * - 只读：无写调用、不显示 prompt、不记录任务正文；已读记录由 PhonePrefsStore 按主机承载。
 * 新增文案全部经 I18n 中英双语；触控 ≥ 48dp；状态不只靠颜色。
 */
@Composable
internal fun PixelDailyNewsDialog(
    /** 当前时刻（毫秒）：发布日、等待时长与日程都按它推算。 */
    now: Long,
    rooms: Json.Value?,
    ledger: TownLedger?,
    ledgerTasks: Map<String, LedgerTaskRecord>?,
    usage: Json.Value?,
    /** usage 来源可用（主机一致且值非 null）；false 时隐藏新解锁的心。 */
    usageAvailable: Boolean,
    projects: List<TownProject>,
    /** 当前待处理项（总数与最早时间戳）；null 表示不可用，隐藏「等你处理」。 */
    pending: DailyNewsPending?,
    api: ManageApi,
    /** 全部条目：按 Bot 条目取可读名（名字是数据，原样显示不翻译）。 */
    entries: List<TeamHome.Entry>,
    onClose: () -> Unit
) {
    val zone = remember { ZoneId.systemDefault() }
    var nowMs by remember { mutableLongStateOf(now) }
    val todayKey = remember(nowMs, zone) { dailyNewsDayKey(nowMs, zone.id) }
    val days = remember(todayKey) { recentNewsDays(todayKey) }
    var shownDay by remember { mutableStateOf(todayKey) }
    // 跨日 / 拨钟：选中的日期滚出窗口时回今天
    LaunchedEffect(todayKey) {
        if (shownDay !in days) shownDay = todayKey
    }
    // 今日日程：仅在打开与点「刷新」时各读一次；解码在 core（decodeSchedulesState）
    var schedulesLoad by remember { mutableStateOf<SchedulesState?>(null) }
    var requestTick by remember { mutableIntStateOf(0) }
    LaunchedEffect(requestTick) {
        schedulesLoad = null
        api.read("schedules", Schedules.Requests.list()) { result -> schedulesLoad = decodeSchedulesState(result) }
    }
    val live = shownDay == todayKey
    val issue: DailyNewsIssue = remember(shownDay, nowMs, rooms, ledger, ledgerTasks, usage, usageAvailable, projects, pending, schedulesLoad) {
        buildDailyNews(
            DailyNewsInput(
                dayKey = shownDay,
                now = nowMs,
                zone = zone,
                rooms = rooms,
                ledger = ledger,
                ledgerTasks = ledgerTasks,
                usage = usage,
                usageAvailable = usageAvailable,
                projects = projects,
                pending = pending,
                schedules = schedulesLoad,
                live = live
            )
        )
    }
    // 文案缓存键必须带 I18n.lang，否则切英文后残留中文
    val lang = I18n.lang
    val title = remember(lang) { tr("小镇日报", "Town Daily News") }
    val closeLabel = remember(lang) { tr("关闭", "Close") }
    val refreshLabel = remember(lang) { tr("刷新", "Refresh") }
    val daysLabel = remember(lang) { tr("最近 7 天", "Last 7 days") }
    val lookbackNote = remember(lang) { tr("回看只显示昨日收成与小镇新闻", "Looking back shows only yesterday's harvest and town news") }
    val harvestHeading = remember(lang) { tr("昨日收成", "Yesterday's harvest") }
    val pendingHeading = remember(lang) { tr("等你处理", "Waiting for you") }
    val scheduleHeading = remember(lang) { tr("今日日程", "Today's schedule") }
    val newsHeading = remember(lang) { tr("小镇新闻", "Town news") }
    val unassigned = remember(lang) { tr("未归属", "Unassigned") }
    val untitled = remember(lang) { tr("未命名日程", "Untitled schedule") }

    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp)
                .pixelPanel()
                .verticalScroll(rememberScrollState())
                .semantics {
                    dialog()
                    paneTitle = title
                }
        ) {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(text = title, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.weight(1f).padding(start = 8.dp, top = 6.dp, bottom = 6.dp))
                TextButton(
                    onClick = {
                        nowMs = System.currentTimeMillis()
                        requestTick += 1
                    },
                    modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                ) {
                    Text(refreshLabel)
                }
                TextButton(onClick = onClose, modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)) {
                    Text(closeLabel)
                }
            }
            Text(text = daysLabel, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 12.dp, vertical = 2.dp).semantics { heading() })
            Row(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 8.dp)) {
                for (day in days) {
                    val isToday = day == todayKey
                    val shown = day == shownDay
                    // 返工 B3a：只有今天的 Tab 带「（今天）」，回看日只报日期
                    val tabLabel = remember(day, isToday, lang) {
                        if (isToday) tr("${dayLabel(day)}（今天）", "${dayLabel(day)} (Today)") else dayLabel(day)
                    }
                    TextButton(
                        onClick = { shownDay = day },
                        modifier = Modifier
                            .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                            .semantics {
                                role = Role.Tab
                                selected = shown
                                contentDescription = tabLabel
                            }
                    ) {
                        Text(text = if (isToday) tabLabel else dayLabel(day), style = MaterialTheme.typography.labelLarge, color = if (shown) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
            if (!live) {
                Text(text = lookbackNote, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp))
            }
            // 昨日收成：账本或任务记录缺失时整栏隐藏
            issue.harvest?.let { harvest ->
                NewsHeading(harvestHeading)
                if (harvest.total == 0) {
                    NewsLine(remember(lang) { tr("昨日没有完成任务", "No tasks were completed yesterday") })
                } else {
                    NewsLine(remember(harvest.total, lang) { tr("完成 ${harvest.total} 个任务", "${harvest.total} task${if (harvest.total == 1) "" else "s"} completed") })
                    for (group in harvest.groups) {
                        val name = group.botId?.let { botNameOf(it, entries) } ?: unassigned
                        NewsLine(tr("$name：${group.count}", "$name: ${group.count}"), indent = true)
                        for (goal in group.goals) NewsLine(goal.text, indent = true, muted = true)
                    }
                }
            }
            // 等你处理：仅今日，且待处理信息可用
            if (live) {
                issue.waiting?.let { waiting ->
                    NewsHeading(pendingHeading)
                    if (waiting.total == 0) {
                        NewsLine(remember(lang) { tr("现在没有待处理的委托", "Nothing is waiting for you") })
                    } else {
                        NewsLine(remember(waiting.total, lang) { tr("共 ${waiting.total} 项待处理", "${waiting.total} item${if (waiting.total == 1) "" else "s"} waiting") })
                        waiting.waitMs?.let { ms ->
                            val duration = remember(ms, lang) { durationText(ms) }
                            NewsLine(remember(duration, lang) { tr("最早一项已等待 $duration", "The oldest has been waiting $duration") }, muted = true)
                        }
                    }
                }
            }
            // 今日日程：仅今日且 schedules 就绪；读取中与降级时整栏隐藏
            if (live) {
                issue.schedule?.let { schedule ->
                    NewsHeading(scheduleHeading)
                    if (schedule.count == 0) {
                        NewsLine(remember(lang) { tr("今天没有日程", "No schedules today") })
                    } else {
                        NewsLine(remember(schedule.count, lang) { tr("今天有 ${schedule.count} 项日程", "${schedule.count} schedule${if (schedule.count == 1) "" else "s"} today") })
                        schedule.nearest?.let { nearest ->
                            val time = remember(nearest.at, lang) { timeText(nearest.at, zone) }
                            val name = nearest.title.ifBlank { untitled }
                            NewsLine(remember(time, name, lang) { tr("最近：$time $name", "Next: $time $name") }, muted = true)
                        }
                    }
                }
            }
            // 小镇新闻：项目与心都不可用时整栏隐藏；项目表为空或 usage 不可用时分别隐藏对应列表
            issue.news?.let { news ->
                val heartLines = news.hearts.orEmpty()
                val projectLines = news.projects.orEmpty()
                NewsHeading(newsHeading)
                if (projectLines.isEmpty() && heartLines.isEmpty()) {
                    NewsLine(remember(lang) { tr("昨日没有新解锁的好感度或小镇项目", "No new hearts or town projects yesterday") })
                }
                for (heart in heartLines) {
                    val name = botNameOf(heart.botId, entries)
                    NewsLine(remember(name, heart.to, lang) { tr("$name 的好感度升到 ${heart.to} 颗心", "$name reached ${heart.to} heart${if (heart.to == 1) "" else "s"}") })
                }
                for (project in projectLines) NewsLine(townProjectName(project))
            }
        }
    }
}

@Composable
private fun NewsHeading(text: String) {
    Text(text = text, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurface, modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp).semantics { heading() })
}

@Composable
private fun NewsLine(text: String, indent: Boolean = false, muted: Boolean = false) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodySmall,
        color = if (muted) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.padding(start = if (indent) 20.dp else 12.dp, end = 12.dp, top = 1.dp, bottom = 1.dp)
    )
}

/** 日期标签 MM-DD（发布日的日键按注入时区）。 */
private fun dayLabel(dayKey: String): String = dayKey.substring(5)

/** 时刻 HH:mm。 */
private fun timeText(ms: Long, zone: ZoneId): String {
    val zoned = Instant.ofEpochMilli(ms).atZone(zone)
    return String.format(Locale.getDefault(), "%02d:%02d", zoned.hour, zoned.minute)
}

/** 等待时长（对齐 Electron dailyNewsDuration）。 */
private fun durationText(ms: Long): String {
    val days = ms / 86_400_000L
    val hours = (ms % 86_400_000L) / 3_600_000L
    val minutes = (ms % 3_600_000L) / 60_000L
    return when {
        days >= 1 -> tr("${days} 天 ${hours} 小时", "${days}d ${hours}h")
        hours >= 1 -> tr("${hours} 小时 ${minutes} 分钟", "${hours}h ${minutes}m")
        minutes >= 1 -> tr("${minutes} 分钟", "${minutes}m")
        else -> tr("不到 1 分钟", "<1m")
    }
}

/** Bot 条目的可读名称：按主机当前团队数据；缺失给通用占位，不显示原始 id。 */
private fun botNameOf(botId: String, entries: List<TeamHome.Entry>): String =
    entries.firstOrNull { it.id == botId }?.name?.takeIf { it.isNotBlank() } ?: tr("某个 Bot", "A Bot")
