import DshCore
import SwiftUI

// MARK: - 工作文件夹选择 sheet（macos-avatars-folders）

/// 文件夹选择对象（macos-avatars-folders）。
enum FolderTarget: Equatable {
    case bot(String)
    case room(String)
    case team
}

/// 文件夹选择 sheet：先读 folders；canBrowse 时 folder-list 面包屑逐级浏览（gate 代次号、隐藏项开关、
/// 截断提示、起点读不到退回主目录）、手输完整路径本地校验、最近文件夹、快捷改回默认项；
/// 保存单飞成功才关闭（团队目标留在本页显示服务端返回的实际路径）。不调用 folder-pick 与本机文件面板。
struct FolderPickerSheet: View {
    @Bindable var model: AppSessionModel
    let target: FolderTarget
    let title: String
    /// 当前设置（nil 表示默认：Bot=团队工作区、群=各 Bot 用自己的）。
    let current: String?
    @Environment(\.dismiss) private var dismiss

    private var manage: ManageModel { model.manage }

    @State private var overview: WorkFolders.Overview?
    @State private var overviewFailed = false
    @State private var listing: WorkFolders.Listing?
    @State private var listingBusy = false
    @State private var showHidden = false
    @State private var input = ""
    @State private var inputTried = false
    @State private var error: String?
    @State private var info: String?
    @State private var confirmTeam: String?
    @State private var gate = WorkFolders.ListingGate()
    @State private var browseTask: Task<Void, Never>?

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text(title).font(.headline)
                Spacer()
                Button(I18n.tr("关闭", "Close")) {
                    if target != .team { dismiss() }
                }
                .keyboardShortcut(.cancelAction)
            }
            .padding(12)
            Divider()
            let currentText = current ?? {
                switch target {
                case .bot: return I18n.tr("团队工作区", "Team workspace")
                case .room: return I18n.tr("各 Bot 用自己的文件夹", "Each Bot uses its own folder")
                case .team: return overview?.team ?? "…"
                }
            }()
            Text(I18n.tr("当前：", "Current: ") + currentText)
                .font(.caption)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 12)
                .padding(.vertical, 4)
            if let error {
                ManageNoticeLine(text: error) { self.error = nil }
                    .padding(8)
            }
            if let info {
                ManageNoticeLine(text: info) { self.info = nil }
                    .padding(8)
            }
            if let confirmTeamPath = confirmTeam {
                ManageInlineConfirm(
                    title: I18n.tr("修改团队工作区？", "Change the team workspace?"),
                    text: I18n.tr(
                        I18n.tr("没有自己文件夹的 Bot 会在 \(confirmTeamPath) 的新分段继续；这个文件夹不存在时会在电脑上新建。", "Bots without their own folder continue in a new part at \(confirmTeamPath); the folder is created on the computer if missing."),
                        "Bots without their own folder continue in a new part in \(confirmTeamPath); the folder is created on the computer if it does not exist."
                    ),
                    confirmLabel: I18n.tr("修改", "Change"),
                    onConfirm: {
                        let path = confirmTeamPath
                        confirmTeam = nil
                        save(path)
                    },
                    onCancel: { confirmTeam = nil }
                )
                .padding(.horizontal, 12)
            }
            quickRow
            inputRow
            Divider()
            browser
        }
        .frame(minWidth: 520, minHeight: 460)
        .onAppear(perform: loadOverview)
    }

    // MARK: - 快捷项（默认位置与最近文件夹）

    private var effective: String? {
        switch target {
        case .bot: return current ?? overview?.team
        case .room: return current
        case .team: return overview?.team
        }
    }

    private func selectable(_ path: String) -> Bool {
        {
                if case .room = target, path == overview?.team { return false }
                return path != effective
            }()
    }

    private var savingKey: String {
        switch target {
        case .bot(let id): return "\(id):folder"
        case .room(let id): return "\(id):folder"
        case .team: return "team-workspace"
        }
    }

    private var saving: Bool { manage.busy(savingKey) }

    private var quickRow: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                switch target {
                case .bot:
                    if current != nil {
                        Button(I18n.tr("改回团队工作区", "Use the team workspace")) { save("") }
                    }
                case .room:
                    if current != nil {
                        Button(I18n.tr("各 Bot 用自己的文件夹", "Each Bot uses its own folder")) { save("") }
                    }
                case .team:
                    EmptyView()
                }
                ForEach(overview?.folders ?? [], id: \.path) { folder in
                    if selectable(folder.path) {
                        Button(folder.title) { choose(folder.path) }
                    }
                }
            }
            .buttonStyle(.bordered)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
        }
    }

    // MARK: - 手输路径

    private var inputRow: some View {
        HStack {
            TextField(I18n.tr("输入完整路径", "Type a full path"), text: $input)
                .textFieldStyle(.roundedBorder)
                .onSubmit(applyInput)
            if inputTried && !WorkFolders.isFullPath(input) {
                Text(WorkFolders.pathProblemText())
                    .font(.caption2)
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: 180)
            }
            Button(I18n.tr("使用", "Use")) { applyInput() }
                .disabled(saving)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
    }

    private func applyInput() {
        inputTried = true
        if WorkFolders.isFullPath(input) {
            choose(WorkFolders.unquote(input))
        }
    }

    // MARK: - 浏览

    @ViewBuilder
    private var browser: some View {
        if overview == nil && overviewFailed {
            Button(I18n.tr("读取失败，点此重试", "Could not load. Tap to retry")) { loadOverview() }
                .buttonStyle(.link)
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
        } else if overview == nil {
            Text(I18n.tr("读取中…", "Loading…"))
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
        } else if overview?.canBrowse != true {
            Text(I18n.tr(
                I18n.tr("这个 DeepSeek Harness 不支持在此浏览文件夹，请输入完整路径或选择最近用过的文件夹。", "This DeepSeek Harness doesn't support browsing folders here; type a full path or pick a recent folder."),
                "This DeepSeek Harness cannot list folders here. Type a full path or pick a recent folder."
            ))
            .font(.callout)
            .foregroundStyle(.secondary)
            .padding(12)
        } else {
            VStack(spacing: 0) {
                crumbs
                HStack {
                    Toggle(I18n.tr("显示隐藏文件夹", "Show hidden folders"), isOn: $showHidden)
                        .font(.caption)
                    Spacer()
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 4)
                if let l = listing {
                    Button {
                        choose(l.path)
                    } label: {
                        Text(saving ? I18n.tr("保存中…", "Saving…") : I18n.tr("选择此文件夹：", "Choose this folder: ") + l.path)
                            .lineLimit(2)
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(saving || !selectable(l.path))
                    .padding(.horizontal, 12)
                    .padding(.vertical, 4)
                    if case .room = target, l.path == overview?.team {
                        Text(I18n.tr(
                            I18n.tr("团队工作区不能设为群文件夹；要让成员各自工作，请选「各 Bot 用自己的文件夹」。", "The team workspace can't be a group folder; to let members work separately, choose \"Each Bot uses its own folder\"."),
                            "The team workspace cannot be a group folder; to let members work in their own folders, choose \"Each Bot uses its own folder\"."
                        ))
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 12)
                    }
                    if l.truncated {
                        Text(I18n.tr("文件夹太多，只列出了一部分；可以直接输入路径。", "Too many folders; only some are listed. You can type the path."))
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 12)
                    }
                }
                Divider()
                listBody
            }
        }
    }

    private var crumbs: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 2) {
                ForEach(Array((listing?.crumbs ?? []).enumerated()), id: \.element.path) { index, crumb in
                    if index > 0 {
                        Text("›").foregroundStyle(.secondary)
                    }
                    Button(crumb.name) { browse(crumb.path) }
                        .buttonStyle(.link)
                        .font(.callout)
                }
                if let home = listing?.home, home != listing?.path {
                    Button("~") { browse(home) }
                        .buttonStyle(.link)
                }
                if listing == nil && !listingBusy {
                    Button(I18n.tr("从主目录浏览", "Browse from home")) { browse(nil) }
                        .buttonStyle(.link)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 4)
        }
    }

    @ViewBuilder
    private var listBody: some View {
        let shown = listing.map { WorkFolders.visible($0, showHidden: showHidden) } ?? []
        if shown.isEmpty && !listingBusy {
            Text(I18n.tr("这里没有子文件夹", "No folders here"))
                .font(.callout)
                .foregroundStyle(.secondary)
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(shown, id: \.path) { entry in
                        Button {
                            browse(entry.path)
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "folder")
                                    .foregroundStyle(Color.accentColor)
                                Text(entry.name)
                                    .foregroundStyle(.primary)
                                Spacer()
                            }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(listingBusy)
                    }
                }
            }
        }
    }

    // MARK: - 数据

    private func loadOverview() {
        overviewFailed = false
        Task { [weak model] in
            guard let model else { return }
            let result = await model.chatAction(endpoint: "folders", payloadJson: "{}")
            switch result {
            case .ok(let value):
                let o = WorkFolders.decodeOverview(value)
                overview = o
                // 从当前文件夹（没有时从团队工作区）开始浏览；起点读不到时退回主目录
                if o.canBrowse, listing == nil {
                    browse(current ?? o.team, fallbackHome: true)
                }
            case .botError(let code, let message):
                overviewFailed = true
                error = BotManage.errorText(code: code, message: message)
            case .failure:
                overviewFailed = true
                error = BotManage.errorText(code: nil, message: nil)
            }
        }
    }

    /// 浏览 path（nil 为主目录）；fallbackHome 时读取失败且还没有列表则退回主目录。
    private func browse(_ path: String?, fallbackHome: Bool = false) {
        let ticket = gate.next()
        listingBusy = true
        browseTask = Task { [weak model] in
            guard let model else { return }
            let result = await model.chatAction(endpoint: "folder-list", payloadJson: WorkFolders.Requests.list(path: path))
            await MainActor.run { [self] in
                guard gate.accept(ticket) else { return }
                listingBusy = false
                if case .ok(let value) = result, let decoded = WorkFolders.decodeListing(value) {
                    listing = decoded
                    error = nil
                    return
                }
                if case .botError(let code, let message) = result {
                    error = BotManage.errorText(code: code, message: message)
                } else if case .failure = result {
                    error = BotManage.errorText(code: nil, message: nil)
                }
                if fallbackHome && listing == nil && path != nil {
                    browse(nil)
                }
            }
        }
    }

    private func choose(_ path: String) {
        if target == .team {
            confirmTeam = path
        } else {
            save(path)
        }
    }

    private func save(_ path: String) {
        error = nil
        info = nil
        let endpoint: String
        let payload: String
        // bot/room 的 workDir 是字段级写：登记乐观补丁（改回默认用 .null 清键，避免叠加出空串）
        let effect: ManageWrites.Effect?
        switch target {
        case .bot(let id):
            endpoint = "update-bot"
            payload = WorkFolders.Requests.botFolder(id: id, path: path)
            effect = .fields(kind: "bots", id: id, fields: jfields(("workDir", path.isEmpty ? .null : .string(path))))
        case .room(let id):
            endpoint = "update-room"
            payload = WorkFolders.Requests.roomFolder(id: id, path: path)
            effect = .fields(kind: "rooms", id: id, fields: jfields(("workDir", path.isEmpty ? .null : .string(path))))
        case .team:
            endpoint = "team-workspace"
            payload = WorkFolders.Requests.teamWorkspace(path: path)
            effect = nil
        }
        manage.write(
            key: savingKey,
            endpoint: endpoint,
            payloadJson: payload,
            effect: effect,
            onOk: { value in
                if target == .team {
                    // 应答带实际路径：立即显示；缺失时重读 folders
                    if let team = WorkFolders.teamOf(value) {
                        overview = overview.map { o in
                            WorkFolders.Overview(team: team, picker: o.picker, folders: o.folders)
                        }
                    } else {
                        loadOverview()
                    }
                    info = I18n.tr(
                        I18n.tr("团队工作区已更新。没有自己文件夹的 Bot 会在新位置的新分段继续。", "Team workspace updated. Bots without their own folder continue in a new part at the new location."),
                        "Team workspace updated. Bots without their own folder continue in a new part there."
                    )
                } else {
                    dismiss()
                }
            },
            onFailure: { text in
                // sheet 是模态：被拒原因必须显示在 sheet 内
                error = text
            }
        )
    }
}
