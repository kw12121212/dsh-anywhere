import AppKit
import DshCore
import Foundation
import Observation

@MainActor
@Observable
final class AppSessionModel {
    var snapshot = MacosSessionSnapshot()
    var urlInput: String = ""
    var diagnosticsConfigured = false
    var configuredDiagnosticsEndpoint: String?

    /// 团队侧栏装配状态（macos-team-sidebar）与 ⌘K 搜索聚焦请求计数。
    let sidebar: TeamSidebarModel
    private(set) var sidebarSearchFocusTick = 0

    /// 私聊编排（macos-bot-chat）。
    let chat: BotChatModel

    /// 待处理停靠区编排（macos-cards-dock）。
    let dock: CardsDockModel

    /// 群聊编排（macos-group-chat）。
    let roomChat: RoomChatModel

    /// Side chat 编排（macos-side-chat）。
    let sideChat: SideChatModel

    /// Bot/群管理编排（macos-bot-group-manage）：乐观写、efforts 缓存、检查器面板与 sheet。
    let manage: ManageModel

    /// DSH Agent 聊天编排（macos-agents）。
    let agentChat: AgentChatModel

    /// 本地 Agent 设置页编排（macos-agents）。
    let localAgents: LocalAgentsModel

    /// 当前选中的 DSH Agent（nil 为未选；macos-agents）。
    var selectedAgent: String?

    /// 聊天条动作盒（私聊与群共用；init 末尾组装，经闭包持有本模型动作）。
    private(set) var barActions: ChatBarActions!
    /// 本机偏好（外观/语言，macos-prefs-appearance）：启动即加载应用；languageTick 供根视图读取驱动整树重渲染。
    let localPrefs = LocalPrefsModel()

    private var controller: MacosSessionController!
    private var lifecycleMonitor: AppLifecycleMonitor?
    private var diagnosticsRuntime: DiagnosticsRuntime?
    private var diagnosticsStore: DiagnosticsEndpointStore?
    private var diagnosticsQueue: DiagnosticsQueue?
    private let prefsStore: NativePrefsStore
    private let noticePrefs: NoticePrefsBox
    private var started = false

    init() {
        let dataDir = NativeDataDirectory.url
        let electronDirs = ElectronConfigMigrator.defaultElectronDirectories(
            applicationSupportDirectory: dataDir.deletingLastPathComponent()
        )
        let configStore = HarnessConfigStore(directory: dataDir)
        let cookieStore = SessionCookieStore(directory: dataDir)
        let probeTransport = UrlSessionHttpTransport(requestTimeout: 10, resourceTimeout: 10)
        let apiTransport = UrlSessionHttpTransport(requestTimeout: 30, resourceTimeout: 60)
        // 慢端点（local-agents 族会扫描电脑/启动 CLI）长超时（对齐 Android slowExecutor 300 秒）
        let slowTransport = UrlSessionHttpTransport(requestTimeout: 300, resourceTimeout: 300)
        let sseStream = UrlSessionSseStream()

        // 本机偏好（应用内提醒开关，默认开）：横幅门控经线程安全闭包注入控制器。
        let prefsStore = NativePrefsStore(directory: dataDir)
        self.prefsStore = prefsStore
        let noticePrefs = NoticePrefsBox((prefsStore.load() ?? NativePrefs()).noticeBannerEnabled)
        self.noticePrefs = noticePrefs
        self.sidebar = TeamSidebarModel(store: ReadStateStore(directory: dataDir))
        self.chat = BotChatModel()
        self.dock = CardsDockModel()
        self.roomChat = RoomChatModel()
        self.sideChat = SideChatModel()
        self.manage = ManageModel()
        self.agentChat = AgentChatModel()
        self.localAgents = LocalAgentsModel()

        let pendingSelf = PendingChatRouter()
        self.controller = MacosSessionController(
            configStore: configStore,
            cookieStore: cookieStore,
            probeTransport: probeTransport,
            apiTransport: apiTransport,
            slowTransport: slowTransport,
            sseStream: sseStream,
            electronConfigDirectories: electronDirs,
            noticesEnabled: { noticePrefs.value },
            onChatEvent: { event in
                pendingSelf.route(event)
            },
            // feed hello 未确认续传（resumed != true）时重拉当前打开的聊天页
            //（feed-rotation-resume-043：轮换续传成功不重拉，避免清空流式气泡）。
            onChatReload: { [weak chat, weak roomChat] in
                Task { @MainActor in
                    chat?.refreshFromFeed()
                    roomChat?.reloadFromFeed()
                }
            },
            onSnapshot: { [weak self] next in
                Task { @MainActor [weak self] in
                    self?.applySnapshot(next)
                }
            }
        )
        // 诊断上报装配（macos-diagnostics）：端点经 DiagnosticsEndpointStore、队列在数据目录
        // 独立子目录、发送经禁用系统 cookie 的 ephemeral URLSession 直连（2xx 送达、4xx 拒绝
        // 丢弃、其余失败保留）；未配置端点时全部采集路径零行为。
        let diagnosticsStore = DiagnosticsEndpointStore(directory: dataDir)
        let diagnosticsQueue = DiagnosticsQueue(
            directory: dataDir.appendingPathComponent("diagnostics-reports", isDirectory: true)
        )
        let diagSession = URLSession(
            configuration: makeEphemeralConfiguration(requestTimeout: 30, resourceTimeout: 60),
            delegate: NoRedirectDelegate(),
            delegateQueue: nil
        )
        let osVersion = ProcessInfo.processInfo.operatingSystemVersion
        let runtime = DiagnosticsRuntime(
            deps: DiagnosticsRuntimeDeps(
                queue: diagnosticsQueue,
                loadEndpoint: {
                    if case .ok(let endpoint) = diagnosticsStore.load() {
                        return endpoint
                    }
                    return nil
                },
                send: { target, body in
                    guard let url = URL(string: target) else { return .failed }
                    var request = URLRequest(url: url)
                    request.httpMethod = "POST"
                    request.httpBody = Data(body.utf8)
                    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                    request.httpShouldHandleCookies = false
                    guard let (data, rawResponse) = try? await diagSession.data(for: request) as (Data, URLResponse) else {
                        return .failed
                    }
                    _ = data
                    guard let http = rawResponse as? HTTPURLResponse else { return .failed }
                    switch http.statusCode {
                    case 200..<300:
                        return .delivered
                    case 400..<500:
                        return .rejected
                    default:
                        return .failed
                    }
                },
                appVersion: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev",
                device: Host.current().localizedName ?? "Mac",
                osVersion: "macOS \(osVersion.majorVersion).\(osVersion.minorVersion).\(osVersion.patchVersion)"
            )
        )
        self.diagnosticsStore = diagnosticsStore
        self.diagnosticsQueue = diagnosticsQueue
        self.diagnosticsRuntime = runtime
        if case .ok(let endpoint) = diagnosticsStore.load() {
            diagnosticsConfigured = true
            configuredDiagnosticsEndpoint = endpoint
        }
        CrashReporter.install(runtime: runtime)

        // 全部存储属性初始化完成后绑定聊天模型与事件路由（模型持弱引用）。
        chat.bind(self)
        dock.bind(self)
        roomChat.bind(self)
        sideChat.bind(self)
        manage.bind(self)
        agentChat.bind(self)
        localAgents.bind(self)
        pendingSelf.attach(chat, roomChat: roomChat, sideChat: sideChat)
        barActions = ChatBarActions(
            notify: { [weak self] text in
                self?.chat.postNotice(text)
                self?.roomChat.postNotice(text)
            },
            perform: { [weak self] endpoint, payload in
                await self?.chatAction(endpoint: endpoint, payloadJson: payload)
                    ?? .failure(status: nil, reason: .network)
            },
            refreshState: { [weak self] in
                await self?.refreshState()
            },
        )
        attachAssembly()
    }

    func startIfNeeded() {
        guard !started else { return }
        started = true
        lifecycleMonitor = AppLifecycleMonitor { [weak self] active in
            guard let self else { return }
            Task {
                await self.controller.setActive(active)
            }
        }
        // 启动时冲刷待发队列（崩溃报告补报与上次失败重试）；未配置端点时零行为。
        let runtime = diagnosticsRuntime
        Task {
            await controller.start()
            await runtime?.flush()
        }
    }

    func submitUrl() {
        let raw = urlInput
        Task {
            await controller.submitUrl(raw)
        }
    }

    func retry() {
        Task {
            await controller.retry()
        }
    }

    func dismissVersionBanner() {
        Task {
            await controller.dismissVersionBanner()
        }
    }

    /// 「应用内提醒」开关（notice-banner-toggle）：本机持久化，关闭后控制器不再发布横幅。
    var noticeBannerEnabled: Bool {
        get { noticePrefs.value }
        set {
            noticePrefs.set(newValue)
            var prefs = prefsStore.load() ?? NativePrefs()
            prefs.noticeBannerEnabled = newValue
            try? prefsStore.save(prefs)
        }
    }

    /// 视图菜单「搜索聊天」（⌘K）→ 聚焦侧栏搜索框。
    func requestSidebarSearchFocus() {
        sidebarSearchFocusTick &+= 1
    }

    /// 选中某聊天（侧栏点击或横幅点按）：标记已读、联动提醒抑制并立即打开聊天视图
    ///（Bot 条目；群聊由后续变更承接——保持占位）。
    /// 选中 DSH Agent（侧栏区块；nil 清除并回团队视图）。选中时清除聊天行选中（避免双高亮）。
    func selectAgent(_ id: String?) {
        selectedAgent = id
        sidebar.selection = nil
        if id == nil {
            agentChat.close()
        } else {
            Task { [weak self] in
                await self?.controller.setCurrentTarget(nil)
            }
        }
    }

    /// 添加团队的 DSH Agent（agents 能力门控；至多一个；失败显示服务端原因）。
    func addDshAgent() {
        Task { [weak self] in
            guard let self else { return }
            let result = await self.chatAction(endpoint: "add-agent", payloadJson: DshAgents.Requests.add())
            guard case .ok(let value) = result, let id = value.objectValue?.string("id") else {
                switch result {
                case .botError(let code, let message):
                    self.manage.notice = BotManage.errorText(code: code, message: message)
                case .failure:
                    self.manage.notice = BotManage.errorText(code: nil, message: nil)
                case .ok:
                    self.manage.notice = I18n.tr("添加 DSH Agent 失败", "Could not add a DSH Agent")
                }
                return
            }
            await self.refreshState()
            self.selectedAgent = id
            self.agentChat.open(agentId: id)
        }
    }

    /// 清除选中（删除 Bot/群后回到团队视图）。
    func clearChatSelection() {
        sidebar.selection = nil
        Task {
            await controller.setCurrentTarget(nil)
        }
    }

    func selectChatById(_ id: String) {
        selectedAgent = nil
        agentChat.close()
        sidebar.select(id: id, team: snapshot.team)
        let selection = sidebar.selection
        if let selection,
           snapshot.screen == .connected,
           let entry = snapshot.team?.sections.flatMap(\.entries).first(where: { $0.id == selection }) {
            switch entry.kind {
            case .bot:
                chat.open(botId: entry.id)
                dock.rebindChat(botId: entry.id)
            case .room:
                roomChat.open(roomId: entry.id, sessionId: entry.sessionId)
                dock.rebindChat(botId: entry.id)
            }
        }
        Task {
            await controller.setCurrentTarget(selection)
        }
    }

    // MARK: - 菜单命令（macos-commands-windows）

    /// 停止当前选中聊天的工作：私聊停止该 Bot，群停止全部成员；无选中或未在运行时不可用。
    var canStopCurrentSelection: Bool {
        guard snapshot.screen == .connected, let id = sidebar.selection,
              let entry = snapshot.team?.sections.flatMap(\.entries).first(where: { $0.id == id }) else {
            return false
        }
        switch entry.kind {
        case .bot: return entry.working
        case .room: return !roomChat.workingMembers.isEmpty
        }
    }

    func stopCurrentSelection() {
        guard snapshot.screen == .connected, let id = sidebar.selection,
              let entry = snapshot.team?.sections.flatMap(\.entries).first(where: { $0.id == id }) else {
            return
        }
        switch entry.kind {
        case .bot: chat.stop()
        case .room: roomChat.stopAll()
        }
    }

    /// 上/下一个聊天（⌃⌘↑/↓）：在侧栏条目扁平序列中移动选中。
    func selectAdjacentChat(_ offset: Int) {
        let entries = snapshot.team?.sections.flatMap(\.entries) ?? []
        guard !entries.isEmpty else { return }
        let ids = entries.map(\.id)
        let index = sidebar.selection.flatMap { ids.firstIndex(of: $0) } ?? (offset > 0 ? -1 : 0)
        let next = ids[(index + offset + ids.count) % ids.count]
        selectChatById(next)
    }

    // MARK: - 私聊透传（macos-bot-chat）

    func fetchChatPage(botId: String) async -> DsbotModels.ChatPage? {
        await controller.fetchChatPage(botId: botId)
    }

    func fetchEarlier(sessionId: String, cursor: JsonValue) async -> DsbotModels.ChatPage? {
        await controller.fetchEarlier(sessionId: sessionId, cursor: cursor)
    }

    func sendChatMessage(sessionId: String, text: String) async -> Bool {
        await controller.sendChatMessage(sessionId: sessionId, text: text)
    }

    func chatAction(endpoint: String, payloadJson: String) async -> DsbotApi.Result {
        await controller.chatAction(endpoint: endpoint, payloadJson: payloadJson)
    }

    /// 群聊分页读取（macos-group-chat）。
    func fetchRoomChatPage(roomId: String, cursor: JsonValue?) async -> RoomChat.RoomPage? {
        await controller.fetchRoomChatPage(roomId: roomId, cursor: cursor)
    }

    @discardableResult
    func refreshState() async -> Bool {
        await controller.refreshState()
    }

    // MARK: - 附件透传（macos-attachments-files）

    func uploadAttachment(sessionId: String, name: String, mediaType: String?, data: Data) async throws -> String {
        try await controller.uploadAttachment(sessionId: sessionId, name: name, mediaType: mediaType, data: data)
    }

    func submitAttachmentMessage(endpoint: String, requestJson: String) async throws -> String {
        try await controller.submitAttachmentMessage(endpoint: endpoint, requestJson: requestJson)
    }

    func muxCall(endpoint: String, requestJson: String) async throws -> String {
        try await controller.muxCall(endpoint: endpoint, requestJson: requestJson)
    }

    /// 附件装配注入（控制器 attach：上传执行器 + session 族 HTTP unary 调用器）。
    /// base/cookie 由控制器在 actor 内按当前连接组装 AttachmentCallContext 传参，
    /// 闭包不捕获任何会随设置变化的值。
    private func attachAssembly() {
        Task { @MainActor in
            await self.controller.attach(
                uploader: { sessionId, name, mediaType, data, context in
                    try await AttachmentAssembly.makeUploader()(sessionId, name, mediaType, data, context)
                },
                mux: { endpoint, requestJson, context in
                    try await AttachmentAssembly.makeMuxCaller()(endpoint, requestJson, context)
                }
            )
            // 乐观写状态装饰器（macos-bot-group-manage）：控制器对每份新 state 叠加在途补丁。
            await self.controller.setStateDecorator(self.manage.patchBox.overlay)
        }
    }

    /// 补丁登记/清理后立即重发快照（不发起网络；乐观上屏）。
    func reemitState() {
        Task { [weak self] in
            await self?.controller.reemitState()
        }
    }

    /// 上次聊天记忆（last-chat-prefetch，只记标识）。
    func rememberLastChat(_ id: String?) {
        var prefs = prefsStore.load() ?? NativePrefs()
        guard prefs.lastChatId != id else { return }
        prefs.lastChatId = id
        try? prefsStore.save(prefs)
    }

    /// 本次连接周期内是否已做过自动打开（macos-shell-three-column）。
    private var didAutoOpen = false

    /// 进入在线状态后自动打开聊天（macos-shell-three-column，与网页端 DS Bot 一致）：上次查看的聊天
    /// 仍在团队里就打开它，否则打开侧栏第一个条目；团队为空或尚未取到团队时不选中（显示空团队引导）。
    /// 走 selectChatById：已读标记与提醒抑制的当前聊天语义不变。
    private func autoOpenChatIfNeeded(team: TeamHome.Team?) {
        guard !didAutoOpen, sidebar.selection == nil, let team, !team.isEmpty else { return }
        didAutoOpen = true
        let entries = team.sections.flatMap(\.entries)
        let last = (prefsStore.load() ?? NativePrefs()).lastChatId
        guard let target = entries.first(where: { $0.id == last }) ?? entries.first else { return }
        selectChatById(target.id)
    }

    /// 启动连接成功后预取上次聊天首页（不自动跳转）。
    private func prefetchLastChat() {
        guard let id = (prefsStore.load() ?? NativePrefs()).lastChatId,
              snapshot.screen == .connected else { return }
        Task { [weak self] in
            await self?.chat.prefetch(botId: id)
        }
    }

    /// 收起提醒横幅（8 秒自动收起或点按后调用）。
    func dismissNotice(id: UInt64) {
        Task {
            await controller.dismissNotice(id: id)
        }
    }

    func saveSettingsUrl(_ raw: String) async -> SettingsSaveOutcome {
        await controller.saveSettingsUrl(raw)
    }

    /// 保存诊断上报端点（校验 + 原子持久化）；返回规范化端点，非法返回 nil 且不改变现状。
    func saveDiagnosticsEndpoint(_ raw: String) -> String? {
        guard let store = diagnosticsStore, let saved = try? store.save(raw) else {
            return nil
        }
        diagnosticsConfigured = true
        configuredDiagnosticsEndpoint = saved
        return saved
    }

    /// 清除诊断上报配置并删除本地待发队列，回到未配置。
    func clearDiagnosticsEndpoint() {
        diagnosticsStore?.clear()
        diagnosticsQueue?.clear()
        diagnosticsConfigured = false
        configuredDiagnosticsEndpoint = nil
    }

    private func applySnapshot(_ next: MacosSessionSnapshot) {
        guard next != snapshot else { return }
        let previousScreen = snapshot.screen
        let previousRevision = snapshot.stateRevision
        let previousTeam = snapshot.team
        let previousStateRaw = snapshot.stateRaw
        snapshot = next
        // 离开在线态：乐观写在途补丁与在途键作废（新连接周期由服务端 state 重建展示）。
        if next.screen != .connected {
            manage.connectionReset()
        } else if next.stateRevision != previousRevision {
            // 服务端 state 前进：收敛已完成的乐观补丁（补拉失败残留由此清理）。
            manage.settlePatches()
        }
        if next.screen == .connected {
            // Agent 会话不走 feed message：每次快照应用都让模型自查是否重读当前会话
            //（macos-agents；模型内有防抖+单飞+补跑，幂等低成本——revision/liveKey 不动的
            // live 合并、state 视图等价更新都不会产生多余请求）。
            agentChat.snapshotDidChange()
        }

        // 侧栏联动（macos-team-sidebar）：主机标识跟随连接地址（换主机清空选中并解除
        // 提醒抑制的当前聊天）；首次见到该主机的团队时打底已读，避免整页未读点。
        let hostMayChange = snapshot.cleanUrl != nil || previousTeam != next.team
        if hostMayChange, sidebar.updateHost(snapshot.cleanUrl) {
            Task {
                await controller.setCurrentTarget(nil)
            }
        }
        if next.team != previousTeam, let team = next.team {
            sidebar.teamDidUpdate(team)
        }
        // 上次聊天预取：首次进入在线状态时后台读一次。
        if next.screen == .connected && previousScreen != .connected {
            prefetchLastChat()
        } else if next.screen != .connected {
            // 离开在线态：下一个连接周期重新允许自动打开。
            didAutoOpen = false
        }
        if next.screen == .connected {
            autoOpenChatIfNeeded(team: next.team)
        }
        // 侧栏选中变化 → 打开/关闭对应聊天（群聊 macos-group-chat 承接）。
        if let selection = sidebar.selection,
           next.screen == .connected,
           let entry = next.team?.sections.flatMap(\.entries).first(where: { $0.id == selection }) {
            switch entry.kind {
            case .bot:
                chat.open(botId: entry.id)
                dock.rebindChat(botId: entry.id)
            case .room:
                roomChat.open(roomId: entry.id, sessionId: entry.sessionId)
                dock.rebindChat(botId: entry.id)
            }
        }

        if next.screen == .authExpired && previousScreen != .authExpired {
            urlInput = ""
        } else if next.screen == .connected && (HarnessUrl.hasToken(urlInput) || urlInput.isEmpty) {
            urlInput = next.cleanUrl ?? ""
        }

        // 错误页出现（含原因变化）时产生按原因分类的错误态报告；同会话同类由运行时去重，
        // 401/403 属会话与配置状态不在此上报。地址已是干净地址，运行时仍会再脱敏一次。
        if case .error(let reason) = next.screen {
            let reasonText = ConnectionCopy.probeReasonTitle(reason)
            let cleanUrl = next.cleanUrl ?? ""
            let runtime = diagnosticsRuntime
            Task {
                await runtime?.recordLoadError(reason: reasonText, redactedUrl: cleanUrl)
            }
        }
    }
}

/// 线程安全的布尔盒（应用内提醒开关）：控制器 actor 经闭包读取，设置窗口在主线程写入。
final class NoticePrefsBox: @unchecked Sendable {
    private let lock = NSLock()
    private var enabled: Bool

    init(_ enabled: Bool) {
        self.enabled = enabled
    }

    var value: Bool {
        lock.withLock { enabled }
    }

    func set(_ newValue: Bool) {
        lock.withLock { enabled = newValue }
    }
}

/// 控制器创建先于聊天模型（模型需引用 self）期间的聊天事件路由盒：
/// attach 前丢弃事件（尚未打开任何聊天），attach 后转发主线程模型（私聊/群聊/Side 各自过滤）。
final class PendingChatRouter: @unchecked Sendable {
    private let lock = NSLock()
    private weak var chat: BotChatModel?
    private weak var roomChat: RoomChatModel?
    private weak var sideChat: SideChatModel?

    func attach(_ chat: BotChatModel, roomChat: RoomChatModel, sideChat: SideChatModel) {
        lock.withLock {
            self.chat = chat
            self.roomChat = roomChat
            self.sideChat = sideChat
        }
    }

    func route(_ event: ChatFeedEvent) {
        let targets = lock.withLock { (chat, roomChat, sideChat) }
        guard targets.0 != nil || targets.1 != nil || targets.2 != nil else { return }
        Task { @MainActor in
            targets.0?.handleChatEvent(event)
            targets.1?.handleChatEvent(event)
            targets.2?.handleChatEvent(event)
        }
    }
}
