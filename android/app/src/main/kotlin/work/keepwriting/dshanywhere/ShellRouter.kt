package work.keepwriting.dshanywhere

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import work.keepwriting.core.SetupCheck
import work.keepwriting.core.TeamHome
import work.keepwriting.core.DsbotConnection
import work.keepwriting.core.Capabilities
import work.keepwriting.core.DialProbe

/**
 * 页面路由（android-shell-scaffold）：外壳内容区的页面分发 when 自 NativeShell 行为一致搬移至此；
 * 隧道/错误/403/重登录等整页覆盖层优先于业务页，团队页为兜底分支。导航动作经 NativeShellConnection
 * 门面转发（纯逻辑在 ShellNavigator / core.NavStack）；Side chat 叠层的状态留在 ShellScaffold。
 * 页面切换以 AnimatedContent 按返回栈方向滑动过渡（决策 transitions-gated）：前进自右侧滑入、
 * 后退反向；系统「动画时长缩放=0」或团队头像动画=安静（rememberReducedMotion）时退化为无位移淡切。
 */
@Composable
internal fun ShellRouter(connection: NativeShellConnection, onOpenSettings: () -> Unit, onOpenSideChat: () -> Unit) {
    val linkContext = androidx.compose.ui.platform.LocalContext.current
    Box(modifier = Modifier.fillMaxSize()) {
        val reducedMotion = rememberReducedMotion()
        androidx.compose.animation.AnimatedContent(
            targetState = connection.page,
            transitionSpec = {
                if (reducedMotion) {
                    fadeIn() togetherWith fadeOut()
                } else if (connection.navigator.lastDirection == work.keepwriting.core.NavStack.Direction.BACK) {
                    slideInHorizontally { -it } + fadeIn() togetherWith slideOutHorizontally { it } + fadeOut()
                } else {
                    slideInHorizontally { it } + fadeIn() togetherWith slideOutHorizontally { -it } + fadeOut()
                }
            },
            label = "shell-page",
        ) { current: ShellPage ->
            when {
                connection.tunnelPanel != null -> {
                    val panel = connection.tunnelPanel!!
                    TunnelGatePanel(
                        title = panel.titleArg?.let { stringResource(panel.titleRes, it) }
                            ?: stringResource(panel.titleRes),
                        detail = panel.detail,
                        hint = stringResource(panel.hintRes),
                        showRetry = panel.showRetry,
                        onOpenSettings = onOpenSettings,
                        onRetryTunnel = { connection.retryTunnel() },
                    )
                }
                connection.errorMessage != null -> NativeErrorPage(
                    url = connection.cleanUrlText,
                    message = connection.errorMessage!!,
                    hintText = stringResource(
                        when {
                            connection.atHome -> R.string.error_hint_home
                            SetupCheck.errorHint(connection.cleanUrlText) == SetupCheck.Hint.CHECK_TAILSCALE -> R.string.error_hint_tailscale
                            else -> R.string.error_hint_address
                        },
                    ),
                    onRetry = { connection.retry() },
                    onChangeAddress = onOpenSettings,
                )
                connection.status == DsbotConnection.Status.AUTH_EXPIRED -> {
                    val problem = connection.homeProblem
                    if (problem != null) HomeProblemPanel(problem, connection, onOpenSettings)
                    // 绑定后正在重新检查：不显示旧的「粘贴新地址」提示
                    else if (!connection.atHome) ReauthPanel(onOpenSettings)
                }
                connection.status == DsbotConnection.Status.FORBIDDEN_HOST -> ForbiddenPanel(onOpenSettings)
                current is ShellPage.Chat -> {
                    // working/parts 联动：state 刷新的 Entry 字段同步进控制器与分段入口；
                    // 群（ROOM）走群聊页，Bot 走私聊页
                    val entry = connection.team?.sections
                        ?.flatMap { it.entries }
                        ?.firstOrNull { it.id == current.targetId }
                    // 本机已读（dsbot-read-state）：前台可见时以 max(条目 lastAt, 聊天内最新条目时间) 标记；
                    // 控制器的 newest 只认当前聊天 id，避免切换时把上一个聊天的时间记过来
                    val newest = if (entry?.kind == TeamHome.Entry.Kind.ROOM) connection.roomChatController.newest else connection.chatController.newest
                    val readAt = work.keepwriting.core.ReadState.readAt(current.targetId, entry?.lastAt, newest)
                    val readHost = connection.readHost
                    val visible = connection.resumed && !connection.covered
                    LaunchedEffect(readHost, current.targetId, readAt, visible) {
                        if (visible && readHost != null) connection.markRead(readHost, current.targetId, readAt)
                    }
                    // Markdown 图片取图入口（dsbot-rich-render）：本地路径按当前会话经 markdown-image 取回
                    val imageSession = if (entry?.kind == TeamHome.Entry.Kind.ROOM) current.targetId else connection.chatController.shownSessionId
                    androidx.compose.runtime.CompositionLocalProvider(
                        LocalMarkdownImageLoader provides { src: String, cb: (ByteArray?) -> Unit -> connection.media.markdownImage(imageSession, src, cb) },
                    ) {
                    if (entry?.kind == TeamHome.Entry.Kind.ROOM) {
                        // 成员名册：room.members（bot id）→ 团队 Bot 名映射（提及/停止成员入口）
                        val botNames = connection.team?.sections.orEmpty()
                            .flatMap { it.entries }
                            .filter { it.kind == TeamHome.Entry.Kind.BOT }
                            .associate { it.id to it.name }
                        // 成对构造（id 与名一一对应——避免 mapNotNull 丢项后 zip 错位停错 bot）
                        val roster = entry.members.mapNotNull { id -> botNames[id]?.let { id to it } }
                        RoomChatPage(
                            controller = connection.roomChatController,
                            roomId = current.targetId,
                            entry = entry,
                            avatarApi = connection.manageApi,
                            // 语音听写（dsbot043-voice-input）：转写通道（页面按 live.speech 门控）
                            voiceTranscribe = connection.manageApi.transcribe,
                            memberNames = roster.map { it.second },
                            memberIds = roster.map { it.first },
                            onOpenLink = { url, chooser -> connection.openChatLink(linkContext, url, chooser) },
                            state = connection.stateSnapshot?.raw,
                            barInFlight = connection.barInFlight,
                            onBarAction = { key, endpoint, payload ->
                                connection.barAction(key, endpoint, payload) { connection.roomChatController.postNotice(it) }
                            },
                            media = connection.media,
                            onOpenDetails = { connection.openDetails(current.targetId) },
                            // 提及 chip 跳对应 Bot 私聊（dsbot047-mentions）
                            onOpenBot = { bid -> connection.openChat(bid) },
                            onOpenSearch = { connection.openGroupSearch(current.targetId) },
                            legacyHost = connection.capabilities.mode == work.keepwriting.core.Capabilities.Mode.LEGACY,
                            onOpenBoard = { connection.openRoomBoard(current.targetId) },
                            // 聊天背景（dsbot043-appearance）：群自身背景优先、无则团队背景；图片经只读通道拉取
                            background = work.keepwriting.core.ChatBackground.effective(connection.stateSnapshot?.raw, null, current.targetId),
                            pictureOf = { id, onReady ->
                                BackgroundPictures.fetch(id, connection.manageApi.read) { b -> onReady(b?.asImageBitmap()) }
                            },
                            openGoalSignal = connection.roomGoalDialogSignal,
                        )
                    } else {
                        LaunchedEffect(entry?.working) { connection.chatController.syncWorking(entry?.working ?: false) }
                        BotChatPage(
                            controller = connection.chatController,
                            botId = current.targetId,
                            entry = entry,
                            avatarApi = connection.manageApi,
                            parts = entry?.parts ?: emptyList(),
                            openPartsSignal = connection.botPartsDialogSignal,
                            onOpenLink = { url, chooser -> connection.openChatLink(linkContext, url, chooser) },
                            state = connection.stateSnapshot?.raw,
                            // 语音听写（dsbot043-voice-input）：转写通道（页面按 live.speech 门控）
                            onInfo = { connection.postSnackbar(it) },
                            voiceTranscribe = connection.manageApi.transcribe,
                            entrySessionId = entry?.sessionId,
                            barInFlight = connection.barInFlight,
                            onBarAction = { key, endpoint, payload ->
                                connection.barAction(key, endpoint, payload) { connection.chatController.postNotice(it) }
                            },
                            queueUpdateSupported = connection.queueUpdateSupported,
                            media = connection.media,
                            onOpenDetails = { connection.openDetails(current.targetId) },
                            onOpenBrowser = { bid -> connection.openBotBrowser(bid) },
                            // 提及 chip 跳对应 Bot 私聊（dsbot047-mentions）
                            onOpenBot = { bid -> connection.openChat(bid) },
                            // 连接器请求卡「去连接」与邮件卡「管理规则」（dsbot-connectors-mail）：远端无连接器视图时为 null，提示到网页端
                            // 模型失败修复卡直达模型与服务商页（dsbot-models-providers）
                            onOpenProviders = { connection.openModelProviders() },
                            // 后台任务条点按任务进入任务详情页（dsbot-bot-task-detail）
                            onOpenTask = { tid -> connection.openBotTaskDetail(current.targetId, tid) },
                            // 聊天背景（dsbot043-appearance）：Bot 自身背景优先、无则团队背景；图片经只读通道拉取
                            background = work.keepwriting.core.ChatBackground.effective(connection.stateSnapshot?.raw, current.targetId, null),
                            pictureOf = { id, onReady ->
                                BackgroundPictures.fetch(id, connection.manageApi.read) { b -> onReady(b?.asImageBitmap()) }
                            },
                            onOpenConnector = if (work.keepwriting.core.ConnectorSettings.has(connection.stateSnapshot?.raw)) ({ cid -> connection.openConnector(cid) }) else null,
                            onOpenSide = {
                                val sid = entry?.sessionId
                                if (sid != null) {
                                    // 主聊天快照来源：主聊天 rows 尾部文本条目（side-ask 附最近消息）
                                    connection.sideChatController.snapshotProvider = {
                                        connection.chatController.rows
                                            .mapNotNull { r -> (r.item as? work.keepwriting.core.ChatRender.Item.Message)?.let { m -> m.fromUser to m.markdown } }
                                    }
                                    connection.sideChatController.open(sid)
                                    onOpenSideChat()
                                } else {
                                    connection.sideChatController.postNoticeStatic(tr("会话信息不可用，无法侧问", "Session info unavailable, cannot open side chat"))
                                }
                            },
                        )
                    }
                    }
                }
                current is ShellPage.Details -> {
                    // 是 state 里的 Bot → Bot 详情页；否则是群（团队列表或 state 里有）→ 群详情页；都没有（已在别处删除）→ Bot 详情页的中性「找不到」
                    val snapshot = connection.stateSnapshot?.raw
                    val isBot = work.keepwriting.core.BotManage.profileOf(snapshot, current.targetId) != null
                    if (!isBot && (isRoomEntry(connection, current.targetId) || work.keepwriting.core.GroupManage.roomOf(snapshot, current.targetId) != null)) {
                        RoomDetailsPage(
                            state = connection.stateSnapshot?.raw,
                            roomId = current.targetId,
                            api = connection.manageApi,
                            onPickFolder = { connection.openFolderPick(FolderTarget.Room(current.targetId)) },
                            onDeleted = { if (connection.page == current) connection.goHome() },
                            roomAvatars = connection.capabilities.has("room-avatars"),
                            onOpenAvatars = { connection.openRoomAvatarLibrary(current.targetId) },
                            onOpenMemory = {
                                val name = work.keepwriting.core.WorkFolders.roomName(snapshot, current.targetId) ?: ""
                                connection.openMemory(work.keepwriting.core.MemoryPanel.Owner.Room(current.targetId), tr("群记忆：", "Group memory: ") + name)
                            },
                            onOpenApprovalReviews = {
                                connection.openApprovalReviews(work.keepwriting.core.ApprovalReview.Filter.Room(current.targetId))
                            },
                        )
                    } else {
                        BotDetailsPage(
                            state = connection.stateSnapshot?.raw,
                            botId = current.targetId,
                            api = connection.manageApi,
                            // 写完成时用户可能已离开该页：只在仍停留在本详情页时跳转
                            onOpenChat = { id -> if (connection.page == current) connection.openChat(id) },
                            onDeleted = { if (connection.page == current) connection.goHome() },
                            onOpenAvatars = { connection.openAvatarLibrary(current.targetId) },
                            onPickFolder = { connection.openFolderPick(FolderTarget.Bot(current.targetId)) },
                            onOpenMemory = {
                                val name = work.keepwriting.core.BotManage.profileOf(snapshot, current.targetId)?.name ?: ""
                                connection.openMemory(work.keepwriting.core.MemoryPanel.Owner.Bot(current.targetId), tr("记忆：", "Memory: ") + name)
                            },
                            onOpenBrowser = { connection.openBotBrowser(current.targetId) },
                            onOpenCapabilities = { connection.openBotCapabilities(current.targetId) },
                            onOpenSchedules = { connection.openSchedules(current.targetId) },
                            // 用量摘要（dsbot-usage）：远端 hello 声明 usage-summary 时显示
                            showUsage = connection.capabilities.has(work.keepwriting.core.Usage.SUMMARY_CAPABILITY),
                            onOpenUsage = { connection.openUsage("owner:" + current.targetId) },
                            onOpenComputer = { connection.openComputerSettings() },
                            onOpenApprovalReviews = {
                                connection.openApprovalReviews(work.keepwriting.core.ApprovalReview.Filter.Bot(current.targetId))
                            },
                        )
                    }
                }
                current is ShellPage.Memory -> MemoryPage(
                    owner = current.owner,
                    api = connection.manageApi,
                    onOpenHistory = { connection.openMemoryHistory(current.owner) },
                )
                current is ShellPage.MemoryHistory -> MemoryHistoryPage(current.owner, connection.manageApi)
                current is ShellPage.TeamPrefs -> TeamPrefsPage(
                    state = connection.stateSnapshot?.raw,
                    api = connection.manageApi,
                    onOpenApprovalReviews = {
                        connection.openApprovalReviews(work.keepwriting.core.ApprovalReview.Filter.All)
                    },
                )
                current is ShellPage.ApprovalReviews -> ApprovalReviewsPage(
                    state = connection.stateSnapshot?.raw,
                    filter = current.filter,
                )
                current is ShellPage.SectionsManage -> SectionsManagePage(
                    team = connection.team,
                    sections = work.keepwriting.core.TeamSections.decode(connection.stateSnapshot?.raw),
                    api = connection.manageApi,
                )
                current is ShellPage.FolderPick -> {
                    val snapshot = connection.stateSnapshot?.raw
                    val target = current.target
                    val (title, folder) = when (target) {
                        is FolderTarget.Bot -> tr("工作文件夹：", "Working folder: ") + (work.keepwriting.core.BotManage.profileOf(snapshot, target.id)?.name ?: "") to
                            work.keepwriting.core.BotManage.profileOf(snapshot, target.id)?.workDir
                        is FolderTarget.Room -> tr("群文件夹：", "Group folder: ") + (work.keepwriting.core.WorkFolders.roomName(snapshot, target.id) ?: "") to
                            work.keepwriting.core.WorkFolders.roomFolder(snapshot, target.id)
                        FolderTarget.Team -> tr("团队工作区", "Team workspace") to null
                    }
                    FolderPickerPage(
                        target = target, current = folder, api = connection.manageApi,
                        // Bot/群保存成功：只在仍停留在选择页时返回详情页，并在那里提示新分段（团队工作区留在本页刷新）
                        onSaved = {
                            if (connection.page == current) {
                                connection.postSnackbar(folderSavedText())
                                connection.goBack()
                            }
                        },
                    )
                }
                current is ShellPage.AgentChat -> AgentChatPage(
                    controller = connection.agentChatController,
                    state = connection.stateSnapshot?.raw,
                    agentId = current.agentId,
                    api = connection.manageApi,
                    onOpenLink = { url, chooser -> connection.openChatLink(linkContext, url, chooser) },
                    media = connection.media,
                    openMenuSignal = connection.agentMenuDialogSignal,
                    // 移除成功：只在仍停留在该 Agent 聊天时回团队页
                    onRemoved = { if (connection.page == current) connection.goHome() },
                )
                current is ShellPage.NewRoom -> NewRoomPage(
                    state = connection.stateSnapshot?.raw,
                    api = connection.manageApi,
                    onCreated = { id -> if (connection.page == ShellPage.NewRoom) connection.openChat(id) },
                )
                current is ShellPage.NewBot -> NewBotPage(
                    state = connection.stateSnapshot?.raw,
                    api = connection.manageApi,
                    onCreated = { id -> if (connection.page == ShellPage.NewBot) connection.openChat(id) },
                )
                current is ShellPage.PrivateArchives -> PrivateArchivesPage(connection.stateSnapshot?.raw, connection.manageApi)
                current is ShellPage.AvatarLibrary -> AvatarLibraryPage(
                    botId = current.botId.takeIf { current.roomId == null },
                    botShape = if (current.roomId == null) work.keepwriting.core.BotManage.profileOf(connection.stateSnapshot?.raw, current.botId)?.shape else null,
                    api = connection.manageApi,
                    // 设好照片后回到详情页（只在仍停留在头像库页时）
                    onDone = { if (connection.page == current) connection.goBack() },
                    roomId = current.roomId,
                )
                current is ShellPage.Capabilities -> CapabilitiesPage(
                    state = connection.stateSnapshot?.raw,
                    api = connection.manageApi,
                    onAdd = { connection.openCapabilityEdit(null) },
                    onEdit = { name -> connection.openCapabilityEdit(name) },
                )
                // 保存成功后返回（只在仍停留在本编辑页时）
                current is ShellPage.CapabilityEdit -> CapabilityEditPage(
                    state = connection.stateSnapshot?.raw,
                    api = connection.manageApi,
                    name = current.name,
                    onDone = { if (connection.page == current) connection.goBack() },
                )
                current is ShellPage.BotCapabilities -> BotCapabilitiesPage(
                    state = connection.stateSnapshot?.raw,
                    botId = current.botId,
                    botName = work.keepwriting.core.BotManage.profileOf(connection.stateSnapshot?.raw, current.botId)?.name ?: current.botId,
                    api = connection.manageApi,
                    onGone = { connection.goHome() },
                )
                current is ShellPage.Connectors -> ConnectorsPage(
                    state = connection.stateSnapshot?.raw,
                    onOpen = { id -> connection.openConnector(id) },
                    onOpenMailbox = { connection.openMailbox() },
                    onAdd = { connection.openConnectorAdd() },
                )
                current is ShellPage.ConnectorDetail -> ConnectorDetailPage(
                    state = connection.stateSnapshot?.raw,
                    id = current.id,
                    api = connection.manageApi,
                    // 移除连接器后回到列表（只在仍停留在本页时）
                    onBack = { if (connection.page == current) connection.goBack() },
                )
                // 添加成功后返回列表（只在仍停留在添加页时）
                current is ShellPage.ConnectorAdd -> ConnectorAddPage(
                    api = connection.manageApi,
                    onDone = { if (connection.page == current) connection.goBack() },
                )
                current is ShellPage.Mailbox -> MailboxPage(connection.stateSnapshot?.raw, connection.manageApi)
                current is ShellPage.Im -> ImPage(
                    state = connection.stateSnapshot?.raw,
                    api = connection.manageApi,
                    onOpen = { id -> connection.openImDetail(id) },
                    onAdd = { p -> connection.openImAdd(p) },
                )
                // 添加成功或扫码完成后返回 IM 页（只在仍停留在添加页时）
                current is ShellPage.ImAdd -> ImAddPage(
                    state = connection.stateSnapshot?.raw,
                    platformId = current.platform,
                    api = connection.manageApi,
                    onDone = { if (connection.page == current) connection.goBack() },
                )
                current is ShellPage.LocalAgents -> LocalAgentsPage(connection.manageApi)
                current is ShellPage.ModelProviders -> ModelProvidersPage(
                    state = connection.stateSnapshot?.raw,
                    api = connection.manageApi,
                    onAdd = { connection.openProviderAdd() },
                    onBotModels = { connection.openBotModels() },
                    onDeepSeekServices = { connection.openDeepSeekServices() },
                )
                // 添加成功后返回服务商列表（只在仍停留在添加页时）；返回后列表重读
                current is ShellPage.ProviderAdd -> ProviderAddPage(connection.manageApi, onDone = { if (connection.page == current) connection.goBack() })
                current is ShellPage.BotModels -> BotModelsPage(connection.stateSnapshot?.raw, connection.manageApi)
                current is ShellPage.DeepSeekServices -> DeepSeekServicesPage(
                    api = connection.manageApi,
                    visible = connection.resumed && !connection.covered,
                    onOpenModels = { connection.openModelProviders() },
                )
                current is ShellPage.Schedules -> SchedulesPage(
                    state = connection.stateSnapshot?.raw,
                    api = connection.manageApi,
                    filterOwner = current.owner,
                    onCreate = { start -> connection.openScheduleCreate(start) },
                )
                // 创建成功后返回日程页（只在仍停留在新建页时）；返回后列表重读
                current is ShellPage.ScheduleCreate -> ScheduleCreatePage(
                    state = connection.stateSnapshot?.raw,
                    api = connection.manageApi,
                    start = current.start,
                    onDone = { if (connection.page == current) connection.goBack() },
                )
                current is ShellPage.Secrets -> SecretsPage(connection.stateSnapshot?.raw, connection.manageApi)
                current is ShellPage.McpAccess -> McpAccessPage(connection.stateSnapshot?.raw, connection.manageApi)
                current is ShellPage.ApiAccess -> ApiAccessPage(connection.stateSnapshot?.raw, connection.manageApi)
                current is ShellPage.ComputerSettings -> ComputerSettingsPage(
                    state = connection.stateSnapshot?.raw,
                    api = connection.manageApi,
                    visible = connection.resumed && !connection.covered,
                )
                // 用量（dsbot-usage）：页面可见（未被设置页覆盖）且 App 在前台时轮询；点按对象进入其详情
                current is ShellPage.Usage -> key(current) {
                    UsagePage(
                        state = connection.stateSnapshot?.raw,
                        api = connection.manageApi,
                        store = connection.usageStore,
                        focusId = current.focus,
                        initialRange = current.range,
                        initialBy = current.by,
                        active = connection.resumed && !connection.covered,
                        onOpen = { focus, range, by -> if (connection.page == current) connection.openUsage(focus, range, by) },
                    )
                }
                current is ShellPage.AboutDsBot -> AboutDsBotPage(
                    api = connection.manageApi,
                    visible = connection.resumed && !connection.covered,
                    online = connection.status == DsbotConnection.Status.ONLINE,
                    onDiagnostics = { if (connection.page == current) connection.openDsbotDiagnostics() },
                    onUpdateLoaded = { connection.cacheUpdate(it) },
                )
                current is ShellPage.SettingsOverview -> SettingsOverviewPage(
                    state = connection.stateSnapshot?.raw,
                    api = connection.manageApi,
                    usageStore = connection.usageStore,
                    cachedUpdate = connection.lastUpdate,
                    onUpdateLoaded = { connection.cacheUpdate(it) },
                    visible = connection.resumed && !connection.covered,
                    onNavigate = { target -> navigateOverview(connection, target) },
                )
                current is ShellPage.Inbox -> InboxPage(
                    state = connection.stateSnapshot?.raw,
                    onNavigate = { target -> navigateInbox(connection, target) },
                )
                current is ShellPage.DsbotDiagnostics -> DsbotDiagnosticsPage(connection.manageApi)
                current is ShellPage.BotTaskDetail -> key(current) {
                    BotTaskDetailPage(
                        botId = current.botId,
                        taskId = current.taskId,
                        state = connection.stateSnapshot?.raw,
                        api = connection.manageApi,
                        store = connection.botTaskReadStore,
                        visible = connection.resumed && !connection.covered,
                        media = connection.media,
                        onOpenLink = { url, chooser -> connection.openChatLink(linkContext, url, chooser) },
                        onSyncState = { connection.syncStateQuiet() },
                        )
                }
                current is ShellPage.GroupSearch -> key(current) {
                    GroupSearchPage(
                        roomId = current.roomId,
                        state = connection.stateSnapshot?.raw,
                        api = connection.manageApi,
                        )
                }
                current is ShellPage.RoomBoard -> key(current) {
                    RoomBoardPage(
                        roomId = current.roomId,
                        state = connection.stateSnapshot?.raw,
                        api = connection.manageApi,
                    )
                }
                current is ShellPage.ImDetail -> ImDetailPage(
                    state = connection.stateSnapshot?.raw,
                    id = current.id,
                    api = connection.manageApi,
                    // 移除 IM 机器人后回到列表（只在仍停留在本页时）
                    onBack = { if (connection.page == current) connection.goBack() },
                )
                current is ShellPage.BotBrowser -> BotBrowserPage(
                    botId = current.botId,
                    botName = work.keepwriting.core.BotManage.profileOf(connection.stateSnapshot?.raw, current.botId)?.name ?: current.botId,
                    state = connection.stateSnapshot?.raw,
                    resumed = connection.resumed,
                    covered = connection.covered,
                    online = connection.status == DsbotConnection.Status.ONLINE,
                    api = connection.manageApi,
                )
                else -> {
                    // 某主机首次出现团队：以当前最近活动打底，免得整页未读（之后的新活动照常显示）
                    val team = connection.team
                    val host = connection.readHost
                    LaunchedEffect(team, host) {
                        if (team != null && host != null) {
                            connection.seedRead(host, team.sections.flatMap { it.entries }.associate { it.id to it.lastAt })
                        }
                    }
                    TeamPage(
                    // 下拉刷新（android-state-feedback）：与顶栏刷新同一通道（connection.retry）
                    isRefreshing = connection.refreshing,
                    onRefresh = { connection.retry() },
                    team = connection.team,
                    onOpenChat = { id -> connection.openChat(id ?: "unknown") },
                    avatarApi = connection.manageApi,
                    isUnread = { e -> connection.isUnread(e, open = false) },
                    onNewBot = { connection.openNewBot() },
                    onNewRoom = { connection.openNewRoom() },
                    // 团队的 DSH Agent（dsbot-member-agents）：只在远端声明 agents 能力时出现
                    agents = if (connection.capabilities.has(work.keepwriting.core.DshAgents.CAPABILITY)) work.keepwriting.core.DshAgents.agents(connection.stateSnapshot?.raw) else emptyList(),
                    agentRunning = { id -> work.keepwriting.core.DshAgents.running(connection.stateSnapshot?.raw, id) },
                    canAddAgent = work.keepwriting.core.DshAgents.canAdd(connection.capabilities, connection.stateSnapshot?.raw),
                    onAddAgent = { onErr -> connection.manageAction("add-agent", "add-agent", work.keepwriting.core.DshAgents.Requests.add(), {}, onErr) },
                    onOpenAgent = { id -> connection.openAgentChat(id) },
                    onOpenDetails = { id -> connection.openDetails(id) },
                    onSetPinned = { e, pinned, onErr -> connection.setEntryPinned(e.id, pinned, onErr) },
                    onMarkRead = { e -> connection.markEntryRead(e) },
                    listState = connection.teamListState,
                    query = connection.teamQuery,
                    onQueryChange = { connection.updateTeamQuery(it) },
                    messageHits = connection.messageHits,
                    sections = work.keepwriting.core.TeamSections.decode(connection.stateSnapshot?.raw),
                    onCreateSection = { name, onErr ->
                        connection.manageAction("section:create", "section-save", work.keepwriting.core.TeamSections.Requests.create(name), {}, onErr)
                    },
                    onToggleSection = { id, collapsed, onErr ->
                        connection.manageAction("section:collapse:$id", "section-save", work.keepwriting.core.TeamSections.Requests.collapse(id, collapsed), {}, onErr)
                    },
                    onMoveToSection = { entryId, sectionId, onErr ->
                        connection.manageAction("section:move:$entryId", "set-flags", work.keepwriting.core.TeamSections.Requests.moveEntry(entryId, sectionId), {}, onErr)
                    },
                    onManageSections = { connection.openSectionsManage() },
                )
                }
            }
        }
    }
}

private fun navigateOverview(connection: NativeShellConnection, target: work.keepwriting.core.SettingsOverview.NavTarget) {
    when (target) {
        work.keepwriting.core.SettingsOverview.NavTarget.TeamHome -> connection.goHome()
        work.keepwriting.core.SettingsOverview.NavTarget.NewBot -> connection.openNewBot()
        is work.keepwriting.core.SettingsOverview.NavTarget.BotDetails -> connection.openDetails(target.botId)
        work.keepwriting.core.SettingsOverview.NavTarget.TeamPrefs -> connection.openTeamPrefs()
        work.keepwriting.core.SettingsOverview.NavTarget.TeamWorkspace -> connection.openFolderPick(FolderTarget.Team)
        work.keepwriting.core.SettingsOverview.NavTarget.SectionsManage -> connection.openSectionsManage()
        work.keepwriting.core.SettingsOverview.NavTarget.ModelProviders -> connection.openModelProviders()
        work.keepwriting.core.SettingsOverview.NavTarget.BotModels -> connection.openBotModels()
        work.keepwriting.core.SettingsOverview.NavTarget.LocalAgents -> connection.openLocalAgents()
        work.keepwriting.core.SettingsOverview.NavTarget.DeepSeekServices -> connection.openDeepSeekServices()
        work.keepwriting.core.SettingsOverview.NavTarget.Schedules -> connection.openSchedules(null)
        work.keepwriting.core.SettingsOverview.NavTarget.PrivateArchives -> connection.openPrivateArchives()
        work.keepwriting.core.SettingsOverview.NavTarget.Connectors -> connection.openConnectors()
        work.keepwriting.core.SettingsOverview.NavTarget.Im -> connection.openIm()
        work.keepwriting.core.SettingsOverview.NavTarget.McpAccess -> connection.openMcpAccess()
        work.keepwriting.core.SettingsOverview.NavTarget.ApiAccess -> connection.openApiAccess()
        work.keepwriting.core.SettingsOverview.NavTarget.ComputerSettings -> connection.openComputerSettings()
        work.keepwriting.core.SettingsOverview.NavTarget.Capabilities -> connection.openCapabilities()
        work.keepwriting.core.SettingsOverview.NavTarget.Secrets -> connection.openSecrets()
        work.keepwriting.core.SettingsOverview.NavTarget.Usage -> connection.openUsage(null)
        work.keepwriting.core.SettingsOverview.NavTarget.AboutDsBot -> connection.openAboutDsBot()
        work.keepwriting.core.SettingsOverview.NavTarget.Diagnostics -> connection.openDsbotDiagnostics()
    }
}

private fun navigateInbox(connection: NativeShellConnection, target: work.keepwriting.core.TeamInbox.Target) {
    when (target) {
        is work.keepwriting.core.TeamInbox.Target.Chat -> connection.openChat(target.targetId, keepBackStack = true)
        is work.keepwriting.core.TeamInbox.Target.BotTask -> connection.openBotTaskDetail(target.botId, target.taskId)
        is work.keepwriting.core.TeamInbox.Target.BotBrowser -> connection.openBotBrowser(target.botId)
        is work.keepwriting.core.TeamInbox.Target.BotDetails -> connection.openDetails(target.botId)
        is work.keepwriting.core.TeamInbox.Target.Connector -> connection.openConnector(target.connectorId)
        work.keepwriting.core.TeamInbox.Target.Mailbox -> connection.openMailbox()
        work.keepwriting.core.TeamInbox.Target.Secrets -> connection.openSecrets()
        work.keepwriting.core.TeamInbox.Target.ComputerSettings -> connection.openComputerSettings()
    }
}

private fun isRoomEntry(connection: NativeShellConnection, id: String): Boolean =
    connection.team?.sections.orEmpty().flatMap { it.entries }.firstOrNull { it.id == id }?.kind == TeamHome.Entry.Kind.ROOM

@Composable

private fun NativeErrorPage(url: String, message: String, hintText: String, onRetry: () -> Unit, onChangeAddress: () -> Unit) {
    // 统一状态面板（android-state-feedback）：文案与动作逐字保留自旧实现
    work.keepwriting.dshanywhere.ui.components.StatusPanel(
        modifier = Modifier.fillMaxSize(),
        title = message,
        body = listOf(url, hintText),
        error = true,
        actions = listOf(
            work.keepwriting.dshanywhere.ui.components.StatusAction(stringResource(R.string.error_change_address), onChangeAddress, filled = false),
            work.keepwriting.dshanywhere.ui.components.StatusAction(stringResource(R.string.error_retry), onRetry),
        ),
    )
}

/** 绑定家里电脑后不能继续的说明（phone-home-access/problems-are-named）：确认身份、重新绑定或换网络重试。 */
@Composable
private fun HomeProblemPanel(problem: work.keepwriting.core.HomeAccess.CheckIn, connection: NativeShellConnection, onOpenSettings: () -> Unit) {
    val (title, hint) = homeProblemText(problem)
    work.keepwriting.dshanywhere.ui.components.StatusPanel(
        modifier = Modifier.fillMaxSize(),
        title = title,
        body = listOf(hint),
        actions = listOf(homeProblemAction(problem, connection, onOpenSettings).let { (label, run) -> work.keepwriting.dshanywhere.ui.components.StatusAction(label, run) }),
        error = problem is work.keepwriting.core.HomeAccess.CheckIn.Impostor,
    )
}

/** 说明页与连接详情共用的动作。 */
internal fun homeProblemAction(problem: work.keepwriting.core.HomeAccess.CheckIn, connection: NativeShellConnection, onOpenSettings: () -> Unit): Pair<String, () -> Unit> = when (problem) {
    is work.keepwriting.core.HomeAccess.CheckIn.Confirm -> tr("确认身份", "Confirm identity") to { connection.confirmIdentity() }
    is work.keepwriting.core.HomeAccess.CheckIn.Rebind -> tr("重新绑定", "Bind again") to onOpenSettings
    else -> tr("重试", "Retry") to { connection.retry() }
}

@Composable
private fun ReauthPanel(onOpenSettings: () -> Unit) {
    work.keepwriting.dshanywhere.ui.components.StatusPanel(
        modifier = Modifier.fillMaxSize(),
        title = stringResource(R.string.reauth_title),
        body = listOf(stringResource(R.string.reauth_hint)),
        actions = listOf(work.keepwriting.dshanywhere.ui.components.StatusAction(stringResource(R.string.reauth_open_settings), onOpenSettings)),
    )
}

@Composable

private fun ForbiddenPanel(onOpenSettings: () -> Unit) {
    work.keepwriting.dshanywhere.ui.components.StatusPanel(
        modifier = Modifier.fillMaxSize(),
        title = stringResource(R.string.forbidden_host_title),
        body = listOf(stringResource(R.string.forbidden_host_hint)),
        actions = listOf(work.keepwriting.dshanywhere.ui.components.StatusAction(stringResource(R.string.reauth_open_settings), onOpenSettings)),
    )
}

data class TunnelPanelData(
    val titleRes: Int,
    val titleArg: String? = null,
    val detail: String,
    val hintRes: Int,
    val showRetry: Boolean,
)

@Composable

private fun TunnelGatePanel(
    title: String,
    detail: String,
    hint: String,
    showRetry: Boolean,
    onOpenSettings: () -> Unit,
    onRetryTunnel: () -> Unit,
) {
    work.keepwriting.dshanywhere.ui.components.StatusPanel(
        modifier = Modifier.fillMaxSize(),
        title = title,
        body = listOf(detail, hint).filter { it.isNotEmpty() },
        actions = buildList {
            add(work.keepwriting.dshanywhere.ui.components.StatusAction(stringResource(R.string.reauth_open_settings), onOpenSettings, filled = false))
            if (showRetry) add(work.keepwriting.dshanywhere.ui.components.StatusAction(stringResource(R.string.tunnel_retry_connect), onRetryTunnel))
        },
    )
}

