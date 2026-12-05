package work.keepwriting.dshanywhere

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.List
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import work.keepwriting.core.DsbotConnection
import work.keepwriting.core.TeamHome
import work.keepwriting.dshanywhere.ui.theme.AppColors

/**
 * 外壳统一顶栏（android-shell-scaffold）：Scaffold 的 topBar 槽。标题按 ShellPage 集中映射
 * （决策 topbar-title-map：聊天页取 Bot/群名+头像，带参页用参数，无参页用本地化页名表——
 * 文案与各子页原页头逐字一致，中英文跟随 tr）；非根页显示返回箭头；actions 为带文字的连接
 * 状态胶囊与溢出菜单（设置、刷新）。子页自绘页头随之退役（见各页面清理）。
 */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
internal fun ShellTopBar(connection: NativeShellConnection, onOpenSettings: () -> Unit) {
    TopAppBar(
        title = {
            val t = shellTopBarTitle(connection)
            Row(verticalAlignment = Alignment.CenterVertically) {
                t.entry?.let { entry -> TopBarEntryAvatar(entry, connection); Spacer(Modifier.width(10.dp)) }
                Text(t.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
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
            // 团队根页高频入口（android-team-home）：需要你处理（徽标）与概览；其余入口经概览页
            if (connection.navigator.atRoot) {
                if (work.keepwriting.core.TeamInbox.has(connection.stateSnapshot?.raw)) {
                    Box {
                        IconButton(onClick = { connection.openInbox() }) {
                            Icon(Icons.Filled.Notifications, contentDescription = tr("需要你处理", "Needs you"))
                        }
                        work.keepwriting.core.TeamInbox.badgeText(work.keepwriting.core.TeamInbox.countOf(connection.stateSnapshot?.raw))?.let { badge ->
                            androidx.compose.material3.Surface(
                                color = MaterialTheme.colorScheme.error,
                                shape = CircleShape,
                                modifier = Modifier.align(Alignment.TopEnd).padding(top = 6.dp, end = 6.dp),
                            ) {
                                Text(badge, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onError, modifier = Modifier.padding(horizontal = 4.dp, vertical = 1.dp))
                            }
                        }
                    }
                }
                IconButton(onClick = { connection.openSettingsOverview() }) {
                    Icon(Icons.Filled.List, contentDescription = tr("概览", "Overview"))
                }
            }
            StatusPill(connection.status)
            OverflowMenu(onOpenSettings = onOpenSettings, onRefresh = { connection.retry() })
        },
    )
}

/** 顶栏头像（聊天页）：Bot 用团队色圆底，群叠加头像图（与团队列表同源）。 */
@Composable
private fun TopBarEntryAvatar(entry: TeamHome.Entry, connection: NativeShellConnection) {
    Box {
        androidx.compose.material3.Surface(
            color = AppColors().bot(entry.color),
            shape = CircleShape,
            modifier = Modifier.size(30.dp),
        ) {}
        if (entry.kind == TeamHome.Entry.Kind.ROOM) {
            rememberAvatarImage(entry.avatar, entry.avatarRef, roomId = entry.id, api = connection.manageApi)?.let { bmp ->
                androidx.compose.foundation.Image(
                    bmp,
                    contentDescription = null,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.size(30.dp).clip(CircleShape),
                )
            }
        }
    }
}

/** 带文字的连接状态胶囊（android-shell-scaffold）：在线/连接中/离线三态，语义色沿用共享令牌。 */
@Composable
private fun StatusPill(status: DsbotConnection.Status) {
    val semantic = AppColors().semantic
    val (color, label) = when (status) {
        DsbotConnection.Status.ONLINE -> semantic.success to stringResource(R.string.status_online)
        DsbotConnection.Status.CONNECTING, DsbotConnection.Status.RECONNECTING ->
            semantic.warning to stringResource(R.string.main_connecting)
        else -> MaterialTheme.colorScheme.error to stringResource(R.string.status_offline)
    }
    androidx.compose.material3.Surface(
        color = MaterialTheme.colorScheme.surfaceVariant,
        shape = RoundedCornerShape(9999.dp),
        modifier = Modifier.padding(end = 4.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
        ) {
            Box(modifier = Modifier.size(8.dp).background(color, CircleShape))
            Spacer(Modifier.width(6.dp))
            Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/** 溢出菜单（android-shell-scaffold）：原先平铺在顶行的「设置 / 刷新」收进此处。 */
@Composable
private fun OverflowMenu(onOpenSettings: () -> Unit, onRefresh: () -> Unit) {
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
    }
}

/** 顶栏标题载体：文本 + 可选头像条目（聊天页）。 */
private class TopBarTitle(val text: String, val entry: TeamHome.Entry? = null)

/** ShellPage → 顶栏标题 的集中映射（决策 topbar-title-map）。 */
@Composable
private fun shellTopBarTitle(connection: NativeShellConnection): TopBarTitle {
    val raw = connection.stateSnapshot?.raw
    val entryOf: (String) -> TeamHome.Entry? = { id ->
        connection.team?.sections.orEmpty().flatMap { it.entries }.firstOrNull { it.id == id }
    }
    return when (val page = connection.page) {
        ShellPage.Team -> TopBarTitle(stringResource(R.string.app_name))
        is ShellPage.Chat -> entryOf(page.targetId)?.let { TopBarTitle(it.name, it) } ?: TopBarTitle(tr("聊天", "Chat"))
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
            val name = entryOf(page.botId)?.name ?: work.keepwriting.core.BotManage.profileOf(raw, page.botId)?.name ?: page.botId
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
