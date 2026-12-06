import AppKit
import CoreImage
import DshCore
import Observation
import SwiftUI

// MARK: - IM 接入 sheet（macos-im-schedules-usage）

/// IM 接入编排：列表/添加表单/微信扫码/详情四个分区；写操作单飞不自动重试，
/// 成功后重取 state（列表随 state 派生）；扫码登录经 im-login-start + im-login-wait 轮询，
/// wait 一次约 35 秒（慢端点通道）。密钥字段只进请求体，不写日志与诊断。
@MainActor
@Observable
final class ImBridgesModel {
    enum Section: Equatable {
        case list
        case add(String)
        /// 扫码准备：选好对话的 Bot 后再开始（spec weixin-qr 的 WHEN）。
        case qrPrepare(String)
        case login(String, String)
        case detail(String)
    }

    var section: Section = .list
    private(set) var error: String?
    private(set) var inFlight: Set<String> = []
    /// 添加表单：选项与文本字段（密钥经 SecureField 绑定，只进请求体）。
    var typed: [String: String] = [:]
    var botId: String?
    /// 扫码：二维码内容与状态（waiting/scanned/expired）。
    private(set) var login: ImBridges.LoginStart?
    private(set) var loginStatus = "waiting"
    private var loginTask: Task<Void, Never>?

    private weak var session: AppSessionModel?

    init(session: AppSessionModel?) {
        self.session = session
    }

    func openAdd(_ platformId: String) {
        typed = [:]
        botId = ImBridges.bots(session?.snapshot.stateRaw).first?.0
        error = nil
        section = .add(platformId)
    }

    func openQrPrepare(_ platformId: String) {
        error = nil
        section = .qrPrepare(platformId)
    }

    func openDetail(_ id: String) {
        error = nil
        section = .detail(id)
    }

    func backToList() {
        cancelLogin()
        section = .list
        error = nil
    }

    func busy(_ key: String) -> Bool { inFlight.contains(key) }

    func dismissError() { error = nil }

    /// 写操作：单飞；成功后重取 state；失败把服务端原因留在 sheet 内。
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
                done?()
            case .botError(let code, let message):
                self.error = BotManage.errorText(code: code, message: message)
            case .failure:
                self.error = BotManage.errorText(code: nil, message: nil)
            }
        }
    }

    // ---- 添加（表单平台） ----

    func submitAdd(_ platform: ImBridges.Platform) {
        guard let botId, ImBridges.addProblem(platform, botId, typed) == nil else { return }
        let values = ImBridges.formValues(platform, typed)
        act(key: "im:add", endpoint: "im-add", payloadJson: ImBridges.Requests.add(platform.id, botId, values)) { [weak self] in
            self?.backToList()
        }
    }

    // ---- 微信扫码登录 ----

    /// 开始扫码：login-start 取码，随后循环 login-wait（每次约 35 秒）直到 done/expired。
    func startLogin(_ platformId: String) {
        guard let botId, !botId.isEmpty else {
            error = I18n.tr("先选择对话的 Bot", "Choose a Bot first")
            return
        }
        cancelLogin()
        login = nil
        loginStatus = "waiting"
        section = .login(platformId, botId)
        loginTask = Task { [weak self] in
            guard let self else { return }
            let start = await self.session?.chatAction(
                endpoint: "im-login-start",
                payloadJson: ImBridges.Requests.loginStart(platformId, botId)
            ) ?? .failure(status: nil, reason: .network)
            guard !Task.isCancelled else { return }
            switch start {
            case .ok(let value):
                guard let ls = ImBridges.loginStart(value) else {
                    self.error = I18n.tr("无法获取二维码", "Could not get a code")
                    return
                }
                self.login = ls
                while !Task.isCancelled {
                    let wait = await self.session?.chatAction(
                        endpoint: "im-login-wait",
                        payloadJson: ImBridges.Requests.loginWait(platformId, botId, ls.loginId)
                    ) ?? .failure(status: nil, reason: .network)
                    guard !Task.isCancelled else { return }
                    switch wait {
                    case .ok(let value):
                        let status = ImBridges.loginStatus(value)
                        self.loginStatus = status
                        if status == "done" {
                            await self.session?.refreshState()
                            self.backToList()
                            return
                        }
                        if status == "expired" { return }
                        try? await Task.sleep(for: .milliseconds(1500))
                        guard !Task.isCancelled else { return }
                    case .botError(let code, let message):
                        self.error = BotManage.errorText(code: code, message: message)
                        return
                    case .failure:
                        self.error = BotManage.errorText(code: nil, message: nil)
                        return
                    }
                }
            case .botError(let code, let message):
                self.error = BotManage.errorText(code: code, message: message)
            case .failure:
                self.error = BotManage.errorText(code: nil, message: nil)
            }
        }
    }

    func cancelLogin() {
        loginTask?.cancel()
        loginTask = nil
        login = nil
        loginStatus = "waiting"
    }

    /// 二维码过期后换一个：重新走 login-start。
    func restartLogin(_ platformId: String) {
        startLogin(platformId)
    }
}

/// IM 接入 sheet：state.im 门控；等你允许（允许/拒绝）、我的 IM 机器人（状态与入口）、
/// 添加（表单或微信扫码）、详情（重试/启停/换 Bot/请求/绑定/移除，行内二次确认）。
struct ImBridgesSheet: View {
    @Bindable var model: AppSessionModel
    @Environment(\.dismiss) private var dismiss

    @State private var im: ImBridgesModel?

    private var state: JsonObject? { model.snapshot.stateRaw }
    private var view: ImBridges.View? { ImBridges.view(state) }

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider()
            if let error = im?.error {
                ManageNoticeLine(text: error) { im?.dismissError() }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
            }
            content
        }
        .frame(minWidth: 600, minHeight: 540)
        .onAppear {
            if im == nil {
                im = ImBridgesModel(session: model)
            }
        }
        .onDisappear { im?.cancelLogin() }
    }

    @ViewBuilder
    private var header: some View {
        HStack(spacing: 8) {
            if let im, im.section != .list {
                Button(I18n.tr("返回", "Back")) { im.backToList() }
            }
            Text(I18n.tr("IM 接入", "IM bridges")).font(.headline)
            Spacer()
            Button(I18n.tr("完成", "Done")) { dismiss() }
                .keyboardShortcut(.defaultAction)
        }
        .padding(12)
    }

    @ViewBuilder
    private var content: some View {
        if let im {
            switch im.section {
            case .list:
                listView(im)
            case .add(let platformId):
                AddPlatformForm(model: model, im: im, platform: ImBridges.platformOf(platformId))
            case .qrPrepare(let platformId):
                QrPrepareView(model: model, im: im, platformId: platformId)
            case .login(let platformId, _):
                QrLoginView(im: im, platformId: platformId)
            case .detail(let connId):
                ImDetailView(model: model, im: im, connId: connId)
            }
        }
    }

    // MARK: - 列表

    @ViewBuilder
    private func listView(_ im: ImBridgesModel) -> some View {
        if let view {
            List {
                let waiting = ImBridges.waiting(view).map { WaitingRow(conn: $0.0, request: $0.1) }
                if !waiting.isEmpty {
                    Section(I18n.tr("等你允许", "Waiting for you")) {
                        ForEach(waiting) { row in
                            let conn = row.conn
                            let req = row.request
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(req.name).font(.callout.weight(.medium))
                                    Text(I18n.tr("经由 \(ImBridges.title(conn))", "via \(ImBridges.title(conn))"))
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                Button(I18n.tr("拒绝", "Deny")) {
                                    im.act(key: "im:\(conn.id):pair:\(req.id)", endpoint: "im-pair",
                                           payloadJson: ImBridges.Requests.pair(conn.id, req.id, false))
                                }
                                Button(I18n.tr("允许", "Allow")) {
                                    im.act(key: "im:\(conn.id):pair:\(req.id)", endpoint: "im-pair",
                                           payloadJson: ImBridges.Requests.pair(conn.id, req.id, true))
                                }
                            }
                        }
                    }
                }
                Section(I18n.tr("我的 IM 机器人", "My IM bots")) {
                    if view.connections.isEmpty {
                        Text(I18n.tr("还没有 IM 机器人", "No IM bots yet"))
                            .font(.callout)
                            .foregroundStyle(.secondary)
                    }
                    ForEach(view.connections, id: \.id) { conn in
                        Button {
                            im.openDetail(conn.id)
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(ImBridges.title(conn)).font(.callout.weight(.medium))
                                    Text(ImBridges.stateText(conn, ImBridges.statusOf(state, conn.id)))
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                    HStack(spacing: 8) {
                                        if let name = ImBridges.targetName(state, ImBridges.Target(botId: conn.botId, roomId: nil)) {
                                            Text(I18n.tr("对话：\(name)", "Talks to \(name)"))
                                        }
                                        if !conn.requests.isEmpty {
                                            Text(I18n.tr("待允许 \(conn.requests.count)", "\(conn.requests.count) waiting"))
                                        }
                                    }
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                                }
                                Spacer()
                                Text(ImBridges.platformOf(conn.platform).name)
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
                Section(I18n.tr("添加 IM 机器人", "Add an IM bot")) {
                    ForEach(ImBridges.addablePlatforms(view), id: \.id) { platform in
                        Button {
                            if platform.qrLogin {
                                im.botId = ImBridges.bots(state).first?.0
                                im.openQrPrepare(platform.id)
                            } else {
                                im.openAdd(platform.id)
                            }
                        } label: {
                            HStack {
                                Text(platform.name).font(.callout)
                                Spacer()
                                let count = view.connections.filter { $0.platform == platform.id }.count
                                if count > 0 {
                                    Text("\(count)").foregroundStyle(.secondary)
                                }
                                Image(systemName: "plus")
                                    .font(.caption)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                    ForEach(ImBridges.unknownPlatforms(view), id: \.self) { id in
                        HStack {
                            Text(ImBridges.platformOf(id).name).font(.callout)
                            Spacer()
                            Text(I18n.tr("需更新 App", "Update the app"))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
    }
}

// MARK: - 添加表单（字段平台）

/// 平台添加表单：开通步骤与后台链接、对话 Bot 选择、字段（选项/文本/密钥 SecureField）；
/// 本地校验不过不能连接；服务端校验失败显示原因。
struct AddPlatformForm: View {
    @Bindable var model: AppSessionModel
    @Bindable var im: ImBridgesModel
    let platform: ImBridges.Platform

    private var state: JsonObject? { model.snapshot.stateRaw }

    var body: some View {
        Form {
            Section(I18n.tr("开通步骤", "Setup steps")) {
                ForEach(Array(platform.steps.enumerated()), id: \.offset) { i, step in
                    Text("\(i + 1). \(I18n.tr(step.0, step.1))")
                        .font(.callout)
                }
                if let link = ImBridges.linkOf(platform, domain: im.typed["domain"]) {
                    Button(link.1) {
                        if let url = URL(string: link.0) { NSWorkspace.shared.open(url) }
                    }
                    .buttonStyle(.link)
                }
            }
            Section(I18n.tr("连接", "Connect")) {
                Picker(I18n.tr("对话的 Bot", "Bot that answers"), selection: $im.botId) {
                    ForEach(ImBridges.bots(state), id: \.0) { b in
                        Text(b.1).tag(String?.some(b.0))
                    }
                }
                ForEach(platform.fields, id: \.key) { field in
                    fieldRow(field)
                }
                if let problem {
                    Text(problem).font(.caption).foregroundStyle(.red)
                }
                Button(I18n.tr("连接", "Connect")) {
                    im.submitAdd(platform)
                }
                .keyboardShortcut(.defaultAction)
                .disabled(problem != nil || im.busy("im:add"))
            }
        }
        .formStyle(.grouped)
    }

    @ViewBuilder
    private func fieldRow(_ field: ImBridges.Field) -> some View {
        if !field.options.isEmpty {
            Picker(field.label, selection: Binding(
                get: { im.typed[field.key] ?? field.options.first!.0 },
                set: { im.typed[field.key] = $0 }
            )) {
                ForEach(field.options, id: \.0) { o in
                    Text(o.1).tag(o.0)
                }
            }
        } else if field.secret {
            SecureField(field.label + (field.hint.map { "（\($0)…）" } ?? ""), text: Binding(
                get: { im.typed[field.key] ?? "" },
                set: { im.typed[field.key] = $0 }
            ))
        } else {
            TextField(field.label, text: Binding(
                get: { im.typed[field.key] ?? "" },
                set: { im.typed[field.key] = $0 }
            ))
        }
    }

    private var problem: String? {
        ImBridges.addProblem(platform, im.botId, im.typed)
    }
}

// MARK: - 微信扫码

/// 扫码登录：窗口内显示二维码（CoreImage 生成，仅内存）+ 复制链接 + 在浏览器打开；
/// 依次显示 正在获取 → 用微信扫码 → 已扫码请在手机上确认 → 已过期（可换一个）。
struct QrLoginView: View {
    @Bindable var im: ImBridgesModel
    let platformId: String

    private var hasCode: Bool { im.login != nil }

    var body: some View {
        VStack(spacing: 14) {
            Text(ImBridges.loginCaption(im.loginStatus, hasCode: hasCode))
                .font(.headline)
            if let qr = im.login?.qr {
                if let image = QrImage.make(qr) {
                    Image(nsImage: image)
                        .interpolation(.none)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 200, height: 200)
                        .padding(10)
                        .background(Color.white, in: RoundedRectangle(cornerRadius: Metrics.radiusMD))
                        .accessibilityLabel(I18n.tr("微信登录二维码", "WeChat login QR code"))
                }
                HStack {
                    Button(I18n.tr("复制链接", "Copy link")) {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(qr, forType: .string)
                    }
                    if ImBridges.openable(qr) {
                        Button(I18n.tr("在浏览器打开", "Open in browser")) {
                            if let url = URL(string: qr) { NSWorkspace.shared.open(url) }
                        }
                    }
                }
            } else {
                ProgressView()
            }
            if im.loginStatus == "expired" {
                Button(I18n.tr("换一个二维码", "Get a new code")) {
                    im.restartLogin(platformId)
                }
            }
            Spacer()
        }
        .padding(20)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// 二维码生成（内存 only）：CoreImage CIQRCodeGenerator 放大到可扫尺寸。
enum QrImage {
    static func make(_ text: String) -> NSImage? {
        guard let filter = CIFilter(name: "CIQRCodeGenerator") else { return nil }
        filter.setValue(Data(text.utf8), forKey: "inputMessage")
        filter.setValue("M", forKey: "inputCorrectionLevel")
        guard let output = filter.outputImage else { return nil }
        let scaled = output.transformed(by: CGAffineTransform(scaleX: 10, y: 10))
        let context = CIContext()
        guard let cg = context.createCGImage(scaled, from: scaled.extent) else { return nil }
        return NSImage(cgImage: cg, size: NSSize(width: cg.width, height: cg.height))
    }
}

// MARK: - 详情

/// IM 机器人详情：状态与重试、启用/停用、更换对话 Bot、待允许请求、已连接账号与群聊
///（绑定到 Bot 或群聊或解除、移除行内确认）、移除整个机器人（行内二次确认）。
struct ImDetailView: View {
    @Bindable var model: AppSessionModel
    @Bindable var im: ImBridgesModel
    let connId: String

    @State private var confirmingRemove: String?
    @State private var confirmingChatRemove: String?
    @State private var removingPair: ImBridges.Paired?

    private var state: JsonObject? { model.snapshot.stateRaw }
    private var conn: ImBridges.Conn? { ImBridges.conn(state, connId) }

    var body: some View {
        if let conn {
            List {
                Section(I18n.tr("状态", "Status")) {
                    Text(ImBridges.stateText(conn, ImBridges.statusOf(state, conn.id)))
                        .font(.callout)
                    HStack {
                        if ImBridges.stateOf(conn, ImBridges.statusOf(state, conn.id)) == "error" {
                            Button(I18n.tr("重试", "Retry")) {
                                im.act(key: "im:retry", endpoint: "im-retry", payloadJson: ImBridges.Requests.retry(conn.id))
                            }
                        }
                        Button(conn.enabled ? I18n.tr("停用", "Disable") : I18n.tr("启用", "Enable")) {
                            im.act(key: "im:enabled", endpoint: "im-update",
                                   payloadJson: ImBridges.Requests.setEnabled(conn.id, !conn.enabled))
                        }
                        Picker(I18n.tr("对话的 Bot", "Bot that answers"), selection: Binding(
                            get: { conn.botId },
                            set: { newBot in
                                if let newBot {
                                    im.act(key: "im:setbot", endpoint: "im-update",
                                           payloadJson: ImBridges.Requests.setBot(conn.id, newBot))
                                }
                            }
                        )) {
                            ForEach(ImBridges.bots(state), id: \.0) { b in
                                Text(b.1).tag(String?.some(b.0))
                            }
                        }
                    }
                }
                if !conn.requests.isEmpty {
                    Section(I18n.tr("等你允许", "Waiting for you")) {
                        ForEach(conn.requests, id: \.id) { req in
                            HStack {
                                Text(req.name)
                                Spacer()
                                Button(I18n.tr("拒绝", "Deny")) {
                                    im.act(key: "im:\(conn.id):pair:\(req.id)", endpoint: "im-pair",
                                           payloadJson: ImBridges.Requests.pair(conn.id, req.id, false))
                                }
                                Button(I18n.tr("允许", "Allow")) {
                                    im.act(key: "im:\(conn.id):pair:\(req.id)", endpoint: "im-pair",
                                           payloadJson: ImBridges.Requests.pair(conn.id, req.id, true))
                                }
                            }
                        }
                    }
                }
                if !conn.paired.isEmpty {
                    Section(I18n.tr("已连接的账号", "Connected accounts")) {
                        ForEach(conn.paired, id: \.id) { account in
                            HStack {
                                Text(account.name)
                                Spacer()
                                if removingPair?.id == account.id {
                                    ManageInlineConfirm(
                                        title: I18n.tr("移除「\(account.name)」", "Remove “\(account.name)”"),
                                        text: I18n.tr("移除后需要重新允许才能再次对话。", "It must be allowed again to chat."),
                                        confirmLabel: I18n.tr("移除", "Remove"),
                                        onConfirm: {
                                            removingPair = nil
                                            im.act(key: "im:\(conn.id):unpair", endpoint: "im-unpair",
                                                   payloadJson: ImBridges.Requests.unpair(conn.id, account.id))
                                        },
                                        onCancel: { removingPair = nil }
                                    )
                                } else {
                                    Button(I18n.tr("移除…", "Remove…")) { removingPair = account }
                                }
                            }
                        }
                    }
                }
                Section(I18n.tr("聊天", "Chats")) {
                    if conn.chats.isEmpty {
                        Text(I18n.tr("还没有聊天", "No chats yet"))
                            .font(.callout)
                            .foregroundStyle(.secondary)
                    }
                    ForEach(conn.chats, id: \.key) { chat in
                        VStack(alignment: .leading, spacing: 4) {
                            HStack {
                                Text(ImBridges.chatName(conn, chat)).font(.callout.weight(.medium))
                                Spacer()
                                if chat.kind != "direct" {
                                    Text(I18n.tr("群聊", "Group chat")).font(.caption2).foregroundStyle(.secondary)
                                }
                            }
                            if chat.kind != "direct" {
                                bindPicker(conn: conn, chat: chat)
                            }
                            removeChatRow(conn: conn, chat: chat)
                        }
                        .padding(.vertical, 2)
                    }
                }
                Section {
                    removeBotRow(conn)
                }
            }
        } else {
            VStack(spacing: 10) {
                Text(I18n.tr("找不到它，可能已被删除", "Not found. It may have been deleted"))
                    .font(.callout)
                    .foregroundStyle(.secondary)
                Button(I18n.tr("返回", "Back")) { im.backToList() }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    /// 绑定目标：Bot / 群聊 / 解除。
    @ViewBuilder
    private func bindPicker(conn: ImBridges.Conn, chat: ImBridges.Chat) -> some View {
        Menu {
            Button(I18n.tr("解除绑定", "Unbind")) {
                im.act(key: "im:bind:\(chat.key)", endpoint: "im-chat",
                       payloadJson: ImBridges.Requests.bindChat(conn.id, chat.key, nil))
            }
            ForEach(ImBridges.bots(state), id: \.0) { b in
                Button(I18n.tr("Bot：\(b.1)", "Bot: \(b.1)")) {
                    im.act(key: "im:bind:\(chat.key)", endpoint: "im-chat",
                           payloadJson: ImBridges.Requests.bindChat(conn.id, chat.key, ImBridges.Target(botId: b.0, roomId: nil)))
                }
            }
            ForEach(ImBridges.rooms(state), id: \.0) { r in
                Button(I18n.tr("群聊：\(r.1)", "Group: \(r.1)")) {
                    im.act(key: "im:bind:\(chat.key)", endpoint: "im-chat",
                           payloadJson: ImBridges.Requests.bindChat(conn.id, chat.key, ImBridges.Target(botId: nil, roomId: r.0)))
                }
            }
        } label: {
            Text(bindLabel(chat))
        }
        .disabled(im.busy("im:bind:\(chat.key)"))
    }

    private func bindLabel(_ chat: ImBridges.Chat) -> String {
        if let target = chat.target {
            if let name = ImBridges.targetName(state, target) {
                return I18n.tr("绑定：\(name)", "Bound to \(name)")
            }
            return I18n.tr("已绑定", "Bound")
        }
        return I18n.tr("未绑定…", "Not bound…")
    }

    @ViewBuilder
    private func removeChatRow(conn: ImBridges.Conn, chat: ImBridges.Chat) -> some View {
        if confirmingChatRemove == chat.key {
            ManageInlineConfirm(
                title: I18n.tr("移除「\(ImBridges.chatName(conn, chat))」", "Remove “\(ImBridges.chatName(conn, chat))”"),
                text: I18n.tr("移除后需要重新允许才能再次对话。", "It must be allowed again to chat."),
                confirmLabel: I18n.tr("移除", "Remove"),
                onConfirm: {
                    confirmingChatRemove = nil
                    im.act(key: "im:removechat:\(chat.key)", endpoint: "im-chat",
                           payloadJson: ImBridges.Requests.removeChat(conn.id, chat.key))
                },
                onCancel: { confirmingChatRemove = nil }
            )
        } else {
            Button(I18n.tr("移除…", "Remove…")) {
                confirmingChatRemove = chat.key
            }
        }
    }

    @ViewBuilder
    private func removeBotRow(_ conn: ImBridges.Conn) -> some View {
        if confirmingRemove == conn.id {
            ManageInlineConfirm(
                title: I18n.tr("移除「\(ImBridges.title(conn))」", "Remove “\(ImBridges.title(conn))”"),
                text: I18n.tr("它的账号与聊天会一并移除。", "Its accounts and chats are removed too."),
                confirmLabel: I18n.tr("移除", "Remove"),
                onConfirm: {
                    confirmingRemove = nil
                    im.act(key: "im:remove", endpoint: "im-remove",
                           payloadJson: ImBridges.Requests.remove(conn.id)) { [weak im] in
                        im?.backToList()
                    }
                },
                onCancel: { confirmingRemove = nil }
            )
        } else {
            Button(I18n.tr("移除 IM 机器人…", "Remove IM bot…"), role: .destructive) {
                confirmingRemove = conn.id
            }
        }
    }
}

/// 等待允许行（Identifiable 供 ForEach）。
struct WaitingRow: Identifiable {
    let conn: ImBridges.Conn
    let request: ImBridges.Request
    var id: String { request.id }
}


// MARK: - 扫码准备（选择对话的 Bot）

/// 微信扫码前选择对话的 Bot 与查看步骤；点「开始扫码」进入轮询。
struct QrPrepareView: View {
    @Bindable var model: AppSessionModel
    @Bindable var im: ImBridgesModel
    let platformId: String

    private var state: JsonObject? { model.snapshot.stateRaw }
    private var platform: ImBridges.Platform { ImBridges.platformOf(platformId) }

    var body: some View {
        Form {
            Section(I18n.tr("步骤", "Steps")) {
                ForEach(Array(platform.steps.enumerated()), id: \.offset) { i, step in
                    Text("\(i + 1). \(I18n.tr(step.0, step.1))").font(.callout)
                }
                Text(I18n.tr("二维码会显示在这里，请用另一台设备的微信扫描。", "The code appears here — scan it with WeChat on another device."))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Section(I18n.tr("连接", "Connect")) {
                Picker(I18n.tr("对话的 Bot", "Bot that answers"), selection: $im.botId) {
                    ForEach(ImBridges.bots(state), id: \.0) { b in
                        Text(b.1).tag(String?.some(b.0))
                    }
                }
                Button(I18n.tr("开始扫码", "Start scanning")) {
                    im.startLogin(platformId)
                }
                .keyboardShortcut(.defaultAction)
                .disabled(im.botId == nil || im.botId?.isEmpty == true)
            }
        }
        .formStyle(.grouped)
    }
}
