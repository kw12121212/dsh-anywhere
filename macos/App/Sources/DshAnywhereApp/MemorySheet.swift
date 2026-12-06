import DshCore
import Observation
import SwiftUI

// MARK: - 记忆 sheet（macos-memory）

/// 记忆编排：打开时拉取 memory-view；写操作单飞不自动重试，成功后重取（列表以服务端返回为准），
/// 被拒显示服务端原因且列表不变；memory-ask 走慢通道（控制器 slowEndpoints）。
@MainActor
@Observable
final class MemoryModel {
    enum Section: Equatable {
        case list
        case ask
        case history
    }

    var section: Section = .list
    private(set) var view: MemoryPanel.View?
    private(set) var loading = true
    private(set) var error: String?
    private(set) var info: String?
    private(set) var inFlight: Set<String> = []
    /// 提问结果（回答与逐条变更）。
    private(set) var askResult: MemoryPanel.AskResult?
    /// 历史分页。
    private(set) var historyRows: [MemoryPanel.HistoryRow] = []
    private(set) var historyMore: String?
    private(set) var historyLoading = false

    let owner: MemoryPanel.Owner

    private weak var session: AppSessionModel?
    private var loadTask: Task<Void, Never>?
    /// 写代数：只采用最后一次发起的写的应答视图，较旧的写应答后到时丢弃（对齐 Android writeGen）。
    private var writeGen = 0

    init(owner: MemoryPanel.Owner, session: AppSessionModel?) {
        self.owner = owner
        self.session = session
    }

    var groups: [MemoryPanel.Group] {
        view.map(MemoryPanel.groups) ?? []
    }

    func start() {
        guard loadTask == nil else { return }
        loadTask = Task { [weak self] in
            await self?.load()
        }
    }

    func stop() {
        loadTask?.cancel()
        loadTask = nil
    }

    func retry() {
        error = nil
        Task { [weak self] in await self?.load() }
    }

    func dismissError() { error = nil }
    func dismissInfo() { info = nil }

    private func load() async {
        guard let session else { return }
        loading = view == nil
        let result = await session.chatAction(endpoint: "memory-view", payloadJson: MemoryPanel.Requests.view(owner))
        loading = false
        switch result {
        case .ok(let value):
            error = nil
            view = MemoryPanel.decodeView(value)
        case .botError(let code, let message):
            error = BotManage.errorText(code: code, message: message)
        case .failure:
            error = BotManage.errorText(code: nil, message: nil)
        }
    }

    func busy(_ key: String) -> Bool { inFlight.contains(key) }

    /// 写操作：单飞；成功后以应答里的最新视图替换列表（写端点都返回视图），解码失败才补拉；
    /// 失败显示原因且列表不变。写可能并发，只采用最后一次发起的写的应答（writeGen）。
    func act(key: String, endpoint: String, payloadJson: String, doneHint: String? = nil, done: (() -> Void)? = nil) {
        guard !inFlight.contains(key) else { return }
        inFlight.insert(key)
        error = nil
        info = nil
        writeGen += 1
        let gen = writeGen
        Task { [weak self] in
            guard let self else { return }
            defer { self.inFlight.remove(key) }
            let result = await self.session?.chatAction(endpoint: endpoint, payloadJson: payloadJson)
                ?? .failure(status: nil, reason: .network)
            switch result {
            case .ok(let value):
                if gen == self.writeGen {
                    if let v = MemoryPanel.decodeView(value) {
                        self.view = v
                    } else {
                        await self.load()
                    }
                }
                if let hint = doneHint { self.info = hint }
                done?()
            case .botError(let code, let message):
                self.error = BotManage.errorText(code: code, message: message)
            case .failure:
                self.error = BotManage.errorText(code: nil, message: nil)
            }
        }
    }

    // ---- 提问 ----

    func ask(_ text: String) {
        guard !inFlight.contains("memory:ask") else { return }
        inFlight.insert("memory:ask")
        error = nil
        askResult = nil
        Task { [weak self] in
            guard let self else { return }
            defer { self.inFlight.remove("memory:ask") }
            let result = await self.session?.chatAction(endpoint: "memory-ask", payloadJson: MemoryPanel.Requests.ask(owner, text))
                ?? .failure(status: nil, reason: .network)
            switch result {
            case .ok(let value):
                let r = MemoryPanel.decodeAsk(value)
                self.askResult = r
                if let v = r.view { self.view = v }
                self.section = .ask
            case .botError(let code, let message):
                self.error = BotManage.errorText(code: code, message: message)
                    + I18n.tr("。请求可能已在服务端完成，已重新读取记忆，请先查看列表。",
                              ". The request may have completed on the server; the memory was reloaded — check the list first.")
                await self.load()
            case .failure:
                self.error = BotManage.errorText(code: nil, message: nil)
                    + I18n.tr("。请求可能已在服务端完成，已重新读取记忆，请先查看列表。",
                              ". The request may have completed on the server; the memory was reloaded — check the list first.")
                await self.load()
            }
        }
    }

    // ---- 历史 ----

    func openHistory() {
        section = .history
        if historyRows.isEmpty {
            Task { [weak self] in await self?.loadHistory(reset: true) }
        }
    }

    func loadEarlierHistory() {
        guard historyMore != nil else { return }
        Task { [weak self] in await self?.loadHistory(reset: false) }
    }

    /// 恢复变更后历史游标失效：清空重拉第一页。
    func resetHistory() {
        guard historyMore != nil || !historyRows.isEmpty else {
            Task { [weak self] in await self?.loadHistory(reset: true) }
            return
        }
        historyRows = []
        historyMore = nil
        Task { [weak self] in await self?.loadHistory(reset: true) }
    }

    private func loadHistory(reset: Bool) async {
        guard let session, !historyLoading else { return }
        historyLoading = true
        defer { historyLoading = false }
        let before = reset ? nil : historyMore
        let result = await session.chatAction(endpoint: "memory-history", payloadJson: MemoryPanel.Requests.history(owner, before))
        switch result {
        case .ok(let value):
            error = nil
            let page = MemoryPanel.decodeHistory(value)
            // 防御性按 id 去重（服务端正常分页不会重复；对齐 Android）
            historyRows = reset ? page.rows : historyRows + page.rows.filter { n in !historyRows.contains(where: { $0.id == n.id }) }
            historyMore = page.more
        case .botError(let code, let message):
            error = BotManage.errorText(code: code, message: message)
        case .failure:
            error = BotManage.errorText(code: nil, message: nil)
        }
    }
}

/// 记忆 sheet：分组列表（置顶/过期标记/长文展开/复制）、行操作（置顶/编辑/移动/遗忘行内确认/
/// 团队条目层级）、新增行内表单、提问（回答与逐条变更）、历史（分页+恢复）、整理撤销。
struct MemorySheet: View {
    @Bindable var model: AppSessionModel
    let owner: MemoryPanel.Owner
    @Environment(\.dismiss) private var dismiss

    @State private var memory: MemoryModel?
    @State private var expanded: Set<String> = []
    /// 行内操作状态。
    @State private var editing: MemoryPanel.Entry?
    @State private var editDraft = ""
    @State private var moving: MemoryPanel.Entry?
    @State private var confirming: MemoryPanel.Entry?
    @State private var addingScope: String?
    @State private var addDraft = ""
    @State private var undoingTidy = false
    @State private var confirmingRestore: MemoryPanel.HistoryRow?
    @State private var question = ""

    private var state: JsonObject? { model.snapshot.stateRaw }
    private var title: String {
        switch owner {
        case .bot(let id): BotManage.profileOf(state, id)?.name ?? I18n.tr("记忆", "Memory")
        case .room(let id): WorkFolders.roomName(state, id) ?? I18n.tr("记忆", "Memory")
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider()
            if let error = memory?.error {
                ManageNoticeLine(text: error) { memory?.dismissError() }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
            }
            if let info = memory?.info {
                ManageNoticeLine(text: info) { memory?.dismissInfo() }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
            }
            content
        }
        .frame(minWidth: 560, minHeight: 540)
        .onAppear {
            if memory == nil {
                memory = MemoryModel(owner: owner, session: model)
            }
            memory?.start()
        }
        .onDisappear { memory?.stop() }
    }

    private var header: some View {
        HStack(spacing: 8) {
            if let memory, memory.section != .list {
                Button(I18n.tr("返回", "Back")) {
                    memory.section = .list
                }
            }
            Text(title).font(.headline)
            Spacer()
            if memory?.section == .list {
                Button(I18n.tr("历史…", "History…")) { memory?.openHistory() }
                Button(I18n.tr("问问它…", "Ask it…")) { memory?.section = .ask }
            }
        }
        .padding(12)
    }

    @ViewBuilder
    private var content: some View {
        if let memory {
            switch memory.section {
            case .list:
                listContent(memory)
            case .ask:
                askContent(memory)
            case .history:
                historyContent(memory)
            }
        }
    }

    // MARK: - 列表

    @ViewBuilder
    private func listContent(_ memory: MemoryModel) -> some View {
        if memory.loading {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if let view = memory.view {
            if !MemoryPanel.enabled(state) {
                emptyNote(I18n.tr("团队未开启记忆", "Memory is off for this team"))
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        // 摘要状态（上游 summary/summarizing/error）
                        if view.summarizing {
                            Text(I18n.tr("正在生成摘要…", "Writing the summary…"))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        if let summaryError = view.error {
                            Text(I18n.tr("摘要生成失败：", "Summary failed: ") + summaryError)
                                .font(.caption)
                                .foregroundStyle(.red)
                        }
                        if let summary = view.summary {
                            Text(I18n.tr("摘要：", "Summary: ") + summary)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        if let tidy = view.tidy {
                            tidyCard(memory, tidy)
                        }
                        // 组头按「已有分组 + 可新增作用域」渲染：空作用域也显示组头与新增入口（首个记忆建得出）
                        let isRoom: Bool = { if case .room = owner { return true }; return false }()
                        let addScopes: [String] = isRoom ? ["group"] : ["own", "team"]
                        let scopes = (memory.groups.map(\.scope) + addScopes).reduce(into: [String]()) { acc, s in
                            if !acc.contains(s) { acc.append(s) }
                        }
                        if memory.groups.isEmpty {
                            Text(I18n.tr("还没有记忆", "No memories yet"))
                                .font(.callout)
                                .foregroundStyle(.secondary)
                        }
                        ForEach(scopes, id: \.self) { scope in
                            let entries = memory.groups.first(where: { $0.scope == scope })?.entries ?? []
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    ManageSectionTitle(text: "\(MemoryPanel.scopeLabel(scope))（\(entries.count)）")
                                    Spacer()
                                    if addScopes.contains(scope) {
                                        Button(I18n.tr("新增…", "Add…")) {
                                            addingScope = scope
                                            addDraft = ""
                                        }
                                        .font(.caption)
                                    }
                                }
                                ForEach(zip(entries.indices, entries).map { ($1, MemoryPanel.rowKey(scope, $0, $1)) }, id: \.1) { entry, _ in
                                    entryRow(memory, entry, view: view)
                                }
                                if addingScope == scope {
                                    addForm(memory, scope: scope, limit: view.entryLimit)
                                }
                            }
                        }
                    }
                    .padding(12)
                }
            }
        } else {
            VStack(spacing: 10) {
                Text(I18n.tr("读取记忆失败", "Could not load memory")).font(.headline)
                Button(I18n.tr("重试", "Retry")) { memory.retry() }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func emptyNote(_ text: String) -> some View {
        VStack(spacing: 8) {
            Text(text).font(.callout).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    /// 最近一次自动整理：计数与条目（至多 5 条），可撤销（行内确认）。
    @ViewBuilder
    private func tidyCard(_ memory: MemoryModel, _ tidy: MemoryPanel.Tidy) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(I18n.tr("最近一次自动整理（\(MemoryPanel.scopeLabel(tidy.scope))）：合并 \(tidy.merged) · 移动 \(tidy.moved) · 淘汰 \(tidy.retired)",
                             "Last tidy (\(MemoryPanel.scopeLabel(tidy.scope))): merged \(tidy.merged) · moved \(tidy.moved) · retired \(tidy.retired)"))
                    .font(.callout)
                Spacer()
                if undoingTidy {
                    ManageInlineConfirm(
                        title: I18n.tr("撤销这次整理", "Undo this tidy"),
                        text: I18n.tr("整理中合并与淘汰的条目会回到整理前。", "Merged and retired entries go back."),
                        confirmLabel: I18n.tr("撤销", "Undo"),
                        onConfirm: {
                            undoingTidy = false
                            memory.act(key: "memory:tidy-undo", endpoint: "memory-tidy-undo",
                                       payloadJson: MemoryPanel.Requests.tidyUndo(owner, tidy),
                                       doneHint: I18n.tr("已撤销整理", "Tidy undone"))
                        },
                        onCancel: { undoingTidy = false }
                    )
                } else {
                    Button(I18n.tr("撤销…", "Undo…")) { undoingTidy = true }
                        .font(.caption)
                }
            }
            ForEach(Array(tidy.items.prefix(5).enumerated()), id: \.offset) { _, item in
                Text("\(MemoryPanel.tidyOpLabel(item.0))：\(item.1)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
        .padding(10)
        .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
    }

    /// 展开状态按（范围, id/正文）记（对齐 Android entryKey）：置顶引起组内重排时展开态不错位。
    private func entryKey(_ e: MemoryPanel.Entry) -> String {
        "\(e.scope)|\(e.id ?? "-")|\(e.topic ?? "-")|\(e.text)"
    }

    private func entryRow(_ memory: MemoryModel, _ entry: MemoryPanel.Entry, view: MemoryPanel.View) -> some View {
        let contentKey = entryKey(entry)
        let open = expanded.contains(contentKey)
        // 元信息行：主题 · 到期（未过期时）· 添加日（过期与置顶用图标/胶囊表达）
        let meta = [entry.topic.map { I18n.tr("主题 \($0)", "Topic \($0)") },
                    entry.expired ? nil : entry.until.map { I18n.tr("到 \($0)", "Until \($0)") },
                    entry.added]
            .compactMap { $0 }
            .joined(separator: " · ")
        return VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                if entry.pinned {
                    Image(systemName: "pin.fill")
                        .font(.caption2)
                        .foregroundStyle(.orange)
                }
                Text(entry.text)
                    .font(.callout)
                    .lineLimit(open ? nil : 2)
                    .textSelection(.enabled)
                Spacer()
                if entry.expired {
                    Text(I18n.tr("已过期", "Expired"))
                        .font(.caption2)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 1)
                        .background(Color.red.opacity(0.12), in: Capsule())
                        .foregroundStyle(.red)
                }
            }
            HStack(spacing: 8) {
                if !meta.isEmpty {
                    Text(meta).font(.caption2).foregroundStyle(.secondary)
                }
                if entry.text.count > 60 {
                    Button(open ? I18n.tr("收起", "Collapse") : I18n.tr("展开", "Expand")) {
                        if open { expanded.remove(contentKey) } else { expanded.insert(contentKey) }
                    }
                    .font(.caption2)
                    .buttonStyle(.link)
                }
                Button(I18n.tr("复制", "Copy")) {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(entry.text, forType: .string)
                }
                .font(.caption2)
                .buttonStyle(.link)
                Spacer()
                rowMenu(memory, entry, view: view)
            }
            if editing?.text == entry.text && editing?.scope == entry.scope && editing?.id == entry.id {
                editForm(memory, entry, limit: view.entryLimit)
            }
            if moving?.text == entry.text && moving?.scope == entry.scope && moving?.id == entry.id {
                moveMenu(memory, entry, view: view)
            }
            if confirming?.text == entry.text && confirming?.scope == entry.scope && confirming?.id == entry.id {
                ManageInlineConfirm(
                    title: I18n.tr("遗忘这条记忆", "Forget this memory"),
                    text: I18n.tr("遗忘后可通过历史恢复。", "You can restore it from history."),
                    confirmLabel: I18n.tr("遗忘", "Forget"),
                    onConfirm: {
                        confirming = nil
                        memory.act(key: "memory:forget", endpoint: "memory-forget",
                                   payloadJson: MemoryPanel.Requests.forget(owner, entry))
                    },
                    onCancel: { confirming = nil }
                )
            }
            Divider()
        }
    }

    /// 行操作菜单：置顶切换、编辑、移动、遗忘（行内确认）、团队条目层级切换。
    private func rowMenu(_ memory: MemoryModel, _ entry: MemoryPanel.Entry, view: MemoryPanel.View) -> some View {
        Menu {
            Button(entry.pinned ? I18n.tr("取消置顶", "Unpin") : I18n.tr("置顶", "Pin")) {
                memory.act(key: "memory:pin", endpoint: "memory-pin",
                           payloadJson: MemoryPanel.Requests.pin(owner, entry, !entry.pinned))
            }
            Button(I18n.tr("编辑…", "Edit…")) {
                editing = entry
                editDraft = entry.text
            }
            Button(I18n.tr("移动到…", "Move to…")) {
                moving = entry
            }
            Button(I18n.tr("遗忘…", "Forget…"), role: .destructive) {
                confirming = entry
            }
            if entry.scope == "team" {
                if entry.topic != nil {
                    Button(I18n.tr("设为所有 Bot 总是读到", "Always read by every bot")) {
                        memory.act(key: "memory:layer", endpoint: "memory-layer",
                                   payloadJson: MemoryPanel.Requests.layer(owner, entry, true))
                    }
                } else {
                    Button(I18n.tr("放回主题", "Put back on a topic")) {
                        memory.act(key: "memory:layer", endpoint: "memory-layer",
                                   payloadJson: MemoryPanel.Requests.layer(owner, entry, false))
                    }
                }
            }
        } label: {
            Image(systemName: "ellipsis")
                .font(.caption)
        }
        .menuStyle(.borderlessButton)
        .fixedSize()
        .disabled(memory.busy("memory:pin") || memory.busy("memory:forget") || memory.busy("memory:layer"))
    }

    /// 编辑行内表单（上限校验；确认后发 memory-edit）。
    private func editForm(_ memory: MemoryModel, _ entry: MemoryPanel.Entry, limit: Int) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            TextField(I18n.tr("新内容", "New text"), text: $editDraft, axis: .vertical)
                .textFieldStyle(.roundedBorder)
                .lineLimit(2...4)
            HStack {
                if let problem = MemoryPanel.entryProblem(editDraft, limit) {
                    Text(problem).font(.caption).foregroundStyle(.red)
                }
                Spacer()
                Button(I18n.tr("取消", "Cancel")) { editing = nil }.keyboardShortcut(.cancelAction)
                Button(I18n.tr("保存", "Save")) {
                    guard let e = editing else { return }
                    memory.act(key: "memory:edit", endpoint: "memory-edit",
                               payloadJson: MemoryPanel.Requests.edit(owner, e, editDraft))
                    editing = nil
                }
                .keyboardShortcut(.defaultAction)
                .disabled(MemoryPanel.entryProblem(editDraft, limit) != nil)
            }
        }
        .padding(8)
        .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
    }

    /// 移动目标菜单（其他 Bot/群与团队记忆，排除当前）。
    private func moveMenu(_ memory: MemoryModel, _ entry: MemoryPanel.Entry, view: MemoryPanel.View) -> some View {
        HStack {
            Menu(I18n.tr("移动到", "Move to")) {
                ForEach(MemoryPanel.moveTargets(view, entry.scope), id: \.key) { place in
                    Button(place.name) {
                        memory.act(key: "memory:move", endpoint: "memory-move",
                                   payloadJson: MemoryPanel.Requests.move(owner, entry, place.key))
                        moving = nil
                    }
                }
            }
            .fixedSize()
            Button(I18n.tr("取消", "Cancel")) { moving = nil }.keyboardShortcut(.cancelAction)
                .buttonStyle(.link)
        }
    }

    /// 新增行内表单（上限校验；确认后发 memory-add）。
    private func addForm(_ memory: MemoryModel, scope: String, limit: Int) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            TextField(I18n.tr("一条新记忆", "A new memory"), text: $addDraft, axis: .vertical)
                .textFieldStyle(.roundedBorder)
                .lineLimit(2...4)
            HStack {
                if let problem = MemoryPanel.entryProblem(addDraft, limit) {
                    Text(problem).font(.caption).foregroundStyle(.red)
                }
                Spacer()
                Button(I18n.tr("取消", "Cancel")) { addingScope = nil }.keyboardShortcut(.cancelAction)
                Button(I18n.tr("添加", "Add")) {
                    memory.act(key: "memory:add", endpoint: "memory-add",
                               payloadJson: MemoryPanel.Requests.add(owner, scope, addDraft))
                    addingScope = nil
                }
                .keyboardShortcut(.defaultAction)
                .disabled(MemoryPanel.entryProblem(addDraft, limit) != nil)
            }
        }
        .padding(8)
        .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
    }

    // MARK: - 提问

    private func askContent(_ memory: MemoryModel) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            TextField(I18n.tr("问问它记得什么，或让它改记忆", "Ask what it remembers, or tell it to change something"),
                      text: $question, axis: .vertical)
                .textFieldStyle(.roundedBorder)
                .lineLimit(2...4)
                .onSubmit { submitAsk(memory) }
                // 提问成功后清空输入（askResult 只在成功时非 nil；失败保留正文便于重试，对齐 Android）
                .onChange(of: memory.askResult) { _, r in
                    if r != nil { question = "" }
                }
            HStack {
                Spacer()
                Button(I18n.tr("发送", "Send")) { submitAsk(memory) }
                    .keyboardShortcut(.defaultAction)
                    .disabled(question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || memory.busy("memory:ask"))
            }
            if memory.busy("memory:ask") {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(I18n.tr("它正在想…", "It is thinking…")).font(.callout).foregroundStyle(.secondary)
                }
            }
            if let r = memory.askResult {
                ScrollView {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(r.reply)
                            .font(.callout)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if !r.changes.isEmpty {
                            ManageSectionTitle(text: I18n.tr("变更", "Changes"))
                            ForEach(Array(r.changes.enumerated()), id: \.offset) { _, c in
                                VStack(alignment: .leading, spacing: 2) {
                                    HStack(spacing: 6) {
                                        Text(MemoryPanel.opLabel(c.op)).font(.caption.weight(.semibold))
                                        Text(MemoryPanel.scopeLabel(c.scope)).font(.caption2).foregroundStyle(.secondary)
                                        Spacer()
                                        if c.ok {
                                            Image(systemName: "checkmark").font(.caption2).foregroundStyle(.green)
                                        } else {
                                            Image(systemName: "xmark").font(.caption2).foregroundStyle(.red)
                                        }
                                    }
                                    Text(c.text).font(.caption)
                                    if let before = c.before {
                                        Text(I18n.tr("原来：\(before)", "Before: \(before)")).font(.caption2).foregroundStyle(.secondary)
                                    }
                                    if let err = c.error {
                                        Text(err).font(.caption2).foregroundStyle(.red)
                                    }
                                }
                                .padding(6)
                                .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
                            }
                        }
                    }
                }
            }
            Spacer()
        }
        .padding(12)
    }

    private func submitAsk(_ memory: MemoryModel) {
        guard !question.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        memory.ask(question)
    }

    // MARK: - 历史

    private func historyContent(_ memory: MemoryModel) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(memory.historyRows.enumerated()), id: \.element.id) { _, row in
                    historyRow(memory, row)
                }
                if memory.historyMore != nil {
                    Button(I18n.tr("加载更早", "Load earlier")) {
                        memory.loadEarlierHistory()
                    }
                    .disabled(memory.historyLoading)
                }
                if memory.historyRows.isEmpty && !memory.historyLoading {
                    Text(I18n.tr("还没有变更", "No changes yet"))
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }
            }
            .padding(12)
        }
    }

    private func historyRow(_ memory: MemoryModel, _ row: MemoryPanel.HistoryRow) -> some View {
        // 时间取前 16 位（ISO → 「YYYY-MM-DD HH:mm」），by 的 user 译「你」（对齐 Android）
        let meta = [row.time.map { String($0.prefix(16)).replacingOccurrences(of: "T", with: " ") },
                    row.by.map { $0 == "user" ? I18n.tr("你", "you") : $0 }]
            .compactMap { $0 }
            .joined(separator: " · ")
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text(MemoryPanel.opLabel(row.op)).font(.caption.weight(.semibold))
                Text(MemoryPanel.scopeLabel(row.scope)).font(.caption2).foregroundStyle(.secondary)
                if !meta.isEmpty {
                    Text(meta).font(.caption2).foregroundStyle(.secondary)
                }
                if row.restored {
                    Text(I18n.tr("已恢复", "Restored"))
                        .font(.caption2)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .background(Color.green.opacity(0.12), in: Capsule())
                        .foregroundStyle(.green)
                }
                Spacer()
                if confirmingRestore?.id == row.id {
                    ManageInlineConfirm(
                        title: I18n.tr("恢复这次变更", "Restore this change"),
                        text: I18n.tr("记忆会回到这次变更之前。", "The memory goes back to before this change."),
                        confirmLabel: I18n.tr("恢复", "Restore"),
                        onConfirm: {
                            let id = row.id
                            confirmingRestore = nil
                            memory.act(key: "memory:restore:\(id)", endpoint: "memory-restore",
                                       payloadJson: MemoryPanel.Requests.restore(owner, id),
                                       doneHint: I18n.tr("已恢复", "Restored"),
                                       done: { memory.resetHistory() })
                        },
                        onCancel: { confirmingRestore = nil }
                    )
                } else if !row.restored {
                    Button(I18n.tr("恢复…", "Restore…")) { confirmingRestore = row }
                        .font(.caption)
                }
            }
            Text(row.text).font(.caption).lineLimit(2)
            Divider()
        }
    }
}
