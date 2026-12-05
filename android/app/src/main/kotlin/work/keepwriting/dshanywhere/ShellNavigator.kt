package work.keepwriting.dshanywhere

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import work.keepwriting.core.NavStack

/**
 * 外壳导航收口（android-shell-scaffold）：返回栈纯逻辑在 core 的 [NavStack]（tech 规则 navstack-in-core，
 * 行为由 NavStackTest 锁定），这里以 mutableStateOf 镜像 current 驱动 Compose 重组，并收拢全部纯导航
 * open*。带副作用的进入（openChat 记住上次聊天）仍由 NativeShellConnection 编排。
 */
class ShellNavigator {

    private val nav = NavStack<ShellPage>(ShellPage.Team)

    /** 当前页（Compose 重组锚点）：镜像 nav.current，主线程读写。 */
    var page: ShellPage by mutableStateOf(ShellPage.Team)
        private set

    /** 最近一次导航方向（PUSH/BACK）：页面过渡（page-transitions）据此决定滑入方向。 */
    val lastDirection: NavStack.Direction get() = nav.lastDirection

    /** 是否在根页（无可返回；BackHandler 与顶栏返回箭头判定）。经 page 派生以保持 Compose 重组（直读 nav 不触发）。 */
    val atRoot: Boolean get() = page == ShellPage.Team

    private fun push(next: ShellPage) {
        nav.push(next)
        page = nav.current
    }

    fun goBack() {
        nav.back()
        page = nav.current
    }

    /** 清空返回栈回到团队页（删除对象后）。 */
    fun goHome() {
        nav.resetToRoot()
        page = nav.current
    }

    /** 进入聊天页（keep 保留栈/重置栈两种语义见 [NavStack.openChat]）。 */
    fun enterChat(id: String, keepBackStack: Boolean) {
        nav.openChat(keepBackStack, ShellPage.Chat(id))
        page = nav.current
    }

    /** DSH Agent 聊天（dsbot-member-agents）：重置栈进入，返回一律回团队页。 */
    fun enterAgentChat(id: String) {
        nav.openChat(keepBackStack = false, page = ShellPage.AgentChat(id))
        page = nav.current
    }

    /** 用量（dsbot-usage）：进入详情时把当前范围与分组方式写回将被返回的那一页，返回后不重置（评审修复）。 */
    fun openUsage(focus: String?, range: work.keepwriting.core.Usage.Range? = null, by: work.keepwriting.core.Usage.By = work.keepwriting.core.Usage.By.BOT) {
        val from = page
        if (from is ShellPage.Usage && range != null) nav.replaceCurrent(from.copy(range = range, by = by))
        push(ShellPage.Usage(focus, range, by))
    }

    /** 用量共享缓存的保留判定：当前页或返回栈里还有用量/总览页。 */
    fun usageViewInStack(): Boolean =
        page is ShellPage.Usage || page is ShellPage.SettingsOverview ||
            nav.backEntries().any { it is ShellPage.Usage || it is ShellPage.SettingsOverview }

    fun openDetails(id: String) = push(ShellPage.Details(id))

    fun openNewBot() = push(ShellPage.NewBot)

    fun openNewRoom() = push(ShellPage.NewRoom)

    fun openTeamPrefs() = push(ShellPage.TeamPrefs)

    fun openApprovalReviews(filter: work.keepwriting.core.ApprovalReview.Filter) =
        push(ShellPage.ApprovalReviews(filter))

    fun openSectionsManage() = push(ShellPage.SectionsManage)

    fun openMemory(owner: work.keepwriting.core.MemoryPanel.Owner, title: String) = push(ShellPage.Memory(owner, title))

    fun openMemoryHistory(owner: work.keepwriting.core.MemoryPanel.Owner) = push(ShellPage.MemoryHistory(owner))

    fun openPrivateArchives() = push(ShellPage.PrivateArchives)

    fun openAvatarLibrary(botId: String) = push(ShellPage.AvatarLibrary(botId))

    fun openRoomAvatarLibrary(roomId: String) = push(ShellPage.AvatarLibrary(botId = "", roomId = roomId))

    fun openFolderPick(target: FolderTarget) = push(ShellPage.FolderPick(target))

    fun openBotBrowser(botId: String) = push(ShellPage.BotBrowser(botId))

    fun openCapabilities() = push(ShellPage.Capabilities)

    fun openCapabilityEdit(name: String?) = push(ShellPage.CapabilityEdit(name))

    fun openBotCapabilities(botId: String) = push(ShellPage.BotCapabilities(botId))

    fun openConnectors() = push(ShellPage.Connectors)

    /** 打开某个连接器（mail 为邮箱页）；停靠区的连接器请求卡经此直达。 */
    fun openConnector(id: String) = push(if (id == "mail") ShellPage.Mailbox else ShellPage.ConnectorDetail(id))

    fun openConnectorAdd() = push(ShellPage.ConnectorAdd)

    fun openMailbox() = push(ShellPage.Mailbox)

    fun openIm() = push(ShellPage.Im)

    fun openImAdd(platform: String) = push(ShellPage.ImAdd(platform))

    fun openImDetail(id: String) = push(ShellPage.ImDetail(id))

    fun openLocalAgents() = push(ShellPage.LocalAgents)

    fun openModelProviders() = push(ShellPage.ModelProviders)

    fun openProviderAdd() = push(ShellPage.ProviderAdd)

    fun openBotModels() = push(ShellPage.BotModels)

    fun openDeepSeekServices() = push(ShellPage.DeepSeekServices)

    fun openSchedules(owner: String?) = push(ShellPage.Schedules(owner))

    fun openSettingsOverview() = push(ShellPage.SettingsOverview)

    fun openInbox() = push(ShellPage.Inbox)

    fun openScheduleCreate(start: String?) = push(ShellPage.ScheduleCreate(start))

    fun openSecrets() = push(ShellPage.Secrets)

    fun openComputerSettings() = push(ShellPage.ComputerSettings)

    fun openMcpAccess() = push(ShellPage.McpAccess)

    fun openApiAccess() = push(ShellPage.ApiAccess)

    fun openAboutDsBot() = push(ShellPage.AboutDsBot)

    fun openDsbotDiagnostics() = push(ShellPage.DsbotDiagnostics)

    fun openBotTaskDetail(botId: String, taskId: String) = push(ShellPage.BotTaskDetail(botId, taskId))

    fun openGroupSearch(roomId: String) = push(ShellPage.GroupSearch(roomId))

    fun openRoomBoard(roomId: String) = push(ShellPage.RoomBoard(roomId))
}
