import DshCore
import SwiftUI

// MARK: - 共享小组件（管理面板族）

/// 错误/提示行：服务端拒绝原因（可收起）。
struct ManageNoticeLine: View {
    let text: String
    let onDismiss: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
            Text(text)
                .font(.caption)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            Button(I18n.tr("知道了", "OK"), action: onDismiss)
                .buttonStyle(.link)
                .font(.caption)
        }
        .padding(8)
        .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
    }
}

struct ManageSectionTitle: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.caption.weight(.medium))
            .foregroundStyle(Color.accentColor)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// 值行：label + 当前值 + 可点进入选择。
struct ManageValueRow: View {
    let label: String
    let value: String
    var hint: String? = nil
    var enabled: Bool = true
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(label)
                        .foregroundStyle(.primary)
                    if let hint {
                        Text(hint)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 8)
                Text(value)
                    .font(.callout)
                    .foregroundStyle(enabled ? Color.accentColor : Color.secondary)
                    .lineLimit(2)
                    .multilineTextAlignment(.trailing)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
    }
}

struct ManageSwitchRow: View {
    let label: String
    let hint: String
    let isOn: Bool
    var enabled: Bool = true
    let onChange: (Bool) -> Void

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 2) {
                Text(label)
                Text(hint)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            Toggle("", isOn: Binding(get: { isOn }, set: { onChange($0) }))
                .labelsHidden()
                .disabled(!enabled)
        }
    }
}

/// 可编辑字段：草稿与已保存值不同时显示「保存/还原」；problem 非空时不可保存并显示原因。
struct ManageEditableField: View {
    let label: String
    let saved: String
    let busy: Bool
    var multiline: Bool = false
    var maxLength: Int? = nil
    var problem: ((String) -> String?)? = nil
    let onSave: (String) -> Void

    @State private var draft = ""

    @ViewBuilder
    private var field: some View {
        if multiline {
            TextField(label, text: $draft, axis: .vertical)
                .lineLimit(3...6)
        } else {
            TextField(label, text: $draft)
                .lineLimit(1)
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            field
                .onChange(of: draft) { _, new in
                    if let maxLength {
                        clampUTF16(&draft, new, maxLength)
                    }
                }
            let issue = draft != saved ? problem?(draft) : nil
            if let issue {
                Text(issue)
                    .font(.caption2)
                    .foregroundStyle(.red)
            } else if draft != saved {
                Text(I18n.tr("未保存", "Not saved"))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            if draft != saved {
                HStack {
                    Spacer()
                    Button(I18n.tr("还原", "Revert")) { draft = saved }
                        .buttonStyle(.link)
                        .font(.caption)
                    Button(I18n.tr("保存", "Save")) {
                        onSave(draft.trimmingCharacters(in: .whitespacesAndNewlines))
                    }
                    .buttonStyle(.link)
                    .font(.caption)
                    .disabled(issue != nil || busy)
                }
            }
        }
        .onAppear { draft = saved }
        .onChange(of: saved) { _, new in draft = new }
    }
}

/// 列表选择 sheet：options 为 (id, 标题, 说明)，id 空串代表「无/默认」项；headers 按下标插分组标题。
struct ManagePickerOption: Identifiable, Equatable {
    let id: String
    let title: String
    let hint: String?

    init(_ id: String?, _ title: String, _ hint: String? = nil) {
        self.id = id ?? ""
        self.title = title
        self.hint = hint
    }
}

struct ManagePickerSheet: View {
    let title: String
    let options: [ManagePickerOption]
    let selectedId: String?
    let headers: [Int: String]
    /// 行点击（携带所选 id；空串选项为 nil）。关闭/Esc 走 onDismiss，不触发选择。
    let onPick: (String?) -> Void
    var onDismiss: (() -> Void)? = nil

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(title).font(.headline)
                Spacer()
                Button(I18n.tr("关闭", "Close")) { close() }
                    .buttonStyle(.link)
                    .keyboardShortcut(.cancelAction)
            }
            .padding(10)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    let rows = options.enumerated().map { (offset, element) in
                        (header: headers[offset], option: element)
                    }
                    ForEach(rows, id: \.option.id) { row in
                        if let header = row.header {
                            ManageSectionTitle(text: header)
                                .padding(.horizontal, 12)
                                .padding(.top, 10)
                        }
                        Button {
                            onPick(row.option.id.isEmpty ? nil : row.option.id)
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(row.option.title)
                                        .foregroundStyle(.primary)
                                    if let hint = row.option.hint {
                                        Text(hint)
                                            .font(.caption2)
                                            .foregroundStyle(.secondary)
                                    }
                                }
                                Spacer()
                                if row.option.id == (selectedId ?? "") {
                                    Image(systemName: "checkmark")
                                        .foregroundStyle(Color.accentColor)
                                }
                            }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.bottom, 12)
            }
        }
        .frame(minWidth: 300, minHeight: 240)
    }

    private func close() {
        if let onDismiss {
            onDismiss()
        } else {
            onPick(nil)
        }
    }
}

/// 外观选择：20 形象 + 12 色 + 默认色。
struct ManageAppearanceSheet: View {
    let shape: String?
    let color: String?
    let onShape: (String) -> Void
    let onColor: (String?) -> Void
    let onDismiss: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(I18n.tr("外观", "Appearance")).font(.headline)
                Spacer()
                Button(I18n.tr("关闭", "Close"), action: onDismiss)
                    .buttonStyle(.link)
                    .keyboardShortcut(.cancelAction)
            }
            .padding(10)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    ManageSectionTitle(text: I18n.tr("形象", "Character"))
                        .padding(.horizontal, 4)
                    LazyVGrid(columns: Array(repeating: GridItem(.adaptive(minimum: 84), spacing: 6), count: 3), spacing: 6) {
                        ForEach(BotManage.shapes, id: \.self) { s in
                            let on = s == shape
                            Button { onShape(s) } label: {
                                Text((on ? "✓ " : "") + BotManage.shapeLabel(s))
                                    .font(.caption)
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 6)
                            }
                            .buttonStyle(.bordered)
                            .tint(on ? .accentColor : .secondary)
                        }
                    }
                    ManageSectionTitle(text: I18n.tr("颜色", "Color"))
                        .padding(.horizontal, 4)
                        .padding(.top, 6)
                    LazyVGrid(columns: Array(repeating: GridItem(.fixed(40), spacing: 8), count: 7), spacing: 8) {
                        colorDot(nil)
                        ForEach(BotManage.colors, id: \.self) { c in
                            colorDot(c)
                        }
                    }
                    Text(I18n.tr("「A」为默认颜色（按 Bot 自动选取）。照片头像在头像库中设置。", "\"A\" is the default color (picked per Bot). Photos are set from the avatar library."))
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                .padding(12)
            }
        }
        .frame(minWidth: 330, minHeight: 380)
    }

    private func colorDot(_ name: String?) -> some View {
        let on = name == color
        return Button { onColor(name) } label: {
            ZStack {
                Circle()
                    .fill(BotPalette.displayColor(name))
                    .frame(width: 30, height: 30)
                if name == nil {
                    Text("A").font(.caption2).foregroundStyle(.white)
                }
                if on {
                    Circle().strokeBorder(Color.accentColor, lineWidth: 3)
                        .frame(width: 30, height: 30)
                }
            }
        }
        .buttonStyle(.plain)
    }
}

/// 按 UTF-16 单元数钳制（与服务端 JS substring/take 语义一致；不切开代理对）。
func clampUTF16(_ value: inout String, _ new: String, _ maxUnits: Int) {
    if new.utf16.count > maxUnits {
        value = String(String(decoding: Array(new.utf16.prefix(maxUnits)), as: UTF16.self))
    }
}

/// JsonObject 便捷构造（元组可变参；避免元组数组字面量推断失败）。
func jfields(_ pairs: (String, JsonValue)...) -> JsonObject {
    JsonObject(pairs)
}

/// 确认对话框的统一文案与动作。
struct ManageConfirm: Identifiable {
    let id = UUID()
    let title: String
    let text: String
    let confirmLabel: String
    let action: () -> Void
}

/// 行内二次确认（非模态：同视图上第二个 sheet/alert 修饰符会被抑制，行内展开零呈现依赖）。
struct ManageInlineConfirm: View {
    let title: String
    let text: String
    let confirmLabel: String
    let onConfirm: () -> Void
    let onCancel: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .foregroundStyle(.orange)
                Text(title).font(.callout.weight(.medium))
            }
            Text(text)
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                Spacer()
                Button(I18n.tr("取消", "Cancel"), action: onCancel)
                    .keyboardShortcut(.cancelAction)
                Button(confirmLabel, role: .destructive, action: onConfirm)
                    .keyboardShortcut(.defaultAction)
            }
        }
        .padding(8)
        .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
    }
}

// MARK: - Bot 详情检查器面板

/// Bot 详情检查器（macos-bot-group-manage）：摘要（头像色、名称、标签、Main/私有、模型、
/// 工作文件夹只读）与入口（设置… sheet、已删除私有 Bot 释放）；完整编辑在 BotSettingsSheet。
struct BotDetailPanelView: View {
    @Bindable var model: AppSessionModel
    let botId: String
    /// 工具独立窗口（macos-commands-windows）：用量/记忆/日程/浏览器经 openWindow 打开。
    @Environment(\.openWindow) private var openWindow
    /// 定时任务进行中数（懒加载，macos-im-schedules-usage）。
    @State private var scheduleCount: Int?
    /// 近 24 小时 / 7 天 / 30 天 token（远端支持 usage-summary 时懒加载）。
    @State private var usageSummary: Usage.BotSummary?
    @State private var usageSummaryFailed = false

    private var manage: ManageModel { model.manage }
    private var state: JsonObject? { model.snapshot.stateRaw }
    private var profile: BotManage.Profile? { BotManage.profileOf(state, botId) }
    private var archives: [BotManage.PrivateArchive] { BotManage.privateArchives(state) }

    var body: some View {
        if let profile {
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 8) {
                        Circle()
                            .fill(BotPalette.displayColor(profile.color))
                            .frame(width: 28, height: 28)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(profile.name).font(.headline)
                            Text(subtitle(profile))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    if let notice = manage.notice {
                        ManageNoticeLine(text: notice) { manage.dismissNotice() }
                    }
                    VStack(alignment: .leading, spacing: 8) {
                        ManageSectionTitle(text: I18n.tr("概览", "Overview"))
                        LabelValue(key: I18n.tr("模型", "Model"), value: BotManage.modelName(state, profile.currentModel) ?? I18n.tr("未选择", "None"))
                        LabelValue(key: I18n.tr("工作文件夹", "Working folder"), value: profile.workDir ?? I18n.tr("团队工作区", "Team workspace"))
                        if let scheduleCount {
                            LabelValue(key: I18n.tr("定时任务", "Scheduled tasks"),
                                       value: scheduleCount > 0 ? I18n.tr("\(scheduleCount) 个进行中", "\(scheduleCount) active") : I18n.tr("无进行中任务", "None active"))
                        }
                        if let usageSummary {
                            LabelValue(key: I18n.tr("用量", "Usage"),
                                       value: I18n.tr("24 小时 \(Usage.compact(usageSummary.day.tokens)) · 7 天 \(Usage.compact(usageSummary.week.tokens)) · 30 天 \(Usage.compact(usageSummary.month.tokens))",
                                                      "24h \(Usage.compact(usageSummary.day.tokens)) · 7d \(Usage.compact(usageSummary.week.tokens)) · 30d \(Usage.compact(usageSummary.month.tokens))"))
                        }
                        if CapabilityLibrary.hasLibrary(state) {
                            LabelValue(key: I18n.tr("能力", "Capabilities"), value: CapabilityLibrary.botSummary(state, botId))
                        }
                    }
                    Button(I18n.tr("定时任务…", "Scheduled tasks…")) {
                        openWindow(id: "tool-schedules", value: ToolFocus.bot(botId))
                    }
                    if model.snapshot.capabilities.has(Usage.summaryCapability) {
                        Button(I18n.tr("用量…", "Usage…")) {
                            openWindow(id: "tool-usage", value: ToolFocus.bot(botId))
                        }
                        .disabled(usageSummary == nil && usageSummaryFailed)
                    }
                    if MemoryPanel.enabled(state) {
                        Button(I18n.tr("记忆…", "Memory…")) {
                            openWindow(id: "tool-memory", value: ToolFocus.memory(.bot(botId)))
                        }
                    }
                    if CapabilityLibrary.hasLibrary(state) {
                        Button(I18n.tr("能力…", "Capabilities…")) {
                            manage.sheet = .botCapabilities(botId)
                        }
                    }
                    Button(I18n.tr("设置…", "Settings…")) {
                        manage.sheet = .botSettings(botId)
                    }
                    Button(I18n.tr("浏览器…", "Browser…")) {
                        openWindow(id: "tool-browser", value: ToolFocus.bot(botId))
                    }
                    if !archives.isEmpty {
                        Divider()
                        Button(I18n.tr("已删除的私有 Bot（\(archives.count)）", "Deleted private Bots (\(archives.count))")) {
                            manage.sheet = .privateArchives
                        }
                        .buttonStyle(.link)
                        .font(.caption)
                    }
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .task(id: botId) {
                await loadPanelCounts()
            }
        } else {
            VStack(spacing: 10) {
                Text(I18n.tr("找不到它，可能已被删除", "Not found. It may have been deleted"))
                    .font(.callout)
                    .foregroundStyle(.secondary)
                Button(I18n.tr("回到团队", "Back to team")) {
                    model.clearChatSelection()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .padding(20)
        }
    }

    /// 拉取该 Bot 的定时任务数与用量摘要（capabilities 声明支持时）。
    private func loadPanelCounts() async {
        if case .ok(let value) = await model.chatAction(endpoint: "schedules", payloadJson: Schedules.Requests.list()) {
            scheduleCount = Schedules.activeCount(Schedules.decode(value), botId)
        } else {
            scheduleCount = nil
        }
        guard model.snapshot.capabilities.has(Usage.summaryCapability) else { return }
        if case .ok(let value) = await model.chatAction(endpoint: "usage-summary", payloadJson: Usage.Requests.summary(botId, TimeZone.current)) {
            usageSummary = Usage.decodeSummary(value)
            usageSummaryFailed = usageSummary == nil
        } else {
            usageSummaryFailed = true
        }
    }

    private func subtitle(_ p: BotManage.Profile) -> String {
        var parts: [String] = []
        if !p.role.isEmpty { parts.append(p.role) }
        if p.isMain { parts.append("Main Bot") }
        if p.isPrivate { parts.append(I18n.tr("私有", "Private")) }
        return parts.isEmpty ? "Bot" : parts.joined(separator: " · ")
    }

    private struct LabelValue: View {
        let key: String
        let value: String

        var body: some View {
            VStack(alignment: .leading, spacing: 2) {
                Text(key).font(.caption).foregroundStyle(.secondary)
                Text(value).font(.callout).fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

// MARK: - Bot 设置 sheet（分节表单）

/// Bot 设置分节表单：资料（名称/标签/指令）、模型与思考强度、权限预设、外观、隐私、
/// Main Bot、侧栏、管理（复制/删除二次确认）；字段级写乐观上屏，服务端拒绝显示原因并回滚。
struct BotSettingsSheet: View {
    @Bindable var model: AppSessionModel
    let botId: String
    @Environment(\.dismiss) private var dismiss

    private var manage: ManageModel { model.manage }
    private var state: JsonObject? { model.snapshot.stateRaw }
    private var profile: BotManage.Profile? { BotManage.profileOf(state, botId) }
    private var permissions: BotManage.Permissions? { BotManage.permissions(state) }

    private enum PickerKind: String, Identifiable {
        case model, effort, permission, look
        var id: String { rawValue }
    }

    @State private var picker: PickerKind?
    @State private var efforts: BotManage.Efforts?
    @State private var confirmingDelete = false
    @State private var engineConfirm: EngineConfirm?

    var body: some View {
        Group {
            if let p = profile {
                form(p)
            } else {
                VStack(spacing: 10) {
                    Text(I18n.tr("找不到它，可能已被删除", "Not found. It may have been deleted"))
                        .foregroundStyle(.secondary)
                    Button(I18n.tr("关闭", "Close")) { dismiss() }
                }
                .padding(24)
            }
        }
        .frame(minWidth: 420, minHeight: 480)
        .task(id: profile?.currentModel) {
            if let ref = profile?.currentModel {
                await manage.fetchEfforts(ref)
                efforts = manage.cachedEfforts(ref)
            } else {
                efforts = nil
            }
        }
        .sheet(item: $picker) { kind in
            pickerSheet(kind)
        }
    }

    @ViewBuilder
    private func form(_ p: BotManage.Profile) -> some View {
        VStack(spacing: 0) {
            HStack {
                Text(I18n.tr("设置 · \(p.name)", "Settings · \(p.name)")).font(.headline)
                Spacer()
                Button(I18n.tr("完成", "Done")) { dismiss() }
                    .keyboardShortcut(.defaultAction)
            }
            .padding(12)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let notice = manage.notice {
                        ManageNoticeLine(text: notice) { manage.dismissNotice() }
                    }

                    section(I18n.tr("资料", "Profile")) {
                        ManageEditableField(
                            label: I18n.tr("名称", "Name"), saved: p.name, busy: manage.busy("\(botId):name"),
                            maxLength: BotManage.nameMax,
                            problem: { BotManage.nameProblem($0, others: BotManage.botNames(state), selfId: botId).map(BotManage.nameProblemText) }
                        ) { text in
                            manage.write(key: "\(botId):name", endpoint: "update-bot", payloadJson: BotManage.Requests.updateText(botId, "name", text),
                                         effect: .fields(kind: "bots", id: botId, fields: jfields(("name", .string(text)))))
                        }
                        ManageEditableField(
                            label: I18n.tr("标签（显示在名称下）", "Label (shown under the name)"), saved: p.role, busy: manage.busy("\(botId):role"),
                            maxLength: BotManage.roleMax
                        ) { text in
                            manage.write(key: "\(botId):role", endpoint: "update-bot", payloadJson: BotManage.Requests.updateText(botId, "role", text),
                                         effect: .fields(kind: "bots", id: botId, fields: jfields(("role", .string(text)))))
                        }
                        ManageEditableField(
                            label: I18n.tr("指令（它在团队里负责什么）", "Instructions (its job on the team)"), saved: p.instructions,
                            busy: manage.busy("\(botId):instructions"), multiline: true
                        ) { text in
                            manage.write(key: "\(botId):instructions", endpoint: "update-bot", payloadJson: BotManage.Requests.updateText(botId, "instructions", text),
                                         effect: .fields(kind: "bots", id: botId, fields: jfields(("instructions", .string(text)))))
                        }
                    }

                    section(I18n.tr("模型", "Model")) {
                        ManageValueRow(
                            label: I18n.tr("模型", "Model"),
                            value: BotManage.modelName(state, p.currentModel) ?? I18n.tr("未选择", "None"),
                            enabled: !manage.busy("\(botId):model")
                        ) { picker = .model }
                        if let levels = efforts?.efforts, !levels.isEmpty {
                            let current = levels.first { $0.id == p.effort }?.name ?? I18n.tr("模型默认", "Model default")
                            ManageValueRow(
                                label: I18n.tr("思考强度", "Thinking"), value: current,
                                enabled: !manage.busy("\(botId):effort")
                            ) { picker = .effort }
                        }
                        if let pending = engineConfirm {
                            ManageInlineConfirm(
                                title: I18n.tr("切换运行方式？", "Change what it runs on?"),
                                text: I18n.tr("本地 Agent 与模型之间切换会为它的每个聊天开始新的分段。", "Switching between a local agent and a model starts a new part in each of its chats."),
                                confirmLabel: I18n.tr("确认切换", "Confirm switch"),
                                onConfirm: {
                                    engineConfirm = nil
                                    saveModel(pending.next, changeEngine: true)
                                },
                                onCancel: { engineConfirm = nil }
                            )
                        }
                    }

                    if let perms = permissions {
                        section(I18n.tr("权限", "Permissions")) {
                            let current = p.permission ?? perms.defaultPreset
                            let label = perms.options.first { $0.value == current }?.name ?? (current ?? "—")
                            ManageValueRow(
                                label: I18n.tr("权限预设", "Permission preset"), value: label,
                                hint: p.permission == nil ? I18n.tr("未单独设置，使用默认", "Not set; uses the default") : nil,
                                enabled: !manage.busy("\(botId):permission")
                            ) { picker = .permission }
                        }
                    }

                    section(I18n.tr("外观", "Appearance")) {
                        ManageValueRow(
                            label: I18n.tr("形象与颜色", "Character and color"),
                            value: BotManage.shapeLabel(p.shape),
                            enabled: !manage.busy("\(botId):look")
                        ) { picker = .look }
                        HStack(spacing: 10) {
                            AvatarPhotoThumb(photo: p.photo, color: p.color, size: 44)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(I18n.tr("照片头像", "Photo avatar"))
                                Text(p.hasPhoto ? I18n.tr("已设照片头像", "Photo avatar set") : I18n.tr("未设照片，显示形象", "No photo; the character is shown"))
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            Button(I18n.tr("从头像库选择…", "Choose from library…")) {
                                manage.sheet = .avatarLibrary(botId)
                            }
                            .buttonStyle(.link)
                            .font(.caption)
                            if p.hasPhoto {
                                Button(I18n.tr("移除照片", "Remove photo"), role: .destructive) {
                                    // 移除照片：有形象留形象（乐观），无形象清头像（直接写，成功回读）
                                    let effect: ManageWrites.Effect? = p.shape.map { shape in
                                        .fields(kind: "bots", id: botId, fields: jfields(("avatar", .object(jfields(("shape", .string(shape)))))))
                                    }
                                    manage.write(key: "\(botId):photo", endpoint: "update-bot", payloadJson: BotManage.Requests.removePhoto(botId, p.shape), effect: effect)
                                }
                                .buttonStyle(.link)
                                .font(.caption)
                                .disabled(manage.busy("\(botId):photo"))
                            }
                        }
                    }

                    section(I18n.tr("工作文件夹", "Working folder")) {
                        ManageValueRow(
                            label: I18n.tr("文件夹", "Folder"),
                            value: p.workDir ?? I18n.tr("团队工作区", "Team workspace"),
                            hint: I18n.tr("保存后这个聊天会在新文件夹的新分段继续。", "After saving, this chat continues in a new part in the new folder."),
                            enabled: true
                        ) {
                            manage.sheet = .folder(.bot(botId), p.workDir)
                        }
                    }

                    section(I18n.tr("隐私", "Privacy")) {
                        ManageSwitchRow(
                            label: I18n.tr("私有", "Private"), hint: BotManage.privateHint(p), isOn: p.isPrivate,
                            enabled: BotManage.canTogglePrivate(p) && !manage.busy("\(botId):private")
                        ) { on in
                            manage.write(key: "\(botId):private", endpoint: "update-bot", payloadJson: BotManage.Requests.updateBool(botId, "private", on),
                                         effect: .fields(kind: "bots", id: botId, fields: jfields(("private", .bool(on)))))
                        }
                    }

                    section("Main Bot") {
                        ManageSwitchRow(
                            label: "Main Bot", hint: mainHint(p), isOn: p.isMain,
                            enabled: BotManage.canToggleMain(p) && !manage.busy("\(botId):main")
                        ) { on in
                            manage.write(key: "\(botId):main", endpoint: "set-main", payloadJson: BotManage.Requests.setMain(botId, on),
                                         effect: .mainBot(id: botId, main: on))
                        }
                    }

                    if BotManage.canPin(p) {
                        section(I18n.tr("侧栏", "Sidebar")) {
                            ManageSwitchRow(
                                label: I18n.tr("置顶", "Pin"), hint: I18n.tr("排在其他聊天之上。", "Kept above the other chats."), isOn: p.pinned,
                                enabled: !manage.busy("\(botId):pinned")
                            ) { on in
                                manage.write(key: "\(botId):pinned", endpoint: "set-flags", payloadJson: BotManage.Requests.setFlag(botId, "pinned", on),
                                             effect: .fields(kind: "bots", id: botId, fields: jfields(("pinned", .bool(on)))))
                            }
                            if BotManage.canHide(p) {
                                ManageSwitchRow(
                                    label: I18n.tr("从侧栏隐藏", "Hide from sidebar"), hint: I18n.tr("搜索仍能找到。", "Search still finds it."), isOn: p.hidden,
                                    enabled: !manage.busy("\(botId):hidden")
                                ) { on in
                                    manage.write(key: "\(botId):hidden", endpoint: "set-flags", payloadJson: BotManage.Requests.setFlag(botId, "hidden", on),
                                                 effect: .fields(kind: "bots", id: botId, fields: jfields(("hidden", .bool(on)))))
                                }
                            }
                        }
                    }

                    section(I18n.tr("管理", "Manage")) {
                        if confirmingDelete {
                            ManageInlineConfirm(
                                title: I18n.tr("删除 \(p.name)？", "Delete \(p.name)?"),
                                text: I18n.tr("聊天与记忆会一并移除，不能恢复。", "Its chats and memory go too; this cannot be undone."),
                                confirmLabel: I18n.tr("删除", "Delete"),
                                onConfirm: {
                                    confirmingDelete = false
                                    manage.write(key: "\(botId):delete", endpoint: "delete-bot", payloadJson: BotManage.Requests.idOnly(botId), effect: nil) { _ in
                                        dismiss()
                                        model.clearChatSelection()
                                    }
                                },
                                onCancel: { confirmingDelete = false }
                            )
                        }
                        if BotManage.canDuplicate(p) {
                            ManageValueRow(
                                label: I18n.tr("复制", "Duplicate"), value: "›", hint: I18n.tr("同样的设置，全新的记忆。", "Same settings, fresh memory."),
                                enabled: !manage.busy("\(botId):duplicate")
                            ) {
                                manage.create(key: "\(botId):duplicate", endpoint: "duplicate-bot", payloadJson: BotManage.Requests.idOnly(botId), insertKind: "bots") { newId in
                                    dismiss()
                                    model.selectChatById(newId)
                                }
                            }
                        }
                        if BotManage.canDelete(p) {
                            ManageValueRow(
                                label: I18n.tr("删除", "Delete"), value: "›", hint: I18n.tr("删除后不能恢复。", "This cannot be undone."),
                                enabled: !manage.busy("\(botId):delete") && !confirmingDelete
                            ) {
                                confirmingDelete = true
                            }
                        }
                    }
                }
                .padding(12)
                .frame(maxWidth: 560, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private func mainHint(_ p: BotManage.Profile) -> String {
        if p.isPrivate { return I18n.tr("私有 Bot 不能设为 Main Bot。", "A private Bot cannot be a Main Bot.") }
        if p.onlyMain { return I18n.tr("团队唯一的 Main Bot，不能取消。", "The only Main Bot; it cannot be removed.") }
        return I18n.tr("可以新建和修改 Bot，并主持所有群聊。", "Can create and change Bots, and runs every group chat.")
    }

    private func section(_ title: String, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ManageSectionTitle(text: title)
            VStack(alignment: .leading, spacing: 8) {
                content()
            }
            .padding(10)
            .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private func pickerSheet(_ kind: PickerKind) -> some View {
        switch kind {
        case .model:
            modelPicker
        case .effort:
            if let p = profile, let levels = efforts?.efforts {
                ManagePickerSheet(
                    title: I18n.tr("思考强度", "Thinking"),
                    options: [ManagePickerOption(nil, I18n.tr("模型默认", "Model default"))] + levels.map { ManagePickerOption($0.id, $0.name, $0.description) },
                    selectedId: p.effort,
                    headers: [:],
                    onPick: { id in
                        picker = nil
                        // nil = 模型默认（发 effort:null 清除；与 Android 基准一致）
                        guard id != p.effort else { return }
                        manage.write(key: "\(botId):effort", endpoint: "update-bot", payloadJson: BotManage.Requests.updateText(botId, "effort", id),
                                     effect: .fields(kind: "bots", id: botId, fields: id.map { jfields(("effort", .string($0))) } ?? jfields(("effort", .null))))
                    },
                    onDismiss: { picker = nil }
                )
            }
        case .permission:
            if let p = profile, let perms = permissions {
                ManagePickerSheet(
                    title: I18n.tr("权限预设", "Permission preset"),
                    options: perms.options.map { ManagePickerOption($0.value, $0.name, $0.value == perms.defaultPreset ? I18n.tr("默认", "Default") : nil) },
                    selectedId: p.permission ?? perms.defaultPreset,
                    headers: [:],
                    onPick: { id in
                        picker = nil
                        guard let id, id != p.permission else { return }
                        manage.write(key: "\(botId):permission", endpoint: "update-bot", payloadJson: BotManage.Requests.updateText(botId, "permission", id),
                                     effect: .fields(kind: "bots", id: botId, fields: jfields(("permission", .string(id)))))
                    },
                    onDismiss: { picker = nil }
                )
            }
        case .look:
            if let p = profile {
                ManageAppearanceSheet(
                    shape: p.shape, color: p.color,
                    onShape: { s in
                        picker = nil
                        manage.write(key: "\(botId):look", endpoint: "update-bot", payloadJson: BotManage.Requests.updateShape(botId, s),
                                     effect: .fields(kind: "bots", id: botId, fields: jfields(("avatar", .object(jfields(("shape", .string(s))))))))
                    },
                    onColor: { c in
                        picker = nil
                        let fields = c.map { jfields(("color", .string($0))) } ?? jfields(("color", .null))
                        manage.write(key: "\(botId):look", endpoint: "update-bot", payloadJson: BotManage.Requests.updateText(botId, "color", c),
                                     effect: .fields(kind: "bots", id: botId, fields: fields))
                    },
                    onDismiss: { picker = nil }
                )
            }
        }
    }

    /// 模型选择（按服务商分组）：选中不同运行引擎先确认再带 changeEngine:true 保存。
    private var modelPicker: some View {
        let groups = BotManage.models(state)
        var options: [ManagePickerOption] = []
        var headers: [Int: String] = [:]
        for group in groups {
            headers[options.count] = group.providerName
            for m in group.models {
                options.append(ManagePickerOption(m.ref, m.name, m.needsKey ? I18n.tr("需要先设置密钥", "Needs a key first") : nil))
            }
        }
        return ManagePickerSheet(
            title: I18n.tr("选择模型", "Choose a model"),
            options: options,
            selectedId: profile?.currentModel,
            headers: headers,
            onPick: { id in
                picker = nil
                guard let id, let p = profile, id != p.currentModel else { return }
                if BotManage.needsEngineConfirm(current: p.currentModel, next: id) {
                    engineConfirm = EngineConfirm(next: id)
                } else {
                    saveModel(id, changeEngine: false)
                }
            },
            onDismiss: { picker = nil }
        )
    }

    private func saveModel(_ ref: String, changeEngine: Bool) {
        manage.write(key: "\(botId):model", endpoint: "update-bot", payloadJson: BotManage.Requests.updateModel(botId, ref, changeEngine: changeEngine),
                     effect: .fields(kind: "bots", id: botId, fields: jfields(("model", .string(ref)))))
    }

    /// 待确认的引擎切换（行内确认条）。
    struct EngineConfirm: Equatable {
        let next: String
    }
}

// MARK: - 群设置检查器面板

/// 群设置检查器表单（macos-bot-group-manage）：群名（空=自动名）、公告、成员（sheet 可搜索
/// 多选）、管理员、回复模式（按 shownMode 显示与切换）、统一权限预设、置顶/隐藏、删除二次确认。
struct RoomSettingsPanelView: View {
    @Bindable var model: AppSessionModel
    let roomId: String
    @Environment(\.openWindow) private var openWindow

    private var manage: ManageModel { model.manage }
    private var state: JsonObject? { model.snapshot.stateRaw }
    private var room: GroupManage.Room? { GroupManage.roomOf(state, roomId) }
    private var bots: [GroupManage.Candidate] { GroupManage.bots(state) }
    private var permissions: BotManage.Permissions? { BotManage.permissions(state) }

    private func nameOf(_ id: String) -> String {
        bots.first { $0.id == id }?.name ?? id
    }

    var body: some View {
        if let room {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let notice = manage.notice {
                        ManageNoticeLine(text: notice) { manage.dismissNotice() }
                    }

                    ManageSectionTitle(text: I18n.tr("资料", "Profile"))
                    panelBox {
                        ManageEditableField(
                            label: I18n.tr("群名（留空则按成员自动命名）", "Name (leave empty to name it after its members)"),
                            saved: room.named ? room.name : "", busy: manage.busy("\(roomId):name"),
                            maxLength: GroupManage.nameMax
                        ) { text in
                            manage.write(key: "\(roomId):name", endpoint: "update-room", payloadJson: GroupManage.Requests.name(roomId, text),
                                         effect: .fields(kind: "rooms", id: roomId, fields: text.isEmpty ? jfields(("name", .string(text)), ("named", .bool(false))) : jfields(("name", .string(text)), ("named", .bool(true)))))
                        }
                        ManageEditableField(
                            label: I18n.tr("公告", "Notice"), saved: room.notice, busy: manage.busy("\(roomId):notice"), multiline: true,
                            problem: { GroupManage.noticeProblem($0).map(GroupManage.problemText) }
                        ) { text in
                            manage.write(key: "\(roomId):notice", endpoint: "update-room", payloadJson: GroupManage.Requests.notice(roomId, text),
                                         effect: .fields(kind: "rooms", id: roomId, fields: jfields(("notice", .string(text)))))
                        }
                    }

                    ManageSectionTitle(text: I18n.tr("成员（\(room.members.count)）", "Members (\(room.members.count))"))
                    panelBox {
                        Text(room.members.map(nameOf).joined(separator: "、"))
                            .font(.callout)
                            .fixedSize(horizontal: false, vertical: true)
                        ManageValueRow(
                            label: I18n.tr("管理成员", "Manage members"), value: "›",
                            enabled: !manage.busy("\(roomId):members")
                        ) { showingMembers = true }
                        ManageValueRow(
                            label: I18n.tr("管理员", "Admin"), value: room.admin.map(nameOf) ?? I18n.tr("无", "None"),
                            enabled: !manage.busy("\(roomId):admin")
                        ) { showingAdmin = true }
                    }

                    ManageSectionTitle(text: I18n.tr("回复方式", "Replies"))
                    panelBox {
                        let shown = GroupManage.shownMode(room, bots)
                        ForEach(GroupManage.modes, id: \.self) { m in
                            let allowed = !manage.busy("\(roomId):mode") && m != shown && (m != "admin" || room.admin != nil)
                            Button {
                                guard allowed else { return }
                                manage.write(key: "\(roomId):mode", endpoint: "update-room", payloadJson: GroupManage.Requests.mode(roomId, m),
                                             effect: .fields(kind: "rooms", id: roomId, fields: jfields(("mode", .string(m)))))
                            } label: {
                                HStack(alignment: .firstTextBaseline) {
                                    Image(systemName: shown == m ? "checkmark.circle.fill" : "circle")
                                        .foregroundStyle(shown == m ? Color.accentColor : Color.secondary)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(GroupManage.modeLabel(m)).foregroundStyle(.primary)
                                        Text(m == "admin" && room.admin == nil ? I18n.tr("先选管理员。", "Choose an admin first.") : GroupManage.modeHint(m))
                                            .font(.caption2).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .disabled(!allowed && shown != m)
                        }
                    }

                    if let perms = permissions {
                        ManageSectionTitle(text: I18n.tr("权限", "Permissions"))
                        panelBox {
                            ManageValueRow(
                                label: I18n.tr("统一权限预设", "Same permissions for all"),
                                value: room.permission.flatMap { p in perms.options.first { $0.value == p }?.name ?? p } ?? I18n.tr("各 Bot 用自己的", "Each Bot's own"),
                                hint: I18n.tr("设了统一预设时，所有成员在这个群里都用它。", "With a shared preset, every member uses it in this group."),
                                enabled: !manage.busy("\(roomId):permission")
                            ) { showingPermission = true }
                        }
                    }

                    ManageSectionTitle(text: I18n.tr("工作文件夹", "Working folder"))
                    panelBox {
                        ManageValueRow(
                            label: I18n.tr("文件夹", "Folder"),
                            value: room.workDir ?? I18n.tr("各 Bot 用自己的文件夹", "Each Bot uses its own folder"),
                            hint: I18n.tr("设了群文件夹时，所有成员在群里都在这个文件夹工作。", "With a group folder, every member works there in this group."),
                            enabled: true
                        ) {
                            manage.sheet = .folder(.room(roomId), room.workDir)
                        }
                    }

                    if MemoryPanel.enabled(state) {
                        ManageSectionTitle(text: I18n.tr("记忆", "Memory"))
                        panelBox {
                            ManageValueRow(
                                label: I18n.tr("群记忆", "Group memory"), value: "›",
                                enabled: true
                            ) {
                                openWindow(id: "tool-memory", value: ToolFocus.memory(.room(roomId)))
                            }
                        }
                    }

                    ManageSectionTitle(text: I18n.tr("侧栏", "Sidebar"))
                    panelBox {
                        ManageSwitchRow(
                            label: I18n.tr("置顶", "Pin"), hint: I18n.tr("排在其他聊天之上。", "Kept above the other chats."), isOn: room.pinned,
                            enabled: !manage.busy("\(roomId):pinned")
                        ) { on in
                            manage.write(key: "\(roomId):pinned", endpoint: "set-flags", payloadJson: BotManage.Requests.setFlag(roomId, "pinned", on),
                                         effect: .fields(kind: "rooms", id: roomId, fields: jfields(("pinned", .bool(on)))))
                        }
                        ManageSwitchRow(
                            label: I18n.tr("从侧栏隐藏", "Hide from sidebar"), hint: I18n.tr("搜索仍能找到。", "Search still finds it."), isOn: room.hidden,
                            enabled: !manage.busy("\(roomId):hidden")
                        ) { on in
                            manage.write(key: "\(roomId):hidden", endpoint: "set-flags", payloadJson: BotManage.Requests.setFlag(roomId, "hidden", on),
                                         effect: .fields(kind: "rooms", id: roomId, fields: jfields(("hidden", .bool(on)))))
                        }
                    }

                    ManageSectionTitle(text: I18n.tr("管理", "Manage"))
                    panelBox {
                        if confirmingDelete {
                            ManageInlineConfirm(
                                title: I18n.tr("删除群聊「\(room.name)」？", "Delete \"\(room.name)\"?"),
                                text: I18n.tr("成员仍留在团队里；群的记录会归档。", "Its members stay on the team; its history is archived."),
                                confirmLabel: I18n.tr("删除", "Delete"),
                                onConfirm: {
                                    confirmingDelete = false
                                    manage.write(key: "\(roomId):delete", endpoint: "delete-room", payloadJson: GroupManage.Requests.delete(roomId), effect: nil) { _ in
                                        model.clearChatSelection()
                                    }
                                },
                                onCancel: { confirmingDelete = false }
                            )
                        }
                        ManageValueRow(
                            label: I18n.tr("删除群聊", "Delete group"), value: "›",
                            hint: I18n.tr("成员仍留在团队里；群的记录会归档。", "Its members stay on the team; its history is archived."),
                            enabled: !manage.busy("\(roomId):delete") && !confirmingDelete
                        ) {
                            confirmingDelete = true
                        }
                    }
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .sheet(isPresented: $showingMembers) {
                RoomMembersSheet(model: model, room: room)
            }
            .sheet(isPresented: $showingAdmin) {
                ManagePickerSheet(
                    title: I18n.tr("管理员", "Admin"),
                    options: [ManagePickerOption(nil, I18n.tr("无", "None"))] + room.members.map { ManagePickerOption($0, nameOf($0)) },
                    selectedId: room.admin,
                    headers: [:],
                    onPick: { id in
                        showingAdmin = false
                        guard id != room.admin else { return }
                        manage.write(key: "\(roomId):admin", endpoint: "update-room", payloadJson: GroupManage.Requests.admin(roomId, id),
                                     effect: .fields(kind: "rooms", id: roomId, fields: id.map { jfields(("admin", .string($0))) } ?? jfields(("admin", .null))))
                    },
                    onDismiss: { showingAdmin = false }
                )
            }
            .sheet(isPresented: $showingPermission) {
                if let perms = permissions {
                    ManagePickerSheet(
                        title: I18n.tr("统一权限预设", "Same permissions for all"),
                        options: [ManagePickerOption(nil, I18n.tr("各 Bot 用自己的", "Each Bot's own"))] + perms.options.map { ManagePickerOption($0.value, $0.name) },
                        selectedId: room.permission,
                        headers: [:],
                        onPick: { id in
                            showingPermission = false
                            guard id != room.permission else { return }
                            manage.write(key: "\(roomId):permission", endpoint: "update-room", payloadJson: GroupManage.Requests.permission(roomId, id),
                                         effect: .fields(kind: "rooms", id: roomId, fields: id.map { jfields(("permission", .string($0))) } ?? jfields(("permission", .null))))
                        },
                        onDismiss: { showingPermission = false }
                    )
                }
            }
        } else {
            VStack(spacing: 10) {
                Text(I18n.tr("找不到这个群聊，它可能已被删除", "This group chat was not found. It may have been deleted"))
                    .font(.callout)
                    .foregroundStyle(.secondary)
                Button(I18n.tr("回到团队", "Back to team")) {
                    model.clearChatSelection()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .padding(20)
        }
    }

    @State private var showingMembers = false
    @State private var showingAdmin = false
    @State private var showingPermission = false
    @State private var confirmingDelete = false
}

/// 面板内分节内容盒。
@ViewBuilder
private func panelBox(@ViewBuilder content: () -> some View) -> some View {
    VStack(alignment: .leading, spacing: 8) {
        content()
    }
    .padding(10)
    .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
    .frame(maxWidth: .infinity, alignment: .leading)
}

// MARK: - 成员管理 sheet

/// 成员管理：可搜索多选（私有 Bot 不入候选），一次以全量成员提交；人数不对本地先提示；
/// 管理员将离开时提示而不拦截（服务端会清空管理员）。
struct RoomMembersSheet: View {
    @Bindable var model: AppSessionModel
    let room: GroupManage.Room
    @Environment(\.dismiss) private var dismiss

    @State private var selected: [String] = []
    @State private var query = ""
    @State private var tried = false

    private var manage: ManageModel { model.manage }
    private var state: JsonObject? { model.snapshot.stateRaw }
    private var problem: GroupManage.Problem? { GroupManage.memberProblem(selected, admin: nil) }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(I18n.tr("成员（\(selected.count)）", "Members (\(selected.count))")).font(.headline)
                Spacer()
                Button(I18n.tr("取消", "Cancel"), role: .cancel) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(I18n.tr("保存", "Save")) {
                    tried = true
                    if Set(selected) == Set(room.members) {
                        dismiss()
                    } else if problem == nil {
                        manage.write(key: "\(room.id):members", endpoint: "update-room", payloadJson: GroupManage.Requests.members(room.id, selected),
                                     effect: .fields(kind: "rooms", id: room.id, fields: jfields(("members", .array(selected.map { .string($0) })))))
                        dismiss()
                    }
                }
                .keyboardShortcut(.defaultAction)
            }
            .padding(10)
            Divider()
            VStack(alignment: .leading, spacing: 6) {
                TextField(I18n.tr("搜索 Bot", "Search Bots"), text: $query)
                    .padding(.horizontal, 10)
                if tried, let problem {
                    Text(GroupManage.problemText(problem))
                        .font(.caption)
                        .foregroundStyle(.red)
                        .padding(.horizontal, 10)
                }
                if let admin = room.admin, !selected.contains(admin) {
                    Text(I18n.tr("管理员离开后，这个群将没有管理员。", "Without its admin, the group will have no admin."))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 10)
                }
            }
            .padding(.vertical, 8)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(GroupManage.candidates(state, query: query), id: \.id) { candidate in
                        // 原生复选框（macos-l10n-a11y）。
                        Toggle(isOn: Binding(
                            get: { selected.contains(candidate.id) },
                            set: { on in
                                if on { selected.append(candidate.id) } else { selected.removeAll { $0 == candidate.id } }
                            }
                        )) {
                            HStack {
                                Text(candidate.name + (candidate.isMain ? " · Main" : ""))
                                    .foregroundStyle(.primary)
                                Spacer()
                            }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .contentShape(Rectangle())
                        }
                        .toggleStyle(.checkbox)
                    }
                }
                .padding(.vertical, 6)
            }
        }
        .frame(minWidth: 320, minHeight: 360)
        .onAppear { selected = room.members }
    }
}

// MARK: - 新建 Bot / 新建群聊 sheet

/// 新建 Bot：名称本地校验（空、禁字符、保留词、重名）后 create-bot；成功后直接进入新私聊。
struct NewBotSheet: View {
    @Bindable var model: AppSessionModel
    @Environment(\.dismiss) private var dismiss

    @State private var name = ""
    @State private var role = ""
    @State private var instructions = ""
    @State private var pickedModel: String?
    @State private var effort: String?
    @State private var showingModel = false
    @State private var showingEffort = false
    @State private var tried = false

    private var manage: ManageModel { model.manage }
    private var state: JsonObject? { model.snapshot.stateRaw }
    private var problem: BotManage.NameProblem? { BotManage.nameProblem(name, others: BotManage.botNames(state)) }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(I18n.tr("新建 Bot", "New Bot")).font(.headline)
                Spacer()
                Button(I18n.tr("取消", "Cancel"), role: .cancel) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(I18n.tr("创建", "Create")) { create() }
                    .keyboardShortcut(.defaultAction)
                    .disabled(manage.busy("new-bot"))
            }
            .padding(12)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    if let notice = manage.notice {
                        ManageNoticeLine(text: notice) { manage.dismissNotice() }
                    }
                    TextField(I18n.tr("名称", "Name"), text: $name)
                        .onChange(of: name) { _, new in clampUTF16(&name, new, BotManage.nameMax) }
                    if tried, let problem {
                        Text(BotManage.nameProblemText(problem))
                            .font(.caption)
                            .foregroundStyle(.red)
                    }
                    TextField(I18n.tr("标签（可选）", "Label (optional)"), text: $role)
                        .onChange(of: role) { _, new in clampUTF16(&role, new, BotManage.roleMax) }
                    TextField(I18n.tr("指令（可选）", "Instructions (optional)"), text: $instructions, axis: .vertical)
                        .lineLimit(2...4)
                    ManageValueRow(
                        label: I18n.tr("模型", "Model"),
                        value: BotManage.modelName(state, pickedModel) ?? I18n.tr("团队默认模型", "Team default model")
                    ) { showingModel = true }
                    if let levels = manage.cachedEfforts(pickedModel)?.efforts, !levels.isEmpty {
                        ManageValueRow(
                            label: I18n.tr("思考强度", "Thinking"),
                            value: levels.first { $0.id == effort }?.name ?? I18n.tr("模型默认", "Model default")
                        ) { showingEffort = true }
                    }
                }
                .padding(12)
                .frame(maxWidth: 460, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .frame(minWidth: 420, minHeight: 380)
        .task(id: pickedModel) {
            if let pickedModel {
                await manage.fetchEfforts(pickedModel)
                effort = nil
            }
        }
        .sheet(isPresented: $showingModel) {
            newModelPicker
        }
        .sheet(isPresented: $showingEffort) {
            if let levels = manage.cachedEfforts(pickedModel)?.efforts {
                ManagePickerSheet(
                    title: I18n.tr("思考强度", "Thinking"),
                    options: [ManagePickerOption(nil, I18n.tr("模型默认", "Model default"))] + levels.map { ManagePickerOption($0.id, $0.name, $0.description) },
                    selectedId: effort,
                    headers: [:],
                    onPick: { id in
                        showingEffort = false
                        effort = id
                    },
                    onDismiss: { showingEffort = false }
                )
            }
        }
    }

    /// 新建用的模型选择（多「团队默认模型」一项）。
    private var newModelPicker: some View {
        let groups = BotManage.models(state)
        var options: [ManagePickerOption] = [ManagePickerOption(nil, I18n.tr("团队默认模型", "Team default model"))]
        var headers: [Int: String] = [:]
        for group in groups {
            headers[options.count] = group.providerName
            for m in group.models {
                options.append(ManagePickerOption(m.ref, m.name, m.needsKey ? I18n.tr("需要先设置密钥", "Needs a key first") : nil))
            }
        }
        return ManagePickerSheet(
            title: I18n.tr("选择模型", "Choose a model"),
            options: options,
            selectedId: pickedModel,
            headers: headers,
            onPick: { id in
                showingModel = false
                pickedModel = id
            },
            onDismiss: { showingModel = false }
        )
    }

    private func create() {
        tried = true
        guard problem == nil else { return }
        manage.create(
            key: "new-bot", endpoint: "create-bot",
            payloadJson: BotManage.Requests.createBot(name: name, role: role, instructions: instructions, model: pickedModel, effort: effort, color: nil, shape: nil),
            insertKind: "bots"
        ) { newId in
            dismiss()
            model.selectChatById(newId)
        }
    }
}

/// 新建群聊：可选群名、管理员（默认第一个 Main Bot，没有则第一个 Bot）、其他成员可搜索多选；
/// 成功后直接进入新群聊（与网页端一致由管理员打招呼）。
struct NewRoomSheet: View {
    @Bindable var model: AppSessionModel
    @Environment(\.dismiss) private var dismiss

    @State private var name = ""
    @State private var admin: String?
    @State private var others: [String] = []
    @State private var showingAdmin = false
    @State private var tried = false

    private var manage: ManageModel { model.manage }
    private var state: JsonObject? { model.snapshot.stateRaw }
    private var candidates: [GroupManage.Candidate] { GroupManage.candidates(state, query: "") }
    private var effectiveAdmin: String? {
        admin ?? candidates.first { $0.isMain }?.id ?? candidates.first?.id
    }
    private var members: [String] {
        [effectiveAdmin].compactMap { $0 } + others.filter { $0 != effectiveAdmin }
    }
    private var problem: GroupManage.Problem? { GroupManage.memberProblem(members, admin: effectiveAdmin) }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(I18n.tr("新建群聊", "New group chat")).font(.headline)
                Spacer()
                Button(I18n.tr("取消", "Cancel"), role: .cancel) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(I18n.tr("创建（\(members.count) 个成员）", "Create (\(members.count) members)")) { create() }
                    .keyboardShortcut(.defaultAction)
                    .disabled(manage.busy("new-room"))
            }
            .padding(12)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    if let notice = manage.notice {
                        ManageNoticeLine(text: notice) { manage.dismissNotice() }
                    }
                    TextField(I18n.tr("群名（可选）", "Name (optional)"), text: $name)
                        .onChange(of: name) { _, new in clampUTF16(&name, new, GroupManage.nameMax) }
                    ManageValueRow(
                        label: I18n.tr("管理员", "Admin"),
                        value: effectiveAdmin.flatMap { id in candidates.first { $0.id == id }?.name } ?? I18n.tr("无", "None")
                    ) { showingAdmin = true }
                    if tried, let problem {
                        Text(GroupManage.problemText(problem))
                            .font(.caption)
                            .foregroundStyle(.red)
                    }
                    ManageSectionTitle(text: I18n.tr("其他成员", "Other members"))
                    ForEach(candidates, id: \.id) { candidate in
                        let isAdmin = candidate.id == effectiveAdmin
                        // 原生复选框（macos-l10n-a11y）；管理员恒选中不可改。
                        Toggle(isOn: Binding(
                            get: { isAdmin || others.contains(candidate.id) },
                            set: { on in
                                if on { others.append(candidate.id) } else { others.removeAll { $0 == candidate.id } }
                            }
                        )) {
                            HStack {
                                Text(candidate.name + (candidate.isMain ? " · Main" : "") + (isAdmin ? I18n.tr("（管理员）", " (admin)") : ""))
                                    .foregroundStyle(.primary)
                                Spacer()
                            }
                            .padding(.horizontal, 8)
                            .padding(.vertical, 5)
                            .contentShape(Rectangle())
                        }
                        .toggleStyle(.checkbox)
                        .disabled(isAdmin)
                    }
                }
                .padding(12)
                .frame(maxWidth: 460, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .frame(minWidth: 420, minHeight: 420)
        .sheet(isPresented: $showingAdmin) {
            ManagePickerSheet(
                title: I18n.tr("管理员", "Admin"),
                options: candidates.map { ManagePickerOption($0.id, $0.name + ($0.isMain ? " · Main" : "")) },
                selectedId: effectiveAdmin,
                headers: [:],
                onPick: { id in
                    showingAdmin = false
                    admin = id
                    if let id {
                        others.removeAll { $0 == id }
                    }
                },
                onDismiss: { showingAdmin = false }
            )
        }
    }

    private func create() {
        tried = true
        guard problem == nil, let admin = effectiveAdmin else { return }
        manage.create(
            key: "new-room", endpoint: "create-room",
            payloadJson: GroupManage.Requests.createRoom(admin: admin, others: others, name: name),
            insertKind: "rooms"
        ) { newId in
            dismiss()
            model.selectChatById(newId)
        }
    }
}

// MARK: - 已删除的私有 Bot（释放）

/// 保留关闭的已删除私有 Bot：逐个释放（二次确认）。
struct PrivateArchivesSheet: View {
    @Bindable var model: AppSessionModel
    @Environment(\.dismiss) private var dismiss

    @State private var releasing: String?

    private var manage: ManageModel { model.manage }
    private var archives: [BotManage.PrivateArchive] { BotManage.privateArchives(model.snapshot.stateRaw) }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(I18n.tr("已删除的私有 Bot", "Deleted private Bots")).font(.headline)
                Spacer()
                Button(I18n.tr("完成", "Done")) { dismiss() }
                    .keyboardShortcut(.defaultAction)
            }
            .padding(12)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    if let notice = manage.notice {
                        ManageNoticeLine(text: notice) { manage.dismissNotice() }
                    }
                    Text(I18n.tr("这些 Bot 已删除，但它们的文件夹、记忆和聊天仍对其他 Bot 关闭。释放后其他 Bot 可以再访问，文件不会移动。", "These Bots were deleted, but their folder, memory and chats stay closed to the other Bots. Releasing opens them again; files stay where they are."))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    if archives.isEmpty {
                        Text(I18n.tr("没有需要释放的项目", "Nothing kept closed"))
                            .foregroundStyle(.secondary)
                            .padding(.top, 8)
                    }
                    ForEach(archives, id: \.id) { archive in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(alignment: .firstTextBaseline) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(archive.name)
                                    if let dir = archive.workDir {
                                        Text(dir).font(.caption2).foregroundStyle(.secondary)
                                    }
                                }
                                Spacer()
                                Button(I18n.tr("释放", "Release"), role: .destructive) {
                                    releasing = archive.id
                                }
                                .disabled(manage.busy("release:\(archive.id)") || releasing == archive.id)
                            }
                            if releasing == archive.id {
                                ManageInlineConfirm(
                                    title: I18n.tr("释放 \(archive.name)？", "Release \(archive.name)?"),
                                    text: I18n.tr("其他 Bot 将可以访问它保留的文件夹、记忆和聊天。", "Other Bots will be able to read what it kept closed."),
                                    confirmLabel: I18n.tr("释放", "Release"),
                                    onConfirm: {
                                        releasing = nil
                                        manage.write(key: "release:\(archive.id)", endpoint: "private-release", payloadJson: BotManage.Requests.idOnly(archive.id), effect: nil)
                                    },
                                    onCancel: { releasing = nil }
                                )
                            }
                        }
                        .padding(8)
                        .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
                    }
                }
                .padding(12)
                .frame(maxWidth: 460, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .frame(minWidth: 420, minHeight: 300)
    }
}

// MARK: - 聊天头部模型快速切换菜单

/// 私聊头部模型快速切换弹出菜单（macos-bot-group-manage）：按服务商分组列出模型并标记
/// 当前项；思考强度子菜单按 efforts 缓存；跨运行引擎选择先确认。
struct ModelQuickMenu: View {
    @Bindable var model: AppSessionModel
    let botId: String
    /// 工具栏形态（macos-toolbar-shell）：标签带 SF Symbol 图标。
    var toolbarIcon: Bool = false

    private var manage: ManageModel { model.manage }
    private var state: JsonObject? { model.snapshot.stateRaw }
    private var profile: BotManage.Profile? { BotManage.profileOf(state, botId) }
    private var levels: [BotManage.Effort] { manage.cachedEfforts(profile?.currentModel)?.efforts ?? [] }

    var body: some View {
        Menu {
            ForEach(BotManage.models(state), id: \.providerName) { group in
                Section(group.providerName) {
                    ForEach(group.models, id: \.ref) { m in
                        Button {
                            pick(m.ref)
                        } label: {
                            if m.ref == profile?.currentModel {
                                Label(m.name, systemImage: "checkmark")
                            } else {
                                Text(m.name + (m.needsKey ? " · " + I18n.tr("需密钥", "key needed") : ""))
                            }
                        }
                    }
                }
            }
            if !levels.isEmpty {
                Divider()
                ForEach(levels, id: \.id) { level in
                    Button {
                        guard level.id != profile?.effort else { return }
                        manage.write(key: "\(botId):effort", endpoint: "update-bot", payloadJson: BotManage.Requests.updateText(botId, "effort", level.id),
                                     effect: .fields(kind: "bots", id: botId, fields: jfields(("effort", .string(level.id)))))
                    } label: {
                        if level.id == profile?.effort {
                            Label(I18n.tr("思考：\(level.name)", "Thinking: \(level.name)"), systemImage: "checkmark")
                        } else {
                            Text(I18n.tr("思考：\(level.name)", "Thinking: \(level.name)"))
                        }
                    }
                }
            }
        } label: {
            if toolbarIcon {
                Label(I18n.tr("模型", "Model"), systemImage: "cpu")
            } else {
                Text(I18n.tr("模型", "Model"))
            }
        }
        .menuStyle(.borderlessButton)
        .fixedSize()
        .disabled(manage.busy("\(botId):model"))
        .task(id: profile?.currentModel) {
            if let ref = profile?.currentModel {
                await manage.fetchEfforts(ref)
            }
        }
    }

    private func pick(_ ref: String) {
        guard let p = profile, ref != p.currentModel else { return }
        if BotManage.needsEngineConfirm(current: p.currentModel, next: ref) {
            // 引擎切换确认走行内确认条（ChatView 渲染；模态 sheet 会被既有呈现通道抑制）
            manage.pendingEngine = .init(botId: botId, ref: ref)
        } else {
            saveModel(ref, changeEngine: false)
        }
    }

    private func saveModel(_ ref: String, changeEngine: Bool) {
        manage.write(key: "\(botId):model", endpoint: "update-bot", payloadJson: BotManage.Requests.updateModel(botId, ref, changeEngine: changeEngine),
                     effect: .fields(kind: "bots", id: botId, fields: jfields(("model", .string(ref)))))
    }
}
