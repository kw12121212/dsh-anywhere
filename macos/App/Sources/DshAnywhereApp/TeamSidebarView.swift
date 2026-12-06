import DshCore
import SwiftUI

/// 团队侧栏（macos-team-sidebar）：搜索框（⌘K 聚焦）、分组列表与条目行（头像颜色圈 +
/// 工作状态点、名称、Main/私有/待办标签、预览优先级、本机未读点）、空团队引导与加载提示。
/// 数据来自快照组装好的 `TeamHome.Team`，本视图无网络逻辑。
struct TeamSidebarView: View {
    @Bindable var model: AppSessionModel
    @Environment(\.openWindow) private var openWindow
    @Bindable private var sidebar: TeamSidebarModel
    /// 分组管理（macos-prefs-appearance）：重命名表单与删除二次确认。
    @State private var renamingSection: TeamHome.Section?
    @State private var renamingText = ""
    @State private var deletingSection: TeamHome.Section?
    @State private var creatingSection = false
    @State private var creatingText = ""
    /// 分组写错误（可关闭提示条）与在途防重（macos-prefs-appearance）。
    @State private var sectionError: String?
    @State private var sectionInFlight: Set<String> = []
    @FocusState private var searchFocused: Bool

    init(model: AppSessionModel) {
        self.model = model
        self.sidebar = model.sidebar
    }

    /// 应用搜索过滤后的团队（结构不变，与 Android TeamHome.search 一致）。
    private var displayedTeam: TeamHome.Team? {
        guard let team = model.snapshot.team else { return nil }
        return sidebar.searchQuery.isEmpty ? team : TeamHome.search(team, query: sidebar.searchQuery)
    }

    private var isSearching: Bool {
        !sidebar.searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        VStack(spacing: 0) {
            searchField
            Divider()
            if let sectionError {
                ManageNoticeLine(text: sectionError) { self.sectionError = nil }
                    .padding(.vertical, 4)
            }
            content
            if dshAgentVisible {
                Divider()
                dshAgentSection
            }
            Divider()
            footerBar
        }
        // 分组新建/重命名（macos-prefs-appearance）：条件呈现的单 sheet + 键入确认
        .sheet(isPresented: sectionFormPresented) {
            VStack(alignment: .leading, spacing: 10) {
                Text(renamingSection == nil ? I18n.tr("新建分组", "New Section") : I18n.tr("重命名分组", "Rename Section")).font(.headline)
                TextField(I18n.tr("分组名称", "Section name"), text: renamingSection == nil ? $creatingText : $renamingText)
                    .textFieldStyle(.roundedBorder)
                if let problem = sectionFormProblem {
                    Text(problem).font(.caption).foregroundStyle(.red)
                }
                HStack {
                    Spacer()
                    Button(I18n.tr("取消", "Cancel")) { sectionFormPresented.wrappedValue = false }.keyboardShortcut(.cancelAction)
                    Button(I18n.tr("保存", "Save")) { applySectionForm() }
                        .keyboardShortcut(.defaultAction)
                        .disabled(sectionFormProblem != nil)
                }
            }
            .padding(16)
            .frame(width: 360)
        }
        .onChange(of: model.sidebarSearchFocusTick) {
            searchFocused = true
        }
    }

    /// DSH Agent 区块是否显示（agents 能力且有条目或可添加）。
    private var dshAgentVisible: Bool {
        guard model.snapshot.capabilities.has(DshAgents.capability) else { return false }
        return !DshAgents.agents(model.snapshot.stateRaw).isEmpty
            || DshAgents.canAdd(model.snapshot.capabilities, model.snapshot.stateRaw)
    }

    /// DSH Agent 区块（macos-agents）：agents 能力门控；有条目显示行、可加时显示添加按钮。
    @ViewBuilder
    private var dshAgentSection: some View {
        let agents = DshAgents.agents(model.snapshot.stateRaw)
        if let agent = agents.first {
            Button {
                model.selectAgent(agent.id)
            } label: {
                HStack(spacing: 10) {
                    ZStack(alignment: .bottomTrailing) {
                        Image(systemName: "person.crop.circle.fill")
                            .font(.system(size: 22))
                            .foregroundStyle(Color.accentColor)
                        if DshAgents.running(model.snapshot.stateRaw, agent.id) {
                            Circle().fill(Color.accentColor).frame(width: 8, height: 8)
                        }
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(agent.name).lineLimit(1)
                        Text(I18n.tr("DSH Agent", "DSH Agent"))
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .contentShape(Rectangle())
                .background(
                    RoundedRectangle(cornerRadius: Metrics.radiusMD)
                        .fill(model.selectedAgent == agent.id ? Color.accentColor.opacity(0.12) : Color.clear)
                )
            }
            .buttonStyle(.plain)
        } else if DshAgents.canAdd(model.snapshot.capabilities, model.snapshot.stateRaw) {
            Button {
                model.addDshAgent()
            } label: {
                Label(I18n.tr("添加 DSH Agent", "Add a DSH Agent"), systemImage: "plus.circle")
                    .font(.callout)
            }
            .buttonStyle(.link)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
        }
    }

    /// 侧栏底部：新建 Bot / 新建群聊入口与已删除私有 Bot 释放（macos-bot-group-manage）。
    private var footerBar: some View {
        HStack(spacing: 10) {
            Menu {
                Button(I18n.tr("新建 Bot…", "New Bot…")) { model.manage.sheet = .newBot }
                Button(I18n.tr("新建群聊…", "New group chat…")) { model.manage.sheet = .newRoom }
                Divider()
                Button(I18n.tr("团队工作区…", "Team workspace…")) { model.manage.sheet = .folder(.team, nil) }
                Divider()
                if ImBridges.has(model.snapshot.stateRaw) {
                    Button(I18n.tr("IM 接入…", "IM bridges…")) { model.manage.sheet = .imBridges }
                }
                Button(I18n.tr("定时任务…", "Scheduled tasks…")) { openWindow(id: "tool-schedules") }
                Button(I18n.tr("用量…", "Usage…")) { openWindow(id: "tool-usage") }
            } label: {
                Image(systemName: "plus.circle.fill")
                    .font(.system(size: 16))
                    .accessibilityLabel(I18n.tr("更多操作", "More actions"))
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
            .frame(width: 34, height: 26)
            .help(I18n.tr("新建 Bot 或群聊", "New Bot or group chat"))
            if !BotManage.privateArchives(model.snapshot.stateRaw).isEmpty {
                Button {
                    model.manage.sheet = .privateArchives
                } label: {
                    Image(systemName: "lock.shield")
                        .font(.system(size: 13))
                }
                .buttonStyle(.link)
                .help(I18n.tr("已删除的私有 Bot", "Deleted private Bots"))
            }
            Spacer()
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
    }

    private var searchField: some View {
        TextField(I18n.tr("搜索名称或消息", "Search names or messages"), text: $sidebar.searchQuery)
            .textFieldStyle(.roundedBorder)
            .focused($searchFocused)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
    }

    @ViewBuilder
    private var content: some View {
        if let team = displayedTeam {
            if team.isEmpty && !isSearching {
                emptyGuide
            } else if isSearching && team.sections.allSatisfy({ $0.entries.isEmpty }) {
                noMatchHint
            } else {
                teamList(team)
            }
        } else {
            ProgressView(I18n.tr("正在同步团队…", "Syncing the team…"))
                .padding(.top, 32)
                .frame(maxWidth: .infinity)
        }
    }

    private var emptyGuide: some View {
        VStack(spacing: 8) {
            Text(I18n.tr("还没有团队成员", "No team members yet"))
                .font(.headline)
            Text(I18n.tr("在电脑端 DS-Bot 创建第一个 Chief 后，这里会显示团队列表。", "Create your first Chief in DS-Bot on the computer, and the team list will appear here."))
                .font(.callout)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
        }
        .padding(24)
        .frame(maxWidth: .infinity)
    }

    private var noMatchHint: some View {
        Text(I18n.tr("没有匹配的条目", "No matching entries"))
            .font(.callout)
            .foregroundStyle(.secondary)
            .padding(.top, 24)
            .frame(maxWidth: .infinity)
    }

    private func teamList(_ team: TeamHome.Team) -> some View {
        // 原生侧栏列表（macos-sidebar-list）：List(selection:) 自带点击与 ↑/↓ 键盘选择，
        // set 桥接 selectChatById（选中+已读+打开聊天共用既有编排）。
        List(selection: Binding(
            get: { model.sidebar.selection },
            set: { if let id = $0 { model.selectChatById(id) } }
        )) {
            ForEach(team.sections, id: \.sectionKey) { section in
                if section.id == nil {
                    Section {
                        sectionRows(section)
                    } header: {
                        sectionHeader(section)
                    }
                } else {
                    // 命名分组：系统展开箭头折叠（macos-sidebar-list），折叠状态写穿 section-save；
                    // 搜索时保持全展开便于查找（macos-prefs-appearance 既有行为）。
                    Section(isExpanded: Binding(
                        get: { isSearching ? true : !section.collapsed },
                        set: { expanded in
                            guard let id = section.id else { return }
                            sectionAct("section-save", TeamSections.Requests.collapse(id: id, collapsed: !expanded))
                        }
                    )) {
                        sectionRows(section)
                    } header: {
                        sectionHeader(section)
                    }
                }
                // 删除确认条为 List 顶层行（macos-sidebar-list 评审修复）：折叠分组的确认不被
                // Section(isExpanded:) 隐藏（旧实现在折叠分组上同样可见）。
                if deletingSection?.id == section.id {
                    deleteSectionConfirm(section)
                }
            }
        }
        .listStyle(.sidebar)
        .scrollContentBackground(.hidden)
    }

    @ViewBuilder
    private func sectionRows(_ section: TeamHome.Section) -> some View {
        // 折叠分组不渲染条目（折叠态由 Section(isExpanded:) 承担；搜索时恒展开）。
        if !section.collapsed || isSearching {
            ForEach(section.entries, id: \.id) { entry in
                entryRow(entry)
            }
        }
    }

    /// 删除分组二次确认（行内条，macos-prefs-appearance）：条目回到未分组。
    private func deleteSectionConfirm(_ section: TeamHome.Section) -> some View {
        ManageInlineConfirm(
            title: I18n.tr("删除分组「\(section.name)」？", "Delete section \"\(section.name)\"?"),
            text: I18n.tr("分组里的条目会回到未分组。", "Its entries go back to ungrouped."),
            confirmLabel: I18n.tr("删除", "Delete"),
            onConfirm: {
                if let id = section.id {
                    deletingSection = nil
                    sectionAct("section-delete", TeamSections.Requests.delete(id: id))
                }
            },
            onCancel: { deletingSection = nil }
        )
        .padding(.horizontal, 10)
    }

    @ViewBuilder
    private func sectionHeader(_ section: TeamHome.Section) -> some View {
        if section.id == nil {
            Text(section.name)
                .font(.caption.weight(.medium))
                .foregroundStyle(Color.accentColor)
                .contextMenu {
                    Button(I18n.tr("新建分组", "New Section")) { startCreatingSection() }
                }
        } else {
            // 命名分组：右键管理（macos-prefs-appearance）；拖动排序经 onDrag/onDrop + section-order。
            HStack(spacing: 4) {
                Text("\(section.name)（\(section.entries.count)）")
            }
            .font(.caption.weight(.medium))
            .foregroundStyle(Color.accentColor)
            .contentShape(Rectangle())
            .contextMenu { sectionMenu(section) }
            .onDrag { NSItemProvider(object: (section.id ?? "") as NSString) }
            .onDrop(of: [.plainText], delegate: SectionDropDelegate(target: section, model: model, act: { self.sectionAct("section-order", $0) }) )
        }
    }

    /// 分组管理菜单（macos-prefs-appearance）：重命名、上移/下移、折叠、删除（空分组二次确认）。
    @ViewBuilder
    private func sectionMenu(_ section: TeamHome.Section) -> some View {
        let ids = TeamSections.decode(model.snapshot.stateRaw).map(\.id)
        Button(I18n.tr("重命名…", "Rename…")) { beginRenaming(section) }
        Button(I18n.tr("上移", "Move Up")) {
            guard let id = section.id, let from = ids.firstIndex(of: id), from > 0 else { return }
            reorder(TeamSections.move(ids, from: from, to: from - 1))
        }
        .disabled(ids.first == section.id)
        Button(I18n.tr("下移", "Move Down")) {
            guard let id = section.id, let from = ids.firstIndex(of: id), from < ids.count - 1 else { return }
            reorder(TeamSections.move(ids, from: from, to: from + 1))
        }
        .disabled(ids.last == section.id)
        Button(section.collapsed ? I18n.tr("展开", "Expand") : I18n.tr("折叠", "Collapse")) {
            guard let id = section.id else { return }
            sectionAct("section-save", TeamSections.Requests.collapse(id: id, collapsed: !section.collapsed))
        }
        Divider()
        // 新建入口挂在具名分组菜单（未分组头也有；全部分组化后仍有入口）
        Button(I18n.tr("新建分组…", "New Section…")) { startCreatingSection() }
        Button(I18n.tr("删除分组…", "Delete Section…"), role: .destructive) { deletingSection = section }
    }

    private func reorder(_ ids: [String]) {
        sectionAct("section-order", TeamSections.Requests.order(ids))
    }

    /// section-* 写：单飞防重；成功补拉 state（sections 顺序与名称即时反映）；
    /// 失败显示服务端原因（可关闭提示条），不自动重试。
    private func sectionAct(_ endpoint: String, _ payloadJson: String) {
        let key = "section:\(endpoint):\(payloadJson)"
        guard !sectionInFlight.contains(key) else { return }
        sectionInFlight.insert(key)
        sectionError = nil
        Task {
            defer { sectionInFlight.remove(key) }
            let result = await model.chatAction(endpoint: endpoint, payloadJson: payloadJson)
            switch result {
            case .ok: await model.refreshState()
            case .botError(let code, let message):
                sectionError = BotManage.errorText(code: code, message: message)
            case .failure:
                sectionError = BotManage.errorText(code: nil, message: nil)
            }
        }
    }

    /// 条目行（macos-sidebar-list）：List 行自带点击与键盘选择，tag 供 selection 绑定。
    private func entryRow(_ entry: TeamHome.Entry) -> some View {
        let unread = sidebar.isUnread(entry)
        // List 行（macos-sidebar-list）：去 Button 包装（List 自带点击选择），tag 供 selection 与 ↑/↓。
        return entryRowContent(entry, unread: unread)
            .tag(entry.id)
            .contextMenu { entryMenu(entry) }
    }

    /// 条目右键菜单（macos-sidebar-list）：详情/设置/标记已读/置顶/移动分组/停止工作（复用既有端点）。
    @ViewBuilder
    private func entryMenu(_ entry: TeamHome.Entry) -> some View {
        switch entry.kind {
        case .bot:
            Button(I18n.tr("详情", "Details")) {
                model.selectChatById(entry.id)
                model.manage.inspectorTab = .detail
            }
            Button(I18n.tr("设置…", "Settings…")) {
                model.selectChatById(entry.id)
                model.manage.sheet = .botSettings(entry.id)
            }
        case .room:
            Button(I18n.tr("群设置", "Group settings")) {
                model.selectChatById(entry.id)
                model.manage.inspectorTab = .detail
            }
        }
        Button(I18n.tr("标记已读", "Mark as Read")) {
            model.selectChatById(entry.id)
        }
        Button(entry.pinned ? I18n.tr("取消置顶", "Unpin") : I18n.tr("置顶", "Pin")) {
            model.manage.write(
                key: "\(entry.id):pinned",
                endpoint: "set-flags",
                payloadJson: BotManage.Requests.setFlag(entry.id, "pinned", !entry.pinned),
                effect: nil
            )
        }
        Menu(I18n.tr("移动分组", "Move to Section")) {
            Button(I18n.tr("未分组", "Ungrouped")) {
                sectionAct("section-move", TeamSections.Requests.moveEntry(entryId: entry.id, sectionId: nil))
            }
            ForEach(TeamSections.decode(model.snapshot.stateRaw), id: \.id) { section in
                Button(section.name) {
                    sectionAct("section-move", TeamSections.Requests.moveEntry(entryId: entry.id, sectionId: section.id))
                }
            }
        }
        if entry.working {
            // 停止按右键的条目直发（macos-sidebar-list 评审修复）：不依赖当前选中聊天。
            Button(I18n.tr("停止工作", "Stop Work")) {
                Task { @MainActor in
                    switch entry.kind {
                    case .bot:
                        _ = await model.chatAction(endpoint: "stop-member-work", payloadJson: BotChatApi.stopPayload(botId: entry.id))
                    case .room:
                        _ = await model.chatAction(endpoint: "stop-room-work", payloadJson: RoomChat.stopRoomWork(roomId: entry.id))
                    }
                    await model.refreshState()
                }
            }
        }
    }

    private func entryRowContent(_ entry: TeamHome.Entry, unread: Bool) -> some View {
        HStack(spacing: 10) {
            // 照片头像（macos-sidebar-list）：无照片回退 Bot 颜色圈。
            ZStack(alignment: .bottomTrailing) {
                AvatarPhotoThumb(photo: entry.avatar, color: entry.color, size: 30)
                // 工作指示：图标形状区分（不只靠颜色，macos-sidebar-list）。
                if entry.working {
                    Image(systemName: "smallcircle.filled.circle")
                        .font(.system(size: 9))
                        .foregroundStyle(Color.accentColor)
                        .offset(x: 3, y: 3)
                }
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Text(entry.name)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    if entry.isMain {
                        tag(I18n.tr("主", "Main"))
                    }
                    if entry.isPrivate {
                        tag(I18n.tr("私有", "Private"))
                    }
                    ForEach(entry.pendingKinds, id: \.self) { kind in
                        pendingTag(kind)
                    }
                }
                if let preview = entry.preview {
                    Text(preview.text)
                        .font(.caption)
                        .foregroundStyle(preview.waiting ? Color.accentColor : Color.secondary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
            }
            Spacer(minLength: 0)
            if unread {
                Circle()
                    .fill(Color.accentColor)
                    .frame(width: 8, height: 8)
                    .accessibilityLabel(I18n.tr("未读", "Unread"))
            }
        }
        .padding(.horizontal, 2)
        .padding(.vertical, 2)
    }

    private func tag(_ text: String) -> some View {
        Text(" \(text)")
            .font(.caption2)
            .foregroundStyle(.secondary)
    }

    /// 待办行内提示（needs-you-summary 行内化）：审批/提问/卡片，强调色。
    private func pendingTag(_ kind: TeamHome.PendingItem.Kind) -> some View {
        Text(" \(pendingLabel(kind))")
            .font(.caption2.weight(.medium))
            .foregroundStyle(Color.accentColor)
    }

    private func pendingLabel(_ kind: TeamHome.PendingItem.Kind) -> String {
        switch kind {
        case .approval: return I18n.tr("审批", "Approval")
        case .question: return I18n.tr("提问", "Question")
        case .view: return I18n.tr("卡片", "Card")
        }
    }
}

private extension TeamHome.Section {
    /// 分组标识：未分组与具名分组区分（未分组 id 为 nil）。
    var sectionKey: String {
        id ?? "ungrouped:\(name)"
    }
}

/// 窗口内提醒横幅（in-app-notice-banner）：来源·类型：摘要，点按进入对应聊天，
/// 约 8 秒自动收起（由父视图按 banner.id 计时）。
struct NoticeBannerView: View {
    let text: String
    let onTap: () -> Void

    var body: some View {
        Button(action: onTap) {
            HStack(spacing: 10) {
                Image(systemName: "bell.badge.fill")
                    .foregroundStyle(Color.accentColor)
                Text(text)
                    .font(.callout)
                    .lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .multilineTextAlignment(.leading)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .background(Color.accentColor.opacity(0.1))
    }
}


// MARK: - 分组表单与拖动排序（macos-prefs-appearance）

extension TeamSidebarView {
    var sectionFormPresented: Binding<Bool> {
        Binding(
            get: { renamingSection != nil || creatingSection },
            set: { shown in
                if !shown {
                    renamingSection = nil
                    creatingSection = false
                    creatingText = ""
                    renamingText = ""
                }
            }
        )
    }

    var sectionFormProblem: String? {
        let sections = TeamSections.decode(model.snapshot.stateRaw)
        if renamingSection == nil {
            // 新建：清洗后为空可以（服务端取「New section」）
            guard !TeamSections.clean(creatingText).isEmpty else { return nil }
            return TeamSections.nameProblem(sections: sections, name: creatingText)
        }
        // 重命名：空串必须报错（服务端拒绝空名）
        return TeamSections.nameProblem(sections: sections, name: renamingText, selfId: renamingSection?.id)
    }

    func startCreatingSection() {
        renamingSection = nil
        creatingText = ""
        creatingSection = true
    }

    func applySectionForm() {
        // 双提交防护：任一途径触发后状态清零，再次进入直接返回（避免远端多建空分组）
        guard sectionFormProblem == nil else { return }
        if let section = renamingSection, let id = section.id {
            if TeamSections.clean(renamingText) != section.name {
                sectionAct("section-save", TeamSections.Requests.rename(id: id, name: renamingText))
            }
        } else if creatingSection {
            sectionAct("section-save", TeamSections.Requests.create(creatingText))
        }
        renamingSection = nil
        creatingSection = false
        creatingText = ""
        renamingText = ""
    }

    /// 菜单里发起重命名：进入表单。
    func beginRenaming(_ section: TeamHome.Section) {
        creatingSection = false
        renamingText = section.name
        renamingSection = section
    }
}

/// 分组拖动排序（macos-prefs-appearance）：松手（performDrop）时单次计算新顺序并提交
/// section-order——悬停经过不发请求（避免多次改写与取消时远端已被改动），对齐 Android 松手一次提交。
struct SectionDropDelegate: DropDelegate {
    let target: TeamHome.Section
    let model: AppSessionModel
    let act: (String) -> Void

    func dropEntered(info: DropInfo) {}

    func performDrop(info: DropInfo) -> Bool {
        guard let targetId = target.id,
              let provider = info.itemProviders(for: [.plainText]).first else { return true }
        provider.loadObject(ofClass: NSString.self) { object, _ in
            guard let dragged = object as? String, !dragged.isEmpty, dragged != targetId else { return }
            Task { @MainActor in
                let ids = TeamSections.decode(model.snapshot.stateRaw).map(\.id)
                guard let from = ids.firstIndex(of: dragged), let to = ids.firstIndex(of: targetId), from != to else { return }
                act(TeamSections.Requests.order(TeamSections.move(ids, from: from, to: to)))
            }
        }
        return true
    }

    func dropUpdated(info: DropInfo) -> DropProposal? {
        DropProposal(operation: .move)
    }
}
