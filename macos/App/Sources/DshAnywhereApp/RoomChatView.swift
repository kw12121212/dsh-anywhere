import DshCore
import SwiftUI

/// 群聊内容区（macos-group-chat）：头部（群名、群公告、群目标条、运行成员与逐成员停止、
/// 停止全部、进度）、消息列表（成员名色、轮次事件系统行、[PASS] 不可见、分页与回到最新）、
/// 输入框上方群聊天条（群内后台任务条、电脑操作请求卡、成员失败修复卡）与群停靠区、
/// @ 成员补全与「引用一个聊天」文本标注输入框。复用私聊渲染组件（ChatItemView 族）。
struct RoomChatView: View {
    @Bindable var model: AppSessionModel
    let chrome: WindowChromeModel
    let entry: TeamHome.Entry

    @Environment(\.colorScheme) private var colorScheme

    init(model: AppSessionModel, chrome: WindowChromeModel, entry: TeamHome.Entry) {
        self.model = model
        self.chrome = chrome
        self.entry = entry
    }

    private var room: RoomChatModel { model.roomChat }

    /// 当前团队主题调色板（气泡与表面色由它派生）。
    private var palette: TeamPrefs.Palette {
        TeamPrefs.currentPalette(model.snapshot.stateRaw, dark: colorScheme == .dark)
    }

    /// 群成员的外观（名片里的头像堆叠用）。
    private var memberLooks: [AvatarShapes.Look] {
        room.members.compactMap { $0.botId.flatMap { model.snapshot.team?.looks[$0] } }
    }

    // MARK: - @ 补全状态

    @State private var mentionQueryText: String? = nil
    @State private var mentionIndex = 0
    @State private var insertHandles: ComposerInsertHandles?
    @State private var draft = ""

    private var memberNames: [String] {
        room.members.compactMap(\.name)
    }

    /// 当前 @ 词匹配的成员名（裸 @ 返回全量名册；前缀匹配保持名册顺序）。
    private var mentionCandidates: [String] {
        guard let query = mentionQueryText, !query.isEmpty, query.hasPrefix("@") else { return [] }
        let prefix = String(query.dropFirst()).lowercased()
        return memberNames.filter { prefix.isEmpty || $0.lowercased().hasPrefix(prefix) }
    }

    var body: some View {
        VStack(spacing: 0) {
            if roomHasHeaderContent {
                contentHeader
            }
            GeometryReader { geo in
                VStack(spacing: 0) {
                    messageList
                    roomBars
                    CardsDockView(model: model, entry: entry, availableHeight: geo.size.height, roomMode: true)
                    if let notice = room.notice ?? model.chat.notice {
                        noticeBar(notice)
                    }
                    if let progress = room.progressText {
                        noticeBar(progress)
                    }
                    composer
                }
            }
        }
        // 系统工具栏（macos-toolbar-shell）：群名入窗口标题，停止全部/进度图标化；
        // 公告/目标条/运行成员条保留内容区（内容型信息）。
        .navigationTitle(entry.name)
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                if !room.workingMembers.isEmpty {
                    Button {
                        room.stopAll()
                    } label: {
                        Label(I18n.tr("停止全部", "Stop all"), systemImage: "stop.circle.fill")
                    }
                    .help(I18n.tr("停止全部运行中的成员", "Stop all working members"))
                }
                Button {
                    room.showProgress()
                } label: {
                    Label(I18n.tr("进度", "Progress"), systemImage: "gauge.medium")
                }
                .help(I18n.tr("查看群进度", "Show group progress"))
            }
        }
    }

    // MARK: - 内容头（公告 / 目标条 / 运行成员）

    /// 内容头是否有可显示项（评审修复：全空时不渲染，避免恒定空白带）。
    private var roomHasHeaderContent: Bool {
        room.announcement != nil || room.goal != nil
            || !room.workingMembers.isEmpty || room.streamingHint != nil
    }

    private var contentHeader: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let announcement = room.announcement {
                Text(I18n.tr("公告：\(announcement)", "Announcement: \(announcement)"))
                    .font(TypeScale.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
            if let goal = room.goal {
                GoalBarView(goal: goal) { action in
                    room.goalControl(action)
                } onDraft: { text in
                    room.goalDraft(text)
                }
            }
            ForEach(room.workingMembers, id: \.speaker.botId) { member in
                HStack(spacing: 6) {
                    // 成员形象头像（macos-avatar-marks）：外观取团队外观表，取不到按说话人信息回退。
                    BotAvatar(look: speakerLook(member.speaker), size: 18)
                    Text(member.speaker.name ?? "?")
                        .font(TypeScale.listName.weight(.medium))
                    Text(member.phrase)
                        .font(TypeScale.secondary)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    Spacer()
                    Button(I18n.tr("停止", "Stop")) {
                        if let botId = member.speaker.botId {
                            room.stopMember(botId: botId)
                        }
                    }
                    .buttonStyle(.link)
                    .font(TypeScale.caption)
                }
            }
            if let hint = room.streamingHint {
                Text(hint)
                    .font(TypeScale.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
    }

    // MARK: - 消息记录（macos-transcript-eager-layout：共享 TranscriptView，非惰性布局）

    private var messageList: some View {
        // 布局与动效偏好（macos-design-tokens）：父视图 decode 一次下发。
        let prefs = TeamPrefs.decode(model.snapshot.stateRaw) ?? TeamPrefs.defaults
        // 只渲染视口附近的一段（模型按滚动位置维护，至多 ChatTranscript.maxRenderedItems 条）。
        let window = room.renderWindow.clipped(to: room.items.count)
        let rows = ChatTranscript.rows(items: Array(room.items[window]), baseIndex: window.lowerBound)
        return TranscriptView(
            rows: rows,
            loadingEmpty: room.loading && room.items.isEmpty,
            loadingText: I18n.tr("载入历史…", "Loading history…"),
            canLoadEarlier: room.earlierCursor != nil,
            loadingEarlier: room.loadingEarlier,
            atEarliest: room.atEarliest,
            following: !room.jump.away,
            followingQuery: { !room.jump.away },
            contentVersion: room.items.count &* 31 &+ room.outboxRows.count,
            scrollToBottomToken: room.scrollTargetBottom,
            jumpLabel: room.jumpLabel,
            transcriptKey: "room:\(entry.id)",
            topInset: Metrics.chatCardInset,
            palette: palette,
            onLoadEarlier: { room.loadEarlier() },
            onJump: { room.jumpToLatest() },
            onDistanceBelow: { room.onScrollDistance($0) },
            onVisibleTopChanged: { room.setVisibleIndex($0) },
            rowContent: { row in
                ChatTranscriptRow(row: row, model: model, flat: prefs.flat, quiet: prefs.quiet, palette: palette)
            },
            tail: {
                ForEach(room.outboxRows, id: \.id) { row in
                    OutboxRowView(
                        row: row,
                        flat: prefs.flat,
                        palette: palette,
                        onRetry: { room.retryOutbox($0) },
                        onDelete: { room.deleteOutbox($0) }
                    )
                    .padding(.bottom, Metrics.transcriptRowGap)
                }
            }
        )
        // 群聊名片：成员头像堆叠 + 群名，点按打开群设置面板。
        .overlay(alignment: .top) {
            Button {
                chrome.inspectorVisible = true
            } label: {
                ChatCardLabel(name: entry.name, palette: palette) {
                    RoomAvatar(
                        looks: memberLooks,
                        overflow: max(room.members.count - memberLooks.count, 0),
                        size: 24
                    )
                }
            }
            .buttonStyle(.plain)
            .help(I18n.tr("群设置", "Group settings"))
            .padding(.top, Metrics.spaceSM + 2)
        }
    }

    /// 说话人外观：团队外观表优先，其次按 Bot id 与消息携带的颜色取默认。
    private func speakerLook(_ speaker: RoomChat.Speaker) -> AvatarShapes.Look? {
        if let id = speaker.botId, let look = model.snapshot.team?.looks[id] { return look }
        return AvatarShapes.lookOf(botId: speaker.botId, avatar: nil, color: speaker.color)
    }

    // MARK: - 群聊天条（群内任务条 / 电脑操作请求 / 成员失败修复卡）

    @ViewBuilder
    private var roomBars: some View {
        let state = model.snapshot.stateRaw
        let roomTasks = ChatBars.roomTasks(state, roomId: entry.id)
        if !roomTasks.isEmpty {
            RoomTaskBarView(rows: roomTasks, actions: model.barActions) { botId in
                room.stopMember(botId: botId)
            } nameOf: { botId in
                room.members.first { $0.botId == botId }?.name
            }
        }
        let asks = ChatBars.computerAsks(state, roomId: entry.id)
        if !asks.isEmpty {
            let idToName: (String) -> String? = { botId in
                room.members.first { $0.botId == botId }?.name
            }
            ComputerAskCardsView(asks: asks, actions: model.barActions, whoOf: idToName)
                .padding(.vertical, 4)
        }
        // 成员失败修复卡（resume 重试；服务商页未上线指引网页端）。
        ForEach(room.members, id: \.botId) { member in
            if let botId = member.botId, let repair = ChatBars.repair(state, botId) {
                RepairCardView(repair: repair, actions: model.barActions, botId: botId)
                    .padding(.vertical, 2)
            }
        }
    }

    // MARK: - 通知条

    private func noticeBar(_ text: String) -> some View {
        HStack {
            Text(text)
                .font(TypeScale.caption)
                .lineLimit(2)
            Spacer()
            Button(I18n.tr("关闭", "Close")) {
                room.dismissNotices()
                model.chat.dismissNotice()
            }
            .buttonStyle(.link)
            .font(TypeScale.caption)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 5)
        .background(Color.yellow.opacity(0.15))
    }

    // MARK: - 输入框（@ 补全 + 引用）

    private var composer: some View {
        VStack(spacing: Metrics.spaceXS) {
            if !mentionCandidates.isEmpty {
                MentionOverlayView(
                    candidates: mentionCandidates,
                    selected: min(mentionIndex, mentionCandidates.count - 1),
                    onPick: { name in
                        insertHandles?.insertMention(name)
                    }
                )
                .padding(.horizontal, Metrics.spaceMD)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            // 输入卡（与私聊同一组件，macos-bot-chat-shell）：左侧「引用一个聊天」，@ 补全。
            ComposerBar(
                palette: palette,
                sendTarget: "room:\(entry.id)",
                enabled: !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ) {
                EmptyView()
            } accessory: {
                referenceMenu
            } editor: {
                ComposerTextEditor(
                    enterToSend: model.snapshot.enterToSend,
                    placeholder: I18n.tr("给 \(entry.name) 发消息", "Message \(entry.name)…"),
                    plain: true,
                maxHeight: 120,
                    onSend: { text in
                        room.send(text)
                        return ""
                    },
                    onTextChange: { draft = $0 },
                    sendTarget: "room:\(entry.id)",
                    mentionQuery: { query in
                        mentionQueryText = query
                        mentionIndex = 0
                    },
                    mentionMove: { delta in
                        let count = mentionCandidates.count
                        guard count > 0 else { return }
                        mentionIndex = ((mentionIndex + delta) % count + count) % count
                    },
                    mentionPick: {
                        mentionCandidates.isEmpty ? nil : mentionCandidates[min(mentionIndex, mentionCandidates.count - 1)]
                    },
                    mentionClose: {
                        mentionQueryText = nil
                    },
                    mentionActive: {
                        !mentionCandidates.isEmpty
                    },
                    onHandlesReady: { handles in
                        insertHandles = handles
                    }
                )
            }
        }
    }

    /// 「引用一个聊天」（0.3.x 无结构化字段：以文本标注近似，插入「（引用了 X 的聊天）」）。
    private var referenceMenu: some View {
        Menu {
            ForEach(chatEntriesForReference, id: \.0) { id, name in
                Button(name) {
                    insertHandles?.insertAtCursor(I18n.tr("（引用了 \(name) 的聊天）", "(quoting \(name)'s chat)"))
                }
            }
        } label: {
            ComposerIconGlyph(systemImage: "quote.opening", palette: palette)
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .help(I18n.tr("引用一个聊天", "Quote a chat"))
    }

    /// 可引用的聊天（当前群除外的侧栏条目）。
    private var chatEntriesForReference: [(String, String)] {
        (model.snapshot.team?.sections.flatMap(\.entries) ?? [])
            .filter { $0.id != entry.id }
            .map { ($0.id, $0.name) }
    }
}

/// @ 名册浮层（键盘驱动选中，点击也可插入）。
private struct MentionOverlayView: View {
    let candidates: [String]
    let selected: Int
    let onPick: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(candidates.enumerated()), id: \.offset) { index, name in
                Button {
                    onPick(name)
                } label: {
                    HStack(spacing: 6) {
                        Text("@\(name)")
                            .foregroundStyle(.primary)
                        Spacer()
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .background(index == selected ? Color.accentColor.opacity(0.18) : Color.clear)
            }
        }
        .background(
            RoundedRectangle(cornerRadius: Metrics.radiusMD)
                .fill(Color(nsColor: .controlBackgroundColor))
                .shadow(radius: 3)
        )
        .overlay(
            RoundedRectangle(cornerRadius: Metrics.radiusMD)
                .stroke(Color.secondary.opacity(0.25))
        )
        .frame(maxWidth: 260)
    }
}

/// 群内后台任务条（每任务带归属成员名与逐任务停止 bot-stop-task）。
private struct RoomTaskBarView: View {
    let rows: [(task: ChatBars.Task, botId: String)]
    let actions: ChatBarActions
    let onStopMember: (String) -> Void
    let nameOf: (String) -> String?

    @State private var expanded = false

    var body: some View {
        VStack(spacing: 0) {
            Button {
                expanded.toggle()
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "checklist")
                        .foregroundStyle(.purple)
                    Text(I18n.tr("群内任务（\(rows.count)）", "Group tasks (\(rows.count))"))
                        .font(TypeScale.listName.weight(.medium))
                    Spacer()
                    Image(systemName: expanded ? "chevron.down" : "chevron.right")
                        .font(TypeScale.caption)
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if expanded {
                Divider()
                ScrollView {
                    VStack(spacing: 0) {
                        ForEach(rows, id: \.task.id) { row in
                            HStack(spacing: 8) {
                                VStack(alignment: .leading, spacing: 1) {
                                    HStack(spacing: 4) {
                                        Text(nameOf(row.botId) ?? row.botId)
                                            .font(TypeScale.caption)
                                            .foregroundStyle(.secondary)
                                        Text(row.task.title)
                                            .font(TypeScale.secondary)
                                            .lineLimit(1)
                                            .truncationMode(.middle)
                                    }
                                    Text(ChatBars.taskStatusLabel(row.task.status))
                                        .font(TypeScale.caption)
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                Button(I18n.tr("停止", "Stop")) {
                                    actions.act(
                                        key: "task:\(row.task.id)",
                                        endpoint: "bot-stop-task",
                                        payloadJson: "{\"botId\":\(JsonString.of(row.botId)),\"taskId\":\(JsonString.of(row.task.id))}"
                                    )
                                }
                                .disabled(actions.busy("task:\(row.task.id)"))
                            }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            Divider()
                        }
                    }
                }
                .frame(maxHeight: 180)
                .scrollBounceBehavior(.basedOnSize)
            }
            Divider()
        }
    }
}

/// 群目标条（group-goal-bar）：进行中才显示；点按展开目标操作
///（drafting→确认草稿 confirm；active→推进下一阶段 advance——与网页端/Android 一致）。
struct GoalBarView: View {
    let goal: ChatBars.Goal
    let onControl: (String) -> Void
    let onDraft: (String) -> Void

    @State private var expanded = false
    @State private var draftText = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button {
                expanded.toggle()
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "flag")
                        .foregroundStyle(.teal)
                    VStack(alignment: .leading, spacing: 1) {
                        HStack(spacing: 6) {
                            Text(goal.title.isEmpty ? I18n.tr("群目标", "Group goal") : goal.title)
                                .font(TypeScale.listName.weight(.medium))
                                .lineLimit(1)
                            Text(ChatBars.goalStatusLabel(goal.status))
                                .font(TypeScale.caption)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1)
                                .background(Color.teal.opacity(0.14), in: Capsule())
                                .foregroundStyle(.teal)
                        }
                        if !goal.stages.isEmpty {
                            Text(I18n.tr(
                                "第 \(goal.current + 1)/\(goal.stages.count) 阶段 · \(goal.current >= 0 ? goal.stages[goal.current].title : "")",
                                "Stage \(goal.current + 1)/\(goal.stages.count) · \(goal.current >= 0 ? goal.stages[goal.current].title : "")"
                            ))
                            .font(TypeScale.caption)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                        }
                    }
                    Spacer()
                    if !goal.stages.isEmpty {
                        ProgressView(value: Double(goal.passed), total: Double(goal.stages.count))
                            .frame(width: 90)
                    }
                    Image(systemName: expanded ? "chevron.down" : "chevron.right")
                        .font(TypeScale.caption)
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if expanded {
                Divider()
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(goal.stages.enumerated()), id: \.offset) { index, stage in
                        HStack(spacing: 6) {
                            Image(systemName: stage.status == "passed" ? "checkmark.circle.fill" : (index == goal.current ? "arrow.right.circle" : "circle"))
                                .foregroundStyle(stage.status == "passed" ? Color.green : Color.secondary)
                            Text(stage.title)
                                .font(TypeScale.caption)
                            Spacer()
                        }
                    }
                    HStack {
                        TextField(I18n.tr("目标草稿…", "Goal draft…"), text: $draftText)
                        Button(I18n.tr("提交草稿", "Submit draft")) {
                            let text = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
                            guard !text.isEmpty else { return }
                            onDraft(String(text.prefix(2000)))
                            draftText = ""
                        }
                        .buttonStyle(.link)
                        .font(TypeScale.caption)
                        if goal.status == "drafting" {
                            Button(I18n.tr("确认草稿", "Confirm draft")) { onControl("confirm") }
                                .buttonStyle(.link)
                                .font(TypeScale.caption)
                        } else if goal.status == "active" {
                            Button(I18n.tr("推进下一阶段", "Advance stage")) { onControl("advance") }
                                .buttonStyle(.link)
                                .font(TypeScale.caption)
                        }
                    }
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
            }
        }
        .background(Color.teal.opacity(0.06), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
    }
}
