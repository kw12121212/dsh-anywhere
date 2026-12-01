import Foundation

/// 连接器（macos-secrets-connectors，对齐 Android ConnectorSettings）：live connectors 视图
/// （{connectors[], mail}）的解码、状态文案、按鉴权类型与状态派生的可用动作、已连接与类别分组、
/// 搜索、添加表单校验、导入扫描结果与各 connector-* 请求体。复刻 ds-bot 0.3.10 的
/// src/host/connectors/index.js（rowFor、endpoints）与 client.js。入口以 state.connectors 字段
/// 存在门控。key、token、Client Secret 只出现在请求体里：不写日志与诊断上报；视图不含任何凭据值。
public enum ConnectorSettings {
    public static let off = "off"
    public static let connecting = "connecting"
    public static let ready = "ready"
    public static let errorState = "error"
    public static let needsSignIn = "needs-sign-in"
    public static let needsClient = "needs-client"

    /// 邮箱在类别分组里的位置（网页端 ConnectorsPage 的 mailbox.category）。
    public static let mailCategory = "work"

    /// 服务端可能久等才应答的端点：登录验证（IMAP/SMTP 超时 60–120 秒）、发信、OAuth 发现与令牌校验、导入。
    public static let slowEndpoints: Set<String> = [
        "connector-connect", "connector-sign-in-code", "connector-client", "connector-retry",
        "connector-add", "connector-import", "connector-import-scan",
        "mail-account-add", "mail-send-answer", "mail-sign-in-code",
    ]

    public struct Auth: Equatable, Sendable {
        /// none | oauth | key | custom。
        public let kind: String
        /// OAuth 服务是否也接受粘贴 token（GitHub）。
        public let token: Bool
        /// 内置的公共客户端 id（GitHub 设备码）；nil 为无。
        public let clientId: String?
        public let deviceFlow: Bool
        /// key 类服务获取 key 的地址。
        public let keyUrl: String?
        /// 需要用户自带客户端的服务（Slack）：kind 与应用设置地址。
        public let clientSetupKind: String?
        public let clientSetupAppUrl: String?
    }

    public enum Pending: Equatable, Sendable {
        /// 浏览器登录：授权地址（回调落在 DS-Bot 所在电脑的 127.0.0.1）。
        case browser(url: String)
        /// 设备码登录：用户码与验证地址。
        case device(userCode: String, verificationUri: String)
    }

    public struct Row: Equatable, Sendable {
        public let id: String
        public let name: String
        public let category: String
        public let about: String
        public let auth: Auth
        public let state: String
        public let error: String?
        public let account: String?
        /// 只读开关的当前值；nil 表示此行不提供只读开关（未连接或非远程服务）。
        public let readOnly: Bool?
        public let offFor: [String]
        public let tools: Int
        public let custom: Bool
        public let pending: Pending?
        public let redirectUri: String?

        /// 已开启（网页端 ConnectorRow 的 on）：除未连接与等待客户端外的状态。
        public var on: Bool { state != off && state != needsClient }
    }

    public struct View: Equatable, Sendable {
        public let rows: [Row]
        public let mail: MailSettings.Mail
    }

    private static func str(_ o: JsonObject, _ k: String) -> String? {
        o[k].flatMap { $0.stringValue }
    }

    private static func bool(_ o: JsonObject, _ k: String) -> Bool {
        o[k]?.boolValue == true
    }

    private static func strings(_ o: JsonObject, _ k: String) -> [String] {
        (o[k]?.arrayValue ?? []).compactMap { $0.stringValue }
    }

    /// 远端是否提供连接器（state 含 connectors 对象）；旧版远端没有此字段时隐藏连接器入口。
    public static func has(_ state: JsonObject?) -> Bool {
        state?["connectors"]?.objectValue != nil
    }

    /// state 中的连接器视图；没有时 nil。
    public static func view(_ state: JsonObject?) -> View? {
        decodeView(state?["connectors"])
    }

    /// 解码 connectorsView（state.connectors 或写端点应答；connector-import 的 {view, created} 取 view）。
    public static func decodeView(_ value: JsonValue?) -> View? {
        guard let o = value?.objectValue else { return nil }
        if let inner = o["view"]?.objectValue, o["created"] != nil {
            return decodeView(.object(inner))
        }
        let rows = (o["connectors"]?.arrayValue ?? [])
            .compactMap(decodeRow)
            .filter { $0.id != "mail" }
        return View(rows: rows, mail: MailSettings.decode(o["mail"]?.objectValue))
    }

    public static func decodeRow(_ value: JsonValue) -> Row? {
        guard let o = value.objectValue else { return nil }
        guard let id = str(o, "id"), !id.isEmpty else { return nil }
        let a = o["auth"]?.objectValue
        let client = a?["client"]?.objectValue
        let setup = a?["clientSetup"]?.objectValue
        let auth = Auth(
            kind: a.flatMap { str($0, "kind") } ?? "none",
            token: a.map { bool($0, "token") } ?? false,
            clientId: client.flatMap { str($0, "id") }.flatMap { $0.isEmpty ? nil : $0 },
            deviceFlow: client.map { bool($0, "deviceFlow") } ?? false,
            keyUrl: a.flatMap { str($0, "keyUrl") }.flatMap { $0.isEmpty ? nil : $0 },
            clientSetupKind: setup.flatMap { str($0, "kind") },
            clientSetupAppUrl: setup.flatMap { str($0, "appUrl") }.flatMap { $0.isEmpty ? nil : $0 }
        )
        let p = o["pending"]?.objectValue
        var pending: Pending?
        switch p.flatMap({ str($0, "kind") }) {
        case "browser":
            if let url = p.flatMap({ str($0, "url") }), !url.isEmpty {
                pending = .browser(url: url)
            }
        case "device":
            if let code = p.flatMap({ str($0, "userCode") }), !code.isEmpty,
               let uri = p.flatMap({ str($0, "verificationUri") }), !uri.isEmpty {
                pending = .device(userCode: code, verificationUri: uri)
            }
        default:
            pending = nil
        }
        let tools = o["tools"]?.numberRaw.flatMap(Double.init).flatMap { $0 == $0.rounded() ? Int($0) : nil } ?? 0
        return Row(
            id: id,
            name: str(o, "name").flatMap { $0.isEmpty ? nil : $0 } ?? id,
            category: str(o, "category") ?? "custom",
            about: str(o, "about") ?? "",
            auth: auth,
            state: str(o, "state") ?? off,
            error: str(o, "error").flatMap { $0.isEmpty ? nil : $0 },
            account: str(o, "account").flatMap { $0.isEmpty ? nil : $0 },
            readOnly: o["readOnly"]?.boolValue,
            offFor: strings(o, "offFor"),
            tools: tools,
            custom: bool(o, "custom"),
            pending: pending,
            redirectUri: str(o, "redirectUri").flatMap { $0.isEmpty ? nil : $0 }
        )
    }

    public static func row(_ state: JsonObject?, id: String) -> Row? {
        view(state)?.rows.first { $0.id == id }
    }

    // ---- 文案 ----

    /// 一行状态（网页端 statusText2）；未连接时为简介。
    public static func statusText(_ row: Row) -> String {
        switch row.state {
        case connecting:
            return row.pending != nil ? I18n.tr("等待登录…", "Waiting for sign-in…") : I18n.tr("连接中…", "Connecting…")
        case needsSignIn:
            return I18n.tr("需要重新登录", "Sign in again")
        case needsClient:
            return I18n.tr("这个服务需要应用客户端 ID", "This service needs an app client ID")
        case errorState:
            return I18n.tr("无法连接：", "Could not connect: ") + (row.error ?? "")
        case ready:
            let who = row.account.map { I18n.tr("已连接：\($0)", "Connected as \($0)") } ?? I18n.tr("已连接", "Connected")
            return row.tools > 0 ? who + " · " + I18n.tr("\(row.tools) 个工具", "\(row.tools) tools") : who
        default:
            return aboutText(row.about)
        }
    }

    /// 目录中英文简介的中文（网页端 ZH 词典同句）；未收录的原样显示。
    public static func aboutText(_ about: String) -> String {
        if I18n.lang == .en { return about }
        return aboutZh[about] ?? about
    }

    static let aboutZh: [String: String] = [
        "Repositories, issues, and pull requests": "仓库、issue 和 PR",
        "Pages, databases, and wiki content": "页面、数据库和 Wiki 内容",
        "Issues, projects, and cycles": "Issue、项目和迭代",
        "Jira issues and Confluence pages": "Jira 工单和 Confluence 页面",
        "Errors, traces, and releases": "错误、调用链和发布",
        "Payments, invoices, and customers": "支付、发票和客户",
        "Orders, payments, and invoices": "订单、支付和发票",
        "Payments, orders, and catalog": "支付、订单和商品目录",
        "Workers, DNS, and account resources": "Workers、DNS 和账户资源",
        "Projects, deployments, and logs": "项目、部署和日志",
        "Databases, tables, and project settings": "数据库、数据表和项目设置",
        "Postgres databases and branches": "Postgres 数据库和分支",
        "Design files, components, and comments": "设计文件、组件和评论",
        "Designs, folders, and exports": "设计稿、文件夹和导出",
        "Conversations, contacts, and articles": "会话、联系人和文章",
        "Boards, items, and workflows": "看板、条目和工作流",
        "Sites, pages, and CMS content": "站点、页面和 CMS 内容",
        "Sites, pages, and site content": "站点、页面和站点内容",
        "Sites, deploys, and forms": "站点、部署和表单",
        "Bases, tables, and records": "Bases、表和记录",
        "Files and folders": "文件和文件夹",
        "Zaps and app actions": "Zap 和应用操作",
        "Tasks, lists, and docs": "任务、清单和文档",
        "Tasks and projects": "任务和项目",
        "Boards and whiteboard items": "白板和白板条目",
        "CRM records, lists, and notes": "CRM 记录、列表和备注",
        "Collections, requests, and workspaces": "集合、请求和工作区",
        "Tasks, projects, and workspaces": "任务、项目和工作区",
        "Files, folders, and metadata": "文件、文件夹和元数据",
        "Contacts, deals, and tickets": "联系人、交易和工单",
        "Channels and messages": "频道和消息",
        "Models, datasets, and Spaces": "模型、数据集和 Space",
        "Web search for agents": "面向 Agent 的网络搜索",
        "Documentation for public code repositories": "公开代码仓库的文档",
        "Library documentation and code examples": "库文档和代码示例",
        "Microsoft product documentation": "微软产品文档",
        "Cloudflare product documentation": "Cloudflare 产品文档",
        "Maps, places, and routes in China": "中国地图、地点和路线",
    ]

    /// 类别顺序与名称（网页端 CATEGORIES，另加自加服务器）。
    public static let categories: [String] = ["dev", "docs", "work", "design", "data", "commerce", "search", "custom"]

    public static func categoryLabel(_ category: String) -> String {
        switch category {
        case "dev": return I18n.tr("开发", "Developer")
        case "docs": return I18n.tr("文档与文件", "Docs & files")
        case "work": return I18n.tr("工作", "Work")
        case "design": return I18n.tr("设计", "Design")
        case "data": return I18n.tr("数据", "Data")
        case "commerce": return I18n.tr("商务", "Commerce")
        case "search": return I18n.tr("搜索", "Search")
        default: return I18n.tr("其他 MCP 服务器", "Other MCP server")
        }
    }

    // ---- 动作（网页端 ConnectorRow） ----

    /// 「连接」的具体做法：直接连接、填 key、填 token、浏览器/设备码登录。
    public enum ConnectKind: Equatable, Sendable { case direct, key, token, signIn }

    public enum Action: Equatable, Sendable { case connect, useToken, signInAgain, retry, disconnect, remove }

    /// 未连接时点「连接」：none 直连；key 填 key；oauth 有内置客户端或不接受 token 时登录，否则填 token；custom 无。
    public static func connectKind(_ row: Row) -> ConnectKind? {
        switch row.auth.kind {
        case "none": return .direct
        case "key": return .key
        case "oauth":
            if row.auth.clientId != nil || !row.auth.token { return .signIn }
            return .token
        default: return nil
        }
    }

    /// 行上的按钮。等待登录或等待客户端时为空（只显示登录面板/客户端表单）。
    public static func actions(_ row: Row) -> [Action] {
        if row.pending != nil || row.state == needsClient { return [] }
        if row.state == needsSignIn { return [.signInAgain, .disconnect] }
        if row.state == errorState { return [.retry, row.custom ? .remove : .disconnect] }
        if row.on { return [row.custom ? .remove : .disconnect] }
        var list: [Action] = []
        if row.auth.kind == "oauth" && row.auth.token && row.auth.clientId != nil {
            list.append(.useToken)
        }
        if connectKind(row) != nil { list.append(.connect) }
        if row.custom { list.append(.remove) }
        return list
    }

    /// 等待客户端（Slack 等）且没有进行中的登录时显示客户端表单。
    public static func showClientForm(_ row: Row) -> Bool {
        row.state == needsClient && row.pending == nil
    }

    /// 已连接的远程服务显示只读开关。
    public static func showReadOnly(_ row: Row) -> Bool {
        row.readOnly != nil && row.on && row.state == ready
    }

    /// 设备码登录页上可「改用 token」（服务同时接受 token 时）。
    public static func deviceAllowsToken(_ row: Row) -> Bool {
        row.auth.token
    }

    /// 去掉协议头显示地址。
    public static func hostOf(_ uri: String) -> String {
        var s = uri
        if s.lowercased().hasPrefix("https://") { s.removeFirst(8) }
        else if s.lowercased().hasPrefix("http://") { s.removeFirst(7) }
        return s
    }

    // ---- 分组与搜索（网页端 ConnectorsPage） ----

    /// 列表上的一项：连接器或邮箱。
    public enum Entry: Equatable, Sendable, Identifiable {
        case connector(Row)
        case mailbox(MailSettings.Mail)

        public var id: String {
            switch self {
            case .connector(let row): return row.id
            case .mailbox: return "mail"
            }
        }
    }

    public struct Section: Equatable, Sendable {
        public let key: String
        public let title: String
        public let entries: [Entry]
    }

    /// 是否算「已连接」：已开启或有进行中的登录（网页端 connected）。
    public static func isConnected(_ row: Row) -> Bool {
        row.state != off || row.pending != nil
    }

    public static func mailboxConnected(_ mail: MailSettings.Mail) -> Bool {
        !mail.accounts.isEmpty || !mail.pending.isEmpty
    }

    /// 名称或简介（含中文简介）包含查询词（不区分大小写）。
    public static func matches(_ query: String, _ texts: String...) -> Bool {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return q.isEmpty || texts.joined(separator: " ").lowercased().contains(q)
    }

    /// 列表分组：无查询时「已连接」在前（邮箱有账号或待登录时在其中、排第一），其余未连接的按类别分组；
    /// 有查询时只返回一组匹配结果。空组不返回。
    public static func sections(_ view: View, query: String) -> [Section] {
        let mailEntry = Entry.mailbox(view.mail)
        let mailName = I18n.tr("邮箱", "Mailbox")
        if !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            var found: [Entry] = []
            if matches(query, mailName, "Mailbox", MailSettings.about) { found.append(mailEntry) }
            for r in view.rows where matches(query, r.name, r.about, aboutText(r.about)) {
                found.append(.connector(r))
            }
            return found.isEmpty ? [] : [Section(key: "search", title: I18n.tr("搜索结果", "Results"), entries: found)]
        }
        var out: [Section] = []
        var connected: [Entry] = []
        if mailboxConnected(view.mail) { connected.append(mailEntry) }
        for r in view.rows where isConnected(r) { connected.append(.connector(r)) }
        if !connected.isEmpty {
            out.append(Section(key: "connected", title: I18n.tr("已连接", "Connected"), entries: connected))
        }
        for c in categories {
            var entries: [Entry] = []
            if c == mailCategory && !mailboxConnected(view.mail) { entries.append(mailEntry) }
            for r in view.rows where !isConnected(r) && (r.category == c || (c == "custom" && !categories.contains(r.category))) {
                entries.append(.connector(r))
            }
            if !entries.isEmpty {
                out.append(Section(key: c, title: categoryLabel(c), entries: entries))
            }
        }
        return out
    }

    /// Bot 详情「连接器」分组可开关的连接器：已连接（ready）的（邮箱不在内）。
    public static func botRows(_ view: View?) -> [Row] {
        (view?.rows ?? []).filter { $0.state == ready }
    }

    /// 某连接器对 Bot 打开/关闭后的 offFor（网页端 BotConnectors）。
    public static func offForToggled(_ row: Row, botId: String, on: Bool) -> [String] {
        if on { return row.offFor.filter { $0 != botId } }
        return row.offFor.filter { $0 != botId } + [botId]
    }

    // ---- 添加其他 MCP 服务器 ----

    public enum AddKind: Equatable, Sendable { case url, command }

    /// 本地预校验（服务端 connector-add 同规则）；通过时 nil。
    public static func addProblem(kind: AddKind, name: String, url: String, command: String) -> String? {
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmedName.isEmpty { return I18n.tr("填写名称", "Name the connector") }
        let trimmedUrl = url.trimmingCharacters(in: .whitespacesAndNewlines)
        if kind == .url && trimmedUrl.isEmpty { return I18n.tr("填写服务器地址", "Enter the server address") }
        if kind == .url {
            let lower = trimmedUrl.lowercased()
            let https = lower.hasPrefix("https://")
            let localHttp = lower.hasPrefix("http://localhost") || lower.hasPrefix("http://127.")
            if !https && !localHttp {
                return I18n.tr("连接器地址必须以 https:// 开头", "Connector addresses must start with https://")
            }
        }
        if kind == .command && command.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return I18n.tr("填写命令", "Enter a command")
        }
        return nil
    }

    /// 导入扫描到的一项（只显示名称、来源与地址或命令，不含 env/headers 的值）。
    public struct ImportItem: Equatable, Sendable, Identifiable {
        public let source: String
        public let name: String
        public let url: String?
        public let command: String?
        public let args: [String]

        public var id: String { "\(source):\(name)" }
        public var target: String {
            url ?? ([command].compactMap { $0 } + args).joined(separator: " ")
        }
    }

    /// connector-import-scan 应答：数组（或 {items:[]}）。
    public static func importItems(_ value: JsonValue?) -> [ImportItem] {
        let list = value?.arrayValue ?? value?.objectValue?["items"]?.arrayValue ?? []
        return list.compactMap { v in
            guard let o = v.objectValue else { return nil }
            guard let source = o["source"]?.stringValue else { return nil }
            guard let name = o["name"]?.stringValue, !name.isEmpty else { return nil }
            return ImportItem(source: source, name: name, url: o["url"]?.stringValue,
                              command: o["command"]?.stringValue,
                              args: strings(o, "args"))
        }
    }

    public static func sourceLabel(_ source: String) -> String {
        switch source {
        case "claude": return "Claude Desktop"
        case "cursor": return "Cursor"
        case "vscode": return "VS Code"
        default: return source
        }
    }

    /// 请求体（connectors/index.js endpoints 的参数，源码核对）。
    public enum Requests {
        static func idJson(_ id: String) -> String { "{\"id\":" + JsonString.of(id) + "}" }

        public static func connect(_ id: String) -> String { idJson(id) }
        public static func connectKey(_ id: String, _ key: String) -> String {
            "{\"id\":" + JsonString.of(id) + ",\"key\":" + JsonString.of(key.trimmingCharacters(in: .whitespacesAndNewlines)) + "}"
        }
        public static func connectToken(_ id: String, _ token: String) -> String {
            "{\"id\":" + JsonString.of(id) + ",\"token\":" + JsonString.of(token.trimmingCharacters(in: .whitespacesAndNewlines)) + "}"
        }
        public static func disconnect(_ id: String) -> String { idJson(id) }
        public static func remove(_ id: String) -> String { idJson(id) }
        public static func retry(_ id: String) -> String { idJson(id) }
        public static func cancel(_ id: String) -> String { idJson(id) }
        public static func signInCode(_ id: String, _ input: String) -> String {
            "{\"id\":" + JsonString.of(id) + ",\"input\":" + JsonString.of(input.trimmingCharacters(in: .whitespacesAndNewlines)) + "}"
        }
        public static func client(_ id: String, _ clientId: String, _ clientSecret: String?) -> String {
            var secret = ""
            if let raw = clientSecret?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty {
                secret = ",\"clientSecret\":" + JsonString.of(raw)
            }
            return "{\"id\":" + JsonString.of(id) + ",\"clientId\":" + JsonString.of(clientId.trimmingCharacters(in: .whitespacesAndNewlines)) + secret + "}"
        }
        public static func setReadOnly(_ id: String, _ readOnly: Bool) -> String {
            "{\"id\":" + JsonString.of(id) + ",\"readOnly\":\(readOnly)}"
        }
        public static func setOffFor(_ id: String, _ offFor: [String]) -> String {
            "{\"id\":" + JsonString.of(id) + ",\"offFor\":[" + offFor.map(JsonString.of).joined(separator: ",") + "]}"
        }
        public static func addUrl(_ name: String, _ url: String, oauth: Bool) -> String {
            "{\"name\":" + JsonString.of(name.trimmingCharacters(in: .whitespacesAndNewlines))
                + ",\"url\":" + JsonString.of(url.trimmingCharacters(in: .whitespacesAndNewlines))
                + (oauth ? ",\"oauth\":true" : "") + "}"
        }
        public static func addCommand(_ name: String, _ command: String) -> String {
            "{\"name\":" + JsonString.of(name.trimmingCharacters(in: .whitespacesAndNewlines))
                + ",\"command\":" + JsonString.of(command.trimmingCharacters(in: .whitespacesAndNewlines)) + "}"
        }
        public static func importScan() -> String { "{}" }
        public static func `import`(_ items: [ImportItem]) -> String {
            "{\"items\":[" + items.map { "{\"source\":" + JsonString.of($0.source) + ",\"name\":" + JsonString.of($0.name) + "}" }.joined(separator: ",") + "]}"
        }
    }
}
