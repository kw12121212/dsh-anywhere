import DshCore
import Observation
import SwiftUI

// MARK: - 密钥与连接器（macos-secrets-connectors）

/// 「密钥与连接器」分页：分段 密钥/连接器。密钥页增删改（值不回显）；连接器页按鉴权类型连接、
/// 断开、重试、取消、登录码、客户端配置、导入扫描与邮箱管理。写经 secret-*/connector-*/mail-*，
/// 成功后补拉 state；被拒显示服务端原因；key/token/授权码只进请求体。
struct SecretsConnectorsView: View {
    @Bindable var model: AppSessionModel
    @State private var section = 0

    var body: some View {
        VStack(spacing: 0) {
            Picker("", selection: $section) {
                Text(I18n.tr("密钥", "Keys")).tag(0)
                Text(I18n.tr("连接器", "Connectors")).tag(1)
            }
            .pickerStyle(.segmented)
            .padding(.horizontal, 12)
            .padding(.top, 8)
            Divider().padding(.top, 6)
            if section == 0 {
                SecretsListView(model: model)
            } else if ConnectorSettings.has(model.snapshot.stateRaw) {
                NavigationStack {
                    ConnectorsListView(model: model)
                }
            } else {
                VStack {
                    Text(I18n.tr("此远端没有连接器。", "This server does not offer connectors."))
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
    }
}

// MARK: - 密钥页

private struct SecretsListView: View {
    @Bindable var model: AppSessionModel
    @State private var error: String?
    @State private var info: String?
    @State private var inFlight: Set<String> = []
    @State private var adding = false
    @State private var newName = ""
    @State private var newValue = ""
    @State private var newPurpose = ""
    @State private var newAllMode = true
    @State private var newPicked: Set<String> = []
    @State private var replacing: SecretsSettings.Entry?
    @State private var replaceValue = ""
    @State private var replacingSaved = false
    @State private var confirmingDelete: SecretsSettings.Entry?
    @State private var confirmingStore: String?
    @State private var passphrase = ""
    @State private var passphrase2 = ""

    private var state: JsonObject? { model.snapshot.stateRaw }
    private var entries: [SecretsSettings.Entry] {
        SecretsSettings.entries(state) ?? []
    }
    private var bots: [SecretsSettings.BotRef] {
        SecretsSettings.bots(state)
    }
    private var now: Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

    var body: some View {
        Form {
            if !SecretsSettings.hasSecrets(state) {
                Section { Text(I18n.tr("此远端没有密钥设置。", "This server does not offer key settings.")).foregroundStyle(.secondary) }
            } else {
                storeSection
                if let error { Section { Text(error).foregroundStyle(.red) } }
                if let info { Section { Text(info).foregroundStyle(.secondary) } }
                Section(I18n.tr("密钥 · \(entries.count)", "Keys · \(entries.count)")) {
                    Button(I18n.tr("＋ 新增密钥", "+ Add a key")) { adding = true }
                    ForEach(entries, id: \.name) { entry in
                        entryRow(entry)
                    }
                    if entries.isEmpty {
                        Text(I18n.tr("还没有密钥", "No keys yet")).foregroundStyle(.secondary)
                    }
                }
            }
        }
        .formStyle(.grouped)
        .frame(minWidth: 560, minHeight: 520)
        .sheet(isPresented: Binding(
            get: { adding || replacing != nil },
            set: { if !$0 { adding = false; replacing = nil; newValue = ""; replaceValue = "" } }
        )) {
            if replacing != nil {
                replaceSheet
            } else {
                addSheet
            }
        }
    }

    // ---- 存储加密卡 ----

    @ViewBuilder
    private var storeSection: some View {
        if let store = SecretsSettings.storeStatus(state) {
            Section(I18n.tr("存储", "Storage")) {
                Text(SecretsSettings.storeModeLabel(store)).font(.callout.weight(.medium))
                Text(SecretsSettings.storeDescription(store)).font(.caption).foregroundStyle(.secondary)
                if store.locked {
                    SecureField(I18n.tr("口令", "Passphrase"), text: $passphrase)
                    Button(I18n.tr("解锁", "Unlock")) {
                        act("secrets:unlock", "secret-unlock", SecretsSettings.Requests.unlock(passphrase)) { passphrase = "" }
                    }
                    .disabled(SecretsSettings.passphraseProblem(passphrase) != nil || busy("secrets:unlock"))
                } else if !store.isEncrypted {
                    SecureField(I18n.tr("设置口令", "Set a passphrase"), text: $passphrase)
                    SecureField(I18n.tr("再输入一次", "Repeat it"), text: $passphrase2)
                    if let p = SecretsSettings.encryptProblem(passphrase, passphrase2) {
                        Text(p).font(.caption).foregroundStyle(.red)
                    }
                    Button(I18n.tr("开启加密", "Turn on encryption")) {
                        act("secrets:encrypt", "secret-encrypt", SecretsSettings.Requests.encrypt(passphrase)) {
                            passphrase = ""
                            passphrase2 = ""
                        }
                    }
                    .disabled(SecretsSettings.encryptProblem(passphrase, passphrase2) != nil || busy("secrets:encrypt"))
                } else {
                    SecureField(I18n.tr("口令", "Passphrase"), text: $passphrase)
                    if let p = SecretsSettings.passphraseProblem(passphrase), !passphrase.isEmpty {
                        Text(p).font(.caption).foregroundStyle(.red)
                    }
                    if confirmingStore == "decrypt" {
                        // 口令合法后点关闭弹确认，确认即发送（取消回到输入）
                        ManageInlineConfirm(
                            title: I18n.tr("关闭加密？", "Turn off encryption?"),
                            text: I18n.tr("密钥将以明文保存在磁盘上。", "Keys will be stored on disk without encryption."),
                            confirmLabel: I18n.tr("关闭", "Turn off"),
                            onConfirm: {
                                confirmingStore = nil
                                act("secrets:decrypt", "secret-decrypt", SecretsSettings.Requests.decrypt(passphrase)) { passphrase = "" }
                            },
                            onCancel: { confirmingStore = nil }
                        )
                    } else {
                        Button(I18n.tr("关闭加密", "Turn off encryption")) {
                            if SecretsSettings.passphraseProblem(passphrase) == nil {
                                confirmingStore = "decrypt"
                            }
                        }
                        .disabled(busy("secrets:decrypt"))
                    }
                }
            }
        }
    }

    // ---- 列表行 ----

    private func entryRow(_ entry: SecretsSettings.Entry) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Text(entry.name).font(.callout.weight(.medium)).monospaced()
                // 0.4.3 外部密码管理器引用：1Password 标签，读取出错另显示出错标签（网页端 SecretRow）
                if entry.external {
                    Text("1Password")
                        .font(.caption2)
                        .padding(.horizontal, 6).padding(.vertical, 1)
                        .background(Color(nsColor: .quaternaryLabelColor), in: RoundedRectangle(cornerRadius: Metrics.radiusSM))
                    let status = SecretsSettings.externalStatusLabel(
                        pending: entry.externalPending, ready: entry.externalReady, error: entry.externalError
                    )
                    if !status.isEmpty {
                        Text(status)
                            .font(.caption2)
                            .padding(.horizontal, 6).padding(.vertical, 1)
                            .background(
                                entry.externalError ? Color.red.opacity(0.15) : Color(nsColor: .quaternaryLabelColor),
                                in: RoundedRectangle(cornerRadius: Metrics.radiusSM)
                            )
                            .foregroundStyle(entry.externalError ? .red : .secondary)
                    }
                }
                Spacer()
                Text(SecretsSettings.scopeSummary(entry.scope, bots)).font(.caption).foregroundStyle(.secondary)
            }
            if let reason = entry.externalErrorText, entry.externalError {
                Text(reason).font(.caption).foregroundStyle(.red)
            }
            if !entry.purpose.isEmpty {
                Text(entry.purpose).font(.caption).foregroundStyle(.secondary)
            }
            Text(SecretsSettings.metaLine(entry, bots, now: now, zone: TimeZone.current))
                .font(.caption2).foregroundStyle(.secondary)
            HStack(spacing: 10) {
                // 外部引用条目不提供替换值：替换会把 1Password 引用静默改成存储值（网页端同款）
                if entry.canReplaceValue {
                    Button(I18n.tr("更新值…", "Update value…")) {
                        adding = false
                        replaceValue = ""
                        replacingSaved = false
                        replacing = entry
                    }
                    .buttonStyle(.link).font(.caption)
                }
                if confirmingDelete?.name == entry.name {
                    ManageInlineConfirm(
                        title: I18n.tr("删除密钥 \(entry.name)？", "Delete \(entry.name)?"),
                        text: I18n.tr("正在使用它的 Bot 会失败，直到重新设置。", "Bots using it fail until it is set again."),
                        confirmLabel: I18n.tr("删除", "Delete"),
                        onConfirm: {
                            confirmingDelete = nil
                            act("secrets:delete:\(entry.name)", "secret-delete", SecretsSettings.Requests.delete(entry.name))
                        },
                        onCancel: { confirmingDelete = nil }
                    )
                } else {
                    Button(I18n.tr("删除…", "Delete…"), role: .destructive) { confirmingDelete = entry }
                        .buttonStyle(.link).font(.caption)
                }
                Spacer()
            }
            Divider()
        }
        .padding(.vertical, 2)
    }

    // ---- 新增表单 ----

    private var addSheet: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(I18n.tr("新增密钥", "Add a key")).font(.headline)
            TextField(I18n.tr("名称（如 MY_KEY）", "Name (e.g. MY_KEY)"), text: $newName)
                .font(.system(.body, design: .monospaced))
            if let p = SecretsSettings.nameProblem(newName) { Text(p).font(.caption).foregroundStyle(.red) }
            SecureField(I18n.tr("值", "Value"), text: $newValue)
            if let p = SecretsSettings.valueProblem(newValue.isEmpty ? "" : newValue) { Text(p).font(.caption).foregroundStyle(.red) }
            TextField(I18n.tr("用途（可选）", "Purpose (optional)"), text: $newPurpose)
            Toggle(I18n.tr("所有 Bot 可用", "Available to all Bots"), isOn: $newAllMode)
            if !newAllMode {
                ForEach(bots, id: \.id) { bot in
                    Toggle(isOn: Binding(
                        get: { newPicked.contains(bot.id) },
                        set: { on in
                            if on { newPicked.insert(bot.id) } else { newPicked.remove(bot.id) }
                        }
                    )) {
                        HStack(spacing: 6) {
                            Text(bot.name)
                            Spacer()
                        }
                        .contentShape(Rectangle())
                    }
                    .toggleStyle(.checkbox)
                }
            }
            HStack {
                Spacer()
                Button(I18n.tr("取消", "Cancel")) { adding = false }.keyboardShortcut(.cancelAction)
                Button(I18n.tr("保存", "Save")) {
                    let scope: SecretsSettings.Scope = newAllMode ? .all : .bots(Array(newPicked))
                    act("secrets:set", "secret-set",
                        SecretsSettings.Requests.setNew(newName, newValue, purpose: newPurpose, scope: scope)) {
                        adding = false
                        newName = ""
                        newValue = ""
                        newPurpose = ""
                        newAllMode = true
                        newPicked = []
                        info = I18n.tr("已保存", "Saved")
                    }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(!SecretsSettings.canSaveNew(newName, newValue)
                          || (!newAllMode && newPicked.isEmpty)
                          || busy("secrets:set"))
            }
        }
        .padding(16)
        .frame(width: 480)
    }

    // ---- 替换值表单（不回显旧值） ----

    private var replaceSheet: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(I18n.tr("更新 \(replacing?.name ?? "")", "Update \(replacing?.name ?? "")")).font(.headline)
            Text(I18n.tr("旧值不回显；保存后输入即清空。", "The old value is not shown; the field clears after saving."))
                .font(.caption).foregroundStyle(.secondary)
            SecureField(I18n.tr("新值", "New value"), text: $replaceValue)
            if let p = SecretsSettings.valueProblem(replaceValue.isEmpty ? "" : replaceValue) { Text(p).font(.caption).foregroundStyle(.red) }
            if replacingSaved { Text(I18n.tr("已保存。", "Saved.")).font(.caption).foregroundStyle(.secondary) }
            HStack {
                Spacer()
                Button(I18n.tr("取消", "Cancel")) { replacing = nil }.keyboardShortcut(.cancelAction)
                Button(I18n.tr("保存", "Save")) {
                    guard let name = replacing?.name else { return }
                    act("secrets:replace", "secret-set", SecretsSettings.Requests.replaceValue(name, replaceValue)) {
                        replaceValue = ""
                        replacingSaved = true
                    }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(SecretsSettings.valueProblem(replaceValue) != nil || busy("secrets:replace"))
            }
        }
        .padding(16)
        .frame(width: 480)
    }

    private func busy(_ key: String) -> Bool { inFlight.contains(key) }

    /// secret-* 写：成功后补拉 state（secrets 视图不在 live 键内）；失败显示服务端原因。
    private func act(_ key: String, _ endpoint: String, _ payloadJson: String, done: (() -> Void)? = nil) {
        guard !inFlight.contains(key) else { return }
        inFlight.insert(key)
        error = nil
        info = nil
        Task {
            defer { inFlight.remove(key) }
            let result = await model.chatAction(endpoint: endpoint, payloadJson: payloadJson)
            switch result {
            case .ok:
                await model.refreshState()
                done?()
            case .botError(let code, let message):
                error = BotManage.errorText(code: code, message: message)
            case .failure:
                error = BotManage.errorText(code: nil, message: nil)
            }
        }
    }
}

// MARK: - 连接器页

private struct ConnectorsListView: View {
    @Bindable var model: AppSessionModel
    @State private var error: String?
    @State private var info: String?
    @State private var inFlight: Set<String> = []
    @State private var query = ""
    /// 行内展开的表单（key/token/客户端/登录码/添加服务器/邮箱账号）。
    @State private var keyValue = ""
    @State private var tokenValue = ""
    @State private var clientSecret = ""
    @State private var codeInput = ""
    @State private var addName = ""
    @State private var addUrlText = ""
    @State private var addCommand = ""
    @State private var addKind: ConnectorSettings.AddKind = .url
    @State private var mailAddress = ""
    @State private var mailPassword = ""
    @State private var mailProvider: String = ""
    @State private var mailImap = ""
    @State private var mailSmtp = ""
    @State private var confirmingMailRemove: MailSettings.Account?
    @State private var confirmingDisconnect: ConnectorSettings.Row?
    @State private var importItems: [ConnectorSettings.ImportItem]?
    @State private var clipboardClearAt: Date?

    private var state: JsonObject? { model.snapshot.stateRaw }
    private var view: ConnectorSettings.View? { ConnectorSettings.view(state) }

    var body: some View {
        if view == nil {
            AnyView(HStack { ProgressView().controlSize(.small); Text(I18n.tr("读取中…", "Loading…")) }
                .frame(maxWidth: .infinity, maxHeight: .infinity))
        } else {
            connectorsForm
        }
    }

    private var connectorsForm: some View {
        Form {
            if let error { Section { Text(error).foregroundStyle(.red) } }
            if let info { Section { Text(info).foregroundStyle(.secondary) } }
            if let view {
                Section {
                    HStack {
                        TextField(I18n.tr("搜索连接器", "Search connectors"), text: $query)
                            .textFieldStyle(.roundedBorder)
                        Button(I18n.tr("导入扫描", "Import scan")) { runImportScan() }
                            .disabled(busy("conn:import-scan"))
                        Button(I18n.tr("＋ 添加 MCP 服务器", "+ Add MCP server")) { addKind = .url }
                            .buttonStyle(.link)
                    }
                    if let importItems {
                        importList(importItems)
                    }
                    addServerForm
                }
                ForEach(ConnectorSettings.sections(view, query: query), id: \.key) { section in
                    Section(section.title) {
                        ForEach(section.entries, id: \.id) { entry in
                            if case .mailbox(let mail) = entry {
                                mailboxCard(mail)
                            } else if case .connector(let row) = entry {
                                connectorCard(row)
                            }
                        }
                    }
                }
            }
        }
        .formStyle(.grouped)
        .frame(minWidth: 560, minHeight: 560)
    }

    // ---- 连接器卡片 ----

    private func connectorCard(_ row: ConnectorSettings.Row) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Text(row.name).font(.callout.weight(.medium))
                if row.on {
                    Text(I18n.tr("已开启", "On")).font(.caption2)
                        .padding(.horizontal, 5).padding(.vertical, 1)
                        .background(Color.green.opacity(0.12), in: Capsule())
                        .foregroundStyle(.green)
                }
                Spacer()
                if ConnectorSettings.showReadOnly(row), let readOnly = row.readOnly {
                    Toggle(I18n.tr("只读", "Read-only"), isOn: Binding(
                        get: { readOnly },
                        set: { act("conn:ro:\(row.id)", "connector-set", ConnectorSettings.Requests.setReadOnly(row.id, $0)) }
                    ))
                    .toggleStyle(.switch)
                    .controlSize(.mini)
                }
            }
            Text(ConnectorSettings.statusText(row)).font(.caption)
                .foregroundStyle(row.state == ConnectorSettings.errorState ? Color.red : Color.secondary)
            if let pending = row.pending {
                pendingPanel(row, pending)
            }
            if ConnectorSettings.showClientForm(row) {
                clientForm(row)
            }
            actionButtons(row)
            Divider()
        }
        .padding(.vertical, 2)
    }

    @ViewBuilder
    private func pendingPanel(_ row: ConnectorSettings.Row, _ pending: ConnectorSettings.Pending) -> some View {
        switch pending {
        case .browser(let url):
            VStack(alignment: .leading, spacing: 4) {
                Text(I18n.tr("在浏览器中完成登录。", "Finish signing in in your browser.")).font(.caption)
                HStack {
                    Button(I18n.tr("打开授权页", "Open the authorization page")) { openURL(url) }
                        .buttonStyle(.link).font(.caption)
                        .disabled(URL(string: url) == nil)
                    Button(I18n.tr("取消登录", "Cancel sign-in")) {
                        act("conn:cancel:\(row.id)", "connector-cancel", ConnectorSettings.Requests.cancel(row.id))
                    }
                    .buttonStyle(.link).font(.caption)
                    .disabled(busy("conn:cancel:\(row.id)"))
                }
                signInCodeField(row, address: nil)
            }
            .padding(8)
            .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
        case .device(let userCode, let verificationUri):
            VStack(alignment: .leading, spacing: 4) {
                Text(I18n.tr("设备码：", "Device code: ") + userCode).font(.callout.weight(.medium)).monospaced()
                Text(I18n.tr("已复制到剪贴板（60 秒后自动清除）。到 \(ConnectorSettings.hostOf(verificationUri)) 输入它。",
                             "Copied (cleared in 60s). Enter it at \(ConnectorSettings.hostOf(verificationUri))."))
                    .font(.caption).foregroundStyle(.secondary)
                HStack {
                    Button(I18n.tr("打开验证页", "Open the verification page")) { openURL(verificationUri) }
                    .buttonStyle(.link).font(.caption)
                    .disabled(URL(string: verificationUri) == nil)
                    Button(I18n.tr("再次复制", "Copy again")) { copyDeviceCode(userCode) }
                        .buttonStyle(.link).font(.caption)
                    if ConnectorSettings.deviceAllowsToken(row) {
                        NavigationLink {
                            tokenForm(row)
                        } label: {
                            Text(I18n.tr("改用 token", "Use a token instead"))
                        }
                        .font(.caption)
                    }
                    Button(I18n.tr("取消登录", "Cancel sign-in")) {
                        act("conn:cancel:\(row.id)", "connector-cancel", ConnectorSettings.Requests.cancel(row.id))
                    }
                    .buttonStyle(.link).font(.caption)
                }
                signInCodeField(row, address: nil)
            }
            .padding(8)
            .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
        }
    }

    /// 登录码/落地地址粘贴（connector-sign-in-code）：浏览器回调无法送达本机时的完成路径。
    private func signInCodeField(_ row: ConnectorSettings.Row, address: String?) -> some View {
        HStack(spacing: 6) {
            TextField(I18n.tr("粘贴登录后的地址或授权码", "Paste the landing URL or code"), text: $codeInput)
                .textFieldStyle(.roundedBorder)
            Button(I18n.tr("提交", "Submit")) {
                act("conn:code:\(row.id)", "connector-sign-in-code",
                    ConnectorSettings.Requests.signInCode(row.id, codeInput)) { codeInput = "" }
            }
            .disabled(codeInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || busy("conn:code:\(row.id)"))
        }
        .font(.caption)
    }

    /// 设备码复制：写入剪贴板并 60 秒后清空（防残留）。
    private func copyDeviceCode(_ code: String) {
        let pasteboard = NSPasteboard.general
        let before = pasteboard.changeCount
        pasteboard.clearContents()
        pasteboard.setString(code, forType: .string)
        clipboardClearAt = Date().addingTimeInterval(60)
        Task {
            try? await Task.sleep(nanoseconds: 60_000_000_000)
            guard let at = clipboardClearAt, Date() >= at else { return }
            // 仍是本应用写入的那份才清（用户后来复制了别的内容则不动）
            if pasteboard.changeCount == before + 1 {
                pasteboard.clearContents()
            }
        }
    }

    @ViewBuilder
    private func actionButtons(_ row: ConnectorSettings.Row) -> some View {
        HStack(spacing: 10) {
            ForEach(Array(ConnectorSettings.actions(row).enumerated()), id: \.offset) { _, action in
                actionButton(row, action)
            }
            Spacer()
        }
        .buttonStyle(.link)
        .font(.caption)
    }

    @ViewBuilder
    private func actionButton(_ row: ConnectorSettings.Row, _ action: ConnectorSettings.Action) -> some View {
        switch action {
        case .connect:
            switch ConnectorSettings.connectKind(row) {
            case .direct:
                Button(I18n.tr("连接", "Connect")) {
                    act("conn:connect:\(row.id)", "connector-connect", ConnectorSettings.Requests.connect(row.id))
                }
            case .key:
                NavigationLink {
                    keyForm(row)
                } label: {
                    Text(I18n.tr("连接…", "Connect…"))
                }
            default:
                Button(I18n.tr("连接", "Connect")) {
                    act("conn:connect:\(row.id)", "connector-connect", ConnectorSettings.Requests.connect(row.id)) {
                        info = I18n.tr("已在浏览器中打开授权页。", "The authorization page opened in your browser.")
                    }
                }
            }
        case .useToken:
            NavigationLink {
                tokenForm(row)
            } label: {
                Text(I18n.tr("用 token", "Use a token"))
            }
        case .signInAgain:
            Button(I18n.tr("重新登录", "Sign in again")) {
                act("conn:connect:\(row.id)", "connector-connect", ConnectorSettings.Requests.connect(row.id))
            }
        case .retry:
            Button(I18n.tr("重试", "Retry")) {
                act("conn:retry:\(row.id)", "connector-retry", ConnectorSettings.Requests.retry(row.id))
            }
        case .disconnect:
            if confirmingDisconnect?.id == row.id {
                ManageInlineConfirm(
                    title: I18n.tr("断开 \(row.name)？", "Disconnect \(row.name)?"),
                    text: I18n.tr("Bot 将不能再使用它，直到重新连接。", "Bots cannot use it until you connect again."),
                    confirmLabel: I18n.tr("断开", "Disconnect"),
                    onConfirm: {
                        confirmingDisconnect = nil
                        act("conn:disconnect:\(row.id)", "connector-disconnect", ConnectorSettings.Requests.disconnect(row.id))
                    },
                    onCancel: { confirmingDisconnect = nil }
                )
            } else {
                Button(I18n.tr("断开…", "Disconnect…")) { confirmingDisconnect = row }
            }
        case .remove:
            Button(I18n.tr("移除", "Remove"), role: .destructive) {
                act("conn:remove:\(row.id)", "connector-remove", ConnectorSettings.Requests.remove(row.id))
            }
        }
    }

    // ---- key / token / 客户端表单（push 到导航栈） ----

    private func keyForm(_ row: ConnectorSettings.Row) -> some View {
        Form {
            Section {
                if let keyUrl = row.auth.keyUrl {
                    Button(I18n.tr("打开获取 key 的页面", "Open the page to get a key")) { openURL(keyUrl) }
                    .buttonStyle(.link)
                    .disabled(URL(string: keyUrl) == nil)
                }
                SecureField(I18n.tr("API key", "API key"), text: $keyValue)
                Button(I18n.tr("连接", "Connect")) {
                    act("conn:key:\(row.id)", "connector-connect",
                        ConnectorSettings.Requests.connectKey(row.id, keyValue)) { keyValue = "" }
                }
                .disabled(keyValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || busy("conn:key:\(row.id)"))
            }
        }
        .navigationTitle(row.name)
    }

    private func tokenForm(_ row: ConnectorSettings.Row) -> some View {
        Form {
            Section {
                SecureField(I18n.tr("访问令牌", "Access token"), text: $tokenValue)
                Button(I18n.tr("连接", "Connect")) {
                    act("conn:token:\(row.id)", "connector-connect",
                        ConnectorSettings.Requests.connectToken(row.id, tokenValue)) { tokenValue = "" }
                }
                .disabled(tokenValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || busy("conn:token:\(row.id)"))
            }
        }
        .navigationTitle(row.name)
    }

    private func clientForm(_ row: ConnectorSettings.Row) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(I18n.tr("这个服务需要你自己的应用客户端。", "This service needs your own app client.")).font(.caption)
            if let appUrl = row.auth.clientSetupAppUrl {
                Button(I18n.tr("打开应用设置", "Open app settings")) { openURL(appUrl) }
                    .buttonStyle(.link).font(.caption)
                    .disabled(URL(string: appUrl) == nil)
            }
            TextField(I18n.tr("Client ID", "Client ID"), text: Binding(
                get: { clientFormIds[row.id]?.0 ?? "" },
                set: { clientFormIds[row.id] = ($0, "") }
            ))
            SecureField(I18n.tr("Client Secret（可选）", "Client Secret (optional)"), text: $clientSecret)
            Button(I18n.tr("保存并连接", "Save and connect")) {
                guard let (id, _) = clientFormIds[row.id] else { return }
                act("conn:client:\(row.id)", "connector-client",
                    ConnectorSettings.Requests.client(row.id, id, clientSecret)) { clientSecret = "" }
            }
            .disabled((clientFormIds[row.id]?.0 ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || busy("conn:client:\(row.id)"))
        }
    }

    @State private var clientFormIds: [String: (String, String)] = [:]

    // ---- 邮箱卡 ----

    private func mailboxCard(_ mail: MailSettings.Mail) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(I18n.tr("邮箱", "Mailbox")).font(.callout.weight(.medium))
                Spacer()
                Text(MailSettings.summary(mail)).font(.caption).foregroundStyle(.secondary)
            }
            ForEach(mail.accounts, id: \.id) { account in
                HStack(spacing: 8) {
                    Text(account.address).font(.caption)
                    if let errorText = account.error {
                        Text(errorText).font(.caption2).foregroundStyle(.red)
                    }
                    Spacer()
                    if confirmingMailRemove?.id == account.id {
                        ManageInlineConfirm(
                            title: I18n.tr("移除 \(account.address)？", "Remove \(account.address)?"),
                            text: I18n.tr("Bot 将不能再通过这个邮箱发信。", "Bots can no longer send from this mailbox."),
                            confirmLabel: I18n.tr("移除", "Remove"),
                            onConfirm: {
                                confirmingMailRemove = nil
                                act("mail:remove", "mail-account-remove", MailSettings.Requests.remove(account.id))
                            },
                            onCancel: { confirmingMailRemove = nil }
                        )
                    } else {
                        Button(I18n.tr("移除…", "Remove…")) { confirmingMailRemove = account }
                            .buttonStyle(.link).font(.caption)
                    }
                }
            }
            ForEach(Array(mail.pending.enumerated()), id: \.offset) { _, pending in
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) {
                        Text(I18n.tr("等待 Google 登录", "Waiting for Google sign-in")).font(.caption)
                        Button(I18n.tr("打开授权页", "Open")) { openURL(pending.url) }
                            .buttonStyle(.link).font(.caption)
                            .disabled(URL(string: pending.url) == nil)
                    }
                    // mail-sign-in-code：浏览器回调无法送达时的完成路径
                    HStack(spacing: 6) {
                        TextField(I18n.tr("粘贴登录后的地址或授权码", "Paste the landing URL or code"), text: $codeInput)
                            .textFieldStyle(.roundedBorder)
                        Button(I18n.tr("提交", "Submit")) {
                            act("mail:code", "mail-sign-in-code",
                                MailSettings.Requests.signInCode(pending.address, codeInput)) { codeInput = "" }
                        }
                        .disabled(codeInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || busy("mail:code"))
                    }
                    .font(.caption)
                }
            }
            mailAddForm(mail)
            rulesList(mail)
            Divider()
        }
        .padding(.vertical, 2)
    }

    @ViewBuilder
    private func mailAddForm(_ mail: MailSettings.Mail) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            TextField(I18n.tr("邮箱地址", "Email address"), text: $mailAddress)
                .textFieldStyle(.roundedBorder)
            let provider = MailSettings.chosenProvider(picked: mailProvider.isEmpty ? nil : mailProvider, address: mailAddress)
            Picker(I18n.tr("服务商", "Provider"), selection: $mailProvider) {
                Text(I18n.tr("自动（", "Auto (") + (MailSettings.providers.first { $0.id == provider }?.name ?? provider) + ")").tag("")
                ForEach(MailSettings.providers, id: \.id) { p in
                    Text(p.name).tag(p.id)
                }
            }
            if let guide = MailSettings.guide(provider) {
                Text(I18n.tr("步骤（\(guide.host)）：", "Steps (\(guide.host)):")).font(.caption2).foregroundStyle(.secondary)
                ForEach(Array(guide.steps.enumerated()), id: \.offset) { i, step in
                    Text("\(i + 1). \(step)").font(.caption2).foregroundStyle(.secondary)
                }
            }
            SecureField(MailSettings.passwordLabel(provider), text: $mailPassword)
            if provider == "other" {
                TextField(I18n.tr("IMAP 主机", "IMAP host"), text: $mailImap)
                TextField(I18n.tr("SMTP 主机", "SMTP host"), text: $mailSmtp)
            }
            HStack {
                Button(I18n.tr("添加账号", "Add account")) {
                    act("mail:add", "mail-account-add",
                        MailSettings.Requests.add(mailAddress, mailPassword, provider, mailImap, mailSmtp)) {
                        mailAddress = ""
                        mailPassword = ""
                        mailProvider = ""
                        mailImap = ""
                        mailSmtp = ""
                    }
                }
                .disabled(MailSettings.addProblem(mailAddress, mailPassword, provider, mailImap, mailSmtp) != nil || busy("mail:add"))
                if mail.google {
                    Button(I18n.tr("用 Google 登录", "Sign in with Google")) {
                        act("mail:google", "mail-account-add", MailSettings.Requests.addGoogle(mailAddress)) {
                            mailAddress = ""
                        }
                    }
                    .disabled(!MailSettings.validAddress(mailAddress) || busy("mail:google"))
                    .buttonStyle(.link)
                }
                Spacer()
            }
            .font(.caption)
        }
        .padding(8)
        .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
    }

    @ViewBuilder
    private func rulesList(_ mail: MailSettings.Mail) -> some View {
        let rules = MailSettings.rules(mail, state)
        if !rules.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                ManageSectionTitle(text: I18n.tr("发送规则", "Sending rules"))
                ForEach(Array(rules.enumerated()), id: \.offset) { _, rule in
                    HStack(spacing: 8) {
                        switch rule {
                        case .recipient(let address):
                            Text(I18n.tr("允许发给 \(address)", "Allow sending to \(address)")).font(.caption)
                            Button(I18n.tr("移除", "Remove")) {
                                act("mail:rule-r", "mail-rule-set", MailSettings.Requests.removeRecipient(address))
                            }
                            .buttonStyle(.link).font(.caption)
                        case .bot(let botId, let name):
                            Text(I18n.tr("\(name) 可直接发送", "\(name) can send directly")).font(.caption)
                            Button(I18n.tr("移除", "Remove")) {
                                act("mail:rule-b:\(botId)", "mail-rule-set", MailSettings.Requests.botDirectOff(botId))
                            }
                            .buttonStyle(.link).font(.caption)
                        }
                        Spacer()
                    }
                }
            }
        }
    }

    // ---- 添加与导入 ----

    @ViewBuilder
    private var addServerForm: some View {
        VStack(alignment: .leading, spacing: 6) {
            Picker("", selection: $addKind) {
                Text(I18n.tr("网址", "URL")).tag(ConnectorSettings.AddKind.url)
                Text(I18n.tr("命令", "Command")).tag(ConnectorSettings.AddKind.command)
            }
            .pickerStyle(.segmented)
            .frame(width: 220)
            TextField(I18n.tr("名称", "Name"), text: $addName)
            if addKind == .url {
                TextField("https://mcp.example.com/sse", text: $addUrlText)
            } else {
                TextField("npx -y some-mcp", text: $addCommand)
            }
            if let p = ConnectorSettings.addProblem(kind: addKind, name: addName, url: addUrlText, command: addCommand) {
                Text(p).font(.caption).foregroundStyle(.red)
            }
            HStack {
                Button(I18n.tr("添加", "Add")) {
                    let payload = addKind == .url
                        ? ConnectorSettings.Requests.addUrl(addName, addUrlText, oauth: false)
                        : ConnectorSettings.Requests.addCommand(addName, addCommand)
                    act("conn:add", "connector-add", payload) {
                        addName = ""
                        addUrlText = ""
                        addCommand = ""
                    }
                }
                .disabled(ConnectorSettings.addProblem(kind: addKind, name: addName, url: addUrlText, command: addCommand) != nil || busy("conn:add"))
                Spacer()
            }
            .font(.caption)
        }
        .padding(8)
        .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
    }

    @ViewBuilder
    private func importList(_ items: [ConnectorSettings.ImportItem]) -> some View {
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                ManageSectionTitle(text: I18n.tr("扫描结果", "Scanned"))
                ForEach(items) { item in
                    HStack(spacing: 8) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(item.name).font(.caption)
                            Text("\(ConnectorSettings.sourceLabel(item.source)) · \(item.target)")
                                .font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                        }
                        Spacer()
                        Button(I18n.tr("导入", "Import")) {
                            act("conn:import:\(item.id)", "connector-import",
                                ConnectorSettings.Requests.`import`([item])) {
                                importItems = (importItems ?? []).filter { $0.id != item.id }
                            }
                        }
                        .buttonStyle(.link).font(.caption)
                    }
                }
            }
            .padding(8)
            .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
        }
    }

    private func runImportScan() {
        act("conn:import-scan", "connector-import-scan", ConnectorSettings.Requests.importScan())
    }

    private func busy(_ key: String) -> Bool { inFlight.contains(key) }

    private func openURL(_ s: String) {
        if let url = URL(string: s) { NSWorkspace.shared.open(url) }
    }

    /// connector-*/mail-* 写：应答多为新视图（state 快照随后补拉刷新）；失败显示服务端原因。
    private func act(_ key: String, _ endpoint: String, _ payloadJson: String, done: (() -> Void)? = nil) {
        guard !inFlight.contains(key) else { return }
        inFlight.insert(key)
        error = nil
        info = nil
        Task {
            defer { inFlight.remove(key) }
            let result = await model.chatAction(endpoint: endpoint, payloadJson: payloadJson)
            switch result {
            case .ok(let value):
                if endpoint == "connector-import-scan" {
                    importItems = ConnectorSettings.importItems(value)
                }
                await model.refreshState()
                done?()
            case .botError(let code, let message):
                error = BotManage.errorText(code: code, message: message)
            case .failure:
                error = BotManage.errorText(code: nil, message: nil)
            }
        }
    }
}
