import AppKit
import DshCore
import SwiftUI

@MainActor
private final class MainWindowTrackingView: NSView {
    var onWindowChange: (@MainActor (NSWindow?) -> Void)?

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        onWindowChange?(window)
    }
}

/// 把主窗口的 NSWindow 挂载事件接到 `WindowChromeModel`（几何恢复与持久化）。
private struct MainWindowAccessor: NSViewRepresentable {
    let chrome: WindowChromeModel

    func makeNSView(context: Context) -> MainWindowTrackingView {
        let view = MainWindowTrackingView()
        view.onWindowChange = { [chrome] win in
            chrome.windowDidChange(win)
        }
        return view
    }

    func updateNSView(_ nsView: MainWindowTrackingView, context: Context) {
        nsView.onWindowChange = { [chrome] win in
            chrome.windowDidChange(win)
        }
        if let win = nsView.window {
            chrome.windowDidChange(win)
        }
    }
}

/// 侧栏列宽观测：NavigationSplitView 无公开列宽读取 API，经侧栏内容的实际布局宽度
/// 观测（背景 GeometryReader），只更新 `liveSidebarWidth` 供下次持久化使用。
private struct SidebarWidthReader: View {
    let onWidthChange: (Double) -> Void

    var body: some View {
        GeometryReader { geo in
            Color.clear.onChange(of: geo.size.width) { _, newWidth in
                onWidthChange(newWidth)
            }
        }
    }
}

struct ContentView: View {
    @Bindable var model: AppSessionModel
    @Bindable var chrome: WindowChromeModel
    @Environment(\.openSettings) private var openSettings
    @Environment(\.openWindow) private var openWindow
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        // 语言切换（macos-prefs-appearance）：读取 tick 建立观察，I18n 非观察对象、靠根 body 重算整树刷新文案
        let _ = model.localPrefs.languageTick
        // 团队外观偏好生效（macos-design-tokens）：按本机明暗与 TeamPrefs 计算 .tint 与内容区背景；
        // 未连接（无 state）回退 deepseek 默认；stateRaw 变化随 @Observable 快照自动重算。
        let palette = TeamPrefs.currentPalette(model.snapshot.stateRaw, dark: colorScheme == .dark)
        Group {
            // 系统工具栏外壳（macos-toolbar-shell）：连接态三栏；非连接态全宽单页。
            if case .connected = model.snapshot.screen {
                shellRoot
            } else {
                fullPageRoot
            }
        }
        // 主窗口根视图的默认字号（macos-web-typography）：未显式指定字号的文字为 14 点。
        .font(TypeScale.windowBody)
        .frame(minWidth: 760, minHeight: 400)
        .navigationTitle(navigationTitle)
        .navigationSubtitle(navigationSubtitle)
        .toolbar { windowToolbar }
        .tint(colorFromRgb(palette.accent))
        .background(colorFromRgb(palette.bg))
        .background(MainWindowAccessor(chrome: chrome))
        .task {
            model.startIfNeeded()
        }
        // 工具窗口中转（macos-commands-windows）：菜单命令经通知在此执行 openWindow。
        .onReceive(NotificationCenter.default.publisher(for: .openToolWindow)) { note in
            if let id = note.object as? String {
                openWindow(id: id)
            }
        }
    }

    /// 窗口标题：连接态为所选聊天名（无选中回应用名），其余为应用名。
    private var navigationTitle: String {
        if case .connected = model.snapshot.screen, let entry = selectedEntry {
            return entry.name
        }
        return AppIdentity.displayName
    }

    /// 副标题：连接状态文字（工具栏状态项另以符号+文字呈现，不只靠颜色）。
    private var navigationSubtitle: String {
        ConnectionCopy.statusText(model.snapshot.status)
    }

    /// 窗口工具栏（macos-toolbar-shell）：状态项（符号随状态变化）+ 刷新 + 检查器开合 + 设置。
    /// 侧栏开合用系统在标题栏左侧提供的侧栏按钮（NavigationSplitView 自带），不另加重复入口。
    @ToolbarContentBuilder
    private var windowToolbar: some ToolbarContent {
        ToolbarItem(placement: .navigation) {
            HStack(spacing: 4) {
                Image(systemName: statusSymbol(model.snapshot.status))
                    .foregroundStyle(statusColor(model.snapshot.status))
                Text(ConnectionCopy.statusText(model.snapshot.status))
            }
        }
        ToolbarItemGroup(placement: .primaryAction) {
            if model.snapshot.cleanUrl != nil {
                Button {
                    model.retry()
                } label: {
                    Label(I18n.tr("刷新", "Refresh"), systemImage: "arrow.clockwise")
                }
                .disabled(model.snapshot.isSubmitting)
            }
            Button {
                chrome.toggleInspector()
            } label: {
                Label(
                    chrome.inspectorVisible ? I18n.tr("隐藏检查器", "Hide Inspector") : I18n.tr("显示检查器", "Show Inspector"),
                    systemImage: "sidebar.trailing"
                )
            }
            .help(I18n.tr("开合右侧检查器（⌥⌘I）", "Toggle the inspector (⌥⌘I)"))
            Button {
                openSettings()
            } label: {
                Label(I18n.tr("设置…", "Settings…"), systemImage: "gearshape")
            }
            .disabled(model.snapshot.isSubmitting)
        }
    }

    /// 连接态外壳：全高侧栏 + 聊天内容 + 检查器；横幅在详情内容顶部。
    private var shellRoot: some View {
        NavigationSplitView(columnVisibility: $chrome.sidebarVisibility) {
            TeamSidebarView(model: model, chrome: chrome)
                .navigationSplitViewColumnWidth(
                    min: MacosWindowState.minSidebarWidth,
                    ideal: chrome.restoredSidebarWidth,
                    max: MacosWindowState.maxSidebarWidth
                )
                .background(
                    SidebarWidthReader { newWidth in
                        chrome.updateLiveSidebarWidth(newWidth)
                    }
                )
        } detail: {
            detailRoot
        }
        .inspector(isPresented: $chrome.inspectorVisible) {
            inspectorPlaceholder
        }
        .sheet(item: Binding(
            get: { model.manage.sheet },
            set: { model.manage.sheet = $0 }
        )) { presented in
            manageSheet(presented)
        }
    }

    /// 非连接态全宽单页（保持不被三栏挤压，规格 macos-shell-three-column）。
    private var fullPageRoot: some View {
        VStack(spacing: 0) {
            banners
            mainContent
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    /// 详情内容：横幅 + 所选聊天（或无选中空状态）。
    private var detailRoot: some View {
        VStack(spacing: 0) {
            banners
            chatContentPlaceholder
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    @ViewBuilder
    private var banners: some View {
        if let banner = model.snapshot.noticeBanner {
            noticeBannerView(banner)
            Divider()
        }
        if let banner = model.snapshot.versionBanner, !model.snapshot.versionBannerDismissed {
            versionBannerView(banner)
            Divider()
        }
    }

    /// 状态符号（macos-toolbar-shell）：形状随状态变化，不只靠颜色。
    private func statusSymbol(_ status: MacosConnectionStatus) -> String {
        switch status {
        case .online:
            return "checkmark.circle.fill"
        case .connecting, .reconnecting:
            return "hourglass"
        case .disconnected, .authExpired, .forbiddenHost:
            return "wifi.exclamationmark"
        }
    }

    /// 应用内提醒横幅（in-app-notice-banner）：点按进入对应聊天，约 8 秒未点按自动收起
    ///（新提醒换 id 重新计时）。
    private func noticeBannerView(_ banner: NoticeBanner) -> some View {
        NoticeBannerView(text: banner.text) {
            model.selectChatById(banner.target)
            model.dismissNotice(id: banner.id)
        }
        .task(id: banner.id) {
            try? await Task.sleep(for: .seconds(8))
            model.dismissNotice(id: banner.id)
        }
    }

    private func versionBannerView(_ banner: DsbotVersions.Banner) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
            Text(I18n.tr("远端版本（DS-Bot \(banner.dsBot) / dsh \(banner.dsh)）与已测基准不一致，部分功能可能受限，仍可继续使用", "The remote versions (DS-Bot \(banner.dsBot) / dsh \(banner.dsh)) differ from the tested baseline; some features may be limited, but you can keep using the connection"))
                .font(TypeScale.secondary)
            Spacer()
            Button(I18n.tr("关闭", "Close")) {
                model.dismissVersionBanner()
            }
            .buttonStyle(.borderless)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
        .background(Color.orange.opacity(0.1))
    }

    @ViewBuilder
    private var mainContent: some View {
        switch model.snapshot.screen {
        case .setup(let invalidConfig):
            firstRunSetupView(invalidConfig: invalidConfig)
        case .connecting:
            VStack(spacing: 12) {
                ProgressView()
                Text(I18n.tr("正在连接…", "Connecting…"))
                    .font(.headline)
                if let cleanUrl = model.snapshot.cleanUrl {
                    Text(cleanUrl)
                        .font(TypeScale.caption)
                        .foregroundStyle(.secondary)
                }
            }
            .padding(32)
        case .error(let reason):
            errorView(reason: reason)
        case .authExpired:
            reauthView
        case .forbiddenHost:
            forbiddenHostView
        case .connected:
            // 经 body 分流到 shellRoot，此处不可达；显式列出保持穷举检查。
            EmptyView()
        }
    }

    /// 管理 sheet（macos-bot-group-manage）：新建 Bot/群、Bot 设置、已删除私有 Bot。
    /// 默认字号 14 点（macos-web-typography）：各管理 sheet 里未显式指定字号的文字不小于 14 点。
    @ViewBuilder
    private func manageSheet(_ presented: ManageModel.Sheet) -> some View {
        Group {
            switch presented {
            case .newBot:
                NewBotSheet(model: model)
            case .newRoom:
                NewRoomSheet(model: model)
            case .botSettings(let botId):
                BotSettingsSheet(model: model, botId: botId)
            case .privateArchives:
                PrivateArchivesSheet(model: model)
            case .avatarLibrary(let botId):
                AvatarLibrarySheet(model: model, botId: botId)
            case .folder(let target, let current):
                FolderPickerSheet(
                    model: model,
                    target: target,
                    title: folderTitle(target),
                    current: current
                )
            case .imBridges:
                ImBridgesSheet(model: model)
            case .botCapabilities(let botId):
                BotCapabilitiesSheet(model: model, botId: botId)
            }
        }
        .environment(\.font, TypeScale.windowBody)
    }

    /// 文件夹选择 sheet 标题。
    private func folderTitle(_ target: FolderTarget) -> String {
        switch target {
        case .bot(let id):
            let name = BotManage.profileOf(model.snapshot.stateRaw, id)?.name ?? ""
            return I18n.tr("工作文件夹 · \(name)", "Working folder · \(name)")
        case .room(let id):
            let name = WorkFolders.roomName(model.snapshot.stateRaw, id) ?? ""
            return I18n.tr("工作文件夹 · \(name)", "Working folder · \(name)")
        case .team:
            return I18n.tr("团队工作区", "Team workspace")
        }
    }

    private enum StatsShown: Identifiable {
        case stats(String)
        case exchanges(String)

        var id: String {
            switch self {
            case .stats: return "stats"
            case .exchanges: return "exchanges"
            }
        }

        var title: String {
            switch self {
            case .stats: return I18n.tr("运行统计", "Run Stats")
            case .exchanges: return I18n.tr("Bot 间消息记录", "Bot-to-bot message log")
            }
        }

        var text: String {
            switch self {
            case .stats(let t): return t
            case .exchanges(let t): return t
            }
        }
    }

    private var statsSheetPresented: StatsShown? {
        if let t = model.chat.statsText { return .stats(t) }
        if let t = model.chat.exchangesText { return .exchanges(t) }
        return nil
    }

    /// 当前选中的条目（侧栏选中后内容区占位显示其名称）。
    private var selectedEntry: TeamHome.Entry? {
        guard let team = model.snapshot.team, let id = model.sidebar.selection else { return nil }
        return team.sections.flatMap(\.entries).first { $0.id == id }
    }

    /// 聊天内容区（macos-bot-chat 已填私聊；群聊由 macos-group-chat 承接；DSH Agent 由 macos-agents 承接）。
    @ViewBuilder
    private var chatContentPlaceholder: some View {
        if let agentId = model.selectedAgent {
            // 每个聊天各自一份视图状态（草稿、列表定位）：按条目 id 重建（macos-transcript-eager-layout）。
            AgentChatView(model: model, agentId: agentId)
                .id("agent:\(agentId)")
        } else if let entry = selectedEntry, entry.kind == .bot, model.chat.botId == entry.id {
            ChatView(model: model, chrome: chrome, entry: entry)
                .id("bot:\(entry.id)")
                .sheet(item: Binding(
                    get: { statsSheetPresented },
                    set: { newValue in
                        // 关闭（含 Esc/系统手势）时清模型状态，保证可再次打开。
                        if newValue == nil {
                            model.chat.dismissStats()
                            model.chat.dismissExchanges()
                        }
                    }
                )) { shown in
                    StatsSheet(title: shown.title, text: shown.text) {
                        model.chat.dismissStats()
                        model.chat.dismissExchanges()
                    }
                }
        } else if let entry = selectedEntry, entry.kind == .room, model.roomChat.roomId == entry.id {
            RoomChatView(model: model, chrome: chrome, entry: entry)
                .id("room:\(entry.id)")
        } else if let entry = selectedEntry {
            ContentUnavailableView(entry.name, systemImage: "bubble.left.and.bubble.right")
        } else if let team = model.snapshot.team, team.isEmpty {
            // 空团队引导（macos-shell-three-column）：不自动选中，与侧栏的引导对应。
            ContentUnavailableView(
                I18n.tr("还没有团队成员", "No team members yet"),
                systemImage: "person.3",
                description: Text(I18n.tr("点侧栏底部的新建按钮创建第一个 Bot。", "Create your first Bot from the New button at the bottom of the sidebar."))
            )
        } else {
            // 无选中空状态（macos-toolbar-shell）：去掉 revision/Bot 数等调试信息。
            ContentUnavailableView(
                I18n.tr("选择一个聊天", "Select a chat"),
                systemImage: "bubble.left.and.bubble.right",
                description: Text(I18n.tr("在左侧选择一个 Bot 或群聊开始对话", "Pick a Bot or group chat in the sidebar to start"))
            )
        }
    }

    /// 右侧检查器：群聊为群设置面板；Bot 私聊按面板切换（默认旁路提问，详情可切）。
    @ViewBuilder
    private var inspectorPlaceholder: some View {
        if let entry = selectedEntry, entry.kind == .room {
            RoomSettingsPanelView(model: model, roomId: entry.id)
        } else if let entry = selectedEntry, entry.kind == .bot {
            VStack(spacing: 0) {
                Picker(I18n.tr("面板", "Panel"), selection: Binding(
                    get: { model.manage.inspectorTab },
                    set: { model.manage.inspectorTab = $0 }
                )) {
                    Text(I18n.tr("详情", "Details")).tag(ManageModel.InspectorTab.detail)
                    Text(I18n.tr("旁路", "Side")).tag(ManageModel.InspectorTab.side)
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                Divider()
                if model.manage.inspectorTab == .detail {
                    BotDetailPanelView(model: model, botId: entry.id)
                } else {
                    SideChatPanelView(model: model, botId: entry.id)
                }
            }
        } else {
            VStack(spacing: 10) {
                Text(I18n.tr("详情", "Details"))
                    .font(.headline)
                Text(I18n.tr("选中一个 Bot 的私聊后可在此旁路提问", "Select a Bot chat to ask on the side here"))
                    .font(TypeScale.secondary)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .padding(20)
        }
    }

    private func firstRunSetupView(invalidConfig: Bool) -> some View {
        let liveError = HarnessUrl.errorCategory(model.urlInput).map(ConnectionCopy.urlErrorText)
        let isValidInput = liveError == nil

        return VStack(alignment: .leading, spacing: 14) {
            Text(I18n.tr("欢迎使用 \(AppIdentity.displayName)", "Welcome to \(AppIdentity.displayName)"))
                .font(.title2.weight(.semibold))

            if invalidConfig {
                HStack(spacing: 8) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(.orange)
                    Text(I18n.tr("已有配置无效或已损坏，请重新填写地址。", "The saved config is invalid or corrupted; enter the address again."))
                        .font(TypeScale.secondary)
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
            }

            Text(I18n.tr("请粘贴在 DSH 主机上运行 dsh-url 或 dsh web 输出的地址，系统会仅保存去掉 token 的干净地址。", "Paste the address printed by dsh-url or dsh web on the DSH host; only the clean address without the token is saved."))
                .font(TypeScale.secondary)
                .foregroundStyle(.secondary)

            TextField(I18n.tr("粘贴 dsh-url 或 dsh web 输出的地址", "Paste the address from dsh-url or dsh web"), text: $model.urlInput)
                .textFieldStyle(.roundedBorder)
                .onSubmit {
                    if isValidInput && !model.snapshot.isSubmitting {
                        model.submitUrl()
                    }
                }

            if !model.urlInput.isEmpty, let liveError {
                Text(liveError)
                    .font(TypeScale.caption)
                    .foregroundStyle(.red)
            }
            if let formError = model.snapshot.formError {
                Text(formError)
                    .font(TypeScale.caption)
                    .foregroundStyle(.red)
            }

            HStack {
                Button(model.snapshot.isSubmitting ? I18n.tr("正在连接…", "Connecting…") : I18n.tr("开始使用", "Get Started")) {
                    model.submitUrl()
                }
                .buttonStyle(.borderedProminent)
                .disabled(!isValidInput || model.snapshot.isSubmitting)
            }
        }
        .frame(maxWidth: 460, alignment: .leading)
        .padding(32)
    }

    /// 连接失败空状态（macos-toolbar-shell）：ContentUnavailableView + 动作按钮。
    private func errorView(reason: ProbeFailureReason) -> some View {
        let lines = [model.snapshot.cleanUrl, model.snapshot.errorHint]
            .compactMap { $0 }
            .joined(separator: "\n")
        return ContentUnavailableView {
            Label(ConnectionCopy.probeReasonTitle(reason), systemImage: "wifi.exclamationmark")
        } description: {
            if !lines.isEmpty {
                Text(lines)
            }
        } actions: {
            HStack {
                Button(I18n.tr("重试", "Retry")) {
                    model.retry()
                }
                .buttonStyle(.borderedProminent)
                Button(I18n.tr("修改地址", "Change Address")) {
                    openSettings()
                }
            }
        }
    }

    private var reauthView: some View {
        let liveError = HarnessUrl.errorCategory(model.urlInput).map(ConnectionCopy.urlErrorText)
        let isValidInput = liveError == nil

        return VStack(alignment: .leading, spacing: 14) {
            Text(I18n.tr("需要重新认证", "Re-authentication Required"))
                .font(.title3.weight(.semibold))

            if model.snapshot.migratedFromElectron {
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "arrow.triangle.2.circlepath.circle.fill")
                        .foregroundStyle(.blue)
                    Text(I18n.tr("已从原版 \(AppIdentity.displayName) 自动带入连接地址\(model.snapshot.migratedDiagnosticsEndpoint ? I18n.tr("与诊断上报端点", " and the diagnostics endpoint") : "")。出于安全隔离，会话凭据未迁移，请粘贴新的 dsh-url 地址完成重新认证。",
                "The connection address\(model.snapshot.migratedDiagnosticsEndpoint ? I18n.tr("与诊断上报端点", " and the diagnostics endpoint") : "") was imported from the original \(AppIdentity.displayName). For security isolation, session credentials were not migrated; paste a fresh dsh-url address to re-authenticate."))
                        .font(TypeScale.secondary)
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.blue.opacity(0.1), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
            }

            if let cleanUrl = model.snapshot.cleanUrl {
                Text(I18n.tr("当前地址：\(cleanUrl)", "Current address: \(cleanUrl)"))
                    .font(TypeScale.caption)
                    .foregroundStyle(.secondary)
            }

            Text(I18n.tr("当前 dsh 会话已失效或未建立。请在 DSH 主机上运行 dsh-url 获取新的带 token 地址并粘贴到下方，无需重启即可恢复。", "The current dsh session is missing or expired. Run dsh-url on the DSH host for a fresh token URL and paste it below to recover without restarting."))
                .font(TypeScale.secondary)
                .foregroundStyle(.secondary)

            TextField(I18n.tr("粘贴 dsh-url 输出的新地址", "Paste the new address from dsh-url"), text: $model.urlInput)
                .textFieldStyle(.roundedBorder)
                .onSubmit {
                    if isValidInput && !model.snapshot.isSubmitting {
                        model.submitUrl()
                    }
                }

            if !model.urlInput.isEmpty, let liveError {
                Text(liveError)
                    .font(TypeScale.caption)
                    .foregroundStyle(.red)
            }
            if let formError = model.snapshot.formError {
                Text(formError)
                    .font(TypeScale.caption)
                    .foregroundStyle(.red)
            }

            HStack {
                Button(model.snapshot.isSubmitting ? I18n.tr("正在认证…", "Authenticating…") : I18n.tr("重新认证", "Re-authenticate")) {
                    model.submitUrl()
                }
                .buttonStyle(.borderedProminent)
                .disabled(!isValidInput || model.snapshot.isSubmitting)

                Button(I18n.tr("修改地址", "Change Address")) {
                    openSettings()
                }
                .disabled(model.snapshot.isSubmitting)
            }
        }
        .frame(maxWidth: 460, alignment: .leading)
        .padding(32)
    }

    /// Host 未受信任空状态（macos-toolbar-shell）：ContentUnavailableView + 动作按钮。
    private var forbiddenHostView: some View {
        ContentUnavailableView {
            Label(I18n.tr("Host 未受信任", "Host Not Trusted"), systemImage: "hand.raised.fill")
        } description: {
            Text(I18n.tr("请在 DSH 主机的 dsh web --trusted-host 参数中加入当前访问的主机名。", "Add the hostname you're visiting to dsh web --trusted-host on the DSH host.")
                 + (model.snapshot.cleanUrl.map { "\n\($0)" } ?? ""))
        } actions: {
            HStack {
                Button(I18n.tr("重试", "Retry")) {
                    model.retry()
                }
                .buttonStyle(.borderedProminent)
                Button(I18n.tr("修改地址", "Change Address")) {
                    openSettings()
                }
            }
        }
    }

    private func statusColor(_ status: MacosConnectionStatus) -> Color {
        switch status {
        case .online:
            return .green
        case .connecting, .reconnecting:
            return .orange
        case .disconnected, .authExpired, .forbiddenHost:
            return .red
        }
    }
}
