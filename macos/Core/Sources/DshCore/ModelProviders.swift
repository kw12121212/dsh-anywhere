import Foundation

/// 模型与服务商（macos-models-capabilities，对齐 Android ModelProviders）：providers 应答解码、
/// key 状态、使用者、模型草稿（网页端 draftFrom/draftSummary）与受影响 Bot、key 预校验（上游 checkKey）、
/// 自定义服务商校验与 provider-* 请求体。复刻 ds-bot 0.3.10 的 src/host/providers.js 与 client.js。
/// API key 只进请求体：不写日志与诊断上报；视图只含 key 是否已设置。
public enum ModelProviders {
    /// 会请求外部端点或重算模型目录的端点：长读超时。
    public static let slowEndpoints: Set<String> = ["providers", "models", "provider-models", "provider-add", "provider-models-save", "provider-detail", "provider-save"]

    public static let maxModels = 500
    public static let nameMax = 80

    public struct ModelRef: Equatable, Sendable {
        public let id: String
        public let ref: String
        public let name: String

        public init(id: String, ref: String, name: String) {
            self.id = id
            self.ref = ref
            self.name = name
        }
    }

    public struct Key: Equatable, Sendable {
        public let configured: Bool
        public let writable: Bool

        public init(configured: Bool, writable: Bool) {
            self.configured = configured
            self.writable = writable
        }
    }

    public struct Provider: Equatable, Sendable {
        public let id: String
        public let name: String
        public let models: [ModelRef]
        public let declaredModels: [ModelRef]
        public let refreshable: Bool
        /// null：该路由不用 API key。
        public let key: Key?
        public let removable: Bool
        public let custom: Bool
        public let error: String?

        public init(id: String, name: String, models: [ModelRef], declaredModels: [ModelRef],
                    refreshable: Bool, key: Key?, removable: Bool, custom: Bool, error: String?) {
            self.id = id
            self.name = name
            self.models = models
            self.declaredModels = declaredModels
            self.refreshable = refreshable
            self.key = key
            self.removable = removable
            self.custom = custom
            self.error = error
        }
    }

    public struct Addable: Equatable, Sendable {
        public let id: String
        public let name: String

        public init(id: String, name: String) {
            self.id = id
            self.name = name
        }
    }

    /// revision：设置的 revision 原样 JSON 文本（数字或字符串，保存模型时原样回传；上游以 !== 比较）。
    public struct View: Equatable, Sendable {
        public let available: Bool
        public let providers: [Provider]
        public let addable: [Addable]
        public let protocols: [String]
        public let revision: String?

        public init(available: Bool, providers: [Provider], addable: [Addable], protocols: [String], revision: String?) {
            self.available = available
            self.providers = providers
            self.addable = addable
            self.protocols = protocols
            self.revision = revision
        }
    }

    // ---- 解码 ----

    private static func str(_ o: JsonObject, _ k: String) -> String? {
        o[k].flatMap { $0.stringValue }
    }

    private static func bool(_ o: JsonObject, _ k: String) -> Bool {
        o[k]?.boolValue == true
    }

    private static func objects(_ o: JsonObject, _ k: String) -> [JsonObject] {
        (o[k]?.arrayValue ?? []).compactMap { $0.objectValue }
    }

    private static func refs(_ o: JsonObject, _ k: String, _ provider: String) -> [ModelRef] {
        objects(o, k).compactMap { m in
            guard let id = str(m, "id"), !id.isEmpty else { return nil }
            return ModelRef(id: id,
                            ref: str(m, "ref") ?? "\(provider)/\(id)",
                            name: (str(m, "name").flatMap { $0.isEmpty ? nil : $0 }) ?? id)
        }
    }

    /// providers 应答（写端点也返回同一视图）；不是对象时 nil。
    public static func decode(_ value: JsonValue?) -> View? {
        guard let o = value?.objectValue else { return nil }
        if o["available"]?.boolValue == false {
            return View(available: false, providers: [], addable: [], protocols: [], revision: nil)
        }
        let providers = objects(o, "providers").compactMap { p -> Provider? in
            guard let id = str(p, "id"), !id.isEmpty else { return nil }
            let k = p["key"]?.objectValue
            return Provider(
                id: id,
                name: (str(p, "name").flatMap { $0.isEmpty ? nil : $0 }) ?? id,
                models: refs(p, "models", id),
                declaredModels: refs(p, "declaredModels", id),
                refreshable: bool(p, "refreshable"),
                key: k.map { Key(configured: $0["configured"]?.boolValue == true, writable: $0["writable"]?.boolValue != false) },
                removable: bool(p, "removable"),
                custom: bool(p, "custom"),
                error: str(p, "error").flatMap { $0.isEmpty ? nil : $0 }
            )
        }
        let addable = objects(o, "addable").compactMap { a -> Addable? in
            guard let id = str(a, "id") else { return nil }
            return Addable(id: id, name: str(a, "name") ?? id)
        }.sorted { $0.name.lowercased() < $1.name.lowercased() }
        let protocols = (o["protocols"]?.arrayValue ?? []).compactMap { $0.stringValue }
        let revision: String?
        switch o["revision"] {
        case .string(let s): revision = Json.encode(.string(s))
        case .number(let n): revision = Json.encode(.number(n))
        default: revision = nil
        }
        return View(available: true, providers: providers, addable: addable, protocols: protocols, revision: revision)
    }

    // ---- 文案与派生 ----

    /// key 状态文案（网页端 keyState）；不用 key 的路由为 nil。
    public static func keyText(_ key: Key?) -> String? {
        switch key {
        case nil: return nil
        case .some(let k) where !k.configured: return I18n.tr("需要 API key", "Needs an API key")
        case .some(let k) where k.writable: return I18n.tr("key 已设置", "Key set")
        default: return I18n.tr("key 在 DS Bot 之外设置", "Key set outside DS Bot")
        }
    }

    /// 服务商行的说明：出错原因，否则模型数。
    public static func hint(_ p: Provider) -> String {
        if let error = p.error { return error }
        if p.models.isEmpty { return I18n.tr("没有模型", "No models") }
        return I18n.tr("\(p.models.count) 个模型", "\(p.models.count) models")
    }

    /// 协议显示名（网页端 PROTOCOL_NAMES）。
    public static func protocolName(_ api: String) -> String {
        switch api {
        case "openai-completions": return "OpenAI Chat Completions"
        case "openai-responses": return "OpenAI Responses"
        case "anthropic-messages": return "Anthropic Messages"
        case "google-generative-ai": return "Google Gemini"
        default: return api
        }
    }

    public struct BotRef: Equatable, Sendable {
        public let id: String
        public let name: String
        public let model: String?
        public let appliedModel: String?

        public init(id: String, name: String, model: String?, appliedModel: String?) {
            self.id = id
            self.name = name
            self.model = model
            self.appliedModel = appliedModel
        }

        /// Bot 的当前模型：要求的优先于已应用的（网页端 modelRefOf）。
        public var current: String? { model ?? appliedModel }
    }

    public static func bots(_ state: JsonObject?) -> [BotRef] {
        ((state?["bots"]?.arrayValue) ?? []).compactMap { $0.objectValue }.compactMap { b in
            guard let id = str(b, "id") else { return nil }
            return BotRef(id: id, name: str(b, "name") ?? id, model: str(b, "model"), appliedModel: str(b, "appliedModel"))
        }
    }

    /// 上游已知的本地 Agent CLI（client.js AGENT_BADGES 的键，路由为 local-<键>）。
    private static let agentClis: Set<String> = [
        "devin-cli", "claude-code", "codex-cli", "cursor-cli", "copilot-cli", "gemini-cli", "antigravity", "opencode", "cline", "kilo",
        "goose", "grok-cli", "kimi-cli", "qwen-code", "codebuddy", "qoder", "minimax-code", "glm-cli", "kiro-cli", "factory-droid",
        "auggie", "mistral-vibe", "junie", "iflow",
    ]

    /// 0.4.3 本地 Agent 配置档 id（上游 engines.js PROFILE_ID_RE；\z 为整串结尾，$ 会放过结尾换行）。
    private static let profileId = try! NSRegularExpression(pattern: "^[a-z0-9][a-z0-9_-]{0,31}\\z")

    /// 是否本地 Agent 的路由（上游 isLocalRoute/badgeOf/cliOf）：local-acp-<id> 的自定义 ACP Agent，或
    /// local-<已知 CLI>，以及 0.4.3 起的配置档路由 local-<已知 CLI>@<配置档>（splitProfileRoute：
    /// 恰有一个 @ 且配置档 id 合法才按配置档取基础路由）。只看 local- 前缀会把自定义服务商
    /// （如 local-ollama）的模型误当本地 Agent。
    public static func isLocal(_ ref: String?) -> Bool {
        guard let ref else { return false }
        let route = String(ref.split(separator: "/").first ?? "")
        if route.hasPrefix("local-acp-") { return true }
        guard route.hasPrefix("local-") else { return false }
        var base = Substring(route)
        if let at = route.firstIndex(of: "@") {
            let rest = route[route.index(after: at)...]
            let profileText = String(rest)
            if !rest.contains("@"),
               profileId.firstMatch(in: profileText, range: NSRange(profileText.startIndex..., in: profileText)) != nil {
                base = route[..<at]
            }
        }
        return agentClis.contains(String(base.dropFirst("local-".count)))
    }

    /// 正在使用该服务商模型的 Bot（网页端 usersOf：model 或 appliedModel 命中其模型 ref）。
    public static func users(_ p: Provider, _ bots: [BotRef]) -> [BotRef] {
        let refs = Set(p.models.map(\.ref))
        return bots.filter { refs.contains($0.current ?? "") }
    }

    // ---- 刷新模型草稿 ----

    public struct Discovered: Sendable {
        public let id: String
        public let name: String?
        public let raw: JsonObject

        public init(id: String, name: String?, raw: JsonObject) {
            self.id = id
            self.name = name
            self.raw = raw
        }
    }

    /// provider-models 应答。
    public static func discovered(_ value: JsonValue?) -> [Discovered] {
        (value?.arrayValue ?? []).compactMap { v in
            guard let o = v.objectValue else { return nil }
            guard let id = str(o, "id")?.trimmingCharacters(in: .whitespacesAndNewlines), !id.isEmpty else { return nil }
            return Discovered(id: id, name: str(o, "name").flatMap { $0.isEmpty ? nil : $0 }, raw: o)
        }
    }

    /// 0.4.3 provider-detail 应答中保存模型所需的部分（tech/dsbot-api 的 provider-endpoints）：
    /// revision 为原样 JSON 文本，user/inherited/installed/served 为模型条目原对象，
    /// overrides 为目录路由的逐模型覆盖。
    public struct Detail: Equatable, Sendable {
        public let id: String
        public let family: String?
        public let declared: Bool
        public let revision: String?
        public let fields: [String]
        public let user: [JsonObject]?
        public let overrides: JsonObject?
        public let inherited: [JsonObject]
        public let installed: [JsonObject]
        public let served: [JsonObject]

        public init(id: String, family: String?, declared: Bool, revision: String?, fields: [String],
                    user: [JsonObject]?, overrides: JsonObject?, inherited: [JsonObject],
                    installed: [JsonObject], served: [JsonObject]) {
            self.id = id
            self.family = family
            self.declared = declared
            self.revision = revision
            self.fields = fields
            self.user = user
            self.overrides = overrides
            self.inherited = inherited
            self.installed = installed
            self.served = served
        }

        public var canSaveModels: Bool { fields.contains("models") }
    }

    /// provider-detail 应答；不是含非空 id 的对象时 nil。
    public static func decodeDetail(_ value: JsonValue?) -> Detail? {
        guard let o = value?.objectValue, let id = str(o, "id"), !id.isEmpty else { return nil }
        let models = o["models"]?.objectValue
        let revision: String?
        switch o["revision"] {
        case .number(let raw): revision = raw
        case .string(let s): revision = Json.encode(.string(s))
        default: revision = nil
        }
        return Detail(
            id: id,
            family: str(o, "family"),
            declared: bool(o, "declared"),
            revision: revision,
            fields: (o["fields"]?.arrayValue ?? []).compactMap { $0.stringValue },
            user: models?["user"]?.arrayValue?.compactMap { $0.objectValue },
            overrides: models?["overrides"]?.objectValue,
            inherited: models.flatMap { objects($0, "inherited") } ?? [],
            installed: models.flatMap { objects($0, "installed") } ?? [],
            served: models.flatMap { objects($0, "served") } ?? []
        )
    }

    private static func idOf(_ m: JsonObject) -> String? {
        str(m, "id").flatMap { $0.isEmpty ? nil : $0 }
    }

    /// 当前保存着的模型条目（上游 client.js modelRows + materialize，初始草稿 models=user）：
    /// 有 user 列表即其条目；DeepSeek 或已声明且有继承列表 → 继承条目；已声明无继承 → 空；
    /// 目录路由 → installed（空则 served）各取 id 叠加 overrides。
    public static func keptEntries(_ d: Detail) -> [JsonObject] {
        guard let family = d.family else { return [] }
        if let user = d.user {
            return user.filter { idOf($0) != nil }
        }
        if family == "deepseek" || (d.declared && !d.inherited.isEmpty) {
            return d.inherited.filter { idOf($0) != nil }
        }
        if d.declared { return [] }
        let base = d.installed.isEmpty ? d.served : d.installed
        return base.compactMap { (m: JsonObject) -> JsonObject? in
            guard let id = idOf(m) else { return nil }
            var out = JsonObject()
            out["id"] = .string(id)
            if let extra = d.overrides?[id]?.objectValue {
                for (k, v) in extra.entries { out[k] = v }
            }
            return out
        }
    }

    /// 端点新返回的模型转为条目（上游 client.js adopt）：id、与 id 不同的 name、正数上下文窗口与
    /// 最大输出、按 family 的输入类型键。
    public static func adopt(_ candidate: JsonObject, _ family: String?) -> JsonObject {
        var out = JsonObject()
        out["id"] = .string(idOf(candidate) ?? "")
        if let name = str(candidate, "name"), !name.isEmpty, name != idOf(candidate) {
            out["name"] = .string(name)
        }
        for k in ["contextWindow", "maxTokens"] {
            if let raw = candidate[k]?.numberRaw, let n = Double(raw), n > 0 {
                out[k] = .number(raw)
            }
        }
        if let input = (candidate["inputModalities"] ?? candidate["input"])?.arrayValue, !input.isEmpty {
            out[family == "deepseek" ? "inputModalities" : "input"] = .array(input)
        }
        return out
    }

    /// 保存的整表（provider-save 整表替换）：保留项用已存条目，新增项按 adopt，两者都没有时只带 id。
    /// 已存条目按 id 去重取最后一条（远端数据不做去重保证，重复 id 不得让保存崩溃）。
    public static func entriesToSave(_ d: Detail, _ draft: Draft) -> [JsonObject] {
        let kept = Dictionary(keptEntries(d).compactMap { m in idOf(m).map { ($0, m) } },
                              uniquingKeysWith: { _, last in last })
        return draft.selected.map { r -> JsonObject in
            if let keptEntry = kept[r.id] { return keptEntry }
            if let raw = r.raw { return adopt(raw, d.family) }
            var out = JsonObject()
            out["id"] = .string(r.id)
            return out
        }
    }

    /// 0.3.10 远端没有 provider-detail（bot/not-found Unknown endpoint）：模型保存回退 provider-models-save。
    public static func detailUnsupported(code: String, message: String) -> Bool {
        code == "bot/not-found" && message.lowercased().contains("unknown endpoint")
    }

    public struct Row: Equatable, Sendable {
        public let id: String
        public let ref: String
        public let name: String
        public let existing: Bool
        public let returned: Bool
        public let selected: Bool
        /// 端点返回的原始对象（保存时原样回传）；本地补齐的已有模型为 nil。
        public let raw: JsonObject?
    }

    public struct Draft: Equatable, Sendable {
        public let rows: [Row]
        public let revision: String?
        /// 0.4.3 远端的服务商详情（保存走 provider-save）；nil 表示旧远端（保存走 provider-models-save）。
        public let detail: Detail?

        public init(rows: [Row], revision: String?, detail: Detail? = nil) {
            self.rows = rows
            self.revision = revision
            self.detail = detail
        }

        public var selected: [Row] { rows.filter(\.selected) }
        public var added: Int { selected.filter { !$0.existing }.count }
        public var removed: Int { rows.filter { $0.existing && !$0.selected }.count }

        public func toggle(_ id: String) -> Draft {
            Draft(rows: rows.map { $0.id == id ? Row(id: $0.id, ref: $0.ref, name: $0.name, existing: $0.existing, returned: $0.returned, selected: !$0.selected, raw: $0.raw) : $0 }, revision: revision, detail: detail)
        }
    }

    /// 草稿（网页端 draftFrom）：端点返回的在前（去重），端点未返回的已有模型在后，默认全选。
    /// 已有 = declaredModels，否则 models；0.4.3 带 detail 时已有 = 详情中当前保存着的条目
    /// （keptEntries），保存与显示同源。
    public static func draftFrom(_ p: Provider, _ found: [Discovered], _ revision: String?, detail: Detail? = nil) -> Draft {
        let existing: [ModelRef]
        if let detail {
            existing = keptEntries(detail).compactMap { m in
                guard let id = idOf(m) else { return nil }
                return ModelRef(id: id, ref: "\(p.id)/\(id)", name: str(m, "name").flatMap { $0.isEmpty ? nil : $0 } ?? id)
            }
        } else {
            existing = p.declaredModels.isEmpty ? p.models : p.declaredModels
        }
        let existingIds = Set(existing.map(\.id))
        var seen = Set<String>()
        var rows: [Row] = []
        for m in found {
            guard seen.insert(m.id).inserted else { continue }
            rows.append(Row(id: m.id, ref: "\(p.id)/\(m.id)", name: m.name ?? m.id, existing: existingIds.contains(m.id), returned: true, selected: true, raw: m.raw))
        }
        for m in existing {
            guard seen.insert(m.id).inserted else { continue }
            rows.append(Row(id: m.id, ref: m.ref, name: m.name, existing: true, returned: false, selected: true, raw: nil))
        }
        return Draft(rows: rows, revision: detail?.revision ?? revision, detail: detail)
    }

    /// 保存会移除的模型上、非本地 Agent 的 Bot：按 Bot 当前模型（model 优先于 appliedModel）判断——网页端
    /// fallbacksFor 中会切换或失败的正是这些；当前模型保留、只有已应用模型被移除的 Bot 不受影响。不推算回退目标。
    public static func affected(_ p: Provider, _ draft: Draft, _ bots: [BotRef]) -> [BotRef] {
        let removed = Set(draft.rows.filter { $0.existing && !$0.selected }.flatMap { [$0.ref, "\(p.id)/\($0.id)"] })
        return bots.filter { b in !isLocal(b.current) && removed.contains(b.current ?? "") }
    }

    // ---- 校验 ----

    /// key 本地预校验（上游 checkKey）；通过时 nil。
    public static func keyProblem(_ value: String) -> String? {
        let key = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if key.isEmpty { return I18n.tr("填写 API key", "Enter the API key") }
        if let r = try? NSRegularExpression(pattern: "^[A-Za-z_][A-Za-z0-9_]*=[^=]"), r.firstMatch(in: key, range: NSRange(key.startIndex..., in: key)) != nil {
            return I18n.tr("只粘贴 key 本身，不要 NAME=value 这一整行", "Paste only the key, not a NAME=value line")
        }
        if (key.hasPrefix("\"") && key.hasSuffix("\"") && key.count >= 2) || (key.hasPrefix("'") && key.hasSuffix("'") && key.count >= 2) {
            return I18n.tr("粘贴 key 时不要带引号", "Paste the key without quotes")
        }
        // 上游 VISIBLE_ASCII：全部为 0x21–0x7E 的可打印 ASCII（不含空格与控制字符）
        let visible = !key.isEmpty && key.utf8.allSatisfy { $0 >= 0x21 && $0 <= 0x7e }
        if !visible { return I18n.tr("API key 不含空格或特殊字符", "An API key has no spaces or special characters") }
        return nil
    }

    /// 端点须为 http/https 地址（上游 checkEndpoint 用 WHATWG URL；这里只要求协议与非空主机部分，主机名允许下划线等）。
    public static func endpointOk(_ value: String) -> Bool {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let r = try? NSRegularExpression(pattern: "^https?://[^\\s/?#]+", options: .caseInsensitive),
              r.firstMatch(in: trimmed, range: NSRange(trimmed.startIndex..., in: trimmed)) != nil else { return false }
        return !trimmed.contains { $0.isWhitespace }
    }

    /// 手填的模型 id：逗号或空白分隔。
    public static func typedIds(_ text: String) -> [String] {
        text.split(whereSeparator: { $0.isWhitespace || $0 == "," }).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    /// 自定义服务商的模型：勾选的查找结果在前，再加手填且未勾选的（网页端 CustomForm）。
    public static func customModels(_ found: [Discovered], _ picked: Set<String>, _ typed: String) -> [String] {
        let pickedIds = found.filter { picked.contains($0.id) }.map(\.id)
        var seen = Set<String>()
        return (pickedIds + typedIds(typed)).filter { seen.insert($0).inserted }
    }

    /// 自定义服务商本地预校验；通过时 nil（key 为空可以；非空时按 checkKey）。
    public static func customProblem(_ provider: String, _ baseURL: String, _ api: String, _ protocols: [String], _ key: String, _ models: [String]) -> String? {
        let id = provider.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let r = try? NSRegularExpression(pattern: "^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$"),
              r.firstMatch(in: id, range: NSRange(id.startIndex..., in: id)) != nil else {
            return I18n.tr("服务商 id 为小写字母、数字与连字符，以字母开头，连字符不能连续或结尾", "A provider id is lowercase letters, digits and dashes, starting with a letter")
        }
        if !endpointOk(baseURL) { return I18n.tr("端点须为 http 或 https 地址", "Enter the endpoint as an http or https address") }
        if !protocols.isEmpty && !protocols.contains(api) { return I18n.tr("选择协议", "Choose a protocol") }
        if !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, let p = keyProblem(key) { return p }
        if models.isEmpty { return I18n.tr("至少添加一个模型", "Add at least one model") }
        if models.count > maxModels { return I18n.tr("最多 \(maxModels) 个模型", "At most \(maxModels) models") }
        return nil
    }

    /// 请求体（providers.js 与 channel.js 的参数，源码核对）。
    public enum Requests {
        public static func list() -> String { "{}" }
        public static func refreshCatalog() -> String { "{}" }
        public static func efforts(_ ref: String) -> String { "{\"ref\":" + JsonString.of(ref) + "}" }
        public static func setKey(_ provider: String, _ value: String) -> String {
            "{\"provider\":" + JsonString.of(provider) + ",\"value\":" + JsonString.of(value.trimmingCharacters(in: .whitespacesAndNewlines)) + "}"
        }
        public static func clearKey(_ provider: String) -> String {
            "{\"provider\":" + JsonString.of(provider) + ",\"value\":null}"
        }
        public static func addKnown(_ provider: String, _ key: String) -> String {
            let k = key.trimmingCharacters(in: .whitespacesAndNewlines)
            return "{\"provider\":" + JsonString.of(provider) + (k.isEmpty ? "" : ",\"key\":" + JsonString.of(k)) + "}"
        }
        public static func addCustom(_ provider: String, _ name: String, _ baseURL: String, _ api: String, _ key: String, _ models: [String]) -> String {
            let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
            let k = key.trimmingCharacters(in: .whitespacesAndNewlines)
            return "{\"custom\":true,\"provider\":" + JsonString.of(provider.trimmingCharacters(in: .whitespacesAndNewlines))
                + (n.isEmpty ? "" : ",\"name\":" + JsonString.of(String(n.prefix(nameMax))))
                + ",\"baseURL\":" + JsonString.of(baseURL.trimmingCharacters(in: .whitespacesAndNewlines))
                + ",\"api\":" + JsonString.of(api)
                + (k.isEmpty ? "" : ",\"key\":" + JsonString.of(k))
                + ",\"models\":[" + models.map { "{\"id\":" + JsonString.of($0) + "}" }.joined(separator: ",") + "]}"
        }
        public static func discoverStored(_ provider: String) -> String { "{\"provider\":" + JsonString.of(provider) + "}" }
        public static func discoverEndpoint(_ baseURL: String, _ api: String, _ key: String) -> String {
            let k = key.trimmingCharacters(in: .whitespacesAndNewlines)
            return "{\"baseURL\":" + JsonString.of(baseURL.trimmingCharacters(in: .whitespacesAndNewlines))
                + ",\"api\":" + JsonString.of(api) + (k.isEmpty ? "" : ",\"key\":" + JsonString.of(k)) + "}"
        }
        /// 保存所选模型：端点返回的带回原对象，其余只带 id（网页端 save）。
        public static func saveModels(_ provider: String, _ draft: Draft) -> String {
            let models = draft.selected.map { r -> String in
                if let raw = r.raw { return Json.encode(.object(raw)) }
                return "{\"id\":" + JsonString.of(r.id) + "}"
            }.joined(separator: ",")
            return "{\"provider\":" + JsonString.of(provider) + ",\"models\":[" + models + "]"
                + (draft.revision.map { ",\"revision\":" + $0 } ?? "") + "}"
        }
        public static func detail(_ provider: String) -> String { "{\"provider\":" + JsonString.of(provider) + "}" }
        /// 0.4.3 保存模型：provider-save 整表替换，revision 取自详情原样回传（上游以 !== 比较）。
        public static func saveDetailModels(_ provider: String, _ revision: String?, _ entries: [JsonObject]) -> String {
            "{\"provider\":" + JsonString.of(provider)
                + (revision.map { ",\"revision\":" + $0 } ?? "")
                + ",\"patch\":{\"models\":[" + entries.map { Json.encode(.object($0)) }.joined(separator: ",") + "]}}"
        }
        public static func remove(_ provider: String) -> String { "{\"provider\":" + JsonString.of(provider) + "}" }
    }
}

/// Bot 模型批量切换（macos-models-capabilities，网页端 bot-model-batch.js）：计划（本地 Agent 跳过、
/// 模型不在目录中跳过、已是该模型不变、其余切换）与结果汇总；切换经 update-bot {id, model} 逐个写入。
public enum BotModelBatch {
    public enum Action: Equatable, Sendable { case change, keep, skipLocal, skipUnavailable }

    public struct Step: Equatable, Sendable {
        public let bot: ModelProviders.BotRef
        public let action: Action

        public init(bot: ModelProviders.BotRef, action: Action) {
            self.bot = bot
            self.action = action
        }
    }

    public enum Status: Equatable, Sendable { case updated, unchanged, skipped, failed }

    public struct Result: Equatable, Sendable {
        public let id: String
        public let name: String
        public let status: Status
        public let message: String?

        public init(id: String, name: String, status: Status, message: String? = nil) {
            self.id = id
            self.name = name
            self.status = status
            self.message = message
        }
    }

    public struct Summary: Equatable, Sendable {
        public let total: Int
        public let updated: Int
        public let unchanged: Int
        public let skipped: Int
        public let failed: Int
    }

    /// 计划（planModelChange）：served 为目录中的模型 ref。
    public static func plan(_ bots: [ModelProviders.BotRef], _ ref: String, _ served: Set<String>) -> [Step] {
        bots.map { b in
            let step: Action
            if ModelProviders.isLocal(b.current) {
                step = .skipLocal
            } else if !served.contains(ref) {
                step = .skipUnavailable
            } else if b.model == ref {
                step = .keep
            } else {
                step = .change
            }
            return Step(bot: b, action: step)
        }
    }

    public static func summarize(_ results: [Result]) -> Summary {
        Summary(total: results.count,
                updated: results.filter { $0.status == .updated }.count,
                unchanged: results.filter { $0.status == .unchanged }.count,
                skipped: results.filter { $0.status == .skipped }.count,
                failed: results.filter { $0.status == .failed }.count)
    }

    public static func summaryText(_ s: Summary) -> String {
        var parts = [I18n.tr("已更新 \(s.updated)", "\(s.updated) updated")]
        if s.unchanged > 0 { parts.append(I18n.tr("未变 \(s.unchanged)", "\(s.unchanged) unchanged")) }
        if s.skipped > 0 { parts.append(I18n.tr("跳过 \(s.skipped)", "\(s.skipped) skipped")) }
        if s.failed > 0 { parts.append(I18n.tr("失败 \(s.failed)", "\(s.failed) failed")) }
        return parts.joined(separator: " · ")
    }

    public static func statusText(_ r: Result) -> String {
        switch r.status {
        case .updated: return I18n.tr("已切换", "Switched")
        case .unchanged: return I18n.tr("已是该模型", "Already on it")
        case .skipped: return I18n.tr("跳过", "Skipped")
        case .failed: return I18n.tr("失败：", "Failed: ") + (r.message ?? "")
        }
    }

    /// update-bot 请求体（只改模型；目标是 DS Bot 自身模型，不涉及引擎切换）。
    public static func request(_ botId: String, _ ref: String) -> String {
        "{\"id\":" + JsonString.of(botId) + ",\"model\":" + JsonString.of(ref) + "}"
    }
}
