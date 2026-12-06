import DshCore
import Observation
import SwiftUI

// MARK: - 定时任务 sheet（macos-im-schedules-usage）

/// 定时任务编排：打开期间约每 60 秒刷新 schedules；写操作单飞不自动重试，
/// 成功后重取列表与 state；暂停/恢复/删除/新建的服务端原因显示在 sheet 内。
@MainActor
@Observable
final class SchedulesModel {
    private(set) var view: Schedules.View?
    private(set) var loading = true
    private(set) var error: String?
    private(set) var inFlight: Set<String> = []
    /// Bot 详情进入时只看该 Bot；可切换为显示全部。
    var onlyOwner: String?
    var showAll = false

    private weak var session: AppSessionModel?
    private var refreshTask: Task<Void, Never>?
    private var loadTask: Task<Void, Never>?

    init(session: AppSessionModel?, onlyOwner: String? = nil) {
        self.session = session
        self.onlyOwner = onlyOwner
    }

    func start() {
        guard refreshTask == nil else { return }
        refreshTask = Task { [weak self] in
            await self?.load()
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(60))
                guard let self, !Task.isCancelled else { break }
                if isAppActiveForUsage() && self.session?.snapshot.screen == .connected {
                    await self.load(quiet: true)
                }
            }
        }
    }

    func stop() {
        refreshTask?.cancel()
        refreshTask = nil
        loadTask?.cancel()
        loadTask = nil
    }

    func retry() {
        error = nil
        Task { [weak self] in await self?.load() }
    }

    private func load(quiet: Bool = false) async {
        if loadTask != nil { return }
        loadTask = Task { [weak self] in
            await self?.runLoad(quiet: quiet)
        }
        await loadTask?.value
        loadTask = nil
    }

    private func runLoad(quiet: Bool) async {
        guard let session else { return }
        if !quiet { loading = view == nil }
        let result = await session.chatAction(endpoint: "schedules", payloadJson: Schedules.Requests.list())
        loading = false
        switch result {
        case .ok(let value):
            error = nil
            view = Schedules.decode(value)
        case .botError(let code, let message):
            error = BotManage.errorText(code: code, message: message)
        case .failure:
            error = BotManage.errorText(code: nil, message: nil)
        }
    }

    func busy(_ key: String) -> Bool { inFlight.contains(key) }

    func dismissError() { error = nil }

    /// 写操作（暂停/恢复/删除/新建）：单飞；成功后重取列表与 state，失败把原因留在 sheet 内。
    func act(key: String, endpoint: String, payloadJson: String, done: (() -> Void)? = nil) {
        guard !inFlight.contains(key) else { return }
        inFlight.insert(key)
        error = nil
        Task { [weak self] in
            guard let self else { return }
            defer { self.inFlight.remove(key) }
            let result = await self.session?.chatAction(endpoint: endpoint, payloadJson: payloadJson)
                ?? .failure(status: nil, reason: .network)
            switch result {
            case .ok:
                await self.session?.refreshState()
                await self.load(quiet: true)
                done?()
            case .botError(let code, let message):
                self.error = BotManage.errorText(code: code, message: message)
            case .failure:
                self.error = BotManage.errorText(code: nil, message: nil)
            }
        }
    }
}

/// 定时任务 sheet：分组列表（展开任务内容、暂停恢复、删除行内确认）与新建表单
///（发给谁/名称/做什么/一次-每天-每周-重复），本地校验不过不能提交；远端不可用时说明。
struct SchedulesSheet: View {
    @Bindable var model: AppSessionModel
    /// Bot 详情进入时预置只看该 Bot。
    var focusBotId: String?
    @Environment(\.dismiss) private var dismiss

    @State private var schedules: SchedulesModel?
    @State private var creating = false
    @State private var expanded: Set<String> = []
    @State private var confirmingDelete: Schedules.Task?

    private var state: JsonObject? { model.snapshot.stateRaw }
    private var zone: TimeZone { TimeZone.current }

    private var groups: [Schedules.Group] {
        guard let view = schedules?.view else { return [] }
        let owner = (schedules?.showAll == false) ? (schedules?.onlyOwner ?? focusBotId) : nil
        return Schedules.groups(state, view, onlyOwner: owner.flatMap { $0.isEmpty ? nil : $0 })
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider()
            if let error = schedules?.error {
                ManageNoticeLine(text: error) { schedules?.dismissError() }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
            }
            if creating, let schedules {
                ScheduleCreateForm(model: model, schedules: schedules, presetBotId: focusBotId) {
                    creating = false
                }
            } else {
                content
            }
        }
        .frame(minWidth: 560, minHeight: 520)
        .onAppear {
            if schedules == nil {
                schedules = SchedulesModel(session: model, onlyOwner: focusBotId)
            }
            schedules?.start()
        }
        .onDisappear { schedules?.stop() }
    }

    private var header: some View {
        HStack(spacing: 8) {
            Text(I18n.tr("定时任务", "Scheduled tasks")).font(.headline)
            if let owner = focusBotId, schedules?.onlyOwner != nil {
                Toggle(I18n.tr("显示全部", "Show all"), isOn: Binding(
                    get: { schedules?.showAll ?? false },
                    set: { schedules?.showAll = $0 }
                ))
                .toggleStyle(.checkbox)
                .font(.caption)
            }
            Spacer()
            Button(I18n.tr("新建…", "New…")) { creating = true }
                .disabled(schedules?.view?.available != true)
            Button(I18n.tr("完成", "Done")) { dismiss() }
        }
        .padding(12)
    }

    @ViewBuilder
    private var content: some View {
        if let view = schedules?.view {
            if !view.available {
                VStack(spacing: 10) {
                    Text(I18n.tr("定时任务未开启", "Scheduled tasks are off"))
                        .font(.headline)
                    Text(I18n.tr("请在 DSH 设置的插件页开启 Automation tasks。", "Turn on Automation tasks on the plugins page in DSH settings."))
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                    Button(I18n.tr("重试", "Retry")) { schedules?.retry() }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if groups.isEmpty {
                VStack(spacing: 8) {
                    Text(I18n.tr("还没有定时任务", "No scheduled tasks yet"))
                        .font(.headline)
                    Text(I18n.tr("新建一个，让 Bot 按时做事。", "Create one so a Bot works on a schedule."))
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                List {
                    ForEach(groups, id: \.ownerId) { group in
                        Section(group.name) {
                            ForEach(group.tasks, id: \.id) { task in
                                taskRow(task, group: group)
                            }
                        }
                    }
                }
            }
        } else if schedules?.loading == true {
            ProgressView()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            VStack(spacing: 10) {
                Text(I18n.tr("读取定时任务失败", "Could not load scheduled tasks"))
                    .font(.headline)
                Button(I18n.tr("重试", "Retry")) { schedules?.retry() }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private func taskRow(_ task: Schedules.Task, group: Schedules.Group) -> some View {
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        let open = expanded.contains(task.id)
        return VStack(alignment: .leading, spacing: 6) {
            Button {
                if open { expanded.remove(task.id) } else { expanded.insert(task.id) }
            } label: {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(task.title).font(.callout.weight(.medium))
                        if task.status == "paused" {
                            Text(I18n.tr("已暂停", "Paused"))
                                .font(.caption2)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 1)
                                .background(Color.orange.opacity(0.15), in: Capsule())
                        }
                        Spacer()
                        Text(open ? I18n.tr("收起", "Collapse") : I18n.tr("展开", "Expand"))
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                    Text(Schedules.timingText(task, now: now, zone: zone))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    HStack(spacing: 8) {
                        Text(Schedules.nextText(task, now: now, zone: zone))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        if task.botId != nil, task.roomId != nil, let room = Schedules.roomName(state, task.roomId) {
                            Text(I18n.tr("在 \(room)", "in \(room)"))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open {
                Divider()
                Text(task.prompt)
                    .font(.callout)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let schedules, Schedules.canPause(schedules.view!, task, now: now) {
                    HStack {
                        Button(task.status == "paused" ? I18n.tr("恢复", "Resume") : I18n.tr("暂停", "Pause")) {
                            schedules.act(
                                key: "schedule:pause:\(task.id)",
                                endpoint: "schedule-pause",
                                payloadJson: Schedules.Requests.pause(task, active: task.status == "paused")
                            )
                        }
                        .disabled(schedules.busy("schedule:pause:\(task.id)"))
                        deleteButton(task)
                    }
                } else {
                    deleteButton(task)
                }
            }
        }
        .padding(.vertical, 2)
    }

    @ViewBuilder
    private func deleteButton(_ task: Schedules.Task) -> some View {
        if let schedules {
            if confirmingDelete?.id == task.id {
                ManageInlineConfirm(
                    title: I18n.tr("删除「\(task.title)」", "Delete “\(task.title)”"),
                    text: I18n.tr("删除后无法恢复。", "This cannot be undone."),
                    confirmLabel: I18n.tr("删除", "Delete"),
                    onConfirm: {
                        confirmingDelete = nil
                        schedules.act(
                            key: "schedule:delete:\(task.id)",
                            endpoint: "schedule-delete",
                            payloadJson: Schedules.Requests.delete(task)
                        )
                    },
                    onCancel: { confirmingDelete = nil }
                )
            } else {
                Button(I18n.tr("删除…", "Delete…")) { confirmingDelete = task }
            }
        }
    }
}

// MARK: - 新建定时任务

/// 新建表单（内联呈现，关闭按钮回调）：发给谁（Bot 或群聊）、名称（≤120）、做什么、
/// 时间规则四形态；本地校验不过不能提交。
struct ScheduleCreateForm: View {
    @Bindable var model: AppSessionModel
    let schedules: SchedulesModel
    var presetBotId: String?
    var close: () -> Void

    @State private var target: String?
    @State private var title = ""
    @State private var prompt = ""
    @State private var whenKind: WhenKind = .daily
    @State private var onceAt = Date().addingTimeInterval(3600)
    @State private var hour = 9
    @State private var minute = 0
    @State private var weekdays: Set<Int> = [1]
    @State private var everyCount = 1
    @State private var everyUnit = 1440

    enum WhenKind: String, CaseIterable, Identifiable {
        case once = "once"
        case daily = "daily"
        case weekly = "weekly"
        case every = "every"
        var id: String { rawValue }
        var label: String {
            switch self {
            case .once: return I18n.tr("一次", "Once")
            case .daily: return I18n.tr("每天", "Daily")
            case .weekly: return I18n.tr("每周", "Weekly")
            case .every: return I18n.tr("重复", "Repeat")
            }
        }
    }

    private var state: JsonObject? { model.snapshot.stateRaw }
    private var zone: TimeZone { TimeZone.current }

    private var whenValue: Schedules.When {
        switch whenKind {
        case .once: return .once(at: onceAt)
        case .daily: return .daily(hour: hour, minute: minute)
        case .weekly: return .weekly(hour: hour, minute: minute, weekdays: weekdays)
        case .every: return .every(count: everyCount, unitMinutes: everyUnit)
        }
    }

    private var problem: String? {
        let now = Int64(Date().timeIntervalSince1970 * 1000)
        return Schedules.createProblem(target: target, title: title, prompt: prompt, whenValue: whenValue, now: now)
    }

    private var targets: [(String, String)] {
        ImBridges.bots(state) + ImBridges.rooms(state)
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button(I18n.tr("返回", "Back")) { close() }
                Text(I18n.tr("新建定时任务", "New scheduled task")).font(.headline)
                Spacer()
                Button(I18n.tr("取消", "Cancel")) { close() }.keyboardShortcut(.cancelAction)
                // 创建为表单主按钮（Return）；窗口化后头部「完成」不再占用默认回车。
                Button(I18n.tr("创建", "Create")) { submit() }
                    .keyboardShortcut(.defaultAction)
                    .disabled(problem != nil || schedules.busy("schedule:create"))
            }
            .padding(12)
            Divider()
            Form {
                Picker(I18n.tr("发送给", "Send to"), selection: $target) {
                    Text(I18n.tr("选择…", "Choose…")).tag(String?.none)
                    ForEach(targets, id: \.0) { t in
                        Text(t.1).tag(String?.some(t.0))
                    }
                }
                TextField(I18n.tr("名称", "Name"), text: $title)
                TextField(I18n.tr("它要做的事", "What it should do"), text: $prompt, axis: .vertical)
                    .lineLimit(2...4)
                Picker(I18n.tr("时间规则", "Schedule"), selection: $whenKind) {
                    ForEach(WhenKind.allCases) { Text($0.label).tag($0) }
                }
                switch whenKind {
                case .once:
                    DatePicker(I18n.tr("时间", "Time"), selection: $onceAt)
                case .daily:
                    timeRow
                case .weekly:
                    timeRow
                    HStack {
                        ForEach(1...7, id: \.self) { d in
                            Toggle(Schedules.dayName(d), isOn: Binding(
                                get: { weekdays.contains(d) },
                                set: { on in
                                    if on { weekdays.insert(d) } else { weekdays.remove(d) }
                                }
                            ))
                            .toggleStyle(.checkbox)
                        }
                    }
                case .every:
                    HStack {
                        Stepper(value: $everyCount, in: 1...10080) {
                            Text(I18n.tr("每隔 \(everyCount) \(unitName)", "Every \(everyCount) \(unitNameEn)"))
                        }
                        Picker("", selection: $everyUnit) {
                            Text(I18n.tr("分钟", "minutes")).tag(1)
                            Text(I18n.tr("小时", "hours")).tag(60)
                            Text(I18n.tr("天", "days")).tag(1440)
                        }
                        .labelsHidden()
                        .frame(width: 90)
                    }
                }
                if let problem {
                    Text(problem).font(.caption).foregroundStyle(.red)
                }
            }
            .formStyle(.grouped)
        }
        .frame(minWidth: 460, minHeight: 430)
        .onAppear {
            if target == nil {
                target = presetBotId ?? targets.first?.0
            }
        }
    }

    private var timeRow: some View {
        HStack {
            Picker(I18n.tr("时刻", "Time"), selection: $hour) {
                ForEach(0..<24, id: \.self) { Text(String(format: "%02d", $0)).tag($0) }
            }
            Picker("", selection: $minute) {
                ForEach([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55], id: \.self) { Text(String(format: "%02d", $0)).tag($0) }
            }
            .labelsHidden()
        }
    }

    private var unitName: String {
        switch everyUnit {
        case 1: return I18n.tr("分钟", "minutes")
        case 60: return I18n.tr("小时", "hours")
        default: return I18n.tr("天", "days")
        }
    }

    private var unitNameEn: String {
        switch everyUnit {
        case 1: return "minutes"
        case 60: return "hours"
        default: return "days"
        }
    }

    private func submit() {
        guard let target, problem == nil else { return }
        schedules.act(key: "schedule:create", endpoint: "schedule-create", payloadJson: Schedules.Requests.create(
            target: target, title: title, prompt: prompt, w: whenValue, zone: zone
        )) {
            close()
        }
    }
}
