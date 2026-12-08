import DshCore
import SwiftUI

/// 团队侧栏（macos-team-sidebar-shell）：与网页端 DS Bot 左栏一致的自绘单列——顶部一行「DS Bot」
/// 与圆形图标钮（搜索、新建、收起侧栏）、搜索框（⌘K 聚焦）、主 Bot 名片、未分组在前与具名分组
/// 在后的分组头和条目行（形象头像、14 点名称、13 点单行摘要、强调色未读点、橙色待处理点、
/// 绿色工作状态点）、底部圆形入口。列容器仍是 NavigationSplitView 的侧栏列（拖动调宽、窗口
/// 收窄自动收起、窗口状态记忆沿用），只替换列内内容与背景。
/// 数据来自快照组装好的 `TeamHome.Team`，本视图无网络逻辑。
struct TeamSidebarView: View {
    @Bindable var model: AppSessionModel
    let chrome: WindowChromeModel
    @Environment(\.openSettings) private var openSettings
    @Environment(\.openWindow) private var openWindow
    @Environment(\.colorScheme) private var colorScheme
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
    /// 列表焦点：侧栏获得焦点时 ↑/↓ 在条目间移动选中。
    @FocusState private var listFocused: Bool

    init(model: AppSessionModel, chrome: WindowChromeModel) {
        self.model = model
        self.chrome = chrome
        self.sidebar = model.sidebar
    }

    /// 当前团队主题调色板（侧栏底色与文字色由它派生）。
    private var palette: TeamPrefs.Palette {
        TeamPrefs.currentPalette(model.snapshot.stateRaw, dark: colorScheme == .dark)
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
        let palette = palette
        VStack(spacing: 0) {
            topBar(palette)
            searchField(palette)
            content(palette)
            if dshAgentVisible {
                Divider().overlay(Surface.hairline(palette))
                dshAgentSection(palette)
            }
            Divider().overlay(Surface.hairline(palette))
            footerBar(palette)
        }
        .font(TypeScale.listName)
        .foregroundStyle(Surface.ink(palette))
        // 以主题色实底盖住系统侧栏材质（网页端左栏为实色）；右侧一条发丝线。
        .background(Surface.sidebarFill(palette).ignoresSafeArea())
        .overlay(alignment: .trailing) {
            Rectangle().fill(Surface.hairline(palette)).frame(width: 1)
        }
        // 分组新建/重命名（macos-prefs-appearance）：条件呈现的单 sheet + 键入确认
        .sheet(isPresented: sectionFormPresented) {
            VStack(alignment: .leading, spacing: 10) {
                Text(renamingSection == nil ? I18n.tr("新建分组", "New Section") : I18n.tr("重命名分组", "Rename Section"))
                    .font(.headline)
                TextField(I18n.tr("分组名称", "Section name"), text: renamingSection == nil ? $creatingText : $renamingText)
                    .textFieldStyle(.roundedBorder)
                if let problem = sectionFormProblem {
                    Text(problem).font(TypeScale.caption).foregroundStyle(.red)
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

    // MARK: - 顶部一行与搜索框

    /// 顶部一行（网页端 .bt-side-top，高 52）：应用名在左，圆形图标钮在右。
    private func topBar(_ palette: TeamPrefs.Palette) -> some View {
        HStack(spacing: 2) {
            Text("DS Bot")
                .font(TypeScale.brand)
                .foregroundStyle(Surface.ink(palette))
                .padding(.leading, 4)
            Spacer()
            SidebarRoundButton(systemImage: "magnifyingglass", palette: palette, help: I18n.tr("搜索聊天", "Search Chats")) {
                searchFocused = true
            }
            SidebarRoundMenu(systemImage: "plus", palette: palette, help: I18n.tr("新建", "New")) {
                Button(I18n.tr("新建 Bot…", "New Bot…")) { model.manage.sheet = .newBot }
                Button(I18n.tr("新建群聊…", "New group chat…")) { model.manage.sheet = .newRoom }
                Divider()
                Button(I18n.tr("新建分组…", "New Section…")) { startCreatingSection() }
            }
            SidebarRoundButton(systemImage: "sidebar.leading", palette: palette, help: I18n.tr("收起侧栏", "Hide Sidebar")) {
                chrome.toggleSidebar()
            }
        }
        .padding(.horizontal, Metrics.spaceXS)
        .frame(height: 52)
    }

    private func searchField(_ palette: TeamPrefs.Palette) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 12))
                .foregroundStyle(Surface.inkTertiary(palette))
            TextField(I18n.tr("搜索名称或消息", "Search names or messages"), text: $sidebar.searchQuery)
                .textFieldStyle(.plain)
                .font(TypeScale.listName)
                .focused($searchFocused)
            if !sidebar.searchQuery.isEmpty {
                Button {
                    sidebar.searchQuery = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(Surface.inkTertiary(palette))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(I18n.tr("清除搜索", "Clear search"))
            }
        }
        .padding(.horizontal, Metrics.spaceSM)
        .padding(.vertical, 6)
        .background(RoundedRectangle(cornerRadius: Metrics.radiusMD).fill(Surface.hoverFill(palette)))
        .padding(.horizontal, Metrics.spaceXS)
        .padding(.bottom, Metrics.spaceXS)
    }

    /// DSH Agent 区块是否显示（agents 能力且有条目或可添加）。
    private var dshAgentVisible: Bool {
        guard model.snapshot.capabilities.has(DshAgents.capability) else { return false }
        return !DshAgents.agents(model.snapshot.stateRaw).isEmpty
            || DshAgents.canAdd(model.snapshot.capabilities, model.snapshot.stateRaw)
    }

    // MARK: - 列表内容

    @ViewBuilder
    private func content(_ palette: TeamPrefs.Palette) -> some View {
        if let team = displayedTeam {
            if team.isEmpty && !isSearching {
                ScrollView {
                    emptyGuide.frame(maxWidth: .infinity)
                }
            } else if isSearching && team.sections.allSatisfy({ $0.entries.isEmpty }) {
                ScrollView {
                    noMatchHint.frame(maxWidth: .infinity)
                }
            } else {
                teamList(team, palette)
            }
        } else {
            ProgressView(I18n.tr("正在同步团队…", "Syncing the team…"))
                .font(TypeScale.secondary)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    private var emptyGuide: some View {
        VStack(spacing: Metrics.spaceSM) {
            Text(I18n.tr("还没有团队成员", "No team members yet"))
                .font(TypeScale.listName.weight(.semibold))
            Text(I18n.tr("在电脑端 DS-Bot 创建第一个 Chief 后，这里会显示团队列表。", "Create your first Chief in DS-Bot on the computer, and the team list will appear here."))
                .font(TypeScale.secondary)
                .foregroundStyle(Surface.inkSecondary(palette))
                .multilineTextAlignment(.center)
        }
        .padding(Metrics.spaceXXL)
    }

    private var noMatchHint: some View {
        Text(I18n.tr("没有匹配的条目", "No matching entries"))
            .font(TypeScale.secondary)
            .foregroundStyle(Surface.inkSecondary(palette))
            .padding(.top, Metrics.spaceXXL)
    }

    /// 主 Bot 名片的条目：第一个 Main Bot（与网页端一致，名片在上、不再在分组里重复成行）。
    private func tileEntry(in team: TeamHome.Team) -> TeamHome.Entry? {
        team.sections.flatMap(\.entries).first { $0.kind == .bot && $0.isMain }
    }

    private func teamList(_ team: TeamHome.Team, _ palette: TeamPrefs.Palette) -> some View {
        let tile = tileEntry(in: team)
        return ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if let sectionError {
                    ManageNoticeLine(text: sectionError) { self.sectionError = nil }
                        .padding(.horizontal, Metrics.spaceXS)
                        .padding(.bottom, Metrics.spaceXS)
                }
                if let tile, !isSearching {
                    mainTile(tile, palette)
                        .padding(.horizontal, Metrics.spaceXS)
                        .padding(.vertical, Metrics.spaceSM)
                }
                ForEach(team.sections, id: \.sectionKey) { section in
                    // 名片上的主 Bot 不再在分组里成行。
                    let entries = section.entries.filter { $0.id != tile?.id }
                    if !entries.isEmpty || section.id != nil {
                        sectionHeader(section, shown: entries.count, palette)
                            .padding(.horizontal, Metrics.spaceXS)
                        if !section.collapsed || isSearching {
                            ForEach(entries, id: \.id) { entry in
                                entryRow(entry, palette).padding(.horizontal, Metrics.spaceXS)
                            }
                        }
                        // 删除确认条只属于被选中删除的那个具名分组（未分组 id 为 nil，永不匹配）。
                        if let deleting = deletingSection, let id = section.id, deleting.id == id {
                            deleteSectionConfirm(section)
                        }
                    }
                }
            }
            .padding(.bottom, Metrics.spaceXS)
        }
        .focusable()
        .focusEffectDisabled()
        .focused($listFocused)
        .onKeyPress(.downArrow) {
            moveSelection(by: 1)
            return .handled
        }
        .onKeyPress(.upArrow) {
            moveSelection(by: -1)
            return .handled
        }
    }

    /// 主 Bot 名片（网页端 .bt-tile）：形象头像、名称与角色标签；有待处理项且未选中时右上角橙色点。
    private func mainTile(_ entry: TeamHome.Entry, _ palette: TeamPrefs.Palette) -> some View {
        let selected = model.selectedAgent == nil && sidebar.selection == entry.id
        return Button {
            listFocused = true
            model.selectChatById(entry.id)
        } label: {
            VStack(spacing: 4) {
                BotAvatar(look: entry.look, size: 60)
                    .overlay(alignment: .bottomTrailing) {
                        Image(systemName: "star.fill")
                            .font(.system(size: 14))
                            .foregroundStyle(Color.yellow)
                            .padding(2)
                            .background(Circle().fill(Surface.sidebarFill(palette)))
                            .offset(x: 4, y: 2)
                            .accessibilityLabel(I18n.tr("主", "Main"))
                    }
                Text(entry.name)
                    .font(TypeScale.secondaryStrong)
                    .foregroundStyle(Surface.ink(palette))
                    .lineLimit(1)
                if let role = entry.role, !role.isEmpty {
                    Text(role)
                        .font(TypeScale.micro)
                        .foregroundStyle(Surface.inkSecondary(palette))
                        .lineLimit(1)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(Capsule().fill(Surface.ink(palette).opacity(0.06)))
                }
            }
            .padding(.horizontal, Metrics.spaceSM)
            .padding(.vertical, 6)
            .background(
                RoundedRectangle(cornerRadius: Metrics.radiusXL)
                    .fill(selected ? Surface.activeFill(palette) : Color.clear)
            )
            .overlay(alignment: .topTrailing) {
                if !entry.pendingKinds.isEmpty, !selected {
                    Circle().fill(Surface.pendingDot).frame(width: 8, height: 8).offset(x: -4, y: 6)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .contextMenu { entryMenu(entry) }
        .accessibilityAddTraits(selected ? [.isSelected] : [])
        .frame(maxWidth: .infinity)
    }

    /// 分组头（网页端 .bt-sec-head，高 30）：具名分组带折叠箭头、名称与条数，右键管理、拖动排序；
    /// 未分组为固定分组——没有箭头，也不提供删除。
    @ViewBuilder
    private func sectionHeader(_ section: TeamHome.Section, shown: Int, _ palette: TeamPrefs.Palette) -> some View {
        let expanded = isSearching || !section.collapsed
        HStack(spacing: 6) {
            if let id = section.id {
                Button {
                    sectionAct("section-save", TeamSections.Requests.collapse(id: id, collapsed: !section.collapsed))
                } label: {
                    Image(systemName: expanded ? "chevron.down" : "chevron.right")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(Surface.inkTertiary(palette))
                        .frame(width: 16, height: 16)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(expanded ? I18n.tr("折叠", "Collapse") : I18n.tr("展开", "Expand"))
            }
            Text(section.name)
                .font(TypeScale.captionStrong)
                .foregroundStyle(Surface.inkSecondary(palette))
                .lineLimit(1)
            Text("\(shown)")
                .font(TypeScale.caption)
                .foregroundStyle(Surface.inkTertiary(palette))
            Spacer(minLength: 0)
        }
        .padding(.leading, section.id == nil ? 10 : Metrics.spaceXS)
        .padding(.trailing, Metrics.spaceSM)
        .frame(height: 30)
        .contentShape(Rectangle())
        .contextMenu {
            if section.id == nil {
                Button(I18n.tr("新建分组…", "New Section…")) { startCreatingSection() }
            } else {
                sectionMenu(section)
            }
        }
        .onDrag {
            // 未分组固定在首位，不参与拖动排序。
            NSItemProvider(object: (section.id ?? "") as NSString)
        }
        .onDrop(
            of: [.plainText],
            delegate: SectionDropDelegate(target: section, model: model, act: { self.sectionAct("section-order", $0) })
        )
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
        .padding(.horizontal, Metrics.spaceSM)
    }

    /// 分组管理菜单（macos-prefs-appearance）：重命名、上移/下移、折叠、删除（二次确认）。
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

    // MARK: - 条目行

    /// 条目行（网页端 .bt-row，高 54、12 圆角）：点按选中；右键菜单沿用既有端点。
    private func entryRow(_ entry: TeamHome.Entry, _ palette: TeamPrefs.Palette) -> some View {
        SidebarRow(
            selected: model.selectedAgent == nil && sidebar.selection == entry.id,
            palette: palette,
            action: {
                listFocused = true
                model.selectChatById(entry.id)
            }
        ) {
            entryRowContent(entry, unread: sidebar.isUnread(entry), palette: palette)
        }
        .contextMenu { entryMenu(entry) }
    }

    /// 条目内容：头像（照片优先，否则形象；群聊为成员头像堆叠）与工作状态点、名称与标签、
    /// 单行摘要、未读点。
    private func entryRowContent(_ entry: TeamHome.Entry, unread: Bool, palette: TeamPrefs.Palette) -> some View {
        let needsYou = !entry.pendingKinds.isEmpty
        return HStack(spacing: Metrics.spaceSM) {
            ZStack(alignment: .bottomTrailing) {
                sidebarAvatar(entry, size: Metrics.sidebarAvatar)
                if entry.working {
                    // 工作指示：绿色并带外圈（形状与未读点区分，不只靠颜色，macos-sidebar-list）。
                    Image(systemName: "smallcircle.filled.circle")
                        .font(.system(size: 11))
                        .foregroundStyle(Surface.workingDot)
                        .offset(x: 3, y: 3)
                        .accessibilityLabel(I18n.tr("工作中", "Working"))
                }
            }
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 4) {
                    Text(entry.name)
                        .font(TypeScale.listName)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    if entry.isMain {
                        tag(I18n.tr("主", "Main"), palette: palette)
                    }
                    if entry.isPrivate {
                        tag(I18n.tr("私有", "Private"), palette: palette)
                    }
                }
                .frame(height: 20)
                Text(summary(of: entry, needsYou: needsYou))
                    .font(TypeScale.secondary)
                    .foregroundStyle(needsYou ? AppSemantic.warning.fg : Surface.inkSecondary(palette))
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(height: 18)
            }
            Spacer(minLength: 0)
            if unread {
                // 未读点：强调色，外圈留出侧栏底色（网页端 .bt-dot）。
                Circle()
                    .fill(Color.accentColor)
                    .frame(width: 8, height: 8)
                    .overlay(Circle().strokeBorder(Surface.sidebarFill(palette), lineWidth: 1.5))
                    .accessibilityLabel(I18n.tr("未读", "Unread"))
            }
        }
        .padding(.horizontal, Metrics.spaceSM)
    }

    /// 单行摘要：有待处理项时以「等你处理」开头并按警示色显示，其余取最近一条消息摘要。
    private func summary(of entry: TeamHome.Entry, needsYou: Bool) -> String {
        let base = entry.preview?.text ?? entry.lastSummary ?? ""
        guard needsYou else { return base }
        return base.isEmpty ? I18n.tr("等你处理", "Needs you") : I18n.tr("等你处理", "Needs you") + " · " + base
    }

    /// 条目头像：Bot 用形象/照片，群聊用成员头像堆叠（外观取团队外观表）。
    @ViewBuilder
    private func sidebarAvatar(_ entry: TeamHome.Entry, size: CGFloat) -> some View {
        if entry.kind == .room {
            let looks = entry.members.compactMap { model.snapshot.team?.looks[$0] }
            RoomAvatar(looks: looks, overflow: max(entry.members.count - looks.count, 0), size: size)
        } else {
            BotAvatar(look: entry.look, size: size)
        }
    }

    /// 条目右键菜单（macos-sidebar-list）：详情/设置/标记已读/置顶/移动分组/停止工作（复用既有端点）。
    @ViewBuilder
    private func entryMenu(_ entry: TeamHome.Entry) -> some View {
        switch entry.kind {
        case .bot:
            Button(I18n.tr("详情", "Details")) {
                model.selectChatById(entry.id)
                chrome.inspectorVisible = true
                model.manage.inspectorTab = .detail
            }
            Button(I18n.tr("设置…", "Settings…")) {
                model.selectChatById(entry.id)
                model.manage.sheet = .botSettings(entry.id)
            }
        case .room:
            Button(I18n.tr("群设置", "Group settings")) {
                model.selectChatById(entry.id)
                chrome.inspectorVisible = true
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

    /// 键盘 ↑/↓：在当前可见的条目间移动选中（名片、未折叠分组里的条目）。
    private func moveSelection(by delta: Int) {
        guard let team = displayedTeam else { return }
        var ids: [String] = []
        if let tile = tileEntry(in: team), !isSearching { ids.append(tile.id) }
        for section in team.sections where !section.collapsed || isSearching {
            ids.append(contentsOf: section.entries.map(\.id))
        }
        let unique = Array(Set(ids)).sorted { ids.firstIndex(of: $0)! < ids.firstIndex(of: $1)! }
        guard !unique.isEmpty else { return }
        let current = unique.firstIndex(of: sidebar.selection ?? "")
        let next: Int
        if let current {
            next = min(max(current + delta, 0), unique.count - 1)
        } else {
            next = delta > 0 ? 0 : unique.count - 1
        }
        guard next != current else { return }
        model.selectChatById(unique[next])
    }

    private func tag(_ text: String, palette: TeamPrefs.Palette) -> some View {
        Text(text)
            .font(TypeScale.micro)
            .foregroundStyle(Surface.inkSecondary(palette))
            .padding(.horizontal, 5)
            .padding(.vertical, 1)
            .background(Capsule().fill(Surface.ink(palette).opacity(0.06)))
    }

    // MARK: - DSH Agent 区块与底部入口

    /// DSH Agent 区块（macos-agents）：agents 能力门控；有条目显示行、可加时显示添加入口。
    @ViewBuilder
    private func dshAgentSection(_ palette: TeamPrefs.Palette) -> some View {
        let agents = DshAgents.agents(model.snapshot.stateRaw)
        VStack(alignment: .leading, spacing: 0) {
            Text(I18n.tr("DSH Agent", "DSH Agent"))
                .font(TypeScale.captionStrong)
                .foregroundStyle(Surface.inkSecondary(palette))
                .padding(.leading, 10)
                .frame(height: 26)
            ForEach(agents.prefix(2), id: \.id) { agent in
                SidebarRow(
                    selected: model.selectedAgent == agent.id,
                    palette: palette,
                    action: {
                        listFocused = true
                        model.selectAgent(agent.id)
                    }
                ) {
                    HStack(spacing: Metrics.spaceSM) {
                        // Agent 没有形象字段：按 id 取默认形象与颜色。
                        BotAvatar(look: AvatarShapes.lookOf(botId: agent.id, avatar: nil, color: nil), size: 30)
                        Text(agent.name)
                            .font(TypeScale.listName)
                            .lineLimit(1)
                        Spacer(minLength: 0)
                        if DshAgents.running(model.snapshot.stateRaw, agent.id) {
                            Circle().fill(Surface.workingDot).frame(width: 8, height: 8)
                                .accessibilityLabel(I18n.tr("工作中", "Working"))
                        }
                    }
                    .padding(.horizontal, Metrics.spaceSM)
                    .frame(height: 44)
                }
                .padding(.horizontal, Metrics.spaceXS)
            }
            if DshAgents.canAdd(model.snapshot.capabilities, model.snapshot.stateRaw) {
                Button(I18n.tr("添加 DSH Agent", "Add a DSH Agent")) {
                    model.addDshAgent()
                }
                .font(TypeScale.caption)
                .buttonStyle(.link)
                .padding(.horizontal, Metrics.spaceMD)
                .padding(.vertical, Metrics.spaceXS - 2)
            }
        }
        .padding(.vertical, Metrics.spaceXS)
    }

    /// 底部圆形入口（macos-bot-group-manage）：设置、新建、团队工作区 / IM 接入 / 定时任务 / 用量 /
    /// 已删除私有 Bot。
    private func footerBar(_ palette: TeamPrefs.Palette) -> some View {
        HStack(spacing: Metrics.spaceSM) {
            SidebarRoundButton(systemImage: "gearshape", palette: palette, help: I18n.tr("设置…", "Settings…")) {
                openSettings()
            }
            SidebarRoundMenu(systemImage: "plus", palette: palette, help: I18n.tr("新建", "New")) {
                Button(I18n.tr("新建 Bot…", "New Bot…")) { model.manage.sheet = .newBot }
                Button(I18n.tr("新建群聊…", "New group chat…")) { model.manage.sheet = .newRoom }
                Divider()
                Button(I18n.tr("新建分组…", "New Section…")) { startCreatingSection() }
            }
            SidebarRoundMenu(systemImage: "ellipsis", palette: palette, help: I18n.tr("更多操作", "More actions")) {
                Button(I18n.tr("团队工作区…", "Team workspace…")) { model.manage.sheet = .folder(.team, nil) }
                if ImBridges.has(model.snapshot.stateRaw) {
                    Button(I18n.tr("IM 接入…", "IM bridges…")) { model.manage.sheet = .imBridges }
                }
                Button(I18n.tr("定时任务…", "Scheduled tasks…")) { openWindow(id: "tool-schedules") }
                Button(I18n.tr("用量…", "Usage…")) { openWindow(id: "tool-usage") }
                if !BotManage.privateArchives(model.snapshot.stateRaw).isEmpty {
                    Divider()
                    Button(I18n.tr("已删除的私有 Bot…", "Deleted private Bots…")) { model.manage.sheet = .privateArchives }
                }
            }
            Spacer()
        }
        .padding(.horizontal, Metrics.spaceSM)
        .padding(.vertical, Metrics.spaceXS + 2)
    }
}

/// 侧栏条目行外壳（网页端 .bt-row）：54 点高、12 圆角；悬停与选中有底色。
struct SidebarRow<Label: View>: View {
    let selected: Bool
    let palette: TeamPrefs.Palette
    let action: () -> Void
    @ViewBuilder let label: () -> Label
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            label()
                .frame(maxWidth: .infinity, alignment: .leading)
                .frame(height: Metrics.sidebarRowHeight)
                .background(
                    RoundedRectangle(cornerRadius: Metrics.radiusLG)
                        .fill(selected ? Surface.activeFill(palette) : (hovering ? Surface.hoverFill(palette) : Color.clear))
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityAddTraits(selected ? [.isSelected] : [])
    }
}

/// 侧栏圆形图标钮的图形（30 点，悬停有底色）。
struct SidebarIconGlyph: View {
    let systemImage: String
    let palette: TeamPrefs.Palette
    var highlighted = false

    var body: some View {
        Image(systemName: systemImage)
            .font(.system(size: 13, weight: .medium))
            .foregroundStyle(Surface.inkSecondary(palette))
            .frame(width: 30, height: 30)
            .background(Circle().fill(highlighted ? Surface.hoverFill(palette) : Color.clear))
            .contentShape(Circle())
    }
}

/// 侧栏圆形图标钮。
struct SidebarRoundButton: View {
    let systemImage: String
    let palette: TeamPrefs.Palette
    var help: String = ""
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            SidebarIconGlyph(systemImage: systemImage, palette: palette, highlighted: hovering)
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help(help)
        .accessibilityLabel(help)
    }
}

/// 侧栏圆形图标菜单（点按展开菜单）。
struct SidebarRoundMenu<Content: View>: View {
    let systemImage: String
    let palette: TeamPrefs.Palette
    var help: String = ""
    @ViewBuilder let content: () -> Content
    @State private var hovering = false

    var body: some View {
        Menu {
            content()
        } label: {
            SidebarIconGlyph(systemImage: systemImage, palette: palette, highlighted: hovering)
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .onHover { hovering = $0 }
        .help(help)
        .accessibilityLabel(help)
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
                    .font(TypeScale.secondary)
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
