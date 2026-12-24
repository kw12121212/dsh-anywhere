package work.keepwriting.dshanywhere

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.dialog
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.time.Instant
import java.time.LocalDateTime
import java.time.Month
import java.time.ZoneId
import java.time.format.TextStyle
import java.util.Locale
import work.keepwriting.core.CALENDAR_BOARD_TILE
import work.keepwriting.core.CalendarDayCell
import work.keepwriting.core.CalendarTask
import work.keepwriting.core.I18n
import work.keepwriting.core.Json
import work.keepwriting.core.PendingDock
import work.keepwriting.core.PixelFloorLayout
import work.keepwriting.core.Schedules
import work.keepwriting.core.SchedulesState
import work.keepwriting.core.TeamHome
import work.keepwriting.core.TeamInbox
import work.keepwriting.core.bulletinBoardTiles
import work.keepwriting.core.calendarMonthGrid
import work.keepwriting.core.decodeSchedulesState
import work.keepwriting.core.localClock
import work.keepwriting.core.monthDayCounts
import work.keepwriting.core.tasksOnDay
import work.keepwriting.core.toScheduleTask
import work.keepwriting.dshanywhere.ui.theme.AppColors

/**
 * 小镇全景的公告栏与小镇日历面板（android-pixel-avatar t5，对齐 Electron pixel-town-bulletin-board / pixel-town-calendar
 * 与主规格 pixel-office-town-calendar）。两个面板都是 role=dialog 的像素面板，带可读名称与关闭按钮，热区与按钮不小于 48dp。
 * - 公告栏：数据与经典收件箱同一来源 [TeamInbox.decode]（分节 DECIDE / FIX / SUGGEST、摘要、种类与等待文案；密钥请求只显示请求名）。
 *   点纸条走真实作答链路：可作答条目在面板内嵌既有 [DockArea] 作答卡（core PendingDock.collect + PendingDock.Requests），
 *   公告栏自己不构造任何请求体；Chat 目标打开像素内的私聊 / 房间聊天（那里有既有的停靠区）；
 *   设置 / 详情类目标由调用方退出像素模式后打开经典页。作答后不本地乐观改写列表，等服务器推送的最新快照。
 * - 日历：只调用既有只读 schedules 端点，经 core decodeSchedulesState 独立解码（日历任务没有 prompt 字段，不读、不显示、不记录），
 *   文案只复用 Schedules 的公共函数；按应答降级，月视图周一起始、可前后切月、按村民或建筑过滤；点日程关闭日历并打开设置页。
 * - 只读宿主（SecretsSettings.readOnlyReason(rawState) != null）：两个面板仍可查看并显示「此 DSH 为只读」，公告栏不出作答卡、不发起任何写调用。
 */

/** 小镇全景里打开的面板：公告栏或小镇日历。 */
internal enum class PixelTownBoard { BULLETIN, CALENDAR }

/** 小镇全景里公告栏与日历牌用的瓦片（drawPixelTownScene 画在广场家具与长椅之上、环境生物与建筑之前，随场景预混合）。 */
data class PixelTownBoardsPaint(
    val bulletinLeft: String,
    val bulletinRight: String,
    val calendarTile: String = CALENDAR_BOARD_TILE
)

/** 公告栏与日历牌的瓦片：贴纸张有无与公告栏面板列表同源（TeamInbox.decode 的 count）；没有小镇布局时为 null（一块不画）。 */
internal fun townBoardsPaint(layout: PixelFloorLayout?, inbox: TeamInbox.Inbox?): PixelTownBoardsPaint? {
    if (layout == null) return null
    val (left, right) = bulletinBoardTiles(inbox != null && inbox.count > 0)
    return PixelTownBoardsPaint(bulletinLeft = left, bulletinRight = right)
}

/** 建筑热区与公告栏热区的可读名称（与 Electron 的 bulletinBoardLabel 同一措辞）。 */
internal fun bulletinBoardLabel(pending: Int): String =
    if (pending == 0) tr("公告栏，没有待处理项", "Bulletin board, no pending items")
    else tr("公告栏，$pending 项待处理", "Bulletin board, $pending ${if (pending == 1) "pending item" else "pending items"}")

/** 日历牌热区的可读名称。 */
internal fun calendarBoardLabel(): String = tr("日历牌", "Calendar board")

/** 收件箱条目能在停靠区里作答的类型（其余类型只在对应页面处理，公告栏不提供作答入口）。 */
private fun dockKindsOf(kind: String): Set<PendingDock.Kind>? = when (kind) {
    "approval" -> setOf(PendingDock.Kind.APPROVAL)
    "question" -> setOf(PendingDock.Kind.QUESTION, PendingDock.Kind.PLAN_REVIEW)
    "view" -> setOf(PendingDock.Kind.VIEW)
    "secret" -> setOf(PendingDock.Kind.SECRET)
    "connector" -> setOf(PendingDock.Kind.CONNECTOR)
    "mail" -> setOf(PendingDock.Kind.MAIL)
    "handoff" -> setOf(PendingDock.Kind.HANDOFF)
    "learning" -> setOf(PendingDock.Kind.LEARNING)
    else -> null
}

/** 某个群的会话集合（与经典群聊页给停靠区的同一口径：群的 sessionId 与 parts 再加上 roomId）。 */
private fun roomSessionIds(state: Json.Value.Object?, roomId: String): Set<String> {
    val rooms = state?.members?.get("rooms") as? Json.Value.Array
    val raw = rooms?.items?.asSequence()?.mapNotNull { it as? Json.Value.Object }?.firstOrNull { room ->
        (room.members["id"] as? Json.Value.StringValue)?.value == roomId
    }
    val parts = (raw?.members?.get("parts") as? Json.Value.Array)?.items?.mapNotNull { (it as? Json.Value.StringValue)?.value } ?: emptyList()
    val sessionId = (raw?.members?.get("sessionId") as? Json.Value.StringValue)?.value
    return setOfNotNull(sessionId, roomId) + parts
}

/**
 * 收件箱条目对应的停靠区作答卡：按条目归属（群聊优先，其次 Bot 私聊）用 core PendingDock.collect 汇集真实的待处理项，
 * 再按类型与 id 对上（条目 id 或 ref；结构化提问与交接的停靠区 id 带 `uq:` / `handoff:` 前缀）。对不上返回 null，由调用方按跳转目标处理。
 * 已作答（等待服务器状态刷新）的项排除，与聊天页的停靠区同一规则。
 */
internal fun TeamInbox.Item.findDockItem(
    state: Json.Value.Object?,
    entries: List<TeamHome.Entry>,
    answered: Set<String>
): PendingDock.Item? {
    val kinds = dockKindsOf(kind) ?: return null
    // core 模块的公开属性不能智能转换：先取局部变量
    val room = roomId
    val owner = botId
    val roomScope = if (room != null) {
        PendingDock.collect(state, roomSessionIds(state, room), botId = null, roomId = room, answered = answered)
    } else {
        emptyList()
    }
    val botScope = if (owner != null) {
        val entry = entries.firstOrNull { it.id == owner }
        val sessions = setOfNotNull(entry?.sessionId) + (entry?.parts ?: emptyList())
        PendingDock.collect(state, sessions, botId = owner, roomId = null, answered = answered)
    } else {
        emptyList()
    }
    val keys = setOfNotNull(id, ref.takeIf { it.isNotEmpty() })
    if (keys.isEmpty()) return null
    fun matches(item: PendingDock.Item): Boolean =
        item.kind in kinds && (item.id in keys || keys.any { item.id == "uq:$it" || item.id.endsWith(":$it") })
    return (roomScope + botScope).firstOrNull(::matches)
}

/** 只读宿主提示：两个面板在只读宿主下仍可查看，写入口不出。 */
@Composable
private fun PixelBoardReadOnlyNotice(reason: String?) {
    Surface(color = MaterialTheme.colorScheme.secondaryContainer, shape = RectangleShape, modifier = Modifier.fillMaxWidth()) {
        val base = tr("此 DSH 为只读", "This DSH is read-only")
        Text(
            text = if (reason.isNullOrEmpty()) base else tr("$base：$reason", "$base: $reason"),
            style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp)
        )
    }
}

/** 面板标题行：标题（可读名称）、计数与关闭按钮（不小于 48dp）。 */
@Composable
private fun PixelBoardHeader(title: String, subtitle: String?, onClose: () -> Unit) {
    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Column(modifier = Modifier.weight(1f).padding(start = 8.dp, top = 6.dp, bottom = 6.dp)) {
            Text(text = title, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (subtitle != null) {
                Text(text = subtitle, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
            }
        }
        TextButton(onClick = onClose, modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)) {
            Text(tr("关闭", "Close"))
        }
    }
}

/** 分节标题：形状符号加颜色双重区分（◆ 等你决定、■ 需要修复、◇ Bot 的建议），不只靠颜色。 */
@Composable
private fun BulletinGroupHeader(group: TeamInbox.Group, count: Int) {
    val marker = when (group) {
        TeamInbox.Group.DECIDE -> "◆"
        TeamInbox.Group.FIX -> "■"
        TeamInbox.Group.SUGGEST -> "◇"
    }
    val color = when (group) {
        TeamInbox.Group.DECIDE -> AppColors().semantic.warning
        TeamInbox.Group.FIX -> MaterialTheme.colorScheme.error
        TeamInbox.Group.SUGGEST -> AppColors().semantic.success
    }
    Text(
        text = tr("$marker ${group.label()}，$count 项", "$marker ${group.label()}, $count ${if (count == 1) "item" else "items"}"),
        style = MaterialTheme.typography.labelLarge,
        color = color,
        modifier = Modifier.padding(start = 8.dp, end = 8.dp, top = 8.dp)
    )
}

/** 一张纸条：种类徽标、来源、摘要与等待时长；可读名称合并朗读；触控区不小于 48dp。 */
@Composable
private fun BulletinPaperRow(item: TeamInbox.Item, nowMs: Long, onClick: () -> Unit) {
    val wait = TeamInbox.waitLabel(item.at, nowMs)
    val summary = TeamInbox.summary(item)
    val description = listOf(TeamInbox.kindTag(item.kind), TeamInbox.sourceLabel(item), summary, wait).filter { it.isNotEmpty() }
        .joinToString(tr("，", ", "))
    Surface(
        shape = RectangleShape,
        color = MaterialTheme.colorScheme.surfaceContainer,
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 8.dp, vertical = 3.dp)
            .defaultMinSize(minHeight = 48.dp)
            .clickable(onClickLabel = tr("打开这张纸条", "Open this note")) { onClick() }
            .semantics(mergeDescendants = true) { contentDescription = description }
    ) {
        Column(
            modifier = Modifier
                .padding(horizontal = 8.dp, vertical = 6.dp)
                .clearAndSetSemantics { },
            verticalArrangement = Arrangement.spacedBy(2.dp)
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(text = TeamInbox.kindTag(item.kind), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurface)
                Text(
                    text = TeamInbox.sourceLabel(item),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                if (wait.isNotEmpty()) {
                    Text(text = wait, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
                }
            }
            Text(
                text = summary,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

/**
 * 公告栏面板（role=dialog）。[onAnswer] 是真实的作答链路（与聊天页停靠区同一入口：connection.chatController / roomChatController 的 answerCard）；
 * [onOpenTarget] 打开条目的站内目标（Chat 进像素内聊天，设置 / 详情类退出像素后开经典页）。
 */
@Composable
fun PixelBulletinBoardDialog(
    modifier: Modifier = Modifier,
    state: Json.Value.Object?,
    entries: List<TeamHome.Entry>,
    readOnlyHost: Boolean,
    readOnlyReason: String?,
    onAnswer: (item: TeamInbox.Item, endpoint: String, payloadJson: String, onDone: (Boolean) -> Unit) -> Unit,
    onOpenTarget: (TeamInbox.Target) -> Unit,
    onClose: () -> Unit
) {
    val title = tr("公告栏", "Bulletin board")
    // 贴纸与列表同源：TeamInbox.decode(rawState) 的 count / items；0.3.x 远端没有 state.inbox 时返回 null（不贴纸、不列条目）。
    // 文案随界面语言取：缓存键必须带 I18n.lang，否则切英文后残留中文
    val inbox = remember(state, I18n.lang) { TeamInbox.decode(state) }
    // 选中态只存条目 id，内容每次从最新的 inbox 派生：服务端推送解决这条后自动退回纸条列表，不停留在失效条目
    var selectedId by remember { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    val answered = remember { mutableStateListOf<String>() }
    val nowMs = remember { System.currentTimeMillis() }
    Column(
        modifier = modifier
            .pixelPanel()
            .semantics {
                dialog()
                paneTitle = title
            }
    ) {
        PixelBoardHeader(
            title = title,
            subtitle = when {
                inbox == null -> tr("当前远端没有统一收件箱", "This remote has no unified inbox")
                else -> tr("${inbox.count} 项待处理", "${inbox.count} ${if (inbox.count == 1) "item" else "items"} waiting")
            },
            onClose = onClose
        )
        if (readOnlyHost) PixelBoardReadOnlyNotice(readOnlyReason)
        val current = inbox?.items?.firstOrNull { it.id == selectedId }
        if (inbox == null) {
            Text(
                text = TeamInbox.emptyText(),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(10.dp)
            )
        } else if (current == null) {
            LazyColumn(modifier = Modifier.weight(1f).fillMaxWidth()) {
                if (inbox.isEmpty) {
                    item(key = "empty") {
                        Text(
                            text = TeamInbox.emptyText(),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(10.dp)
                        )
                    }
                }
                for (group in TeamInbox.Group.entries) {
                    val items = inbox.itemsIn(group)
                    if (items.isEmpty()) continue
                    item(key = "group:${group.key}") { BulletinGroupHeader(group, items.size) }
                    items(items, key = { "item:${it.id}" }) { item ->
                        BulletinPaperRow(item = item, nowMs = nowMs) {
                            // 可作答的在这里展开真实作答卡；其余按站内目标跳转。只读宿主只展示详情，不出作答入口
                            val dock = if (readOnlyHost) null else item.findDockItem(state, entries, answered.toSet())
                            // 没有作答卡也没有站内目标（只在经典页处理的类型）：留在面板里看详情，不做死点按
                            if (dock != null || readOnlyHost || TeamInbox.primaryTarget(item) == null) {
                                notice = null
                                selectedId = item.id
                            } else {
                                TeamInbox.primaryTarget(item)?.let(onOpenTarget)
                            }
                        }
                    }
                }
            }
        } else {
            // 选中的纸条：真实作答卡（DockArea + PendingDock），不本地乐观改写列表
            Column(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 8.dp)
            ) {
                TextButton(
                    onClick = { selectedId = null },
                    modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                ) {
                    Text(tr("返回纸条列表", "Back to notes"))
                }
                // 键带只读判定与团队名单：运行中切到只读宿主或名单变化时重算，已展开的作答卡随之撤销
                val dock = remember(state, current.id, answered.size, I18n.lang, readOnlyHost, entries) {
                    if (readOnlyHost) null else current.findDockItem(state, entries, answered.toSet())
                }
                if (dock == null) {
                    if (!readOnlyHost) {
                        Text(
                            text = tr("这一项要在对应页面处理", "Handle this item on its page"),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(vertical = 4.dp)
                        )
                    }
                    BulletinPaperReadOnlyDetail(item = current, nowMs = nowMs)
                } else {
                    key(current.id) {
                        DockArea(
                            items = listOf(dock),
                            onAnswer = { endpoint, payloadJson, done -> onAnswer(current, endpoint, payloadJson, done) },
                            onAnswered = { answered.add(it) },
                            onNotice = { notice = it },
                            state = state
                        )
                    }
                }
                notice?.let {
                    Text(
                        text = it,
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.error,
                        maxLines = 2,
                        modifier = Modifier.padding(vertical = 3.dp)
                    )
                }
                // Chat 目标：打开像素内对应 Bot 私聊 / 房间聊天，那里有既有的停靠区作答卡
                (TeamInbox.primaryTarget(current) as? TeamInbox.Target.Chat)?.let { chat ->
                    TextButton(
                        onClick = { onOpenTarget(chat) },
                        modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                    ) {
                        Text(tr("进入对话", "Open chat"))
                    }
                }
                // 快捷跳转（密钥设置 / 连接器 / 邮箱 / 电脑操控）：退出像素模式打开对应经典页
                val secondary = TeamInbox.secondaryTarget(current, state)
                if (secondary != null && secondary.second !is TeamInbox.Target.Chat) {
                    TextButton(
                        onClick = { onOpenTarget(secondary.second) },
                        modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                    ) {
                        Text(secondary.first)
                    }
                }
            }
        }
    }
}

/** 纸条详情的只读部分：种类、来源、等待与摘要（密钥请求只有请求名，没有值）。 */
@Composable
private fun BulletinPaperReadOnlyDetail(item: TeamInbox.Item, nowMs: Long) {
    val wait = TeamInbox.waitLabel(item.at, nowMs)
    Column(modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(text = "${TeamInbox.kindTag(item.kind)} · ${TeamInbox.sourceLabel(item)}", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (wait.isNotEmpty()) Text(text = wait, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(text = TeamInbox.summary(item), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface)
    }
}

// ---------- 小镇日历 ----------

/** 日历的归属筛选项：全部、团队 Bot 与群聊。 */
internal class CalendarOwnerOption(val id: String, val label: String, val isRoom: Boolean)

/** 归属筛选项：全部 + state.bots + state.rooms（按 state 的顺序）；没有 state 时只有「全部」。 */
internal fun calendarOwnerOptions(state: Json.Value.Object?): List<CalendarOwnerOption> {
    val out = ArrayList<CalendarOwnerOption>()
    out.add(CalendarOwnerOption("", tr("全部", "All"), isRoom = false))
    fun named(key: String, isRoom: Boolean) {
        val items = (state?.members?.get(key) as? Json.Value.Array)?.items ?: return
        for (value in items) {
            val o = value as? Json.Value.Object ?: continue
            val id = (o.members["id"] as? Json.Value.StringValue)?.value?.takeIf { it.isNotEmpty() } ?: continue
            val name = (o.members["name"] as? Json.Value.StringValue)?.value?.takeIf { it.isNotBlank() } ?: id
            out.add(CalendarOwnerOption(id, name, isRoom))
        }
    }
    named("bots", isRoom = false)
    named("rooms", isRoom = true)
    return out
}

/** 日历某一天的读屏名称：有日程的日子带数量（形状加可读名称，不只靠颜色）。 */
internal fun calendarDayLabel(month: Int, day: Int, count: Int): String =
    if (count == 0) tr("$month 月 $day 日，没有日程", "No tasks on $month/$day")
    else tr("$month 月 $day 日，$count 项日程", "$count ${if (count == 1) "task" else "tasks"} on $month/$day")

/** 日程归属的可读名称：Bot 名或群名（取不到名字显示通用名称，不显示原始 id）；都没有为「未归属」。 */
internal fun calendarOwnerLabel(task: CalendarTask, state: Json.Value.Object?): Pair<String, Boolean> {
    val ownerId = work.keepwriting.core.ownerIdOf(task) ?: return tr("未归属", "No owner") to false
    val isRoom = task.botId.isNullOrEmpty()
    val name = if (isRoom) Schedules.roomName(state, ownerId) else ownerName(state, ownerId)
    val generic = if (isRoom) tr("群聊", "Group") else tr("成员", "Member")
    return (name ?: generic) to isRoom
}

private fun ownerName(state: Json.Value.Object?, botId: String): String? {
    val bots = (state?.members?.get("bots") as? Json.Value.Array)?.items ?: return null
    for (value in bots) {
        val o = value as? Json.Value.Object ?: continue
        if ((o.members["id"] as? Json.Value.StringValue)?.value != botId) continue
        return (o.members["name"] as? Json.Value.StringValue)?.value?.takeIf { it.isNotBlank() }
    }
    return null
}

/** 月视图里的一个日期格：有日程的日子前面加方块符号并以文字说明数量；选中态带 selected 语义；触控区不小于 48dp。 */
@Composable
private fun CalendarDayCellButton(cell: CalendarDayCell, count: Int, selected: Boolean, month: Int, onClick: () -> Unit) {
    val label = calendarDayLabel(month, cell.day, count)
    Surface(
        shape = RectangleShape,
        color = when {
            selected -> MaterialTheme.colorScheme.primaryContainer
            count > 0 -> MaterialTheme.colorScheme.surfaceContainer
            else -> MaterialTheme.colorScheme.surfaceVariant
        },
        modifier = Modifier
            .padding(1.dp)
            .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
            .clickable(onClickLabel = label) { onClick() }
            .semantics { contentDescription = label; this.selected = selected }
    ) {
        Box(modifier = Modifier.padding(4.dp), contentAlignment = Alignment.TopStart) {
            Column {
                Text(
                    text = if (count > 0) "■ ${cell.day}" else "${cell.day}",
                    style = MaterialTheme.typography.labelMedium,
                    color = if (selected) MaterialTheme.colorScheme.onPrimaryContainer else if (count > 0) AppColors().semantic.warning else MaterialTheme.colorScheme.onSurface
                )
                Text(
                    text = if (count > 0) "$count" else "",
                    style = MaterialTheme.typography.labelSmall,
                    color = if (selected) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
    }
}

/** 日列表里的一条日程：本地时刻与标题、归属（Bot 任务注明所在群聊）、启用或暂停、重复规则与下次运行；点按打开设置。 */
@Composable
private fun CalendarTaskRow(task: CalendarTask, nowMs: Long, zone: ZoneId, state: Json.Value.Object?, onOpen: () -> Unit) {
    val bridge = task.toScheduleTask()
    val at = work.keepwriting.core.epochOf(task.scheduledAt) ?: 0L
    val (owner, ownerIsRoom) = calendarOwnerLabel(task, state)
    val paused = task.status == "paused"
    val roomNote = if (!ownerIsRoom && !task.roomId.isNullOrEmpty()) {
        val roomName = Schedules.roomName(state, task.roomId) ?: tr("群聊", "Group")
        tr("群聊：$roomName", "Group: $roomName")
    } else {
        null
    }
    val statusText = if (paused) tr("已暂停", "Paused") else tr("启用", "Active")
    val timing = Schedules.timingText(bridge, nowMs, zone)
    val next = Schedules.nextText(bridge, nowMs, zone)
    val description = listOf(localClock(at, zone), task.title, owner, roomNote, statusText, timing, next).filterNotNull().filter { it.isNotEmpty() }
        .joinToString(tr("，", ", "))
    Surface(
        shape = RectangleShape,
        color = MaterialTheme.colorScheme.surfaceContainer,
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 3.dp)
            .defaultMinSize(minHeight = 48.dp)
            .clickable(onClickLabel = tr("打开设置查看日程", "Open settings to see the schedule")) { onOpen() }
            .semantics(mergeDescendants = true) { contentDescription = description }
    ) {
        Column(
            modifier = Modifier
                .padding(horizontal = 8.dp, vertical = 6.dp)
                .clearAndSetSemantics { },
            verticalArrangement = Arrangement.spacedBy(2.dp)
        ) {
            Text(text = "${localClock(at, zone)}  ${task.title}", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurface, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text(
                text = listOf(owner, roomNote, statusText).filterNotNull().joinToString(" · "),
                style = MaterialTheme.typography.labelSmall,
                color = if (paused) AppColors().semantic.warning else MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            if (timing.isNotEmpty()) Text(text = timing, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (next.isNotEmpty()) Text(text = next, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** 面板内容的加载状态：加载中、可用、远端未开启、不支持、失败。 */
private class CalendarLoad(val state: SchedulesState)

/**
 * 小镇日历面板（role=dialog）：只调用既有只读 schedules 端点（ManageApi read），按应答降级；月视图周一起始、默认本地今天、可前后切月；
 * 有日程的日子带形状与可读名称；可按村民或建筑过滤；日列表按时间顺序显示本地时刻、标题、归属、状态、重复规则与下次运行文案。
 * 只读、无任何写操作，不读取、不显示、不记录 prompt。点日程关闭日历并打开设置（不新增路由）。
 */
@Composable
fun PixelCalendarDialog(
    modifier: Modifier = Modifier,
    api: ManageApi,
    state: Json.Value.Object?,
    readOnlyHost: Boolean,
    readOnlyReason: String?,
    onOpenTask: () -> Unit,
    onClose: () -> Unit
) {
    val title = tr("小镇日历", "Town calendar")
    val zone = remember { ZoneId.systemDefault() }
    // 当前时刻：打开时取一次，点「刷新」或「重试」时同步刷新（等待、下次运行等文案按它算）
    var nowMs by remember { mutableLongStateOf(System.currentTimeMillis()) }
    val today = remember(nowMs, zone) { LocalDateTime.ofInstant(Instant.ofEpochMilli(nowMs), zone) }
    var load by remember { mutableStateOf<CalendarLoad?>(null) }
    var requestTick by remember { mutableIntStateOf(0) }
    // 只读读取：打开面板与点「刷新」时各读一次；解码在 core（decodeSchedulesState），不经 Schedules 的视图解码
    LaunchedEffect(requestTick) {
        load = null
        api.read("schedules", Schedules.Requests.list()) { result -> load = CalendarLoad(decodeSchedulesState(result)) }
    }
    fun refresh() {
        nowMs = System.currentTimeMillis()
        requestTick++
    }
    var shownYear by remember { mutableIntStateOf(today.year) }
    var shownMonth by remember { mutableIntStateOf(today.monthValue) }
    var selectedKey by remember { mutableStateOf(work.keepwriting.core.localDateKey(nowMs, zone)) }
    var ownerFilter by remember { mutableStateOf("") }
    val owners = remember(state, I18n.lang) { calendarOwnerOptions(state) }
    val ready = load?.state as? SchedulesState.Ready
    // 任务文案随界面语言取：缓存键带 I18n.lang
    val tasks = remember(ready, I18n.lang) { ready?.tasks ?: emptyList() }
    val counts = remember(tasks, shownYear, shownMonth, zone, ownerFilter) { monthDayCounts(tasks, shownYear, shownMonth, zone, ownerFilter) }
    val grid = remember(shownYear, shownMonth) { calendarMonthGrid(shownYear, shownMonth) }
    val dayTasks = remember(tasks, selectedKey, zone, ownerFilter, I18n.lang) { tasksOnDay(tasks, selectedKey, zone, ownerFilter) }

    fun shiftMonth(delta: Int) {
        var y = shownYear
        var m = shownMonth + delta
        if (m < 1) {
            m = 12
            y--
        } else if (m > 12) {
            m = 1
            y++
        }
        shownYear = y
        shownMonth = m
        // 切月后选中目标月 1 日（主规格 pixel-office-town-calendar）：新月视图有选中格，日列表跟随
        selectedKey = String.format(Locale.ROOT, "%04d-%02d-01", y, m)
    }

    Column(
        modifier = modifier
            .pixelPanel()
            .semantics {
                dialog()
                paneTitle = title
            }
    ) {
        PixelBoardHeader(title = title, subtitle = null, onClose = onClose)
        if (readOnlyHost) PixelBoardReadOnlyNotice(readOnlyReason)
        when (val loaded = load?.state) {
            null -> Text(
                text = tr("正在加载日程…", "Loading schedules…"),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(10.dp)
            )
            SchedulesState.Disabled -> CalendarMessage(tr("需要在 DSH 插件页开启 Automation tasks 后才有日程", "Turn on Automation tasks on the DSH plugin page to see schedules"))
            SchedulesState.Unsupported -> CalendarMessage(tr("此远端不支持日程", "This remote does not support schedules"))
            SchedulesState.Error -> CalendarMessage(tr("日程加载失败", "Could not load schedules"), onRetry = { refresh() })
            is SchedulesState.Ready -> {
                // 月份切换：默认本地今天，可前后切月；每个按钮不小于 48dp
                Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    TextButton(
                        onClick = { shiftMonth(-1) },
                        modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                            .semantics { contentDescription = tr("上个月", "Previous month") }
                    ) { Text(tr("上个月", "Previous")) }
                    Text(
                        text = tr(
                            "$shownYear 年 $shownMonth 月",
                            "${Month.of(shownMonth).getDisplayName(TextStyle.FULL, Locale.ENGLISH)} $shownYear"
                        ),
                        style = MaterialTheme.typography.titleSmall,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.weight(1f)
                    )
                    TextButton(
                        onClick = { shiftMonth(1) },
                        modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                            .semantics { contentDescription = tr("下个月", "Next month") }
                    ) { Text(tr("下个月", "Next")) }
                }
                // 归属筛选：全部 + 团队 Bot 与群聊
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .padding(horizontal = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    for (option in owners) {
                        CalendarFilterChip(selected = ownerFilter == option.id, label = option.label) { ownerFilter = option.id }
                    }
                }
                // 月视图：周一起始；窄屏整块可横向滚动，保证每格不小于 48dp
                Column(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 6.dp)) {
                    Row {
                        // 星期表头与日期格同一外框（1dp 间距 + 不小于 48dp），列才对得齐
                        for (weekday in 1..7) {
                            Box(
                                modifier = Modifier.padding(1.dp).defaultMinSize(minWidth = 48.dp, minHeight = 48.dp),
                                contentAlignment = Alignment.Center
                            ) {
                                Text(text = Schedules.dayName(weekday), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    }
                    for (week in grid.chunked(7)) {
                        Row {
                            for (cell in week) {
                                if (cell == null) {
                                    // 与日期格同一外框（1dp 间距 + 不小于 48dp），列才对得齐
                                    Box(modifier = Modifier.padding(1.dp).defaultMinSize(minWidth = 48.dp, minHeight = 48.dp))
                                } else {
                                    CalendarDayCellButton(
                                        cell = cell,
                                        count = counts[cell.dateKey] ?: 0,
                                        selected = cell.dateKey == selectedKey,
                                        month = shownMonth
                                    ) { selectedKey = cell.dateKey }
                                }
                            }
                        }
                    }
                }
                // 日列表：按时间顺序
                val shown = dayTasks
                LazyColumn(modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = 6.dp)) {
                    if (shown.isEmpty()) {
                        item(key = "empty") {
                            Text(
                                text = tr("这一天没有日程", "No tasks on this day"),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(10.dp)
                            )
                        }
                    }
                    items(shown, key = { it.id }) { task ->
                        CalendarTaskRow(task = task, nowMs = nowMs, zone = zone, state = state) {
                            // 点日程：关闭日历并打开设置（不新增路由）
                            onClose()
                            onOpenTask()
                        }
                    }
                    item(key = "refresh") {
                        TextButton(
                            onClick = { refresh() },
                            modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                        ) { Text(tr("刷新", "Refresh")) }
                    }
                }
            }
        }
    }
}

/** 筛选片：触控区不小于 48dp，选中态带 selected 语义。 */
@Composable
private fun CalendarFilterChip(selected: Boolean, label: String, onClick: () -> Unit) {
    Surface(
        shape = RectangleShape,
        color = if (selected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainer,
        modifier = Modifier
            .defaultMinSize(minHeight = 48.dp)
            .clickable(onClickLabel = tr("按归属筛选", "Filter by owner")) { onClick() }
            .semantics { contentDescription = label; this.selected = selected }
    ) {
        Box(modifier = Modifier.padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
            Text(text = label, style = MaterialTheme.typography.labelMedium, color = if (selected) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurface, maxLines = 1)
        }
    }
}

/** 降级提示（可带重试）。 */
@Composable
private fun CalendarMessage(text: String, onRetry: (() -> Unit)? = null) {
    Column(modifier = Modifier.fillMaxWidth().padding(10.dp)) {
        Text(text = text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (onRetry != null) {
            TextButton(onClick = onRetry, modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)) {
                Text(tr("重试", "Retry"))
            }
        }
    }
}
