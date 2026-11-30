import Foundation

/// IM 接入（macos-im-schedules-usage，对齐 Android ImBridges）：state.im（{connections[], platforms[]}）
/// 与 live imStatus 的解码、内置平台目录（字段、选项、密钥标记、扫码登录、开通步骤与链接）、
/// 状态合成与文案、聊天名称与绑定目标、添加校验、扫码登录应答与 im-* 请求体。
/// 复刻 ds-bot 0.3.10 的 src/host/im/index.js、src/shared/im-platforms.js 与 client.js
/// （tech/dsbot-api 的 im-endpoints-0310）。入口以 state.im 字段存在门控。
/// 密钥字段的值只进请求体：不写日志与诊断上报；视图只含密钥字段名。
public enum ImBridges {
    /// 服务端要等平台应答的端点：添加/更新时实时校验账号，扫码等待单次长轮询最长约 35 秒。
    public static let slowEndpoints: Set<String> = ["im-add", "im-update", "im-retry", "im-login-start", "im-login-wait"]

    public struct Field: Equatable, Sendable {
        public let key: String
        public let zh: String
        public let en: String
        public let secret: Bool
        /// 选项（key, 显示文案）。
        public let options: [(String, String)]
        public let hint: String?

        public init(key: String, zh: String, en: String, secret: Bool = false, options: [(String, String)] = [], hint: String? = nil) {
            self.key = key
            self.zh = zh
            self.en = en
            self.secret = secret
            self.options = options
            self.hint = hint
        }

        public var label: String { I18n.tr(zh, en) }

        public static func == (lhs: Field, rhs: Field) -> Bool {
            lhs.key == rhs.key && lhs.zh == rhs.zh && lhs.en == rhs.en && lhs.secret == rhs.secret
                && lhs.options.map(\.0) == rhs.options.map(\.0) && lhs.options.map(\.1) == rhs.options.map(\.1)
                && lhs.hint == rhs.hint
        }
    }

    public struct Platform: Equatable, Sendable {
        public let id: String
        public let zh: String
        public let en: String
        public let fields: [Field]
        public let qrLogin: Bool
        /// 开通步骤（中、英）。
        public let steps: [(String, String)]
        /// 开发者后台链接与站点名。
        public let link: (String, String)?
        /// 飞书 Lark 版的链接（domain=lark 时）。
        public let larkLink: (String, String)?

        public init(id: String, zh: String, en: String, fields: [Field], qrLogin: Bool = false,
                    steps: [(String, String)] = [], link: (String, String)? = nil, larkLink: (String, String)? = nil) {
            self.id = id
            self.zh = zh
            self.en = en
            self.fields = fields
            self.qrLogin = qrLogin
            self.steps = steps
            self.link = link
            self.larkLink = larkLink
        }

        public var name: String { I18n.tr(zh, en) }

        public static func == (lhs: Platform, rhs: Platform) -> Bool {
            lhs.id == rhs.id && lhs.zh == rhs.zh && lhs.en == rhs.en && lhs.fields == rhs.fields
                && lhs.qrLogin == rhs.qrLogin
                && lhs.steps.map { "\($0.0)\u{1}\($0.1)" } == rhs.steps.map { "\($0.0)\u{1}\($0.1)" }
                && lhs.link?.0 == rhs.link?.0 && lhs.link?.1 == rhs.link?.1
                && lhs.larkLink?.0 == rhs.larkLink?.0 && lhs.larkLink?.1 == rhs.larkLink?.1
        }
    }

    /// 0.3.10 平台目录（im-platforms.js 顺序；步骤与网页端 GUIDES 及其 ZH 词典同句）。
    public static let platforms: [Platform] = [
        Platform(
            id: "telegram", zh: "Telegram", en: "Telegram",
            fields: [Field(key: "token", zh: "Bot token", en: "Bot token", secret: true)],
            steps: [
                ("在 Telegram 里打开 @BotFather，发送 /newbot。", "In Telegram, open @BotFather and send /newbot."),
                ("给机器人起名字和用户名。", "Give the bot a name and a username."),
                ("把 BotFather 发来的 token 粘贴到下面。", "Paste the token that BotFather sends."),
            ],
            link: ("https://t.me/BotFather", "BotFather")
        ),
        Platform(
            id: "weixin", zh: "微信", en: "WeChat", fields: [], qrLogin: true,
            steps: [
                ("选好由哪个 Bot 回复。", "Choose the Bot that answers."),
                ("用手机微信扫码并确认。", "Scan the code with WeChat on your phone and confirm."),
            ]
        ),
        Platform(
            id: "feishu", zh: "飞书 / Lark", en: "Feishu / Lark",
            fields: [
                Field(key: "domain", zh: "版本", en: "Edition", options: [("feishu", "Feishu"), ("lark", "Lark")]),
                Field(key: "appId", zh: "App ID", en: "App ID"),
                Field(key: "appSecret", zh: "App Secret", en: "App Secret", secret: true),
            ],
            steps: [
                ("在开发者后台创建企业自建应用，添加「机器人」能力。", "Create a custom app in the developer console and add the bot capability."),
                ("开通读取和发送消息的权限。", "Grant the permissions to read and send messages."),
                ("从「凭证与基础信息」复制 App ID 和 App Secret 粘贴到下面，点连接。", "Paste the App ID and App Secret from Credentials, then connect."),
                ("在「事件与回调」里选择长连接接收事件，添加「接收消息」事件，然后发布版本。", "Under Events & callbacks, receive events through a long connection, add the receive message event, and publish a version."),
            ],
            link: ("https://open.feishu.cn/app", "open.feishu.cn"),
            larkLink: ("https://open.larksuite.com/app", "open.larksuite.com")
        ),
        Platform(
            id: "dingtalk", zh: "钉钉", en: "DingTalk",
            fields: [
                Field(key: "clientId", zh: "Client ID", en: "Client ID"),
                Field(key: "clientSecret", zh: "Client Secret", en: "Client Secret", secret: true),
            ],
            steps: [
                ("在开发者后台创建应用，添加机器人。", "Create an app in the developer console and add a robot."),
                ("消息接收模式选 Stream 模式，然后发布。", "Set the robot to receive messages in Stream mode, then publish it."),
                ("把 Client ID 和 Client Secret 粘贴到下面。", "Paste the Client ID and Client Secret."),
            ],
            link: ("https://open-dev.dingtalk.com/", "open-dev.dingtalk.com")
        ),
        Platform(
            id: "wecom", zh: "企业微信", en: "WeCom",
            fields: [
                Field(key: "botId", zh: "Bot ID", en: "Bot ID"),
                Field(key: "secret", zh: "Secret", en: "Secret", secret: true),
            ],
            steps: [
                ("在企业微信里创建智能机器人，选 API 模式、长连接。", "In WeCom, create an intelligent robot in API mode with a long connection."),
                ("把 Bot ID 和 Secret 粘贴到下面。", "Paste the Bot ID and Secret."),
            ],
            link: ("https://work.weixin.qq.com/", "work.weixin.qq.com")
        ),
        Platform(
            id: "qq", zh: "QQ", en: "QQ",
            fields: [
                Field(key: "appId", zh: "App ID", en: "App ID"),
                Field(key: "appSecret", zh: "App Secret", en: "App Secret", secret: true),
            ],
            steps: [
                ("在 QQ 开放平台创建机器人。", "Create a bot on the QQ Open Platform."),
                ("从开发设置里复制 App ID 和 App Secret 粘贴到下面。", "Paste the App ID and App Secret from the development settings."),
                ("机器人上线前，先把你的 QQ 号加进沙箱。", "Until the bot is published, add your QQ account to its sandbox."),
            ],
            link: ("https://q.qq.com/qqbot/", "q.qq.com")
        ),
        Platform(
            id: "discord", zh: "Discord", en: "Discord",
            fields: [Field(key: "token", zh: "Bot token", en: "Bot token", secret: true)],
            steps: [
                ("在 Developer Portal 创建应用，打开 Bot 页。", "Create an application in the Developer Portal and open Bot."),
                ("打开 Message Content Intent，再重置并复制 token。", "Turn on Message Content Intent, then reset and copy the token."),
                ("用 bot 权限范围把机器人邀请进你的服务器。", "Invite the bot to your server with the bot scope."),
            ],
            link: ("https://discord.com/developers/applications", "Developer Portal")
        ),
        Platform(
            id: "slack", zh: "Slack", en: "Slack",
            fields: [
                Field(key: "appToken", zh: "App-Level Token", en: "App-Level Token", secret: true, hint: "xapp-"),
                Field(key: "botToken", zh: "Bot Token", en: "Bot Token", secret: true, hint: "xoxb-"),
            ],
            steps: [
                ("创建应用，打开 Socket Mode。", "Create an app and turn on Socket Mode."),
                ("生成带 connections:write 的 App-Level Token。", "Make an app-level token with connections:write."),
                ("添加 app_mentions:read、chat:write、im:history、files:read 权限，订阅 app_mention 和 message.im 事件。", "Add the scopes app_mentions:read, chat:write, im:history and files:read, and subscribe to app_mention and message.im."),
                ("把应用安装到工作区，粘贴两个 token。", "Install the app to the workspace and paste both tokens."),
            ],
            link: ("https://api.slack.com/apps", "api.slack.com")
        ),
    ]

    /// 平台定义；未知 id 以 id 作名称、无字段（网页端 platformOf 的回退）。
    public static func platformOf(_ id: String) -> Platform {
        platforms.first { $0.id == id } ?? Platform(id: id, zh: id, en: id, fields: [])
    }

    /// 某平台当前要显示的后台链接（飞书按版本选飞书或 Lark）。
    public static func linkOf(_ platform: Platform, domain: String?) -> (String, String)? {
        platform.id == "feishu" && domain == "lark" ? platform.larkLink : platform.link
    }

    // ---- state ----

    public struct Paired: Equatable, Sendable {
        public let id: String
        public let name: String

        public init(id: String, name: String) {
            self.id = id
            self.name = name
        }
    }

    public struct Request: Equatable, Sendable {
        public let id: String
        public let name: String
        public let chatKey: String?
        public let chatKind: String?

        public init(id: String, name: String, chatKey: String?, chatKind: String?) {
            self.id = id
            self.name = name
            self.chatKey = chatKey
            self.chatKind = chatKind
        }
    }

    public struct Target: Equatable, Sendable {
        public let botId: String?
        public let roomId: String?

        public init(botId: String?, roomId: String?) {
            self.botId = botId
            self.roomId = roomId
        }

        public static func == (lhs: Target, rhs: Target) -> Bool {
            lhs.botId == rhs.botId && lhs.roomId == rhs.roomId
        }
    }

    public struct Chat: Equatable, Sendable {
        public let key: String
        public let kind: String
        public let title: String?
        public let target: Target?

        public init(key: String, kind: String, title: String?, target: Target?) {
            self.key = key
            self.kind = kind
            self.title = title
            self.target = target
        }
    }

    public struct Conn: Equatable, Sendable {
        public let id: String
        public let platform: String
        public let accountName: String?
        public let botId: String?
        public let settings: [String: String]
        public let enabled: Bool
        public let paired: [Paired]
        public let requests: [Request]
        public let chats: [Chat]

        public init(id: String, platform: String, accountName: String?, botId: String?, settings: [String: String],
                    enabled: Bool, paired: [Paired], requests: [Request], chats: [Chat]) {
            self.id = id
            self.platform = platform
            self.accountName = accountName
            self.botId = botId
            self.settings = settings
            self.enabled = enabled
            self.paired = paired
            self.requests = requests
            self.chats = chats
        }
    }

    public struct Status: Equatable, Sendable {
        public let state: String
        public let error: String?

        public init(state: String, error: String?) {
            self.state = state
            self.error = error
        }
    }

    public struct View: Equatable, Sendable {
        public let connections: [Conn]
        public let platforms: [String]

        public init(connections: [Conn], platforms: [String]) {
            self.connections = connections
            self.platforms = platforms
        }
    }

    /// 远端是否提供 IM 接入（state 含 im 对象）。
    public static func has(_ state: JsonObject?) -> Bool {
        state?.object("im") != nil
    }

    public static func view(_ state: JsonObject?) -> View? {
        guard let im = state?.object("im") else { return nil }
        let platforms = (im.array("platforms") ?? []).compactMap(\.stringValue)
        return View(connections: (im.array("connections") ?? []).compactMap { $0.objectValue }.compactMap(decodeConn), platforms: platforms)
    }

    public static func conn(_ state: JsonObject?, _ id: String) -> Conn? {
        view(state)?.connections.first { $0.id == id }
    }

    public static func decodeConn(_ o: JsonObject) -> Conn? {
        guard let id = o.nonEmptyString("id"), let platform = o.string("platform") else { return nil }
        var chats: [Chat] = []
        if let chatObj = o.object("chats") {
            for (key, v) in chatObj.entries {
                guard let c = v.objectValue else { continue }
                var target: Target?
                if let t = c.object("target") {
                    let tt = Target(botId: t.string("botId"), roomId: t.string("roomId"))
                    if tt.botId != nil || tt.roomId != nil { target = tt }
                }
                chats.append(Chat(key: key, kind: c.string("kind") ?? "direct", title: c.nonEmptyString("title"), target: target))
            }
        }
        var settings: [String: String] = [:]
        if let s = o.object("settings") {
            for (k, v) in s.entries {
                if let str = v.stringValue { settings[k] = str }
            }
        }
        return Conn(
            id: id,
            platform: platform,
            accountName: o.object("account")?.nonEmptyString("name"),
            botId: o.string("botId"),
            settings: settings,
            enabled: o.bool("enabled") != false,
            paired: (o.array("paired") ?? []).compactMap { $0.objectValue }.compactMap { p in
                p.string("id").map { Paired(id: $0, name: p.string("name") ?? $0) }
            },
            requests: (o.array("requests") ?? []).compactMap { $0.objectValue }.compactMap { r in
                r.string("id").map { Request(id: $0, name: r.string("name") ?? $0, chatKey: r.string("chatKey"), chatKind: r.string("chatKind")) }
            },
            chats: chats
        )
    }

    /// live imStatus[connId]。
    public static func statusOf(_ state: JsonObject?, _ connId: String) -> Status? {
        guard let s = state?.object("imStatus")?.object(connId) else { return nil }
        return Status(state: s.string("state") ?? "", error: s.nonEmptyString("error"))
    }

    /// 显示状态（网页端 stateOf）：停用 → off；ready/error/retrying/connecting 原样；其余视为连接中。
    public static func stateOf(_ conn: Conn, _ status: Status?) -> String {
        if !conn.enabled { return "off" }
        if let s = status?.state, ["ready", "error", "retrying", "connecting"].contains(s) { return s }
        return "connecting"
    }

    public static func stateText(_ conn: Conn, _ status: Status?) -> String {
        switch stateOf(conn, status) {
        case "off": return I18n.tr("已停用", "Disabled")
        case "ready": return I18n.tr("已连接", "Connected")
        case "retrying": return I18n.tr("正在重试…", "Retrying…")
        case "error": return I18n.tr("无法连接：", "Could not connect: ") + (status?.error ?? "")
        default: return I18n.tr("连接中…", "Connecting…")
        }
    }

    /// IM 机器人的显示名：账号名，否则平台名；账号名就是平台英文名（如微信的 "WeChat"）时按界面语言显示平台名。
    public static func title(_ conn: Conn) -> String {
        let platform = platformOf(conn.platform)
        if let name = conn.accountName, name != platform.en { return name }
        return platform.name
    }

    /// 扫码链接可在其他应用中打开（http/https）；否则只能复制或扫码。
    public static func openable(_ qr: String) -> Bool {
        qr.lowercased().hasPrefix("https://") || qr.lowercased().hasPrefix("http://")
    }

    /// 聊天名称（网页端 chatName）：标题 → 已配对账号名 → 「私聊」。
    public static func chatName(_ conn: Conn, _ chat: Chat) -> String {
        chat.title ?? conn.paired.first { $0.id == chat.key }?.name ?? I18n.tr("私聊", "Direct message")
    }

    /// 可添加的平台：远端声明且本 App 内置了表单定义的，按远端列出的顺序（同网页端）。
    public static func addablePlatforms(_ view: View) -> [Platform] {
        view.platforms.compactMap { id in platforms.first { $0.id == id } }
    }

    /// 远端声明、但本 App 没有表单定义的平台 id（只显示、不可添加，需更新 App）。
    public static func unknownPlatforms(_ view: View) -> [String] {
        view.platforms.filter { id in !platforms.contains { $0.id == id } }
    }

    /// 等待允许的请求（全部 IM 机器人）：(连接, 请求)。
    public static func waiting(_ view: View) -> [(Conn, Request)] {
        view.connections.flatMap { c in c.requests.map { (c, $0) } }
    }

    /// 可选的对话对象：state.bots 与 state.rooms 的 (id, 名称)，按 state 顺序。
    public static func bots(_ state: JsonObject?) -> [(String, String)] { named(state, "bots") }
    public static func rooms(_ state: JsonObject?) -> [(String, String)] { named(state, "rooms") }

    private static func named(_ state: JsonObject?, _ key: String) -> [(String, String)] {
        (state?.array(key) ?? []).compactMap { $0.objectValue }.compactMap { o in
            o.string("id").map { ($0, o.string("name") ?? $0) }
        }
    }

    /// 目标名称（Bot 或群聊名），找不到为 nil。
    public static func targetName(_ state: JsonObject?, _ target: Target?) -> String? {
        guard let target else { return nil }
        let list = target.botId != nil ? state?.array("bots") : state?.array("rooms")
        let id = target.botId ?? target.roomId
        return list?.compactMap(\.objectValue).first { $0.string("id") == id }?.string("name")
    }

    // ---- 添加 ----

    /// 表单值（按平台字段顺序）：选项字段缺省取第一个选项（网页端 cleanFields）。
    public static func formValues(_ platform: Platform, _ typed: [String: String]) -> [(String, String)] {
        platform.fields.map { f in
            if !f.options.isEmpty {
                let value = typed[f.key].flatMap { v in f.options.contains { $0.0 == v } ? v : nil } ?? f.options.first!.0
                return (f.key, value)
            }
            return (f.key, typed[f.key] ?? "")
        }
    }

    /// 添加的本地预校验：须选 Bot、非选项字段不能为空；扫码平台不经此表单。通过时 nil。
    public static func addProblem(_ platform: Platform, _ botId: String?, _ typed: [String: String]) -> String? {
        if botId == nil || botId!.isEmpty {
            return I18n.tr("先选择对话的 Bot", "Choose a Bot first")
        }
        if let f = platform.fields.first(where: { $0.options.isEmpty && (typed[$0.key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) {
            return I18n.tr("填写 \(f.label)", "\(f.label) is required")
        }
        return nil
    }

    // ---- 扫码登录 ----

    public struct LoginStart: Equatable, Sendable {
        public let loginId: String
        public let qr: String
        public let expiresAt: Int64?

        public init(loginId: String, qr: String, expiresAt: Int64?) {
            self.loginId = loginId
            self.qr = qr
            self.expiresAt = expiresAt
        }
    }

    public static func loginStart(_ value: JsonValue?) -> LoginStart? {
        guard let o = value?.objectValue,
              let loginId = o.nonEmptyString("loginId"),
              let qr = o.nonEmptyString("qr")
        else { return nil }
        return LoginStart(loginId: loginId, qr: qr, expiresAt: o.int64("expiresAt"))
    }

    /// im-login-wait 的状态：waiting | scanned | expired | done；未知按 waiting。
    public static func loginStatus(_ value: JsonValue?) -> String {
        guard let s = value?.objectValue?.string("status"),
              ["waiting", "scanned", "expired", "done"].contains(s)
        else { return "waiting" }
        return s
    }

    public static func loginCaption(_ status: String, hasCode: Bool) -> String {
        switch status {
        case "scanned": return I18n.tr("已扫码，请在手机上确认", "Scanned — confirm on the phone")
        case "expired": return I18n.tr("二维码已过期", "Code expired")
        default: return hasCode ? I18n.tr("用微信扫码", "Scan with WeChat") : I18n.tr("正在获取二维码…", "Getting a code…")
        }
    }

    /// 请求体（im/index.js endpoints 的参数，源码核对）。
    public enum Requests {
        static func idBody(_ id: String) -> String { "{\"id\":\(JsonString.of(id))}" }

        public static func add(_ platform: String, _ botId: String, _ fields: [(String, String)]) -> String {
            let body = fields.map { "\(JsonString.of($0.0)):\(JsonString.of($0.1.trimmingCharacters(in: .whitespacesAndNewlines)))" }
                .joined(separator: ",")
            return "{\"platform\":\(JsonString.of(platform)),\"botId\":\(JsonString.of(botId)),\"fields\":{\(body)}}"
        }

        public static func setEnabled(_ id: String, _ enabled: Bool) -> String {
            "{\"id\":\(JsonString.of(id)),\"enabled\":\(enabled)}"
        }

        public static func setBot(_ id: String, _ botId: String) -> String {
            "{\"id\":\(JsonString.of(id)),\"botId\":\(JsonString.of(botId))}"
        }

        public static func remove(_ id: String) -> String { idBody(id) }
        public static func retry(_ id: String) -> String { idBody(id) }

        public static func pair(_ id: String, _ senderId: String, _ allow: Bool) -> String {
            "{\"id\":\(JsonString.of(id)),\"senderId\":\(JsonString.of(senderId)),\"allow\":\(allow)}"
        }

        public static func unpair(_ id: String, _ senderId: String) -> String {
            "{\"id\":\(JsonString.of(id)),\"senderId\":\(JsonString.of(senderId))}"
        }

        /// target=nil 解除绑定（JSON null）。
        public static func bindChat(_ id: String, _ chatKey: String, _ target: Target?) -> String {
            let t: String
            if let target {
                if let botId = target.botId {
                    t = "{\"botId\":\(JsonString.of(botId))}"
                } else {
                    t = "{\"roomId\":\(JsonString.of(target.roomId ?? ""))}"
                }
            } else {
                t = "null"
            }
            return "{\"id\":\(JsonString.of(id)),\"chatKey\":\(JsonString.of(chatKey)),\"target\":\(t)}"
        }

        public static func removeChat(_ id: String, _ chatKey: String) -> String {
            "{\"id\":\(JsonString.of(id)),\"chatKey\":\(JsonString.of(chatKey)),\"remove\":true}"
        }

        public static func loginStart(_ platform: String, _ botId: String) -> String {
            "{\"platform\":\(JsonString.of(platform)),\"botId\":\(JsonString.of(botId))}"
        }

        public static func loginWait(_ platform: String, _ botId: String, _ loginId: String) -> String {
            "{\"platform\":\(JsonString.of(platform)),\"botId\":\(JsonString.of(botId)),\"loginId\":\(JsonString.of(loginId))}"
        }
    }
}
