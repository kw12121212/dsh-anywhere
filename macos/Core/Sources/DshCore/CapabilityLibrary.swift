import Foundation

/// 能力（macos-models-capabilities，对齐 Android CapabilityLibrary）：团队能力库（MCP stdio/HTTP、
/// 技能、能力包）、Bot 的常驻/按需挂载与 live capabilityStatuses 的解码与派生，以及
/// capability-save/delete/approve、bot-capability 请求体。复刻 ds-bot 0.3.10 的 src/host/capabilities.js
/// 与 client capability-settings.js。入口以 state.capabilities 字段存在门控（hello 不声明能力名）。
/// 能力的 env/headers/args 可含 $DSH_SECRET_<NAME> 引用：按原文处理，不解析、不写日志与诊断上报。
public enum CapabilityLibrary {
    public static let mcp = "mcp"
    public static let skill = "skill"
    public static let pack = "pack"
    public static let stdio = "stdio"
    public static let http = "streamable-http"

    /// 服务端保留的连接器名（capabilities.js CONNECTOR_IDS）。
    public static let reserved: Set<String> = ["github", "mail"]
    public static let nameMax = 32

    public struct Item: Equatable, Sendable {
        public let name: String
        public let kind: String
        public let description: String
        /// 提议它的 botId；null 为在界面上由用户添加。
        public let createdBy: String?
        public let approved: Bool
        public let transport: String?
        public let command: String?
        public let args: [String]
        /// 原始 env/headers 对象（值为字符串，可能含密钥引用）。
        public let env: JsonObject?
        public let url: String?
        public let headers: JsonObject?
        public let content: String?
        public let items: [String]

        public init(name: String, kind: String, description: String, createdBy: String?, approved: Bool,
                    transport: String?, command: String?, args: [String], env: JsonObject?,
                    url: String?, headers: JsonObject?, content: String?, items: [String]) {
            self.name = name
            self.kind = kind
            self.description = description
            self.createdBy = createdBy
            self.approved = approved
            self.transport = transport
            self.command = command
            self.args = args
            self.env = env
            self.url = url
            self.headers = headers
            self.content = content
            self.items = items
        }

        /// Bot 提议、尚未批准的本地命令 MCP（只有这类需要批准）。
        public var needsApproval: Bool { kind == mcp && transport == stdio && !approved }
    }

    public struct Status: Equatable, Sendable {
        public let state: String
        public let error: String?

        public init(state: String, error: String?) {
            self.state = state
            self.error = error
        }
    }

    public enum Mode: Equatable, Sendable {
        case always
        case catalog
        case off

        public var wire: String {
            switch self {
            case .always: return "always"
            case .catalog: return "catalog"
            case .off: return "off"
            }
        }
    }

    private static func str(_ o: JsonObject, _ k: String) -> String? {
        o[k].flatMap { $0.stringValue }
    }

    private static func strings(_ o: JsonObject, _ k: String) -> [String] {
        (o[k]?.arrayValue ?? []).compactMap { $0.stringValue }
    }

    /// 远端是否提供能力库（state 含 capabilities 数组）；旧版远端没有此字段时隐藏全部能力入口。
    public static func hasLibrary(_ state: JsonObject?) -> Bool {
        state?["capabilities"]?.arrayValue != nil
    }

    /// 能力库（按名称排序，与网页端 Shared capabilities 列表一致）；无效条目跳过。
    public static func library(_ state: JsonObject?) -> [Item] {
        ((state?["capabilities"]?.arrayValue) ?? []).compactMap(decodeItem).sorted { $0.name < $1.name }
    }

    public static func decodeItem(_ value: JsonValue) -> Item? {
        guard let o = value.objectValue else { return nil }
        guard let name = str(o, "name"), !name.isEmpty else { return nil }
        guard let kind = str(o, "kind") else { return nil }
        return Item(
            name: name,
            kind: kind,
            description: str(o, "description") ?? "",
            createdBy: str(o, "createdBy"),
            approved: o["approved"]?.boolValue == true,
            transport: str(o, "transport"),
            command: str(o, "command"),
            args: strings(o, "args"),
            env: o["env"]?.objectValue,
            url: str(o, "url"),
            headers: o["headers"]?.objectValue,
            content: str(o, "content"),
            items: strings(o, "items")
        )
    }

    private static func botObjects(_ state: JsonObject?) -> [JsonObject] {
        ((state?["bots"]?.arrayValue) ?? []).compactMap { $0.objectValue }
    }

    private static func bot(_ state: JsonObject?, _ botId: String) -> JsonObject? {
        botObjects(state).first { str($0, "id") == botId }
    }

    /// 该 Bot 上某项能力保存的挂载模式：bots[].capabilities=常驻，bots[].packs=按需目录，否则关闭。
    public static func savedMode(_ state: JsonObject?, _ botId: String, _ name: String) -> Mode {
        guard let b = bot(state, botId) else { return .off }
        if strings(b, "capabilities").contains(name) { return .always }
        if strings(b, "packs").contains(name) { return .catalog }
        return .off
    }

    /// Bot 详情「能力」行的摘要：常驻与按需各几项（只计能力库中存在的项）；都没有时为「未开启」。
    public static func botSummary(_ state: JsonObject?, _ botId: String) -> String {
        let names = Set(library(state).map(\.name))
        let b = bot(state, botId)
        let always = b.map { strings($0, "capabilities").filter { names.contains($0) }.count } ?? 0
        let catalog = b.map { strings($0, "packs").filter { names.contains($0) }.count } ?? 0
        if always == 0 && catalog == 0 { return I18n.tr("未开启能力", "None on") }
        var parts: [String] = []
        if always > 0 { parts.append(I18n.tr("\(always) 项常驻", "\(always) always on")) }
        if catalog > 0 { parts.append(I18n.tr("\(catalog) 项按需", "\(catalog) in catalog")) }
        return parts.joined(separator: " · ")
    }

    /// live capabilityStatuses[botId]（能力包已由服务端合成为子项最严重状态）。
    public static func botStatuses(_ state: JsonObject?, _ botId: String) -> [String: Status] {
        guard let all = state?["capabilityStatuses"]?.objectValue, let mine = all[botId]?.objectValue else { return [:] }
        var out: [String: Status] = [:]
        for (name, v) in mine.entries {
            guard let o = v.objectValue, let s = str(o, "state") else { continue }
            out[name] = Status(state: s, error: str(o, "error"))
        }
        return out
    }

    /// 严重程度（越大越严重）：出错 > 待批准 > 连接中 > 就绪；与上游 statusFor 的取值顺序一致。
    public static func severity(_ state: String) -> Int {
        switch state {
        case "error": return 3
        case "needs-approval": return 2
        case "connecting": return 1
        default: return 0
        }
    }

    /// 团队层面的单一状态：跨所有 Bot 取最严重者（同级取先出现者）；没有任何 Bot 上报时为 nil。
    public static func teamStatus(_ state: JsonObject?, _ name: String) -> Status? {
        var worst: Status?
        for b in botObjects(state) {
            guard let id = str(b, "id"), let s = botStatuses(state, id)[name] else { continue }
            if worst == nil || severity(s.state) > severity(worst!.state) { worst = s }
        }
        return worst
    }

    /// 使用该能力的 Bot 名（按 state.bots 顺序）：直接挂载（常驻或按需），或挂载了包含它的能力包。
    public static func users(_ state: JsonObject?, _ name: String) -> [String] {
        let packs = Set(library(state).filter { $0.kind == pack && $0.items.contains(name) }.map(\.name))
        return botObjects(state).filter { b in
            let attached = strings(b, "capabilities") + strings(b, "packs")
            return attached.contains(name) || attached.contains { packs.contains($0) }
        }.map { str($0, "name") ?? str($0, "id") ?? "" }
    }

    /// 来源：用户添加为 nil；否则为提议它的 Bot 名（Bot 已删除时为「已删除的 Bot」，不显示原始 id）。
    public static func sourceBot(_ state: JsonObject?, _ item: Item) -> String? {
        guard let by = item.createdBy else { return nil }
        guard let b = bot(state, by) else { return I18n.tr("已删除的 Bot", "a deleted Bot") }
        return str(b, "name") ?? by
    }

    /// 列表行显示的单一状态：待批准优先，其余取团队层面最严重状态；未被任何 Bot 使用时为 nil。
    public static func listStatus(_ state: JsonObject?, _ item: Item) -> Status? {
        if item.needsApproval { return Status(state: "needs-approval", error: nil) }
        return teamStatus(state, item.name)
    }

    public static func statusText(_ s: Status?) -> String? {
        switch s {
        case nil: return nil
        case .some(let v) where v.state == "ready": return I18n.tr("就绪", "Ready")
        case .some(let v) where v.state == "needs-approval": return I18n.tr("待批准", "Needs approval")
        case .some(let v) where v.state == "error": return I18n.tr("无法连接：", "Could not connect: ") + (v.error ?? "")
        default: return I18n.tr("连接中…", "Connecting…")
        }
    }

    public static func kindLabel(_ item: Item) -> String {
        switch item.kind {
        case mcp: return item.transport == stdio ? I18n.tr("MCP · 本地命令", "MCP · Local command") : I18n.tr("MCP · HTTP 服务", "MCP · HTTP server")
        case skill: return I18n.tr("技能", "Skill")
        case pack: return I18n.tr("能力包", "Pack")
        default: return item.kind
        }
    }

    /// 列表次要文字（网页端 CapabilityRow；种类已由标签显示）：能力包为说明 + 子项；其他为说明（可为空）。
    public static func secondary(_ item: Item) -> String {
        if item.kind == pack {
            var parts = [item.description]
            let joined = item.items.joined(separator: ", ")
            if joined.isEmpty {
                parts.append(I18n.tr("无内容", "No items"))
            } else {
                parts.append(joined)
            }
            return parts.filter { !$0.isEmpty }.joined(separator: " · ")
        }
        return item.description
    }

    /// 列表排序：待批准置顶，其次出错，其余按名称。
    public static func listOrder(_ state: JsonObject?, _ items: [Item]) -> [Item] {
        items.sorted { a, b in
            let ra = a.needsApproval ? 0 : (listStatus(state, a)?.state == "error" ? 1 : 2)
            let rb = b.needsApproval ? 0 : (listStatus(state, b)?.state == "error" ? 1 : 2)
            return ra == rb ? a.name < b.name : ra < rb
        }
    }

    /// Bot 能力页的一行（网页端 BotCapabilitiesCard）。
    public struct BotRow: Sendable, Equatable {
        public let item: Item
        public let mode: Mode
        /// 经由能力包生效的来源：(能力包名, 该包的模式)。
        public let viaPacks: [(String, Mode)]
        public let needsApproval: Bool
        /// 常驻且不待批准时显示的状态。
        public let status: Status?

        public init(item: Item, mode: Mode, viaPacks: [(String, Mode)], needsApproval: Bool, status: Status?) {
            self.item = item
            self.mode = mode
            self.viaPacks = viaPacks
            self.needsApproval = needsApproval
            self.status = status
        }

        public static func == (lhs: BotRow, rhs: BotRow) -> Bool {
            lhs.item == rhs.item && lhs.mode == rhs.mode && lhs.needsApproval == rhs.needsApproval && lhs.status == rhs.status
                && lhs.viaPacks.map { $0.0 } == rhs.viaPacks.map { $0.0 } && lhs.viaPacks.map { $0.1 } == rhs.viaPacks.map { $0.1 }
        }
    }

    /// Bot 能力页各行：能力包在前、其余按名称；modeOf 为各项的模式（缺省用已保存的模式，页面可传入乐观改写后的模式）。
    /// 经由能力包：本项非常驻时，列出把它包含在内且自身常驻的包（本项关闭时也列出按需的包）。
    public static func botRows(_ state: JsonObject?, _ botId: String, modeOf: ((String) -> Mode)? = nil) -> [BotRow] {
        let modeOf = modeOf ?? { savedMode(state, botId, $0) }
        let items = library(state).sorted { a, b in
            let pa = a.kind == pack ? 0 : 1
            let pb = b.kind == pack ? 0 : 1
            return pa == pb ? a.name < b.name : pa < pb
        }
        let statuses = botStatuses(state, botId)
        return items.map { item in
            let mode = modeOf(item.name)
            let via: [(String, Mode)] = mode == .always ? [] : items.filter { p in
                p.kind == pack && p.items.contains(item.name)
                    && (modeOf(p.name) == .always || (mode == .off && modeOf(p.name) == .catalog))
            }.map { ($0.name, modeOf($0.name)) }
            let approval = (mode != .off || !via.isEmpty) && item.needsApproval
            return BotRow(item: item, mode: mode, viaPacks: via, needsApproval: approval,
                          status: mode == .always && !approval ? statuses[item.name] : nil)
        }
    }

    public enum NameProblem: Equatable, Sendable { case invalid, reserved, taken }

    /// 名称本地预校验（与服务端 validateCapabilityName 同规则）；taken 为新建时已存在的名称。
    public static func nameProblem(_ raw: String, taken: [String] = []) -> NameProblem? {
        let name = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let r = try? NSRegularExpression(pattern: "^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$") else { return .invalid }
        if name.count > nameMax || name.isEmpty || r.firstMatch(in: name, range: NSRange(name.startIndex..., in: name)) == nil {
            return .invalid
        }
        if reserved.contains(name) { return .reserved }
        if taken.contains(name) { return .taken }
        return nil
    }

    public static func nameProblemText(_ p: NameProblem) -> String {
        switch p {
        case .invalid: return I18n.tr("名称只能用小写字母、数字与单个连字符，以字母开头，不超过 32 个字符。", "Use lowercase letters, digits, and single hyphens, starting with a letter, up to 32 characters.")
        case .reserved: return I18n.tr("这是连接器保留的名称，请换一个。", "That name is reserved for a connector. Choose another.")
        case .taken: return I18n.tr("已有同名能力，请换一个名称或编辑那一项。", "A capability with this name exists. Choose another or edit that one.")
        }
    }

    /// 编辑表单草稿（网页端 CapabilityForm）：参数每行一项，环境变量与请求头为 JSON 对象文本。
    public struct Draft: Equatable, Sendable {
        public var name: String
        public var kind: String
        public var description: String
        public var transport: String
        public var command: String
        public var argsText: String
        public var envText: String
        public var url: String
        public var headersText: String
        public var content: String
        public var items: [String]
        /// 编辑已保存能力时为原名（名称与种类不可改）。
        public var originalName: String?

        public init(name: String = "", kind: String = mcp, description: String = "", transport: String = stdio,
                    command: String = "", argsText: String = "", envText: String = "{}", url: String = "",
                    headersText: String = "{}", content: String = "", items: [String] = [], originalName: String? = nil) {
            self.name = name
            self.kind = kind
            self.description = description
            self.transport = transport
            self.command = command
            self.argsText = argsText
            self.envText = envText
            self.url = url
            self.headersText = headersText
            self.content = content
            self.items = items
            self.originalName = originalName
        }
    }

    /// 已保存能力 → 编辑草稿（JSON 对象按两空格缩进展开，与网页端一致）。
    public static func draftOf(_ item: Item) -> Draft {
        Draft(name: item.name, kind: item.kind, description: item.description,
              transport: item.transport ?? stdio, command: item.command ?? "",
              argsText: item.args.joined(separator: "\n"), envText: pretty(item.env),
              url: item.url ?? "", headersText: pretty(item.headers),
              content: item.content ?? "", items: item.items, originalName: item.name)
    }

    private static func pretty(_ o: JsonObject?) -> String {
        guard let o, !o.entries.isEmpty else { return "{}" }
        let body = o.entries.map { (k, v) in "  " + JsonString.of(k) + ": " + Json.encode(v) }.joined(separator: ",\n")
        return "{\n" + body + "\n}"
    }

    /// 能力包可选的子项：已保存的 MCP 与技能（不含自身）。
    public static func packCandidates(_ items: [Item], _ self: String) -> [Item] {
        items.filter { $0.name != self && ($0.kind == mcp || $0.kind == skill) }
    }

    public enum Built: Equatable, Sendable {
        case ok(payload: String)
        case invalid(message: String)
    }

    /// JSON 对象文本（空白视为 {}）→ 对象；不是对象或有非文本值时为 nil（服务端 stringMap 同样拒绝）。
    private static func parseMap(_ text: String) -> JsonObject? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let v = Json.parse(trimmed.isEmpty ? "{}" : trimmed)?.objectValue else { return nil }
        return v.entries.map(\.1).allSatisfy { $0.stringValue != nil } ? v : nil
    }

    /// 草稿 → capability-save 请求体；名称不合规、JSON 不是字符串值对象时返回 invalid（不发送）。
    /// 新建时 taken 为已有名称；编辑时不校验同名。
    public static func build(_ draft: Draft, taken: [String] = []) -> Built {
        let name = draft.name.trimmingCharacters(in: .whitespacesAndNewlines)
        if draft.originalName == nil, let p = nameProblem(name, taken: taken) {
            return .invalid(message: nameProblemText(p))
        }
        var f = "{"
        f += "\"name\":" + JsonString.of(name)
        f += ",\"kind\":" + JsonString.of(draft.kind)
        f += ",\"description\":" + JsonString.of(draft.description)
        if draft.kind == mcp && draft.transport == stdio {
            guard let env = parseMap(draft.envText) else {
                return .invalid(message: I18n.tr("环境变量须是值为文本的 JSON 对象。", "Environment must be a JSON object of text values."))
            }
            let args = draft.argsText.split(separator: "\n", omittingEmptySubsequences: true).map(String.init)
            f += ",\"transport\":\"stdio\",\"command\":" + JsonString.of(draft.command)
            f += ",\"args\":[" + args.map { JsonString.of($0) }.joined(separator: ",") + "]"
            f += ",\"env\":" + Json.encode(.object(env))
        } else if draft.kind == mcp {
            guard let headers = parseMap(draft.headersText) else {
                return .invalid(message: I18n.tr("请求头须是值为文本的 JSON 对象。", "Headers must be a JSON object of text values."))
            }
            f += ",\"transport\":\"streamable-http\",\"url\":" + JsonString.of(draft.url)
            f += ",\"headers\":" + Json.encode(.object(headers))
        } else if draft.kind == skill {
            f += ",\"content\":" + JsonString.of(draft.content)
        } else {
            f += ",\"items\":[" + draft.items.map { JsonString.of($0) }.joined(separator: ",") + "]"
        }
        return .ok(payload: f + "}")
    }

    public enum Requests {
        public static func delete(_ name: String) -> String { "{\"name\":" + JsonString.of(name) + "}" }
        public static func approve(_ name: String) -> String { "{\"name\":" + JsonString.of(name) + "}" }
        /// OFF 发 attached=false（mode 照发 always，服务端只在 attached 时使用）。
        public static func attach(_ botId: String, _ name: String, _ mode: Mode) -> String {
            "{\"botId\":" + JsonString.of(botId) + ",\"name\":" + JsonString.of(name)
                + ",\"attached\":" + (mode != .off ? "true" : "false")
                + ",\"mode\":" + JsonString.of(mode == .catalog ? "catalog" : "always") + "}"
        }
    }
}
