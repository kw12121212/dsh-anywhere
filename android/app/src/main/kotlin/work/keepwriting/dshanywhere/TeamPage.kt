package work.keepwriting.dshanywhere

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import work.keepwriting.core.AvatarShapes
import work.keepwriting.core.MessageIndex
import work.keepwriting.core.TeamHome
import work.keepwriting.core.TeamPreview
import work.keepwriting.core.TeamSections
import work.keepwriting.dshanywhere.ui.theme.AppColors

/**
 * 团队页（对齐 DS-Bot 现代质感并针对手机窄屏优化）：
 * - 紧凑柔底胶囊搜索栏；
 * - DS-Bot 矢量形象头像（23 种造型 + 19 色）与群聊成员叠放头像；
 * - 手机信息密度优化：首行「名称 + Main/私有徽标 + 右对齐最近时间」，次行「净化后的单行预览 + 待处理计数/未读点」；
 * - Main Bot 以柔和卡片突出展示；保留下拉刷新、右滑已读/左滑置顶（含 key(id, unreadNow) 重建）、长按面板与 FAB 新建菜单。
 */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
fun TeamPage(
    isRefreshing: Boolean = false,
    onRefresh: () -> Unit = {},
    team: TeamHome.Team?,
    onOpenChat: (botId: String?) -> Unit,
    isUnread: (TeamHome.Entry) -> Boolean = { false },
    onNewBot: () -> Unit = {},
    onNewRoom: () -> Unit = {},
    avatarApi: ManageApi? = null,
    onOpenDetails: (String) -> Unit = {},
    onSetPinned: (TeamHome.Entry, Boolean, (String) -> Unit) -> Unit = { _, _, _ -> },
    onMarkRead: (TeamHome.Entry) -> Unit = {},
    listState: LazyListState = rememberLazyListState(),
    query: String = "",
    onQueryChange: (String) -> Unit = {},
    /** 消息搜索命中（offline-search）：连接层按查询词从本地索引归并发布，查询为空时为空。 */
    messageHits: List<MessageIndex.Hit> = emptyList(),
    sections: List<TeamSections.Section> = emptyList(),
    onCreateSection: (name: String, onError: (String) -> Unit) -> Unit = { _, _ -> },
    onToggleSection: (id: String, collapsed: Boolean, onError: (String) -> Unit) -> Unit = { _, _, _ -> },
    onMoveToSection: (entryId: String, sectionId: String?, onError: (String) -> Unit) -> Unit = { _, _, _ -> },
    onManageSections: () -> Unit = {},
    agents: List<work.keepwriting.core.DshAgents.Agent> = emptyList(),
    agentRunning: (String) -> Boolean = { false },
    canAddAgent: Boolean = false,
    onAddAgent: (onError: (String) -> Unit) -> Unit = {},
    onOpenAgent: (String) -> Unit = {},
) {
    var agentError by remember { mutableStateOf<String?>(null) }
    var sectionError by remember { mutableStateOf<String?>(null) }
    var creatingSection by remember { mutableStateOf(false) }
    var entryMenu by remember { mutableStateOf<TeamHome.Entry?>(null) }
    var movingEntry by remember { mutableStateOf<TeamHome.Entry?>(null) }
    var fabOpen by remember { mutableStateOf(false) }
    val colors = AppColors()

    // 预构建全队 Bot 形象表，供群聊行渲染成员叠放头像
    val botLookById = remember(team) {
        team?.sections.orEmpty()
            .flatMap { it.entries }
            .filter { it.kind == TeamHome.Entry.Kind.BOT }
            .associate { it.id to (it.look ?: AvatarShapes.lookOf(it.id, null, it.color)) }
    }

    Box(modifier = Modifier.fillMaxSize()) {
        Column(modifier = Modifier.fillMaxSize()) {
            // DS-Bot 柔底胶囊搜索栏（手机端紧凑高度，给列表留足首屏空间）
            TeamSearchPill(
                query = query,
                onQueryChange = onQueryChange,
                placeholder = stringResource(R.string.team_search_hint),
            )
            if (team != null) {
                agentError?.let {
                    Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 16.dp, vertical = 2.dp))
                }
                ErrorLine(sectionError) { sectionError = null }
                for (a in agents) {
                    val running = agentRunning(a.id)
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onOpenAgent(a.id) }
                            .padding(horizontal = 16.dp, vertical = 10.dp),
                    ) {
                        Surface(
                            color = colors.subtleFill,
                            shape = CircleShape,
                            border = BorderStroke(1.dp, colors.hairline),
                            modifier = Modifier.size(42.dp),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                AgentGlyphIcon(MaterialTheme.colorScheme.primary)
                            }
                        }
                        Spacer(Modifier.width(12.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(a.name, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(
                                if (running) tr("工作中", "Working") else tr("DSH Agent · ${a.sessions.size} 个会话", "DSH Agent · ${a.sessions.size} sessions"),
                                style = MaterialTheme.typography.bodySmall,
                                color = if (running) colors.workingDot else colors.inkMuted,
                            )
                        }
                    }
                }
            }
            androidx.compose.material3.pulltorefresh.PullToRefreshBox(
                isRefreshing = isRefreshing,
                onRefresh = onRefresh,
                modifier = Modifier.fillMaxSize(),
            ) {
                // 刷新指示只用 PullToRefreshBox 自带的一个（fix-double-refresh-spinner）：内容区不再手画转圈
                when {
                    team == null -> work.keepwriting.dshanywhere.ui.components.ListSkeleton()
                    team.isEmpty && sections.isEmpty() -> EmptyTeamGuide()
                    else -> TeamList(
                        team = TeamHome.search(team, query),
                        botLookById = botLookById,
                        searching = query.isNotBlank(),
                        messageHits = messageHits,
                        onOpenChat = onOpenChat,
                        onOpenAgent = onOpenAgent,
                        isUnread = isUnread,
                        onToggleSection = { id, collapsed -> sectionError = null; onToggleSection(id, collapsed) { sectionError = it } },
                        onManageSections = onManageSections,
                        onLongPressEntry = { e -> entryMenu = e },
                        avatarApi = avatarApi,
                        listState = listState,
                        onMarkRead = onMarkRead,
                        onSetPinned = onSetPinned,
                        onError = { sectionError = it },
                    )
                }
            }
        }
        if (fabOpen) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(MaterialTheme.colorScheme.scrim.copy(alpha = 0.32f))
                    .clickable(onClick = { fabOpen = false }),
            )
            Column(
                horizontalAlignment = Alignment.End,
                verticalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(end = 20.dp, bottom = 92.dp),
            ) {
                if (canAddAgent) {
                    FabMenuItem(label = tr("＋ DSH Agent", "+ DSH Agent"), icon = { tint -> AgentGlyphIcon(tint) }) { fabOpen = false; agentError = null; onAddAgent { agentError = it } }
                }
                FabMenuItem(label = tr("＋ 新建分组", "+ New section"), icon = { tint -> DocIcon(tint, desc = null) }) { fabOpen = false; sectionError = null; creatingSection = true }
                FabMenuItem(label = tr("＋ 新建群聊", "+ New group"), icon = { tint -> GalleryIcon(tint, desc = null) }) { fabOpen = false; onNewRoom() }
                FabMenuItem(label = tr("＋ 新建 Bot", "+ New Bot"), icon = { tint -> NewPartIcon(tint, desc = null) }) { fabOpen = false; onNewBot() }
            }
        }
        if (team != null) {
            FloatingActionButton(
                onClick = { fabOpen = !fabOpen },
                containerColor = MaterialTheme.colorScheme.primary,
                contentColor = MaterialTheme.colorScheme.onPrimary,
                shape = CircleShape,
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .padding(end = 18.dp, bottom = 20.dp),
            ) {
                Icon(if (fabOpen) Icons.Filled.Close else Icons.Filled.Add, contentDescription = tr("新建", "Create"))
            }
        }
    }
    if (creatingSection) {
        SectionNameDialog(
            title = tr("新建分组", "New section"),
            initial = "",
            sections = sections,
            selfId = null,
            allowEmpty = true,
            onConfirm = { name -> onCreateSection(name) { sectionError = it } },
            onDismiss = { creatingSection = false },
        )
    }
    entryMenu?.let { e ->
        androidx.compose.material3.ModalBottomSheet(onDismissRequest = { entryMenu = null }) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier.padding(horizontal = 24.dp, vertical = 6.dp),
            ) {
                EntryAvatar(e, botLookById, avatarApi, size = 32.dp)
                Text(e.name, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (!e.isMain) {
                SheetActionRow(icon = { tint -> PinIcon(tint, desc = null) }, label = if (e.pinned) tr("取消置顶", "Unpin") else tr("置顶", "Pin")) {
                    entryMenu = null; onSetPinned(e, !e.pinned) { sectionError = it }
                }
            }
            SheetActionRow(icon = { tint -> Icon(Icons.Filled.Check, contentDescription = null, tint = tint) }, label = tr("标记已读", "Mark as read")) {
                entryMenu = null; onMarkRead(e)
            }
            SheetActionRow(icon = { tint -> DocIcon(tint, desc = null) }, label = tr("移到分组", "Move to section")) {
                entryMenu = null; movingEntry = e
            }
            SheetActionRow(icon = { tint -> Icon(Icons.Filled.Info, contentDescription = null, tint = tint) }, label = tr("详情", "Details")) {
                entryMenu = null; onOpenDetails(e.id)
            }
            TextButton(onClick = { entryMenu = null }, modifier = Modifier.fillMaxWidth().padding(bottom = 18.dp)) { Text(tr("关闭", "Close")) }
        }
    }
    movingEntry?.let { e ->
        MoveToSectionDialog(
            entry = e,
            sections = sections,
            onPick = { secId -> onMoveToSection(e.id, secId) { sectionError = it } },
            onDismiss = { movingEntry = null },
        )
    }
}

@Composable
private fun TeamSearchPill(
    query: String,
    onQueryChange: (String) -> Unit,
    placeholder: String,
) {
    val colors = AppColors()
    Surface(
        color = colors.subtleFill,
        shape = RoundedCornerShape(9999.dp),
        border = BorderStroke(1.dp, colors.hairline),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 8.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 14.dp, end = if (query.isNotEmpty()) 2.dp else 14.dp)
                .height(42.dp),
        ) {
            Icon(
                Icons.Filled.Search,
                contentDescription = null,
                tint = colors.inkMuted,
                modifier = Modifier.size(18.dp),
            )
            Spacer(Modifier.width(8.dp))
            Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                if (query.isEmpty()) {
                    Text(
                        placeholder,
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.inkMuted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                BasicTextField(
                    value = query,
                    onValueChange = onQueryChange,
                    singleLine = true,
                    textStyle = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurface),
                    cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            if (query.isNotEmpty()) {
                IconButton(onClick = { onQueryChange("") }) {
                    Icon(
                        Icons.Filled.Close,
                        contentDescription = tr("清除搜索", "Clear search"),
                        tint = colors.inkMuted,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun TeamList(
    team: TeamHome.Team,
    botLookById: Map<String, AvatarShapes.Look>,
    searching: Boolean,
    messageHits: List<MessageIndex.Hit> = emptyList(),
    onOpenChat: (String?) -> Unit,
    isUnread: (TeamHome.Entry) -> Boolean,
    onOpenAgent: (String) -> Unit = {},
    onToggleSection: (String, Boolean) -> Unit,
    onManageSections: () -> Unit,
    onLongPressEntry: (TeamHome.Entry) -> Unit,
    avatarApi: ManageApi? = null,
    listState: LazyListState = rememberLazyListState(),
    onMarkRead: (TeamHome.Entry) -> Unit = {},
    onSetPinned: (TeamHome.Entry, Boolean, (String) -> Unit) -> Unit = { _, _, _ -> },
    onError: (String) -> Unit = {},
) {
    val sections = team.sections
    val colors = AppColors()
    // 「搜索为空」只在连消息命中也没有时才显示（offline-search）
    if (searching && sections.all { it.entries.isEmpty() } && messageHits.isEmpty()) {
        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            work.keepwriting.dshanywhere.ui.components.StatusPanel(
                title = stringResource(R.string.team_search_empty),
                icon = { Icon(Icons.Filled.Search, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant) },
            )
        }
        return
    }
    LazyColumn(
        state = listState,
        contentPadding = PaddingValues(bottom = 88.dp),
        modifier = Modifier.fillMaxSize(),
    ) {
        sections.forEach { sec ->
            if ((sec.id == null || searching) && sec.entries.isEmpty()) return@forEach
            item(key = "sec:${sec.id ?: "_ungrouped"}") {
                val id = sec.id
                if (id != null) {
                    val collapsed = sec.collapsed && !searching
                    val mark = if (collapsed) "▸" else "▾"
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .combinedClickable(
                                onClick = { onToggleSection(id, !sec.collapsed) },
                                onLongClick = onManageSections,
                            )
                            .padding(horizontal = 16.dp, vertical = 8.dp),
                    ) {
                        Text(
                            tr("$mark ${sec.name}（${sec.entries.size}）", "$mark ${sec.name} (${sec.entries.size})"),
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = colors.inkMuted,
                        )
                    }
                } else {
                    Text(
                        sec.name,
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = colors.inkMuted,
                        modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 4.dp),
                    )
                }
            }
            if (sec.id == null || !sec.collapsed || searching) {
                items(sec.entries, key = { it.id }) { e ->
                    val unreadNow = isUnread(e)
                    // 保留 key(e.id, unreadNow) 重建 SwipeToDismissBox，防止 m3 1.4 锚点方向失效（m3-swipe-enable-dynamic-rebuild）
                    key(e.id, unreadNow) {
                        val dismissState = androidx.compose.material3.rememberSwipeToDismissBoxState(
                            confirmValueChange = { v ->
                                when (v) {
                                    androidx.compose.material3.SwipeToDismissBoxValue.StartToEnd -> if (unreadNow) onMarkRead(e)
                                    androidx.compose.material3.SwipeToDismissBoxValue.EndToStart -> onSetPinned(e, !e.pinned) { onError(it) }
                                    else -> {}
                                }
                                false
                            },
                        )
                        androidx.compose.material3.SwipeToDismissBox(
                            state = dismissState,
                            enableDismissFromStartToEnd = unreadNow,
                            enableDismissFromEndToStart = !e.isMain,
                            backgroundContent = {
                                val dir = dismissState.dismissDirection
                                val (bg, label) = when (dir) {
                                    androidx.compose.material3.SwipeToDismissBoxValue.StartToEnd -> MaterialTheme.colorScheme.primaryContainer to tr("标记已读", "Mark as read")
                                    androidx.compose.material3.SwipeToDismissBoxValue.EndToStart -> MaterialTheme.colorScheme.secondaryContainer to (if (e.pinned) tr("取消置顶", "Unpin") else tr("置顶", "Pin"))
                                    else -> Color.Transparent to ""
                                }
                                Box(
                                    modifier = Modifier.fillMaxSize().background(bg, RoundedCornerShape(14.dp)).padding(horizontal = 20.dp),
                                    contentAlignment = if (dir == androidx.compose.material3.SwipeToDismissBoxValue.EndToStart) Alignment.CenterEnd else Alignment.CenterStart,
                                ) {
                                    Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                            },
                        ) {
                            TeamEntryRow(
                                e = e,
                                botLookById = botLookById,
                                unread = unreadNow,
                                onClick = { onOpenChat(e.id) },
                                onLongClick = { onLongPressEntry(e) },
                                avatarApi = avatarApi,
                            )
                        }
                    }
                }
            }
        }
        // 消息搜索命中（offline-search）：在原有的名称 / 角色 / 摘要结果之后追加「消息」一组
        if (searching && messageHits.isNotEmpty()) {
            item(key = "sec:messages") {
                Text(
                    tr("消息（${messageHits.size}）", "Messages (${messageHits.size})"),
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = colors.inkMuted,
                    modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 4.dp),
                )
            }
            items(messageHits.size, key = { "msg:$it" }) { index ->
                val hit = messageHits[index]
                Column(modifier = Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.background)) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { if (hit.agent) onOpenAgent(hit.targetId) else onOpenChat(hit.targetId) }
                            .padding(horizontal = 16.dp, vertical = 11.dp),
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                hit.chatName,
                                style = MaterialTheme.typography.bodyLarge,
                                fontWeight = FontWeight.Medium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Spacer(Modifier.height(2.dp))
                            Text(
                                hit.snippet,
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    HorizontalDivider(
                        thickness = 0.5.dp,
                        color = colors.hairline,
                        modifier = Modifier.padding(start = 16.dp, end = 16.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun EntryAvatar(
    e: TeamHome.Entry,
    botLookById: Map<String, AvatarShapes.Look>,
    avatarApi: ManageApi?,
    size: androidx.compose.ui.unit.Dp,
) {
    if (e.kind == TeamHome.Entry.Kind.ROOM) {
        val memberLooks = e.members.mapNotNull { id -> botLookById[id]?.let { id to it } }
        RoomAvatar(
            memberLooks = memberLooks,
            name = e.name,
            photo = e.avatar,
            photoRef = e.avatarRef,
            roomId = e.id,
            api = avatarApi,
            size = size,
        )
    } else {
        BotAvatar(
            look = e.look ?: AvatarShapes.lookOf(e.id, null, e.color),
            photo = e.avatar,
            photoRef = e.avatarRef,
            botId = e.id,
            api = avatarApi,
            size = size,
        )
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun TeamEntryRow(
    e: TeamHome.Entry,
    botLookById: Map<String, AvatarShapes.Look>,
    unread: Boolean,
    onClick: () -> Unit,
    onLongClick: (() -> Unit)? = null,
    avatarApi: ManageApi? = null,
) {
    val colors = AppColors()
    val clickMod = if (onLongClick != null) {
        Modifier.combinedClickable(onClick = onClick, onLongClick = onLongClick)
    } else {
        Modifier.clickable(onClick = onClick)
    }
    val rowBody: @Composable () -> Unit = {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .then(clickMod)
                .padding(horizontal = if (e.isMain) 12.dp else 16.dp, vertical = 11.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(contentAlignment = Alignment.BottomEnd) {
                EntryAvatar(e, botLookById, avatarApi, size = 44.dp)
                // 工作状态指示（满足 a11y-touch-desc-shape）：工作中=绿色实心圆+同心描边环，空闲=轻巧空心圆环，略向外移不遮角色眼睛
                val dotColor = if (e.working) colors.workingDot else colors.inkMuted.copy(alpha = 0.28f)
                val bgRing = if (e.isMain) MaterialTheme.colorScheme.surfaceContainer else MaterialTheme.colorScheme.background
                val dotDesc = if (e.working) tr("工作中", "Working") else tr("空闲", "Idle")
                Canvas(
                    modifier = Modifier
                        .offset(x = 2.dp, y = 2.dp)
                        .size(11.dp)
                        .semantics { contentDescription = dotDesc },
                ) {
                    val stroke = 1.4.dp.toPx()
                    drawCircle(bgRing, radius = size.minDimension / 2f)
                    drawCircle(dotColor, radius = size.minDimension / 2f - stroke / 2f, style = Stroke(width = stroke))
                    if (e.working) drawCircle(dotColor, radius = size.minDimension / 2f - 2.4.dp.toPx())
                }
            }
            Spacer(Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f)) {
                // 首行：名称 + 轻徽标 + 右对齐时间戳（手机窄屏不与预览抢宽度）
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.weight(1f),
                    ) {
                        Text(
                            e.name,
                            style = MaterialTheme.typography.bodyLarge,
                            fontWeight = if (unread || e.isMain) FontWeight.SemiBold else FontWeight.Medium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        if (e.isMain) TagPill(stringResource(R.string.team_tag_main), MaterialTheme.colorScheme.primary)
                        if (e.isPrivate) TagPill(stringResource(R.string.team_tag_private), colors.inkMuted)
                        if (e.pinned && !e.isMain) {
                            Spacer(Modifier.width(5.dp))
                            PinIcon(colors.inkMuted, modifier = Modifier.size(12.dp), desc = tr("已置顶", "Pinned"))
                        }
                    }
                    e.lastAt?.let { at ->
                        Spacer(Modifier.width(8.dp))
                        Text(
                            teamLastAtText(at),
                            style = MaterialTheme.typography.labelSmall,
                            color = if (unread) MaterialTheme.colorScheme.primary else colors.inkMuted,
                        )
                    }
                }
                val previewText = remember(e.preview?.text, e.kind, e.members.size) {
                    TeamPreview.displayText(e.preview?.text).orEmpty().ifEmpty {
                        if (e.kind == TeamHome.Entry.Kind.ROOM && e.members.isNotEmpty()) {
                            tr("${e.members.size} 位成员", "${e.members.size} members")
                        } else {
                            ""
                        }
                    }
                }
                val hasSubRow = previewText.isNotEmpty() || e.pendingKinds.isNotEmpty() || unread
                if (hasSubRow) {
                    Spacer(Modifier.height(2.dp))
                    // 次行：净化后的单行预览 + 右侧待处理计数徽标 / 未读圆点
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            previewText,
                            style = MaterialTheme.typography.bodySmall,
                            color = if (e.preview?.waiting == true) colors.pendingDot else colors.inkMuted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        if (e.pendingKinds.isNotEmpty()) {
                            Spacer(Modifier.width(8.dp))
                            Surface(color = MaterialTheme.colorScheme.error, shape = RoundedCornerShape(9999.dp)) {
                                Text(
                                    "${e.pendingKinds.size}",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onError,
                                    modifier = Modifier
                                        .padding(horizontal = 6.dp, vertical = 1.dp)
                                        .semantics {
                                            contentDescription = tr("${e.pendingKinds.size} 项待处理", "${e.pendingKinds.size} pending")
                                        },
                                )
                            }
                        } else if (unread) {
                            Spacer(Modifier.width(8.dp))
                            Surface(
                                color = MaterialTheme.colorScheme.primary,
                                shape = CircleShape,
                                modifier = Modifier.size(9.dp).semantics { contentDescription = tr("未读", "Unread") },
                            ) {}
                        }
                    }
                }
            }
        }
    }

    if (e.isMain) {
        Surface(
            color = MaterialTheme.colorScheme.surfaceContainer,
            shape = RoundedCornerShape(16.dp),
            border = BorderStroke(1.dp, colors.cardBorder),
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 4.dp),
        ) {
            rowBody()
        }
    } else {
        Column(modifier = Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.background)) {
            rowBody()
            HorizontalDivider(
                thickness = 0.5.dp,
                color = colors.hairline,
                modifier = Modifier.padding(start = 72.dp, end = 16.dp),
            )
        }
    }
}

@Composable
private fun TagPill(text: String, color: Color) {
    Spacer(Modifier.width(6.dp))
    Surface(
        color = color.copy(alpha = 0.12f),
        shape = RoundedCornerShape(9999.dp),
    ) {
        Text(
            text,
            style = MaterialTheme.typography.labelSmall,
            color = color,
            modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
        )
    }
}

@Composable
private fun EmptyTeamGuide() {
    work.keepwriting.dshanywhere.ui.components.StatusPanel(
        modifier = Modifier.fillMaxSize(),
        title = stringResource(R.string.team_empty_title),
        body = listOf(stringResource(R.string.team_empty_hint)),
    )
}

@Composable
private fun PinIcon(tint: Color, modifier: Modifier = Modifier, desc: String? = tr("置顶", "Pin")) {
    Canvas(modifier = modifier.size(18.dp).semantics { desc?.let { contentDescription = it } }) {
        val stroke = 1.6.dp.toPx()
        drawCircle(tint, radius = size.minDimension * 0.25f, center = Offset(size.width / 2f, size.height * 0.28f), style = Stroke(width = stroke))
        drawLine(tint, Offset(size.width / 2f, size.height * 0.53f), Offset(size.width / 2f, size.height - 1.5.dp.toPx()), strokeWidth = stroke)
        drawLine(tint, Offset(size.width * 0.18f, size.height * 0.62f), Offset(size.width * 0.82f, size.height * 0.62f), strokeWidth = stroke)
    }
}

@Composable
private fun AgentGlyphIcon(tint: Color, modifier: Modifier = Modifier) {
    Canvas(
        modifier = modifier.size(width = 20.dp, height = 18.dp).semantics { contentDescription = tr("DSH Agent", "DSH Agent") },
    ) {
        val stroke = 1.8.dp.toPx()
        drawRoundRect(color = tint, cornerRadius = CornerRadius(4.dp.toPx()), style = Stroke(width = stroke))
        drawLine(tint, Offset(3.5.dp.toPx(), 5.5.dp.toPx()), Offset(7.dp.toPx(), size.height / 2f), strokeWidth = stroke)
        drawLine(tint, Offset(7.dp.toPx(), size.height / 2f), Offset(3.5.dp.toPx(), size.height - 5.5.dp.toPx()), strokeWidth = stroke)
        drawLine(tint, Offset(9.5.dp.toPx(), size.height - 3.5.dp.toPx()), Offset(size.width - 3.5.dp.toPx(), size.height - 3.5.dp.toPx()), strokeWidth = stroke)
    }
}

@Composable
private fun FabMenuItem(label: String, icon: @Composable (Color) -> Unit, onClick: () -> Unit) {
    val colors = AppColors()
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        modifier = Modifier.clickable(onClick = onClick),
    ) {
        Surface(
            color = MaterialTheme.colorScheme.surfaceContainer,
            shape = RoundedCornerShape(9999.dp),
            border = BorderStroke(1.dp, colors.cardBorder),
            shadowElevation = 2.dp,
        ) {
            Text(
                label,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
            )
        }
        SmallFloatingActionButton(
            onClick = onClick,
            shape = CircleShape,
            modifier = Modifier.minimumInteractiveComponentSize(),
        ) {
            icon(MaterialTheme.colorScheme.onSecondaryContainer)
        }
    }
}

@Composable
private fun SheetActionRow(icon: @Composable (Color) -> Unit, label: String, onClick: () -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 24.dp, vertical = 14.dp),
    ) {
        icon(MaterialTheme.colorScheme.onSurface)
        Spacer(Modifier.width(18.dp))
        Text(label, style = MaterialTheme.typography.bodyLarge)
    }
}

private val teamTimeTodayFmt = java.time.format.DateTimeFormatter.ofPattern("HH:mm")
private val teamTimeDateZhFmt = java.time.format.DateTimeFormatter.ofPattern("M月d日", java.util.Locale.CHINESE)
private val teamTimeDateEnFmt = java.time.format.DateTimeFormatter.ofPattern("MMM d", java.util.Locale.ENGLISH)

/** 团队行最近活动时间（android-team-home）：今天 HH:mm，更早 M月d日（en: MMM d）。 */
internal fun teamLastAtText(at: Long): String {
    val zone = java.time.ZoneId.systemDefault()
    val t = java.time.Instant.ofEpochMilli(at).atZone(zone)
    return if (t.toLocalDate() == java.time.LocalDate.now(zone)) {
        teamTimeTodayFmt.format(t)
    } else {
        (if (tr("M月d日", "MMM d") == "MMM d") teamTimeDateEnFmt else teamTimeDateZhFmt).format(t)
    }
}
