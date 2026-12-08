import DshCore
import SwiftUI

/// DSH Agent 聊天视图（macos-agents）：头部（名称/会话操作菜单/停止）、只读消息列表
///（复用 ChatRender 渲染与 Outbox 行）、发送箱行、输入框（Enter 发送）。
/// 会话操作（归档/移除）用行内二次确认条。
struct AgentChatView: View {
    @Bindable var model: AppSessionModel
    let agentId: String

    private var agent: AgentChatModel { model.agentChat }
    private var info: DshAgents.Agent? { DshAgents.agentOf(model.snapshot.stateRaw, agentId) }

    @State private var draft = ""
    @State private var renaming = false
    @State private var renameText = ""
    @State private var renameProblem: String?
    @State private var confirmingArchive = false
    @State private var confirmingRemove = false
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider()
            if let notice = agent.notice {
                ManageNoticeLine(text: notice) { agent.dismissNotice() }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 4)
            }
            messageList
            composer
        }
        .onAppear { agent.open(agentId: agentId) }
        .onChange(of: agentId) { _, new in agent.open(agentId: new) }
    }

    private var header: some View {
        HStack(spacing: 8) {
            Image(systemName: "person.crop.circle")
                .foregroundStyle(Color.accentColor)
            Text(info?.name ?? "DSH Agent")
                .font(TypeScale.listName.weight(.semibold))
            if agent.running {
                Text(I18n.tr("工作中", "Working"))
                    .font(TypeScale.caption)
                    .foregroundStyle(Color.accentColor)
                Button(I18n.tr("停止", "Stop")) { agent.stop() }
            }
            Spacer()
            if confirmingArchive || confirmingRemove {
                // 确认条期间收起菜单入口（行内确认在头部下方渲染）
            } else {
                Menu(I18n.tr("会话", "Session")) {
                    Button(I18n.tr("新会话", "New session")) { agent.newSession() }
                    Button(I18n.tr("重命名…", "Rename…")) {
                        renameText = ""
                        renameProblem = nil
                        renaming = true
                    }
                    Divider()
                    Button(I18n.tr("归档当前会话…", "Archive this session…")) { confirmingArchive = true }
                    Divider()
                    Button(I18n.tr("移除 DSH Agent…", "Remove the DSH Agent…"), role: .destructive) { confirmingRemove = true }
                }
                .fixedSize()
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .overlay(
            VStack(spacing: 4) {
                if confirmingArchive {
                    ManageInlineConfirm(
                        title: I18n.tr("归档当前会话？", "Archive this session?"),
                        text: I18n.tr("归档后显示上一个会话。", "The previous session will be shown next."),
                        confirmLabel: I18n.tr("归档", "Archive"),
                        onConfirm: {
                            confirmingArchive = false
                            agent.archiveSession()
                        },
                        onCancel: { confirmingArchive = false }
                    )
                    .padding(.horizontal, 12)
                }
                if confirmingRemove {
                    ManageInlineConfirm(
                        title: I18n.tr("移除 DSH Agent？", "Remove the DSH Agent?"),
                        text: I18n.tr("会话与记录一并移除，不能恢复。", "Its sessions go too; this cannot be undone."),
                        confirmLabel: I18n.tr("移除", "Remove"),
                        onConfirm: {
                            confirmingRemove = false
                            agent.removeAgent { model.selectAgent(nil) }
                        },
                        onCancel: { confirmingRemove = false }
                    )
                    .padding(.horizontal, 12)
                }
                if renaming {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(I18n.tr("重命名会话", "Rename the session")).font(TypeScale.listName.weight(.medium))
                            Spacer()
                        }
                        TextField(I18n.tr("会话标题", "Session title"), text: $renameText)
                            .textFieldStyle(.roundedBorder)
                            .frame(maxWidth: 260)
                            .onChange(of: renameText) { _, new in
                                renameProblem = DshAgents.titleProblem(new)
                            }
                            .onSubmit(applyRename)
                        if let renameProblem {
                            Text(renameProblem).font(TypeScale.caption).foregroundStyle(.red)
                        }
                        HStack {
                            Spacer()
                            Button(I18n.tr("取消", "Cancel")) { renaming = false }.keyboardShortcut(.cancelAction)
                            Button(I18n.tr("保存", "Save")) { applyRename() }.keyboardShortcut(.defaultAction)
                                .disabled(renameProblem != nil)
                        }
                    }
                    .padding(8)
                    .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
                    .padding(.horizontal, 12)
                }
            }
            .padding(.vertical, 4),
            alignment: .bottom
        )
    }

    private func applyRename() {
        guard DshAgents.titleProblem(renameText) == nil else { return }
        agent.renameSession(renameText)
        renaming = false
    }

    /// 当前团队主题调色板（气泡与表面色由它派生）。
    private var palette: TeamPrefs.Palette {
        TeamPrefs.currentPalette(model.snapshot.stateRaw, dark: colorScheme == .dark)
    }

    /// Agent 没有形象外观字段：按 id 确定性取默认形象与颜色（与网页端同一套默认规则）。
    private var agentLook: AvatarShapes.Look? {
        guard let id = model.selectedAgent else { return nil }
        return AvatarShapes.lookOf(botId: id, avatar: nil, color: nil)
    }

    /// 消息记录（macos-transcript-eager-layout：共享 TranscriptView，非惰性布局）。
    private var messageList: some View {
        // 布局与动效偏好（macos-design-tokens）：父视图 decode 一次下发。
        let prefs = TeamPrefs.decode(model.snapshot.stateRaw) ?? TeamPrefs.defaults
        // 只渲染视口附近的一段（模型按滚动位置维护，至多 ChatTranscript.maxRenderedItems 条）。
        let window = agent.renderWindow.clipped(to: agent.items.count)
        let rows = ChatTranscript.rows(items: Array(agent.items[window]), baseIndex: window.lowerBound)
        return TranscriptView(
            rows: rows,
            loadingEmpty: agent.loading && agent.items.isEmpty,
            loadingText: I18n.tr("正在加载会话…", "Loading the session…"),
            canLoadEarlier: agent.canLoadEarlier,
            loadingEarlier: agent.loadingEarlier,
            atEarliest: agent.atEarliest,
            following: !agent.jump.away,
            followingQuery: { !agent.jump.away },
            contentVersion: agent.items.count &* 31 &+ agent.outboxRows.count,
            scrollToBottomToken: agent.scrollTargetBottom,
            jumpLabel: agent.jumpLabel,
            transcriptKey: "agent:\(agentId)",
            topInset: Metrics.chatCardInset,
            palette: palette,
            onLoadEarlier: { agent.loadEarlier() },
            onJump: { agent.jumpToLatest() },
            onDistanceBelow: { agent.onScrollDistance($0) },
            onVisibleTopChanged: { agent.setVisibleIndex($0) },
            rowContent: { row in
                ChatTranscriptRow(row: row, model: model, flat: prefs.flat, quiet: prefs.quiet, palette: palette) { fileJson in
                    model.chat.readFullText(fileJson: fileJson)
                }
            },
            tail: {
                ForEach(agent.outboxRows, id: \.id) { row in
                    OutboxRowView(
                        row: row,
                        flat: prefs.flat,
                        palette: palette,
                        onRetry: { id in agent.retryOutbox(id) },
                        onDelete: { id in agent.deleteOutbox(id) }
                    )
                    .padding(.bottom, Metrics.transcriptRowGap)
                }
            }
        )
        // 聊天名片：形象头像 + 名称（Agent 没有详情面板，只作标识）。
        .overlay(alignment: .top) {
            ChatCardLabel(name: info?.name ?? "DSH Agent", look: agentLook, palette: palette)
                .padding(.top, Metrics.spaceSM + 2)
        }
    }

    /// 输入卡（与私聊、群聊同一组件，macos-bot-chat-shell）：Enter 发送，空文本禁发。
    private var composer: some View {
        ComposerBar(
            palette: palette,
            sendTarget: "agent:\(agentId)",
            enabled: !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        ) {
            EmptyView()
        } accessory: {
            EmptyView()
        } editor: {
            ComposerTextEditor(
                enterToSend: model.snapshot.enterToSend,
                placeholder: I18n.tr("发消息给 \(info?.name ?? "DSH Agent")…", "Message \(info?.name ?? "DSH Agent")…"),
                plain: true,
                maxHeight: 120,
                onSend: { text in agent.send(text) ? "" : text },
                onTextChange: { draft = $0 },
                sendTarget: "agent:\(agentId)"
            )
        }
    }

}
