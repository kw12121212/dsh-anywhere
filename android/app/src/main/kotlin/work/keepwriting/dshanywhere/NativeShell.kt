package work.keepwriting.dshanywhere

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import work.keepwriting.core.DsbotApi
import work.keepwriting.core.TeamHome
import work.keepwriting.core.DsbotConnection
import work.keepwriting.core.DsbotModels
import work.keepwriting.core.NoticeCursor
import work.keepwriting.core.Notices
import work.keepwriting.core.Capabilities
import work.keepwriting.core.BackgroundSyncPolicy
import work.keepwriting.core.DsbotHello
import work.keepwriting.core.DsbotVersions
import work.keepwriting.core.DialProbe
import work.keepwriting.core.FeedSync
import work.keepwriting.core.HomeAccess
import work.keepwriting.core.MessageIndex
import work.keepwriting.core.ProbeFailure
import work.keepwriting.core.RoutePreference
import work.keepwriting.core.TunnelStateMachine
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/**
 * 原生导航外壳（dsbot-native-shell）：单 Activity 自管返回栈（团队页→私聊/群聊→
 * 详情，页面为骨架占位），顶部设置入口；全局连接状态条与版本提示条（可本次关闭）；
 * harness 不可达、会话失效、403、隧道未就绪各有本地页面。连接编排经 core 的
 * DsbotConnection（探测/401 重试一次/gate/feed 退避重连/前后台生命周期）。
 */
@Composable
fun NativeShell(graph: AppGraph, onOpenSettings: () -> Unit, onNeedSetup: () -> Unit, covered: Boolean = false) {
    val connection = remember { NativeShellConnection(graph) }
    // 设置页叠在外壳上时聊天页不算可见：不标记已读（dsbot-read-state）
    SideEffect { connection.covered = covered }
    // 用量页共享视图只在用量页栈内保留（dsbot-usage）
    LaunchedEffect(connection.page) { connection.trimUsageCache() }
    // 前后台：生命周期事件驱动状态机（后台断 feed、回前台重走连接）
    val lifecycleOwner = androidx.compose.ui.platform.LocalLifecycleOwner.current
    DisposableEffect(lifecycleOwner) {
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
            when (event) {
                androidx.lifecycle.Lifecycle.Event.ON_RESUME -> {
                    connection.resumed = true
                    connection.onForeground()
                }
                androidx.lifecycle.Lifecycle.Event.ON_PAUSE -> {
                    connection.resumed = false
                    connection.onBackground()
                }
                else -> {}
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        connection.start()
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            connection.stop()
        }
    }
    // 切换语言（dsbot-phone-prefs）：界面文案在组合期读取可观察的语言状态、调用处自行重组（不整体重建，
    // 草稿、滚动位置与已作答记录都保留）；连接里预先组装好的团队列表按新语言重组装。
    val lang = graph.phone.lang
    LaunchedEffect(lang) { connection.relocalize() }
    // Snackbar（android-state-feedback）：提到 NativeShell 顶层常驻串行消费，经典界面与像素模式共用同一 SnackbarHostState 绝不堆积。
    val snackbarHostState = remember { androidx.compose.material3.SnackbarHostState() }
    LaunchedEffect(Unit) {
        androidx.compose.runtime.snapshotFlow { connection.snackbars.size }.collect {
            while (connection.snackbars.isNotEmpty()) {
                val text = connection.snackbars.removeAt(0)
                snackbarHostState.showSnackbar(text, duration = androidx.compose.material3.SnackbarDuration.Short)
            }
        }
    }
    // 经 core 的 PixelShellSwitcher 切换经典界面与像素办公室：同一 NativeShellConnection 不离开组合，绝不重连。
    val switcher = remember(connection) {
        work.keepwriting.core.PixelShellSwitcher(connection, graph.phone.pixelOfficeEnabled)
    }
    val shellMode = switcher.setPixelOfficeEnabled(graph.phone.pixelOfficeEnabled)
    // 连接详情（android-connection-status-compact）：开关提到外壳分支之外，经典壳与像素壳共用同一对话框
    var showConnectionDetails by remember { mutableStateOf(false) }
    LaunchedEffect(shellMode) {
        connection.logPixelConnEvent("mode_${shellMode.name}")
    }
    if (shellMode == work.keepwriting.core.PixelShellMode.PIXEL) {
        PixelOfficeScreen(
            connection = connection,
            snackbarHostState = snackbarHostState,
            onOpenSettings = onOpenSettings,
            onExitPixel = { graph.phone.choosePixelOfficeEnabled(false) },
            onOpenConnectionDetails = { showConnectionDetails = true },
        )
    } else {
        ShellScaffold(
            connection = connection,
            snackbarHostState = snackbarHostState,
            onOpenSettings = onOpenSettings,
            onOpenConnectionDetails = { showConnectionDetails = true },
        )
    }
    if (showConnectionDetails) {
        val statusText = when {
            connection.refreshing -> stringResource(R.string.main_connecting)
            connection.status == DsbotConnection.Status.ONLINE -> stringResource(R.string.status_online)
            connection.status == DsbotConnection.Status.CONNECTING ||
                connection.status == DsbotConnection.Status.RECONNECTING -> stringResource(R.string.main_connecting)
            else -> stringResource(R.string.status_offline)
        }
        ConnectionDetailsDialog(
            statusText = statusText,
            cleanUrlText = connection.cleanUrlText,
            offlineNotice = connection.offlineNotice,
            queuedSends = connection.queuedSends,
            versionBanner = connection.versionBanner,
            versionBannerDismissed = connection.versionBannerDismissed,
            route = if (connection.atHome) routeText(graph.homeRoute) else null,
            routeNotes = listOf(preferenceNote(graph.homeRoutePreference)) + routeFailureTexts(graph.homeRoute),
            onAutoRoute = if (offersAutoRoute(graph.homeRoutePreference)) ({ graph.setHomeRoutePreference(RoutePreference.AUTO) }) else null,
            problem = connection.homeProblem?.let { p ->
                val (label, run) = homeProblemAction(p, connection, onOpenSettings)
                Triple(homeProblemText(p).toList().joinToString(tr("。", ". ")), label) { showConnectionDetails = false; run() }
            },
            onRetry = {
                showConnectionDetails = false
                connection.retry()
            },
            onChangeAddress = {
                showConnectionDetails = false
                onOpenSettings()
            },
            onDismissVersionBanner = { connection.dismissVersionBanner() },
            onDismiss = { showConnectionDetails = false },
        )
    }
    // 隧道联动（tunnel-gated-tailnet-load）：tailnet 目标在等待面板下、隧道连上后自动继续
    val tunnelState = graph.tunnel.state
    LaunchedEffect(tunnelState) {
        val clean = graph.cleanUrl ?: return@LaunchedEffect
        if (tunnelState == TunnelStateMachine.State.CONNECTED) {
            // 更新检查曾因隧道未就绪而失败：连上后自动补查（tailnet 更新源）
            graph.updates.onTunnelConnected()
            if (graph.needsTunnel(clean)) {
                connection.retry()
            }
        }
    }
    // 设置页保存（requestReload 递增 reloadTick）后重新走连接流程
    LaunchedEffect(graph.reloadTick) {
        if (graph.reloadTick > 0) connection.retry()
    }
    BackHandler(enabled = connection.page !is ShellPage.Team) { connection.goBack() }
    LaunchedEffect(graph.configState) {
        if (graph.configState != AppGraph.ConfigState.Ready) onNeedSetup()
    }
}

    /** 返回栈页面：团队页为根；聊天页带目标 id；详情面板带目标 id。 */
    sealed interface ShellPage {
        data object Team : ShellPage
        data class Chat(val targetId: String) : ShellPage
        data class Details(val targetId: String) : ShellPage
        /** 新建 Bot（dsbot-bot-manage）。 */
        data object NewBot : ShellPage
        /** 新建群聊（dsbot-group-manage）。 */
        data object NewRoom : ShellPage
        /** 团队的 DSH Agent 聊天（dsbot-member-agents）。 */
        data class AgentChat(val agentId: String) : ShellPage
        /** 记忆页与记忆历史（dsbot-memory）。 */
        data class Memory(val owner: work.keepwriting.core.MemoryPanel.Owner, val title: String) : ShellPage
        data class MemoryHistory(val owner: work.keepwriting.core.MemoryPanel.Owner) : ShellPage
        /** 团队偏好（dsbot-prefs-theme）。 */
        data object TeamPrefs : ShellPage
        /** 代审批记录（dsbot043-approval-review）：全队、单 Bot 或单群的审计列表。 */
        data class ApprovalReviews(val filter: work.keepwriting.core.ApprovalReview.Filter) : ShellPage
        /** 分组管理（dsbot-sidebar-sections）。 */
        data object SectionsManage : ShellPage
        /** 保留关闭的已删除私有 Bot（dsbot-bot-manage）。 */
        data object PrivateArchives : ShellPage
        /** 头像库，为某个 Bot 选照片（dsbot-avatars）。 */
        data class AvatarLibrary(val botId: String, val roomId: String? = null) : ShellPage
        /** 工作文件夹选择（dsbot-folders）。 */
        data class FolderPick(val target: FolderTarget) : ShellPage
        /** Bot 浏览器页（dsbot-bot-browser）。 */
        data class BotBrowser(val botId: String) : ShellPage
        /** 团队能力库（dsbot-capabilities）。 */
        data object Capabilities : ShellPage
        /** 新增（name=null）或编辑一项能力。 */
        data class CapabilityEdit(val name: String?) : ShellPage
        /** 单个 Bot 的能力页。 */
        data class BotCapabilities(val botId: String) : ShellPage
        /** 连接器列表（dsbot-connectors-mail）。 */
        data object Connectors : ShellPage
        /** 某个连接器的详情与登录。 */
        data class ConnectorDetail(val id: String) : ShellPage
        /** 添加其他 MCP 服务器。 */
        data object ConnectorAdd : ShellPage
        /** 邮箱账号与发送规则。 */
        data object Mailbox : ShellPage
        /** IM 接入（dsbot-im-bridges）。 */
        data object Im : ShellPage
        /** 添加某平台的 IM 机器人。 */
        data class ImAdd(val platform: String) : ShellPage
        /** 某个 IM 机器人的详情。 */
        data class ImDetail(val id: String) : ShellPage
        /** 本地 Agent（dsbot-local-agents）。 */
        data object LocalAgents : ShellPage
        /** 模型与服务商（dsbot-models-providers）。 */
        data object ModelProviders : ShellPage
        /** 新增服务商。 */
        data object ProviderAdd : ShellPage
        /** Bot 模型批量切换。 */
        data object BotModels : ShellPage
        /** DeepSeek 服务（dsbot-deepseek-services）：识图 OCR、朗读 TTS 与音色试听、听写 ASR 状态。 */
        data object DeepSeekServices : ShellPage
        /** 定时任务（dsbot-schedules）；[owner] 非空时只显示该 Bot 的任务。 */
        data class Schedules(val owner: String?) : ShellPage
        /** 新建定时任务；[start] 为预选的 Bot 或群聊。 */
        data class ScheduleCreate(val start: String?) : ShellPage
        /** 密钥设置与落盘加密（dsbot-secrets-settings）。 */
        data object Secrets : ShellPage
        /** 电脑操控设置（dsbot-computer-settings）：总开关、操控组件、macOS 权限、各 Bot 级别与应用授权。 */
        data object ComputerSettings : ShellPage
        /** MCP 访问（dsbot-mcp-access）：开关与端口、外部客户端令牌与可访问范围。 */
        data object McpAccess : ShellPage
        /** 外部 API（dsbot043-api-access）：0.4.3 统一 API 网关状态、令牌与审计（取代 MCP 访问）。 */
        data object ApiAccess : ShellPage
        /** 用量（dsbot-usage）：[focus] 为 owner:<key> 或 model:<key> 时为该对象的详情；带上一页的范围与分组方式。 */
        data class Usage(val focus: String?, val range: work.keepwriting.core.Usage.Range? = null, val by: work.keepwriting.core.Usage.By = work.keepwriting.core.Usage.By.BOT) : ShellPage
        /** 关于 DS Bot：远端版本、基准比对与更新（dsbot-system-about）。 */
        data object AboutDsBot : ShellPage
        /** 反馈与诊断：远端诊断报告、错误日志与清理（dsbot-system-about）。 */
        data object DsbotDiagnostics : ShellPage
        /** Bot 后台任务详情（dsbot-bot-task-detail）：从私聊后台任务条进入，分页看步骤与输出并可向运行中任务追问。 */
        data class BotTaskDetail(val botId: String, val taskId: String) : ShellPage
        /** 群内搜索（dsbot-group-search）：从群聊页进入，搜索群历史消息并查看命中详情。 */
        data class GroupSearch(val roomId: String) : ShellPage
        /** 群共享待办与任务看板（dsbot-room-todos-tasks）：从群聊页工具行进入。 */
        data class RoomBoard(val roomId: String) : ShellPage
        /** Settings 概览页（dsbot-settings-overview）：团队状态汇总与各原生设置子页跳转。 */
        data object SettingsOverview : ShellPage
        /** 0.4.3 统一收件箱页（dsbot043-inbox）：全团队待处理事项分组与跳转。 */
        data object Inbox : ShellPage
    }

@Composable
private fun ShellScaffold(
    connection: NativeShellConnection,
    snackbarHostState: androidx.compose.material3.SnackbarHostState,
    onOpenSettings: () -> Unit,
    onOpenConnectionDetails: () -> Unit,
) {
    var showSidePanel by remember { mutableStateOf(false) }
    val reducedMotion = rememberReducedMotion()
    val colors = work.keepwriting.dshanywhere.ui.theme.AppColors()
    val openSideChatForCurrent: () -> Unit = {
        val current = connection.page as? ShellPage.Chat
        val entry = current?.let { p ->
            connection.team?.sections.orEmpty().flatMap { it.entries }.firstOrNull { it.id == p.targetId }
        }
        val sid = entry?.sessionId
        if (sid != null) {
            connection.sideChatController.snapshotProvider = {
                connection.chatController.rows
                    .mapNotNull { r -> (r.item as? work.keepwriting.core.ChatRender.Item.Message)?.let { m -> m.fromUser to m.markdown } }
            }
            connection.sideChatController.open(sid)
            showSidePanel = true
        } else {
            connection.sideChatController.postNoticeStatic(tr("会话信息不可用，无法侧问", "Session info unavailable, cannot open side chat"))
        }
    }
    // 外壳统一顶栏（android-shell-scaffold）：Scaffold 承接内边距（含状态栏），设置/刷新与状态收进顶栏
    androidx.compose.material3.Scaffold(
        modifier = Modifier.fillMaxSize(),
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            ShellTopBar(
                connection = connection,
                onOpenSettings = onOpenSettings,
                onOpenSideChat = openSideChatForCurrent,
                onOpenConnectionDetails = onOpenConnectionDetails,
            )
        },
        snackbarHost = { androidx.compose.material3.SnackbarHost(snackbarHostState) },
    ) { padding ->
        Column(modifier = Modifier.fillMaxSize().padding(padding)) {
            // 版本不一致不再占整行：顶栏紧凑提示标记 + 连接详情（android-connection-status-compact）
            // 离线查看（offline-viewing）：不可达但有缓存内容时内容留在原处；连接状态只在顶栏状态胶囊里，
            // 原因、地址、检查提示与修改地址收进连接详情（android-connection-status-compact）
            Box(modifier = Modifier.weight(1f)) {
                ShellRouter(connection = connection, onOpenSettings = onOpenSettings, onOpenSideChat = { showSidePanel = true })
                // 应用内提醒横幅改为顶部悬浮叠层：出现/自动收起绝不挤压或抖动聊天滚动位置
                val activeNotice = connection.noticeBanner
                activeNotice?.let { notice ->
                    androidx.compose.runtime.LaunchedEffect(notice.id) {
                        kotlinx.coroutines.delay(NOTICE_BANNER_MS)
                        connection.dismissNotice(notice.id)
                    }
                }
                androidx.compose.animation.AnimatedVisibility(
                    visible = activeNotice != null,
                    enter = if (reducedMotion) androidx.compose.animation.fadeIn() else androidx.compose.animation.fadeIn() + androidx.compose.animation.slideInVertically { -it },
                    exit = if (reducedMotion) androidx.compose.animation.fadeOut() else androidx.compose.animation.fadeOut() + androidx.compose.animation.slideOutVertically { -it },
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                ) {
                    activeNotice?.let { notice ->
                        androidx.compose.material3.Surface(
                            color = MaterialTheme.colorScheme.surfaceContainer,
                            shape = androidx.compose.foundation.shape.RoundedCornerShape(16.dp),
                            border = androidx.compose.foundation.BorderStroke(1.dp, colors.cardBorder),
                            shadowElevation = 6.dp,
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { connection.openNotice(notice) },
                        ) {
                            Text(
                                Notices.banner(notice.notice),
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurface,
                                maxLines = 2,
                                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 11.dp),
                            )
                        }
                    }
                }
            }
        }
    }
    if (showSidePanel) {
        SideChatPanel(controller = connection.sideChatController, onDismiss = { showSidePanel = false })
    }
}

/**
 * 连接编排器：把 DsbotConnection 的动作落到 NativeSession/HttpSocket/DialProbe 并把
 * 结果喂回状态机。**探测/建会话/gate/退避串行跑在单线程 executor；state 请求的网络在专用单线程
 * [stateFetchWorker] 上执行、应答回投 executor 应用（fix-android-state-fetch-off-executor）**
 * （评审修复：裸线程的竞态面——pendingRawUrl 双消费、退避打断健康订阅、状态可见性）；
 * feed 订阅自身长阻塞，放独立线程并持代际令牌（[feedGeneration]），被取代/停止时
 * 靠 stop 谓词与读超时（≤30s）自然收尾。
 * [headless] 为真是后台同步用的无界面连接（background-sync）：同一条流水线，但不开 SSE 长连接、不起前台轮询、
 * 不碰页面与界面状态，入口是 [runHeadlessSync]；默认 false，前台行为不变。
 */
class NativeShellConnection(private val graph: AppGraph, private val headless: Boolean = false) :
    DsbotConnection.Listener,
    FeedSync.Listener,
    work.keepwriting.core.PixelSwitchableConnection {
    private val debugFeedOpenCount = java.util.concurrent.atomic.AtomicInteger(0)
    private val debugHandshakeCount = java.util.concurrent.atomic.AtomicInteger(0)

    internal fun logPixelConnEvent(event: String) {
        if (BuildConfig.DEBUG) {
            android.util.Log.d(
                "DshPixelConn",
                "event=$event feedOpenCount=${debugFeedOpenCount.get()} handshakeCount=${debugHandshakeCount.get()}"
            )
        }
    }

    /**
     * 对话内链接打开（主线程调用）：http(s) 走系统浏览器；无 scheme 的服务器本地路径
     * （Bot 常发的 /home/…/xxx.mp4 形态）经 /api/file?path= 以会话 cookie 取字节——
     * 真实 dsh 先以查询串 Location（"?path=…&v=版本"）做版本重定向再出字节，跟随后
     * 交系统应用打开（视频出播放器等）。长按链接 [chooser]=true 时经「选择打开方式」
     * 选择器由用户挑应用。失败在群/私聊 notice 提示。
     */
    fun openChatLink(context: android.content.Context, url: String, chooser: Boolean = false) {
        if (url.startsWith("http://") || url.startsWith("https://")) {
            runCatching {
                val view = android.content.Intent(
                    android.content.Intent.ACTION_VIEW,
                    android.net.Uri.parse(url),
                ).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(
                    if (chooser) android.content.Intent.createChooser(view, tr("选择打开方式", "Open with"))
                        .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK) else view,
                )
            }
            return
        }
        if (!url.startsWith("/")) return
        executor.execute {
            val clean = graph.cleanUrl
            if (clean == null) {
                chatController.postNotice(tr("会话信息不可用，无法打开文件", "Session info unavailable, cannot open the file"))
                return@execute
            }
            var next = work.keepwriting.core.DsbotApi.url(clean, "/api/file") +
                "?path=" + java.net.URLEncoder.encode(url, "UTF-8")
            var res: work.keepwriting.core.HttpSocket.Response? = null
            // /api/file 先以查询串 Location（"?path=…&v=版本"）做一次版本重定向再出
            // 字节（dsh-api-session-controller 的 serveFile）；Location 统一经
            // HttpLocation 归并，跟随次数封顶防循环。
            for (hop in 0..2) {
                res = runCatching { graph.nativeSession.apiRequest("GET", next, null, null) }.getOrNull()
                    ?: break
                if (res.status !in 301..308) break
                val loc = res.header("Location")
                    ?.let { work.keepwriting.core.HttpLocation.resolve(next, it) }
                if (loc == null) break
                next = loc
            }
            if (res == null || res.status != 200) {
                val code = res?.status
                val reason = when (code) {
                    null -> tr("网络错误", "Network error")
                    401 -> tr("会话已过期，请重连后重试", "Session expired. Reconnect and try again")
                    403 -> tr("服务器拒绝访问该文件", "The server denied access to this file")
                    404 -> tr("文件不存在或已被移动", "The file does not exist or was moved")
                    413 -> tr("文件超过服务器大小限制（50MB）", "The file exceeds the server size limit (50 MB)")
                    else -> tr("文件获取失败（$code）", "Could not get the file ($code)")
                }
                chatController.postNotice(reason)
                roomChatController.postNotice(reason)
                return@execute
            }
            val name = url.substringAfterLast('/').ifEmpty { "file" }
            val opened = AttachmentOpen.openWith(context, name, res.body, chooser)
            if (!opened) chatController.postNotice(tr("没有应用能打开 $name", "No app can open $name"))
        }
    }
    var status by mutableStateOf(DsbotConnection.Status.CONNECTING)
        private set
    var versionBanner by mutableStateOf<Pair<String, String>?>(null)
        private set
    var versionBannerDismissed by mutableStateOf(false)
        private set

    /**
     * 远端能力集合（dsbot-baseline-0310 的 capability-handshake）：连接时读 hello，feed
     * 首帧 hello 的 boot 变化（服务重启）时重读。本里程碑新增功能的入口一律以
     * capabilities.has(…) 判定；LEGACY（0.3.6 无 hello 或读取失败）只隐藏新能力，
     * 既有私聊/群聊/卡片/附件/Side chat 入口不经此门控。
     */
    var capabilities by mutableStateOf(Capabilities.LEGACY)
        private set
    /** 外壳导航（android-shell-scaffold）：返回栈纯逻辑在 core.NavStack，纯导航 open* 收口于此。 */
    val navigator = ShellNavigator()

    /** Snackbar 通道（android-state-feedback）：成功/信息类一次性提示；任意线程投递、主线程入队，ShellScaffold 消费。 */
    val snackbars = androidx.compose.runtime.mutableStateListOf<String>()

    /** 手动刷新进行中（android-state-feedback）：retry 置真，state 上屏、错误面板或隧道面板出现即假；
     * 会话失效/被拒面板不经这些路径，停留在真直至下次 state 上屏——彼时页面已换、指示不可见，影响有界。 */
    var refreshing by mutableStateOf(false)
        private set

    fun postSnackbar(text: String) {
        mainHandler.post { snackbars.add(text) }
    }

    val page: ShellPage get() = navigator.page
    var errorMessage by mutableStateOf<String?>(null)
        private set
    var tunnelPanel by mutableStateOf<TunnelPanelData?>(null)
        private set

    /**
     * 不可达期间的信息（offline-viewing）：干净地址与按原因分类的说明，离线提示条与聊天页的离线提示据此显示；
     * null 表示不在不可达期间。没有可看的内容时仍由 [errorMessage] 显示本地错误页。
     */
    var offlineNotice by mutableStateOf<OfflineNotice?>(null)
        private set
    val cleanUrlText: String get() = graph.cleanUrl ?: ""

    /** Activity 是否处于前台可见（RESUMED；主线程写）：只在可见时标记已读（dsbot-read-state）。 */
    var resumed by mutableStateOf(false)

    /** 设置页叠在外壳上（主线程写）：此时聊天页不可见，不标记已读。 */
    var covered by mutableStateOf(false)

    /** 已读按 harness 主机分开：scheme://host:port（不含 token）。组合期读取即随地址变化重组。 */
    val readHost: String? get() = work.keepwriting.core.ReadState.hostKey(graph.cleanUrl)

    /** 标记已读（主线程）：只前移，非正数忽略。主机由调用方在组合期取得并作为效果键。 */
    fun markRead(host: String, id: String, at: Long) = graph.readStore.mark(host, id, at)

    fun seedRead(host: String, lastAts: Map<String, Long?>) = graph.readStore.seed(host, lastAts)

    /** 团队页未读点：组合期间调用即订阅已读状态。 */
    fun isUnread(e: TeamHome.Entry, open: Boolean): Boolean = graph.readStore.isUnread(readHost, e.id, e.lastAt, open)

    /** 团队页条目一键已读（android-team-home）：条目带 lastAt 用之，缺失按当前时间。主线程。 */
    fun markEntryRead(e: TeamHome.Entry) {
        val host = readHost ?: return
        markRead(host, e.id, e.lastAt ?: System.currentTimeMillis())
    }

    /** 团队页置顶/取消置顶（android-team-home）：经 set-flags {id, pinned}，与移入分组同一执行通道。 */
    fun setEntryPinned(entryId: String, pinned: Boolean, onError: (String) -> Unit) =
        manageAction("pin:$entryId", "set-flags", work.keepwriting.core.TeamSections.Requests.pin(entryId, pinned), {}, onError)

    /** 团队页列表状态上提（android-team-home）：滚动位置与搜索词在进出聊天间保持，页面重组不重置。 */
    val teamListState = androidx.compose.foundation.lazy.LazyListState()

    /** 顶栏触发当前聊天页内置弹窗的一次性计数信号（私聊旧分段 / 群目标 / Agent 会话菜单）。 */
    var botPartsDialogSignal by mutableStateOf(0)
        private set
    var roomGoalDialogSignal by mutableStateOf(0)
        private set
    var agentMenuDialogSignal by mutableStateOf(0)
        private set

    fun triggerBotPartsDialog() { botPartsDialogSignal++ }
    fun triggerRoomGoalDialog() { roomGoalDialogSignal++ }
    fun triggerAgentMenuDialog() { agentMenuDialogSignal++ }

    var teamQuery by mutableStateOf("")
        private set

    /** 消息搜索命中（offline-search）：按当前查询词从本地索引归并发布（聊天名 + 片段），查询清空即清掉。 */
    var messageHits by mutableStateOf<List<MessageIndex.Hit>>(emptyList())
        private set

    /** 搜索代际：查询一变即作废未到点或在途的搜索，迟到的结果不发布。 */
    private val searchGeneration = AtomicLong(0)

    fun updateTeamQuery(q: String) {
        teamQuery = q
        scheduleMessageSearch(q)
    }

    /**
     * 查询变化后防抖 150ms 再查（offline-search）：定时到点把查询交给读线程——只查本地消息索引、
     * 不发网络请求，在线与离线一致；命中回 executor 与当前团队 / DSH Agent 归并后发布。
     */
    private fun scheduleMessageSearch(q: String) {
        val generation = searchGeneration.incrementAndGet()
        val trimmed = q.trim()
        if (trimmed.isEmpty()) {
            messageHits = emptyList()
            return
        }
        runCatching {
            scheduler.schedule({
                if (stopped || searchGeneration.get() != generation) return@schedule
                readExecutor.execute { searchOfflineMessages(generation, trimmed) }
            }, SEARCH_DEBOUNCE_MS, TimeUnit.MILLISECONDS)
        }
    }

    /** 本地消息搜索（读线程执行）：当前源的索引行查回后交 executor 归并发布；stale 结果丢弃。 */
    private fun searchOfflineMessages(generation: Long, query: String) {
        val origin = graph.cleanUrl?.let { offline.originOf(it) }
        val rows = if (origin == null) emptyList() else offline.searchMessages(origin, query)
        runCatching {
            executor.execute {
                if (stopped || searchGeneration.get() != generation) return@execute
                if (teamQuery.trim() != query) return@execute
                val currentTeam = team
                messageHits = if (currentTeam == null) {
                    emptyList()
                } else {
                    val agents = if (capabilities.has(work.keepwriting.core.DshAgents.CAPABILITY)) {
                        work.keepwriting.core.DshAgents.agents(stateSnapshot?.raw)
                    } else {
                        emptyList()
                    }
                    MessageIndex.hits(rows, query, currentTeam, agents)
                }
            }
        }
    }

    /** 最近一次同步的团队视图（团队页渲染输入；feed 事件驱动的刷新经 onStateFetched 流经此处）。 */
    var team by mutableStateOf<TeamHome.Team?>(null)
        private set

    /** 最近一次全量/合并 state（增量合并的基底）。 */
    private var lastState: DsbotModels.State? = null

    /** 语言切换后按新语言重组装团队列表（缺省分组名与待办摘要在组装时取文案；dsbot-phone-prefs）。 */
    fun relocalize() {
        executor.execute { lastState?.let { team = TeamHome.assemble(it) } }
    }

    /**
     * 可观察的最近 state 快照（dsbot-chat-bars-0310）：与 lastState 同步写入，聊天页据此用
     * core 的 ChatBars 派生任务条、电脑操作请求、修复卡、群目标与工作短语（state 应答含 live 字段）。
     */
    var stateSnapshot by mutableStateOf<DsbotModels.State?>(null)
        private set

    /** 聊天条写操作在途键（防重复点按）：主线程登记（点按即禁用），executor 完成后移除。 */
    val barInFlight = androidx.compose.runtime.mutableStateListOf<String>()

    /**
     * 0.4.3 session-queue-update 可用性标记（dsbot043-queue-steer）：默认认为可用（ProbesQueueSteer043 实测直连 /api/bot 可达），
     * 若远端返回 Unknown endpoint / bot/forbidden 则自动降级为 false（隐藏编辑与删除，仅用 bot-steer-queue 插话）；切连新地址时重置。
     */
    var queueUpdateSupported by mutableStateOf(true)
        private set

    /**
     * 聊天条写操作（bot-stop-task、computer-app-answer、computer-stop、resume、暂停工作、排队管理与转后台），主线程调用：
     * 同键在途时直接忽略；成功后不本地改写，静默补取一次增量 state 让服务端结论尽快上屏
     * （电脑操作请求的变化不一定伴随 feed live 事件）；失败经 [onError] 给可读原因。
     */
    fun barAction(key: String, endpoint: String, payloadJson: String, onError: (String) -> Unit) {
        if (stopped || key in barInFlight) return
        barInFlight.add(key)
        val isPausedEndpoint = endpoint == "resume-work" || endpoint == "cancel-work" || endpoint == "resume-room-pause"
        val isQueueEndpoint = endpoint == work.keepwriting.core.QueueSteer.ENDPOINT_STEER_QUEUE ||
            endpoint == work.keepwriting.core.QueueSteer.ENDPOINT_QUEUE_UPDATE ||
            endpoint == work.keepwriting.core.QueueSteer.ENDPOINT_MOVE_TO_BACKGROUND
        val dispatched = runCatching {
            readOffExecutor(endpoint, payloadJson) { result ->
                var releaseDeferred = false
                try {
                    when (result) {
                        is DsbotApi.Result.Ok -> {
                            releaseDeferred = true
                            refreshStateQuietly { mainHandler.post { barInFlight.remove(key) } }
                        }
                        is DsbotApi.Result.BotError -> {
                            if (endpoint == work.keepwriting.core.QueueSteer.ENDPOINT_QUEUE_UPDATE &&
                                work.keepwriting.core.QueueSteer.isQueueUpdateUnavailable(result.code, result.message)
                            ) {
                                mainHandler.post { queueUpdateSupported = false }
                            }
                            val errText = when {
                                isPausedEndpoint -> work.keepwriting.core.PausedWork.errorMessage(result.code, result.message)
                                isQueueEndpoint -> work.keepwriting.core.QueueSteer.errorMessage(endpoint, result.code, result.message)
                                else -> work.keepwriting.core.ChatBars.actionError(result.code)
                            }
                            onError(errText)
                            if (work.keepwriting.core.PausedWork.isStale(result.code) ||
                                (isQueueEndpoint && result.code == "bot/not-found" && !work.keepwriting.core.QueueSteer.isQueueUpdateUnavailable(result.code, result.message))
                            ) {
                                releaseDeferred = true
                                refreshStateQuietly { mainHandler.post { barInFlight.remove(key) } }
                            }
                        }
                        is DsbotApi.Result.Failure -> onError(
                            when {
                                isPausedEndpoint -> work.keepwriting.core.PausedWork.errorMessage(null, null)
                                isQueueEndpoint -> work.keepwriting.core.QueueSteer.errorMessage(endpoint, null, null)
                                else -> work.keepwriting.core.ChatBars.actionError("network")
                            },
                        )
                    }
                } finally {
                    if (!releaseDeferred) mainHandler.post { barInFlight.remove(key) }
                }
            }
        }
        if (dispatched.isFailure) barInFlight.remove(key)
    }

    /**
     * 聊天控制器（dsbot-bot-chat）：api 闭包投递到 executor 串行执行后回调——
     * 控制器在主线程调起（LaunchedEffect/onClick），同步网络会触发
     * NetworkOnMainThreadException 被吞成静默失败。
     */
    val chatController: ChatController by lazy {
        ChatController(
            api = { endpoint, payloadJson, onResult ->
                // 停靠区的邮件发送卡等慢端点（SMTP 最长约 2 分钟）：在读线程以长读超时发出，不占状态 executor
                if (isSlowEndpoint(endpoint)) readOffExecutor(endpoint, payloadJson, onResult)
                else executor.execute {
                    val clean = graph.cleanUrl
                    val result = if (clean == null) {
                        DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK)
                    } else {
                        try {
                            val res = graph.nativeSession.apiRequest(
                                "POST", DsbotApi.url(clean, "/api/bot"),
                                "application/json", DsbotApi.buildRequest(endpoint, payloadJson).toByteArray(),
                            )
                            DsbotApi.parseResponse(res.status, res.bodyText())
                        } catch (_: Exception) {
                            DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK)
                        }
                    }
                    onResult(result)
                }
            },
            execute = { r -> executor.execute(r) },
            upload = { sessionId, name, mediaType, bytes, onResult ->
                executor.execute { uploadAttachment(sessionId, name, mediaType, bytes, onResult) }
            },
            muxCall = { endpoint, requestJson, onResult ->
                executor.execute { muxCall(endpoint, requestJson, onResult) }
            },
            onLoadFailure = { code -> graph.diagnostics.recordChatLoadError("bot", code) },
            hostOf = { cacheHost() },
            readApi = ::readOffExecutor,
            readCachedFirst = readCachedFirst,
            readCachedEarlier = readCachedEarlier,
            readingAnchors = graph.readingAnchors,
            stageUpload = ::stageUpload,
            // 0.4.7 二进制上传（dsbot047-send-idempotency）：通道始终注入，是否启用由控制器在发送时按当前 imageLimits 判定（fix-android-connection-state-guards）
            binaryUpload = ::binaryUploadChannel,
            attachmentMode = { work.keepwriting.core.StagedAttachments.modeOf(stateSnapshot?.raw, capabilities) },
            imageLimits = { work.keepwriting.core.StagedAttachments.effectiveLimits(stateSnapshot?.raw) },
            onStateRefresh = ::refreshStateQuietly,
            // 离线查看时发送的文字消息进离线队列，联网后由这里的补发循环补发（chat-offline-send-queue）
            sendQueue = sendQueueAccess,
            // 发送触发重连（android-reconnect-deadends）：离线入队成功、在线发送遇网络失败都立即做一次连接检查
            onOfflineQueued = ::nudgeReconnect,
            onSendNetworkFailure = ::nudgeReconnect,
            // 纯文字发送失败退回草稿（chat-draft-persistence）：控制器从发送箱移除该行后把文字与待复用 requestId 写回本机草稿
            onRestoreDraft = { k, t, r -> graph.phone.restoreChatDraft(k, t, r) },
            retryBlockedByPendingState = ::retryBlockedByPendingState,
        )
    }

    /** 写操作成功后的静默 state 补拉（网络在 readExecutor，合并在 executor），刷新 failures/sessionMissing/sessionId/queue/canBackground；无论成败均触发 [onDone]。 */
    private fun refreshStateQuietly(onDone: (() -> Unit)? = null) {
        if (stopped) {
            onDone?.invoke()
            return
        }
        val base = lastState
        // 连接代际（fix-android-connection-state-guards）：在派发前取，回投时据此丢弃旧周期的迟到应答
        val generation = probeGeneration.get()
        val queued = runCatching {
            readExecutor.execute {
                if (stopped) {
                    onDone?.invoke()
                    return@execute
                }
                val parsed = requestState(base?.revision, base?.liveKey)
                if (parsed == null || stopped) {
                    onDone?.invoke()
                    return@execute
                }
                val posted = runCatching {
                    executor.execute {
                        try {
                            if (!stopped) applyStateResult(parsed, quiet = true, generation)
                        } finally {
                            onDone?.invoke()
                        }
                    }
                }
                if (posted.isFailure) onDone?.invoke()
            }
        }
        if (queued.isFailure) onDone?.invoke()
    }

    /**
     * DSH Agent 聊天控制器（dsbot-member-agents）：agent-chat 读取、stop-agent、不标已读；Agent 会话没有 stream/message 推送，
     * 由 applyStateResult（live/revision 与兜底轮询）刷新。
     */
    val agentChatController: ChatController by lazy {
        ChatController(
            api = { endpoint, payloadJson, onResult -> executor.execute { onResult(postBot(endpoint, payloadJson)) } },
            execute = { r -> executor.execute(r) },
            onLoadFailure = { code -> graph.diagnostics.recordChatLoadError("agent", code) },
            hostOf = { cacheHost() },
            readApi = ::readOffExecutor,
            readCachedFirst = readCachedFirst,
            readCachedEarlier = readCachedEarlier,
            readingAnchors = graph.readingAnchors,
            agent = true,
            onStateRefresh = ::refreshStateQuietly,
            // 离线查看时发送的文字消息进离线队列，联网后由这里的补发循环补发（chat-offline-send-queue）
            sendQueue = sendQueueAccess,
            // 发送触发重连（android-reconnect-deadends）：离线入队成功、在线发送遇网络失败都立即做一次连接检查
            onOfflineQueued = ::nudgeReconnect,
            onSendNetworkFailure = ::nudgeReconnect,
            // 纯文字发送失败退回草稿（chat-draft-persistence）：控制器从发送箱移除该行后把文字与待复用 requestId 写回本机草稿
            onRestoreDraft = { k, t, r -> graph.phone.restoreChatDraft(k, t, r) },
            retryBlockedByPendingState = ::retryBlockedByPendingState,
        )
    }

    /** 上次触发 Agent 聊天重读时的 (revision, 该 Agent 的 live 工作项)；只在它变化或兜底轮询时重读。executor 线程读写。 */
    private var agentSignal: String? = null

    /**
     * Agent 会话没有 stream/message（dsbot-member-agents）：state 应用后（executor 线程）按需重读打开中的 Agent 聊天——
     * revision 变化、该 Agent 的 work.agents 项变化（回复正在此时出现）或兜底轮询/写后补取（[quiet]）时才读，其他 Bot 的
     * live 不触发；Agent 已不在 state 里（本机或别处移除）则不再读取并回到团队页（仍停留在该页时）。
     */
    private fun refreshAgentChat(quiet: Boolean) {
        val current = page as? ShellPage.AgentChat ?: return
        if (!inForeground) return
        val raw = stateSnapshot?.raw ?: return
        if (work.keepwriting.core.DshAgents.agentOf(raw, current.agentId) == null) {
            mainHandler.post { if (page == current) goHome() }
            return
        }
        val agentWork = ((raw.members["work"] as? work.keepwriting.core.Json.Value.Object)?.members?.get("agents") as? work.keepwriting.core.Json.Value.Object)?.members?.get(current.agentId)
        val signal = (lastState?.revision ?: "") + "|" + (agentWork?.let { work.keepwriting.core.Json.encode(it) } ?: "-")
        if (signal == agentSignal && !quiet) return
        agentSignal = signal
        agentChatController.pollRefresh()
    }

    fun openAgentChat(id: String) = navigator.enterAgentChat(id)

    /** 附件上传（dsbot-attachments）：POST /api/session/uploadFileBinary（octet-stream）。 */
    private fun uploadAttachment(
        sessionId: String,
        name: String,
        mediaType: String?,
        bytes: ByteArray,
        onResult: (DsbotApi.Result) -> Unit,
    ) {
        val clean = graph.cleanUrl
        if (clean == null) {
            onResult(DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK))
            return
        }
        try {
            val query = buildString {
                append("?sessionId=").append(java.net.URLEncoder.encode(sessionId, "UTF-8"))
                append("&name=").append(java.net.URLEncoder.encode(name, "UTF-8"))
                if (mediaType != null) append("&mediaType=").append(java.net.URLEncoder.encode(mediaType, "UTF-8"))
            }
            val res = graph.nativeSession.apiRequest(
                "POST", DsbotApi.url(clean, "/api/session/uploadFileBinary") + query,
                "application/octet-stream", bytes,
            )
            onResult(DsbotApi.parseResponse(res.status, res.bodyText()))
        } catch (_: Exception) {
            onResult(DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK))
        }
    }

    /**
     * dsh unary RPC（dsbot-attachments）：POST 到 /api/ 加 endpoint 的 client-request
     * 信封（0.3.5 实测——session/prompt 与 session/attachment 都是 unary，stream 载体
     * open 帧会被拒 gateway/signature-invalid；早期「附件必须 WebSocket」的 spike 结论
     * 对 0.3.5 不成立，HTTP 网关已注册 session 族方法）。
     */
    private fun muxCall(endpoint: String, requestJson: String, onResult: (work.keepwriting.core.DshMux.Result) -> Unit) {
        val clean = graph.cleanUrl
        if (clean == null) {
            onResult(work.keepwriting.core.DshMux.Result.Err("gateway/closed", tr("未连接", "Not connected")))
            return
        }
        try {
            val rpcId = java.util.UUID.randomUUID().toString()
            val body = work.keepwriting.core.AttachmentMessages.clientRequest(rpcId, endpoint, requestJson)
            val res = graph.nativeSession.apiRequest(
                "POST", DsbotApi.url(clean, "/api/$endpoint"),
                "application/json", body.toByteArray(Charsets.UTF_8),
            )
            val parsed = work.keepwriting.core.AttachmentMessages.parseServerResponse(res.bodyText())
            onResult(parsed ?: work.keepwriting.core.DshMux.Result.Err("gateway/protocol", tr("server-response 无法解析", "server-response could not be read")))
        } catch (e: Exception) {
            onResult(work.keepwriting.core.DshMux.Result.Err("gateway/closed", e.javaClass.simpleName))
        }
    }

    /** 群聊控制器（dsbot-group-chat）：同一 executor 收敛与 rpc 通道。 */
    val roomChatController: RoomChatController by lazy {
        RoomChatController(
            api = { endpoint, payloadJson, onResult ->
                executor.execute {
                    val clean = graph.cleanUrl
                    val result = if (clean == null) {
                        DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK)
                    } else {
                        try {
                            val res = graph.nativeSession.apiRequest(
                                "POST", DsbotApi.url(clean, "/api/bot"),
                                "application/json", DsbotApi.buildRequest(endpoint, payloadJson).toByteArray(),
                            )
                            DsbotApi.parseResponse(res.status, res.bodyText())
                        } catch (_: Exception) {
                            DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK)
                        }
                    }
                    onResult(result)
                }
            },
            execute = { r -> executor.execute(r) },
            rpcCall = { endpoint, requestJson, onResult ->
                executor.execute { muxCall(endpoint, requestJson, onResult) }
            },
            upload = { sessionId, name, mediaType, bytes, onResult ->
                executor.execute { uploadAttachment(sessionId, name, mediaType, bytes, onResult) }
            },
            onLoadFailure = { code -> graph.diagnostics.recordChatLoadError("room", code) },
            onInfo = ::postSnackbar,
            hostOf = { cacheHost() },
            readApi = ::readOffExecutor,
            readCachedFirst = readCachedFirst,
            readCachedEarlier = readCachedEarlier,
            readingAnchors = graph.readingAnchors,
            stageUpload = ::stageUpload,
            // 0.4.7 二进制上传（dsbot047-send-idempotency）：通道始终注入，是否启用由控制器在发送时按当前 imageLimits 判定（fix-android-connection-state-guards）
            binaryUpload = ::binaryUploadChannel,
            attachmentMode = { work.keepwriting.core.StagedAttachments.modeOf(stateSnapshot?.raw, capabilities) },
            imageLimits = { work.keepwriting.core.StagedAttachments.effectiveLimits(stateSnapshot?.raw) },
            onStateRefresh = ::refreshStateQuietly,
            // 离线查看时发送的文字消息进离线队列，联网后由这里的补发循环补发（chat-offline-send-queue）
            sendQueue = sendQueueAccess,
            // 发送触发重连（android-reconnect-deadends）：离线入队成功、在线发送遇网络失败都立即做一次连接检查
            onOfflineQueued = ::nudgeReconnect,
            onSendNetworkFailure = ::nudgeReconnect,
            // 纯文字发送失败退回草稿（chat-draft-persistence）：控制器从发送箱移除该行后把文字与待复用 requestId 写回本机草稿
            onRestoreDraft = { k, t, r -> graph.phone.restoreChatDraft(k, t, r) },
            retryBlockedByPendingState = ::retryBlockedByPendingState,
        )
    }

    /** Side chat 控制器（dsbot-side-chat）：独立 rows/流式/会话，feed 按 side sessionId 路由。 */
    val sideChatController: SideChatController by lazy {
        SideChatController(
            api = { endpoint, payloadJson, onResult ->
                executor.execute {
                    val clean = graph.cleanUrl
                    val result = if (clean == null) {
                        DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK)
                    } else {
                        try {
                            val res = graph.nativeSession.apiRequest(
                                "POST", DsbotApi.url(clean, "/api/bot"),
                                "application/json", DsbotApi.buildRequest(endpoint, payloadJson).toByteArray(),
                            )
                            DsbotApi.parseResponse(res.status, res.bodyText())
                        } catch (_: Exception) {
                            DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK)
                        }
                    }
                    onResult(result)
                }
            },
            execute = { r -> executor.execute(r) },
        )
    }

    /** feed 事件转发给私聊与群聊控制器（各自按 sessionId/botId 过滤）；notice 交应用内提醒；room 驱动群增量同步。 */
    private fun forwardChatEvent(event: String, dataJson: String) {
        if (event == "notice") handleNotice(dataJson)
        if (event == "room") {
            val rid = work.keepwriting.core.LiveSync.decodeRoomFeedEvent(dataJson)
            if (rid != null && (page as? ShellPage.Chat)?.targetId == rid && inForeground) {
                roomChatController.onRoomEvent(rid)
            }
        }
        if (event == "stream" || event == "message") {
            chatController.onFeedEvent(event, dataJson)
            roomChatController.onFeedEvent(event, dataJson)
            sideChatController.onFeedEvent(event, dataJson) // side 会话归属过滤在控制器内
        }
    }

    private val machine = DsbotConnection(this)
    // 各池与调度器都容忍 stop() 之后的迟到投递（fix-shell-stop-rejected-execution）：读线程、收尾中的状态任务
    // 投回已关闭的池时静默丢弃，不再在线程池线程上抛 RejectedExecutionException 杀掉进程
    private val executor = work.keepwriting.core.ShutdownTolerantExecutor(
        Executors.newSingleThreadExecutor { r -> Thread(r, "dsbot-conn").apply { isDaemon = true } },
    )
    // 退避定时独立线程：sleep 不得占据唯一 executor（复审修复：重连窗口内刷新/生命周期停摆）
    private val scheduler = java.util.concurrent.ScheduledThreadPoolExecutor(1) { r ->
        Thread(r, "dsbot-backoff").apply { isDaemon = true }
    }.apply {
        setRemoveOnCancelPolicy(true)
        rejectedExecutionHandler = work.keepwriting.core.DROP_REJECTED_TASKS
    }
    private val feedGeneration = AtomicLong(0)
    /**
     * 当前连接是否已应用过在线 state（fix-android-retry-before-first-state）。尚未就绪的情形：从未有过 state、重连后新 state
     * 未返回或未取到、离线缓存 / 换源 / 清缓存得到的内容都不算。只在 [onStatus] 离开 ONLINE 时作废——0.4.3 的 feed 约每 6 秒
     * 轮换一次（每次都走 connectFeed 并递增 [feedGeneration]），轮换不改变连接状态，不能当作「新连接」。
     * 线程约定与 [lastState] 相同：executor 线程写，守卫在 executor 上读。
     */
    private var stateReady = false
    private fun stateIsCurrent(): Boolean = lastState != null && stateReady
    /**
     * 未发送行点按重试的首份 state 守卫（fix-android-retry-before-first-state）：在线但当前连接尚未应用在线 state 时返回 true——
     * 不认领、不派发，留「未发送」并提示稍后再试；state 请求不在途就补拉一次整份 state，避免 ONLINE 却一直没有 state 时每次都被拒。
     * 非在线或已就绪返回 false，交给各入口原有的离线 / 在线流程。接入点：[retryFailed]（队列里带媒体的未发送行）与
     * ChatController / RoomChatController.retryOutbox 顶部（在线发送失败的未发送行等其余入口）；自动补发与直接发送不经这里。
     */
    private fun retryBlockedByPendingState(): Boolean {
        if (status != DsbotConnection.Status.ONLINE) return false
        if (stateIsCurrent()) return false
        if (!stateFetchRunning) fetchStateOnce(null, null, quiet = true)
        return true
    }
    // 重连专用单线程（android-reconnect-deadends）：承载 NetworkReconnectCoordinator 的全部阻塞调用
    // （探活 2 秒、隧道重建最长 65 秒），不占共享退避定时线程；scheduler 只负责到点把任务投到这里
    private val reconnectWorker = work.keepwriting.core.ShutdownTolerantExecutor(
        Executors.newSingleThreadExecutor { r -> Thread(r, "reconnect-worker").apply { isDaemon = true } },
    )
    // 前台探活的网络工作线程（fix-offline-first-display）：探活、建会话或迁移、gate、版本与能力读取都是阻塞网络 I/O，
    // 曾同步跑在唯一的状态 executor 上，showCachedTeam 的团队上屏与聊天两阶段读的 onCached 都排在它后面（慢网下
    // 缓存要等探活结束才上屏）。现在前台连接把这些网络阶段交给本线程，状态 executor 只做快速的状态应用，缓存立即上屏；
    // 无界面同步（headless）不经本线程，保持原同步路径。
    private val probeWorker = work.keepwriting.core.ShutdownTolerantExecutor(
        Executors.newSingleThreadExecutor { r -> Thread(r, "dsbot-probe").apply { isDaemon = true } },
    )
    // state 拉取的专用单线程（fix-android-state-fetch-off-executor）：state 请求可能含 30s 超时与弱网退避重试，
    // 曾同步跑在唯一的状态 executor 上，慢网下 feed 事件触发的补拉、写操作后的刷新与收尾都排在它后面。现在网络只在本线程执行，
    // 状态 executor 只做单飞登记与应答应用（见 fetchStateOnce）；不用 2 线程的聊天读取池，避免挤占聊天/媒体读取与多线程乱序
    private val stateFetchWorker = work.keepwriting.core.ShutdownTolerantExecutor(
        Executors.newSingleThreadExecutor { r -> Thread(r, "dsbot-state-fetch").apply { isDaemon = true } },
    )
    /**
     * 前台探活的代际（每个连接周期自增，应用结果前比对）：停用、退后台、手动重试与新的连接周期都会让在途的旧结果作废——
     * 迟到的旧探活不得覆盖新周期，停用后不得再回调状态。
     */
    private val probeGeneration = AtomicLong(0)
    /**
     * 「取走待建会话的地址 + 投递第二段」（[onProbeReachable]）与 [stop] 互斥：停用一旦开始就不再取地址（地址留给下一个
     * 连接），否则第二段一定入队；[stop] 对 probeWorker 只做优雅关闭，入队的第二段会把建会话跑完，只此一份的 token 地址不丢。
     */
    private val probeHandoff = Any()
    /**
     * 在途的连接前检查（home-checkin-cancel、home-checkin-cancel-all）：它可能在等用户确认身份，[stop] 在交接锁内取消并中断它，
     * 收起确认框、放掉 HomeAccess 的流程锁。每个连接周期各留一份：被新周期取代的旧检查不会自己结束（仍在等用户确认、
     * 仍占着流程锁），所以全部留着、只在提交前清掉已完成的，不覆盖仍在途的；只在交接锁内读写。只取消这些，probeWorker 仍是优雅关闭。
     */
    private val homeCheckInFuture = mutableSetOf<Future<*>>()
    /** 网络事件探测合并标记：已有一个探测任务在 reconnectWorker 上排队时，新事件只更新状态不重复投递。 */
    private val probeQueued = java.util.concurrent.atomic.AtomicBoolean(false)

    // ---- 离线查看与不可达自动重连（offline-viewing / offline-auto-reconnect / android-network-reconnect）----
    /** 离线缓存策略（core）：读应答与团队列表写进本地库，不可达时回退与回填。 */
    private val offline get() = graph.offlineCache
    /** 是否处于不可达自动重连周期内（用于抑制 CONNECTING 态闪烁）。 */
    private var offlineReconnectActive = false
    /** 不可达自动重连的代际：退到后台或恢复在线后，未到点的定时一律作废。 */
    private val offlineRetryGeneration = AtomicLong(0)
    /**
     * 离线判定的两连败闸（weak-network-chat-resilience）：三条离线入口（重试步、探活与建会话、feed 断流后的不可达确认）
     * 共用的连续网络层失败计数，首次失败只保持「重连中」，连续第 2 次才进入离线查看；探测成功、回到在线与手动重试时归零。
     * 不复用协调器的计数：它只数自己的探活，切网时还会归零；这里要跨三条入口累计，切网不清零。
     * 首败转「重连中」不走 leaveOffline，也不会清协调器的退避与连败。
     */
    private val offlineFailureGate = work.keepwriting.core.OfflineFailureGate()
    private var networkCallback: android.net.ConnectivityManager.NetworkCallback? = null
    private val reconnectCoordinator = work.keepwriting.core.NetworkReconnectCoordinator(
        tunnel = object : work.keepwriting.core.NetworkReconnectCoordinator.TunnelController {
            override fun snapshot(): work.keepwriting.core.NetworkReconnectCoordinator.TunnelSnapshot {
                val phase = when (tunnel.state) {
                    TunnelStateMachine.State.NOT_CONFIGURED -> work.keepwriting.core.NetworkReconnectCoordinator.TunnelPhase.NOT_CONFIGURED
                    TunnelStateMachine.State.NEEDS_KEY -> work.keepwriting.core.NetworkReconnectCoordinator.TunnelPhase.NEEDS_KEY
                    TunnelStateMachine.State.CONNECTING -> work.keepwriting.core.NetworkReconnectCoordinator.TunnelPhase.CONNECTING
                    TunnelStateMachine.State.CONNECTED -> work.keepwriting.core.NetworkReconnectCoordinator.TunnelPhase.CONNECTED
                    TunnelStateMachine.State.FAILED -> work.keepwriting.core.NetworkReconnectCoordinator.TunnelPhase.FAILED
                }
                return work.keepwriting.core.NetworkReconnectCoordinator.TunnelSnapshot(phase, tunnel.socksEndpoint?.addr)
            }

            override fun refreshNetworkFacts(state: work.keepwriting.core.NetworkReconnectCoordinator.NetworkState) {
                tunnel.refreshNetworkFacts(networkLost = !state.available)
            }

            override fun rebuildIfStale(): Boolean = tunnel.rebuildIfStale()
        },
        probeDialer = work.keepwriting.core.NetworkReconnectCoordinator.ProbeDialer { timeoutMs ->
            val clean = graph.cleanUrl ?: return@ProbeDialer work.keepwriting.core.NetworkReconnectCoordinator.ProbeOutcome.NetworkFailure
            // 绑定了家里电脑：网关答复了才算可达；旧入口或别的服务答 404/401 仍按连不上退避、转离线（phone-home-access）
            if (graph.home.handles(clean)) return@ProbeDialer graph.home.probe(timeoutMs)
            var loopbackSocksFailure = false
            val res = runCatching {
                DialProbe.probe(
                    clean,
                    DialProbe.Dial { h, p ->
                        try {
                            graph.nativeDial.dial(h, p, timeoutMs)
                        } catch (e: java.io.IOException) {
                            val msg = e.message
                            val isLoopbackHandshakeError = msg != null &&
                                msg.startsWith("socks5:") &&
                                !msg.startsWith("socks5: connect rejected")
                            if (isCurrentTargetTailnet() && (isLoopbackHandshakeError || e is java.net.ConnectException)) {
                                loopbackSocksFailure = true
                            }
                            throw e
                        }
                    },
                    timeoutMs = timeoutMs,
                )
            }.getOrNull()
            if (loopbackSocksFailure) {
                return@ProbeDialer work.keepwriting.core.NetworkReconnectCoordinator.ProbeOutcome.LoopbackProxyFailure
            }
            when (res) {
                DialProbe.ProbeResult.Reachable -> work.keepwriting.core.NetworkReconnectCoordinator.ProbeOutcome.Success
                is DialProbe.ProbeResult.Unreachable -> when (res.reason) {
                    ProbeFailure.Reason.TLS -> work.keepwriting.core.NetworkReconnectCoordinator.ProbeOutcome.TlsError
                    ProbeFailure.Reason.REFUSED -> if (isCurrentTargetTailnet()) {
                        work.keepwriting.core.NetworkReconnectCoordinator.ProbeOutcome.LoopbackProxyFailure
                    } else {
                        work.keepwriting.core.NetworkReconnectCoordinator.ProbeOutcome.NetworkFailure
                    }
                    else -> work.keepwriting.core.NetworkReconnectCoordinator.ProbeOutcome.NetworkFailure
                }
                null -> work.keepwriting.core.NetworkReconnectCoordinator.ProbeOutcome.NetworkFailure
            }
        },
        isTailnetTarget = { isCurrentTargetTailnet() },
    )
    /** 内存里团队内容所属的源：换地址后不得继续显示上一个源的内容。 */
    private var contentOrigin: String? = null
    /** 已为其清除过其它源缓存的源（同一个源的每次重试不重复清除）。 */
    private var purgedForOrigin: String? = null

    /** 本连接注册到 AppGraph 的「离线缓存已清除」收尾（stop 时只在仍指向自己时撤掉，不误撤重建的新连接）。 */
    private val offlineCacheClearedHook = { onOfflineCacheCleared() }

    /** 设置页「清除附件与语音队列」清完（写线程回调）：回 executor 刷新页面看到的队列与排队徽标（offline-media-outbox）。 */
    private val offlineMediaQueueClearedHook = { executor.execute { onSendQueueChanged() } }

    /** 设置页「立即重连」：先忘掉当前路线再重建连接，才会按现在的路线偏好重新选（manual-route-choice）。 */
    private val homeReconnectHook = {
        graph.home.networkChanged()
        retry()
    }

    /** 使用中得知家里的会话失效或手机被吊销（请求线程）：重新检查一次，同一波请求只排一次（phone-home-access）。 */
    private val homeRecheckPending = java.util.concurrent.atomic.AtomicBoolean(false)
    private val homeRejectedHook = {
        if (homeRecheckPending.compareAndSet(false, true)) {
            executor.execute {
                homeRecheckPending.set(false)
                machine.beginConnect()
            }
        }
    }

    /** 是否经绑定的家里电脑连接（phone-home-access）。 */
    val atHome: Boolean get() = graph.homeBound

    /** 绑定后不能继续的原因（确认身份、重新绑定、有人冒充）；为 null 时没有问题。 */
    var homeProblem by mutableStateOf<HomeAccess.CheckIn?>(null)
        private set

    init {
        if (!headless) {
            // 设置页「清除缓存」经 AppGraph 编排（设置页叠在外壳上、不持有连接）：写线程清完三张表后回到这里收尾。
            // 无界面同步不注册：不覆盖在役前台连接的收尾钩子，也不收网络回调
            graph.offlineCacheCleared = offlineCacheClearedHook
            graph.offlineMediaQueueCleared = offlineMediaQueueClearedHook
            graph.homeReconnect = homeReconnectHook
            graph.nativeSession.onHomeRejected = homeRejectedHook
            registerNetworkCallback()
        }
    }

    private fun isCurrentTargetTailnet(): Boolean {
        return graph.needsTunnel(graph.cleanUrl ?: return false)
    }

    private fun registerNetworkCallback() {
        runCatching {
            val cm = graph.connectivityManager ?: return
            val cb = object : android.net.ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: android.net.Network) {
                    graph.home.networkChanged()
                    val ifname = runCatching { cm.getLinkProperties(network)?.interfaceName.orEmpty() }.getOrDefault("")
                    dispatchNetworkEvent(
                        work.keepwriting.core.NetworkReconnectCoordinator.NetworkState(
                            available = true,
                            networkId = network.toString(),
                            ifname = ifname,
                        ),
                    )
                }

                override fun onLinkPropertiesChanged(network: android.net.Network, linkProperties: android.net.LinkProperties) {
                    dispatchNetworkEvent(
                        work.keepwriting.core.NetworkReconnectCoordinator.NetworkState(
                            available = true,
                            networkId = network.toString(),
                            ifname = linkProperties.interfaceName.orEmpty(),
                        ),
                    )
                }

                override fun onLost(network: android.net.Network) {
                    graph.home.networkChanged()
                    dispatchNetworkEvent(
                        work.keepwriting.core.NetworkReconnectCoordinator.NetworkState(
                            available = false,
                            networkId = network.toString(),
                            ifname = "",
                        ),
                    )
                }
            }
            cm.registerDefaultNetworkCallback(cb)
            networkCallback = cb
        }
    }

    /**
     * 网络回调（回调线程）：状态立即按序生效、一个都不丢（applyNetworkState 不做 I/O）；
     * 探测合并后投到 reconnectWorker。任务入口先清合并标记再探活，在途探测期间到达的新事件一定再触发一次探活。
     * 探测走 onRetryTick（前台先按活跃网络刷新网卡快照再探活），不再调 onNetworkChanged，以免重复应用旧状态。
     */
    private fun dispatchNetworkEvent(state: work.keepwriting.core.NetworkReconnectCoordinator.NetworkState) {
        if (stopped) return
        reconnectCoordinator.applyNetworkState(state)
        android.util.Log.i("DshReconnect", "event=network available=${state.available} networkId=${state.networkId} ifname=${state.ifname}")
        offlineRetryGeneration.incrementAndGet() // 未到点的退避定时作废，由这次探测接管
        if (!probeQueued.compareAndSet(false, true)) return
        reconnectWorker.execute {
            probeQueued.set(false)
            if (stopped) return@execute
            val generation = offlineRetryGeneration.incrementAndGet()
            val result = reconnectCoordinator.onRetryTick()
            handleReconnectStep(generation, result)
        }
    }

    /**
     * 发送触发的即时连接检查（android-reconnect-deadends）：离线入队成功、在线发送或补发遇网络失败时调用，
     * 与手动重试同路径（重置退避并立即探活），失败则进入既有离线查看与退避循环。
     */
    private fun nudgeReconnect() {
        if (stopped) return
        // 无界面同步不另起连接检查：断线与失败由 runHeadlessSync 记结果收尾
        if (headless) return
        // 离线入队或发送遇网络失败（background-sync）：预先登记一次带联网约束的后台同步——之后一直连不上、进程又被杀时，
        // 联网恢复仍能由系统唤醒补发
        graph.enqueueBackgroundSyncNow()
        val generation = offlineRetryGeneration.incrementAndGet()
        android.util.Log.i("DshReconnect", "event=nudge source=send")
        reconnectWorker.execute {
            if (stopped || offlineRetryGeneration.get() != generation) return@execute
            val result = reconnectCoordinator.onManualRetry()
            handleReconnectStep(generation, result)
        }
    }

    /**
     * 离线缓存已被清除（写线程回调，offline-cache-manage）：回 executor 清掉内存里的聊天页缓存与搜索
     * 命中；离线查看中还要清掉内存里的团队内容并触发一次重连（等同点「重试」）——本地库与内存里都没有
     * 团队列表，重连失败后回到本地连接错误页（与缓存已被清除时启动一致），恢复在线则正常重连。在线时
     * 清除后界面当前显示的内容不变。发送队列、地址、偏好与诊断不受影响。
     */
    private fun onOfflineCacheCleared() {
        val offlineViewing = offlineNotice != null
        runCatching {
            executor.execute {
                chatController.clearOfflineCaches()
                agentChatController.clearOfflineCaches()
                roomChatController.clearOfflineCaches()
                messageHits = emptyList()
                searchGeneration.incrementAndGet()
                if (offlineViewing) {
                    lastState = null
                    stateReady = false // 离线查看下清缓存：内存快照已空，下次在线 state 到达前不算已应用
                    stateSnapshot = null
                    team = null
                    contentOrigin = null
                    retry()
                }
            }
        }
    }

    // ---- 离线发送队列与补发（chat-offline-send-queue）----
    /**
     * 聊天控制器接入离线队列的入口：变更一律投递到进程级写线程（先落盘），再回 executor 重画发送箱与离线提示条。
     * 发往哪条通道由控制器自己决定（私聊走 send、群聊走 session/prompt），外壳的补发循环只负责认领与推进。
     */
    private val sendQueueAccess by lazy {
        object : work.keepwriting.core.SendQueue.Access() {
            override val isFull: Boolean
                get() = shownQueueRows.count { it.state != work.keepwriting.core.SendQueue.State.SENT } >=
                    work.keepwriting.core.SendQueue.MAX_PENDING ||
                    shownQueueRows.filter { it.state != work.keepwriting.core.SendQueue.State.SENT }.sumOf { r -> r.media.sumOf { it.bytes } } >
                    work.keepwriting.core.SendQueue.MEDIA_QUEUE_MAX_BYTES

            override fun canAccept(mediaBytes: Long): Boolean {
                val pending = shownQueueRows.filter { it.state != work.keepwriting.core.SendQueue.State.SENT }
                return pending.size < work.keepwriting.core.SendQueue.MAX_PENDING &&
                    pending.sumOf { r -> r.media.sumOf { it.bytes } } + mediaBytes <= work.keepwriting.core.SendQueue.MEDIA_QUEUE_MAX_BYTES
            }

            override fun rows(chatKey: String): List<work.keepwriting.core.SendQueue.Row> =
                shownQueueRows.filter { it.chatKey == chatKey }

            override fun enqueue(draft: work.keepwriting.core.SendQueue.Draft, onDone: (Boolean) -> Unit) {
                graph.offlineWriter.execute {
                    val ok = graph.sendQueue.enqueue(draft) != null
                    executor.execute {
                        onSendQueueChanged()
                        onDone(ok)
                        // 入队途中可能已恢复在线：不补发的话这一行要等到下次重连
                        if (ok) flushQueuedSends()
                    }
                }
            }

            override fun remove(outboxId: Long) {
                graph.offlineWriter.execute {
                    // 删除队列行时一并删掉它引用的暂存文件（offline-media-outbox：用户删除、对账命中、清除都走这里）
                    val row = graph.sendQueue.get(outboxId)
                    val removed = graph.sendQueue.remove(outboxId)
                    if (removed && row != null) deleteStagedMedia(row)
                    executor.execute { onSendQueueChanged() }
                }
            }

            override fun takeFailed(outboxId: Long, onTaken: (work.keepwriting.core.SendQueue.Row?) -> Unit) {
                graph.offlineWriter.execute {
                    val row = graph.sendQueue.takeFailed(outboxId)
                    executor.execute {
                        onSendQueueChanged()
                        onTaken(row)
                    }
                }
            }

            /** 离线附件/录音写进当前源的私有暂存目录（offline-media-outbox）；还没有源时返回 null。调用方在 executor 线程。 */
            override fun stageMedia(bytes: ByteArray, ext: String): String? {
                val origin = offline.originOf(graph.cleanUrl) ?: return null
                return graph.offlineMediaStore.stage(origin, bytes, ext)
            }

            /** 读回一段暂存媒体（补发上传/转写用）；没有源或文件不存在返回 null。调用方在 executor 线程。 */
            override fun readMedia(fileName: String): ByteArray? {
                val origin = offline.originOf(graph.cleanUrl) ?: return null
                return try {
                    graph.offlineMediaStore.file(origin, fileName).takeIf { it.isFile }?.readBytes()
                } catch (_: Exception) {
                    null
                }
            }

            /** 删除一组媒体对应的暂存文件（写线程）。 */
            override fun deleteMedia(media: List<work.keepwriting.core.QueuedMedia>) {
                val origin = offline.originOf(graph.cleanUrl) ?: return
                graph.offlineWriter.execute {
                    for (m in media) graph.offlineMediaStore.delete(origin, m.fileName)
                }
            }

            /**
             * 未发送的媒体/语音行点按重试（offline-media-outbox）：离线时行保持未发送、告知没开始（页面可触发重连）；
             * 在线但当前连接尚未应用在线 state 时同样不认领、不派发（空快照或上一连接的旧快照会让附件行误走旧上传链路），
             * 统一经 [retryBlockedByPendingState] 判定与补拉；
             * 在线时在写线程把行转回「发送中」，回 executor 后直接交给 [dispatchQueuedRow] 按同一流水线重发、单条结算，
             * 不走只认领排队行的 flushQueuedSends()，也不让行停留在「发送中」。
             */
            override fun retryFailed(outboxId: Long, onStarted: (Boolean) -> Unit) {
                if (status != DsbotConnection.Status.ONLINE) {
                    executor.execute {
                        onStarted(false)
                        nudgeReconnect()
                    }
                    return
                }
                // 当前连接尚未应用在线 state 的守卫（fix-android-retry-before-first-state；原 fix-android-connection-state-guards 只查 lastState 是否为空）：
                // 与 flushQueuedSends 同一风险源，但用户显式重试是拒绝而不是押后——不认领、不派发，补拉 state 统一在 helper 里；
                // 离线判断（上面的 ONLINE 分支）先于这里，所以 helper 为 true 一定是「在线但当前连接尚无在线 state」
                if (retryBlockedByPendingState()) {
                    executor.execute { onStarted(false) }
                    return
                }
                graph.offlineWriter.execute {
                    val row = graph.sendQueue.retryFailed(outboxId)
                    executor.execute {
                        onSendQueueChanged()
                        if (row == null) {
                            onStarted(false)
                            return@execute
                        }
                        onStarted(true)
                        dispatchQueuedRow(row) { outcome -> onQueuedResult(row, outcome, fromFlush = false) }
                    }
                }
            }
        }
    }
    /**
     * 页面看到的队列快照（executor 线程读写）：每次队列变化后从写线程发布的值刷新，页面不直接读队列对象。
     * 这样换源时清掉上一个源的排队行在这里同步生效，不用等写线程排到（换地址后不得看到上一个源的内容）。
     */
    // 页面的同步预检（发送时看队列是否已满）在主线程读它，而写只在 executor：加 @Volatile 保证读到的是已发布的列表引用
    @Volatile
    private var shownQueueRows: List<work.keepwriting.core.SendQueue.Row> = emptyList()
    /** 补发循环在途（executor 线程读写）。 */
    private var flushing = false
    /** 在途期间又要求过补发（恢复在线时上一条还没回来）：本轮结束后再看一眼队列。executor 线程读写。 */
    private var flushRerun = false
    /**
     * 转在线时还没有 state 而首个 state 请求在途：补发先押后，等这次请求结束（成败不论）再放行（fix-android-state-fetch-off-executor）。
     * 空快照会让 0.4.3 及以上远端的文件附件误走旧上传链路，所以不能抢在 state 应用之前认领。executor 线程读写。
     */
    private var flushAfterState = false
    /** 补发被网络失败打断后的重试序号（按退避 1 秒起步、封顶 60 秒）；一轮补发顺利完成或恢复在线时归零。 */
    private var flushAttempt = 0
    /** 补发重试定时的代际：离开在线后未到点的定时一律作废。 */
    private val flushRetryGeneration = AtomicLong(0)
    /** 当前源的排队条数（请求从未发出的消息），离线提示条显示用。 */
    var queuedSends by mutableIntStateOf(0)
        private set
    /** 队列写库失败的提示只发一次。 */
    private var queueStorageWarned = false

    private val tunnel get() = graph.tunnel

    // ---- UI 动作（主线程调用）----

    override fun start() {
        // 离线内容优先（offline-first-chat-display）：冷启动不等网络——本地有上次缓存的团队列表就先上屏，连接在后台进行
        showCachedTeam()
        // 等后台同步让出与随后的探活都不占状态 executor（fix-offline-first-display）：executor 空出来，缓存团队与聊天
        // 两阶段读的 onCached 立即上屏；worker 等完再投 executor 续接连接
        probeWorker.execute {
            awaitBackgroundSyncIdle()
            executor.execute {
                if (stopped) return@execute
                evaluateTunnelGate { machine.beginConnect() }
            }
        }
    }

    /**
     * 本地有当前源缓存的团队列表就先上屏（offline-first-chat-display 的冷启动）：读库在读线程、上屏在 executor；
     * 只更新列表与派生项，不通知连接状态机（走正常 state 路径会被当成在线）。已经在显示的团队内容（在线 state 先到）不覆盖。
     */
    private fun showCachedTeam() {
        val clean = graph.cleanUrl ?: return
        readExecutor.execute {
            val origin = offline.originOf(clean)
            val cached = offline.loadState(origin) ?: return@execute
            executor.execute {
                if (stopped || clean != graph.cleanUrl || team != null) return@execute
                val full = (DsbotApi.parseResponse(200, cached) as? DsbotApi.Result.Ok)?.value?.let { DsbotModels.decodeState(it) }
                    ?: return@execute
                syncOrigin(origin)
                applyTeamContent(full, origin)
            }
        }
    }

    fun retry() {
        refreshing = true
        executor.execute {
            errorMessage = null
            versionBannerDismissed = false
            // 手动重试：立即连接并作废未到点的自动重连，之后的自动重连从 1 秒重新起步（offline-auto-reconnect）
            reconnectCoordinator.reset()
            offlineFailureGate.reset()
            offlineRetryGeneration.incrementAndGet()
            probeGeneration.incrementAndGet() // 在途的前台探活作废：手动重试重新探活（fix-offline-first-display）
            evaluateTunnelGate { machine.beginConnect() }
        }
    }

    /**
     * 用户点了「确认身份」：可以再弹一次系统确认，并立即重新检查。
     * askAgain 要拿 HomeAccess 的流程锁，锁可能正被一次 checkIn 持有：把它排到 probeWorker，与 checkIn 串行，
     * 不在状态 executor 上等锁（home-checkin-rework）；单线程保证它排在旧 checkIn 之后、retry 触发的新 checkIn 之前。
     */
    fun confirmIdentity() {
        probeWorker.execute { graph.home.askAgain() }
        retry()
    }

    /** 刷新指示兜底（android-state-feedback）：gate/隧道面板与失败路径不经 applyStateResult，出现面板即复位。 */
    private fun endRefresh() {
        refreshing = false
    }

    fun retryTunnel() {
        tunnel.ensureUp()
    }

    fun dismissVersionBanner() {
        versionBannerDismissed = true
    }

    fun onForeground() {
        inForeground = true
        graph.home.networkChanged() // 回到前台重新从局域网选起
        // 协调器前台标志只由主线程生命周期回调同步写入（单一写者），且必须先于任何代际/异步任务：
        // 否则回前台首探失败递增代际后，下方 worker 被跳过、协调器仍当自己在后台，
        // 定时重试全部返回 DeferredInBackground，自动重连停摆（android-reconnect-foreground-deadend）
        reconnectCoordinator.setForeground(true)
        val generation = offlineRetryGeneration.incrementAndGet()
        // 等后台同步让出不在状态 executor 上（fix-offline-first-display）：probeWorker 等完再投 executor，
        // 回前台期间的缓存上屏与聊天读取不被这最长 2 秒的等待挡住
        probeWorker.execute {
            awaitBackgroundSyncIdle()
            executor.execute {
                // 这段只看「还活着且仍在前台」（foreground-renewal-guard）：弱网下探活占着 probeWorker 时续段要排队，
                // 排队期间的重试、发消息或网络变化都会递增 offlineRetryGeneration——不能因此把 machine.onForeground()
                // 整段丢掉，否则状态机一直以为自己在后台，feed 轮换后停在连接中、不再自动重连
                if (stopped || !inForeground) return@execute
                machine.onForeground()
                // 回到前台且在线：全部会话首页的预取接着跑（退后台时暂停）
                if (status == DsbotConnection.Status.ONLINE) prefetchQueue.resume()
                // 无论进后台前是 ONLINE 还是 OFFLINE，回前台均刷新网卡快照并立即探活（android-network-reconnect）；
                // 走 onRetryTick：原子读前台标志，期间已退后台即 DeferredInBackground（零 I/O、不改写标志）
                reconnectWorker.execute {
                    if (stopped || !inForeground || offlineRetryGeneration.get() != generation) return@execute
                    val result = reconnectCoordinator.onRetryTick()
                    handleReconnectStep(generation, result)
                }
            }
        }
    }

    fun onBackground() {
        inForeground = false // 兜底轮询随之停止（tick 检查）
        reconnectCoordinator.setForeground(false) // 同步清除，避免迟到的异步任务盖掉之后回前台的恢复
        feedGeneration.incrementAndGet() // 代际作废：feed 线程靠谓词+读超时自然退出
        offlineRetryGeneration.incrementAndGet() // 未到点的不可达自动重连作废：后台不发重连请求
        probeGeneration.incrementAndGet() // 在途的前台探活结果作废：回前台会重新探活（fix-offline-first-display）
        executor.execute {
            machine.onBackground()
            // 后台不预取（后台同步由后续 android-background-sync 承接）：在途的那一次跑完即停
            prefetchQueue.pause()
        }
    }

    fun openChat(id: String, keepBackStack: Boolean = false) {
        navigator.enterChat(id, keepBackStack)
        // 记住上次打开的聊天（只存 id 与类型，启动预取用；dsbot-chat-cache）
        val kind = if (isRoom(id)) "room" else "bot"
        runCatching { graph.chatPrefs.edit().putString(LAST_CHAT_ID, id).putString(LAST_CHAT_KIND, kind).apply() }
    }

    // ---- 聊天流畅度（dsbot-chat-cache）：缓存主机、前台兜底轮询、启动预取 ----

    @Volatile private var inForeground = true
    private var prefetched = false
    private val pollStarted = java.util.concurrent.atomic.AtomicBoolean(false)

    /** 聊天读取的 IO 线程（dsbot-chat-cache）：网络不占状态 executor，缓存上屏与切换不被慢读取阻塞。 */
    private val readExecutor = work.keepwriting.core.ShutdownTolerantExecutor(
        Executors.newFixedThreadPool(2) { r -> Thread(r, "dsbot-read").apply { isDaemon = true } },
    )

    /**
     * 等邮箱/OAuth 验证的慢端点（dsbot-connectors-mail，最长约 2 分钟）走独立线程：不占 2 线程的聊天读取池，
     * 免得同时两个慢请求卡住聊天读取、媒体与其他写操作。
     */
    private val slowExecutor = work.keepwriting.core.ShutdownTolerantExecutor(
        Executors.newCachedThreadPool { r -> Thread(r, "dsbot-slow").apply { isDaemon = true } },
    )

    /** 0.4.3 暂存附件专用顺序上传队列（dsbot043-attachments）：单件逐个 base64 编码并发出，控制内存峰值且不阻塞状态与聊天读池。 */
    private val uploadExecutor = work.keepwriting.core.ShutdownTolerantExecutor(
        Executors.newSingleThreadExecutor { r -> Thread(r, "dsbot-upload").apply { isDaemon = true } },
    )
    @Volatile private var stopped = false

    /** 等外部服务的慢端点（tech/dsbot-api slow-endpoints-executor）：连接器与邮箱、IM 接入、本地 Agent、服务商、版本检查、DeepSeek 语音合成、暂存附件上传。 */
    private fun isSlowEndpoint(endpoint: String) =
        endpoint in work.keepwriting.core.ConnectorSettings.SLOW_ENDPOINTS || endpoint in work.keepwriting.core.ImBridges.SLOW_ENDPOINTS ||
            endpoint in work.keepwriting.core.LocalAgents.SLOW_ENDPOINTS || endpoint in work.keepwriting.core.ModelProviders.SLOW_ENDPOINTS ||
            endpoint in work.keepwriting.core.DsbotSystem.SLOW_ENDPOINTS || endpoint in work.keepwriting.core.DeepSeekServices.SLOW_ENDPOINTS ||
            endpoint in work.keepwriting.core.VoiceInput.SLOW_ENDPOINTS ||
            endpoint in work.keepwriting.core.StagedAttachments.UPLOAD_ENDPOINTS

    private fun executorFor(endpoint: String) =
        if (isSlowEndpoint(endpoint)) slowExecutor else readExecutor

    /** 0.4.3 暂存上传（stage-image / stage-file）：在专用单线程顺序构造 payload 并长超时发出，结果投回状态 executor。 */
    private fun stageUpload(endpoint: String, buildPayload: () -> String, onResult: (DsbotApi.Result) -> Unit) {
        if (stopped) return
        runCatching {
            uploadExecutor.execute {
                if (stopped) return@execute
                val result = try {
                    postBot(endpoint, buildPayload())
                } catch (_: Exception) {
                    DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK)
                }
                if (!stopped) runCatching { executor.execute { onResult(result) } }
            }
        }
    }

    /**
     * 0.4.7 二进制上传（dsbot047-send-idempotency）：POST /api/bot/upload 原始字节流
     * （头 x-upload-kind=file、x-file-name、x-media-type），应答同 /api/bot 信封；
     * 只用于普通文件（图片仍走 stage-image）。调用方线程执行（slow 长超时）。
     */
    private fun postBotUpload(name: String, mediaType: String?, bytes: ByteArray): DsbotApi.Result {
        val clean = graph.cleanUrl ?: return DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK)
        return try {
            val headers = buildList {
                add("x-upload-kind" to "file")
                add("x-file-name" to name)
                mediaType?.let { add("x-media-type" to it) }
            }
            val res = graph.nativeSession.apiRequest(
                "POST", DsbotApi.url(clean, "/api/bot/upload"),
                mediaType ?: "application/octet-stream", bytes, headers, slow = true,
            )
            DsbotApi.parseResponse(res.status, res.bodyText())
        } catch (_: Exception) {
            DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK)
        }
    }

    /** 二进制上传通道（dsbot047-send-idempotency）：uploadExecutor 顺序执行、slow 长超时，结果投回状态 executor。 */
    private fun binaryUploadChannel(name: String, mediaType: String?, bytes: ByteArray, onResult: (DsbotApi.Result) -> Unit) {
        if (stopped) return
        runCatching {
            uploadExecutor.execute {
                if (stopped) return@execute
                val result = try {
                    postBotUpload(name, mediaType, bytes)
                } catch (_: Exception) {
                    DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK)
                }
                if (!stopped) runCatching { executor.execute { onResult(result) } }
            }
        }
    }

    /** POST /api/bot 同步调用（调用方线程执行）。 */
    private fun postBot(endpoint: String, payloadJson: String): DsbotApi.Result {
        val clean = graph.cleanUrl ?: return DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK)
        // 离线查看（offline-viewing / offline-media-cache）：聊天页与媒体读取成功后在写线程落库
        // （页面类应答顺带抽取消息索引，offline-search）；网络失败时回退到上次读到的应答，下游控制器
        // 不用改。写操作的应答不进缓存（core 的可缓存端点判定）。
        val origin = offline.originOf(clean)
        // 离线查看中（不可达期间）可缓存的读取不再等网络：直接用本地库里的应答，库里没有就按网络失败交给下游。
        // 否则地址是超时型不可达时，每打开一个聊天都要先干等一次连接超时才看得到缓存
        if (offline.isCacheable(endpoint) && offlineNotice != null) {
            return offline.fallback(origin, endpoint, payloadJson, DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK))
        }
        // 同步等模型的端点（dsbot-memory）与等邮箱/OAuth 验证的端点（dsbot-connectors-mail）用长读超时
        val slow = endpoint in work.keepwriting.core.MemoryPanel.SLOW_ENDPOINTS || isSlowEndpoint(endpoint)
        var result = postBotOnce(endpoint, payloadJson, slow, retry = false)
        if (!shouldRetryRead(endpoint, result, slow)) return offline.fallback(origin, endpoint, payloadJson, result)
        // 弱网下的小退避重试（weak-network-chat-resilience）：可缓存的幂等只读请求遇到网络失败、超时或 408 / 429 / 5xx，
        // 回退缓存或报错前先重试最多 2 次（300ms、1s 加抖动），额外重试总预算有上限；写请求、慢端点、
        // 其它 4xx 与 Bot 业务错误不重试（shouldRetryRead）
        val retryStartedAt = android.os.SystemClock.elapsedRealtime()
        var attempt = 1
        while (attempt <= work.keepwriting.core.OfflineReadRetry.MAX_RETRIES && !stopped) {
            val elapsed = android.os.SystemClock.elapsedRealtime() - retryStartedAt
            if (work.keepwriting.core.OfflineReadRetry.budgetExceeded(elapsed)) break
            if (!sleepForRetry(work.keepwriting.core.OfflineReadRetry.delayMs(attempt))) break
            result = postBotOnce(endpoint, payloadJson, slow = false, retry = true)
            if (!shouldRetryRead(endpoint, result, slow)) break
            attempt += 1
        }
        return offline.fallback(origin, endpoint, payloadJson, result)
    }

    /** 单次 POST /api/bot；成功且可缓存时在写线程落库。[retry] 为 true 表示这是弱网重试尝试，改走短超时的独立连接。 */
    private fun postBotOnce(endpoint: String, payloadJson: String, slow: Boolean, retry: Boolean): DsbotApi.Result {
        val clean = graph.cleanUrl ?: return DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK)
        val origin = offline.originOf(clean)
        val requestBody = DsbotApi.buildRequest(endpoint, payloadJson).toByteArray()
        return try {
            val res = if (retry) {
                graph.nativeSession.retryReadRequest("POST", DsbotApi.url(clean, "/api/bot"), "application/json", requestBody)
            } else {
                graph.nativeSession.apiRequest(
                    "POST", DsbotApi.url(clean, "/api/bot"),
                    "application/json", requestBody,
                    slow = slow,
                )
            }
            val status = res.status
            val bodyText = res.bodyText()
            val result = DsbotApi.parseResponse(status, bodyText)
            if (offline.isCacheable(endpoint) && result is DsbotApi.Result.Ok) {
                graph.offlineWriter.execute { offline.recordReadResponse(origin, endpoint, payloadJson, result, bodyText) }
            }
            result
        } catch (_: Exception) {
            DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK)
        }
    }

    /** 这次读取失败后要不要按弱网策略重试：只看结果类别与状态码（core 的 OfflineReadRetry）；写端点与慢端点恒为 false。 */
    private fun shouldRetryRead(endpoint: String, result: DsbotApi.Result, slow: Boolean): Boolean = when (result) {
        is DsbotApi.Result.Ok -> false
        is DsbotApi.Result.BotError -> work.keepwriting.core.OfflineReadRetry.shouldRetry(endpoint, status = null, botError = true, slow = slow)
        is DsbotApi.Result.Failure -> work.keepwriting.core.OfflineReadRetry.shouldRetry(endpoint, status = result.status, botError = false, slow = slow)
    }

    /** 重试前的退避等待（附加 0–25% 抖动）；线程被中断（连接收尾）时恢复中断位并返回 false，调用方停止重试。 */
    private fun sleepForRetry(delayMs: Long): Boolean = try {
        val jitter = (delayMs * java.util.concurrent.ThreadLocalRandom.current().nextDouble(0.0, 0.25)).toLong()
        Thread.sleep(delayMs + jitter)
        true
    } catch (_: InterruptedException) {
        Thread.currentThread().interrupt()
        false
    }

    /** 缓存优先阶段的更早页水合读取（all-platform-chat-cache-first）：只读本地离线库，不发网络、不等慢网；经 readExecutor 投递回 executor。 */
    private val readCachedEarlier: (endpoint: String, payloadJson: String, onResult: (DsbotApi.Result?) -> Unit) -> Unit = { endpoint, payloadJson, onResult ->
        readExecutor.execute {
            val cached = offline.cached(offline.originOf(graph.cleanUrl), endpoint, payloadJson)
            executor.execute { onResult(cached) }
        }
    }

    /** 两阶段读通道（offline-first-chat-display，见 TwoPhaseRead）：先投回持久化离线缓存里的上次应答，再发带弱网重试的网络读。 */
    private val readCachedFirst = TwoPhaseRead { endpoint, payloadJson, cachePayloadJson, onCached, onFresh ->
        readExecutor.execute {
            val origin = offline.originOf(graph.cleanUrl)
            offline.cached(origin, endpoint, cachePayloadJson ?: payloadJson)?.let { cached -> executor.execute { onCached(cached) } }
            val fresh = postBot(endpoint, payloadJson)
            executor.execute { onFresh(fresh) }
        }
    }

    // ---- 全部会话首页预取（all-chat-offline-cache-and-prefetch）----

    /** 预取专用单线程（不占聊天读取池与状态 executor）；连接收尾后迟到的排空投递静默丢弃。 */
    private val prefetchWorker = work.keepwriting.core.ShutdownTolerantExecutor(
        Executors.newSingleThreadExecutor { r -> Thread(r, "dsbot-prefetch").apply { isDaemon = true } },
    )

    /** 串行预取队列：并发 1、相邻两次间隔不小于 200ms，可暂停 / 恢复 / 停止（调度逻辑在 core，JUnit 覆盖）。 */
    private val prefetchQueue = work.keepwriting.core.SerialPrefetchQueue(
        intervalMs = work.keepwriting.core.SerialPrefetchQueue.DEFAULT_INTERVAL_MS,
        clock = System::currentTimeMillis,
        sleeper = { ms ->
            try {
                Thread.sleep(ms)
                true
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
                false
            }
        },
        dispatcher = { run -> prefetchWorker.execute { run() } },
    )

    /** 本轮在线期间已预取过的会话（kind:id）：恢复在线时清空，届时对全部缓存会话静默刷新一遍。 */
    private val prefetchedThisSession: MutableSet<String> = java.util.concurrent.ConcurrentHashMap.newKeySet()

    /**
     * 恢复在线 / 重新连上后的自动同步（auto-sync-on-reconnect）：对全部缓存会话的首页静默刷新一遍——本轮已预取记录作废后
     * 按 ChatPrefetchPlanner 重排计划（上次打开的优先、其余按最近活跃），交给串行预取队列限流执行（并发 1、间隔不小于 200ms，
     * 失败按 OfflineReadRetry 有限重试）；读取成功即更新 OfflineCache 与消息索引。只写持久化缓存，不动任何聊天页面的列表、
     * 阅读位置与流式气泡，不占聊天读取线程，与离线队列补发、当前聊天刷新并行且互不覆盖。executor 线程。
     */
    private fun refreshCachedChatsOnReconnect() {
        prefetchedThisSession.clear()
        scheduleAllChatPrefetch()
        prefetchQueue.resume()
    }

    /**
     * 以 state 里的全部 Bot / 群聊 / DSH Agent 为目标排预取计划（executor 线程，全量与增量 state 应用后各调一次）：
     * 上次打开的优先、其余按最近活跃，交给串行队列；state 更新后新出现的会话自动补上。离线查看与退后台期间队列处于暂停，
     * 计划照常更新，恢复在线 / 回前台后接着跑。
     */
    private fun scheduleAllChatPrefetch() {
        val full = lastState ?: return
        val targets = buildList {
            for (section in team?.sections.orEmpty()) {
                for (entry in section.entries) {
                    val kind = if (entry.kind == TeamHome.Entry.Kind.ROOM) "room" else "bot"
                    add(work.keepwriting.core.ChatPrefetchPlanner.Target(kind, entry.id, entry.lastAt ?: 0L))
                }
            }
            for (agent in work.keepwriting.core.DshAgents.agents(full.raw)) {
                add(work.keepwriting.core.ChatPrefetchPlanner.Target("agent", agent.id, agent.createdAt ?: 0L))
            }
        }
        val prefs = runCatching { graph.chatPrefs }.getOrNull()
        // 上次打开的聊天只记了 bot / room 两类：DSH Agent 会话被记成 bot，这里按 id 换成它在目标里的种类
        var lastKind = prefs?.getString(LAST_CHAT_KIND, null)
        val lastId = prefs?.getString(LAST_CHAT_ID, null)
        if (lastKind == "bot" && lastId != null && targets.none { it.kind == "bot" && it.id == lastId } && targets.any { it.kind == "agent" && it.id == lastId }) {
            lastKind = "agent"
        }
        val plan = work.keepwriting.core.ChatPrefetchPlanner.plan(targets, lastKind, lastId)
        prefetchQueue.replace(plan.map { target -> "${target.kind}:${target.id}" to { prefetchConversation(target) } })
    }

    /** 预取一个会话的首页（预取线程）：本轮已预取过则跳过；读取带弱网重试，成功即落库并建消息索引。只预取最新一段的首页。 */
    private fun prefetchConversation(target: work.keepwriting.core.ChatPrefetchPlanner.Target) {
        if (stopped || !prefetchedThisSession.add("${target.kind}:${target.id}")) return
        when (target.kind) {
            "room" -> prefetchPage("room-chat", work.keepwriting.core.RoomChat.roomChatRequest(target.id))
            "agent" -> prefetchPage("agent-chat", work.keepwriting.core.DshAgents.Requests.chat(target.id))
            else -> prefetchPage("chat", work.keepwriting.core.BotParts.chatRequest(target.id))
        }
    }

    /** 预取一页（预取线程）：postBot 带弱网重试、成功即落库；允许的网络下把页内图片预览一并预取。 */
    private fun prefetchPage(endpoint: String, payloadJson: String) {
        val res = postBot(endpoint, payloadJson)
        if (res is DsbotApi.Result.Ok && mediaPrefetchAllowed()) prefetchPageMedia(endpoint, res)
    }

    /**
     * 媒体预取的网络判定（prefetch-buffer，core 的 PrefetchPolicy）：不限量网络恒可；计费的移动网络仅当设置页打开
     * 「移动网络预取媒体」（默认关）。文字类预取不受此限。拿不到网络管理器时按不计费处理（与没有网络回调时一致）。
     */
    private fun mediaPrefetchAllowed(): Boolean = work.keepwriting.core.PrefetchPolicy.allowMediaPrefetch(
        metered = runCatching { graph.connectivityManager?.isActiveNetworkMetered }.getOrNull() ?: false,
        mobileEnabled = graph.phone.prefetchMediaOnMobile,
    )

    /**
     * 把页内图片的预览一并预取（视口媒体预取）：只取预览图，原图与文件分块下载不预取；经既有 image 通道读取，
     * 成功即按媒体配额与 LRU 落库。没有会话归属的图片取不到，跳过。
     */
    private fun prefetchPageMedia(endpoint: String, res: DsbotApi.Result.Ok) {
        val items: List<work.keepwriting.core.ChatRender.Item> = if (endpoint == "room-chat") {
            work.keepwriting.core.RoomChat.renderRoom(work.keepwriting.core.RoomChat.decodeRoomPage(res.value), emptyMap())
        } else {
            work.keepwriting.core.ChatRender.render(DsbotModels.decodeChatPage(res.value)).items
        }
        for (item in items) {
            val image = item as? work.keepwriting.core.ChatRender.Item.Image ?: continue
            val ref = image.attachmentRefJson ?: continue
            val sessionId = image.sessionId ?: continue
            media.image(sessionId, ref, preview = true) {}
        }
    }

    /** 读取在 IO 线程执行，结果投回状态 executor 回调（单线程持有状态的约定不变）。 */
    private fun readOffExecutor(endpoint: String, payloadJson: String, onResult: (DsbotApi.Result) -> Unit) {
        executorFor(endpoint).execute {
            val result = postBot(endpoint, payloadJson)
            executor.execute { onResult(result) }
        }
    }

    /** 聊天里的文件与图片取回（dsbot-reader-files）：私聊与群聊共用，网络在读线程、状态在 executor。 */
    val media: ChatMedia by lazy {
        // image-preview 能力只来自 hello：离线查看（尤其冷启动后）拿不到能力集合，而缩略图的预览应答已经存在
        // 本地缓存里（offline-media-cache）。离线查看时照常请求预览——postBot 只查本地库，库里没有再按原逻辑回退到原图
        val canPreview = { capabilities.has("image-preview") || offlineNotice != null }
        ChatMedia(::readOffExecutor, executor::execute, graph.cacheDir, canPreview, graph.connector)
    }

    private fun cacheHost(): String? = graph.cleanUrl?.let { runCatching { java.net.URI(it).authority }.getOrNull() }

    private fun isRoom(id: String): Boolean = team?.sections.orEmpty()
        .flatMap { it.entries }.firstOrNull { it.id == id }?.kind == TeamHome.Entry.Kind.ROOM

    /** 前台兜底轮询：每 15 秒一次，前台且在线时静默补 state 增量并刷新当前聊天页（executor 线程）。 */
    private fun startPolling() {
        if (!pollStarted.compareAndSet(false, true)) return
        scheduler.scheduleWithFixedDelay(
            { executor.execute { pollTick() } },
            POLL_SECONDS, POLL_SECONDS, TimeUnit.SECONDS,
        )
    }

    /** 上一个兜底轮询的 state 请求尚未处理完时不再发起新的（网络半通时 tick 不堆积）。 */
    private val pollBusy = java.util.concurrent.atomic.AtomicBoolean(false)

    private fun pollTick() {
        if (!inForeground || status != DsbotConnection.Status.ONLINE) return
        if (!pollBusy.compareAndSet(false, true)) return
        val base = lastState
        // 连接代际（fix-android-connection-state-guards）：在派发前取，回投时据此丢弃旧周期的迟到应答
        val generation = probeGeneration.get()
        // state 请求的网络在 IO 线程执行，不占状态 executor；应答投回 executor 合并
        readExecutor.execute {
            val reply = requestState(base?.revision, base?.liveKey)
            executor.execute {
                try {
                    if (status == DsbotConnection.Status.ONLINE && reply != null) applyStateResult(reply, quiet = true, generation)
                    val current = page as? ShellPage.Chat
                    if (current != null && inForeground && status == DsbotConnection.Status.ONLINE) {
                        if (isRoom(current.targetId)) roomChatController.pollRefresh() else chatController.pollRefresh()
                    }
                } finally {
                    pollBusy.set(false)
                }
            }
        }
    }

    /** 首次进入在线时预取上次打开的聊天首页进缓存（不跳转）。 */
    private fun prefetchLastChat() {
        if (prefetched) return
        prefetched = true
        val prefs = runCatching { graph.chatPrefs }.getOrNull() ?: return
        val id = prefs.getString(LAST_CHAT_ID, null) ?: return
        if (prefs.getString(LAST_CHAT_KIND, "bot") == "room") roomChatController.prefetch(id) else chatController.prefetch(id)
    }

    // 纯导航 open*（android-shell-scaffold）：收口在 ShellNavigator，这里保留门面供页面调用。

    fun openDetails(id: String) = navigator.openDetails(id)

    fun openNewBot() = navigator.openNewBot()

    fun openNewRoom() = navigator.openNewRoom()

    fun openTeamPrefs() = navigator.openTeamPrefs()

    fun openApprovalReviews(filter: work.keepwriting.core.ApprovalReview.Filter) = navigator.openApprovalReviews(filter)

    fun openSectionsManage() = navigator.openSectionsManage()

    fun openMemory(owner: work.keepwriting.core.MemoryPanel.Owner, title: String) = navigator.openMemory(owner, title)

    fun openMemoryHistory(owner: work.keepwriting.core.MemoryPanel.Owner) = navigator.openMemoryHistory(owner)

    fun openPrivateArchives() = navigator.openPrivateArchives()

    fun openAvatarLibrary(botId: String) = navigator.openAvatarLibrary(botId)

    fun openRoomAvatarLibrary(roomId: String) = navigator.openRoomAvatarLibrary(roomId)

    fun openFolderPick(target: FolderTarget) = navigator.openFolderPick(target)

    fun openBotBrowser(botId: String) = navigator.openBotBrowser(botId)

    fun openCapabilities() = navigator.openCapabilities()

    fun openCapabilityEdit(name: String?) = navigator.openCapabilityEdit(name)

    fun openBotCapabilities(botId: String) = navigator.openBotCapabilities(botId)

    fun openConnectors() = navigator.openConnectors()

    /** 打开某个连接器（mail 为邮箱页）；停靠区的连接器请求卡经此直达。 */
    fun openConnector(id: String) = navigator.openConnector(id)

    fun openConnectorAdd() = navigator.openConnectorAdd()

    fun openMailbox() = navigator.openMailbox()

    fun openIm() = navigator.openIm()

    fun openImAdd(platform: String) = navigator.openImAdd(platform)

    fun openImDetail(id: String) = navigator.openImDetail(id)

    fun openLocalAgents() = navigator.openLocalAgents()

    fun openModelProviders() = navigator.openModelProviders()

    fun openProviderAdd() = navigator.openProviderAdd()

    fun openBotModels() = navigator.openBotModels()

    fun openDeepSeekServices() = navigator.openDeepSeekServices()

    fun openSchedules(owner: String?) = navigator.openSchedules(owner)

    /** 用量（dsbot-usage）：进入详情时把当前范围与分组方式写回上一页，返回后不重置（评审修复）。 */
    fun openUsage(focus: String?, range: work.keepwriting.core.Usage.Range? = null, by: work.keepwriting.core.Usage.By = work.keepwriting.core.Usage.By.BOT) =
        navigator.openUsage(focus, range, by)

    /** 用量页共享读取与最近视图；离开全部用量页后清空。 */
    val usageStore = UsageStore()

    fun trimUsageCache() {
        if (!navigator.usageViewInStack()) usageStore.clear()
    }

    fun openSettingsOverview() = navigator.openSettingsOverview()

    fun openInbox() = navigator.openInbox()

    fun openScheduleCreate(start: String?) = navigator.openScheduleCreate(start)

    fun openSecrets() = navigator.openSecrets()
    fun openComputerSettings() = navigator.openComputerSettings()
    fun openMcpAccess() = navigator.openMcpAccess()
    fun openApiAccess() = navigator.openApiAccess()

    fun openAboutDsBot() = navigator.openAboutDsBot()

    fun openDsbotDiagnostics() = navigator.openDsbotDiagnostics()

    fun openBotTaskDetail(botId: String, taskId: String) = navigator.openBotTaskDetail(botId, taskId)

    fun openGroupSearch(roomId: String) = navigator.openGroupSearch(roomId)

    fun openRoomBoard(roomId: String) = navigator.openRoomBoard(roomId)

    /** 后台任务详情最新页单飞读取器（dsbot-bot-task-detail）。 */
    val botTaskReadStore = BotTaskReadStore()

    /** 静默补拉一次增量 state（主线程调用，不改变离线状态）：用于写操作因任务刚结束失败时立即同步只读态。 */
    fun syncStateQuiet() {
        executor.execute { lastState.let { fetchStateOnce(it?.revision, it?.liveKey, quiet = true) } }
    }

    fun goBack() = navigator.goBack()

    /** 回到团队页并清空返回栈（删除 Bot 后）。 */
    fun goHome() = navigator.goHome()

    /** Bot 管理写操作在途键：主线程登记（点按当场判重），executor 结束时移除。 */
    private val manageInFlight = androidx.compose.runtime.mutableStateListOf<String>()

    /**
     * Bot 管理写操作（dsbot-bot-manage），主线程调用：同键在途直接忽略；网络在读线程发出、不自动重试；
     * 成功后先静默补取一次 state 增量（结果尽快上屏，feed revision 照常驱动后续刷新），再回调 [onOk]；
     * 失败回调可读原因（服务端 message 优先）。回调都投回主线程。
     */
    fun manageAction(key: String, endpoint: String, payloadJson: String, onOk: (work.keepwriting.core.Json.Value) -> Unit, onError: (String) -> Unit) {
        manageActionRaw(key, endpoint, payloadJson) { result ->
            when (result) {
                is DsbotApi.Result.Ok -> onOk(result.value)
                is DsbotApi.Result.BotError -> onError(work.keepwriting.core.BotManage.errorText(result.code, result.message))
                is DsbotApi.Result.Failure -> onError(work.keepwriting.core.BotManage.errorText(null, null))
            }
        }
    }

    /** 写操作原始应答版本：同 manageAction 的在途去重、读线程发出与成功补拉 state，把原始 DsbotApi.Result 交回主线程。 */
    fun manageActionRaw(key: String, endpoint: String, payloadJson: String, onResult: (DsbotApi.Result) -> Unit) {
        if (key in manageInFlight) return
        manageInFlight.add(key)
        // 写请求在读线程发出（create/duplicate 可能耗时数秒，不占状态 executor）；补取 state 回到状态 executor
        readOffExecutor(endpoint, payloadJson) { result ->
            if (result is DsbotApi.Result.Ok) lastState.let { fetchStateOnce(it?.revision, it?.liveKey, quiet = true) }
            mainHandler.post {
                manageInFlight.remove(key)
                onResult(result)
            }
        }
    }

    private val mainHandler = android.os.Handler(android.os.Looper.getMainLooper())

    /** 详情/新建页用的管理入口；efforts 读取在读线程，结果投回主线程。 */
    val manageApi: ManageApi by lazy {
        ManageApi(
            inFlight = manageInFlight,
            action = ::manageAction,
            efforts = { ref, cb ->
                readExecutor.execute {
                    val r = postBot("efforts", work.keepwriting.core.BotManage.Requests.efforts(ref))
                    val e = work.keepwriting.core.BotManage.efforts((r as? DsbotApi.Result.Ok)?.value)
                    mainHandler.post { cb(e) }
                }
            },
            // 语音转写（dsbot043-voice-input）：慢执行器（转写秒级），成功取 text（空转写静默）、失败取服务端 message
            transcribe = { audioBase64, onDone ->
                slowExecutor.execute {
                    val r = postBot("speech-transcribe", work.keepwriting.core.VoiceInput.transcribeBody(audioBase64))
                    val text = work.keepwriting.core.VoiceInput.textOf((r as? DsbotApi.Result.Ok)?.value)
                    // 失败不静默丢弃：服务端拒绝带其 message，传输/会话失败给通用网络文案（同 manageAction 的 errorText 约定）
                    val error = (r as? DsbotApi.Result.BotError)?.message
                        ?: if (r is DsbotApi.Result.Failure) work.keepwriting.core.BotManage.errorText(null, null) else null
                    mainHandler.post { onDone(text, error) }
                }
            },
            read = { endpoint, payload, cb ->
                executorFor(endpoint).execute {
                    val r = postBot(endpoint, payload)
                    mainHandler.post { cb(r) }
                }
            },
            actionRaw = ::manageActionRaw,
        )
    }

    override fun stop() {
        // 与「取走待建会话的地址 + 投递第二段」互斥（见 onProbeReachable）：停用一旦开始就不再取地址，地址留给下一个连接
        synchronized(probeHandoff) {
            stopped = true
            probeGeneration.incrementAndGet()
            // 等用户确认的连接前检查在 probeWorker 上，优雅关闭打断不了它：取消并中断，收起确认框、放掉
            // HomeAccess 的流程锁（home-checkin-cancel、home-checkin-cancel-all）。被新周期取代、仍在等用户确认的旧检查也留着，
            // 只取消最新一个会漏掉它；只取消这些，已入队的 token 第二段仍要跑完
            homeCheckInFuture.forEach { it.cancel(true) }
            homeCheckInFuture.clear()
        }
        networkCallback?.let { cb ->
            runCatching {
                graph.connectivityManager?.unregisterNetworkCallback(cb)
            }
            networkCallback = null
        }
        if (graph.offlineCacheCleared === offlineCacheClearedHook) graph.offlineCacheCleared = null
        if (graph.offlineMediaQueueCleared === offlineMediaQueueClearedHook) graph.offlineMediaQueueCleared = null
        if (graph.homeReconnect === homeReconnectHook) graph.homeReconnect = null
        if (graph.nativeSession.onHomeRejected === homeRejectedHook) graph.nativeSession.onHomeRejected = null
        // 无界面同步从不打开侧问面板：不为收尾去初始化它
        if (!headless) sideChatController.dispose()
        feedGeneration.incrementAndGet()
        offlineRetryGeneration.incrementAndGet()
        scheduler.shutdownNow()
        reconnectWorker.shutdownNow()
        stateFetchWorker.shutdownNow()
        // 优雅关闭：已入队的第二段探活带着只此一份的 token 地址，要让它把建会话跑完（fix-offline-first-display）；
        // 之后迟到的投递由 ShutdownTolerantExecutor 静默丢弃
        probeWorker.shutdown()
        prefetchQueue.stop()
        prefetchWorker.shutdownNow()
        readExecutor.shutdownNow()
        slowExecutor.shutdownNow()
        uploadExecutor.shutdownNow()
        executor.shutdownNow()
    }

    // ---- 后台同步的无界面模式（background-sync；以下只对 headless 连接生效，前台连接的既有行为不变）----

    /** state 应用的代际（executor 线程写）：全量或增量 state 成功应用后递增，[runHeadlessSync] 据此判断本轮是否已应用 state。 */
    private val headlessStateGeneration = AtomicLong(0)

    /** 无界面一轮里遇到的失败（executor 线程写、轮询线程读）：首个失败即结束本轮，不等超时。 */
    @Volatile
    private var headlessFailure: BackgroundSyncPolicy.SyncResult? = null

    /** 记下无界面一轮的失败：以首个为准（executor 线程）。 */
    private fun failHeadless(result: BackgroundSyncPolicy.SyncResult) {
        if (headlessFailure == null) headlessFailure = result
    }

    /** 无界面一轮里状态机的终态即本轮结果（executor 线程）：会话失效、Host 被拒与确认不可达都不等超时。 */
    private fun recordHeadlessStatus(next: DsbotConnection.Status) {
        when (next) {
            DsbotConnection.Status.AUTH_EXPIRED -> failHeadless(BackgroundSyncPolicy.SyncResult.AUTH_REQUIRED)
            DsbotConnection.Status.FORBIDDEN_HOST -> failHeadless(BackgroundSyncPolicy.SyncResult.FORBIDDEN)
            DsbotConnection.Status.OFFLINE -> failHeadless(BackgroundSyncPolicy.SyncResult.UNREACHABLE)
            else -> {}
        }
    }

    /**
     * 无界面同步的一轮（background-sync）：在 Worker 线程调用，状态一律经 executor 串行读取。
     * 经既有状态机走探测 → gate → state 应用 → 全部会话预取与队列补发；headless 守卫见各处（不开 SSE、不起前台轮询、不碰页面）。
     * 完成：[BackgroundSyncPolicy.quiescent]（本轮已应用 state、预取空闲、不在补发且没有发送中的行）→ OK；
     * 途中失败（探活、state、补发断线、会话失效、Host 被拒）经 [headlessFailure] 立即收尾；[cancelled] 为真 → CANCELLED；
     * 超过 [timeoutMs] → TIMEOUT。这里不 stop()：由调用方在 finally 里收尾。
     */
    fun runHeadlessSync(timeoutMs: Long = 60_000, cancelled: () -> Boolean): BackgroundSyncPolicy.SyncResult {
        // 停用前台兜底轮询与退避重连（后台不按前台节奏探测）
        inForeground = false
        val startedAt = android.os.SystemClock.elapsedRealtime()
        // 本轮新应用到一次 state（全量或增量）才算「state 已应用」
        val generationAtStart = headlessStateGeneration.get()
        headlessFailure = null
        executor.execute {
            if (stopped) {
                failHeadless(BackgroundSyncPolicy.SyncResult.CANCELLED)
                return@execute
            }
            evaluateTunnelGate { machine.beginConnect() }
        }
        while (true) {
            if (stopped) return BackgroundSyncPolicy.SyncResult.CANCELLED
            if (cancelled()) return BackgroundSyncPolicy.SyncResult.CANCELLED
            headlessFailure?.let { return it }
            val remainingMs = timeoutMs - (android.os.SystemClock.elapsedRealtime() - startedAt)
            val stateApplied = headlessStateGeneration.get() != generationAtStart
            // flushing 只在 executor 上读写：判定（连同队列快照）投到 executor 上读，和状态变化串行。
            // state 未应用时 quiescent 必为 false，不往 executor 排队：它可能正阻塞在探测的 HTTP I/O 上（state 的网络已移到
            // stateFetchWorker，但无界面同步的探测仍占 executor），
            // 无超时地等它会让取消与本轮时限失效（前台接管后还会误伤在途行）；直接进入下一轮，每 HEADLESS_POLL_MS 都能响应。
            val quiet = if (!stateApplied) {
                false
            } else {
                // state 已应用才判定，且限时等待：补发期的上传 / RPC 等慢调用挡不住取消与时限
                val waitMs = remainingMs.coerceAtMost(HEADLESS_POLL_MS).coerceAtLeast(1L)
                val probe = executor.submit<Boolean> {
                    val sendingRows = graph.sendQueue.snapshot.count { it.state == work.keepwriting.core.SendQueue.State.SENDING }
                    BackgroundSyncPolicy.quiescent(stateApplied, prefetchQueue.isIdle, flushing, sendingRows)
                }
                try {
                    probe.get(waitMs, TimeUnit.MILLISECONDS)
                } catch (_: java.util.concurrent.TimeoutException) {
                    // 这一轮没等到判定：取消它（不打断在途调用），下一轮再看
                    probe.cancel(false)
                    false
                } catch (_: java.util.concurrent.CancellationException) {
                    return BackgroundSyncPolicy.SyncResult.CANCELLED // executor 已关闭：连接已收尾
                } catch (_: java.util.concurrent.ExecutionException) {
                    return BackgroundSyncPolicy.SyncResult.CANCELLED
                }
            }
            if (quiet) return BackgroundSyncPolicy.SyncResult.OK
            if (remainingMs <= 0) return BackgroundSyncPolicy.SyncResult.TIMEOUT
            try {
                Thread.sleep(HEADLESS_POLL_MS)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
                return BackgroundSyncPolicy.SyncResult.CANCELLED
            }
        }
    }

    /**
     * 等在途的后台同步收尾（background-sync 的前台接管）：后台同步看到 [AppGraph.appForeground] 即让出，并在
     * finally 里停连接、把遗留的发送中行置回未发送、最后放开同步闸。这里在调用线程上最多等约 2 秒、每 50ms 复查。
     * [start] 与 [onForeground] 两处都要调用（冷启动的 start 早于 onForeground，只挡一处不够），且都在 probeWorker 上等、
     * 等完再投 executor（fix-offline-first-display）：状态 executor 不为这最长 2 秒的等待停摆。
     */
    private fun awaitBackgroundSyncIdle() {
        val deadline = android.os.SystemClock.elapsedRealtime() + BACKGROUND_SYNC_TAKEOVER_WAIT_MS
        while (graph.backgroundSyncActive.get() && android.os.SystemClock.elapsedRealtime() < deadline) {
            try {
                Thread.sleep(BACKGROUND_SYNC_TAKEOVER_POLL_MS)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
                return
            }
        }
    }

    // ---- 隧道联动（executor 线程）----

    private fun evaluateTunnelGate(ready: () -> Unit) {
        // 无界面同步：隧道由调用方在同步前拉起（仅连接成功才进来），这里不判定也不出面板
        if (headless) {
            ready()
            return
        }
        val clean = graph.cleanUrl ?: return
        if (!graph.needsTunnel(clean) || tunnel.state == TunnelStateMachine.State.CONNECTED) {
            tunnelPanel = null
            ready()
            return
        }
        endRefresh()
        tunnelPanel = if (tunnel.state == TunnelStateMachine.State.NOT_CONFIGURED) {
            TunnelPanelData(
                titleRes = R.string.tunnel_prompt_title,
                detail = "",
                hintRes = R.string.tunnel_prompt_detail,
                showRetry = false,
            )
        } else {
            TunnelPanelData(
                titleRes = R.string.tunnel_wait_title,
                titleArg = tunnel.state.name,
                detail = tunnel.failureReason,
                hintRes = R.string.tunnel_wait_hint,
                showRetry = true,
            )
        }
    }

    // ---- DsbotConnection.Listener 落地（executor 线程；connectFeed 的订阅循环在 feed 线程）----

    override fun onStatus(next: DsbotConnection.Status) {
        // 自动重连的每次尝试都会短暂回到 CONNECTING：仍在不可达期间时对外保持离线（状态条不闪「连接中」），
        // 也不撤错误页与离线提示，免得界面闪成空白
        if (next == DsbotConnection.Status.CONNECTING && offlineReconnectActive) return
        val previous = status
        status = next
        // 离开在线即作废当前连接的 state 就绪（fix-android-retry-before-first-state）：下一次在线要等新的 state 应用。
        // feed 轮换不改变状态、不经过这里，不会把仍在在线的连接误判成「尚未应用 state」
        if (next != DsbotConnection.Status.ONLINE) stateReady = false
        if (next == DsbotConnection.Status.OFFLINE) versionBanner = null
        if (next == DsbotConnection.Status.ONLINE) {
            offlineFailureGate.reset()
            // 恢复在线（含第一次连上）：全部缓存会话的首页静默刷新一遍（auto-sync-on-reconnect）
            refreshCachedChatsOnReconnect()
            // 无界面同步没有页面：不起前台兜底轮询，也不预取上次打开的聊天
            if (!headless) {
                startPolling()
                prefetchLastChat()
            }
            // 恢复在线（含带着排队消息启动后第一次连上）：按先后补发离线期间排队的消息，退避归零
            flushAttempt = 0
            flushQueuedSends()
        } else {
            flushRetryGeneration.incrementAndGet() // 离开在线：未到点的补发重试作废，等下次恢复在线
            prefetchQueue.pause() // 不在线（连接中、重连中、离线查看、会话失效）不预取
        }
        if (next != DsbotConnection.Status.OFFLINE) errorMessage = null
        // 收窄 leaveOffline（fix-android-offline-queue-robustness）：只在真正退出离线查看、或进入在线 / 会话失效 / 禁用主机时才清退避与 offlineReconnectActive；
        // 自动重连的首败转 RECONNECTING 与每次尝试的 CONNECTING 不再清零 reconnectCoordinator 的退避 / 连败（两连败闸与重连参数不变）
        if ((previous == DsbotConnection.Status.OFFLINE && next != DsbotConnection.Status.OFFLINE) || next == DsbotConnection.Status.ONLINE || next == DsbotConnection.Status.AUTH_EXPIRED || next == DsbotConnection.Status.FORBIDDEN_HOST) leaveOffline()
        if (headless) recordHeadlessStatus(next)
    }

    /** 结束不可达期间：退避归零，聊天页不再用离线提示代替加载失败。 */
    private fun leaveOffline() {
        offlineReconnectActive = false
        reconnectCoordinator.reset()
        offlineNotice = null
        // 无界面同步没有页面可刷新；控制器也留到补发时（state 已应用后）再初始化——
        // 0.4.7 二进制上传通道已改为始终注入、由控制器在发送时判定，不再有「过早初始化按空快照把通道定成 null」的问题
        if (!headless) {
            chatController.leaveOfflineViewing()
            agentChatController.leaveOfflineViewing()
            roomChatController.leaveOfflineViewing()
        }
    }

    /**
     * 判定不可达（offline-viewing）：只要该源有可看的内容——正在显示的团队列表，或本地库里存的团队列表——
     * 就保留或回填内容并进入离线查看（状态离线 + 顶部离线提示条）；什么都没有才显示原本的本地错误页。
     * 回填只更新列表与偏好，不通知连接状态机：走正常 state 路径会被当成在线，启动轮询与 feed。
     */
    private fun enterOffline(clean: String, reason: ProbeFailure.Reason) {
        // syncOrigin 已保证：team 非空时它一定属于当前源
        val origin = offline.originOf(clean)
        val reasonMessage = reasonText(reason)
        if (team == null) {
            val cached = offline.loadState(origin)
            val value = (DsbotApi.parseResponse(200, cached ?: "") as? DsbotApi.Result.Ok)?.value
            val full = value?.let { DsbotModels.decodeState(it) }
            if (full != null) applyTeamContent(full, origin)
        }
        val canView = team != null
        errorMessage = if (canView) null else reasonMessage
        offlineNotice = if (canView) OfflineNotice(clean, reasonMessage) else null
        val hint = tr("离线，暂无缓存内容", "Offline, no cached content yet")
        // 无界面同步不碰页面（控制器留到补发时再初始化）
        if (!headless) {
            chatController.offlineHint = if (canView) hint else null
            agentChatController.offlineHint = if (canView) hint else null
            roomChatController.offlineHint = if (canView) hint else null
        }
    }

    /** 团队内容上屏的共用部分（在线的 state 应用与离线回填都走这里）：state 快照与团队列表。 */
    private fun applyTeamContent(full: DsbotModels.State, origin: String?) {
        lastState = full
        stateReady = false // 这里上屏的未必是当前连接的在线 state（离线回填也走这里）；在线全量随后由 applyStateResult 置为就绪
        stateSnapshot = full
        team = TeamHome.assemble(full)
        contentOrigin = origin
        updateTeamDerived()
    }

    /**
     * 由当前 state 快照派生的团队偏好、用户主题与群名册。全量与增量应用后都要刷新：在线期间 feed 触发的
     * state 拉取几乎都返回增量，团队偏好在网页端或本端改动后靠这里生效（dsbot-prefs-theme）。
     */
    private fun updateTeamDerived() {
        // 无界面同步不写界面的团队偏好、主题与群名册（群名册同步会初始化控制器，留到补发时）
        if (headless) return
        // 团队偏好（dsbot-prefs-theme）：供配色与聊天布局使用；只在变化时写，避免无谓重组
        val prefs = work.keepwriting.core.TeamPrefs.decode(stateSnapshot?.raw)
        if (prefs != graph.teamPrefs) graph.teamPrefs = prefs
        // 用户自定义主题（dsbot043-appearance）：随 teamPrefs 一并更新（配色与主题列表用）
        val userThemes = work.keepwriting.core.TeamPrefs.decodeThemes(stateSnapshot?.raw)
        if (userThemes != graph.userThemes) graph.userThemes = userThemes
        // 预取群聊前同步团队名册，避免首屏缓存缺成员颜色与当前名称
        roomChatController.roster = work.keepwriting.core.RoomChat.roster(stateSnapshot?.raw)
    }

    /**
     * 换了 harness 源（offline-viewing 的按源隔离）：内存里上一个源的团队内容不得继续显示，其它源的缓存立即清除。
     * 同一个源的每次重试都经过这里，已处理过的源直接返回。
     */
    private fun syncOrigin(origin: String?) {
        if (origin == purgedForOrigin) return
        val purgedBefore = purgedForOrigin
        purgedForOrigin = origin
        if (origin != null && contentOrigin != null && contentOrigin != origin) {
            lastState = null
            stateReady = false // 换源：上一个源的快照作废
            stateSnapshot = null
            team = null
            contentOrigin = null
        }
        if (origin == null) return
        if (purgedBefore != null) {
            // 换了源：页面看到的上一个源的排队行立即清掉，不等写线程排到
            shownQueueRows = emptyList()
            onSendQueueChanged()
        }
        graph.offlineWriter.execute {
            offline.purgeOtherOrigins(origin)
            // 阅读位置同样按源隔离：旧源的记录没有意义（reading-position-persistence）
            graph.readingAnchors.purgeOtherOrigins(origin)
            // 换源：上一个源的离线附件/录音暂存文件随其队列行一起清除（offline-media-outbox）；先取旧源再 activate
            graph.sendQueue.origin?.takeIf { it != origin }?.let { old -> graph.offlineMediaStore.deleteAll(old) }
            // 队列同样按源隔离：第一次指定源时读库并做启动恢复（遗留的发送中转未发送、已发送的删除）
            graph.sendQueue.activate(origin)
            // 启动恢复留下的「未发送」纯文字行不留未发送：收口为对应会话的草稿（chat-draft-persistence）；媒体 / 语音行保持未发送可重试
            reclaimFailedTextRows(graph)
            // 启动孤儿扫描（offline-media-outbox）：删掉当前源暂存目录里没有被任何队列行引用的文件（崩溃残留），
            // 队列行引用的文件保留
            val referenced = graph.sendQueue.snapshot.filter { it.origin == origin }.flatMap { it.media }.map { it.fileName }.toSet()
            graph.offlineMediaStore.sweep(origin, referenced)
            // 回 executor 刷新页面看到的队列：启动恢复留下的行、新源的排队行这时才看得到
            executor.execute { onSendQueueChanged() }
        }
    }

    // ---- 离线排队消息的补发（chat-offline-send-queue）----

    /**
     * 恢复在线后开始（或继续）补发：同一时刻只有一个补发循环；离线时不补发。
     * 上一条还没回来时只留一个标记：恢复在线的这次要求不能丢，否则迟到的不成功结果会让剩余的行一直等到下一次上线。executor 线程。
     * 首个 state 还没应用而 state 请求在途时同样只留标记（[flushAfterState]）：空快照会让文件附件误走旧上传链路，
     * 等 fetchStateOnce 回投结束（成败不论）再放行。
     * 入队成功（onDone(ok)）后也会调用：与 onStatus 同在 executor 上串行，入队途中恢复在线的行不会漏发。
     */
    private fun flushQueuedSends() {
        if (status != DsbotConnection.Status.ONLINE) return
        if (lastState == null && stateFetchRunning) {
            flushAfterState = true
            return
        }
        if (flushing) {
            flushRerun = true
            return
        }
        flushing = true
        flushRerun = false
        claimNextQueued()
    }

    /** 本轮补发结束：在途期间又要求过补发时再看一眼队列。executor 线程。 */
    private fun endFlush() {
        flushing = false
        if (flushRerun) flushQueuedSends()
    }

    /** 从写线程认领最早的排队行（落盘为发送中），再交回 executor 发出；没有排队行即结束本轮补发。 */
    private fun claimNextQueued() {
        graph.offlineWriter.execute {
            val row = graph.sendQueue.claimNext()
            executor.execute {
                if (row == null) {
                    endFlush()
                    flushAttempt = 0
                    onSendQueueChanged()
                    return@execute
                }
                onSendQueueChanged()
                if (status != DsbotConnection.Status.ONLINE) {
                    // 认领之后才发现已经离线：这一行还没发出，放回排队，等下次连上继续
                    graph.offlineWriter.execute {
                        graph.sendQueue.requeue(row.id)
                        executor.execute { onSendQueueChanged() }
                    }
                    endFlush()
                    return@execute
                }
                val onDone: (work.keepwriting.core.SendOutcome) -> Unit = { onQueuedResult(row, it) }
                dispatchQueuedRow(row, onDone)
            }
        }
    }

    /**
     * 队列行的统一分派入口（offline-media-outbox，executor 线程）：按行类型分给对应的发送路径——
     * 语音行（待转写）走转写路径、带附件的行走控制器的上传流水线、纯文字行按入队通道交回对应聊天控制器。
     * 补发循环的认领与未发送行的手动重试都从这里进，结果经 [onDone] 交回。
     */
    private fun dispatchQueuedRow(row: work.keepwriting.core.SendQueue.Row, onDone: (work.keepwriting.core.SendOutcome) -> Unit) {
        if (row.voicePending) {
            transcribeQueuedRow(row, onDone)
            return
        }
        if (row.media.isNotEmpty()) {
            // 带附件的行（offline-media-outbox）：交对应聊天控制器按当前远端模式逐个上传再提交，私聊与群聊同一分流
            when (row.via) {
                work.keepwriting.core.SendQueue.Via.PROMPT -> roomChatController.dispatchQueuedMedia(row, onDone)
                work.keepwriting.core.SendQueue.Via.BOT_SEND -> chatController.dispatchQueuedMedia(row, onDone)
                work.keepwriting.core.SendQueue.Via.AGENT_SEND -> onDone(work.keepwriting.core.SendOutcome.REJECTED) // Agent 会话保持纯文字，不会有媒体行
            }
            return
        }
        when (row.via) {
            work.keepwriting.core.SendQueue.Via.PROMPT -> roomChatController.dispatchQueued(row, onDone)
            work.keepwriting.core.SendQueue.Via.AGENT_SEND -> agentChatController.dispatchQueued(row, onDone)
            work.keepwriting.core.SendQueue.Via.BOT_SEND -> chatController.dispatchQueued(row, onDone)
        }
    }

    /**
     * 离线语音行补发（offline-media-outbox）：慢执行器读暂存录音调 speech-transcribe。转写非空时先把文字写回队列行
     * （清待转写标记并清空该行媒体，写线程落盘），再删录音，再按该行聊天通道用原 requestId 发送文字——文字先落库，
     * 之后发送失败或进程被杀都不双丢。转写为空、被拒绝（含 bot/unavailable）转未发送并保留录音、继续下一条；
     * 网络失败转未发送并停止本轮；录音文件缺失转未发送继续。
     */
    private fun transcribeQueuedRow(row: work.keepwriting.core.SendQueue.Row, onDone: (work.keepwriting.core.SendOutcome) -> Unit) {
        val origin = offline.originOf(graph.cleanUrl)
        val fileName = row.media.firstOrNull()?.fileName
        if (origin == null || fileName == null) {
            onDone(work.keepwriting.core.SendOutcome.REJECTED)
            return
        }
        slowExecutor.execute {
            val wav = try {
                graph.offlineMediaStore.file(origin, fileName).takeIf { it.isFile }?.readBytes()
            } catch (_: Exception) {
                null
            }
            if (wav == null) {
                executor.execute { onDone(work.keepwriting.core.SendOutcome.REJECTED) }
                return@execute
            }
            val r = postBot("speech-transcribe", work.keepwriting.core.VoiceInput.transcribeBody(android.util.Base64.encodeToString(wav, android.util.Base64.NO_WRAP)))
            val text = (r as? DsbotApi.Result.Ok)?.let { work.keepwriting.core.VoiceInput.textOf(it.value) }?.trim()
            when {
                r is DsbotApi.Result.Ok && text.isNullOrEmpty() -> executor.execute { onDone(work.keepwriting.core.SendOutcome.REJECTED) }
                r is DsbotApi.Result.Ok && text != null -> graph.offlineWriter.execute {
                    // 先写回文字（清 voicePending、清空 media），再删录音；行已不在发送中（被清除/换源）就到此为止
                    val written = graph.sendQueue.updateTranscribed(row.id, text, text)
                    if (written) graph.offlineMediaStore.delete(origin, fileName)
                    executor.execute {
                        // 行已不在队列（fix-android-offline-queue-robustness：转写途中被清除 / 换源，updateTranscribed 没写回）不能静默返回：
                        // 回调 REJECTED 让补发循环释放 flushing、继续下一条；onQueuedResult 对不存在的行 markFailed 是空操作，
                        // 手里的 row 还是转写前的旧快照（voicePending=true），不会误触纯文字草稿回退；这一行不 dispatch
                        if (!written) {
                            onDone(work.keepwriting.core.SendOutcome.REJECTED)
                            return@execute
                        }
                        onSendQueueChanged()
                        dispatchQueuedRow(row.copy(text = text, display = text, voicePending = false, media = emptyList()), onDone)
                    }
                }
                r is DsbotApi.Result.BotError -> executor.execute { onDone(work.keepwriting.core.SendOutcome.REJECTED) }
                r is DsbotApi.Result.Failure -> executor.execute {
                    onDone(if (r.reason == DsbotApi.Reason.NETWORK) work.keepwriting.core.SendOutcome.CONNECTION_LOST else work.keepwriting.core.SendOutcome.BLOCKED)
                }
            }
        }
    }

    /**
     * 一条排队消息有了结果：先在写线程记下状态（发送成功即删该行的暂存文件），再回 executor 决定继续、停止还是稍后重试。
     * [fromFlush] 为 false 表示这是未发送行手动重试的单条结算：只记状态与删文件、刷新队列视图，不推进补发循环。
     */
    private fun onQueuedResult(row: work.keepwriting.core.SendQueue.Row, outcome: work.keepwriting.core.SendOutcome, fromFlush: Boolean = true) {
        graph.offlineWriter.execute {
            // 实现评审 R1（N2）：按 id 取队列里的当前行——离线语音转写成功后行已写回文字、清掉 voicePending 与 media 并删了录音，
            // 结果回来时手里的 row 还是转写前的旧快照；成功 / 失败分支与纯文字判定都用当前行：转写后的语音行按纯文字退回草稿
            // （与「内容已退回输入框」提示一致），未转写 / 转写失败的语音行仍只转未发送可重试
            val current = graph.sendQueue.snapshot.firstOrNull { it.id == row.id } ?: row
            if (outcome == work.keepwriting.core.SendOutcome.SENT) {
                graph.sendQueue.markSent(current.id)
                deleteStagedMedia(current)
            } else {
                graph.sendQueue.markFailed(current.id)
                // 纯文字排队行补发失败（chat-draft-persistence）：不留「未发送」行——先转未发送，再从队列移除并把文字与
                // 待复用 requestId 退回该会话草稿（remove 返回 true 才回退，避免重复拼接）；带附件 / 未转写语音行只转未发送，草稿不承载附件
                if (current.media.isEmpty() && !current.voicePending) {
                    if (graph.sendQueue.remove(current.outboxId)) graph.phone.restoreChatDraft(current.chatKey, current.text, current.requestId)
                }
            }
            executor.execute {
                onSendQueueChanged()
                if (!fromFlush) return@execute
                when (outcome) {
                    // 已受理或被服务器拒绝都只影响这一条：继续补发下一条
                    work.keepwriting.core.SendOutcome.SENT, work.keepwriting.core.SendOutcome.REJECTED -> claimNextQueued()
                    // 网络失败：连接可能又断了，本轮停止；连接仍在时稍后按退避重试补发其余排队消息
                    work.keepwriting.core.SendOutcome.CONNECTION_LOST -> {
                        // 无界面同步：连接可能已断，本轮按不可达收尾；不排补发重试，也不另起连接检查
                        if (headless) {
                            endFlush()
                            failHeadless(BackgroundSyncPolicy.SyncResult.UNREACHABLE)
                            return@execute
                        }
                        endFlush()
                        scheduleFlushRetry()
                        // 补发遇网络失败：补发退避照旧，另立即做一次连接检查（android-reconnect-deadends）
                        nudgeReconnect()
                    }
                    // 会话失效、Host 未受信任：等用户重新认证后恢复在线再继续
                    work.keepwriting.core.SendOutcome.BLOCKED -> {
                        endFlush()
                        // 无界面同步：结果不带状态码，会话失效与 Host 被拒同归不重试的一类，按会话失效记结果
                        if (headless) failHeadless(BackgroundSyncPolicy.SyncResult.AUTH_REQUIRED)
                    }
                }
            }
        }
    }

    /** 发送成功后删掉该行引用的暂存文件（写线程；转写已写回的语音行 media 已清空，这里自然无事可做）。 */
    private fun deleteStagedMedia(row: work.keepwriting.core.SendQueue.Row) {
        val origin = offline.originOf(graph.cleanUrl) ?: return
        for (m in row.media) graph.offlineMediaStore.delete(origin, m.fileName)
    }

    /** 补发被网络失败打断：仍在线时按退避排定一次重试（不占状态 executor）；已离线则等下次恢复在线。 */
    private fun scheduleFlushRetry() {
        // 无界面同步不排补发重试定时（失败由 runHeadlessSync 记结果收尾）
        if (headless) return
        if (status != DsbotConnection.Status.ONLINE) {
            flushAttempt = 0
            return
        }
        val delay = work.keepwriting.core.FeedSync.defaultBackoffMs(flushAttempt++)
        val generation = flushRetryGeneration.incrementAndGet()
        scheduler.schedule(
            { executor.execute { if (flushRetryGeneration.get() == generation) flushQueuedSends() } },
            delay,
            TimeUnit.MILLISECONDS,
        )
    }

    /** 队列有变化：重画两个聊天控制器的发送箱，更新离线提示条的排队条数。executor 线程。 */
    private fun onSendQueueChanged() {
        // 无界面同步没有页面可重画；控制器留到补发时再初始化
        if (headless) return
        shownQueueRows = graph.sendQueue.snapshot
        queuedSends = shownQueueRows.count { it.state == work.keepwriting.core.SendQueue.State.QUEUED }
        chatController.onSendQueueChanged()
        agentChatController.onSendQueueChanged()
        roomChatController.onSendQueueChanged()
        if (graph.sendQueue.storageFailed && queuedSends > 0 && !queueStorageWarned) {
            queueStorageWarned = true
            postSnackbar(tr("排队消息没能保存到本地，关闭应用后会丢失", "Queued messages could not be saved and will be lost if the app closes"))
        }
    }

    /**
     * 不可达后自动重连（offline-auto-reconnect / android-network-reconnect）：前台按带抖动指数退避（1 秒起步、±25% 抖动、封顶 30 秒）定时重走探测与会话检查；
     * 后台不排定（回前台立即连一次）。定时只认代际：退到后台、恢复在线或被会话失效 / Host 被拒打断后一律作废。
     * 自动重连不经过隧道面板判定：离线查看期间不能被面板盖掉内容，隧道连上后有专门的联动重新连接。
     */
    private fun scheduleOfflineRetry() {
        offlineReconnectActive = true
        if (!inForeground) return
        val delay = reconnectCoordinator.nextBackoffDelayMs()
        val generation = offlineRetryGeneration.incrementAndGet()
        scheduler.schedule({ reconnectWorker.execute { probeOffline(generation) } }, delay, TimeUnit.MILLISECONDS)
    }

    private fun handleReconnectStep(generation: Long, step: work.keepwriting.core.NetworkReconnectCoordinator.StepResult) {
        executor.execute {
            if (stopped || offlineRetryGeneration.get() != generation) return@execute
            android.util.Log.i("DshReconnect", "event=step result=${step.javaClass.simpleName} delayMs=${(step as? work.keepwriting.core.NetworkReconnectCoordinator.StepResult.RetryScheduled)?.delayMs ?: 0} rebuilt=${(step as? work.keepwriting.core.NetworkReconnectCoordinator.StepResult.RetryScheduled)?.rebuilt ?: false} foreground=$inForeground")
            when (step) {
                work.keepwriting.core.NetworkReconnectCoordinator.StepResult.Connected -> {
                    offlineFailureGate.reset()
                    offlineReconnectActive = false
                    if (status != DsbotConnection.Status.ONLINE) {
                        machine.beginConnect()
                    }
                }
                is work.keepwriting.core.NetworkReconnectCoordinator.StepResult.ReachableWithAppError -> {
                    offlineFailureGate.reset()
                    offlineReconnectActive = false
                    if (status != DsbotConnection.Status.ONLINE) {
                        machine.beginConnect()
                    }
                }
                is work.keepwriting.core.NetworkReconnectCoordinator.StepResult.RetryScheduled -> {
                    offlineReconnectActive = true
                    // 两连败阈值（weak-network-chat-resilience）：闸跨三条离线入口累计，协调器的计数作补充；
                    // 首次网络层失败保持「重连中」并保留已显示内容，连续至少 2 次才进入离线查看
                    val confirmedOffline = offlineFailureGate.onNetworkFailure() || step.consecutiveFailures >= 2
                    if (status != DsbotConnection.Status.OFFLINE) {
                        refreshing = false
                        if (confirmedOffline) {
                            graph.cleanUrl?.let { enterOffline(it, ProbeFailure.Reason.TIMEOUT) }
                            machine.onUnreachable()
                        } else {
                            machine.onNetworkFailure()
                        }
                    }
                    if (inForeground) {
                        val nextGen = offlineRetryGeneration.incrementAndGet()
                        scheduler.schedule({ reconnectWorker.execute { probeOffline(nextGen) } }, step.delayMs, TimeUnit.MILLISECONDS)
                    }
                }
                work.keepwriting.core.NetworkReconnectCoordinator.StepResult.WaitingNetwork -> {
                    // 前台等网络也续排下一次探活（不靠网络事件唤醒，回调丢失或次序错乱也不停摆）；后台不排
                    offlineReconnectActive = true
                    if (inForeground) {
                        val delay = reconnectCoordinator.nextBackoffDelayMs()
                        val nextGen = offlineRetryGeneration.incrementAndGet()
                        android.util.Log.i("DshReconnect", "event=wait-network delayMs=$delay")
                        scheduler.schedule({ reconnectWorker.execute { probeOffline(nextGen) } }, delay, TimeUnit.MILLISECONDS)
                    }
                }
                work.keepwriting.core.NetworkReconnectCoordinator.StepResult.DeferredInBackground -> Unit
            }
        }
    }

    /**
     * 到点的自动重连：在 reconnectWorker 上经 NetworkReconnectCoordinator 执行探活与僵死重建（不占状态 executor 与退避定时线程），
     * 结果回 executor 决定恢复连接或按抖动退避排下一次。探测只认排定它的代际，被取代的结果一律丢弃。
     */
    private fun probeOffline(generation: Long) {
        if (stopped || offlineRetryGeneration.get() != generation) return
        val step = reconnectCoordinator.onRetryTick()
        handleReconnectStep(generation, step)
    }

    /** 前台探活第一段（probeWorker，纯网络 I/O）：只拨号探活，不碰任何状态；结果回 [onProbeReachable]。 */
    private fun probeReachability(clean: String, gen: Long) {
        val probe = DialProbe.probe(clean, graph.connector)
        val reason = (probe as? DialProbe.ProbeResult.Unreachable)?.reason
        executor.execute { onProbeReachable(clean, gen, reason) }
    }

    /**
     * 探活结果回到状态 executor：连接已停用或代际已变即丢。不可达按原同步路径收尾（错误态报告、两连败闸、续排自动重连）；
     * 可达则取走待建会话的地址（只在 executor 消费一次）并把第二段交回 probeWorker。
     */
    private fun onProbeReachable(clean: String, gen: Long, reason: ProbeFailure.Reason?) {
        if (stopped || probeGeneration.get() != gen) return
        if (reason != null) {
            // 不可达一律产生错误态报告（显示错误页与进入离线查看都一样，不含载荷与聊天内容）
            graph.diagnostics.recordLoadError(clean, reason)
            onNetworkLayerFailure(clean, reason)
            scheduleOfflineRetry()
            return
        }
        synchronized(probeHandoff) {
            if (!stopped && probeGeneration.get() == gen) {
                val pendingRaw = graph.consumePendingRawUrl()
                probeWorker.execute { probeGate(clean, gen, pendingRaw) }
            }
        }
    }

    /** probeWorker 第二段的纯网络结果（不携带状态；状态由 [applyProbeOutcome] 在 executor 应用）。 */
    private sealed interface ProbeOutcome {
        /** 带 token 地址建会话被拒（token 无效或跨源重定向截断）：按会话未建立分流。 */
        data object SessionRejected : ProbeOutcome

        /** 建会话时网络失败。 */
        data object SessionNetworkError : ProbeOutcome

        /** gate 判定；[remote] 只在 gate 为 OK 时读取（与原同步路径的 gate 为 OK 才读版本与能力一致）。 */
        data class Gate(val gate: DsbotConnection.NativeGate, val remote: RemoteVersionInfo?) : ProbeOutcome
    }

    /**
     * 前台探活第二段（probeWorker，纯网络 I/O）：建会话或迁移 → gate（401 自动重试一次）→ 版本与能力集合，
     * 结果回 [applyProbeOutcome]。带着已取走的 token 地址时先把建会话做完（地址只此一份，这一步不看代际）；
     * 建完会话若连接已停用或代际已变就不再往下走，结果也不会被应用。
     */
    private fun probeGate(clean: String, gen: Long, pendingRaw: String?) {
        if (pendingRaw == null && !probeCurrent(gen)) return
        var outcome: ProbeOutcome? = null
        if (pendingRaw != null) {
            when (graph.nativeSession.establish(pendingRaw)) {
                NativeSession.EstablishResult.Ok -> {} // 成功：落到下方 gate
                is NativeSession.EstablishResult.Rejected -> outcome = ProbeOutcome.SessionRejected
                NativeSession.EstablishResult.NetworkError -> outcome = ProbeOutcome.SessionNetworkError
            }
        } else {
            graph.nativeSession.migrateFromWebViewIfNeeded(originOf(clean))
        }
        if (outcome == null) {
            if (!probeCurrent(gen)) return
            // gate：401 自动重试一次（session-expired-reauth）
            var gate = gateOf(clean)
            if (gate == DsbotConnection.NativeGate.AUTH_EXPIRED) gate = gateOf(clean)
            outcome = ProbeOutcome.Gate(gate, if (gate == DsbotConnection.NativeGate.OK) fetchRemoteVersion(clean) else null)
        }
        val result = outcome ?: return
        executor.execute { applyProbeOutcome(clean, gen, result) }
    }

    /** 探活结果是否仍属于当前连接周期（executor 或 probeWorker 线程只读）：停用或代际已变的结果一律丢弃。 */
    private fun probeCurrent(gen: Long): Boolean = !stopped && probeGeneration.get() == gen

    /**
     * 应用前台探活第二段的结果（状态 executor）：与原同步路径逐支对应——建会话被拒分流会话失效；建会话的网络失败过
     * 两连败闸并续排自动重连；gate 为 OK 才接着应用版本与能力集合（顺序与原路径一致：先 gate，后版本与能力）。
     */
    private fun applyProbeOutcome(clean: String, gen: Long, outcome: ProbeOutcome) {
        if (stopped || probeGeneration.get() != gen) return
        when (outcome) {
            ProbeOutcome.SessionRejected -> machine.onGate(DsbotConnection.NativeGate.AUTH_EXPIRED)
            ProbeOutcome.SessionNetworkError -> {
                // 探测通但建会话时网络失败：按网络层失败过两连败闸（有内容就离线查看，否则错误页），说明仍是「连接失败」
                onNetworkLayerFailure(clean, ProbeFailure.Reason.OTHER)
                scheduleOfflineRetry()
            }
            is ProbeOutcome.Gate -> {
                machine.onGate(outcome.gate)
                outcome.remote?.let { applyRemoteVersion(it) }
            }
        }
    }

    /**
     * 绑定了家里电脑时的连接前检查（probeWorker，纯网络与等待）：刷新发现内容、确认已登录、必要时等用户确认身份，
     * 全在 [HomeAccess.checkIn] 里；这里不碰任何状态，结论回 [applyHomeCheckIn] 应用（home-checkin-async）。
     * checkIn 抛出的异常兜底为不可达（home-checkin-cancel-all）：submit 会吞掉未捕获的异常，不兜底连接会静默停在「连接中」。
     */
    private fun probeHomeCheckIn(gen: Long) {
        // 排队期间已被取代或连接已停用：不再白跑一次网络，也不再弹确认
        if (!probeCurrent(gen)) return
        val result = try {
            graph.home.checkIn(foreground = !headless && inForeground)
        } catch (e: Exception) {
            // 按不可达回 executor，走既有的网络层失败处理（错误态报告、重连排期）。日志只带异常类型，不带正文与地址；
            // stop() 的中断也落在这里，回 executor 由代际守卫丢弃
            android.util.Log.w("DshReconnect", "event=home-checkin-failed error=${e.javaClass.simpleName}")
            HomeAccess.CheckIn.Unreachable(ProbeFailure.Reason.OTHER)
        }
        executor.execute { applyHomeCheckIn(gen, result) }
    }

    /**
     * 应用连接前检查的结论（状态 executor；无界面同步的同步路径见 [checkInAtHomeSync]，两者逐支对应）：可以连接就交给
     * [probeHomeVersion] 先取版本与能力、再进 gate 应用（home-version-before-gate）；家里不可达按网络层失败处理
     * （错误态报告、两连败闸、续排自动重连）；要确认身份、重新绑定或发现冒充者时结束刷新并分流会话失效，
     * 原因由 homeProblem 给出说明与操作。
     */
    private fun applyHomeCheckIn(gen: Long, result: HomeAccess.CheckIn) {
        if (stopped || probeGeneration.get() != gen) return
        graph.refreshHomeAddresses()
        val clean = graph.cleanUrl ?: return
        syncOrigin(offline.originOf(clean))
        homeProblem = result.takeIf { it != HomeAccess.CheckIn.Ready && it !is HomeAccess.CheckIn.Unreachable }
        when (result) {
            HomeAccess.CheckIn.Ready -> {
                // 先取完版本与能力再进 gate（home-version-before-gate）：gate 会开 feed，首帧 hello 若先于能力集合到达，
                // onFeedHello 会在状态 executor 上同步重读版本
                probeWorker.execute { probeHomeVersion(clean, gen) }
            }
            is HomeAccess.CheckIn.Unreachable -> {
                graph.diagnostics.recordLoadError(clean, result.reason)
                onNetworkLayerFailure(clean, result.reason)
                scheduleOfflineRetry()
            }
            else -> {
                endRefresh()
                machine.onGate(DsbotConnection.NativeGate.AUTH_EXPIRED)
            }
        }
    }

    /**
     * 连接前检查通过后读版本与能力（probeWorker，纯网络：update-check 与 hello 两个请求）；结果带着代际守卫回状态 executor
     * 先进 gate 再应用（home-version-before-gate：与非 home 路径同一顺序，feed 首帧 hello 到达时能力集合已就绪）。
     */
    private fun probeHomeVersion(clean: String, gen: Long) {
        // 排队期间已被取代或连接已停用：不再白跑两次网络
        if (!probeCurrent(gen)) return
        val remote = fetchRemoteVersion(clean)
        executor.execute {
            if (probeCurrent(gen)) {
                machine.onGate(DsbotConnection.NativeGate.OK)
                applyRemoteVersion(remote)
            }
        }
    }

    /**
     * 连接流程的探活与 gate（状态机在 executor 上回调；启动、重试、回前台、网络恢复都会走到）。
     * 无界面同步（headless）保持原同步路径 [probeAndGateSync]；前台连接在这里只做源同步并开新代际，阻塞网络 I/O
     * 交给 probeWorker（fix-offline-first-display），结果按代际回 executor 应用，状态 executor 不再被网络占住。
     */
    override fun probeAndGate() {
        if (headless) {
            probeAndGateSync()
            return
        }
        // 每个连接周期一个新代际：退后台、手动重试、停用与下一次连接都会让在途的旧结果作废（在途的连接前检查同样受它守卫）
        val gen = probeGeneration.incrementAndGet()
        if (graph.home.bound) {
            // 绑定了家里电脑：连接前检查（刷新发现、确认已登录、必要时等用户确认身份）全是网络与等待，同样不在状态 executor 上做。
            // 在交接锁内提交并登记它的 Future（home-checkin-cancel）：stop() 不会夹在「提交」与「登记」之间漏掉取消，
            // 停用一旦开始也不再提交。每个周期各留一份（home-checkin-cancel-all）：被新周期取代的旧检查不会自己结束，
            // 仍在等用户确认时还占着 HomeAccess 的流程锁，stop() 要能逐个中断；提交前只清掉已完成的，不覆盖仍在途的
            synchronized(probeHandoff) {
                if (!stopped) {
                    homeCheckInFuture.removeAll { it.isDone }
                    homeCheckInFuture.add(probeWorker.submit { probeHomeCheckIn(gen) })
                }
            }
            return
        }
        homeProblem = null
        val clean = graph.cleanUrl ?: return
        syncOrigin(offline.originOf(clean))
        probeWorker.execute {
            // 排队期间已被取代或连接已停用：不再白跑一次网络
            if (stopped || probeGeneration.get() != gen) return@execute
            probeReachability(clean, gen)
        }
    }

    /**
     * 原同步探活路径（仅无界面同步，background-sync）：探活 → 取走待建会话的地址 → 建会话或迁移 → gate → 版本与能力，
     * 全部在调用线程（状态 executor）上顺序完成。无界面同步的 Worker 线程等的就是这批状态与结果，不经前台的异步探活；
     * 两连败闸与离线查看是前台的事，这里只记结果收尾。
     */
    private fun probeAndGateSync() {
        if (graph.home.bound) {
            checkInAtHomeSync()
            return
        }
        homeProblem = null
        val clean = graph.cleanUrl ?: return
        syncOrigin(offline.originOf(clean))
        val probe = DialProbe.probe(clean, graph.connector)
        if (probe !is DialProbe.ProbeResult.Reachable) {
            val reason = (probe as DialProbe.ProbeResult.Unreachable).reason
            // 不可达一律产生错误态报告（显示错误页与进入离线查看都一样，不含载荷与聊天内容）
            graph.diagnostics.recordLoadError(clean, reason)
            // 无界面同步：探活失败即本轮不可达，记结果收尾（两连败闸与离线查看是前台的事）
            if (headless) failHeadless(BackgroundSyncPolicy.SyncResult.UNREACHABLE)
            onNetworkLayerFailure(clean, reason)
            scheduleOfflineRetry()
            return
        }
        // 保存带 token 地址后原生建立会话（executor 串行 → token 只被消费一次）
        val pendingRaw = graph.consumePendingRawUrl()
        if (pendingRaw != null) {
            when (graph.nativeSession.establish(pendingRaw)) {
                NativeSession.EstablishResult.Ok -> {} // 成功：落回下方 gate
                is NativeSession.EstablishResult.Rejected -> {
                    machine.onGate(DsbotConnection.NativeGate.AUTH_EXPIRED)
                    return
                }
                NativeSession.EstablishResult.NetworkError -> {
                    // 探测通但建会话时网络失败：按网络层失败过两连败闸（有内容就离线查看，否则错误页），说明仍是「连接失败」
                    if (headless) failHeadless(BackgroundSyncPolicy.SyncResult.UNREACHABLE)
                    onNetworkLayerFailure(clean, ProbeFailure.Reason.OTHER)
                    scheduleOfflineRetry()
                    return
                }
            }
        } else {
            graph.nativeSession.migrateFromWebViewIfNeeded(originOf(clean))
        }
        // gate：401 自动重试一次（session-expired-reauth）
        var gate = gateOf(clean)
        if (gate == DsbotConnection.NativeGate.AUTH_EXPIRED) gate = gateOf(clean)
        machine.onGate(gate)
        if (gate == DsbotConnection.NativeGate.OK) checkVersion(clean)
    }

    /**
     * 绑定了家里电脑时的连接前检查（phone-home-access）：结论决定进入连接、离线还是说明页。
     * 只供无界面同步的同步路径调用；前台连接走 [probeHomeCheckIn] → [applyHomeCheckIn]，check-in 的网络与等待不在状态 executor 上。
     */
    private fun checkInAtHomeSync() {
        val result = graph.home.checkIn(foreground = !headless && inForeground)
        graph.refreshHomeAddresses()
        val clean = graph.cleanUrl ?: return
        syncOrigin(offline.originOf(clean))
        homeProblem = result.takeIf { it != HomeAccess.CheckIn.Ready && it !is HomeAccess.CheckIn.Unreachable }
        when (result) {
            HomeAccess.CheckIn.Ready -> {
                machine.onGate(DsbotConnection.NativeGate.OK)
                checkVersion(clean)
            }
            is HomeAccess.CheckIn.Unreachable -> {
                graph.diagnostics.recordLoadError(clean, result.reason)
                if (headless) failHeadless(BackgroundSyncPolicy.SyncResult.UNREACHABLE)
                onNetworkLayerFailure(clean, result.reason)
                scheduleOfflineRetry()
            }
            else -> {
                endRefresh()
                machine.onGate(DsbotConnection.NativeGate.AUTH_EXPIRED)
            }
        }
    }

    /**
     * 探活或建会话遇到一次网络层失败（weak-network-chat-resilience）：首次只保持「重连中」并保留已显示内容，
     * 由调用方续排下一次探活；连续第 2 次（core 的 OfflineFailureGate）才判定不可达、进入离线查看并通知状态机。
     * 已处于离线查看时保持不动。executor 线程。
     */
    private fun onNetworkLayerFailure(clean: String, reason: ProbeFailure.Reason) {
        refreshing = false
        if (status == DsbotConnection.Status.OFFLINE) return
        if (offlineFailureGate.onNetworkFailure()) {
            enterOffline(clean, reason)
            machine.onUnreachable()
        } else {
            machine.onNetworkFailure()
        }
    }

    private fun gateOf(clean: String): DsbotConnection.NativeGate = try {
        when (graph.nativeSession.apiRequest("GET", clean, null, null).status) {
            401 -> DsbotConnection.NativeGate.AUTH_EXPIRED
            403 -> DsbotConnection.NativeGate.FORBIDDEN_HOST
            else -> DsbotConnection.NativeGate.OK
        }
    } catch (_: Exception) {
        // 可达性已由 DialProbe 前置判定；gate 自身网络错误放行，残余错误交给 feed 层暴露
        DsbotConnection.NativeGate.OK
    }

    override fun connectFeed() {
        if (headless) {
            // 无界面同步不开 SSE 长连接，state 直接拉一次。状态机在 onGate(OK) 里同步调到这里，而
            // 探测流程里的 checkVersion 排在后面：投到 executor 队尾，等能力集合就绪后再取 state
            executor.execute { fetchStateOnce(null, null, quiet = true) }
            return
        }
        val generation = feedGeneration.incrementAndGet()
        // 续传游标在 executor 上读取（connectFeed 由状态机在 executor 上回调）；0.3.10 远端始终为 null
        val resumeId = machine.feedResumeId()
        Thread({
            val clean = graph.cleanUrl ?: return@Thread
            var end: work.keepwriting.core.HttpSocket.FeedEnd? = null
            var first = true
            try {
                // 当前聊天页是否补取由 feed hello 判定（onFeedHello：未续传才重拉，feed-rotation-resume-043）。
                // 帧投递、退避重置与游标推进都只认当前代际：被取代的旧连接迟到的帧不再投递、也不推进游标，
                // 否则新连接从较早的游标续传会把旧连接已投递的流式增量再补发一遍（重复拼进气泡）。
                end = graph.nativeSession.feed(
                    DsbotApi.url(clean, "/api/bot/feed"),
                    lastEventId = resumeId,
                    stop = { feedGeneration.get() != generation },
                    onFrameId = { id -> executor.execute { if (feedGeneration.get() == generation) machine.onFeedFrameId(id) } },
                ) { event, data ->
                    val isFirst = first
                    first = false
                    executor.execute {
                        if (feedGeneration.get() != generation) return@execute
                        // 收到首帧才算订阅建立并重置退避（连接失败不得把退避清零，否则断线重连恒为 1 秒）
                        if (isFirst) machine.onFeedConnected()
                        machine.onFeedEvent(event, data)
                        forwardChatEvent(event, data)
                    }
                }
            } catch (_: NativeSession.HomeRejectedException) {
                // 家里的网关拒绝：重新检查并说明原因，不按断线重试（phone-home-access）
                if (feedGeneration.get() == generation) homeRejectedHook()
                return@Thread
            } catch (e: Exception) {
                // feed HTTP 401：会话中途失效——路由 gate 复查（AUTH_EXPIRED 分流）而非盲退避；
                // 只信当前代际（复审修复：被取代的旧订阅迟到 401 不得误伤新会话）
                // 绑定后 dsh 地址与 token 都由家里代管，dsh 自己的 401 按断线退避重试
                if (e is work.keepwriting.core.FeedHttpException && e.status == 401 && !graph.home.bound &&
                    feedGeneration.get() == generation
                ) {
                    executor.execute { machine.onGate(DsbotConnection.NativeGate.AUTH_EXPIRED) }
                    return@Thread
                }
            }
            if (feedGeneration.get() == generation) {
                // 连接结束（非代际作废）：迁移入队 executor（不等待、不丢弃——复审修复）。0.4.3 服务端轮换（约 6 秒）
                // 返回 0 → 同代际立即带游标重连，状态与退避不变；其余为断线，退避时长在 scheduler 上定时、到点回 executor
                val ended = end
                // 订阅没建起来：先确认是不是 harness 已不可达（offline-viewing）。是就转入离线查看并交给不可达自动重连，
                // 不再按 feed 断线退避；仍可达（瞬时读错误、非 401 的 HTTP 错误）才走原有的断线重连
                val unreachable = if (ended == null) unreachableReason(clean) else null
                executor.execute {
                    if (unreachable != null) {
                        // 探测期间连接已被取代或 App 已退后台：旧订阅迟到的结论作废
                        if (feedGeneration.get() != generation) return@execute
                        val confirmedOffline = offlineFailureGate.onNetworkFailure()
                        if (confirmedOffline || status == DsbotConnection.Status.OFFLINE) {
                            // 连续至少 2 次确认不可达（或本来就在离线查看中）：转入离线查看并交给不可达自动重连
                            refreshing = false
                            enterOffline(clean, unreachable)
                            machine.onUnreachable()
                            scheduleOfflineRetry()
                            return@execute
                        }
                        // 首次确认不到可达（weak-network-chat-resilience）：按 feed 断线退避重连，保持重连中与已显示内容；
                        // 重连后仍确认不到才离线
                        android.util.Log.i("DshReconnect", "event=feed-unreachable confirmed=false")
                        val delay = machine.onFeedDisconnected()
                        if (delay == 0L) {
                            if (feedGeneration.get() == generation) connectFeed()
                        } else {
                            scheduleReconnect(delay, generation)
                        }
                        return@execute
                    }
                    val delay = if (ended != null) {
                        machine.onFeedEnded(ended.rotated, ended.lastEventId, ended.cleanEof, ended.durationMs)
                    } else {
                        machine.onFeedDisconnected()
                    }
                    if (delay == 0L) {
                        if (feedGeneration.get() == generation) connectFeed()
                    } else {
                        scheduleReconnect(delay, generation)
                    }
                }
            }
        }, "dsbot-feed").apply { isDaemon = true }.start()
    }

    private fun scheduleReconnect(delayMs: Long, generation: Long) {
        if (delayMs <= 0 || feedGeneration.get() != generation) return
        scheduler.schedule(
            // 到点时再核对代际：期间若已有新连接（如 state 取回失败触发的重连），不再重复建连
            { executor.execute { if (feedGeneration.get() == generation) machine.onBackoffElapsed() } },
            delayMs,
            TimeUnit.MILLISECONDS,
        )
    }

    /** harness 当前是否不可达（feed 线程调用）：返回不可达原因，可达返回 null。 */
    private fun unreachableReason(clean: String): ProbeFailure.Reason? =
        (DialProbe.probe(clean, graph.connector) as? DialProbe.ProbeResult.Unreachable)?.reason

    override fun fetchState(localRevision: String?, liveKey: String?) = fetchStateOnce(localRevision, liveKey, quiet = false)

    // ---- state 拉取的单飞登记（fix-android-state-fetch-off-executor；以下字段只在状态 executor 线程读写）----
    /** stateFetchWorker 上是否有一个 state 请求在途。 */
    private var stateFetchRunning = false
    /** 在途期间又有触发：本轮应用完后按最新 [lastState] 重跑一次，不并发、不堆积。 */
    private var stateFetchPending = false
    /** 待重跑是否需要整份 state：在途期间登记过 localRevision == null 的请求。 */
    private var stateFetchPendingFull = false
    /** 待重跑是否仍按 quiet：在途期间登记的请求全部 quiet 才是 quiet。 */
    private var stateFetchPendingQuiet = true

    /**
     * quiet=true（聊天条写操作后的补拉）：网络失败只放弃本次，不当作 feed 断线触发重连。
     * 只在状态 executor 线程调用：本方法只做单飞登记，state 请求的网络在 [stateFetchWorker] 上执行，
     * 应答经 executor.execute 回投后再应用（[applyStateResult] / [failHeadless] 始终在状态 executor 线程）。
     */
    private fun fetchStateOnce(localRevision: String?, liveKey: String?, quiet: Boolean) {
        if (stopped) return
        val full = localRevision == null
        // 单飞：已有在途请求时只登记一次待重跑，合并 full（本次要整份则整份）与 quiet（全部 quiet 才 quiet）后立即返回
        if (stateFetchRunning) {
            stateFetchPending = true
            stateFetchPendingFull = stateFetchPendingFull || full
            stateFetchPendingQuiet = stateFetchPendingQuiet && quiet
            return
        }
        stateFetchRunning = true
        // 连接代际（fix-android-connection-state-guards）：投 worker 之前取，回投时据此丢弃旧周期的迟到应答
        val generation = probeGeneration.get()
        stateFetchWorker.execute {
            if (stopped) return@execute
            val reply = try {
                requestState(localRevision, liveKey)
            } catch (_: Exception) {
                null // 网络异常按没取回处理（保留原有 headless / quiet 分支）
            }
            executor.execute {
                if (stopped) return@execute
                try {
                    if (reply == null) {
                        // 无界面同步：state 没取回（网络失败）——记结果立即收尾，不靠超时；前台照旧不动状态，等下一轮事件
                        if (headless) failHeadless(BackgroundSyncPolicy.SyncResult.UNREACHABLE)
                    } else {
                        applyStateResult(reply, quiet, generation)
                    }
                } finally {
                    // 无论成败都清在途；finally 保证应用抛异常时 running 也不会永久卡住
                    stateFetchRunning = false
                    if (stateFetchPending) {
                        val needFull = stateFetchPendingFull
                        val needQuiet = stateFetchPendingQuiet
                        stateFetchPending = false
                        stateFetchPendingFull = false
                        stateFetchPendingQuiet = true
                        // 在途期间登记的请求：按此刻最新的 lastState 重跑一次（要整份则不带 revision / liveKey）
                        val base = lastState
                        fetchStateOnce(if (needFull) null else base?.revision, if (needFull) null else base?.liveKey, needQuiet)
                    }
                    if (flushAfterState) {
                        // 押后的补发放行（成败不论）：上面若已登记重跑，stateFetchRunning 为真，flushQueuedSends 会再押后一次等重跑结束，不以空快照抢跑
                        flushAfterState = false
                        flushQueuedSends()
                    }
                }
            }
        }
    }

    /** state 应答：解码结果、应答原文（供离线缓存整份保存团队列表，offline-viewing）与发出请求时的源。 */
    private class StateReply(val parsed: DsbotApi.Result, val rawBody: String, val origin: String?)

    /** state 请求（在调用方线程执行网络：stateFetchWorker，或读线程上的补拉与兜底轮询）；弱网下按可缓存只读请求的小退避重试（weak-network-chat-resilience，state 不经 postBot），
     *  仍失败按既有语义返回 null（不动状态，下一轮事件重触发）。 */
    private fun requestState(localRevision: String?, liveKey: String?): StateReply? {
        val clean = graph.cleanUrl ?: return null
        // 带上次的 modelsKey：服务商/key 写入只换模型目录、不推进 revision，不带则目录永不刷新（dsbot-models-providers）
        val payloadJson = DsbotModels.statePayload(localRevision, liveKey, DsbotModels.modelsKey(lastState?.raw))
        val url = DsbotApi.url(clean, "/api/bot")
        val requestBody = DsbotApi.buildRequest("state", payloadJson).toByteArray()
        val origin = offline.originOf(clean)
        var rawBody: String? = null
        var parsed: DsbotApi.Result = try {
            val res = graph.nativeSession.apiRequest("POST", url, "application/json", requestBody)
            val body = res.bodyText()
            rawBody = body
            DsbotApi.parseResponse(res.status, body)
        } catch (_: Exception) {
            DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK) // 网络抖动：先按弱网策略重试，仍失败则不动状态
        }
        // 弱网下的小退避重试：网络失败、超时或 408 / 429 / 5xx 回退前先重试最多 MAX_RETRIES 次（300ms、1s 加抖动），
        // 额外重试总预算有上限；重试尝试走短超时的独立连接（retryReadRequest）。其它 4xx 与 Bot 业务错误不重试（shouldRetryRead）
        val retryStartedAt = android.os.SystemClock.elapsedRealtime()
        var attempt = 1
        while (attempt <= work.keepwriting.core.OfflineReadRetry.MAX_RETRIES && !stopped && shouldRetryRead("state", parsed, slow = false)) {
            val elapsed = android.os.SystemClock.elapsedRealtime() - retryStartedAt
            if (work.keepwriting.core.OfflineReadRetry.budgetExceeded(elapsed)) break
            if (!sleepForRetry(work.keepwriting.core.OfflineReadRetry.delayMs(attempt))) break
            try {
                val res = graph.nativeSession.retryReadRequest("POST", url, "application/json", requestBody)
                val body = res.bodyText()
                rawBody = body
                parsed = DsbotApi.parseResponse(res.status, body)
            } catch (_: Exception) {
                rawBody = null
                parsed = DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK)
            }
            attempt += 1
        }
        return rawBody?.let { StateReply(parsed, it, origin) }
    }

    /**
     * 应用 state 应答（executor 线程）。quiet=true：网络失败只放弃本次，不当作 feed 断线。
     * [generation] 是请求发起时的连接代际：与当前 [probeGeneration] 不符的迟到应答（手动重试、回前台新探活、退后台、停用之后才回来）
     * 整份丢弃，不让旧周期的 401 / 5xx 改动新周期的状态、刷新指示、认证分流与断线重连。
     */
    private fun applyStateResult(reply: StateReply, quiet: Boolean, generation: Long) {
        if (generation != probeGeneration.get()) return
        refreshing = false
        when (val parsed = reply.parsed) {
            is DsbotApi.Result.Ok -> {
                // 请求发出后地址已更换：上一个源迟到的 state 不再上屏，也不落进新源的缓存（offline-viewing 的按源隔离）
                if (reply.origin != offline.originOf(graph.cleanUrl)) return
                val full = DsbotModels.decodeState(parsed.value)
                val delta = DsbotModels.decodeStateDelta(parsed.value)
                var applied = false
                when {
                    full != null -> {
                        machine.onStateFetched(full)
                        applyTeamContent(full, reply.origin)
                        // 整份团队列表写进本地库（写线程、失败静默），供不可达时离线查看
                        val origin = reply.origin
                        if (origin != null) graph.offlineWriter.execute { offline.saveState(origin, reply.rawBody) }
                        applied = true
                    }
                    delta != null -> {
                        // 增量应答：合并 live 字段集后重组装（unchanged 无 live 字段时列表不变）
                        machine.onStateFetched(delta)
                        val current = lastState
                        if (current != null) {
                            val merged = DsbotModels.mergeDelta(current, delta)
                            lastState = merged
                            stateSnapshot = merged
                            team = TeamHome.assemble(merged)
                            // 增量同样可能带着偏好、主题或名册的改动：派生项照常刷新（与改动前一致）
                            updateTeamDerived()
                            applied = true
                        }
                    }
                    else -> {
                        // 未知形态：降级不崩溃，等下一轮事件。无界面同步没有下一轮：记结果立即收尾
                        if (headless) failHeadless(BackgroundSyncPolicy.SyncResult.UNREACHABLE)
                        return
                    }
                }
                // 当前连接已应用在线 state（全量，或基于现有快照合并成功的增量）：标记就绪，未发送行重试守卫据此放行
                // （fix-android-retry-before-first-state）；未知形态与无从合并的增量在上面 return 或 applied=false，不置就绪
                if (applied) stateReady = true
                // state（全量或增量）到手后排一遍全部会话首页的预取计划：新出现的会话自动补预取
                scheduleAllChatPrefetch()
                refreshAgentChat(quiet)
                if (headless) {
                    if (applied) {
                        // state 已应用，随后的预取计划与补发循环也已排定：完成判据从这一刻起生效
                        headlessStateGeneration.incrementAndGet()
                    } else {
                        // 增量却无从合并：本轮没有可用的 state，记结果收尾
                        failHeadless(BackgroundSyncPolicy.SyncResult.UNREACHABLE)
                    }
                }
            }
            is DsbotApi.Result.BotError -> {
                // 无界面同步：state 被业务拒绝，本轮不可能完成，记结果收尾
                if (headless) failHeadless(BackgroundSyncPolicy.SyncResult.UNREACHABLE)
            }
            is DsbotApi.Result.Failure -> when (parsed.reason) {
                DsbotApi.Reason.AUTH_EXPIRED -> {
                    if (headless) failHeadless(BackgroundSyncPolicy.SyncResult.AUTH_REQUIRED)
                    // 绑定后由 NativeSession 按网关错误码判断并触发重新检查，这里不当作旧的 token 会话失效
                    if (graph.home.bound) return
                    machine.onGate(DsbotConnection.NativeGate.AUTH_EXPIRED)
                }
                else -> {
                    if (headless) {
                        // 403 → Host 被拒；其余（网络、服务端错误）→ 不可达
                        failHeadless(if (parsed.reason == DsbotApi.Reason.FORBIDDEN_HOST) BackgroundSyncPolicy.SyncResult.FORBIDDEN else BackgroundSyncPolicy.SyncResult.UNREACHABLE)
                    }
                    if (!quiet) {
                        // 取增量失败按断线语义交给退避接管，不落入无提示死态
                        scheduleReconnect(machine.onFeedDisconnected(), feedGeneration.get())
                    }
                }
            }
        }
    }

    /** 最近一次 update-check 读到的远端完整更新视图（供概览页显示更新徽标并减少重复首读）。 */
    var lastUpdate by mutableStateOf<work.keepwriting.core.DsbotSystem.Update?>(null)
        private set

    fun cacheUpdate(update: work.keepwriting.core.DsbotSystem.Update) {
        lastUpdate = update
    }

    /** update-check 与 hello 能力集合的网络读取结果（不携带状态；由 [applyRemoteVersion] 在状态 executor 应用）。 */
    private class RemoteVersionInfo(
        val update: work.keepwriting.core.DsbotSystem.Update?,
        val remote: DsbotVersions.Remote?,
        val capabilities: Capabilities,
    )

    /**
     * 读 update-check 与 hello 能力集合（调用方线程执行，只做网络 I/O、不碰状态；fix-offline-first-display 起可跑在 probeWorker 上）：
     * update-check 读不到 → remote 为 null（UNKNOWN：不按版本提示）；hello 读不到 → 按旧远端的能力集合。
     */
    private fun fetchRemoteVersion(clean: String): RemoteVersionInfo {
        var decodedUpdate: work.keepwriting.core.DsbotSystem.Update? = null
        val remote = try {
            val res = graph.nativeSession.apiRequest(
                "POST", DsbotApi.url(clean, "/api/bot"),
                "application/json", DsbotApi.buildRequest("update-check").toByteArray(),
            )
            (DsbotApi.parseResponse(res.status, res.bodyText()) as? DsbotApi.Result.Ok)
                ?.let {
                    decodedUpdate = work.keepwriting.core.DsbotSystem.decodeUpdate(it.value)
                    DsbotVersions.fromUpdateCheck(it.value)
                }
        } catch (_: Exception) {
            null
        }
        val caps = try {
            val res = graph.nativeSession.apiRequest(
                "POST", DsbotApi.url(clean, "/api/bot"),
                "application/json", DsbotApi.buildRequest("hello", DsbotHello.REQUEST_PAYLOAD).toByteArray(),
            )
            Capabilities.from(DsbotApi.parseResponse(res.status, res.bodyText()))
        } catch (_: Exception) {
            Capabilities.LEGACY
        }
        return RemoteVersionInfo(decodedUpdate, remote, caps)
    }

    /** 最近一次 update-check 读到的远端版本（能力重读后重算提示条用）。 */
    private var lastRemoteVersion: DsbotVersions.Remote? = null

    /** 读 update-check 与 hello 能力集合并应用到状态：executor 线程上的既有调用方（feed 首帧 hello 的整体重读）。 */
    private fun checkVersion(clean: String) = applyRemoteVersion(fetchRemoteVersion(clean))

    /** 应用版本与能力集合并重算版本提示条（executor 线程）；新连接或远端重启时重置 session-queue-update 可用性探测。 */
    private fun applyRemoteVersion(info: RemoteVersionInfo) {
        lastUpdate = info.update
        lastRemoteVersion = info.remote
        debugHandshakeCount.incrementAndGet()
        logPixelConnEvent("handshake")
        mainHandler.post { queueUpdateSupported = true }
        capabilities = info.capabilities
        versionBanner = DsbotVersions.banner(lastRemoteVersion, capabilities)
    }

    /** feed 首帧 hello：远端重启/换插件（boot 变化或不再带 boot）时整体重读版本与能力集合；
     *  再按 (boot, seq) 游标决定提醒补齐或重取整体状态（dsbot-notices-banner）。 */
    override fun onFeedHello(hello: DsbotHello.FeedHello) {
        debugFeedOpenCount.incrementAndGet()
        logPixelConnEvent("feed_open")
        // 未续传（首连、游标失效、0.3.10 无 resumed）时断开窗口内的 message/stream 不会补发：补取当前聊天页（私聊与群聊）；
        // 0.4.3 续传成功（resumed=true）时服务端已按序补发，重拉会清空流式气泡，跳过
        if (hello.needsChatReload) {
            chatController.refreshIfOpen()
            roomChatController.refreshIfOpen()
        }
        if (capabilities.shouldReread(hello)) graph.cleanUrl?.let(::checkVersion)
        when (val action = noticeCursor.onHello(hello.boot, hello.seq)) {
            is NoticeCursor.HelloAction.Fill -> if (capabilities.has(NOTICES_CAPABILITY)) fetchNotices(action.boot, action.since)
            NoticeCursor.HelloAction.Reset -> fetchStateOnce(null, null, quiet = true)
            NoticeCursor.HelloAction.None -> {}
        }
    }

    // ---- 应用内提醒（dsbot-notices-banner / dsbot043-inbox；executor 线程读写）----

    /** 横幅：id 每次递增（重新计时 8 秒），保存原始 Notice 供组合期按当前语言动态生成文案，target 为点按进入的聊天。 */
    data class NoticeBanner(val id: Long, val notice: Notices.Notice, val target: String)

    var noticeBanner by mutableStateOf<NoticeBanner?>(null)
        private set
    private val noticeCursor = NoticeCursor()
    private var noticeId = 0L

    fun dismissNotice(id: Long) {
        executor.execute { if (noticeBanner?.id == id) noticeBanner = null }
    }

    /** 点按横幅（主线程）：进入目标聊天。 */
    fun openNotice(banner: NoticeBanner) {
        dismissNotice(banner.id)
        openChat(banner.target)
    }

    private fun bannerEnabled(): Boolean =
        runCatching { graph.noticePrefs.getBoolean(NOTICE_BANNER_KEY, true) }.getOrDefault(true)

    private fun handleNotice(dataJson: String) {
        if (!capabilities.has(NOTICES_CAPABILITY)) return
        val notice = Notices.decode(work.keepwriting.core.Json.parse(dataJson)) ?: return
        if (!noticeCursor.accept(notice)) return // 重复或乱序
        showNotices(listOf(notice))
    }

    /**
     * 从一批新提醒中经 core 的 pickBanner 选出要显示的一条（白名单内、非当前聊天的最后一条）：
     * 0.4.3（lastState 含 live.inbox）放开全部 16 种 NOTICE_KINDS，0.3.10 维持基础 5 种白名单；
     * 开关关闭时不显示；新提醒替换旧横幅并重新计时。
     */
    private fun showNotices(fresh: List<Notices.Notice>) {
        if (!bannerEnabled()) return
        val extended = work.keepwriting.core.TeamInbox.has(lastState?.raw)
        val notice = Notices.pickBanner(fresh, (page as? ShellPage.Chat)?.targetId, extended = extended) ?: return
        val target = Notices.target(notice)
        if (target.isEmpty()) return
        noticeBanner = NoticeBanner(++noticeId, notice, target)
    }

    /** 同一 boot 断线重连：notices {boot, since} 补齐（IO 线程请求，应答回 executor），只显示最新一条。 */
    private fun fetchNotices(boot: String, since: Long) {
        val payload = "{\"boot\":${work.keepwriting.core.JsonString.of(boot)},\"since\":$since}"
        readExecutor.execute {
            val result = postBot("notices", payload)
            executor.execute {
                // 请求在途期间远端已重启并 Reset 过：旧 boot 的应答作废，免得游标被改回旧 boot
                if (noticeCursor.boot != boot) return@execute
                val batch = (result as? DsbotApi.Result.Ok)?.let { Notices.decodeBatch(it.value) } ?: return@execute
                val outcome = noticeCursor.onBatch(batch)
                if (outcome.refetch) {
                    fetchStateOnce(null, null, quiet = true) // 缓冲越界或陌生 boot：重取整体状态，不补弹
                } else {
                    showNotices(outcome.fresh)
                }
            }
        }
    }

    private fun reasonText(reason: ProbeFailure.Reason): String = when (reason) {
        ProbeFailure.Reason.DNS -> tr("无法解析主机名", "Cannot resolve host")
        ProbeFailure.Reason.REFUSED -> tr("连接被拒绝", "Connection refused")
        ProbeFailure.Reason.TIMEOUT -> tr("连接超时", "Connection timed out")
        ProbeFailure.Reason.TLS -> tr("安全连接（TLS）失败", "Secure connection (TLS) failed")
        else -> tr("连接失败", "Connection failed")
    }
}

/**
 * 把离线队列里「未发送」的纯文字行收口为草稿（chat-draft-persistence）：补发被拒 / 网络失败、重启恢复把在途行转未发送、
 * 后台同步交接 failSending 转未发送——这些行不留「未发送」，从队列移除并把文字与待复用 requestId 退回 [SendQueue.Row.chatKey]
 * 对应会话的草稿（已打开的页面立即回填，未打开的下次进入恢复；应用从不自动重发）。
 * 带附件 / 待转写语音 / 正文为空的行不动：草稿不承载附件与语音，它们保持「未发送，点按重试」。
 * [SendQueue] 非线程安全：必须在 [AppGraph.offlineWriter] 线程调用（启动 activate 之后、onQueuedResult 写线程块、
 * BackgroundSync 的 failSending 之后）；remove 返回 true 才回退，避免同一行重复拼接。返回收口的行数。
 */
internal fun reclaimFailedTextRows(graph: AppGraph): Int {
    var reclaimed = 0
    for (row in graph.sendQueue.snapshot) {
        if (row.state != work.keepwriting.core.SendQueue.State.FAILED) continue
        if (row.media.isNotEmpty() || row.voicePending || row.text.isEmpty()) continue
        if (graph.sendQueue.remove(row.outboxId)) {
            graph.phone.restoreChatDraft(row.chatKey, row.text, row.requestId)
            reclaimed++
        }
    }
    return reclaimed
}

/** 不可达期间的信息（offline-viewing）：[cleanUrl] 为不含 token 的干净地址，[reason] 为按原因分类的说明。 */
class OfflineNotice(val cleanUrl: String, val reason: String)

private fun originOf(url: String): String = try {
    val u = java.net.URI(url)
    "${u.scheme}://${u.host}${if (u.port > 0) ":${u.port}" else ""}"
} catch (_: Exception) {
    url
}

// dsbot-chat-cache：上次打开的聊天偏好键与兜底轮询间隔
private const val LAST_CHAT_ID = "lastChatId"
private const val LAST_CHAT_KIND = "lastChatKind"
private const val POLL_SECONDS = 15L
/** 无界面同步一轮的完成判定轮询间隔。 */
private const val HEADLESS_POLL_MS = 100L
/** 前台接管时等在途后台同步收尾的最长时长与复查间隔。 */
private const val BACKGROUND_SYNC_TAKEOVER_WAIT_MS = 2_000L
private const val BACKGROUND_SYNC_TAKEOVER_POLL_MS = 50L

// offline-search：主界面搜索框的消息查询防抖
private const val SEARCH_DEBOUNCE_MS = 150L

// dsbot-notices-banner：能力名与「应用内提醒」开关键
private const val NOTICES_CAPABILITY = "notices"
const val NOTICE_BANNER_KEY = "bannerEnabled"
internal const val NOTICE_BANNER_MS = 8_000L
