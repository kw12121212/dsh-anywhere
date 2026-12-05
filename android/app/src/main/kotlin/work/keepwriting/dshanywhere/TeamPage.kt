package work.keepwriting.dshanywhere

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.material3.SmallFloatingActionButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Add
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.draw.clip
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.ui.graphics.Color
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import work.keepwriting.core.TeamHome
import work.keepwriting.core.TeamSections

/**
 * 团队页（dsbot-team-home）：分组列表（字段存在时显示、缺失降级）、搜索、空团队首次
 * 创建引导。待办（审批/提问/卡片）直接在对应对话行的标签位提示；DS-Bot 0.4.3 远端
 * （state 含 live.inbox）在顶部操作行提供「需要你处理」统一收件箱入口与计数角标，
 * 0.3.10 与 0.3.6 隐藏。数据来自 NativeShellConnection 的 team 缓存，本页无网络逻辑。
 */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
fun TeamPage(
    isRefreshing: Boolean = false,
    onRefresh: () -> Unit = {},
    team: TeamHome.Team?,
    onOpenChat: (botId: String?) -> Unit,
    /** 本机计算的未读（dsbot-read-state）；组合期间调用以订阅已读状态。 */
    isUnread: (TeamHome.Entry) -> Boolean = { false },
    /** 新建 Bot（dsbot-bot-manage）。 */
    onNewBot: () -> Unit = {},
    /** 新建群聊（dsbot-group-manage）。 */
    onNewRoom: () -> Unit = {},
    /** 头像引用解析（dsbot043-presets-room-avatar）：0.4.3 imageRef 经只读 avatar 端点取回；null 时仅显示内嵌形态。 */
    avatarApi: ManageApi? = null,
    /** 条目详情（android-team-home）：长按菜单进入 Bot/群详情页。 */
    onOpenDetails: (String) -> Unit = {},
    /** 置顶/取消置顶（android-team-home）：经 set-flags {id, pinned}；失败回调可读原因。 */
    onSetPinned: (TeamHome.Entry, Boolean, (String) -> Unit) -> Unit = { _, _, _ -> },
    /** 标记已读（android-team-home）：写本机已读状态。 */
    onMarkRead: (TeamHome.Entry) -> Unit = {},
    /** 列表状态上提（android-team-home）：连接层持有，进出聊天保持滚动位置。 */
    listState: androidx.compose.foundation.lazy.LazyListState = androidx.compose.foundation.lazy.rememberLazyListState(),
    /** 搜索词上提（android-team-home）：连接层持有，返回保持。 */
    query: String = "",
    onQueryChange: (String) -> Unit = {},
    /** 团队分组（dsbot-sidebar-sections）。 */
    sections: List<TeamSections.Section> = emptyList(),
    onCreateSection: (name: String, onError: (String) -> Unit) -> Unit = { _, _ -> },
    onToggleSection: (id: String, collapsed: Boolean, onError: (String) -> Unit) -> Unit = { _, _, _ -> },
    onMoveToSection: (entryId: String, sectionId: String?, onError: (String) -> Unit) -> Unit = { _, _, _ -> },
    onManageSections: () -> Unit = {},
    /** 团队的 DSH Agent（dsbot-member-agents；远端未声明 agents 能力时为空）。 */
    agents: List<work.keepwriting.core.DshAgents.Agent> = emptyList(),
    agentRunning: (String) -> Boolean = { false },
    canAddAgent: Boolean = false,
    /** 添加 DSH Agent；参数为失败回调（可读原因）。 */
    onAddAgent: (onError: (String) -> Unit) -> Unit = {},
    onOpenAgent: (String) -> Unit = {},
) {
    var agentError by remember { mutableStateOf<String?>(null) }
    var sectionError by remember { mutableStateOf<String?>(null) }
    var creatingSection by remember { mutableStateOf(false) }
    var entryMenu by remember { mutableStateOf<TeamHome.Entry?>(null) }
    var movingEntry by remember { mutableStateOf<TeamHome.Entry?>(null) }
    // Box 承载 FAB（android-team-home）：新建类入口收进右下角 FAB 菜单
    var fabOpen by remember { mutableStateOf(false) }
    Box(modifier = Modifier.fillMaxSize()) {
    Column(modifier = Modifier.fillMaxSize()) {
        if (team != null) {
            agentError?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 16.dp)) }
            ErrorLine(sectionError) { sectionError = null }
            for (a in agents) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.fillMaxWidth().clickable { onOpenAgent(a.id) }.padding(horizontal = 16.dp, vertical = 10.dp),
                ) {
                    // DSH Agent 图标（android-team-home）：核心集无对应字形，自绘终端提示符（icons-core-only 先例）
                    AgentGlyphIcon(MaterialTheme.colorScheme.primary, Modifier.padding(end = 12.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(a.name, style = MaterialTheme.typography.bodyLarge)
                        Text(
                            if (agentRunning(a.id)) tr("工作中", "Working") else tr("DSH Agent · ${a.sessions.size} 个会话", "DSH Agent · ${a.sessions.size} sessions"),
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
        OutlinedTextField(
            value = query,
            onValueChange = onQueryChange,
            placeholder = { Text(stringResource(R.string.team_search_hint)) },
            singleLine = true,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 4.dp),
        )
        androidx.compose.material3.pulltorefresh.PullToRefreshBox(
            isRefreshing = isRefreshing,
            onRefresh = onRefresh,
            modifier = Modifier.fillMaxSize(),
        ) {
            // 刷新指示（android-state-feedback）：m3 1.4 的 indicator 槽仅手势驱动，外部 isRefreshing 的指示经内容覆盖呈现
            if (isRefreshing) {
                androidx.compose.material3.CircularProgressIndicator(
                    modifier = Modifier.align(androidx.compose.ui.Alignment.TopCenter).padding(top = 8.dp),
                )
            }
            when {
                team == null -> work.keepwriting.dshanywhere.ui.components.ListSkeleton()
                team.isEmpty && sections.isEmpty() -> EmptyTeamGuide()
                else -> TeamList(
                    team = TeamHome.search(team, query),
                    searching = query.isNotBlank(),
                    onOpenChat = onOpenChat,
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
    // FAB 与展开菜单（android-team-home，决策 fab-create-menu）：新建 Bot/群聊/分组（及可添加时的 DSH Agent）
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
                .align(androidx.compose.ui.Alignment.BottomEnd)
                .padding(end = 20.dp, bottom = 96.dp),
        ) {
            if (canAddAgent) {
                FabMenuItem(label = tr("＋ DSH Agent", "+ DSH Agent"), icon = { tint -> AgentGlyphIcon(tint) }) { fabOpen = false; agentError = null; onAddAgent { agentError = it } }
            }
            FabMenuItem(label = tr("＋ 新建分组", "+ New section"), icon = { tint -> DocIcon(tint, desc = null) }) { fabOpen = false; sectionError = null; creatingSection = true }
            FabMenuItem(label = tr("＋ 新建群聊", "+ New group"), icon = { tint -> GalleryIcon(tint, desc = null) }) { fabOpen = false; onNewRoom() }
            FabMenuItem(label = tr("＋ 新建 Bot", "+ New Bot"), icon = { tint -> NewPartIcon(tint, desc = null) }) { fabOpen = false; onNewBot() }
        }
    }
    // 骨架态（team == null）不显示 FAB：列表尚未就绪时无新建动作可达
    if (team != null) {
        FloatingActionButton(
            onClick = { fabOpen = !fabOpen },
            modifier = Modifier
                .align(androidx.compose.ui.Alignment.BottomEnd)
                .padding(end = 20.dp, bottom = 24.dp),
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
    // 长按底部菜单（android-team-home，决策 longpress-sheet-actions）：置顶/标记已读/移到分组/详情；Main Bot 无置顶项
    entryMenu?.let { e ->
        androidx.compose.material3.ModalBottomSheet(onDismissRequest = { entryMenu = null }) {
            Text(e.name, style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(horizontal = 24.dp, vertical = 6.dp))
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

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun TeamList(
    team: TeamHome.Team,
    searching: Boolean,
    onOpenChat: (String?) -> Unit,
    isUnread: (TeamHome.Entry) -> Boolean,
    onToggleSection: (String, Boolean) -> Unit,
    onManageSections: () -> Unit,
    onLongPressEntry: (TeamHome.Entry) -> Unit,
    avatarApi: ManageApi? = null,
    listState: androidx.compose.foundation.lazy.LazyListState = androidx.compose.foundation.lazy.rememberLazyListState(),
    onMarkRead: (TeamHome.Entry) -> Unit = {},
    onSetPinned: (TeamHome.Entry, Boolean, (String) -> Unit) -> Unit = { _, _, _ -> },
    onError: (String) -> Unit = {},
) {
    val sections = team.sections
    if (searching && sections.all { it.entries.isEmpty() }) {
        androidx.compose.foundation.layout.Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            work.keepwriting.dshanywhere.ui.components.StatusPanel(
                title = stringResource(R.string.team_search_empty),
                icon = { androidx.compose.material3.Icon(androidx.compose.material.icons.Icons.Filled.Search, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant) },
            )
        }
        return
    }
    LazyColumn(state = listState, modifier = Modifier.fillMaxSize()) {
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
                            .padding(horizontal = 16.dp, vertical = 10.dp),
                    ) {
                        Text(
                            tr("$mark ${sec.name}（${sec.entries.size}）", "$mark ${sec.name} (${sec.entries.size})"),
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.primary,
                        )
                    }
                } else {
                    Text(
                        sec.name,
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                    )
                }
            }
            if (sec.id == null || !sec.collapsed || searching) {
                items(sec.entries, key = { it.id }) { e ->
                    val unreadNow = isUnread(e)
                    // key 含未读态（评审修复）：m3 1.4 的 draggable anchors 不随 enable 方向动态切换重建
                    // （运行期 enableDismissFromStartToEnd false→true 后正锚缺失，confirmValueChange 不再触发），
                    // 未读翻转时整体重建滑动组件，保证右滑标记已读在「后变得未读」的行上生效
                    key(e.id, unreadNow) {
                    // 行内滑动（android-team-home，决策 swipe-actions）：右滑标记已读、左滑置顶/取消置顶；
                    // confirmValueChange 返回 false 拒绝态变化即回位（不真删除行），只在水平命中时接管（swipe-dfa893）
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
                        // Main Bot 不可置顶（排序本就第一）：左滑方向禁用
                        enableDismissFromEndToStart = !e.isMain,
                        backgroundContent = {
                            val dir = dismissState.dismissDirection
                            val (bg, label) = when (dir) {
                                androidx.compose.material3.SwipeToDismissBoxValue.StartToEnd -> MaterialTheme.colorScheme.primaryContainer to tr("标记已读", "Mark as read")
                                androidx.compose.material3.SwipeToDismissBoxValue.EndToStart -> MaterialTheme.colorScheme.secondaryContainer to (if (e.pinned) tr("取消置顶", "Unpin") else tr("置顶", "Pin"))
                                else -> androidx.compose.ui.graphics.Color.Transparent to ""
                            }
                            Box(modifier = Modifier.fillMaxSize().background(bg, RoundedCornerShape(12.dp)).padding(horizontal = 20.dp), contentAlignment = if (dir == androidx.compose.material3.SwipeToDismissBoxValue.EndToStart) androidx.compose.ui.Alignment.CenterEnd else androidx.compose.ui.Alignment.CenterStart) {
                                Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        },
                    ) {
                        TeamEntryRow(
                            e = e,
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
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun TeamEntryRow(e: TeamHome.Entry, unread: Boolean, onClick: () -> Unit, onLongClick: (() -> Unit)? = null, avatarApi: ManageApi? = null) {
    val clickMod = if (onLongClick != null) {
        Modifier.combinedClickable(onClick = onClick, onLongClick = onLongClick)
    } else {
        Modifier.clickable(onClick = onClick)
    }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .then(clickMod)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(contentAlignment = Alignment.BottomEnd) {
            Box(contentAlignment = androidx.compose.ui.Alignment.Center) {
                Surface(
                    color = work.keepwriting.dshanywhere.ui.theme.AppColors().bot(e.color),
                    shape = CircleShape,
                    modifier = Modifier.size(44.dp),
                ) {}
                // 头像（android-team-home）：Bot 与群聊同经既有取图路径（内嵌 image 或 imageRef），无图回退色圆底+名称首字符
                val avatarBmp = rememberAvatarImage(
                    e.avatar,
                    e.avatarRef,
                    botId = if (e.kind == TeamHome.Entry.Kind.ROOM) null else e.id,
                    roomId = if (e.kind == TeamHome.Entry.Kind.ROOM) e.id else null,
                    api = avatarApi,
                )
                if (avatarBmp != null) {
                    androidx.compose.foundation.Image(
                        avatarBmp, contentDescription = null,
                        contentScale = androidx.compose.ui.layout.ContentScale.Crop,
                        modifier = Modifier.size(44.dp).clip(CircleShape),
                    )
                } else {
                    Text(
                        e.name.take(1),
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.onPrimary,
                    )
                }
            }
            // 工作状态（android-a11y-acceptance）：形状可辨（工作中=实心圆+同心描边环、空闲=空心圆），不只靠颜色；带双语朗读名
            val dotColor = if (e.working) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant
            val dotDesc = if (e.working) tr("工作中", "Working") else tr("空闲", "Idle")
            androidx.compose.foundation.Canvas(modifier = Modifier.size(14.dp).semantics { contentDescription = dotDesc }) {
                val stroke = 1.6.dp.toPx()
                drawCircle(dotColor, radius = size.minDimension / 2f - stroke / 2f, style = Stroke(width = stroke))
                if (e.working) drawCircle(dotColor, radius = size.minDimension / 2f - 3.dp.toPx())
            }
        }
        Spacer(Modifier.size(12.dp))
        Column(modifier = Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    e.name,
                    style = MaterialTheme.typography.bodyLarge,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
                if (e.isMain) Tag(stringResource(R.string.team_tag_main))
                if (e.isPrivate) Tag(stringResource(R.string.team_tag_private))
                // 待处理计数徽标（android-team-home）：该对话等你处理的审批/提问/卡片数
                if (e.pendingKinds.isNotEmpty()) {
                    Spacer(Modifier.size(6.dp))
                    Surface(color = MaterialTheme.colorScheme.error, shape = RoundedCornerShape(9999.dp)) {
                        Text(
                            "${e.pendingKinds.size}",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onError,
                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp).semantics {
                                contentDescription = tr("${e.pendingKinds.size} 项待处理", "${e.pendingKinds.size} pending")
                            },
                        )
                    }
                }
            }
            // 预览按优先级（dsbot-read-state）：等你回答/审批用强调色，其余为次要文字
            Row(verticalAlignment = Alignment.CenterVertically) {
                e.preview?.let { p ->
                    Text(
                        p.text,
                        style = MaterialTheme.typography.bodyMedium,
                        color = if (p.waiting) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                }
                // 最近活动时间（android-team-home）：今天时分、更早日期；缺失不显示
                e.lastAt?.let { at ->
                    Spacer(Modifier.size(8.dp))
                    Text(
                        teamLastAtText(at),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        if (unread) {
            Spacer(Modifier.size(8.dp))
            Surface(
                color = MaterialTheme.colorScheme.primary,
                shape = CircleShape,
                modifier = Modifier.size(10.dp).semantics { contentDescription = tr("未读", "Unread") },
            ) {}
        }
    }
}

@Composable
private fun Tag(text: String, color: Color = MaterialTheme.colorScheme.tertiary) {
    Text(
        " $text",
        style = MaterialTheme.typography.labelSmall,
        color = color,
    )
}

@Composable
private fun EmptyTeamGuide() {
    work.keepwriting.dshanywhere.ui.components.StatusPanel(
        modifier = Modifier.fillMaxSize(),
        title = stringResource(R.string.team_empty_title),
        body = listOf(stringResource(R.string.team_empty_hint)),
    )
}


// ---- android-team-home 辅助组件 ----

/** 图钉（置顶）：核心集缺失自绘（icons-core-only 先例）；desc 为 null 时装饰性（相邻文字标签承载语义）。 */
@Composable
private fun PinIcon(tint: Color, modifier: Modifier = Modifier, desc: String? = tr("置顶", "Pin")) {
    androidx.compose.foundation.Canvas(modifier = modifier.size(18.dp).semantics { desc?.let { contentDescription = it } }) {
        val stroke = 1.8.dp.toPx()
        // 图钉头（圆）+ 针身 + 两侧翼
        drawCircle(tint, radius = 4.5.dp.toPx(), center = Offset(size.width / 2f, 5.dp.toPx()), style = Stroke(width = stroke))
        drawLine(tint, Offset(size.width / 2f, 9.5.dp.toPx()), Offset(size.width / 2f, size.height - 2.dp.toPx()), strokeWidth = stroke)
        drawLine(tint, Offset(3.dp.toPx(), 11.dp.toPx()), Offset(size.width - 3.dp.toPx(), 11.dp.toPx()), strokeWidth = stroke)
    }
}

/** DSH Agent 字形（终端提示符）：核心集缺失自绘。 */
@Composable
private fun AgentGlyphIcon(tint: Color, modifier: Modifier = Modifier) {
    androidx.compose.foundation.Canvas(
        modifier = modifier.size(width = 20.dp, height = 18.dp).semantics { contentDescription = tr("DSH Agent", "DSH Agent") },
    ) {
        val stroke = 1.8.dp.toPx()
        drawRoundRect(color = tint, cornerRadius = CornerRadius(4.dp.toPx()), style = Stroke(width = stroke))
        drawLine(tint, Offset(3.5.dp.toPx(), 5.5.dp.toPx()), Offset(7.dp.toPx(), size.height / 2f), strokeWidth = stroke)
        drawLine(tint, Offset(7.dp.toPx(), size.height / 2f), Offset(3.5.dp.toPx(), size.height - 5.5.dp.toPx()), strokeWidth = stroke)
        drawLine(tint, Offset(9.5.dp.toPx(), size.height - 3.5.dp.toPx()), Offset(size.width - 3.5.dp.toPx(), size.height - 3.5.dp.toPx()), strokeWidth = stroke)
    }
}

/** FAB 菜单项（android-team-home）：小圆形图标按钮 + 文字标签，整行可点。 */
@Composable
private fun FabMenuItem(label: String, icon: @Composable (Color) -> Unit, onClick: () -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        modifier = Modifier.clickable(onClick = onClick),
    ) {
        Text(
            label,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurface,
            modifier = Modifier.background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(9999.dp)).padding(horizontal = 12.dp, vertical = 5.dp),
        )
        // 触控目标（android-a11y-acceptance）：小 FAB 视觉 40dp，交互区提升至 48dp 下限
        SmallFloatingActionButton(onClick = onClick, modifier = Modifier.minimumInteractiveComponentSize()) { icon(MaterialTheme.colorScheme.onSecondaryContainer) }
    }
}

/** 底部菜单动作行（android-team-home）：图标 + 文案整行点按。 */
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


// 最近活动时间格式化器（android-team-home）：静态缓存，locale 与文案语言对齐（评审 nit：不再每次调用新建）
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
