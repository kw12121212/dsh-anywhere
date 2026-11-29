import DshCore
import Foundation
import Observation
import os

/// DSH Agent 聊天编排（macos-agents）：agent-chat 首页与更早分页（cursor 原样透传）、
/// 条目只读渲染（复用 ChatRender）、发送经发送箱（send {sessionId: 当前会话}）、
/// 工作中停止（stop-agent）；Agent 会话不走 feed message（tech dsh-agent-endpoints-0310），
/// 每次快照 stateRevision/liveKey 变化由 AppSessionModel 调用 `snapshotDidChange` 重读当前会话。
/// 会话操作：新会话（agent-session）、重命名（1–80 校验）、归档（切上一会话）、移除（回团队）。
@MainActor
@Observable
final class AgentChatModel {
    private static let diag = Logger(subsystem: "work.keepwriting.dshanywhere", category: "agents-diag")
    private(set) var agentId: String?
    private(set) var items: [ChatRender.Item] = []
    private(set) var loading = false
    private(set) var loadingEarlier = false
    private(set) var atEarliest = true
    private(set) var notice: String?
    private(set) var currentSession: String?
    /// 更早页前插后跳过一次自动滚底（读历史不打扰）。
    var skipNextAutoScroll = false
    private var earlierCursor: JsonValue?
    private let outbox = Outbox()
    private var sessionBox: AppSessionAgentBox?
    /// 快照变化重读的单飞；在途时置 pendingRerun，完成后补跑（避免连环 feed 刷新叠请求且不丢事件）。
    private var refreshTask: Task<Void, Never>?
    private var pendingRerun = false

    var outboxRows: [Outbox.Entry] {
        agentId.map { outbox.entries(agentKey($0)) } ?? []
    }

    func bind(_ session: AppSessionModel) {
        self.sessionBox = AppSessionAgentBox(session)
    }

    private func agentKey(_ id: String) -> String {
        let host = sessionBox?.model?.snapshot.cleanUrl.flatMap { URL(string: $0)?.host } ?? ""
        return "\(host):agent:\(id)"
    }

    private var state: JsonObject? { sessionBox?.model?.snapshot.stateRaw }
    private var agent: DshAgents.Agent? {
        agentId.flatMap { DshAgents.agentOf(state, $0) }
    }

    /// Agent 是否工作中（live work.agents）。
    var running: Bool {
        agentId.map { DshAgents.running(state, $0) } ?? false
    }

    /// 打开 Agent 聊天（agentId 变化重置并读首页）。
    func open(agentId: String) {
        guard self.agentId != agentId else { return }
        self.agentId = agentId
        items = []
        earlierCursor = nil
        atEarliest = true
        currentSession = nil
        notice = nil
        refreshTask?.cancel()
        refreshTask = nil
        pendingRerun = false
        refresh()
    }

    /// 关闭（Agent 被移除后）。
    func close() {
        agentId = nil
        items = []
        currentSession = nil
        earlierCursor = nil
        refreshTask?.cancel()
        refreshTask = nil
    }

    /// 读当前会话首页（合并本地行；会话切换时重置）。
    func refresh() {
        Self.diag.info("refresh agentId=\(String(describing: self.agentId), privacy: .public)")
        guard let session = sessionBox?.model, let agentId, let id = currentSessionTarget else {
            Self.diag.info("refresh guard failed")
            return
        }
        refreshTask?.cancel()
        refreshTask = Task { [weak self] in
            guard let self, !Task.isCancelled else { return }
            self.loading = items.isEmpty
            let result = await session.chatAction(endpoint: "agent-chat", payloadJson: DshAgents.Requests.chat(agentId: agentId))
            self.loading = false
            guard !Task.isCancelled, self.agentId == agentId, self.currentSessionTarget == id else { return }
            guard case .ok(let value) = result else {
                if self.items.isEmpty {
                    self.notice = I18n.tr("聊天加载失败", "Could not load the chat")
                }
                return
            }
            let page = DsbotModels.decodeChatPage(value)
            self.currentSession = page.sessionId
            self.applyPage(page, reset: true)
        }
    }

    /// 当前应读的会话（state 里的最新会话；读页期间以本地记录的目标为准）。
    private var currentSessionTarget: String? {
        currentSession ?? agent?.currentSession
    }

    /// 快照变化（stateRevision/liveKey 变化）重读当前会话——Agent 回复的呈现通道。
    /// Agent 已不在 state（别处移除）时回团队。
    func snapshotDidChange() {
        Self.diag.info("snapshotDidChange agentId=\(String(describing: self.agentId), privacy: .public) refreshTask=\(self.refreshTask == nil ? "nil" : "busy", privacy: .public)")
        guard let agentId else { return }
        guard let agent else {
            sessionBox?.model?.selectAgent(nil)
            return
        }
        // 会话被归档/新建：跟随 state 的最新会话
        if currentSession != nil, let latest = agent.currentSession, latest != currentSession, !agent.sessions.contains(currentSession!) {
            currentSession = latest
            items = []
            earlierCursor = nil
        }
        // 防抖：合并短时间内的连环快照变化
        if refreshTask == nil {
            refreshTask = Task { [weak self] in
                try? await Task.sleep(nanoseconds: 250_000_000)
                guard let self, !Task.isCancelled else { return }
                Self.diag.info("debounce fired -> refresh")
                self.refreshTask = nil
                self.refresh()
            }
        } else {
            Self.diag.info("debounce skipped (busy)")
            pendingRerun = true
        }
    }

    /// 更早分页（cursor 原样透传）。
    func loadEarlier() {
        guard !loadingEarlier, let session = sessionBox?.model, let agentId, let target = currentSessionTarget else { return }
        loadingEarlier = true
        Task { [weak self] in
            guard let self else { return }
            defer { self.loadingEarlier = false }
            let cursorJson = self.earlierCursor.map { Json.encode($0) }
            let result = await session.chatAction(endpoint: "agent-chat", payloadJson: DshAgents.Requests.chat(agentId: agentId, cursorJson: cursorJson))
            guard self.agentId == agentId, self.currentSessionTarget == target else { return }
            guard case .ok(let value) = result else {
                self.notice = I18n.tr("更早记录加载失败", "Could not load earlier messages")
                return
            }
            let page = DsbotModels.decodeChatPage(value)
            // agent-chat 总按最新会话翻页：其间别处新建了会话时这一页属于另一个会话，丢弃并整页重取
            if let pageSession = page.sessionId, pageSession != target {
                self.currentSession = nil
                self.items = []
                self.earlierCursor = nil
                self.refresh()
                return
            }
            self.skipNextAutoScroll = true
            self.applyPage(page, reset: false)
        }
    }

    private func applyPage(_ page: DsbotModels.ChatPage, reset: Bool) {
        var rendered: [ChatRender.Item] = []
        for raw in page.items {
            if let item = ChatRender.renderItem(raw) { rendered.append(item) }
            rendered.append(contentsOf: ChatRender.extras(raw))
        }
        if reset {
            // 保留本地（seq 为 nil）行
            let local = items.filter(isLocalItem)
            items = merge(rendered, local: local)
            earlierCursor = page.cursor
            atEarliest = page.cursor == nil
        } else {
            items = rendered + items
            earlierCursor = page.cursor
            atEarliest = page.cursor == nil
        }
        reconcileOutbox()
    }

    private func isLocalItem(_ item: ChatRender.Item) -> Bool {
        if case .message(let m) = item { return m.seq == nil }
        return false
    }

    private func merge(_ server: [ChatRender.Item], local: [ChatRender.Item]) -> [ChatRender.Item] {
        var out = server
        for item in local {
            let exists = out.contains { a in
                if case .message(let x) = a, case .message(let y) = item {
                    return x.fromUser == y.fromUser && x.markdown == y.markdown
                }
                return a == item
            }
            if !exists { out.append(item) }
        }
        return out
    }

    private func reconcileOutbox() {
        guard let agentId else { return }
        let rows = items.compactMap { item -> Outbox.UserRow? in
            if case .message(let m) = item, m.fromUser {
                return Outbox.UserRow(order: m.seq, text: m.markdown)
            }
            return nil
        }
        _ = outbox.reconcile(agentKey(agentId), userRows: rows)
    }

    // MARK: - 发送（send {sessionId: 当前会话}；无会话时提示先新建）

    func send(_ raw: String) -> Bool {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, let session = sessionBox?.model, let agentId else { return false }
        guard let sid = currentSessionTarget ?? agent?.currentSession else {
            notice = I18n.tr("没有进行中的会话，请先新建会话", "No session yet. Start a new one first")
            return false
        }
        let window = maxSeq()
        let entry = outbox.add(agentKey(agentId), text: text, display: text, window: window)
        Task { [weak self] in
            let ok = await session.sendChatMessage(sessionId: sid, text: text)
            guard let self else { return }
            _ = self.outbox.setState(entry.id, ok ? .sent : .failed)
            if !ok {
                self.notice = I18n.tr("发送失败，可在下方未发送行点按重试", "Send failed. Retry from the row below")
            }
        }
        return true
    }

    func retryOutbox(_ id: Int64) {
        guard let entry = outbox.get(id), entry.state == .failed, let session = sessionBox?.model, let sid = currentSessionTarget else { return }
        _ = outbox.setState(id, .sending)
        Task { [weak self] in
            let ok = await session.sendChatMessage(sessionId: sid, text: entry.text)
            guard let self else { return }
            _ = self.outbox.setState(id, ok ? .sent : .failed)
        }
    }

    func deleteOutbox(_ id: Int64) {
        _ = outbox.remove(id)
    }

    private func maxSeq() -> Int64 {
        items.compactMap { item -> Int64? in
            if case .message(let m) = item { return m.seq ?? 0 }
            return nil
        }.max() ?? 0
    }

    // MARK: - 停止与会话操作

    func stop() {
        guard let session = sessionBox?.model, let agentId else { return }
        Task { [weak self] in
            let result = await session.chatAction(endpoint: "stop-agent", payloadJson: DshAgents.Requests.stop(agentId: agentId))
            await session.refreshState()
            if case .botError(let code, let message) = result {
                self?.notice = BotManage.errorText(code: code, message: message)
            } else if case .failure = result {
                self?.notice = BotManage.errorText(code: nil, message: nil)
            }
            self?.snapshotDidChange()
        }
    }

    /// 新会话（agent-session）。
    func newSession() {
        act("agent-session", DshAgents.Requests.newSession(agentId: agentId ?? "")) { [weak self] _ in
            self?.currentSession = nil
            self?.items = []
            self?.earlierCursor = nil
            self?.refresh()
        }
    }

    /// 重命名当前会话（1–80 本地校验）。
    func renameSession(_ title: String) {
        guard let agentId, let sid = currentSessionTarget else { return }
        act("agent-rename", DshAgents.Requests.rename(agentId: agentId, sessionId: sid, title: title)) { _ in }
    }

    /// 归档当前会话（切到上一个会话）。
    func archiveSession() {
        guard let agentId, let sid = currentSessionTarget else { return }
        act("agent-archive", DshAgents.Requests.archive(agentId: agentId, sessionId: sid)) { [weak self] _ in
            self?.currentSession = nil
            self?.items = []
            self?.earlierCursor = nil
            self?.refresh()
        }
    }

    /// 移除 DSH Agent（成功回调 onRemoved——由调用方离开视图；失败显示原因不离开）。
    func removeAgent(onRemoved: @escaping () -> Void) {
        guard let agentId else { return }
        act("remove-agent", DshAgents.Requests.remove(agentId: agentId)) { [weak self] _ in
            self?.close()
            onRemoved()
        }
    }

    private func act(_ endpoint: String, _ payloadJson: String, onOk: @escaping (JsonValue) -> Void) {
        guard let session = sessionBox?.model else { return }
        notice = nil
        Task { [weak self] in
            guard let self else { return }
            let result = await session.chatAction(endpoint: endpoint, payloadJson: payloadJson)
            switch result {
            case .ok(let value):
                await session.refreshState()
                onOk(value)
            case .botError(let code, let message):
                self.notice = BotManage.errorText(code: code, message: message)
            case .failure:
                self.notice = BotManage.errorText(code: nil, message: nil)
            }
        }
    }

    func dismissNotice() {
        notice = nil
    }
}

/// 弱引用会话盒（AgentChatModel 的闭包捕获避免环）。
final class AppSessionAgentBox: @unchecked Sendable {
    weak var model: AppSessionModel?

    init(_ model: AppSessionModel) {
        self.model = model
    }
}
