import DshCore
import SwiftUI

/// 设置「本地 Agent」页（macos-agents）：检测到的 Agent（名称/简短版本/路径/登录状态/
/// 登录命令复制）、刷新、模型展开；自定义 Agent 列表与新增/编辑表单（本地校验）、
/// 删除行内二次确认；远端不支持时给出说明。
struct LocalAgentsSettingsView: View {
    @Bindable var model: AppSessionModel
    private var m: LocalAgentsModel { model.localAgents }

    @State private var editing: CustomDraft?
    @State private var confirmingDelete: LocalAgents.Custom?
    @State private var copiedRoute: String?

    var body: some View {
        VStack(spacing: 0) {
            if let notice = m.notice {
                ManageNoticeLine(text: notice) { m.dismissNotice() }
                    .padding(8)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if m.unsupported {
                        Text(I18n.tr("此远端不支持本地 Agent。", "This remote does not support local Agents."))
                            .font(.callout)
                            .foregroundStyle(.secondary)
                    } else if let view = m.view {
                        if !view.available {
                            Text(I18n.tr("此远端不支持本地 Agent。", "This remote does not support local Agents."))
                                .font(.callout)
                                .foregroundStyle(.secondary)
                        } else {
                            detectedSection(view)
                            customSection(view)
                        }
                    } else if m.loading {
                        ProgressView(I18n.tr("正在读取本地 Agent…", "Reading local Agents…"))
                            .frame(maxWidth: .infinity)
                            .padding(.top, 32)
                    } else {
                        VStack(spacing: 8) {
                            Text(I18n.tr("尚未读取本地 Agent", "Local Agents not loaded yet"))
                                .font(.callout)
                                .foregroundStyle(.secondary)
                            Button(I18n.tr("读取", "Load")) { m.loadIfNeeded() }
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.top, 32)
                    }
                }
                .padding(14)
                .frame(maxWidth: 520, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .frame(minHeight: 360)
        .onAppear { m.loadIfNeeded() }
    }

    // MARK: - 检测到的 Agent

    private func detectedSection(_ view: LocalAgents.View) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                ManageSectionTitle(text: I18n.tr("检测到的 Agent", "Detected Agents"))
                Spacer()
                Button(m.refreshing ? I18n.tr("刷新中…", "Refreshing…") : I18n.tr("刷新", "Refresh")) { m.refresh() }
                    .disabled(m.refreshing)
            }
            if view.detected.isEmpty {
                Text(I18n.tr("没有检测到 Agent CLI。", "No Agent CLI detected."))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            ForEach(view.detected, id: \.route) { d in
                VStack(alignment: .leading, spacing: 4) {
                    HStack(alignment: .firstTextBaseline) {
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 6) {
                                Text(d.name).font(.callout.weight(.medium))
                                if !LocalAgents.shortVersion(d.version).isEmpty {
                                    Text(LocalAgents.shortVersion(d.version)).font(.caption2).foregroundStyle(.secondary)
                                }
                                if let state = LocalAgents.signInText(d) {
                                    Text(state)
                                        .font(.caption2)
                                        .foregroundStyle(d.signedIn == true ? Color.green : Color.orange)
                                }
                            }
                            if let path = d.path {
                                Text(path).font(.caption2).foregroundStyle(.secondary).textSelection(.enabled)
                            }
                        }
                        Spacer()
                        if LocalAgents.canSignIn(d), let signIn = d.signIn {
                            HStack(spacing: 6) {
                                Text(signIn)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .textSelection(.enabled)
                                Button(copiedRoute == d.route ? I18n.tr("已复制", "Copied") : I18n.tr("复制", "Copy")) {
                                    m.copySignIn(signIn)
                                    copiedRoute = d.route
                                }
                                .buttonStyle(.link)
                                .font(.caption)
                            }
                        }
                        Button(expandedRoute(d.route) ? I18n.tr("收起模型", "Hide models") : I18n.tr("模型", "Models")) {
                            m.toggleModels(route: d.route)
                        }
                        .buttonStyle(.link)
                        .font(.caption)
                    }
                    if expandedRoute(d.route) {
                        modelsBlock(route: d.route)
                    }
                }
                .padding(8)
                .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
            }
            Text(I18n.tr("未登录的 Agent 请在电脑终端运行登录命令后刷新。", "For a signed-out Agent, run the sign-in command in a terminal on this computer, then refresh."))
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
    }

    private func expandedRoute(_ route: String?) -> Bool {
        route.map { m.expanded.contains($0) } ?? false
    }

    @ViewBuilder
    private func modelsBlock(route: String?) -> some View {
        if let route {
            if let models = m.models(route: route) {
                if models.isEmpty {
                    Text(I18n.tr("没有可用模型", "No models available"))
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(models, id: \.id) { modelItem in
                        Text("· \(modelItem.name)")
                            .font(.caption)
                    }
                }
            } else if let failure = m.modelsFailure(route: route) {
                Text(failure)
                    .font(.caption2)
                    .foregroundStyle(.red)
            } else {
                ProgressView().controlSize(.small)
            }
        }
    }

    // MARK: - 自定义 Agent

    private func customSection(_ view: LocalAgents.View) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                ManageSectionTitle(text: I18n.tr("自定义 Agent", "Custom Agents"))
                Spacer()
                Button(I18n.tr("新增…", "Add…")) { editing = CustomDraft() }
            }
            if view.custom.isEmpty {
                Text(I18n.tr("还没有自定义 Agent。", "No custom Agents yet."))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            ForEach(view.custom, id: \.id) { c in
                VStack(alignment: .leading, spacing: 4) {
                    HStack(alignment: .firstTextBaseline) {
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 6) {
                                Text(c.name).font(.callout.weight(.medium))
                                if !c.available {
                                    Text(I18n.tr("不可用", "Unavailable"))
                                        .font(.caption2)
                                        .foregroundStyle(.orange)
                                }
                            }
                            Text(LocalAgents.commandLine(c))
                                .font(.caption2)
                                .foregroundStyle(.secondary)
                                .textSelection(.enabled)
                        }
                        Spacer()
                        Button(I18n.tr("编辑…", "Edit…")) {
                            editing = CustomDraft(id: c.id, name: c.name, command: c.command, args: c.args.joined(separator: " "))
                        }
                        .buttonStyle(.link)
                        .font(.caption)
                        Button(I18n.tr("删除", "Delete"), role: .destructive) {
                            confirmingDelete = c
                        }
                        .buttonStyle(.link)
                        .font(.caption)
                        Button(expandedRoute(c.route) ? I18n.tr("收起模型", "Hide models") : I18n.tr("模型", "Models")) {
                            if let route = c.route { m.toggleModels(route: route) }
                        }
                        .buttonStyle(.link)
                        .font(.caption)
                        .disabled(c.route == nil)
                    }
                    if expandedRoute(c.route) {
                        modelsBlock(route: c.route)
                    }
                    if confirmingDelete?.id == c.id {
                        ManageInlineConfirm(
                            title: I18n.tr("删除 \(c.name)？", "Delete \(c.name)?"),
                            text: I18n.tr("从本机 Agent 列表移除；不影响已安装的程序。", "It is removed from the local Agent list; the program stays installed."),
                            confirmLabel: I18n.tr("删除", "Delete"),
                            onConfirm: {
                                confirmingDelete = nil
                                m.remove(id: c.id)
                            },
                            onCancel: { confirmingDelete = nil }
                        )
                    }
                }
                .padding(8)
                .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
            }
        }
        .sheet(item: $editing) { draft in
            CustomAgentSheet(draft: draft) { name, command, args in
                if let id = draft.id {
                    m.update(id: id, name: name, command: command, args: args)
                } else {
                    m.add(name: name, command: command, args: args)
                }
            }
        }
    }
}

/// 自定义 Agent 表单草稿（新增 id 为 nil）。
struct CustomDraft: Identifiable, Equatable {
    let id: String?
    var name: String
    var command: String
    var args: String

    init(id: String? = nil, name: String = "", command: String = "", args: String = "") {
        self.id = id
        self.name = name
        self.command = command
        self.args = args
    }

    var sheetId: String { id ?? "new" }
}

/// 新增/编辑自定义 Agent 表单（本地校验 LocalAgents.formProblem）。
struct CustomAgentSheet: View {
    @State var draft: CustomDraft
    let onSave: (String, String, String) -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var name = ""
    @State private var command = ""
    @State private var args = ""
    @State private var tried = false

    private var problem: String? {
        LocalAgents.formProblem(name: name, command: command, args: args)
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(draft.id == nil ? I18n.tr("新增自定义 Agent", "Add a custom Agent") : I18n.tr("编辑自定义 Agent", "Edit a custom Agent"))
                    .font(.headline)
                Spacer()
                Button(I18n.tr("取消", "Cancel"), role: .cancel) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(I18n.tr("保存", "Save")) {
                    tried = true
                    if problem == nil {
                        onSave(name, command, args)
                        dismiss()
                    }
                }
                .keyboardShortcut(.defaultAction)
            }
            .padding(12)
            Divider()
            VStack(alignment: .leading, spacing: 10) {
                TextField(I18n.tr("名称", "Name"), text: $name)
                    .onChange(of: name) { _, new in clampUTF16(&name, new, LocalAgents.nameMax) }
                TextField(I18n.tr("命令（程序名、绝对路径或 ~/ 路径）", "Command (program name, absolute path, or ~/path)"), text: $command)
                TextField(I18n.tr("参数（以空格分隔）", "Arguments (space-separated)"), text: $args)
                if tried, let problem {
                    Text(problem)
                        .font(.caption)
                        .foregroundStyle(.red)
                }
                Text(I18n.tr("服务端会在电脑上查找并启动该程序；找不到或无法启动时会给出原因。", "The server looks for and starts this program on the computer; if it cannot, the reason is shown."))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            .padding(12)
            .frame(maxWidth: 420, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(minWidth: 440, minHeight: 240)
        .onAppear {
            name = draft.name
            command = draft.command
            args = draft.args
        }
    }
}
