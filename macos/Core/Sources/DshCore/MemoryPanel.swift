import Foundation

/// 记忆面板（macos-memory，对齐 Android MemoryPanel）：memory-view / memory-history / memory-ask
/// 应答解码、分组与排序、条目长度校验、移动目标与各端点请求体。形态见 tech/dsbot-api 的
/// memory-endpoints-0310（view 与 history 按真实应答实测，写端点源码核对）。记忆正文只用于显示，不进日志。
public enum MemoryPanel {
    public static let entryMaxDefault = 300
    public static let askMax = 2000

    /// 应答要等模型写完才返回的端点（上游 memoryAsk 单次模型调用上限 120 秒、失败会重试与换模型）：需长读超时。
    public static let slowEndpoints: Set<String> = ["memory-ask"]

    /// 自动整理条目的动作（上游 memory-tidy.js 写 merged/moved/retired）。
    public static func tidyOpLabel(_ op: String) -> String {
        switch op {
        case "merged": return I18n.tr("合并", "Merged")
        case "moved": return I18n.tr("移动", "Moved")
        case "retired": return I18n.tr("淘汰", "Retired")
        default: return op
        }
    }

    /// 面板对象：Bot（botId）或群（roomId）。
    public enum Owner: Equatable, Sendable {
        case bot(String)
        case room(String)

        public var id: String {
            switch self {
            case .bot(let id): return id
            case .room(let id): return id
            }
        }
    }

    public struct Entry: Equatable, Sendable {
        public let scope: String
        public let topic: String?
        public let text: String
        public let id: String?
        public let added: String?
        public let by: String?
        public let until: String?
        public let pinned: Bool
        public let expired: Bool

        public init(scope: String, topic: String?, text: String, id: String?,
                    added: String?, by: String?, until: String?, pinned: Bool, expired: Bool) {
            self.scope = scope
            self.topic = topic
            self.text = text
            self.id = id
            self.added = added
            self.by = by
            self.until = until
            self.pinned = pinned
            self.expired = expired
        }
    }

    public struct Place: Equatable, Sendable {
        public let key: String
        public let kind: String
        public let name: String

        public init(key: String, kind: String, name: String) {
            self.key = key
            self.kind = kind
            self.name = name
        }
    }

    public struct Tidy: Equatable, Sendable {
        public let scope: String
        public let batch: String
        public let at: String?
        public let merged: Int
        public let moved: Int
        public let retired: Int
        public let items: [(String, String)]

        public init(scope: String, batch: String, at: String?, merged: Int, moved: Int, retired: Int, items: [(String, String)]) {
            self.scope = scope
            self.batch = batch
            self.at = at
            self.merged = merged
            self.moved = moved
            self.retired = retired
            self.items = items
        }

        public static func == (lhs: Tidy, rhs: Tidy) -> Bool {
            lhs.scope == rhs.scope && lhs.batch == rhs.batch && lhs.at == rhs.at && lhs.merged == rhs.merged
                && lhs.moved == rhs.moved && lhs.retired == rhs.retired && lhs.items.map(\.0) == rhs.items.map(\.0)
                && lhs.items.map(\.1) == rhs.items.map(\.1)
        }
    }

    public struct View: Equatable, Sendable {
        public let entries: [Entry]
        public let entryLimit: Int
        public let summary: String?
        public let summarizing: Bool
        public let tidy: Tidy?
        /// 面板自己的记忆键（scope → key，如 own → bot:…、team → team、group → group:…）。
        public let keys: [String: String]
        public let places: [Place]
        public let error: String?

        public init(entries: [Entry], entryLimit: Int, summary: String?, summarizing: Bool,
                    tidy: Tidy?, keys: [String: String], places: [Place], error: String?) {
            self.entries = entries
            self.entryLimit = entryLimit
            self.summary = summary
            self.summarizing = summarizing
            self.tidy = tidy
            self.keys = keys
            self.places = places
            self.error = error
        }
    }

    public struct Group: Equatable, Sendable {
        public let scope: String
        public let entries: [Entry]

        public init(scope: String, entries: [Entry]) {
            self.scope = scope
            self.entries = entries
        }
    }

    public struct HistoryRow: Equatable, Sendable {
        public let id: String
        public let time: String?
        public let op: String
        public let scope: String
        public let text: String
        public let by: String?
        public let restored: Bool

        public init(id: String, time: String?, op: String, scope: String, text: String, by: String?, restored: Bool) {
            self.id = id
            self.time = time
            self.op = op
            self.scope = scope
            self.text = text
            self.by = by
            self.restored = restored
        }
    }

    public struct History: Equatable, Sendable {
        public let rows: [HistoryRow]
        public let more: String?

        public init(rows: [HistoryRow], more: String?) {
            self.rows = rows
            self.more = more
        }
    }

    public struct Change: Equatable, Sendable {
        public let op: String
        public let scope: String
        public let text: String
        public let before: String?
        public let ok: Bool
        public let error: String?

        public init(op: String, scope: String, text: String, before: String?, ok: Bool, error: String?) {
            self.op = op
            self.scope = scope
            self.text = text
            self.before = before
            self.ok = ok
            self.error = error
        }
    }

    public struct AskResult: Equatable, Sendable {
        public let reply: String
        public let changes: [Change]
        public let view: View?

        public init(reply: String, changes: [Change], view: View?) {
            self.reply = reply
            self.changes = changes
            self.view = view
        }
    }

    // ---- 解码 ----

    public static func decodeView(_ value: JsonValue?) -> View? {
        guard let o = value?.objectValue, o.array("entries") != nil else { return nil }
        var entries: [Entry] = []
        for e in o.array("entries")! {
            guard let eo = e.objectValue, let text = eo.string("text") else { continue }
            entries.append(Entry(
                scope: eo.string("scope") ?? "own",
                topic: eo.string("topic"),
                text: text,
                id: eo.string("id"),
                added: eo.string("added"),
                by: eo.string("by"),
                until: eo.string("until"),
                pinned: eo.bool("pinned") == true,
                expired: eo.bool("expired") == true
            ))
        }
        var tidy: Tidy?
        if let t = o.object("tidy") {
            if let batch = t.string("batch") {
                tidy = Tidy(
                    scope: t.string("scope") ?? "own",
                    batch: batch,
                    at: t.string("at"),
                    merged: t.int("merged") ?? 0,
                    moved: t.int("moved") ?? 0,
                    retired: t.int("retired") ?? 0,
                    items: (t.array("items") ?? []).compactMap { i in
                        guard let io = i.objectValue else { return nil }
                        return (io.string("op") ?? "", io.string("text") ?? "")
                    }
                )
            }
        }
        var keys: [String: String] = [:]
        if let k = o.object("keys") {
            for (key, v) in k.entries {
                if let s = v.stringValue { keys[key] = s }
            }
        }
        let places = (o.array("places") ?? []).compactMap { p -> Place? in
            guard let po = p.objectValue, let key = po.string("key") else { return nil }
            return Place(key: key, kind: po.string("kind") ?? "bot", name: po.string("name") ?? key)
        }
        return View(
            entries: entries,
            entryLimit: o.object("limits")?.int("entry") ?? entryMaxDefault,
            summary: o.object("summary")?.string("text"),
            summarizing: o.bool("summarizing") == true,
            tidy: tidy,
            keys: keys,
            places: places,
            error: o.string("error")
        )
    }

    /// 分组：Bot 为 own → team，群为 group；组内置顶在前、其余保持服务端顺序；空组不出现。
    public static func groups(_ view: View) -> [Group] {
        let order = ["own", "team", "group"]
        var scopes = order
        for e in view.entries where !scopes.contains(e.scope) { scopes.append(e.scope) }
        return scopes.compactMap { s in
            let list = view.entries.filter { $0.scope == s }
            if list.isEmpty { return nil }
            return Group(scope: s, entries: list.filter(\.pinned) + list.filter { !$0.pinned })
        }
    }

    /// 列表行的稳定键：上游条目 id 只在同一记忆范围内唯一（无 meta.id 时取正文 sha256 前 4 位，搬移保留原 id），
    /// 同一页并列 own 与 team 两组时必须带范围与组内位置，否则列表键重复。
    public static func rowKey(_ scope: String, _ index: Int, _ e: Entry) -> String {
        "e:\(scope):\(index):\(e.id ?? "h\(e.text.hashValue)")"
    }

    public static func scopeLabel(_ scope: String) -> String {
        switch scope {
        case "own": return I18n.tr("它自己的记忆", "Its own memory")
        case "team": return I18n.tr("团队共享记忆", "Team memory")
        case "group": return I18n.tr("群记忆", "Group memory")
        default: return scope
        }
    }

    /// 新增/编辑条目的本地校验（上游 entryProblem 的长度部分；其余如疑似密钥由服务端判定）。
    public static func entryProblem(_ text: String, _ limit: Int) -> String? {
        if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return I18n.tr("请输入内容", "Enter some text")
        }
        if text.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count > limit {
            return I18n.tr("一条记忆最多 \(limit) 字", "A memory entry holds at most \(limit) characters")
        }
        return nil
    }

    /// 条目可移动到的记忆：其他 Bot/群的记忆与团队记忆，排除条目当前所在的那个。
    public static func moveTargets(_ view: View, _ scope: String) -> [Place] {
        let here = view.keys[scope]
        let team = Place(key: "team", kind: "team", name: I18n.tr("团队共享记忆", "Team memory"))
        var seen: Set<String> = []
        var out: [Place] = []
        for p in view.places + [team] where p.key != here {
            if seen.insert(p.key).inserted { out.append(p) }
        }
        return out
    }

    public static func decodeHistory(_ value: JsonValue?) -> History {
        guard let o = value?.objectValue else { return History(rows: [], more: nil) }
        var rows: [HistoryRow] = []
        for r in o.array("rows") ?? [] {
            guard let ro = r.objectValue, let id = ro.string("id") else { continue }
            rows.append(HistoryRow(
                id: id,
                time: ro.string("time"),
                op: ro.string("op") ?? "",
                scope: ro.string("scope") ?? "own",
                text: ro.string("text") ?? "",
                by: ro.string("by"),
                restored: ro.bool("restored") == true
            ))
        }
        return History(rows: rows, more: o.string("more"))
    }

    public static func opLabel(_ op: String) -> String {
        switch op {
        case "add": return I18n.tr("新增", "Added")
        case "remove": return I18n.tr("删除", "Removed")
        case "replace", "edit": return I18n.tr("修改", "Changed")
        default: return op
        }
    }

    public static func decodeAsk(_ value: JsonValue?) -> AskResult {
        guard let o = value?.objectValue else { return AskResult(reply: "", changes: [], view: nil) }
        var changes: [Change] = []
        for c in o.array("changes") ?? [] {
            guard let co = c.objectValue else { continue }
            changes.append(Change(
                op: co.string("op") ?? "",
                scope: co.string("scope") ?? "own",
                text: co.string("text") ?? "",
                before: co.string("before"),
                ok: co.bool("ok") == true,
                error: co.string("error")
            ))
        }
        return AskResult(reply: o.string("reply") ?? "", changes: changes, view: decodeView(o["view"]))
    }

    // ---- 请求体 ----

    public enum Requests {
        static func owner(_ o: Owner) -> String {
            switch o {
            case .bot(let id): return "\"botId\":" + JsonString.of(id)
            case .room(let id): return "\"roomId\":" + JsonString.of(id)
            }
        }

        static func at(_ e: Entry) -> String {
            let topic = e.topic.map(JsonString.of) ?? "null"
            return ",\"scope\":" + JsonString.of(e.scope) + ",\"topic\":" + topic + ",\"text\":" + JsonString.of(e.text)
        }

        public static func view(_ o: Owner) -> String { "{" + owner(o) + "}" }

        public static func ask(_ o: Owner, _ text: String) -> String {
            // 上游按 UTF-16 计数截断（同 Kotlin take/JS slice）：按 utf16 单位截，grapheme 截断对 emoji 密集文本会超限
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            let units = trimmed.utf16
            let clipped = units.count > askMax ? String(decoding: units.prefix(askMax), as: UTF16.self) : trimmed
            return "{" + owner(o) + ",\"text\":" + JsonString.of(clipped) + "}"
        }

        public static func pin(_ o: Owner, _ e: Entry, _ pin: Bool) -> String {
            "{" + owner(o) + at(e) + ",\"pin\":" + String(pin) + "}"
        }

        public static func forget(_ o: Owner, _ e: Entry) -> String {
            "{" + owner(o) + at(e) + "}"
        }

        public static func edit(_ o: Owner, _ e: Entry, _ next: String) -> String {
            "{" + owner(o) + at(e) + ",\"next\":" + JsonString.of(next.trimmingCharacters(in: .whitespacesAndNewlines)) + "}"
        }

        public static func add(_ o: Owner, _ scope: String, _ text: String) -> String {
            "{" + owner(o) + ",\"scope\":" + JsonString.of(scope) + ",\"text\":" + JsonString.of(text.trimmingCharacters(in: .whitespacesAndNewlines)) + "}"
        }

        public static func move(_ o: Owner, _ e: Entry, _ to: String) -> String {
            "{" + owner(o) + at(e) + ",\"to\":" + JsonString.of(to) + "}"
        }

        /// 团队条目：always=true 设为所有 Bot 总是读到，false 放回主题。
        public static func layer(_ o: Owner, _ e: Entry, _ always: Bool) -> String {
            let topic = e.topic.map(JsonString.of) ?? "null"
            return "{" + owner(o) + ",\"topic\":" + topic + ",\"text\":" + JsonString.of(e.text) + ",\"always\":" + String(always) + "}"
        }

        public static func history(_ o: Owner, _ before: String?) -> String {
            "{" + owner(o) + (before.map { ",\"before\":" + JsonString.of($0) } ?? "") + "}"
        }

        public static func restore(_ o: Owner, _ id: String) -> String {
            "{" + owner(o) + ",\"id\":" + JsonString.of(id) + "}"
        }

        public static func tidyUndo(_ o: Owner, _ t: Tidy) -> String {
            "{" + owner(o) + ",\"scope\":" + JsonString.of(t.scope) + ",\"batch\":" + JsonString.of(t.batch) + "}"
        }
    }

    /// 团队是否开启记忆（state.memory 不为 false）。
    public static func enabled(_ state: JsonObject?) -> Bool {
        state?.bool("memory") != false
    }
}
