import DshCore
import Observation
import SwiftUI

// MARK: - 能力库（macos-models-capabilities）

/// 能力库子页：列表（待批准置顶/状态合成/使用者/来源）、行内批准、编辑表单（多行等宽编辑）、
/// 删除二次确认；写操作经 capability-*，成功后补拉 state 按快照重算。
struct CapabilitiesView: View {
    @Bindable var model: AppSessionModel
    @State private var editing: CapabilityLibrary.Draft?
    @State private var confirmingDelete: CapabilityLibrary.Item?
    @State private var error: String?
    @State private var inFlight: Set<String> = []

    private var state: JsonObject? { model.snapshot.stateRaw }
    private var items: [CapabilityLibrary.Item] {
        CapabilityLibrary.listOrder(state, CapabilityLibrary.library(state))
    }

    var body: some View {
        Form {
            Section {
                Text(I18n.tr("团队共享的 MCP、技能与能力包；Bot 在自己的详情里选择开启哪些。",
                             "MCP servers, skills and packs shared by the team; each Bot turns them on in its own details."))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Button(I18n.tr("＋ 新建能力", "+ New capability")) {
                    editing = CapabilityLibrary.Draft()
                }
            }
            if let error {
                Section { Text(error).foregroundStyle(.red) }
            }
            Section(I18n.tr("共享能力 · \(items.count)", "Shared capabilities · \(items.count)")) {
                ForEach(items, id: \.name) { item in
                    capabilityRow(item)
                }
                if items.isEmpty {
                    Text(I18n.tr("还没有共享能力", "No shared capabilities yet")).foregroundStyle(.secondary)
                }
            }
        }
        .formStyle(.grouped)
        .frame(minWidth: 560, minHeight: 480)
        .sheet(isPresented: Binding(
            get: { editing != nil },
            set: { if !$0 { editing = nil } }
        )) {
            if let draft = editing {
                CapabilityEditSheet(model: model, draft: draft) { err in
                    error = err
                }
                .frame(minWidth: 620, minHeight: 560)
            }
        }
    }

    private func capabilityRow(_ item: CapabilityLibrary.Item) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Text(CapabilityLibrary.kindLabel(item)).font(.caption.weight(.semibold))
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(Color.accentColor.opacity(0.1), in: Capsule())
                Text(item.name).font(.callout.weight(.medium))
                Spacer()
                if let s = CapabilityLibrary.listStatus(state, item), let text = CapabilityLibrary.statusText(s) {
                    Text(text)
                        .font(.caption)
                        .foregroundStyle(s.state == "error" ? Color.red : (s.state == "ready" ? Color.green : Color.secondary))
                }
            }
            if !CapabilityLibrary.secondary(item).isEmpty {
                Text(CapabilityLibrary.secondary(item)).font(.caption).foregroundStyle(.secondary)
            }
            let users = CapabilityLibrary.users(state, item.name)
            let source = CapabilityLibrary.sourceBot(state, item)
            if !users.isEmpty || source != nil {
                Text([users.isEmpty ? nil : I18n.tr("使用者：", "Used by ") + users.joined(separator: "、"),
                      source.map { I18n.tr("来自 ", "From ") + $0 }].compactMap { $0 }.joined(separator: " · "))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            HStack(spacing: 10) {
                if item.needsApproval {
                    Button(I18n.tr("批准", "Approve")) {
                        act(key: "cap:approve:\(item.name)", endpoint: "capability-approve",
                            payloadJson: CapabilityLibrary.Requests.approve(item.name))
                    }
                    .disabled(busy("cap:approve:\(item.name)"))
                }
                Button(I18n.tr("编辑…", "Edit…")) {
                    editing = CapabilityLibrary.draftOf(item)
                }
                if confirmingDelete?.name == item.name {
                    ManageInlineConfirm(
                        title: I18n.tr("删除「\(item.name)」？", "Remove \"\(item.name)\"?"),
                        text: I18n.tr("Bot 将不能再挂载它；已挂载的会失效。", "Bots can no longer mount it; mounted ones stop working."),
                        confirmLabel: I18n.tr("删除", "Delete"),
                        onConfirm: {
                            confirmingDelete = nil
                            act(key: "cap:delete:\(item.name)", endpoint: "capability-delete",
                                payloadJson: CapabilityLibrary.Requests.delete(item.name))
                        },
                        onCancel: { confirmingDelete = nil }
                    )
                } else {
                    Button(I18n.tr("删除…", "Delete…"), role: .destructive) { confirmingDelete = item }
                        .disabled(busy("cap:delete:\(item.name)"))
                }
                Spacer()
            }
            .buttonStyle(.link)
            .font(.caption)
            Divider()
        }
        .padding(.vertical, 2)
    }

    private func busy(_ key: String) -> Bool { inFlight.contains(key) }

    /// 写操作：capability-*（save→能力对象/delete→true/approve→true）不返回完整 state，
    /// 成功后补拉 state 让快照重算（与 Android api.action 成功补拉一致；写不自动重试）。
    private func act(key: String, endpoint: String, payloadJson: String) {
        guard !inFlight.contains(key) else { return }
        inFlight.insert(key)
        error = nil
        Task {
            defer { inFlight.remove(key) }
            let result = await model.chatAction(endpoint: endpoint, payloadJson: payloadJson)
            switch result {
            case .ok:
                await model.refreshState()
            case .botError(let code, let message):
                error = BotManage.errorText(code: code, message: message)
            case .failure:
                error = BotManage.errorText(code: nil, message: nil)
            }
        }
    }
}

/// 能力编辑表单：名称（新建校验三态）、种类（新建可选）、传输、命令/参数/环境变量或 URL/请求头、
/// 技能正文、能力包子项；JSON 对象文本两空格缩进展示、等宽多行编辑；保存经 capability-save。
private struct CapabilityEditSheet: View {
    @Bindable var model: AppSessionModel
    @State var draft: CapabilityLibrary.Draft
    let onError: (String?) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var saving = false

    private var taken: [String] { CapabilityLibrary.library(model.snapshot.stateRaw).map(\.name) }
    private var isNew: Bool { draft.originalName == nil }
    private var nameProblem: CapabilityLibrary.NameProblem? {
        isNew ? CapabilityLibrary.nameProblem(draft.name, taken: taken) : nil
    }
    private var built: CapabilityLibrary.Built {
        CapabilityLibrary.build(draft, taken: taken)
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(isNew ? I18n.tr("新建能力", "New capability") : I18n.tr("编辑 \(draft.name)", "Edit \(draft.name)")).font(.headline)
                Spacer()
                Button(I18n.tr("取消", "Cancel")) { dismiss() }
                Button(I18n.tr("保存", "Save")) { save() }
                    .keyboardShortcut(.defaultAction)
                    .disabled(saving || {
                        if case .ok = built { return false }
                        return true
                    }())
            }
            .padding(12)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    if let error {
                        Text(error).font(.caption).foregroundStyle(.red)
                    }
                    if isNew {
                        TextField(I18n.tr("名称（小写字母、数字与连字符）", "Name (lowercase, digits, hyphens)"), text: $draft.name)
                            .font(.system(.body, design: .monospaced))
                        if let p = nameProblem {
                            Text(CapabilityLibrary.nameProblemText(p)).font(.caption).foregroundStyle(.red)
                        }
                        Picker(I18n.tr("种类", "Kind"), selection: $draft.kind) {
                            Text("MCP").tag(CapabilityLibrary.mcp)
                            Text(I18n.tr("技能", "Skill")).tag(CapabilityLibrary.skill)
                            Text(I18n.tr("能力包", "Pack")).tag(CapabilityLibrary.pack)
                        }
                    }
                    TextField(I18n.tr("说明", "Description"), text: $draft.description)
                    switch draft.kind {
                    case CapabilityLibrary.mcp:
                        Picker(I18n.tr("传输", "Transport"), selection: $draft.transport) {
                            Text(I18n.tr("本地命令", "Local command")).tag(CapabilityLibrary.stdio)
                            Text(I18n.tr("HTTP 服务", "HTTP server")).tag(CapabilityLibrary.http)
                        }
                        if draft.transport == CapabilityLibrary.stdio {
                            monoField(I18n.tr("命令", "Command"), $draft.command)
                            monoMulti(I18n.tr("参数（每行一项）", "Arguments (one per line)"), $draft.argsText)
                            monoMulti(I18n.tr("环境变量（值为文本的 JSON 对象）", "Environment (JSON object of text values)"), $draft.envText)
                        } else {
                            monoField(I18n.tr("URL", "URL"), $draft.url)
                            monoMulti(I18n.tr("请求头（值为文本的 JSON 对象）", "Headers (JSON object of text values)"), $draft.headersText)
                        }
                    case CapabilityLibrary.skill:
                        VStack(alignment: .leading, spacing: 4) {
                            Text(I18n.tr("正文", "Content")).font(.caption).foregroundStyle(.secondary)
                            TextEditor(text: $draft.content)
                                .font(.system(.body, design: .monospaced))
                                .frame(minHeight: 160)
                                .scrollContentBackground(.hidden)
                                .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 6))
                        }
                    default:
                        ManageSectionTitle(text: I18n.tr("子项（MCP 与技能）", "Items (MCP and skills)"))
                        ForEach(CapabilityLibrary.packCandidates(CapabilityLibrary.library(model.snapshot.stateRaw), draft.name), id: \.name) { c in
                            Button {
                                if draft.items.contains(c.name) {
                                    draft.items.removeAll { $0 == c.name }
                                } else {
                                    draft.items.append(c.name)
                                }
                            } label: {
                                HStack(spacing: 6) {
                                    Image(systemName: draft.items.contains(c.name) ? "checkmark.square.fill" : "square")
                                        .foregroundStyle(draft.items.contains(c.name) ? Color.accentColor : Color.secondary)
                                    Text(c.name).monospaced()
                                    Text(CapabilityLibrary.kindLabel(c)).font(.caption2).foregroundStyle(.secondary)
                                    Spacer()
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    Spacer()
                }
                .padding(12)
            }
        }
        .frame(minWidth: 620, minHeight: 560)
    }

    private func monoField(_ label: String, _ value: Binding<String>) -> some View {
        TextField(label, text: value).font(.system(.body, design: .monospaced))
    }

    private func monoMulti(_ label: String, _ value: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(.caption).foregroundStyle(.secondary)
            TextEditor(text: value)
                .font(.system(.body, design: .monospaced))
                .frame(minHeight: 72)
                .scrollContentBackground(.hidden)
                .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 6))
        }
    }

    private func save() {
        guard case .ok(let payload) = built else {
            if case .invalid(let message) = built { error = message }
            return
        }
        saving = true
        error = nil
        Task {
            let result = await model.chatAction(endpoint: "capability-save", payloadJson: payload)
            saving = false
            switch result {
            case .ok:
                await model.refreshState()
                dismiss()
            case .botError(let code, let message):
                error = BotManage.errorText(code: code, message: message)
            case .failure:
                error = BotManage.errorText(code: nil, message: nil)
            }
        }
    }
}

/// Bot 能力 sheet：按 Bot 三态开关（always/catalog/off），经由能力包生效的项显示来源，
/// 常驻项显示状态；开关经 bot-capability（乐观本地模式，写失败回滚）。
struct BotCapabilitiesSheet: View {
    @Bindable var model: AppSessionModel
    let botId: String
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var inFlight: Set<String> = []
    /// 在途模式（乐观改写 botRows 的 modeOf）。
    @State private var pending: [String: CapabilityLibrary.Mode] = [:]

    private var state: JsonObject? { model.snapshot.stateRaw }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(I18n.tr("能力", "Capabilities")).font(.headline)
                Spacer()
                Button(I18n.tr("完成", "Done")) { dismiss() }.keyboardShortcut(.defaultAction)
            }
            .padding(12)
            Divider()
            if let error {
                ManageNoticeLine(text: error) { self.error = nil }
                    .padding(8)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(CapabilityLibrary.botRows(state, botId, modeOf: { pending[$0] ?? CapabilityLibrary.savedMode(state, botId, $0) }).enumerated()), id: \.element.item.name) { _, row in
                        botRow(row)
                    }
                    if CapabilityLibrary.library(state).isEmpty {
                        Text(I18n.tr("还没有共享能力", "No shared capabilities yet"))
                            .font(.callout).foregroundStyle(.secondary).padding(12)
                    }
                }
                .padding(12)
            }
        }
        .frame(minWidth: 560, minHeight: 520)
    }

    private func botRow(_ row: CapabilityLibrary.BotRow) -> some View {
        let mode = pending[row.item.name] ?? row.mode
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Text(CapabilityLibrary.kindLabel(row.item)).font(.caption2)
                    .padding(.horizontal, 5).padding(.vertical, 1)
                    .background(Color.accentColor.opacity(0.1), in: Capsule())
                Text(row.item.name).monospaced()
                Spacer()
                Picker("", selection: Binding(
                    get: { mode },
                    set: { setMode(row, $0) }
                )) {
                    Text(I18n.tr("常驻", "Always on")).tag(CapabilityLibrary.Mode.always)
                    Text(I18n.tr("按需", "Catalog")).tag(CapabilityLibrary.Mode.catalog)
                    Text(I18n.tr("关", "Off")).tag(CapabilityLibrary.Mode.off)
                }
                .pickerStyle(.segmented)
                .frame(width: 200)
                .disabled(busy(row.item.name))
            }
            if row.needsApproval {
                Text(I18n.tr("待批准：批准前不会真正挂载。", "Needs approval: it will not actually mount until approved."))
                    .font(.caption2).foregroundStyle(.orange)
            }
            if let s = row.status, let text = CapabilityLibrary.statusText(s) {
                Text(text).font(.caption2)
                    .foregroundStyle(s.state == "error" ? Color.red : (s.state == "ready" ? Color.green : Color.secondary))
            }
            if !row.viaPacks.isEmpty {
                Text(I18n.tr("经由能力包 ", "Via pack ") + row.viaPacks.map { $0.0 }.joined(separator: "、")
                    + (row.viaPacks.contains(where: { $0.1 == .catalog }) ? I18n.tr("（按需）", " (catalog)") : ""))
                    .font(.caption2).foregroundStyle(.secondary)
            }
            if !CapabilityLibrary.secondary(row.item).isEmpty {
                Text(CapabilityLibrary.secondary(row.item)).font(.caption2).foregroundStyle(.secondary)
            }
            Divider()
        }
        .padding(.vertical, 2)
    }

    private func busy(_ name: String) -> Bool { inFlight.contains("bot-cap:\(name)") }

    /// 开关：乐观置为在途模式，失败回滚并显示原因；成功后 capability-* 返回的 state 会让快照重算。
    private func setMode(_ row: CapabilityLibrary.BotRow, _ next: CapabilityLibrary.Mode) {
        let name = row.item.name
        let key = "bot-cap:\(name)"
        guard !inFlight.contains(key) else { return }
        let previous = pending[name] ?? row.mode
        pending[name] = next
        inFlight.insert(key)
        error = nil
        Task {
            defer { inFlight.remove(key) }
            let result = await model.chatAction(endpoint: "bot-capability",
                                                payloadJson: CapabilityLibrary.Requests.attach(botId, name, next))
            switch result {
            case .ok:
                // 先补拉 state（保存的挂载落进快照）再清在途模式，避免旧 savedMode 短暂回弹
                await model.refreshState()
                pending[name] = nil
            case .botError(let code, let message):
                pending[name] = previous
                error = BotManage.errorText(code: code, message: message)
            case .failure:
                pending[name] = previous
                error = BotManage.errorText(code: nil, message: nil)
            }
        }
    }
}
