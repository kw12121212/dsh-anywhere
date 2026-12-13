import DshCore
import SwiftUI
import UniformTypeIdentifiers

/// 私聊内容区（macos-bot-chat）：顶部悬浮的聊天名片与状态行、消息列表（共享 TranscriptView）、
/// 发送箱行、流式气泡与圆角输入卡（Enter 按团队偏好）；页面骨架与网页端 DS Bot 一致。
struct ChatView: View {
    @Bindable var model: AppSessionModel
    let chrome: WindowChromeModel
    private let entry: TeamHome.Entry

    @Environment(\.colorScheme) private var colorScheme

    init(model: AppSessionModel, chrome: WindowChromeModel, entry: TeamHome.Entry) {
        self.model = model
        self.chrome = chrome
        self.entry = entry
    }

    private var chat: BotChatModel { model.chat }

    /// 当前团队主题调色板（气泡、表面色由它派生）。
    private var palette: TeamPrefs.Palette {
        TeamPrefs.currentPalette(model.snapshot.stateRaw, dark: colorScheme == .dark)
    }

    /// 输入框当前文本（macos-chat-composer）：驱动发送按钮空文本禁用。
    @State private var composerText = ""
    /// 拖放目标高亮（macos-chat-composer）。
    @State private var dropTargeted = false

    /// 旁路提问的最近消息快照（私聊当前已加载行尾部 5 条）。
    private func recentMessagesSnapshot() -> [(fromUser: Bool, text: String)] {
        var recent: [(fromUser: Bool, text: String)] = []
        for item in chat.items.suffix(5) {
            if case .message(let m) = item {
                recent.append((m.fromUser, m.markdown))
            }
        }
        return recent
    }

    /// 私聊聊天条族（macos-group-chat，dsbot-chat-bars-0310）：远端未返回对应字段时整块不渲染。
    @ViewBuilder
    private var privateBars: some View {
        let state = model.snapshot.stateRaw
        let botId = chat.botId ?? entry.id
        if let repair = ChatBars.repair(state, botId) {
            RepairCardView(repair: repair, actions: model.barActions, botId: botId)
                .padding(.vertical, 4)
        }
        let asks = ChatBars.computerAsks(state, botId: botId)
        if !asks.isEmpty {
            ComputerAskCardsView(asks: asks, actions: model.barActions)
                .padding(.vertical, 4)
        }
        if ChatBars.computerBusy(state, botId) {
            ComputerStopBarView(actions: model.barActions, botId: botId)
        }
        let tasks = ChatBars.tasks(state, botId)
        if !tasks.isEmpty {
            TaskBarView(tasks: tasks, actions: model.barActions, botId: botId)
        }
    }

    var body: some View {
        // 布局与动效偏好（macos-design-tokens）：父视图 decode 一次下发，
        // 避免每行都随快照更新全量解析 state。
        let prefs = TeamPrefs.decode(model.snapshot.stateRaw) ?? TeamPrefs.defaults
        VStack(spacing: 0) {
            GeometryReader { geo in
                VStack(spacing: 0) {
                    messageList(flat: prefs.flat, quiet: prefs.quiet)
                    if let pending = model.manage.pendingEngine, pending.botId == (chat.botId ?? entry.id) {
                        ManageInlineConfirm(
                            title: I18n.tr("切换运行方式？", "Change what it runs on?"),
                            text: I18n.tr("本地 Agent 与模型之间切换会为它的每个聊天开始新的分段。", "Switching between a local agent and a model starts a new part in each of its chats."),
                            confirmLabel: I18n.tr("确认切换", "Confirm switch"),
                            onConfirm: { model.manage.confirmPendingEngine() },
                            onCancel: { model.manage.cancelPendingEngine() }
                        )
                        .padding(.horizontal, 12)
                        .padding(.vertical, 4)
                    }
                    privateBars
                    CardsDockView(model: model, entry: entry, availableHeight: geo.size.height)
                }
            }
            if let notice = chat.notice {
                noticeBar(notice)
            } else if let manageNotice = model.manage.notice {
                // 管理写失败原因（模型快速切换等；检查器收起或停在旁路面板时也可见）
                ManageNoticeLine(text: manageNotice) { model.manage.dismissNotice() }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 4)
            }
            composer
        }
        .sheet(item: Binding<BotChatModel.OpenedAttachment?>(
            get: { chat.openedAttachment },
            set: { _, _ in chat.dismissAttachment() }
        )) { opened in
            AttachmentSheet(opened: opened, chat: chat)
        }
        .sheet(item: Binding<ChatFullTextShown?>(
            get: { chat.fullText.map { ChatFullTextShown(text: $0) } },
            set: { _, _ in chat.dismissFullText() }
        )) { shown in
            FullTextSheet(text: shown.text) { chat.dismissFullText() }
        }
        // 系统工具栏（macos-toolbar-shell）：聊天名入窗口标题，工作短语作副标题，动作图标化。
        .navigationTitle(entry.name)
        .navigationSubtitle(workSubtitle)
        .toolbar { chatToolbar }
    }

    /// 副标题（macos-toolbar-shell 评审修复）：有工作短语显示短语（带 roomId 注明「群聊中」），
    /// 否则回退连接状态文字——连接状态副标题不因选中私聊而消失。
    private var workSubtitle: String {
        if entry.working, let work = ChatBars.botWork(model.snapshot.stateRaw, entry.id) {
            return work.string("roomId") != nil
                ? WorkPhrase.phrase(work) + I18n.tr("（群聊中）", " (in a group)")
                : WorkPhrase.phrase(work)
        }
        return ConnectionCopy.statusText(model.snapshot.status)
    }

    @ToolbarContentBuilder
    private var chatToolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .primaryAction) {
            if entry.working {
                Button {
                    chat.stop()
                } label: {
                    Label(I18n.tr("停止", "Stop"), systemImage: "stop.fill")
                }
                .help(I18n.tr("停止当前工作", "Stop current work"))
            } else if entryInterrupted {
                Button {
                    chat.resume()
                } label: {
                    Label(I18n.tr("恢复", "Resume"), systemImage: "play.fill")
                }
                .help(I18n.tr("从中断处恢复", "Resume from interruption"))
            }
            Menu {
                Button(I18n.tr("新开分段", "New part")) { chat.newPart() }
                // 0.4.7 分段链：state.bots[].parts 只列旧分段，去掉当前会话后再加当前段（末项为当前段，下标即 chat cursor.part）
                let chain = BotChatApi.partChain(parts: entry.parts, current: entry.sessionId)
                if chain.count > 1 {
                    Divider()
                    ForEach(Array(chain.enumerated()), id: \.offset) { index, part in
                        let current = index == chain.count - 1
                        let viewing = (chat.viewPart ?? chain.count - 1) == index
                        Button((current ? I18n.tr("\(partPrefix(part)) · 当前", "\(partPrefix(part)) · Current") : partPrefix(part)) + (viewing ? " ✓" : "")) {
                            chat.openPart(index: index, total: chain.count)
                        }
                    }
                }
            } label: {
                Label(I18n.tr("分段", "Parts"), systemImage: "square.stack.3d.up")
            }
            .disabled(entry.isMain)
            .help(I18n.tr("会话分段", "Conversation parts"))
            // 模型快速切换（macos-bot-group-manage）：按服务商分组、思考强度、efforts 缓存。
            ModelQuickMenu(model: model, botId: entry.id, toolbarIcon: true)
                .help(I18n.tr("切换模型与思考强度", "Switch model and thinking level"))
            Button {
                chrome.inspectorVisible = true
                model.manage.inspectorTab = .detail
            } label: {
                Label(I18n.tr("详情", "Details"), systemImage: "info.circle")
            }
            .help(I18n.tr("打开详情面板", "Open details panel"))
            Button {
                chat.showStats()
            } label: {
                Label(I18n.tr("统计", "Stats"), systemImage: "chart.bar")
            }
            .help(I18n.tr("运行统计", "Run stats"))
            Button {
                chrome.inspectorVisible = true
                model.manage.inspectorTab = .side
                model.sideChat.open(botId: entry.id)
                if model.sideChat.sideChatId == nil {
                    model.sideChat.newSide()
                }
            } label: {
                Label(I18n.tr("旁路提问", "Side chat"), systemImage: "plus.bubble")
            }
            .help(I18n.tr("不打断 Bot 工作的旁路提问（也可输入 /side 问题）", "Ask on the side without interrupting work (or type /side <question>)"))
            Button {
                chat.showExchanges()
            } label: {
                Label(I18n.tr("记录", "Log"), systemImage: "doc.text.magnifyingglass")
            }
            .help(I18n.tr("Bot 间消息记录", "Bot-to-bot message log"))
        }
    }

    private var entryInterrupted: Bool {
        // 中断可恢复：不工作且有旧分段（会话曾在）——与 Android interrupted 对齐的近似信号。
        !entry.working && entry.parts.contains(entry.sessionId ?? "")
    }

    private func partPrefix(_ part: String) -> String {
        String(part.suffix(8))
    }

    // MARK: - 消息列表（macos-transcript-eager-layout：共享 TranscriptView，非惰性布局）

    /// 内容版本：条目数、流式文本长度、发送箱条数任一变化即不同（贴底时据此跟随到底）。
    private var contentVersion: Int {
        chat.items.count &* 31 &+ (chat.streamingText?.count ?? -1) &* 1_000_003 &+ chat.outboxRows.count &* 977
    }

    /// 滚动记忆恢复点：上次读到的那条消息的行 id（不在已加载条目里则不恢复）。
    private var restoreRowId: String? {
        guard let position = chat.restoreScroll(), chat.items.indices.contains(position.index) else { return nil }
        return ChatTranscript.rowId(chat.items[position.index])
    }

    private func messageList(flat: Bool, quiet: Bool) -> some View {
        // 只渲染视口附近的一段（模型按滚动位置维护，至多 ChatTranscript.maxRenderedItems 条）。
        let window = chat.renderWindow.clipped(to: chat.items.count)
        let rows = ChatTranscript.rows(items: Array(chat.items[window]), baseIndex: window.lowerBound)
        return TranscriptView(
            rows: rows,
            loadingEmpty: chat.loading && chat.items.isEmpty,
            loadingText: I18n.tr("载入历史…", "Loading history…"),
            canLoadEarlier: chat.earlierCursor != nil,
            loadingEarlier: chat.loadingEarlier,
            atEarliest: chat.atEarliest,
            following: !chat.jump.away,
            followingQuery: { !chat.jump.away },
            contentVersion: contentVersion,
            scrollToBottomToken: chat.scrollTargetBottom ?? 0,
            jumpLabel: chat.jumpLabel,
            restoreRowId: restoreRowId,
            transcriptKey: "bot:\(entry.id)",
            topInset: Metrics.chatCardInset,
            palette: palette,
            onLoadEarlier: { chat.loadEarlier() },
            onJump: { chat.jumpToLatest() },
            onDistanceBelow: { chat.onScrollDistance($0) },
            onVisibleTopChanged: { index in
                chat.setVisibleIndex(index)
                guard let index, chat.items.indices.contains(index) else { return }
                chat.saveScroll(index: index, offset: 0)
            },
            rowContent: { row in
                ChatTranscriptRow(row: row, model: model, flat: flat, quiet: quiet, palette: palette) { fileJson in
                    chat.readFullText(fileJson: fileJson)
                }
            },
            tail: {
                ForEach(chat.outboxRows, id: \.id) { row in
                    OutboxRowView(row: row, flat: flat, palette: palette, chat: chat)
                        .padding(.bottom, Metrics.transcriptRowGap)
                }
                if let streaming = chat.streamingText {
                    BubbleView(markdown: streaming, fromUser: false, flat: flat, palette: palette)
                        .id("streaming")
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        )
        // 拖入高亮（macos-chat-composer）。
        .background(
            RoundedRectangle(cornerRadius: Metrics.radiusMD)
                .fill(Color.accentColor.opacity(dropTargeted ? 0.12 : 0))
        )
        .overlay(alignment: .top) { chatCard }
        .onDrop(of: [.fileURL], isTargeted: $dropTargeted) { providers in
            var accepted = false
            for provider in providers {
                // NSItemProvider 多形态取 URL（macos-chat-composer）：NSURL/URL(dataRepresentation:)
                // 由系统完成百分号解码，含空格与中文的路径可用（旧实现按 UTF-8 字符串剥
                // file:// 前缀再 URL(string:)，空格路径即失败）。
                provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier) { item, _ in
                    let url: URL?
                    switch item {
                    case let u as URL: url = u
                    case let nsurl as NSURL: url = nsurl as URL? ?? URL(dataRepresentation: nsurl.dataRepresentation, relativeTo: nil)
                    case let data as Data: url = URL(dataRepresentation: data, relativeTo: nil)
                    default: url = nil
                    }
                    guard let url, url.isFileURL, let fileData = try? Data(contentsOf: url) else { return }
                    let media = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType
                    let name = url.lastPathComponent
                    Task { @MainActor in
                        chat.addAttachment(name: name, mediaType: media, data: fileData)
                    }
                }
                accepted = true
            }
            return accepted
        }
    }

    /// 聊天名片与状态行（macos-bot-chat-shell）：名片为悬浮胶囊（形象头像 + 名称，点按打开详情），
    /// 其下是当前状态（工作短语 / 等你处理）。
    @ViewBuilder
    private var chatCard: some View {
        VStack(spacing: Metrics.spaceXS + 2) {
            Button {
                chrome.inspectorVisible = true
                model.manage.inspectorTab = .detail
            } label: {
                ChatCardLabel(name: entry.name, look: entry.look, palette: palette)
            }
            .buttonStyle(.plain)
            .help(I18n.tr("打开详情面板", "Open details panel"))
            if let status = statusLine {
                Text(status)
                    .font(TypeScale.caption)
                    .foregroundStyle(Surface.inkSecondary(palette))
                    .lineLimit(1)
                    .padding(.horizontal, Metrics.spaceLG)
            }
        }
        .padding(.top, Metrics.spaceSM + 2)
    }

    /// 状态行文字：工作时为工作短语；有待处理项为「等你处理」。
    private var statusLine: String? {
        if entry.working, let work = ChatBars.botWork(model.snapshot.stateRaw, entry.id) {
            return WorkPhrase.phrase(work)
        }
        if !entry.pendingKinds.isEmpty {
            return I18n.tr("等你处理", "Needs you")
        }
        return nil
    }

    private func noticeBar(_ text: String) -> some View {
        HStack {
            Image(systemName: "info.circle")
            Text(text)
                .font(TypeScale.secondary)
            Spacer()
            Button(I18n.tr("关闭", "Close")) { chat.dismissNotice() }
                .buttonStyle(.borderless)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(Color.orange.opacity(0.1))
    }

    // MARK: - 输入卡（macos-bot-chat-shell：圆角输入卡，最大宽 992，居中）

    private var canSend: Bool {
        chat.sessionId != nil && !composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var composer: some View {
        ComposerBar(
            palette: palette,
            sendTarget: "chat:\(entry.id)",
            enabled: canSend
        ) {
            if !chat.pendingAttachments.isEmpty {
                attachmentBar
            }
        } accessory: {
            ComposerIconButton(systemImage: "plus", palette: palette, label: I18n.tr("添加附件", "Add Attachment")) {
                chooseAttachment()
            }
        } editor: {
            ComposerTextEditor(
                enterToSend: model.snapshot.enterToSend,
                placeholder: I18n.tr("给 \(entry.name) 发消息", "Message \(entry.name)…"),
                plain: true,
                maxHeight: 132,
                onSend: { text in
                    // /side 命令（macos-side-chat）：不进主聊天，转旁路提问（带空格前缀匹配，
                    // 保证 /side今天 不吞首字）。
                    if text.hasPrefix("/side ") {
                        let question = String(text.dropFirst("/side ".count)).trimmingCharacters(in: .whitespacesAndNewlines)
                        if !question.isEmpty {
                            Task { @MainActor in
                                chrome.inspectorVisible = true
                                model.sideChat.open(botId: entry.id)
                                model.sideChat.ask(question, recentMessages: recentMessagesSnapshot())
                            }
                            return ""
                        }
                    }
                    return chat.send(text) ? "" : text
                },
                onTextChange: { composerText = $0 },
                sendTarget: "chat:\(entry.id)"
            )
            .onPasteCommand(of: [.image]) { providers in
                for provider in providers {
                    // 按剪贴板实际图片类型命名（macos-chat-composer）：JPEG 不再一律 png；
                    // 只取真正符合 image 的注册类型（个别来源附带 fileURL 等杂项类型）。
                    let type = provider.registeredTypeIdentifiers.compactMap { UTType($0) }.first { $0.conforms(to: .image) } ?? .png
                    var extValue = type.preferredFilenameExtension ?? "png"
                    if extValue == "jpeg" { extValue = "jpg" }
                    let ext = extValue
                    let mime = type.preferredMIMEType ?? "image/png"
                    provider.loadDataRepresentation(forTypeIdentifier: type.identifier) { data, _ in
                        guard let data else { return }
                        Task { @MainActor in
                            chat.addAttachment(name: "clipboard.\(ext)", mediaType: mime, data: data)
                        }
                    }
                }
            }
        }
    }

    /// 附件栏：上传中、失败单件重试、就绪与移除。
    private var attachmentBar: some View {
        HStack(spacing: 8) {
            ForEach(chat.pendingAttachments) { att in
                HStack(spacing: 4) {
                    Image(systemName: att.isImage ? "photo" : "doc")
                    Text(att.name).lineLimit(1).frame(maxWidth: 110)
                    switch att.state {
                    case .idle, .uploading:
                        ProgressView().controlSize(.mini)
                    case .ready:
                        Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
                    case .failed:
                        Button(I18n.tr("重试", "Retry")) { chat.uploadPending(att.id) }
                            .controlSize(.mini)
                            .buttonStyle(.link)
                    }
                    Button(action: { chat.removeAttachment(att.id) }) {
                        Image(systemName: "xmark.circle.fill")
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(I18n.tr("移除附件", "Remove attachment"))
                }
                .font(TypeScale.caption)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(RoundedRectangle(cornerRadius: Metrics.radiusMD).fill(Surface.hoverFill(palette)))
            }
        }
        .padding(.horizontal, Metrics.spaceSM)
    }

    private func chooseAttachment() {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        if panel.runModal() == .OK {
            for url in panel.urls {
                guard let data = try? Data(contentsOf: url) else { continue }
                let media = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType
                chat.addAttachment(name: url.lastPathComponent, mediaType: media, data: data)
            }
        }
    }
}

extension Notification.Name {
    static let composerSendNow = Notification.Name("composerSendNow")
}

/// 圆角输入卡整行（macos-bot-chat-shell，与网页端 DS Bot 的输入卡一致）：最大宽 992 居中、
/// 22 圆角、细描边与轻阴影；左侧圆形附件钮、中部 16 点多行输入、右侧强调色发送圆钮。
/// 私聊、群聊与 DSH Agent 聊天共用；`above` 放附件栏等输入卡上方的内容。
struct ComposerBar<Above: View, Accessory: View, Editor: View>: View {
    let palette: TeamPrefs.Palette
    /// 发送按钮与输入框的配对标识（composerSendNow 的 object）。
    let sendTarget: String
    let enabled: Bool
    @ViewBuilder let above: () -> Above
    @ViewBuilder let accessory: () -> Accessory
    @ViewBuilder let editor: () -> Editor

    var body: some View {
        VStack(spacing: Metrics.spaceSM) {
            above()
            HStack(alignment: .bottom, spacing: Metrics.spaceSM) {
                accessory()
                editor()
                ComposerSendButton(target: sendTarget, enabled: enabled, palette: palette)
            }
            .composerCard(palette)
        }
        .padding(.horizontal, Metrics.spaceMD)
        .padding(.vertical, Metrics.spaceSM)
        .frame(maxWidth: Metrics.composerMaxWidth)
        .frame(maxWidth: .infinity)
        .font(TypeScale.content)
    }
}

/// 输入卡的卡面：底色取主题背景，浮起靠阴影，细描边勾边。
struct ComposerCardBackground: ViewModifier {
    let palette: TeamPrefs.Palette

    func body(content: Content) -> some View {
        content
            .padding(Metrics.spaceSM)
            .background(
                RoundedRectangle(cornerRadius: Metrics.radiusComposer, style: .continuous)
                    .fill(Surface.canvas(palette))
                    .shadow(color: .black.opacity(0.10), radius: 14, y: 4)
            )
            .overlay(
                RoundedRectangle(cornerRadius: Metrics.radiusComposer, style: .continuous)
                    .strokeBorder(Surface.inputBorder(palette), lineWidth: 1)
            )
    }
}

extension View {
    func composerCard(_ palette: TeamPrefs.Palette) -> some View {
        modifier(ComposerCardBackground(palette: palette))
    }
}

/// 输入卡圆形图标钮的图形（按钮与菜单共用的同一外观）。
struct ComposerIconGlyph: View {
    let systemImage: String
    let palette: TeamPrefs.Palette

    var body: some View {
        Image(systemName: systemImage)
            .font(.system(size: 14, weight: .medium))
            .foregroundStyle(Surface.inkSecondary(palette))
            .frame(width: 30, height: 30)
            .background(Circle().fill(Surface.hoverFill(palette)))
    }
}

/// 输入卡左侧的圆形图标钮（附件、引用等）。
struct ComposerIconButton: View {
    let systemImage: String
    let palette: TeamPrefs.Palette
    var label: String = ""
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            ComposerIconGlyph(systemImage: systemImage, palette: palette)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .help(label)
    }
}

/// 发送圆钮：强调色底；空文本或无会话时禁用并变灰。点按经 composerSendNow 通知配对的输入框发送。
struct ComposerSendButton: View {
    let target: String
    let enabled: Bool
    let palette: TeamPrefs.Palette

    var body: some View {
        Button {
            NotificationCenter.default.post(name: .composerSendNow, object: target)
        } label: {
            Image(systemName: "arrow.up")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Surface.accentInk(palette))
                .frame(width: 30, height: 30)
                .background(Circle().fill(enabled ? colorFromRgb(palette.accent) : Surface.activeFill(palette)))
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .help(I18n.tr("发送", "Send"))
        .accessibilityLabel(I18n.tr("发送", "Send"))
    }
}

/// 输入框插入句柄（@ 名册鼠标点选与引用入口共用，macos-group-chat）。
struct ComposerInsertHandles {
    let insertAtCursor: (String) -> Void
    let insertMention: (String) -> Void
}

/// 多行输入（macos-chat-composer）：SwiftUI 包装层——占位符叠加 + 文本状态回传
/// （驱动调用侧空文本禁用发送）；NSTextView 滚动装配在 ComposerTextEditorCore。
/// Enter 行为按 enterToSend（开：Enter 发送 ⌥Enter 换行；关反之）；@ 补全闭包可选（群聊）。
struct ComposerTextEditor: View {
    let enterToSend: Bool
    var placeholder: String = ""
    /// plain：无边框透明背景（放在圆角输入卡里，macos-bot-chat-shell）；默认带 bezel 边框。
    var plain: Bool = false
    /// plain 下的高度上限（超出后在输入框内滚动）。
    var maxHeight: CGFloat = 132
    let onSend: (String) -> String
    /// 文本变化外抛（发送按钮空文本禁用等）。
    var onTextChange: ((String) -> Void)? = nil
    /// 发送目标标识（macos-chat-composer）：配对的发送按钮以同一标识 post composerSendNow，
    /// 同屏多个输入组件只响应自己的按钮；未带标识的旧通知回退聚焦守卫。
    var sendTarget: String = ""
    var mentionQuery: ((String?) -> Void)? = nil
    var mentionMove: ((Int) -> Void)? = nil
    var mentionPick: (() -> String?)? = nil
    var mentionClose: (() -> Void)? = nil
    var mentionActive: (() -> Bool)? = nil
    /// 文本视图就绪后回传插入句柄（@ 名册替换当前 @ 词 / 引用入口光标处插入文本）。
    var onHandlesReady: ((ComposerInsertHandles) -> Void)? = nil

    @State private var text = ""
    /// plain：文本视图上报的内容所需高度（随行数增长，到上限后在框内滚动）。
    @State private var requiredHeight: CGFloat = 33

    var body: some View {
        ZStack(alignment: .topLeading) {
            ComposerTextEditorCore(
                enterToSend: enterToSend,
                onSend: onSend,
                sendTarget: sendTarget,
                plain: plain,
                onRequiredHeight: plain ? { requiredHeight = $0 } : nil,
                mentionQuery: mentionQuery,
                mentionMove: mentionMove,
                mentionPick: mentionPick,
                mentionClose: mentionClose,
                mentionActive: mentionActive,
                onHandlesReady: onHandlesReady,
                onTextChange: { next in
                    text = next
                    onTextChange?(next)
                }
            )
            if text.isEmpty && !placeholder.isEmpty {
                Text(placeholder)
                    .foregroundStyle(.tertiary)
                    .padding(.horizontal, plain ? 10 : 9)
                    .padding(.vertical, plain ? 7 : 9)
                    .allowsHitTesting(false)
            }
        }
        // plain：高度贴合内容（一行 33 点，随行数增长到上限）；带边框模式由调用侧限高。
        .frame(height: plain ? min(max(requiredHeight, 33), maxHeight) : nil)
    }
}

/// NSTextView 的 NSScrollView 标准装配（macos-chat-composer）：多行、内容超高内部滚动、
/// bezel 边框；文本变化经 onTextChange 外抛。
private struct ComposerTextEditorCore: NSViewRepresentable {
    let enterToSend: Bool
    let onSend: (String) -> String
    var sendTarget: String = ""
    /// 无边框透明背景（放在圆角输入卡里）；正文 16 点、行距补足到 26 点行高。
    var plain: Bool = false
    var onRequiredHeight: ((CGFloat) -> Void)? = nil
    var mentionQuery: ((String?) -> Void)? = nil
    var mentionMove: ((Int) -> Void)? = nil
    var mentionPick: (() -> String?)? = nil
    var mentionClose: (() -> Void)? = nil
    var mentionActive: (() -> Bool)? = nil
    var onHandlesReady: ((ComposerInsertHandles) -> Void)? = nil
    var onTextChange: ((String) -> Void)? = nil

    func makeNSView(context: Context) -> NSScrollView {
        let view = ComposerTextView()
        view.enterToSend = enterToSend
        view.onSend = onSend
        view.onTextChange = onTextChange
        view.sendTarget = sendTarget
        view.mentionQuery = mentionQuery
        view.mentionMove = mentionMove
        view.mentionPick = mentionPick
        view.mentionClose = mentionClose
        view.mentionActive = mentionActive
        view.onRequiredHeight = onRequiredHeight
        view.font = NSFont.systemFont(ofSize: plain ? 16 : NSFont.systemFontSize)
        view.isRichText = false
        view.allowsUndo = true
        view.textContainerInset = NSSize(width: 4, height: plain ? 7 : 6)
        if plain {
            // 行距：16 点系统字行高 19 点，补 7 点到网页端的 26px 行高。
            let style = NSMutableParagraphStyle()
            style.lineSpacing = TypeScale.contentLineSpacing
            view.defaultParagraphStyle = style
        }
        view.backgroundColor = plain ? .clear : .controlBackgroundColor
        // 垂直弹性 + 容器宽度跟随：长文本在滚动视图内生长，由外部 frame 限高滚动。
        view.isVerticallyResizable = true
        view.isHorizontallyResizable = false
        view.autoresizingMask = [.width]
        view.textContainer?.containerSize = NSSize(width: 0, height: CGFloat.greatestFiniteMagnitude)
        view.textContainer?.widthTracksTextView = true
        let scroll = NSScrollView()
        scroll.documentView = view
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.borderType = plain ? .noBorder : .bezelBorder
        scroll.drawsBackground = !plain
        scroll.backgroundColor = plain ? .clear : .controlBackgroundColor
        context.coordinator.observeSend(view)
        onHandlesReady?(ComposerInsertHandles(
            insertAtCursor: { [weak view] text in
                view?.insertText(text, replacementRange: view?.selectedRange() ?? NSRange())
            },
            insertMention: { [weak view] name in
                view?.insertMention(name)
            }
        ))
        return scroll
    }

    func updateNSView(_ scrollView: NSScrollView, context: Context) {
        guard let view = scrollView.documentView as? ComposerTextView else { return }
        view.enterToSend = enterToSend
        if view.onSend == nil { view.onSend = onSend }
        view.mentionQuery = mentionQuery
        view.mentionMove = mentionMove
        view.mentionPick = mentionPick
        view.mentionClose = mentionClose
        view.mentionActive = mentionActive
        view.onRequiredHeight = onRequiredHeight
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    final class Coordinator {
        var observer: NSObjectProtocol?
        private weak var view: ComposerTextView?
        func observeSend(_ view: ComposerTextView) {
            self.view = view
            observer = NotificationCenter.default.addObserver(
                forName: .composerSendNow, object: nil, queue: .main
            ) { [weak self] note in
                guard let self, let view = self.view else { return }
                // 按钮与输入框按 sendTarget 配对（同屏可能有多个输入组件：主聊天、旁路面板、
                // Agent、群聊）；带标识的通知只响应对应组件，未带标识的旧通知回退聚焦守卫。
                if let target = note.object as? String {
                    if target == view.sendTarget {
                        view.sendIfAble()
                    }
                } else if view.window?.firstResponder == view {
                    view.sendIfAble()
                }
            }
        }
        deinit {
            if let observer {
                NotificationCenter.default.removeObserver(observer)
            }
        }
    }
}

/// 发送键拦截的 NSTextView（@ 补全事件经可选闭包外抛，macos-group-chat）。
final class ComposerTextView: NSTextView, NSTextViewDelegate {
    var enterToSend = true
    var onSend: ((String) -> String)?
    /// 文本变化外抛（占位符显隐与发送按钮空文本禁用；程序化改写同样通知）。
    var onTextChange: ((String) -> Void)?
    /// 配对发送按钮的标识（composerSendNow 的 Notification.object）。
    var sendTarget = ""
    /// @ 补全：当前 @ 词变化（nil 关闭）；↑↓（-1/+1）；Enter 取选中（nil 无浮层走原逻辑）；Esc 关闭；
    /// active 报告浮层是否显示（未显示时不拦截 ↑↓/Esc，保持多行编辑的键盘行为）。
    var mentionQuery: ((String?) -> Void)?
    var mentionMove: ((Int) -> Void)?
    var mentionPick: (() -> String?)?
    var mentionClose: (() -> Void)?
    var mentionActive: (() -> Bool)?
    /// 内容所需高度上报（行数或宽度变化后；plain 输入卡据此贴合内容）。
    var onRequiredHeight: ((CGFloat) -> Void)?

    private func notifyText() {
        onTextChange?(string)
    }

    /// 排版内容高度加上下内边距。
    var requiredHeight: CGFloat {
        guard let manager = layoutManager, let container = textContainer else { return 0 }
        manager.ensureLayout(for: container)
        return ceil(manager.usedRect(for: container).height) + textContainerInset.height * 2
    }

    private func reportHeight() {
        onRequiredHeight?(requiredHeight)
    }

    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        // 宽度变化后换行数可能变化：此刻排版尚未更新，下一轮再上报。
        DispatchQueue.main.async { [weak self] in self?.reportHeight() }
    }

    override func awakeFromNib() {
        super.awakeFromNib()
        delegate = self
    }

    func sendIfAble() {
        guard let onSend else { return }
        let text = string.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        string = onSend(text)
        needsDisplay = true
        notifyText()
    }

    override func keyDown(with event: NSEvent) {
        // 输入法组合期间（标记文本存在）Enter 交给 IME 确认候选，不触发发送。
        if markedRange().location != NSNotFound {
            super.keyDown(with: event)
            return
        }
        // @ 补全浮层激活时：↑↓ 换选、Enter 插入、Esc 关闭（消费事件不走发送）；
        // 浮层未显示时 ↑↓/Esc 交回文本编辑（多行光标移动不被吞）。
        if let mentionMove, let mentionPick, mentionActive?() == true {
            switch event.keyCode {
            case 125, 126:
                mentionMove(event.keyCode == 126 ? -1 : 1)
                return
            case 36, 76:
                if let name = mentionPick() {
                    insertMention(name)
                    return
                }
            case 53:
                mentionQuery?(nil)
                mentionClose?()
                return
            default:
                break
            }
        }
        // Enter / ⌥Enter：按偏好一个发送一个换行；⌘Enter 恒为发送；小键盘 Enter 同主键。
        if event.keyCode == 36 || event.keyCode == 76, !event.modifierFlags.contains(.shift) {
            let option = event.modifierFlags.contains(.option)
            let command = event.modifierFlags.contains(.command)
            let shouldSend = command || (enterToSend ? !option : option)
            if shouldSend {
                sendIfAble()
                return
            }
        }
        super.keyDown(with: event)
    }

    override func didChangeText() {
        super.didChangeText()
        mentionQuery?(currentMentionQuery())
        notifyText()
        reportHeight()
    }

    /// 光标前紧邻的 @ 词（遇到空白/行首停止；不含 @ 前缀触发字符之外的内容）。
    func currentMentionQuery() -> String? {
        let s = string as NSString
        let loc = selectedRange().location
        var i = loc - 1
        while i >= 0 {
            let c = s.character(at: i)
            if c == 0x40 { // '@'
                return s.substring(with: NSRange(location: i, length: loc - i))
            }
            if c == 0x20 || c == 0x0A || c == 0x09 { return nil }
            i -= 1
        }
        return nil
    }

    /// 把当前 @ 词替换为 "@名称 "（光标落在名称后）。
    func insertMention(_ name: String) {
        let s = string as NSString
        let loc = selectedRange().location
        var i = loc - 1
        while i >= 0 {
            let c = s.character(at: i)
            if c == 0x40 {
                let range = NSRange(location: i, length: loc - i)
                insertText("@\(name) ", replacementRange: range)
                mentionQuery?(nil)
                needsDisplay = true
                notifyText()
                return
            }
            if c == 0x20 || c == 0x0A || c == 0x09 { break }
            i -= 1
        }
    }
}

/// 聊天名片胶囊（网页端 .bt-pill）：形象头像 + 名称，主题底色、细描边与阴影。
struct ChatCardLabel<Avatar: View>: View {
    let name: String
    let palette: TeamPrefs.Palette
    @ViewBuilder let avatar: () -> Avatar

    init(name: String, look: AvatarShapes.Look?, palette: TeamPrefs.Palette) where Avatar == BotAvatar {
        self.name = name
        self.palette = palette
        self.avatar = { BotAvatar(look: look, size: 24) }
    }

    init(name: String, palette: TeamPrefs.Palette, @ViewBuilder avatar: @escaping () -> Avatar) {
        self.name = name
        self.palette = palette
        self.avatar = avatar
    }

    var body: some View {
        HStack(spacing: Metrics.spaceSM) {
            avatar()
            Text(name)
                .font(TypeScale.listName.weight(.medium))
                .foregroundStyle(Surface.ink(palette))
                .lineLimit(1)
        }
        .padding(.vertical, 7.5)
        .padding(.leading, 7.5)
        .padding(.trailing, 13.5)
        .background(
            Capsule()
                .fill(Surface.canvas(palette).opacity(0.86))
                .shadow(color: .black.opacity(0.10), radius: 12, y: 4)
        )
        .overlay(Capsule().strokeBorder(Surface.hairline(palette), lineWidth: 1))
        .contentShape(Capsule())
    }
}

/// 聊天记录的一行（macos-transcript-eager-layout）：时间分隔行，或条目——消息带其下的时间。
/// 私聊、群聊与 DSH Agent 聊天共用，保证三处记录的观感一致。
struct ChatTranscriptRow: View {
    let row: ChatTranscript.Row
    let model: AppSessionModel
    /// 布局与动效偏好由父视图 decode 一次下发（macos-design-tokens）。
    var flat = false
    var quiet = false
    let palette: TeamPrefs.Palette
    /// 「阅读全文」（整份文件消息）；不提供则不显示该入口。
    var onReadFull: ((String) -> Void)? = nil

    var body: some View {
        switch row.kind {
        case .separator(let text):
            TimeSeparatorView(text: text, palette: palette)
        case .item(let item):
            if case .message(let message) = item {
                MessageRowView(
                    message: message,
                    clock: row.clock,
                    speakerLook: message.speakerBotId.flatMap { model.snapshot.team?.looks[$0] },
                    flat: flat,
                    palette: palette,
                    onReadFull: message.wholeFileJson != nil ? { onReadFull?(message.wholeFileJson ?? "") } : nil
                )
            } else {
                ChatItemView(item: item, model: model, flat: flat, quiet: quiet, palette: palette)
            }
        }
    }
}

/// 时间分隔行（网页端 .bt-time-sep）：居中、12 点、弱化墨色。
struct TimeSeparatorView: View {
    let text: String
    let palette: TeamPrefs.Palette

    var body: some View {
        Text(text)
            .font(TypeScale.caption)
            .foregroundStyle(Surface.inkSecondary(palette))
            .frame(maxWidth: .infinity)
            .frame(height: 28)
            .padding(.top, 2)
            .padding(.bottom, Metrics.spaceSM)
            .accessibilityAddTraits(.isHeader)
    }
}

/// 一条消息：气泡与其下的时间（网页端消息栈：Bot 靠左、用户贴右，时间 11 点弱化）。
struct MessageRowView: View {
    let message: ChatRender.Item.MessageData
    /// 气泡下方的时间文案；nil 不显示。
    var clock: String? = nil
    /// 群消息说话人的外观；nil 时按说话人 Bot id 与颜色取默认。
    var speakerLook: AvatarShapes.Look? = nil
    var flat = false
    let palette: TeamPrefs.Palette
    var onReadFull: (() -> Void)? = nil

    var body: some View {
        VStack(alignment: message.fromUser ? .trailing : .leading, spacing: 2) {
            if !message.fromUser, let name = message.speakerName {
                // 群消息说话人：形象头像 + 名称（macos-avatar-marks）。
                HStack(spacing: 6) {
                    BotAvatar(
                        look: speakerLook ?? AvatarShapes.lookOf(botId: message.speakerBotId, avatar: nil, color: message.speakerColor),
                        size: 20
                    )
                    Text(name)
                        .font(TypeScale.caption.weight(.medium))
                        .foregroundStyle(Surface.inkSecondary(palette))
                }
                .padding(.bottom, 2)
            }
            BubbleView(markdown: message.markdown, fromUser: message.fromUser, flat: flat, palette: palette, onReadFull: onReadFull)
            if let clock {
                Text(clock)
                    .font(TypeScale.micro)
                    .foregroundStyle(Surface.inkTertiary(palette))
            }
        }
        .frame(maxWidth: .infinity, alignment: message.fromUser ? .trailing : .leading)
    }
}

/// 单条聊天条目（非消息条目：工具卡、图片/文件、系统行、只读记录、btw）。
struct ChatItemView: View {
    let item: ChatRender.Item
    let model: AppSessionModel
    /// 布局与动效偏好由父视图 decode 一次下发（macos-design-tokens）。
    var flat: Bool = false
    var quiet: Bool = false
    var palette: TeamPrefs.Palette = TeamPrefs.palette(TeamPrefs.defaults, dark: false)

    var body: some View {
        switch item {
        case .message(let m):
            MessageRowView(
                message: m,
                speakerLook: m.speakerBotId.flatMap { model.snapshot.team?.looks[$0] },
                flat: flat,
                palette: palette,
                onReadFull: m.wholeFileJson != nil ? {
                    model.chat.readFullText(fileJson: m.wholeFileJson)
                } : nil
            )
        case .toolCard(let name, let summary):
            ToolCardView(name: name, summary: summary, quiet: quiet)
        case .image(let image):
            Button {
                model.chat.openAttachment(name: image.name ?? I18n.tr("图片.png", "Image.png"), attachmentRefJson: image.attachmentRefJson, presentedFile: nil, isImage: true)
            } label: {
                FileLikeEntryView(systemImage: "photo", name: image.name ?? image.ref ?? I18n.tr("图片", "Image"), subtitle: image.attachmentRefJson != nil ? I18n.tr("点击查看", "Click to view") : I18n.tr("图片条目", "Image item"))
            }
            .buttonStyle(.plain)
            .disabled(image.attachmentRefJson == nil)
            .contextMenu {
                Button(I18n.tr("打开", "Open")) {
                    model.chat.openAttachment(name: image.name ?? I18n.tr("图片.png", "Image.png"), attachmentRefJson: image.attachmentRefJson, presentedFile: nil, isImage: true)
                }
                Button(I18n.tr("复制文件名", "Copy File Name")) {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(image.name ?? image.ref ?? "", forType: .string)
                }
            }
        case .systemLine(let text):
            // 系统事件行（网页端 .bt-event）：居中、12 点、弱化墨色。
            if let text {
                Text(text)
                    .font(TypeScale.caption)
                    .foregroundStyle(Surface.inkSecondary(palette))
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
            }
        case .fileAttachment(let name, let refJson):
            Button {
                model.chat.openAttachment(name: name ?? I18n.tr("文件", "File"), attachmentRefJson: refJson, presentedFile: nil, isImage: false)
            } label: {
                FileLikeEntryView(systemImage: "doc", name: name ?? I18n.tr("文件", "File"), subtitle: I18n.tr("点击预览 / 保存", "Preview / Save"))
            }
            .buttonStyle(.plain)
            .contextMenu {
                Button(I18n.tr("打开", "Open")) {
                    model.chat.openAttachment(name: name ?? I18n.tr("文件", "File"), attachmentRefJson: refJson, presentedFile: nil, isImage: false)
                }
                Button(I18n.tr("复制文件名", "Copy File Name")) {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(name ?? "", forType: .string)
                }
            }
        case .presentedFile(let name, let sessionId, let seq, let index):
            Button {
                model.chat.openPresented(name: name ?? I18n.tr("文件", "File"), sessionId: sessionId, seq: seq, index: index)
            } label: {
                FileLikeEntryView(systemImage: "doc", name: name ?? I18n.tr("文件", "File"), subtitle: I18n.tr("点击取回 / 打开", "Fetch / Open"))
            }
            .buttonStyle(.plain)
            .contextMenu {
                Button(I18n.tr("打开", "Open")) {
                    model.chat.openPresented(name: name ?? I18n.tr("文件", "File"), sessionId: sessionId, seq: seq, index: index)
                }
                Button(I18n.tr("复制文件名", "Copy File Name")) {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(name ?? "", forType: .string)
                }
            }
        case .interactiveCard(let card):
            // 0.3.10 待处理项在停靠区作答；聊天流里的交互卡条目按只读记录呈现
            //（kind=answer 是用户已给出的回复记录）。
            if case .readOnly(let title, let body) = Cards.asReadOnly(card) {
                ReadOnlyRecordView(title: title, text: body)
            }
        case .btw(let id, let text, let from):
            BtwRowView(id: id, text: text, from: from) { cardId, done in
                model.dock.answer(
                    itemId: "btw:\(cardId)",
                    endpoint: "btw-delete",
                    payloadJson: PendingDock.Requests.btwDelete(sessionId: model.chat.sessionId ?? "", cardId: cardId),
                    onDone: done
                )
            }
        }
    }
}

/// 消息气泡（macos-bot-chat-shell）：Markdown 自绘 + 右键菜单（复制整条/选择文字就地）+ textSelection。
/// 12 圆角、7×12 内边距，底色取团队主题（用户气泡用 user/userText，Bot 气泡用 bubble/text）；
/// flat（团队偏好 layout=平铺）：去气泡底色与圆角、收窄内边距。
struct BubbleView: View {
    let markdown: String
    let fromUser: Bool
    var flat: Bool = false
    let palette: TeamPrefs.Palette
    var onReadFull: (() -> Void)? = nil

    var body: some View {
        MarkdownView(markdown: markdown, lineSpacing: fromUser ? TypeScale.userLineSpacing : TypeScale.contentLineSpacing)
            .foregroundStyle(fromUser ? Surface.userInk(palette) : Surface.ink(palette))
            .padding(.vertical, flat ? Metrics.spaceXS : Metrics.bubblePaddingV)
            .padding(.horizontal, flat ? Metrics.spaceSM : Metrics.bubblePaddingH)
            .background(
                RoundedRectangle(cornerRadius: Metrics.radiusLG, style: .continuous)
                    .fill(fromUser ? Surface.userBubble(palette) : Surface.botBubble(palette))
                    .opacity(flat ? 0 : 1)
            )
            // 限宽约为内容列的 90%（网页端 --bt-msg-w）。frame(maxWidth:) 会尽量撑到上限而不是包住内容，
            // 所以对齐方向写在这个 frame 上：用户气泡贴右、Bot 靠左；时间标签随同一个框的边对齐。
            .frame(maxWidth: Metrics.chatColumnWidth * 0.9, alignment: fromUser ? .trailing : .leading)
            .textSelection(.enabled)
            .contextMenu {
                Button(I18n.tr("复制整条消息", "Copy Message")) {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(markdown, forType: .string)
                }
                if let onReadFull {
                    Button(I18n.tr("阅读全文", "Read Full Text"), action: onReadFull)
                }
            }
    }
}

/// Markdown 解析结果缓存（仅主线程）：同一内容只解析一次；条目数超限整体清空
///（流式期间每个增量都是新内容，设上限防止无界增长）。
@MainActor
enum MarkdownBlockCache {
    private static var blocks: [String: [MarkdownParse.MdBlock]] = [:]
    private static let limit = 300

    static func parse(_ markdown: String) -> [MarkdownParse.MdBlock] {
        if let hit = blocks[markdown] { return hit }
        let parsed = MarkdownParse.parseBlocks(markdown)
        if blocks.count >= limit {
            blocks.removeAll(keepingCapacity: true)
        }
        blocks[markdown] = parsed
        return parsed
    }
}

/// Markdown 自绘（MarkdownParse 块；macos-web-typography：正文 16 点、行距补足到 26 点行高）。
/// 按内容相等：内容不变时 SwiftUI 不重算正文——流式期间其余消息不重新解析与排版。
/// 标 nonisolated：只有纯数据的 body 以外的成员参与相等比较。
nonisolated struct MarkdownView: View, Equatable {
    let markdown: String
    var lineSpacing: CGFloat = TypeScale.contentLineSpacing

    static func == (lhs: MarkdownView, rhs: MarkdownView) -> Bool {
        lhs.markdown == rhs.markdown && lhs.lineSpacing == rhs.lineSpacing
    }

    @MainActor
    var body: some View {
        let blocks = MarkdownBlockCache.parse(markdown)
        VStack(alignment: .leading, spacing: Metrics.spaceXS + 2) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
                blockView(block)
            }
        }
        .font(TypeScale.content)
        .lineSpacing(lineSpacing)
    }

    @ViewBuilder
    private func blockView(_ block: MarkdownParse.MdBlock) -> some View {
        switch block {
        case .heading(let level, let parts):
            Text(inline(parts))
                .font(level <= 1 ? TypeScale.h1 : level == 2 ? TypeScale.h2 : level == 3 ? TypeScale.h3 : TypeScale.h4)
                .lineSpacing(4)
                .padding(.top, Metrics.spaceXS)
        case .paragraph(let parts):
            if !inline(parts).isEmpty {
                Text(inlineText(parts)).textSelection(.enabled)
            }
        case .bullet(let parts):
            listItem(marker: "•", parts: parts)
        case .ordered(let index, let parts):
            listItem(marker: "\(index).", parts: parts)
        case .task(let checked, let parts):
            listItem(marker: checked ? "☑" : "☐", parts: parts)
        case .code(let code):
            CodeBlockView(code: code)
        case .table(let header, let rows):
            TableBlockView(header: header, rows: rows)
        case .image(let alt, _):
            Text(alt).font(TypeScale.caption).foregroundStyle(.secondary)
        }
    }

    private func listItem(marker: String, parts: [MarkdownParse.InlinePart]) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(marker)
                .foregroundStyle(.secondary)
                .frame(minWidth: 18, alignment: .leading)
            Text(inlineText(parts)).textSelection(.enabled)
        }
    }

    private func inline(_ parts: [MarkdownParse.InlinePart]) -> String {
        MarkdownParse.plain(parts)
    }

    /// 行内富文本（链接经 openURL 环境分流：http(s) 走系统，其余路径链接交 App 打开）。
    private func inlineText(_ parts: [MarkdownParse.InlinePart]) -> AttributedString {
        var out = AttributedString()
        for part in parts {
            switch part.kind {
            case .plain:
                out += AttributedString(part.text)
            case .bold:
                var s = AttributedString(part.text)
                s.inlinePresentationIntent = .stronglyEmphasized
                out += s
            case .italic:
                var s = AttributedString(part.text)
                s.inlinePresentationIntent = .emphasized
                out += s
            case .code:
                var s = AttributedString(part.text)
                s.font = TypeScale.inlineCode
                out += s
            case .link:
                var s = AttributedString(part.text.isEmpty ? (part.url ?? "") : part.text)
                if let url = part.url, let target = URL(string: url) {
                    s.link = target
                }
                out += s
            }
        }
        return out
    }
}

/// 代码块：等宽（不小于 12 点）+ 悬停显示的复制按钮（macos-chat-composer）。
struct CodeBlockView: View {
    let code: String
    @State private var hovering = false

    var body: some View {
        VStack(alignment: .trailing, spacing: 2) {
            Button {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(code, forType: .string)
            } label: {
                Label(I18n.tr("复制", "Copy"), systemImage: "doc.on.doc")
                    .font(TypeScale.caption)
            }
            .buttonStyle(.borderless)
            .padding(.trailing, 6)
            .opacity(hovering ? 1 : 0)
            ScrollView(.horizontal) {
                Text(code)
                    .font(TypeScale.code)
                    .lineSpacing(3)
                    .textSelection(.enabled)
            }
        }
        .padding(Metrics.spaceSM)
        .background(RoundedRectangle(cornerRadius: Metrics.radiusMD).fill(Color.primary.opacity(0.08)))
        .onHover { hovering = $0 }
    }
}

/// 表格（14 点）：横向滚动。
struct TableBlockView: View {
    let header: [[MarkdownParse.InlinePart]]
    let rows: [[[MarkdownParse.InlinePart]]]

    var body: some View {
        ScrollView(.horizontal) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 12) {
                    ForEach(Array(header.enumerated()), id: \.offset) { _, cell in
                        Text(MarkdownParse.plain(cell))
                            .font(TypeScale.tableHead)
                            .lineSpacing(2)
                            .frame(minWidth: 60, alignment: .leading)
                    }
                }
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                    HStack(spacing: 12) {
                        ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                            Text(MarkdownParse.plain(cell))
                                .font(TypeScale.table)
                                .lineSpacing(2)
                                .frame(minWidth: 60, alignment: .leading)
                        }
                    }
                }
            }
        }
    }
}

/// 工具调用折叠卡。quiet（团队偏好 motion=安静，macos-design-tokens）：展开即时完成不播动画。
struct ToolCardView: View {
    let name: String?
    let summary: String?
    var quiet: Bool = false
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button {
                if quiet {
                    expanded.toggle()
                } else {
                    withAnimation { expanded.toggle() }
                }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: expanded ? "chevron.down" : "chevron.right")
                        .font(TypeScale.caption)
                    Text(I18n.tr("工具\(name.map { " · \($0)" } ?? "")", "Tool\(name.map { " · \($0)" } ?? "")"))
                        .font(TypeScale.captionStrong)
                    if let summary, !expanded {
                        Text(summary)
                            .font(TypeScale.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
            }
            .buttonStyle(.borderless)
            if expanded, let summary {
                Text(summary)
                    .font(TypeScale.code)
                    .lineSpacing(3)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
            }
        }
        .cardBackground(padding: Metrics.spaceSM, fill: Color.secondary.opacity(0.08))
        .contextMenu {
            Button(I18n.tr("复制摘要", "Copy Summary")) {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(summary ?? name ?? "", forType: .string)
            }
        }
    }
}

/// 图片/文件条目（内容打开由附件里程碑承接）。
struct FileLikeEntryView: View {
    let systemImage: String
    let name: String
    let subtitle: String

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: systemImage)
                .foregroundStyle(.tint)
            VStack(alignment: .leading, spacing: 1) {
                Text(name).font(TypeScale.listName.weight(.medium)).lineLimit(1)
                Text(subtitle).font(TypeScale.caption).foregroundStyle(.secondary)
            }
            Spacer()
        }
        .cardBackground(padding: Metrics.spaceSM, fill: Color.secondary.opacity(0.08))
    }
}

/// 发送箱行：发送中/已发送等待确认/未发送（重试一次与删除）。
/// flat（macos-chat-composer）：与 BubbleView 平铺偏好一致——待发送行去气泡底色收窄内边距，
/// 保证平铺模式下确认替换前后观感一致。
struct OutboxRowView: View {
    let row: Outbox.Entry
    var flat: Bool = false
    let palette: TeamPrefs.Palette
    var onRetry: ((Int64) -> Void)? = nil
    var onDelete: ((Int64) -> Void)? = nil

    /// 私聊便捷构造（沿用 chat 模型）。
    init(row: Outbox.Entry, flat: Bool = false, palette: TeamPrefs.Palette, chat: BotChatModel) {
        self.row = row
        self.flat = flat
        self.palette = palette
        self.onRetry = { chat.retryOutbox($0) }
        self.onDelete = { chat.deleteOutbox($0) }
    }

    init(row: Outbox.Entry, flat: Bool = false, palette: TeamPrefs.Palette, onRetry: @escaping (Int64) -> Void, onDelete: @escaping (Int64) -> Void) {
        self.row = row
        self.flat = flat
        self.palette = palette
        self.onRetry = onRetry
        self.onDelete = onDelete
    }

    var body: some View {
        // 发送箱行（macos-chat-composer）：气泡本体与确认后的用户气泡同样式同位置，
        // 状态标识放气泡之外——确认替换时气泡不位移不跳高，只移除状态行。
        VStack(alignment: .trailing, spacing: 2) {
            Text(row.display)
                .font(TypeScale.content)
                .lineSpacing(TypeScale.userLineSpacing)
                .foregroundStyle(Surface.userInk(palette))
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
                .padding(.horizontal, flat ? Metrics.spaceSM : Metrics.bubblePaddingH)
                .padding(.vertical, flat ? Metrics.spaceXS : Metrics.bubblePaddingV)
                .background(
                    RoundedRectangle(cornerRadius: Metrics.radiusLG, style: .continuous)
                        .fill(Surface.userBubble(palette))
                        .opacity(flat ? 0 : 1)
                )
                .frame(maxWidth: Metrics.chatColumnWidth * 0.9, alignment: .trailing)
            HStack(spacing: 8) {
                switch row.state {
                case .sending:
                    ProgressView()
                        .controlSize(.small)
                    Text(I18n.tr("发送中", "Sending"))
                        .foregroundStyle(.secondary)
                case .sent:
                    Text(I18n.tr("已发送，等待确认", "Sent, awaiting confirmation"))
                        .foregroundStyle(.secondary)
                    Button(I18n.tr("删除", "Delete")) { onDelete?(row.id) }
                        .controlSize(.small)
                case .failed:
                    Button(I18n.tr("重试", "Retry")) { onRetry?(row.id) }
                        .controlSize(.small)
                        .buttonStyle(.link)
                    Text(I18n.tr("未发送", "Not sent"))
                        .foregroundStyle(.red)
                    Button(I18n.tr("删除", "Delete")) { onDelete?(row.id) }
                        .controlSize(.small)
                }
            }
            .font(TypeScale.micro)
            .frame(maxWidth: Metrics.chatColumnWidth * 0.9, alignment: .trailing)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .contextMenu {
            switch row.state {
            case .failed:
                Button(I18n.tr("重试", "Retry")) { onRetry?(row.id) }
            default:
                EmptyView()
            }
            Button(I18n.tr("删除", "Delete")) { onDelete?(row.id) }
        }
    }
}

/// 统计/记录弹层。
struct StatsSheet: View {
    let title: String
    let text: String
    let onDismiss: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(title).font(.headline)
                Spacer()
                Button(I18n.tr("关闭", "Close"), action: onDismiss)
            }
            ScrollView {
                Text(text)
                    .font(TypeScale.windowBody.monospaced())
                    .lineSpacing(3)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(16)
        .frame(width: 520, height: 360)
    }
}

/// 已作答记录卡（macos-cards-dock）：只读标题与正文（作答已在停靠区完成，或历史记录）。
struct ReadOnlyRecordView: View {
    let title: String?
    let text: String

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            if let title {
                Text(title).font(TypeScale.listName.weight(.medium))
            }
            Text(text)
                .font(TypeScale.secondary)
                .foregroundStyle(.secondary)
                .textSelection(.enabled)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardBackground(padding: Metrics.spaceSM, fill: Color.secondary.opacity(0.08))
    }
}

/// btw 插话卡（macos-cards-dock）：显示插话文本与来源，带 id 时可删除（btw-delete，成功后本地隐藏）。
struct BtwRowView: View {
    let id: String?
    let text: String
    let from: String?
    var delete: ((String, @escaping @MainActor (Bool) -> Void) -> Void)? = nil

    @State private var deleted = false

    var body: some View {
        if deleted {
            EmptyView()
        } else {
            HStack(alignment: .top, spacing: 6) {
                Image(systemName: "bubble.left")
                    .foregroundStyle(.secondary)
                VStack(alignment: .leading, spacing: 1) {
                    if let from {
                        Text(from).font(TypeScale.caption).foregroundStyle(.secondary)
                    }
                    Text(text).font(TypeScale.secondary).textSelection(.enabled)
                }
                Spacer()
                if let id, let delete {
                    Button {
                        delete(id) { ok in
                            if ok { deleted = true }
                        }
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(.secondary)
                    }
                    .font(TypeScale.caption)
                    .accessibilityLabel(I18n.tr("移除", "Remove"))
                    .buttonStyle(.borderless)
                    .help(I18n.tr("删除插话", "Delete note"))
                }
            }
            .padding(8)
            .background(RoundedRectangle(cornerRadius: Metrics.radiusMD).fill(Color.secondary.opacity(0.06)))
        }
    }
}

/// 附件查看 sheet：预览（图片直接显示 / 文件交系统打开）+ 保存面板。
struct AttachmentSheet: View {
    let opened: BotChatModel.OpenedAttachment
    let chat: BotChatModel
    @State private var image: NSImage?

    var body: some View {
        VStack(spacing: 10) {
            HStack {
                Text(opened.name).font(.headline)
                Spacer()
                Button(I18n.tr("保存…", "Save…")) { save() }
                    .keyboardShortcut(.defaultAction)
                Button(I18n.tr("打开", "Open")) { NSWorkspace.shared.open(opened.url) }
                Button(I18n.tr("关闭", "Close")) { chat.dismissAttachment() }
                    .keyboardShortcut(.cancelAction)
            }
            if let image {
                ScrollView([.horizontal, .vertical]) {
                    Image(nsImage: image).resizable().aspectRatio(contentMode: .fit)
                }
            } else {
                Text(I18n.tr("文件已取回到本地，可预览或保存。", "The file has been fetched locally; preview or save it."))
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .padding(14)
        .frame(width: 560, height: 420)
        .onAppear {
            if opened.isImage {
                image = NSImage(contentsOf: opened.url)
            }
        }
    }

    private func save() {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = opened.name
        if panel.runModal() == .OK, let url = panel.url {
            chat.saveOpenedAttachment(to: url)
        }
    }
}

/// 阅读全文 sheet：可选择文字的全文显示。
struct FullTextSheet: View {
    let text: String
    let onClose: () -> Void

    var body: some View {
        VStack(spacing: 10) {
            HStack {
                Text(I18n.tr("阅读全文", "Read Full Text")).font(.headline)
                Spacer()
                Button(I18n.tr("复制全文", "Copy Full Text")) {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(text, forType: .string)
                }
                .keyboardShortcut(.defaultAction)
                Button(I18n.tr("关闭", "Close"), action: onClose)
                    .keyboardShortcut(.cancelAction)
            }
            ScrollView {
                Text(text)
                    .font(TypeScale.content)
                    .lineSpacing(TypeScale.contentLineSpacing)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(14)
        .frame(width: 600, height: 520)
    }
}

/// 阅读全文 sheet 的可识别载荷。
struct ChatFullTextShown: Identifiable {
    let id = UUID()
    let text: String
}
