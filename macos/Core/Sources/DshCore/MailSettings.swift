import Foundation

/// 邮箱（macos-secrets-connectors，对齐 Android MailSettings）：connectors.mail 视图（账号、Google 待登录、
/// 发送规则）解码，服务商预设与开通步骤，添加账号校验，state.mailRequests 邮件发送卡与 mail-* 请求体。
/// 复刻 ds-bot 0.3.10 的 connectors/mail/index.js、mail/presets.js 与 client.js。
/// 授权码与应用密码只出现在请求体里，不写日志与诊断上报。
public enum MailSettings {
    /// 邮箱的一行简介（网页端 mailbox.about）。
    public static var about: String {
        I18n.tr("QQ、163、126、Gmail、iCloud 等 IMAP 邮箱", "QQ, 163, 126, Gmail, iCloud, and other IMAP mail")
    }

    public struct Account: Equatable, Sendable {
        public let id: String
        public let address: String
        public let provider: String
        public let auth: String
        public let error: String?
    }

    /// Google 登录进行中（浏览器授权地址；address 为空时由 Google 账号决定）。
    public struct GooglePending: Equatable, Sendable {
        public let url: String
        public let address: String?
    }

    public struct Mail: Equatable, Sendable {
        public let accounts: [Account]
        /// 服务端配置了 Google 客户端（可用「用 Google 登录」）。
        public let google: Bool
        public let allowedRecipients: [String]
        public let noDraftFor: [String]
        public let pending: [GooglePending]

        public init(accounts: [Account] = [], google: Bool = false, allowedRecipients: [String] = [], noDraftFor: [String] = [], pending: [GooglePending] = []) {
            self.accounts = accounts
            self.google = google
            self.allowedRecipients = allowedRecipients
            self.noDraftFor = noDraftFor
            self.pending = pending
        }
    }

    private static func str(_ o: JsonObject, _ k: String) -> String? {
        o[k].flatMap { $0.stringValue }
    }

    private static func strings(_ o: JsonObject, _ k: String) -> [String] {
        (o[k]?.arrayValue ?? []).compactMap { $0.stringValue }
    }

    private static func objects(_ o: JsonObject, _ k: String) -> [JsonObject] {
        (o[k]?.arrayValue ?? []).compactMap { $0.objectValue }
    }

    public static func decode(_ o: JsonObject?) -> Mail {
        let accounts = (o.map { objects($0, "accounts") } ?? []).compactMap { a -> Account? in
            guard let id = str(a, "id"), !id.isEmpty else { return nil }
            guard let address = str(a, "address"), !address.isEmpty else { return nil }
            return Account(id: id, address: address, provider: str(a, "provider") ?? "other",
                           auth: str(a, "auth") ?? "password",
                           error: str(a, "error").flatMap { $0.isEmpty ? nil : $0 })
        }
        let google = o?["google"]?.boolValue == true
        let pending = (o.map { objects($0, "pending") } ?? []).compactMap { p -> GooglePending? in
            guard let url = str(p, "url"), !url.isEmpty else { return nil }
            return GooglePending(url: url, address: str(p, "address").flatMap { $0.isEmpty ? nil : $0 })
        }
        return Mail(
            accounts: accounts,
            google: google,
            allowedRecipients: o.map { strings($0, "allowedRecipients") } ?? [],
            noDraftFor: o.map { strings($0, "noDraftFor") } ?? [],
            pending: pending
        )
    }

    /// 邮箱行的状态文案（网页端 mailbox.account）。
    public static func summary(_ mail: Mail) -> String {
        if mail.accounts.count == 1 { return I18n.tr("已连接：", "Connected as ") + mail.accounts[0].address }
        if mail.accounts.count > 1 { return I18n.tr("\(mail.accounts.count) 个账号", "\(mail.accounts.count) accounts") }
        if !mail.pending.isEmpty { return I18n.tr("等待登录…", "Waiting for sign-in…") }
        return about
    }

    // ---- 服务商（presets.js 与网页端 MAIL_GUIDES） ----

    public struct Guide: Equatable, Sendable {
        public let host: String
        public let open: String
        public let help: String
        public let label: String
        public let steps: [String]
    }

    /// 服务商 id 与显示名（网页端 PROVIDERS 顺序）。
    public static var providers: [(id: String, name: String)] {
        [("qq", "QQ"), ("163", "163"), ("126", "126"), ("gmail", "Gmail"), ("icloud", "iCloud"), ("other", I18n.tr("其他", "Other"))]
    }

    /// 按地址域名猜服务商（网页端 guessProvider）；猜不出为 nil。
    public static func guessProvider(_ address: String) -> String? {
        let domain = (address.split(separator: "@", maxSplits: 1).last.map(String.init) ?? "").lowercased()
        switch domain {
        case "qq.com", "foxmail.com": return "qq"
        case "163.com": return "163"
        case "126.com": return "126"
        case "gmail.com", "googlemail.com": return "gmail"
        case "icloud.com", "me.com", "mac.com": return "icloud"
        default: return nil
        }
    }

    /// 当前选中的服务商：显式选择优先，其次按地址猜，默认 QQ（网页端 chosen）。
    public static func chosenProvider(picked: String?, address: String) -> String {
        if let picked, !picked.isEmpty { return picked }
        return guessProvider(address) ?? "qq"
    }

    static let neteaseHelp = "https://help.mail.163.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac2a5feb28b66796d3b"

    static func authCode() -> String { I18n.tr("授权码", "Authorization code") }
    static func appPassword() -> String { I18n.tr("应用专用密码", "App password") }

    static func netease(_ host: String) -> Guide {
        Guide(host: host, open: "https://\(host)", help: neteaseHelp, label: authCode(), steps: [
            I18n.tr("在 \(host) 登录，进入 设置 → POP3/SMTP/IMAP。", "Sign in at \(host) and open Settings → POP3/SMTP/IMAP."),
            I18n.tr("开启 IMAP/SMTP 服务，按提示发短信验证。", "Turn on IMAP/SMTP and send the text message it asks for."),
            I18n.tr("把 16 位授权码粘贴到下面。授权码只显示一次。", "Paste the 16-character code below. It is shown only once."),
        ])
    }

    /// 开通 IMAP/SMTP 与生成授权码的步骤；「其他」无。
    public static func guide(_ provider: String) -> Guide? {
        switch provider {
        case "qq":
            return Guide(host: "mail.qq.com", open: "https://mail.qq.com", help: "https://help.mail.qq.com/detail/106/985", label: authCode(), steps: [
                I18n.tr("在 mail.qq.com 登录，点右上角头像，进入 设置 → 账号与安全 → 安全设置。",
                        "Sign in at mail.qq.com, click your avatar at the top right, and open Settings → Account and Security → Security Settings."),
                I18n.tr("开启 POP3/IMAP/SMTP 服务，再点「生成授权码」，按提示验证身份。",
                        "Turn on the POP3/IMAP/SMTP service, then click Generate authorization code and verify yourself."),
                I18n.tr("把 16 位授权码粘贴到下面。改了 QQ 密码后授权码会失效。",
                        "Paste the 16-letter code below. Changing your QQ password cancels it."),
            ])
        case "163": return netease("mail.163.com")
        case "126": return netease("mail.126.com")
        case "gmail":
            return Guide(host: "myaccount.google.com", open: "https://myaccount.google.com/apppasswords", help: "https://support.google.com/accounts/answer/185833", label: appPassword(), steps: [
                I18n.tr("先给 Google 账号开启两步验证。", "Turn on 2-Step Verification for your Google Account."),
                I18n.tr("打开「应用专用密码」，新建一个，把 16 位密码粘贴到下面。", "Open App passwords, create one, and paste the 16-character password below."),
                I18n.tr("工作和学校账号不能用应用专用密码。", "Work and school accounts cannot use app passwords."),
            ])
        case "icloud":
            return Guide(host: "account.apple.com", open: "https://account.apple.com", help: "https://support.apple.com/102654", label: appPassword(), steps: [
                I18n.tr("Apple 账户要先开启双重认证。", "Your Apple Account needs two-factor authentication."),
                I18n.tr("在 account.apple.com 登录，进入「登录与安全」→「App 专用密码」。", "Sign in at account.apple.com and open Sign-In and Security → App-Specific Passwords."),
                I18n.tr("生成一个密码，粘贴到下面。", "Generate a password and paste it below."),
            ])
        default: return nil
        }
    }

    /// 密码框标签：服务商的授权码或应用专用密码，「其他」为密码或应用专用密码。
    public static func passwordLabel(_ provider: String) -> String {
        guide(provider)?.label ?? I18n.tr("密码或应用专用密码", "Password or app password")
    }

    public static func validAddress(_ address: String) -> Bool {
        let a = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let at = a.firstIndex(of: "@"), at != a.startIndex, at != a.index(before: a.endIndex) else { return false }
        let local = a[a.startIndex..<at]
        let domain = a[a.index(after: at)..<a.endIndex]
        return !local.isEmpty && !local.contains(where: { $0.isWhitespace || $0 == "@" })
            && domain.contains(".") && !domain.contains(where: { $0.isWhitespace || $0 == "@" })
            && !domain.hasPrefix(".") && !domain.hasSuffix(".")
    }

    /// 添加账号的本地预校验（服务端同规则）；通过时 nil。
    public static func addProblem(_ address: String, _ password: String, _ provider: String, _ imapHost: String, _ smtpHost: String) -> String? {
        if !validAddress(address) { return I18n.tr("填写邮箱地址", "Enter an email address") }
        if password.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return I18n.tr("填写授权码或应用专用密码", "Enter the authorization code or app password") }
        if provider == "other" && (imapHost.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || smtpHost.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) {
            return I18n.tr("填写 IMAP 与 SMTP 主机", "Enter the IMAP and SMTP hosts")
        }
        return nil
    }

    // ---- 发送规则 ----

    /// 一条规则：允许直接发送的收件人或 Bot。
    public enum RuleRow: Equatable, Sendable {
        case recipient(String)
        case bot(botId: String, name: String)
    }

    /// 规则列表（网页端 MailRules）：收件人在前，Bot 名称取 state.bots，找不到时显示 id。
    public static func rules(_ mail: Mail, _ state: JsonObject?) -> [RuleRow] {
        let bots = ((state?["bots"]?.arrayValue) ?? []).compactMap { $0.objectValue }
        return mail.allowedRecipients.map { .recipient($0) }
            + mail.noDraftFor.map { id in
                let name = bots.first { $0["id"]?.stringValue == id }?["name"]?.stringValue ?? id
                return .bot(botId: id, name: name)
            }
    }

    // ---- 邮件发送卡（state.mailRequests） ----

    public struct Attachment: Equatable, Sendable {
        public let name: String
        public let size: Int64?
    }

    public struct SendRequest: Equatable, Sendable {
        public let id: String
        public let sessionId: String?
        public let account: String?
        public let to: String
        public let cc: String
        public let bcc: String
        public let subject: String
        public let body: String
        public let attachments: [Attachment]
        public let status: String?
    }

    public static func decodeSend(_ value: JsonValue?) -> SendRequest? {
        guard let o = value?.objectValue else { return nil }
        guard let id = str(o, "id"), !id.isEmpty else { return nil }
        let details = objects(o, "attachmentDetails").compactMap { a -> Attachment? in
            guard let name = str(a, "name"), !name.isEmpty else { return nil }
            let size = a["size"]?.numberRaw.flatMap(Double.init).flatMap { $0 == $0.rounded() ? Int64($0) : nil }
            return Attachment(name: name, size: size)
        }
        let attachments = details.isEmpty
            ? strings(o, "attachments").map { Attachment(name: $0, size: nil) }
            : details
        return SendRequest(
            id: id, sessionId: str(o, "sessionId"), account: str(o, "account"),
            to: str(o, "to") ?? "", cc: str(o, "cc") ?? "", bcc: str(o, "bcc") ?? "",
            subject: str(o, "subject") ?? "", body: str(o, "body") ?? "",
            attachments: attachments, status: str(o, "status")
        )
    }

    /// state.mailRequests[botId] 中待处理、且属于当前会话（有 sessionId 时）的发送卡。
    public static func pendingSends(_ state: JsonObject?, botId: String, sessionIds: Set<String>) -> [SendRequest] {
        let arr = state?["mailRequests"]?.objectValue?[botId]?.arrayValue ?? []
        return arr.compactMap(decodeSend)
            .filter { $0.status == "pending" && ($0.sessionId == nil || sessionIds.contains($0.sessionId!)) }
            .prefix(ChatBars.listMax).map { $0 }
    }

    /// 发件地址：按账号 id 查 connectors.mail.accounts，找不到时显示账号 id（网页端 mailFrom）。
    public static func fromAddress(_ state: JsonObject?, request: SendRequest) -> String {
        let mail = decode(state?["connectors"]?.objectValue?["mail"]?.objectValue)
        return mail.accounts.first { $0.id == request.account }?.address ?? (request.account ?? "")
    }

    /// 人类可读大小（网页端 humanSize）。
    public static func humanSize(_ bytes: Int64) -> String {
        if bytes >= 1024 * 1024 { return String(format: "%.1f MB", Double(bytes) / (1024.0 * 1024)) }
        if bytes >= 1024 { return "\(Int((Double(bytes) / 1024).rounded())) KB" }
        return "\(bytes) B"
    }

    public static func attachmentsText(_ request: SendRequest) -> String? {
        guard !request.attachments.isEmpty else { return nil }
        return request.attachments.map { a in
            a.size.map { "\(a.name) (\(humanSize($0)))" } ?? a.name
        }.joined(separator: ", ")
    }

    /// 发送卡上的规则（网页端 RULE_LABELS），随作答一起发送。
    public enum Rule: String, CaseIterable, Sendable {
        case requireApproval = "require-approval"
        case allowRecipient = "allow-recipient"
        case noDraft = "no-draft"

        public var label: String {
            switch self {
            case .requireApproval: return I18n.tr("需要审批", "Needs approval")
            case .allowRecipient: return I18n.tr("允许这些收件人", "Allow recipient")
            case .noDraft: return I18n.tr("允许此 Bot 直接发送", "Allow this Bot to send directly")
            }
        }
    }

    public struct Fields: Equatable, Sendable {
        public var to: String
        public var cc: String
        public var bcc: String
        public var subject: String
        public var body: String

        public init(to: String, cc: String, bcc: String, subject: String, body: String) {
            self.to = to
            self.cc = cc
            self.bcc = bcc
            self.subject = subject
            self.body = body
        }
    }

    /// 发送卡可发送：收件人非空（服务端在 to 为空时保留原收件人，界面直接要求填写）。
    public static func canSend(_ fields: Fields) -> Bool {
        !fields.to.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// 请求体（mail/index.js endpoints 的参数，源码核对）。
    public enum Requests {
        public static func add(_ address: String, _ password: String, _ provider: String, _ imapHost: String, _ smtpHost: String) -> String {
            "{\"address\":" + JsonString.of(address.trimmingCharacters(in: .whitespacesAndNewlines))
                + ",\"password\":" + JsonString.of(password)
                + ",\"provider\":" + JsonString.of(provider)
                + ",\"imapHost\":" + JsonString.of(imapHost.trimmingCharacters(in: .whitespacesAndNewlines))
                + ",\"smtpHost\":" + JsonString.of(smtpHost.trimmingCharacters(in: .whitespacesAndNewlines)) + "}"
        }

        public static func addGoogle(_ address: String) -> String {
            "{\"address\":" + JsonString.of(address.trimmingCharacters(in: .whitespacesAndNewlines)) + ",\"google\":true}"
        }

        public static func remove(_ id: String) -> String { "{\"id\":" + JsonString.of(id) + "}" }
        public static func removeRecipient(_ address: String) -> String { "{\"removeRecipient\":" + JsonString.of(address) + "}" }
        public static func botDirectOff(_ botId: String) -> String { "{\"botId\":" + JsonString.of(botId) + ",\"noDraft\":false}" }

        public static func signInCode(_ address: String?, _ input: String) -> String {
            "{" + (address.map { "\"address\":" + JsonString.of($0) + "," } ?? "") + "\"input\":" + JsonString.of(input.trimmingCharacters(in: .whitespacesAndNewlines)) + "}"
        }

        /// 发送带编辑后的字段与规则；放弃只带规则（网页端 MailSendCard.answer）。
        public static func sendAnswer(_ requestId: String, send: Bool, fields: Fields?, rule: Rule) -> String {
            var f = ""
            if send, let fields {
                f = ",\"fields\":{\"to\":" + JsonString.of(fields.to.trimmingCharacters(in: .whitespacesAndNewlines))
                    + ",\"cc\":" + JsonString.of(fields.cc.trimmingCharacters(in: .whitespacesAndNewlines))
                    + ",\"bcc\":" + JsonString.of(fields.bcc.trimmingCharacters(in: .whitespacesAndNewlines))
                    + ",\"subject\":" + JsonString.of(fields.subject.trimmingCharacters(in: .whitespacesAndNewlines))
                    + ",\"body\":" + JsonString.of(fields.body) + "}"
            }
            return "{\"requestId\":" + JsonString.of(requestId) + ",\"choice\":" + JsonString.of(send ? "send" : "cancel")
                + f + ",\"rule\":" + JsonString.of(rule.rawValue) + "}"
        }
    }
}
