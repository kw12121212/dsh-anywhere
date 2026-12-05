import Foundation

/// 密钥设置与落盘加密（macos-secrets-connectors，对齐 Android SecretsSettings）：
/// 解码 state.secrets 与 state.secretStore（以及 secret-store/unlock/encrypt/decrypt 应答）、
/// 名称规范化与校验、密钥值与口令校验、作用范围与时间文案、secret-* 请求体构造。
/// 复刻 DS-Bot 0.3.10 src/host/secrets.js、secrets-crypto.js、channel.js 与 client.js。
/// 值与口令只进请求体，绝不回显或写日志。
public enum SecretsSettings {
    public static let minValue = 4
    public static let maxValue = 16384
    public static let minPassphrase = 8
    public static let maxPassphrase = 1024
    public static let purposeMax = 300
    public static let envPrefix = "DSH_SECRET_"

    public static let modePlaintext = "plaintext"
    public static let modeEncrypted = "encrypted"

    public static let reasonMissing = "missing-passphrase"
    public static let reasonWrong = "wrong-passphrase"
    public static let reasonSource = "passphrase-source"
    public static let reasonFormat = "format"

    public enum Scope: Equatable, Sendable {
        case all
        case bots([String])
    }

    public struct Entry: Equatable, Sendable {
        public let name: String
        public let purpose: String
        public let scope: Scope
        public let requestedBy: String?
        public let createdAt: Int64?
        public let updatedAt: Int64?
        public let lastUsedAt: Int64?
        /// 0.4.3 起引用外部密码管理器（1Password）的条目（kind=external）。
        public let external: Bool
        /// 外部引用的 op:// 地址（仅 external 条目）。
        public let reference: String?
        /// 引用读取状态：pending（读取中）/ ready（已就绪）/ error（出错）；非 external 或未知取值为 nil。
        public let externalStatus: String?
        /// 引用读取出错原因（服务端 externalError，≤200 字符）。
        public let externalErrorText: String?

        public init(name: String, purpose: String, scope: Scope, requestedBy: String?,
                    createdAt: Int64?, updatedAt: Int64?, lastUsedAt: Int64?,
                    external: Bool = false, reference: String? = nil,
                    externalStatus: String? = nil, externalErrorText: String? = nil) {
            self.name = name
            self.purpose = purpose
            self.scope = scope
            self.requestedBy = requestedBy
            self.createdAt = createdAt
            self.updatedAt = updatedAt
            self.lastUsedAt = lastUsedAt
            self.external = external
            self.reference = reference
            self.externalStatus = externalStatus
            self.externalErrorText = externalErrorText
        }

        /// 外部引用条目不提供「替换值」（网页端 SecretRow 对 external 不渲染 ValueEditor），
        /// 避免把引用静默改成存储值。
        public var canReplaceValue: Bool { !external }
        public var externalError: Bool { external && externalStatus == "error" }
        public var externalPending: Bool { external && (externalStatus == nil || externalStatus == "pending") }
        public var externalReady: Bool { external && externalStatus == "ready" }
    }

    public struct StoreStatus: Equatable, Sendable {
        public let mode: String
        public let locked: Bool
        public let source: String?
        public let reason: String?

        public var isEncrypted: Bool { mode == modeEncrypted }
    }

    public struct BotRef: Equatable, Sendable {
        public let id: String
        public let name: String
    }

    private static func str(_ o: JsonObject, _ k: String) -> String? {
        o[k].flatMap { $0.stringValue }
    }

    private static func num(_ o: JsonObject, _ k: String) -> Int64? {
        guard let raw = o[k]?.numberRaw, let d = Double(raw), d.isFinite,
              d >= Double(Int64.min), d <= Double(Int64.max), d == d.rounded() else { return nil }
        return Int64(d)
    }

    private static func bool(_ o: JsonObject, _ k: String) -> Bool {
        o[k]?.boolValue == true
    }

    /// 远端 state 是否含密钥视图（团队页「密钥」入口门控）。
    public static func hasSecrets(_ state: JsonObject?) -> Bool {
        state?["secrets"]?.arrayValue != nil
    }

    /// 远端 state 是否含存储加密状态（页内落盘加密卡显隐）。
    public static func hasSecretStore(_ state: JsonObject?) -> Bool {
        state?["secretStore"]?.objectValue != nil
    }

    /// 只读宿主原因（state.readOnly 非空时返回）。
    public static func readOnlyReason(_ state: JsonObject?) -> String? {
        state.flatMap { str($0, "readOnly") }.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
    }

    /// 解码 state.secrets 列表（绝不含值，按名称排序）。不含该字段返回 nil。
    public static func entries(_ state: JsonObject?) -> [Entry]? {
        guard let arr = state?["secrets"]?.arrayValue else { return nil }
        return arr.compactMap(decodeEntry).sorted { $0.name.lowercased() < $1.name.lowercased() }
    }

    public static func decodeEntry(_ value: JsonValue?) -> Entry? {
        guard let o = value?.objectValue else { return nil }
        guard let name = str(o, "name"), !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        let scope: Scope
        if let raw = o["scope"]?.arrayValue {
            var seen = Set<String>()
            let ids = raw.compactMap { $0.stringValue }.filter { !$0.isEmpty && seen.insert($0).inserted }
            scope = .bots(ids)
        } else {
            scope = .all
        }
        return Entry(
            name: name,
            purpose: str(o, "purpose") ?? "",
            scope: scope,
            requestedBy: str(o, "requestedBy").flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 },
            createdAt: num(o, "createdAt"),
            updatedAt: num(o, "updatedAt"),
            lastUsedAt: num(o, "lastUsedAt"),
            external: str(o, "kind") == "external",
            reference: str(o, "reference").flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 },
            externalStatus: str(o, "externalStatus").flatMap { $0 == "pending" || $0 == "ready" || $0 == "error" ? $0 : nil },
            externalErrorText: str(o, "externalError").flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : String($0.prefix(200)) }
        )
    }

    /// 解码 secretStore 状态（来自 state.secretStore 或 secret-store/unlock/encrypt/decrypt 应答）。
    public static func decodeStoreStatus(_ value: JsonValue?) -> StoreStatus? {
        guard let o = value?.objectValue else { return nil }
        guard let mode = str(o, "mode"), mode == modePlaintext || mode == modeEncrypted else { return nil }
        let locked = bool(o, "locked")
        let source = locked ? nil : str(o, "source").flatMap { $0.isEmpty ? nil : $0 }
        let reason = locked ? str(o, "reason").flatMap { $0.isEmpty ? nil : $0 } : nil
        return StoreStatus(mode: mode, locked: locked, source: source, reason: reason)
    }

    public static func storeStatus(_ state: JsonObject?) -> StoreStatus? {
        decodeStoreStatus(state?["secretStore"])
    }

    /// 从 state.bots 提取可选 Bot 列表。
    public static func bots(_ state: JsonObject?) -> [BotRef] {
        ((state?["bots"]?.arrayValue) ?? []).compactMap { $0.objectValue }.compactMap { o in
            guard let id = str(o, "id"), !id.isEmpty else { return nil }
            return BotRef(id: id, name: str(o, "name") ?? id)
        }
    }

    // ---- 规范化与校验 ----

    /// 与上游 secrets.js normalizeName 一致：去首尾空白、去 $/$env: 与 DSH_SECRET_ 前缀、空白与连字符转下划线并大写。
    public static func normalizeName(_ raw: String) -> String {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        // 去 $ 或 $env: 前缀（大小写不敏感）
        if s.hasPrefix("$") {
            s.removeFirst()
            let lowered = s.lowercased()
            if lowered.hasPrefix("env:") { s.removeFirst(4) }
        }
        // 去 DSH_SECRET_ 前缀（大小写不敏感）
        if s.count >= envPrefix.count, s.lowercased().hasPrefix(envPrefix.lowercased()) {
            s.removeFirst(envPrefix.count)
        }
        // 连续空白/连字符折叠为单个下划线（上游 [\s-]+ → _），再大写
        var out = ""
        var lastUnderscore = false
        for ch in s {
            if ch.isWhitespace || ch == "-" {
                if !lastUnderscore { out.append("_") }
                lastUnderscore = true
            } else {
                out.append(ch)
                lastUnderscore = false
            }
        }
        return out.uppercased()
    }

    /// 密钥名称预校验（通过返回 nil）。
    public static func nameProblem(_ raw: String) -> String? {
        let normalized = normalizeName(raw)
        if normalized.isEmpty { return I18n.tr("请输入密钥名称", "Enter a key name") }
        let asciiUpper: (Character) -> Bool = { ("A"..."Z").contains($0) }
        let asciiDigit: (Character) -> Bool = { ("0"..."9").contains($0) }
        let valid = normalized.count <= 64
            && normalized.first.map(asciiUpper) == true
            && normalized.allSatisfy { asciiUpper($0) || asciiDigit($0) || $0 == "_" }
        if !valid {
            return I18n.tr("名称须以字母开头，仅含大写字母、数字和下划线（不超过 64 字符）",
                           "Use capitals, digits, and underscores, starting with a letter (up to 64 characters)")
        }
        return nil
    }

    /// 密钥值预校验（与上游 secrets.js cleanValue 一致：trim 后 4..16384 字符；通过返回 nil）。
    public static func valueProblem(_ raw: String) -> String? {
        let v = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if v.isEmpty { return I18n.tr("请输入密钥值", "Type the key first") }
        if v.count < minValue { return I18n.tr("密钥值至少需要 \(minValue) 个字符", "At least \(minValue) characters") }
        if v.count > maxValue { return I18n.tr("密钥值不能超过 \(maxValue) 个字符", "At most \(maxValue) characters") }
        return nil
    }

    public static func canSaveNew(_ name: String, _ value: String) -> Bool {
        nameProblem(name) == nil && valueProblem(value) == nil
    }

    /// 口令预校验（与上游 secrets-crypto.js cleanPassphrase 一致：不做 trim，长度 8..1024；通过返回 nil）。
    public static func passphraseProblem(_ raw: String) -> String? {
        if raw.isEmpty { return I18n.tr("请输入口令", "Type the passphrase first") }
        if raw.count < minPassphrase { return I18n.tr("口令至少需要 \(minPassphrase) 个字符", "At least \(minPassphrase) characters") }
        if raw.count > maxPassphrase { return I18n.tr("口令不能超过 \(maxPassphrase) 个字符", "At most \(maxPassphrase) characters") }
        return nil
    }

    /// 开启加密时的口令 + 确认口令校验（通过返回 nil）。
    public static func encryptProblem(_ passphrase: String, _ confirm: String) -> String? {
        if let p = passphraseProblem(passphrase) { return p }
        if confirm != passphrase { return I18n.tr("两次输入的口令不一致", "The passphrases do not match") }
        return nil
    }

    /// 判断编辑中的作用范围是否与当前一致。
    public static func sameScope(current: Scope, allMode: Bool, pickedBotIds: Set<String>) -> Bool {
        if allMode {
            if case .all = current { return true }
            return false
        }
        guard case .bots(let ids) = current else { return false }
        return Set(ids) == pickedBotIds
    }

    // ---- 展示文案 ----

    /// 外部条目读取状态文案（列表标签与展开说明共用）。
    public static func externalStatusLabel(pending: Bool, ready: Bool, error: Bool) -> String {
        if error { return I18n.tr("出错", "Error") }
        if pending { return I18n.tr("读取中", "Pending") }
        if ready { return I18n.tr("已就绪", "Ready") }
        return ""
    }

    public static func scopeSummary(_ scope: Scope, _ bots: [BotRef]) -> String {
        switch scope {
        case .all:
            return I18n.tr("所有 Bot", "All Bots")
        case .bots(let botIds):
            let byId = Dictionary(uniqueKeysWithValues: bots.map { ($0.id, $0.name) })
            let names = botIds.compactMap { byId[$0] }
            if names.isEmpty { return I18n.tr("无 Bot 可用", "No Bot") }
            let sep = I18n.lang == .en ? ", " : "、"
            if names.count <= 3 { return names.joined(separator: sep) }
            let head = names.prefix(3).joined(separator: sep)
            return I18n.tr("\(head) 等 \(names.count) 个 Bot", "\(head) +\(names.count - 3) more")
        }
    }

    public static func formatTime(_ ms: Int64, now: Int64, zone: TimeZone) -> String {
        let diff = now - ms
        if diff >= 0 && diff < 60_000 { return I18n.tr("刚刚", "just now") }
        if diff >= 60_000 && diff < 3_600_000 {
            let mins = diff / 60_000
            return I18n.tr("\(mins) 分钟前", "\(mins)m ago")
        }
        let at = Date(timeIntervalSince1970: Double(ms) / 1000)
        let nowDate = Date(timeIntervalSince1970: Double(now) / 1000)
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = zone
        let sameYear = cal.component(.year, from: at) == cal.component(.year, from: nowDate)
        let zh = I18n.lang != .en
        // 每次创建 formatter（静态共享 DateFormatter 非 Sendable）
        let formatter = DateFormatter()
        formatter.timeZone = zone
        formatter.locale = Locale(identifier: zh ? "zh_CN" : "en_US")
        if zh {
            formatter.dateFormat = sameYear ? "M月d日 HH:mm" : "yyyy年M月d日 HH:mm"
        } else {
            formatter.dateFormat = sameYear ? "MMM d, HH:mm" : "MMM d, yyyy, HH:mm"
        }
        return formatter.string(from: at)
    }

    /// 列表行副标题：来源、更新时间与最近使用时间（绝不含值）。
    public static func metaLine(_ entry: Entry, _ bots: [BotRef], now: Int64, zone: TimeZone) -> String {
        let byId = Dictionary(uniqueKeysWithValues: bots.map { ($0.id, $0.name) })
        var parts: [String] = []
        let asker: String
        if let requestedBy = entry.requestedBy {
            asker = byId[requestedBy] ?? I18n.tr("已删除的 Bot", "a deleted Bot")
        } else {
            asker = I18n.tr("你", "you")
        }
        parts.append(I18n.tr("来源：\(asker)", "Added by \(asker)"))
        let stamp = entry.updatedAt ?? entry.createdAt
        if let stamp {
            if let updated = entry.updatedAt, let created = entry.createdAt, updated > created {
                parts.append(I18n.tr("更新于 \(formatTime(stamp, now: now, zone: zone))", "updated \(formatTime(stamp, now: now, zone: zone))"))
            } else {
                parts.append(I18n.tr("添加于 \(formatTime(stamp, now: now, zone: zone))", "added \(formatTime(stamp, now: now, zone: zone))"))
            }
        }
        if let lastUsed = entry.lastUsedAt {
            parts.append(I18n.tr("最近使用 \(formatTime(lastUsed, now: now, zone: zone))", "last used \(formatTime(lastUsed, now: now, zone: zone))"))
        } else {
            parts.append(I18n.tr("尚未使用", "not used yet"))
        }
        return parts.joined(separator: " · ")
    }

    public static func storeModeLabel(_ status: StoreStatus) -> String {
        if status.locked { return I18n.tr("已加密（已锁定）", "Encrypted (locked)") }
        if status.isEncrypted { return I18n.tr("已加密（已解锁）", "Encrypted (unlocked)") }
        return I18n.tr("明文存储", "Plaintext")
    }

    public static func storeDescription(_ status: StoreStatus) -> String {
        if status.locked { return lockedReasonText(status.reason) }
        if status.isEncrypted {
            return I18n.tr("密钥在磁盘上加密保存，DS Bot 运行期间在内存中保持解锁。",
                           "Keys are stored encrypted. They stay decrypted in memory while DS Bot runs.")
        }
        return I18n.tr("密钥保存在仅当前系统用户可读的文件中，但内容未加密。",
                       "Keys are stored in a file only this user can read, but the values are not encrypted.")
    }

    public static func lockedReasonText(_ reason: String?) -> String {
        switch reason {
        case reasonSource:
            return I18n.tr("环境变量 DS_BOT_SECRETS_PASSPHRASE_FILE 指向的口令文件无法读取。",
                           "The passphrase file named by DS_BOT_SECRETS_PASSPHRASE_FILE could not be read.")
        case reasonWrong:
            return I18n.tr("环境变量或口令文件中的口令无法解锁密钥文件。",
                           "The passphrase in the environment or the passphrase file did not unlock the secrets.")
        case reasonFormat:
            return I18n.tr("密钥文件格式不受支持或已损坏。",
                           "The secrets file is damaged or not in a form this DS Bot can read.")
        default:
            return I18n.tr("启动时未找到口令。在此输入口令为当前进程解锁，或设置 DS_BOT_SECRETS_PASSPHRASE_FILE 以实现无人值守启动。",
                           "No passphrase was found at startup. Enter it here, or set DS_BOT_SECRETS_PASSPHRASE_FILE for unattended starts.")
        }
    }

    // ---- 请求体 ----

    /// 请求体（DS-Bot 0.3.10 secrets.js endpoints 契约）。
    public enum Requests {
        static func scopeJson(_ scope: Scope) -> String {
            switch scope {
            case .all: return "\"all\""
            case .bots(let botIds):
                var seen = Set<String>()
                let ids = botIds.filter { seen.insert($0).inserted }
                return "[" + ids.map(JsonString.of).joined(separator: ",") + "]"
            }
        }

        public static func store() -> String { "{}" }

        /// 设置页新增密钥（secret-set）。
        public static func setNew(_ name: String, _ value: String, purpose: String = "", scope: Scope = .all) -> String {
            "{\"name\":" + JsonString.of(normalizeName(name)) + ",\"value\":" + JsonString.of(value.trimmingCharacters(in: .whitespacesAndNewlines))
                + ",\"purpose\":" + JsonString.of(String(purpose.trimmingCharacters(in: .whitespacesAndNewlines).prefix(purposeMax)))
                + ",\"scope\":" + scopeJson(scope) + "}"
        }

        /// 设置页替换已有密钥的值（secret-set，仅传 name 与 value，保留既有 scope 与 purpose）。
        public static func replaceValue(_ name: String, _ value: String) -> String {
            "{\"name\":" + JsonString.of(normalizeName(name)) + ",\"value\":" + JsonString.of(value.trimmingCharacters(in: .whitespacesAndNewlines)) + "}"
        }

        /// 修改作用 Bot 与/或用途（secret-update，不修改值）。
        public static func update(_ name: String, scope: Scope? = nil, purpose: String? = nil) -> String {
            var parts = ["\"name\":" + JsonString.of(normalizeName(name))]
            if let scope { parts.append("\"scope\":" + scopeJson(scope)) }
            if let purpose {
                parts.append("\"purpose\":" + JsonString.of(String(purpose.trimmingCharacters(in: .whitespacesAndNewlines).prefix(purposeMax))))
            }
            return "{" + parts.joined(separator: ",") + "}"
        }

        public static func delete(_ name: String) -> String {
            "{\"name\":" + JsonString.of(normalizeName(name)) + "}"
        }

        /// 口令不做 trim（空白字符有意义，与 secrets-crypto.js cleanPassphrase 一致）。
        public static func unlock(_ passphrase: String) -> String { "{\"passphrase\":" + JsonString.of(passphrase) + "}" }
        public static func encrypt(_ passphrase: String) -> String { "{\"passphrase\":" + JsonString.of(passphrase) + "}" }
        public static func decrypt(_ passphrase: String) -> String { "{\"passphrase\":" + JsonString.of(passphrase) + "}" }
    }
}
