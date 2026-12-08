import DshCore
import Foundation
import Observation

/// DSH Agent 聊天编排（macos-agents）：agent-chat 首页与更早分页（cursor 原样透传）、
/// 条目只读渲染（复用 ChatRender）、发送经发送箱（send {sessionId: 当前会话}）、
/// 工作中停止（stop-agent）；Agent 会话不走 feed message（tech dsh-agent-endpoints-0310），
/// 每次快照 stateRevision/liveKey 变化由 AppSessionModel 调用 `snapshotDidChange` 重读当前会话。
/// 会话操作：新会话（agent-session）、重命名（1–80 校验）、归档（切上一会话）、移除（回团队）。
@MainActor
@Observable
final class AgentChatModel {
    private(set) var agentId: String?
    /// 条目每次增删后重算渲染窗口（见「渲染窗口」一节）。
    private(set) var items: [ChatRender.Item] = [] {
        didSet {
            if items.isEmpty {
                // 清空（换会话、关闭）：下一个会话从末尾窗口开始。
                visibleIndex = nil
                pendingPrepend = 0
            } else if pendingPrepend > 0 {
                // 「加载更早」前插：视口里还是原来那些条目，可见下标随之后移。
                visibleIndex = visibleIndex.map { $0 + pendingPrepend }
                pendingPrepend = 0
            }
            syncRenderWindow()
        }
    }
    private(set) var loading = false
    private(set) var loadingEarlier = false
    private(set) var atEarliest = true
    private(set) var notice: String?
    private(set) var currentSession: String?
    private var earlierCursor: JsonValue?
    private let outbox = Outbox()
    private var sessionBox: AppSessionAgentBox?
    /// 快照变化重读的单飞；在途时置 pendingRerun，完成后补跑（避免连环 feed 刷新叠请求且不丢事件）。
    private var refreshTask: Task<Void, Never>?
    private var pendingRerun = false

    var outboxRows: [Outbox.Entry] {
        agentId.map { outbox.entries(agentKey($0)) } ?? []
    }

    // MARK: - 渲染窗口（macos-transcript-eager-layout）

    /// 还有更早记录可加载。
    var canLoadEarlier: Bool { earlierCursor != nil }

    /// 视口顶部第一条完整可见的条目下标（视图回报；nil 表示尚未布局，取末尾窗口）。
    private var visibleIndex: Int?
    /// 参与渲染的条目区间：视口附近、至多 ChatTranscript.maxRenderedItems 条。
    private(set) var renderWindow: Range<Int> = 0..<0
    /// 即将前插的条目数（「加载更早」落地时可见下标随之后移）。
    private var pendingPrepend = 0

    /// 视图回报可见条目变化（滚动中每换一行最多一次）。
    func setVisibleIndex(_ index: Int?) {
        visibleIndex = index
        syncRenderWindow()
    }

    /// 条目增删或可见位置变化后重算渲染窗口；窗口没动就不产生新的渲染。
    private func syncRenderWindow() {
        let next = ChatTranscript.window(visible: visibleIndex, count: items.count, current: renderWindow)
        if next != renderWindow { renderWindow = next }
    }

    // MARK: - 贴底与回到最新（与私聊、群聊共用 DshCore JumpButton）

    /// 回到最新 / N 条新消息：离底距离超过阈值为「离底」；离底期间新到条目累加，列表不跟随。
    // 阈值与网页端 ds-bot 一致（宿主 useScrollFollow(…, 25)）：离底 25 点以内算贴底。
    // 离底距离按实际布局精确测量，不需要为估算误差留余量；流式输出时往上翻一点重读，
    // 下一段到达不会把视图拽回底部。
    let jump = JumpButton(thresholdPx: 25)
    private(set) var scrollTargetBottom = 0

    /// 贴底状态的变化版本。JumpButton 是纯逻辑类、不可观察，而列表不再逐帧刷新，
    /// 所以胶囊文案一变就自增它，视图才会重画「回到最新 / N 条新消息」。
    private(set) var jumpRevision = 0

    var jumpLabel: String? {
        _ = jumpRevision
        return jump.label
    }

    /// 改贴底状态的唯一入口：文案没变就不打扰视图。
    private func touchJump(_ change: () -> Void) {
        let before = jump.label
        change()
        if jump.label != before { jumpRevision &+= 1 }
    }

    func onScrollDistance(_ px: Double) {
        touchJump { jump.onDistance(px) }
    }

    func jumpToLatest() {
        touchJump { jump.onJumped() }
        touchJump { jump.onJumpEnded() }
        // 回到最新前先拿出末尾窗口（离底期间没进窗口的新条目）。
        visibleIndex = nil
        syncRenderWindow()
        scrollTargetBottom &+= 1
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
        visibleIndex = nil
        pendingPrepend = 0
        touchJump { jump.onJumped() }
        touchJump { jump.onJumpEnded() }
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
        guard let session = sessionBox?.model, let agentId, let id = currentSessionTarget else { return }
        if refreshTask != nil {
            // 在途：排队为完成后补跑一次（不丢快照变化事件）
            pendingRerun = true
            return
        }
        refreshTask = Task { [weak self] in
            await self?.runRefresh(session: session, agentId: agentId, target: id)
        }
    }

    private func runRefresh(session: AppSessionModel, agentId: String, target: String?) async {
        defer {
            refreshTask = nil
            if pendingRerun {
                pendingRerun = false
                refresh()
            }
        }
        loading = items.isEmpty
        let result = await session.chatAction(endpoint: "agent-chat", payloadJson: DshAgents.Requests.chat(agentId: agentId))
        loading = false
        guard agentId == self.agentId, currentSessionTarget == target else { return }
        guard case .ok(let value) = result else {
            if items.isEmpty {
                notice = I18n.tr("聊天加载失败", "Could not load the chat")
            }
            return
        }
        let page = DsbotModels.decodeChatPage(value)
        currentSession = page.sessionId
        applyPage(page, reset: true)
    }

    /// 当前应读的会话（state 里的最新会话；读页期间以本地记录的目标为准）。
    private var currentSessionTarget: String? {
        currentSession ?? agent?.currentSession
    }

    /// 快照变化（stateRevision/liveKey 变化）重读当前会话——Agent 回复的呈现通道。
    /// Agent 已不在 state（别处移除）时回团队。
    func snapshotDidChange() {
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
                self.refreshTask = nil
                self.refresh()
            }
        } else {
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
            // 与私聊同一合并口径（ChatRefresh.merge）：向上翻出的更早页与本地行（发送中）原样保留，
            // 只把尾部换成新首页——快照刷新不再让「加载更早」翻出来的条目消失。
            let merged = ChatRefresh.merge(items, rendered, isLocal: isLocalItem, matches: sameItem)
            touchJump { jump.onAppended(max(0, merged.items.count - items.count)) }
            items = merged.items
            if !merged.keepCursor {
                earlierCursor = page.cursor
                atEarliest = page.cursor == nil
            }
        } else {
            pendingPrepend = rendered.count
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

    /// 与私聊同一口径：身份 = 角色 + 正文（seq 有无不算差异）。
    private func sameItem(_ a: ChatRender.Item, _ b: ChatRender.Item) -> Bool {
        if case .message(let x) = a, case .message(let y) = b {
            return x.fromUser == y.fromUser && x.markdown == y.markdown
        }
        return a == b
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
        touchJump { jump.resumeFollowing() } // 自己发消息：回到贴底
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
