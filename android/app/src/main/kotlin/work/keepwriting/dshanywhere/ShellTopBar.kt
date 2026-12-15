package work.keepwriting.dshanywhere

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.List
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import work.keepwriting.core.AvatarShapes
import work.keepwriting.core.DsbotConnection
import work.keepwriting.core.TeamHome
import work.keepwriting.dshanywhere.ui.theme.AppColors
import kotlinx.coroutines.delay

/** 点按状态胶囊后本地「正在连接」的最短可见时长：无网络时重试瞬间失败，refreshing 不足一帧也要有反馈。 */
private const val STATUS_PILL_MIN_CONNECTING_MS = 800L

/**
 * 外壳统一顶栏（对齐 DS-Bot 现代头部）：
 * - 在线时隐藏常驻「已连接」胶囊，只在连接中/重连/离线时浮出状态胶囊：点按立即重试、长按打开连接详情，
 *   带离线排队条数徽标（android-connection-status-compact，取代占屏的离线提示条）；
 * - 聊天页标题区呈现 DS-Bot 风格可点胶囊（真实角色头像/群叠放头像 + 名称 + 成员数或工作态），点按直达详情页；
 * - 聊天操作整合进顶栏（高频图标 + 单一溢出菜单），消除底部冗余双工具栏与双「⋮」按钮。
 */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
internal fun ShellTopBar(
    connection: NativeShellConnection,
    onOpenSettings: () -> Unit,
    onOpenSideChat: () -> Unit = {},
    onOpenConnectionDetails: () -> Unit,
) {
    val colors = AppColors()
    val allEntries = remember(connection.team) {
        connection.team?.sections.orEmpty().flatMap { it.entries }
    }
    val entryMap = remember(allEntries) { allEntries.associateBy { it.id } }
    val botLookById = remember(allEntries) {
        allEntries
            .filter { it.kind == TeamHome.Entry.Kind.BOT }
            .associate { it.id to (it.look ?: AvatarShapes.lookOf(it.id, null, it.color)) }
    }
    val chatPage = connection.page as? ShellPage.Chat
    val chatEntry = chatPage?.let { entryMap[it.targetId] }

    Column {
        TopAppBar(
            colors = TopAppBarDefaults.topAppBarColors(
                containerColor = MaterialTheme.colorScheme.background,
                scrolledContainerColor = MaterialTheme.colorScheme.background,
            ),
            title = {
                val t = shellTopBarTitle(connection, entryMap)
                if (chatPage != null && t.entry != null) {
                    val entry = t.entry
                    val isRoom = entry.kind == TeamHome.Entry.Kind.ROOM
                    val subtitle = when {
                        entry.working -> tr("工作中", "Working")
                        isRoom && entry.members.isNotEmpty() -> tr("${entry.members.size} 位成员", "${entry.members.size} members")
                        else -> null
                    }
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .clip(RoundedCornerShape(9999.dp))
                            .clickable { connection.openDetails(chatPage.targetId) }
                            .padding(end = 10.dp, top = 3.dp, bottom = 3.dp),
                    ) {
                        TopBarEntryAvatar(entry, botLookById, connection)
                        Spacer(Modifier.width(8.dp))
                        Column {
                            Text(
                                t.text,
                                style = MaterialTheme.typography.titleMedium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            if (subtitle != null) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                                ) {
                                    if (entry.working) {
                                        Box(
                                            modifier = Modifier
                                                .size(7.dp)
                                                .background(colors.workingDot, CircleShape),
                                        )
                                    }
                                    Text(
                                        subtitle,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = if (entry.working) colors.workingDot else colors.inkMuted,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    }
                } else {
                    Text(
                        t.text,
                        style = MaterialTheme.typography.titleLarge,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            },
            navigationIcon = {
                if (!connection.navigator.atRoot) {
                    IconButton(onClick = { connection.goBack() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = tr("返回", "Back"))
                    }
                }
            },
            actions = {
                if (connection.status != DsbotConnection.Status.ONLINE) {
                    StatusPill(
                        status = connection.status,
                        refreshing = connection.refreshing,
                        queued = connection.queuedSends,
                        onRetry = { connection.retry() },
                        onLongClick = onOpenConnectionDetails,
                    )
                }
                // 版本不一致紧凑提示标记（version-banner）：取代整行提示条，点按打开连接详情看说明与「本次不再提示」
                if (connection.versionBanner != null && !connection.versionBannerDismissed) {
                    IconButton(onClick = onOpenConnectionDetails) {
                        Icon(
                            Icons.Filled.Warning,
                            contentDescription = stringResource(R.string.version_mismatch_marker_desc),
                            tint = MaterialTheme.colorScheme.tertiary,
                        )
                    }
                }
                when (val page = connection.page) {
                    ShellPage.Team -> {
                        if (work.keepwriting.core.TeamInbox.has(connection.stateSnapshot?.raw)) {
                            Box {
                                IconButton(onClick = { connection.openInbox() }) {
                                    Icon(Icons.Filled.Notifications, contentDescription = tr("需要你处理", "Needs you"))
                                }
                                work.keepwriting.core.TeamInbox.badgeText(
                                    work.keepwriting.core.TeamInbox.countOf(connection.stateSnapshot?.raw),
                                )?.let { badge ->
                                    Surface(
                                        color = MaterialTheme.colorScheme.error,
                                        shape = CircleShape,
                                        modifier = Modifier.align(Alignment.TopEnd).padding(top = 6.dp, end = 6.dp),
                                    ) {
                                        Text(
                                            badge,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onError,
                                            modifier = Modifier.padding(horizontal = 4.dp, vertical = 1.dp),
                                        )
                                    }
                                }
                            }
                        }
                        IconButton(onClick = { connection.openSettingsOverview() }) {
                            Icon(Icons.Filled.List, contentDescription = tr("概览", "Overview"))
                        }
                        OverflowMenu(
                            onOpenSettings = onOpenSettings,
                            onRefresh = { connection.retry() },
                            onOpenConnectionDetails = onOpenConnectionDetails,
                        )
                    }
                    is ShellPage.Chat -> {
                        if (chatEntry?.kind == TeamHome.Entry.Kind.ROOM) {
                            IconButton(onClick = { connection.openGroupSearch(page.targetId) }) {
                                Icon(Icons.Filled.Search, contentDescription = tr("搜索", "Search"))
                            }
                            RoomChatOverflowMenu(
                                connection = connection,
                                roomId = page.targetId,
                                entry = chatEntry,
                                entryMap = entryMap,
                                onOpenSettings = onOpenSettings,
                                onOpenConnectionDetails = onOpenConnectionDetails,
                            )
                        } else {
                            IconButton(onClick = onOpenSideChat) {
                                SideChatIcon(MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            BotChatOverflowMenu(
                                connection = connection,
                                botId = page.targetId,
                                partsCount = work.keepwriting.core.BotParts.partChain(chatEntry?.parts ?: emptyList(), chatEntry?.sessionId).size,
                                onOpenSettings = onOpenSettings,
                                onOpenConnectionDetails = onOpenConnectionDetails,
                            )
                        }
                    }
                    is ShellPage.AgentChat -> {
                        TextButton(onClick = { connection.triggerAgentMenuDialog() }) {
                            Text(tr("会话", "Sessions"))
                        }
                        OverflowMenu(
                            onOpenSettings = onOpenSettings,
                            onRefresh = { connection.retry() },
                            onOpenConnectionDetails = onOpenConnectionDetails,
                        )
                    }
                    else -> {
                        OverflowMenu(
                            onOpenSettings = onOpenSettings,
                            onRefresh = { connection.retry() },
                            onOpenConnectionDetails = onOpenConnectionDetails,
                        )
                    }
                }
            },
        )
        HorizontalDivider(thickness = 0.5.dp, color = colors.hairline)
    }
}

/** 顶栏头像（聊天页）：Bot 渲染 DS-Bot 形象或照片，群聊渲染照片或成员叠放形象。 */
@Composable
private fun TopBarEntryAvatar(
    entry: TeamHome.Entry,
    botLookById: Map<String, AvatarShapes.Look>,
    connection: NativeShellConnection,
) {
    if (entry.kind == TeamHome.Entry.Kind.ROOM) {
        val memberLooks = entry.members.mapNotNull { id -> botLookById[id]?.let { id to it } }
        RoomAvatar(
            memberLooks = memberLooks,
            name = entry.name,
            photo = entry.avatar,
            photoRef = entry.avatarRef,
            roomId = entry.id,
            api = connection.manageApi,
            size = 30.dp,
        )
    } else {
        BotAvatar(
            look = entry.look ?: AvatarShapes.lookOf(entry.id, null, entry.color),
            photo = entry.avatar,
            photoRef = entry.avatarRef,
            botId = entry.id,
            api = connection.manageApi,
            size = 30.dp,
        )
    }
}

/**
 * 非在线时显示的连接状态胶囊（在线态自动隐藏，保持顶栏清爽）：
 * 点按立即重试，长按打开连接详情；点按后本地至少 [STATUS_PILL_MIN_CONNECTING_MS] 显示「正在连接」，并与重试期间的
 * [refreshing] 取或——离线重连期间外壳刻意维持 OFFLINE 状态防闪白，无网络时探测又瞬间失败，两者合起来保证点按
 * 总有可见反馈；[queued] > 0 时带离线排队条数徽标。
 * 外层 48dp 触控区与朗读描述（a11y-touch-desc-shape）。
 */
@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
private fun StatusPill(
    status: DsbotConnection.Status,
    refreshing: Boolean,
    queued: Int,
    onRetry: () -> Unit,
    onLongClick: () -> Unit,
) {
    val colors = AppColors()
    val semantic = colors.semantic
    var retryFeedback by remember { mutableStateOf(false) }
    LaunchedEffect(retryFeedback) {
        if (retryFeedback) {
            delay(STATUS_PILL_MIN_CONNECTING_MS)
            retryFeedback = false
        }
    }
    val connecting = refreshing || retryFeedback
    val (color, label) = when {
        connecting -> semantic.warning to stringResource(R.string.main_connecting)
        status == DsbotConnection.Status.ONLINE -> semantic.success to stringResource(R.string.status_online)
        status == DsbotConnection.Status.CONNECTING || status == DsbotConnection.Status.RECONNECTING ->
            semantic.warning to stringResource(R.string.main_connecting)
        else -> MaterialTheme.colorScheme.error to stringResource(R.string.status_offline)
    }
    val description = stringResource(R.string.status_pill_retry_desc, label)
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .padding(end = 4.dp)
            .minimumInteractiveComponentSize()
            .clip(RoundedCornerShape(9999.dp))
            .combinedClickable(onClick = { retryFeedback = true; onRetry() }, onLongClick = onLongClick)
            .semantics { contentDescription = description },
    ) {
        Surface(
            color = colors.subtleFill,
            shape = RoundedCornerShape(9999.dp),
            border = BorderStroke(1.dp, colors.hairline),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
            ) {
                Box(modifier = Modifier.size(7.dp).background(color, CircleShape))
                Spacer(Modifier.width(5.dp))
                Text(label, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (queued > 0) {
                    Spacer(Modifier.width(5.dp))
                    Surface(color = MaterialTheme.colorScheme.error, shape = CircleShape) {
                        Text(
                            queued.toString(),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onError,
                            modifier = Modifier.padding(horizontal = 5.dp),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun BotChatOverflowMenu(
    connection: NativeShellConnection,
    botId: String,
    partsCount: Int,
    onOpenSettings: () -> Unit,
    onOpenConnectionDetails: () -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    val controller = connection.chatController
    IconButton(onClick = { open = true }) {
        Icon(Icons.Filled.MoreVert, contentDescription = tr("更多操作", "More actions"))
    }
    DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
        DropdownMenuItem(
            text = { Text(if (controller.startingNewPart) tr("开新段…", "Starting new part…") else tr("新分段", "New part")) },
            enabled = !controller.startingNewPart,
            onClick = { open = false; controller.newPart() },
        )
        DropdownMenuItem(
            text = { Text(tr("开干净新段", "Start clean part")) },
            enabled = !controller.startingNewPart,
            onClick = { open = false; controller.newPart(clean = true) },
        )
        if (partsCount > 1) {
            DropdownMenuItem(
                text = { Text(tr("旧分段", "Earlier parts")) },
                onClick = { open = false; connection.triggerBotPartsDialog() },
            )
        }
        DropdownMenuItem(
            text = { Text(tr("统计", "Stats")) },
            onClick = { open = false; controller.showStats() },
        )
        DropdownMenuItem(
            text = { Text(tr("详情", "Details")) },
            onClick = { open = false; connection.openDetails(botId) },
        )
        HorizontalDivider()
        DropdownMenuItem(
            text = { Text(stringResource(R.string.main_refresh)) },
            onClick = { open = false; connection.retry() },
        )
        DropdownMenuItem(
            text = { Text(stringResource(R.string.main_open_settings)) },
            onClick = { open = false; onOpenSettings() },
        )
        DropdownMenuItem(
            text = { Text(stringResource(R.string.connection_details_open)) },
            onClick = { open = false; onOpenConnectionDetails() },
        )
    }
}

@Composable
private fun RoomChatOverflowMenu(
    connection: NativeShellConnection,
    roomId: String,
    entry: TeamHome.Entry,
    entryMap: Map<String, TeamHome.Entry>,
    onOpenSettings: () -> Unit,
    onOpenConnectionDetails: () -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    val raw = connection.stateSnapshot?.raw
    val roomRaw = remember(raw, roomId) {
        (raw?.members?.get("rooms") as? work.keepwriting.core.Json.Value.Array)?.items
            ?.firstOrNull {
                ((it as? work.keepwriting.core.Json.Value.Object)?.members?.get("id") as? work.keepwriting.core.Json.Value.StringValue)?.value == roomId
            } as? work.keepwriting.core.Json.Value.Object
    }
    val legacyHost = connection.capabilities.mode == work.keepwriting.core.Capabilities.Mode.LEGACY
    val showBoard = work.keepwriting.core.RoomBoard.supported(roomRaw, legacyHost)
    val board = remember(roomRaw, work.keepwriting.core.I18n.lang) { work.keepwriting.core.RoomBoard.board(roomRaw) }
    val memberIds = entry.members
    val memberNames = remember(memberIds, entryMap) { memberIds.map { entryMap[it]?.name ?: it } }
    val roomChatController = connection.roomChatController
    // 群内有成员工作时才出现「停止全部」（与消息流底部的活动行同一判据），不在溢出菜单常驻
    val hasRoomWork = remember(raw, roomId, roomChatController.running) {
        work.keepwriting.core.ChatBars.roomWork(raw, roomId).isNotEmpty() ||
            work.keepwriting.core.ChatBars.activeDelegations(raw, roomId).isNotEmpty() ||
            roomChatController.running.isNotEmpty()
    }

    IconButton(onClick = { open = true }) {
        Icon(Icons.Filled.MoreVert, contentDescription = tr("更多操作", "More actions"))
    }
    DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
        if (showBoard) {
            DropdownMenuItem(
                text = { Text(work.keepwriting.core.RoomBoard.Copy.entryLabel(board)) },
                onClick = { open = false; connection.openRoomBoard(roomId) },
            )
        }
        DropdownMenuItem(
            text = { Text(tr("群目标", "Group goal")) },
            onClick = { open = false; connection.triggerRoomGoalDialog() },
        )
        DropdownMenuItem(
            text = { Text(tr("进度", "Progress")) },
            onClick = { open = false; connection.roomChatController.showProgress() },
        )
        DropdownMenuItem(
            text = { Text(tr("统计", "Stats")) },
            onClick = { open = false; connection.roomChatController.showStats(memberIds, memberNames) },
        )
        DropdownMenuItem(
            text = { Text(tr("群详情", "Details")) },
            onClick = { open = false; connection.openDetails(roomId) },
        )
        HorizontalDivider()
        DropdownMenuItem(
            text = { Text(stringResource(R.string.main_refresh)) },
            onClick = { open = false; connection.retry() },
        )
        DropdownMenuItem(
            text = { Text(stringResource(R.string.main_open_settings)) },
            onClick = { open = false; onOpenSettings() },
        )
        DropdownMenuItem(
            text = { Text(stringResource(R.string.connection_details_open)) },
            onClick = { open = false; onOpenConnectionDetails() },
        )
        if (hasRoomWork) {
            HorizontalDivider()
            DropdownMenuItem(
                text = { Text(tr("停止本群全部工作", "Stop all work in this group")) },
                enabled = !roomChatController.stoppingRoom,
                onClick = { open = false; roomChatController.stopRoomWork() },
            )
        }
    }
}

/** 通用溢出菜单（团队页与管理子页）。 */
@Composable
private fun OverflowMenu(onOpenSettings: () -> Unit, onRefresh: () -> Unit, onOpenConnectionDetails: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    IconButton(onClick = { open = true }) {
        Icon(Icons.Filled.MoreVert, contentDescription = tr("更多", "More"))
    }
    DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
        DropdownMenuItem(
            text = { Text(stringResource(R.string.main_open_settings)) },
            onClick = { open = false; onOpenSettings() },
        )
        DropdownMenuItem(
            text = { Text(stringResource(R.string.main_refresh)) },
            onClick = { open = false; onRefresh() },
        )
        DropdownMenuItem(
            text = { Text(stringResource(R.string.connection_details_open)) },
            onClick = { open = false; onOpenConnectionDetails() },
        )
    }
}

/** 顶栏标题载体：文本 + 可选头像条目（聊天页）。 */
private class TopBarTitle(val text: String, val entry: TeamHome.Entry? = null)

/** ShellPage → 顶栏标题 的集中映射（决策 topbar-title-map）。 */
@Composable
private fun shellTopBarTitle(connection: NativeShellConnection, entryMap: Map<String, TeamHome.Entry>): TopBarTitle {
    val raw = connection.stateSnapshot?.raw
    return when (val page = connection.page) {
        ShellPage.Team -> TopBarTitle(stringResource(R.string.app_name))
        is ShellPage.Chat -> entryMap[page.targetId]?.let { TopBarTitle(it.name, it) } ?: TopBarTitle(tr("聊天", "Chat"))
        is ShellPage.AgentChat -> TopBarTitle(
            work.keepwriting.core.DshAgents.agentOf(raw, page.agentId)?.name ?: tr("DSH Agent", "DSH Agent"),
        )
        is ShellPage.Details -> TopBarTitle(tr("详情", "Details"))
        ShellPage.NewBot -> TopBarTitle(tr("新建 Bot", "New Bot"))
        ShellPage.NewRoom -> TopBarTitle(tr("新建群聊", "New group chat"))
        ShellPage.PrivateArchives -> TopBarTitle(tr("已删除的私有 Bot", "Deleted private Bots"))
        is ShellPage.Memory -> TopBarTitle(page.title)
        is ShellPage.MemoryHistory -> TopBarTitle(tr("记忆变更历史", "Memory history"))
        ShellPage.TeamPrefs -> TopBarTitle(tr("团队偏好", "Team preferences"))
        is ShellPage.ApprovalReviews -> {
            val name = when (page.filter) {
                work.keepwriting.core.ApprovalReview.Filter.All -> ""
                is work.keepwriting.core.ApprovalReview.Filter.Bot ->
                    work.keepwriting.core.BotManage.profileOf(raw, page.filter.botId)?.name.orEmpty()
                is work.keepwriting.core.ApprovalReview.Filter.Room ->
                    work.keepwriting.core.WorkFolders.roomName(raw, page.filter.roomId).orEmpty()
            }
            TopBarTitle(if (name.isEmpty()) tr("代审批记录", "Approval reviews") else tr("代审批记录：$name", "Approval reviews: $name"))
        }
        ShellPage.SectionsManage -> TopBarTitle(tr("管理分组", "Manage sections"))
        is ShellPage.AvatarLibrary -> TopBarTitle(tr("头像库", "Avatar library"))
        is ShellPage.FolderPick -> {
            val title = when (val target = page.target) {
                is FolderTarget.Bot -> tr("工作文件夹：", "Working folder: ") + (work.keepwriting.core.BotManage.profileOf(raw, target.id)?.name ?: "")
                is FolderTarget.Room -> tr("群文件夹：", "Group folder: ") + (work.keepwriting.core.WorkFolders.roomName(raw, target.id) ?: "")
                FolderTarget.Team -> tr("团队工作区", "Team workspace")
            }
            TopBarTitle(title)
        }
        is ShellPage.BotBrowser -> TopBarTitle(tr("Bot 浏览器", "Bot browser"))
        ShellPage.Capabilities -> TopBarTitle(tr("能力", "Capabilities"))
        is ShellPage.CapabilityEdit ->
            TopBarTitle(if (page.name == null) tr("添加能力", "Add capability") else tr("编辑能力", "Edit capability"))
        is ShellPage.BotCapabilities -> {
            val name = entryMap[page.botId]?.name ?: work.keepwriting.core.BotManage.profileOf(raw, page.botId)?.name ?: page.botId
            TopBarTitle(tr("能力：", "Capabilities: ") + name)
        }
        ShellPage.Connectors -> TopBarTitle(tr("连接器", "Connectors"))
        is ShellPage.ConnectorDetail ->
            TopBarTitle(work.keepwriting.core.ConnectorSettings.view(raw)?.rows?.firstOrNull { it.id == page.id }?.name ?: tr("连接器", "Connectors"))
        ShellPage.ConnectorAdd -> TopBarTitle(tr("添加其他 MCP 服务器", "Add another MCP server"))
        ShellPage.Mailbox -> TopBarTitle(tr("邮箱", "Mailbox"))
        ShellPage.Im -> TopBarTitle(tr("IM 接入", "IM"))
        is ShellPage.ImAdd -> TopBarTitle(work.keepwriting.core.ImBridges.platformOf(page.platform).name)
        is ShellPage.ImDetail ->
            TopBarTitle(work.keepwriting.core.ImBridges.conn(raw, page.id)?.let { work.keepwriting.core.ImBridges.title(it) } ?: tr("IM 接入", "IM"))
        ShellPage.LocalAgents -> TopBarTitle(tr("本地 Agent", "Local agents"))
        ShellPage.ModelProviders -> TopBarTitle(tr("模型与服务商", "Models & providers"))
        ShellPage.ProviderAdd -> TopBarTitle(tr("新增服务商", "Add a provider"))
        ShellPage.BotModels -> TopBarTitle(tr("批量切换 Bot 模型", "Change several Bots"))
        ShellPage.DeepSeekServices -> TopBarTitle(tr("DeepSeek 服务", "DeepSeek services"))
        is ShellPage.Schedules -> TopBarTitle(tr("定时任务", "Scheduled tasks"))
        is ShellPage.ScheduleCreate -> TopBarTitle(tr("新建定时任务", "New scheduled task"))
        is ShellPage.Usage -> TopBarTitle(tr("用量", "Usage"))
        ShellPage.SettingsOverview -> TopBarTitle(tr("概览", "Overview"))
        ShellPage.Inbox -> TopBarTitle(tr("收件箱", "Inbox"))
        ShellPage.Secrets -> TopBarTitle(tr("密钥", "Secrets"))
        ShellPage.ComputerSettings -> TopBarTitle(tr("电脑操控", "Computer use"))
        ShellPage.McpAccess -> TopBarTitle(tr("MCP 访问", "MCP access"))
        ShellPage.ApiAccess -> TopBarTitle(tr("外部 API", "External API"))
        ShellPage.AboutDsBot -> TopBarTitle(tr("关于 DS Bot", "About DS Bot"))
        ShellPage.DsbotDiagnostics -> TopBarTitle(tr("反馈与诊断", "Feedback & diagnostics"))
        is ShellPage.BotTaskDetail -> TopBarTitle(tr("后台任务", "Background task"))
        is ShellPage.GroupSearch -> TopBarTitle(work.keepwriting.core.GroupSearch.Copy.title)
        is ShellPage.RoomBoard -> TopBarTitle(work.keepwriting.core.RoomBoard.Copy.title)
    }
}
