package work.keepwriting.dshanywhere

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ScrollableTabRow
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import work.keepwriting.core.Json
import work.keepwriting.core.FriendshipState
import work.keepwriting.core.TeamHome

enum class PixelBoardTab {
    BOARD,
    TODOS,
    GOAL,
    MEMBERS
}

/**
 * 房间对象面板（对齐 Electron RoomObjectsPanel.tsx）：
 * - 顶部 4 个可聚焦页签（白板任务看板 / 便签墙群待办 / 目标条群目标与进度 / 成员名牌列表）作为读屏等价入口
 * - 看板写操作直接复用既有 RoomBoardPage（底层走 core RoomBoard.Requests + ManageApi.action，在途去重、不重试）
 * - 群目标取 room.goal、群公告取 room.notice、群进度仅在打开 GOAL 页签时调 room-progress 拉取
 */
@Composable
fun PixelRoomBoardPanel(
    connection: NativeShellConnection,
    roomId: String,
    members: List<TeamHome.Entry>,
    selectedTab: PixelBoardTab,
    onSelectTab: (PixelBoardTab) -> Unit,
    onOpenBot: (String) -> Unit,
    /** 好感度（android-pixel-farm-growth t5）：成员页签每张名片显示心数与两行说明；null（账本不可用）时只画空心、不显示两行。 */
    friendshipOf: (String) -> FriendshipState? = { null },
) {
    val rawState = connection.stateSnapshot?.raw
    val roomObj = remember(rawState, roomId) {
        (rawState?.members?.get("rooms") as? Json.Value.Array)?.items
            ?.firstOrNull { ((it as? Json.Value.Object)?.members?.get("id") as? Json.Value.StringValue)?.value == roomId }
            as? Json.Value.Object
    }
    var progressText by remember(roomId) { mutableStateOf<String?>(null) }
    var progressLoading by remember(roomId) { mutableStateOf(false) }

    // 仅在打开 GOAL 页签时按需调 room-progress 拉取群进度
    LaunchedEffect(roomId, selectedTab) {
        if (selectedTab == PixelBoardTab.GOAL && progressText == null && !progressLoading) {
            progressLoading = true
            connection.manageApi.action(
                "$roomId:room-progress",
                "room-progress",
                """{"roomId":"$roomId"}""",
                {
                    progressLoading = false
                    progressText = tr("已拉取最新群进度", "Latest group progress loaded")
                },
                {
                    progressLoading = false
                    progressText = tr("暂无群进度数据", "No group progress available")
                }
            )
        }
    }

    PixelMonospaceTheme {
        Column(modifier = Modifier.fillMaxSize()) {
            val tabs = listOf(
                PixelBoardTab.BOARD to tr("白板看板", "Board"),
                PixelBoardTab.TODOS to tr("便签待办", "Todos"),
                PixelBoardTab.GOAL to tr("目标公告", "Goal"),
                PixelBoardTab.MEMBERS to tr("成员(${members.size})", "Members(${members.size})")
            )
            ScrollableTabRow(selectedTabIndex = tabs.indexOfFirst { it.first == selectedTab }.coerceAtLeast(0)) {
                tabs.forEach { (tab, label) ->
                    Tab(
                        selected = selectedTab == tab,
                        onClick = { onSelectTab(tab) },
                        modifier = Modifier
                            .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                            .semantics { contentDescription = label },
                        text = { Text(label, maxLines = 1) }
                    )
                }
            }

            when (selectedTab) {
                PixelBoardTab.BOARD, PixelBoardTab.TODOS -> {
                    // 复用既有 RoomBoardPage（支持待办勾选/删除/清除已完成、任务写备注、取消任务，在途去重不重试）
                    RoomBoardPage(
                        roomId = roomId,
                        state = rawState,
                        api = connection.manageApi
                    )
                }
                PixelBoardTab.GOAL -> {
                    val goalObj = roomObj?.members?.get("goal") as? Json.Value.Object
                    val goalTitle = (goalObj?.members?.get("title") as? Json.Value.StringValue)?.value
                        ?: (goalObj?.members?.get("objective") as? Json.Value.StringValue)?.value
                    val goalStatus = (goalObj?.members?.get("status") as? Json.Value.StringValue)?.value
                    val notice = (roomObj?.members?.get("notice") as? Json.Value.StringValue)?.value
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .verticalScroll(rememberScrollState())
                            .padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        PixelCard(
                            modifier = Modifier.fillMaxWidth(),
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)
                        ) {
                            Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text(tr("群目标与阶段", "Group Goal & Stages"), style = MaterialTheme.typography.titleSmall)
                                Text(
                                    text = goalTitle ?: tr("当前群未设置目标", "No group goal set"),
                                    style = MaterialTheme.typography.bodyMedium
                                )
                                if (!goalStatus.isNullOrBlank()) {
                                    Text(
                                        text = tr("状态：$goalStatus", "Status: $goalStatus"),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                            }
                        }
                        PixelCard(
                            modifier = Modifier.fillMaxWidth(),
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)
                        ) {
                            Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text(tr("群公告", "Group Notice"), style = MaterialTheme.typography.titleSmall)
                                Text(
                                    text = notice?.takeIf { it.isNotBlank() } ?: tr("暂无群公告", "No group notice"),
                                    style = MaterialTheme.typography.bodyMedium
                                )
                            }
                        }
                        PixelCard(
                            modifier = Modifier.fillMaxWidth(),
                            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)
                        ) {
                            Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                Text(tr("群进度（按需拉取）", "Group Progress (On-Demand)"), style = MaterialTheme.typography.titleSmall)
                                Text(
                                    text = when {
                                        progressLoading -> tr("正在拉取群进度…", "Loading group progress…")
                                        else -> progressText ?: tr("等待拉取", "Pending")
                                    },
                                    style = MaterialTheme.typography.bodyMedium
                                )
                            }
                        }
                    }
                }
                PixelBoardTab.MEMBERS -> {
                    LazyColumn(
                        modifier = Modifier.fillMaxSize().padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        items(members, key = { it.id }) { m ->
                            PixelCard(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .defaultMinSize(minHeight = 48.dp)
                                    .clickable { onOpenBot(m.id) }
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                                ) {
                                    StatusShapeDot(working = m.working, hasPending = m.pendingKinds.isNotEmpty())
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(m.name, style = MaterialTheme.typography.bodyMedium)
                                        Text(
                                            text = m.role ?: if (m.working) tr("工作中", "Working") else tr("空闲", "Idle"),
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant
                                        )
                                        // 好感度（android-pixel-farm-growth t5）：只读账本、随重算更新；Agent 不展示（调用方只对 Bot 条目传入）
                                        // 返工 B3b：只有 Bot 且账本可用（friendship 非空）才显示心数；Agent 与无账本时不画空心、不显示 0/10
                                        val friendship = if (m.kind == TeamHome.Entry.Kind.BOT) friendshipOf(m.id) else null
                                        if (friendship != null) {
                                            FriendshipHearts(state = friendship)
                                            FriendshipLines(state = friendship)
                                        }
                                    }
                                    TextButton(
                                        onClick = { onOpenBot(m.id) },
                                        modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                                    ) {
                                        Text(tr("私聊", "Chat"))
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
