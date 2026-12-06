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
                .font(.headline)
            if agent.running {
                Text(I18n.tr("工作中", "Working"))
                    .font(.caption)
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
                            Text(I18n.tr("重命名会话", "Rename the session")).font(.callout.weight(.medium))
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
                            Text(renameProblem).font(.caption2).foregroundStyle(.red)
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

    private var messageList: some View {
        // 布局与动效偏好（macos-design-tokens）：父视图 decode 一次下发。
        let prefs = TeamPrefs.decode(model.snapshot.stateRaw) ?? TeamPrefs.defaults
        return ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                    if agent.loading && agent.items.isEmpty {
                        ProgressView(I18n.tr("正在加载会话…", "Loading the session…"))
                            .frame(maxWidth: .infinity)
                            .padding(.top, 32)
                    }
                    if agent.atEarliest && !agent.items.isEmpty && !agent.loadingEarlier {
                        Button(I18n.tr("加载更早", "Load earlier")) { agent.loadEarlier() }
                            .buttonStyle(.link)
                            .frame(maxWidth: .infinity)
                            .padding(.top, 4)
                    }
                    if agent.loadingEarlier {
                        ProgressView().frame(maxWidth: .infinity).padding(.vertical, 4)
                    }
                    if agent.atEarliest && !agent.items.isEmpty {
                        Text(I18n.tr("已到最早", "Beginning of the session"))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity)
                    }
                    ForEach(Array(agent.items.enumerated()), id: \.offset) { index, item in
                        ChatItemView(item: item, model: model, flat: prefs.flat, quiet: prefs.quiet)
                            .id("agent-item-\(index)")
                    }
                    ForEach(agent.outboxRows, id: \.id) { row in
                        OutboxRowView(row: row, flat: prefs.flat, onRetry: { id in agent.retryOutbox(id) }, onDelete: { id in agent.deleteOutbox(id) })
                    }
                    Color.clear.frame(height: 1).id("agent-bottom")
                }
                .padding(12)
            }
            .onChange(of: agent.items.count) { _, _ in
                if agent.skipNextAutoScroll {
                    agent.skipNextAutoScroll = false
                    return
                }
                proxy.scrollTo("agent-bottom", anchor: .bottom)
            }
        }
    }

    private var composer: some View {
        // 统一输入组件（macos-chat-composer）：多行滚动、占位符、遵守 enterToSend、空文本禁发。
        HStack(alignment: .bottom, spacing: 8) {
            ComposerTextEditor(
                enterToSend: model.snapshot.enterToSend,
                placeholder: I18n.tr("发消息给 DSH Agent…", "Message the DSH Agent…"),
                onSend: { text in agent.send(text) ? "" : text },
                onTextChange: { draft = $0 },
                sendTarget: "agent:\(agentId)"
            )
            .frame(minHeight: 40, maxHeight: 120)
            Button(I18n.tr("发送", "Send")) {
                NotificationCenter.default.post(name: .composerSendNow, object: "agent:\(agentId)")
            }
            .buttonStyle(.borderedProminent)
            .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .padding(12)
    }
}
