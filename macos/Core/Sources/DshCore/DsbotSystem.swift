import Foundation

/// 关于 DS Bot、更新与诊断（macos-system-about，对齐 Android DsbotSystem）：
/// update-check / update-install / dsh-update-install / repo-stars / diagnostics / diagnostics-log /
/// diagnostics-clear 的视图解码、提示行与按钮状态机、基准比对、星数紧凑显示与请求体。
/// 复刻 ds-bot 0.3.10 的 src/host/update.js（view、check、start、repoStars）、dsh-update.js（view、start）、
/// diagnostics.js（report、logText、clear）与 client.js。全部端点在上游 READS 内、hello 无能力名，入口不门控。
public enum DsbotSystem {
    /// 服务端会请求 npm 注册表或 GitHub（单次最长 8 秒、可串行多次）的端点：长读超时。
    public static let slowEndpoints: Set<String> = ["update-check", "repo-stars"]

    /// DS-Bot 本体的更新视图（update.js view）。
    public struct BotUpdate: Equatable, Sendable {
        public let current: String?
        public let latest: String?
        public let source: String
        public let notesUrl: String?
        public let repoUrl: String?
        public let enabled: Bool
        public let checkedAt: Int64
        public let phase: String
        public let installed: String?
        public let error: String?
        public let available: Bool
    }

    /// dsh 的更新视图（dsh-update.js view）。
    public struct DshUpdate: Equatable, Sendable {
        public let current: String?
        public let verified: String?
        public let kind: String
        public let blockedBy: String?
        public let phase: String
        public let installed: String?
        public let error: String?
        public let available: Bool
    }

    public struct Update: Equatable, Sendable {
        public let bot: BotUpdate
        public let dsh: DshUpdate?

        public init(bot: BotUpdate, dsh: DshUpdate?) {
            self.bot = bot
            self.dsh = dsh
        }
    }

    /// 更新行右侧的按钮。
    public enum Button: Equatable, Sendable { case none, check, checkDisabled, install, retry, installing }

    public struct Row: Equatable, Sendable {
        public let hint: String?
        public let button: Button
    }

    public enum Baseline: Equatable, Sendable { case matched, mismatched, unknown }

    public struct Facts: Equatable, Sendable {
        public let botVersion: String?
        public let dshVersion: String?
        public let os: String?
        public let node: String?
        public let team: String?
        public let models: String?
        public let readOnly: String?
    }

    public struct Entry: Equatable, Sendable {
        public let time: Int64
        public let level: String
        public let source: String
        public let text: String
        public let bot: String?
        public let where_: String?
        public let code: String?
        public let status: String?
    }

    public struct Report: Equatable, Sendable {
        public let facts: Facts
        public let entries: [Entry]
        public let total: Int
    }

    private static func str(_ o: JsonObject, _ k: String) -> String? {
        o[k].flatMap { $0.stringValue }.flatMap { $0.isEmpty ? nil : $0 }
    }

    private static func num(_ o: JsonObject, _ k: String) -> Int64? {
        guard let raw = o[k]?.numberRaw, let d = Double(raw), d.isFinite,
              d >= Double(Int64.min), d <= Double(Int64.max), d == d.rounded() else { return nil }
        return Int64(d)
    }

    private static func bool(_ o: JsonObject, _ k: String) -> Bool? {
        guard let v = o[k] else { return nil }
        return v.boolValue
    }

    /// update-check / update-install 应答（dsh 子视图可缺）；不是对象时 nil。未知 phase/source 原样保留。
    public static func decodeUpdate(_ value: JsonValue?) -> Update? {
        guard let o = value?.objectValue else { return nil }
        let bot = BotUpdate(
            current: str(o, "current"),
            latest: str(o, "latest"),
            source: str(o, "source") ?? "unknown",
            notesUrl: str(o, "notesUrl").flatMap { isWebLink($0) ? $0 : nil },
            repoUrl: str(o, "repoUrl").flatMap { isWebLink($0) ? $0 : nil },
            enabled: bool(o, "enabled") != false,
            checkedAt: num(o, "checkedAt") ?? 0,
            phase: str(o, "phase") ?? "idle",
            installed: str(o, "installed"),
            error: str(o, "error"),
            available: bool(o, "available") == true
        )
        return Update(bot: bot, dsh: decodeDsh(o["dsh"]))
    }

    /// dsh 子视图（update-check 的 value.dsh，或 dsh-update-install 的应答）；缺失、null 或不是对象时 nil。
    public static func decodeDsh(_ value: JsonValue?) -> DshUpdate? {
        guard let d = value?.objectValue else { return nil }
        return DshUpdate(
            current: str(d, "current"),
            verified: str(d, "verified"),
            // 上游 showsDshRow 只认明确的 kind=npm：缺失或未知时不提供 npm 更新
            kind: str(d, "kind") ?? "unknown",
            blockedBy: str(d, "blockedBy"),
            phase: str(d, "phase") ?? "idle",
            installed: str(d, "installed"),
            error: str(d, "error"),
            available: bool(d, "available") == true
        )
    }

    /// 只接受 http(s) 链接（交系统浏览器打开前的过滤）。
    public static func isWebLink(_ url: String) -> Bool {
        let lowered = url.lowercased()
        let hasScheme = lowered.hasPrefix("https://") || lowered.hasPrefix("http://")
        guard hasScheme, !url.contains(where: { $0.isWhitespace }) else { return false }
        // 协议头后须还有主机部分
        let rest = lowered.hasPrefix("https://") ? String(url.dropFirst(8)) : String(url.dropFirst(7))
        return !rest.isEmpty
    }

    /// 与 App 已测基准比对（两侧版本都读到才判定）。
    public static func baseline(_ update: Update?) -> Baseline {
        switch DsbotVersions.againstBaseline(DsbotVersions.Remote(dsBot: update?.bot.current, dsh: update?.dsh?.current)) {
        case .matched: return .matched
        case .mismatched: return .mismatched
        case .unknown: return .unknown
        }
    }

    public static func baselineText(_ b: Baseline) -> String {
        switch b {
        case .matched: return I18n.tr("与 App 已测基准一致", "Matches the version this app was tested with")
        case .mismatched: return I18n.tr("与 App 已测基准不一致，部分功能可能不可用", "Differs from the version this app was tested with; some features may not work")
        case .unknown: return I18n.tr("无法判断是否与 App 已测基准一致", "Could not compare with the version this app was tested with")
        }
    }

    /// DS-Bot 行（上游 botHint 与 AboutPage 的 botControl；桌面端没有 ownApp 分支）。
    public static func botRow(_ u: BotUpdate, now: Int64, zone: TimeZone) -> Row {
        let version = u.installed ?? u.latest
        let hint: String?
        switch u.phase {
        case "installing":
            hint = I18n.tr("正在更新 DS-Bot…", "Updating DS Bot…")
        case "installed":
            hint = I18n.tr("重启 DSH 后开始使用 DS-Bot \(version ?? "")。", "Restart DSH to start using DS Bot \(version ?? "").")
        case "updated":
            hint = I18n.tr("DS-Bot \(version ?? "") 已安装。", "DS Bot \(version ?? "") is installed.")
        case "failed":
            hint = I18n.tr("更新未完成：\(u.error ?? "")", "The update did not finish: \(u.error ?? "")")
        default:
            if u.available {
                hint = I18n.tr("DS-Bot \(u.latest ?? "") 可更新", "DS Bot \(u.latest ?? "") is available")
            } else if u.source == "app" {
                hint = I18n.tr("随 DS Bot 桌面应用更新。", "Updates come with the DS Bot app.")
            } else if !u.enabled {
                hint = I18n.tr("更新检查已关闭。", "Update checks are off.")
            } else if u.source == "path" {
                hint = I18n.tr("从本地目录安装，请在那里更新。", "Installed from a local folder; update it there.")
            } else if u.checkedAt == 0 {
                hint = nil
            } else if u.latest == nil && u.source != "registry" {
                hint = I18n.tr("此安装方式不提供更新。", "Updates are not offered for this install.")
            } else {
                let state = u.latest != nil ? I18n.tr("已是最新", "Up to date") : I18n.tr("无法检查更新。", "Could not check for updates.")
                let at = timeText(u.checkedAt, now: now, zone: zone)
                hint = "\(state) · " + I18n.tr("检查于 \(at)", "Checked \(at)")
            }
        }
        let button: Button
        if u.phase == "installed" || u.phase == "updated" || u.source == "app" {
            button = .none
        } else if u.phase == "installing" {
            button = .installing
        } else if u.available {
            button = u.phase == "failed" ? .retry : .install
        } else if !u.enabled {
            button = .checkDisabled
        } else {
            button = .check
        }
        return Row(hint: hint, button: button)
    }

    static func bare(_ v: String?) -> String {
        guard var s = v?.trimmingCharacters(in: .whitespacesAndNewlines) else { return "" }
        if s.hasPrefix("v") || s.hasPrefix("V") { s.removeFirst() }
        if let plus = s.firstIndex(of: "+") { s = String(s[s.startIndex..<plus]) }
        return s
    }

    static func sameVersion(_ a: String?, _ b: String?) -> Bool {
        let ba = bare(a)
        return !ba.isEmpty && ba == bare(b)
    }

    /// 远端有比当前更新的已验证 dsh 版本（上游 showsDshRow 的版本条件）。
    static func dshNewer(_ d: DshUpdate) -> Bool {
        d.verified != nil && d.current != nil && !sameVersion(d.verified, d.current)
    }

    /// 是否显示 dsh 行：远端报告了 dsh 当前版本。
    public static func showsDsh(_ d: DshUpdate?) -> Bool {
        d?.current != nil
    }

    /// dsh 行（上游 dshHint 与 dshControl）：npm 安装且有已验证新版本时可在电脑上更新；随桌面应用更新时只提示；
    /// 需要先更新 DS-Bot 时提示所需版本。
    public static func dshRow(_ d: DshUpdate) -> Row {
        let npmOffer = d.kind == "npm" && dshNewer(d)
        let version = d.installed ?? d.verified
        let hint: String
        if d.phase == "installing" {
            hint = I18n.tr("正在更新 DSH…", "Updating DSH…")
        } else if d.phase == "installed" {
            hint = I18n.tr("重启 DSH 后开始使用 DSH \(version ?? "")。", "Restart DSH to start using DSH \(version ?? "").")
        } else if d.phase == "failed" {
            hint = I18n.tr("更新未完成：\(d.error ?? "")", "The update did not finish: \(d.error ?? "")")
        } else if !d.available && d.blockedBy != nil {
            hint = I18n.tr("请先把 DS-Bot 更新到 \(d.blockedBy ?? "")。", "Update DS Bot \(d.blockedBy ?? "") first.")
        } else if npmOffer && d.available {
            hint = I18n.tr("DSH \(d.verified ?? "") 可更新", "DSH \(d.verified ?? "") is available")
        } else if d.kind == "app" && dshNewer(d) {
            hint = I18n.tr("DSH \(d.verified ?? "") 随桌面应用更新（当前 \(d.current ?? "")）", "DSH \(d.verified ?? "") comes with the desktop app (now \(d.current ?? ""))")
        } else {
            hint = I18n.tr("版本 \(d.current ?? "")", "Version \(d.current ?? "")")
        }
        let button: Button
        if !npmOffer || d.phase == "installed" {
            button = .none
        } else if d.phase == "installing" {
            button = .installing
        } else if d.available || d.phase != "idle" {
            button = d.phase == "failed" ? .retry : .install
        } else {
            button = .none
        }
        return Row(hint: hint, button: button)
    }

    /// 任一更新进行中：关于页可见时约 2 秒重读一次（上游 wakeUpdate）。
    public static func installing(_ update: Update?) -> Bool {
        update?.bot.phase == "installing" || update?.dsh?.phase == "installing"
    }

    public static let pollMs: Int64 = 2_000

    /// repo-stars 应答：非负整数，否则 nil（不显示数字）。
    public static func stars(_ value: JsonValue?) -> Int? {
        guard let raw = value?.numberRaw, let n = Int(raw), n >= 0 else { return nil }
        return n
    }

    /// Star 数紧凑显示（上游 Intl compact）：中文按万、英文按 K/M，保留一位小数。
    public static func starText(_ count: Int) -> String {
        func one(_ x: Double) -> String {
            // 固定点号小数（系统区域如 de 会输出 1,5）
            let s = String(format: "%.1f", locale: Locale(identifier: "en_US_POSIX"), x)
            return s.hasSuffix(".0") ? String(s.dropLast(2)) : s
        }
        if I18n.lang == .en {
            if count < 1_000 { return "\(count)" }
            if count < 1_000_000 { return one(Double(count) / 1_000) + "K" }
            return one(Double(count) / 1_000_000) + "M"
        }
        if count < 10_000 { return "\(count)" }
        if count < 100_000_000 { return one(Double(count) / 10_000) + "万" }
        return one(Double(count) / 100_000_000) + "亿"
    }

    /// diagnostics 应答；不是对象时 nil。条目保持服务端顺序（新到旧），缺 time 或 text 的条目丢弃。
    public static func decodeReport(_ value: JsonValue?) -> Report? {
        guard let o = value?.objectValue else { return nil }
        let f = o["facts"]?.objectValue
        let facts = Facts(
            botVersion: f.flatMap { str($0, "botVersion") },
            dshVersion: f.flatMap { str($0, "dshVersion") },
            os: f.flatMap { str($0, "os") },
            node: f.flatMap { str($0, "node") },
            team: f.flatMap { str($0, "team") },
            models: f.flatMap { str($0, "models") },
            readOnly: f.flatMap { str($0, "readOnly") }
        )
        let entries = (o["entries"]?.arrayValue ?? []).compactMap { v -> Entry? in
            guard let e = v.objectValue else { return nil }
            guard let time = num(e, "time") else { return nil }
            guard let text = e["text"]?.stringValue else { return nil }
            let status: String?
            if let n = e["status"]?.numberRaw {
                status = n
            } else {
                status = e["status"]?.stringValue.flatMap { $0.isEmpty ? nil : $0 }
            }
            return Entry(
                time: time,
                level: str(e, "level") == "warn" ? "warn" : "error",
                source: str(e, "source") ?? "host",
                text: text,
                bot: str(e, "bot"),
                where_: str(e, "where"),
                code: str(e, "code"),
                status: status
            )
        }
        let rawTotal = num(o, "total").map(Int.init) ?? entries.count
        return Report(facts: facts, entries: entries, total: max(rawTotal, entries.count))
    }

    /// 报告中的版本、系统与团队信息（缺失的项不显示）。
    public static func factLines(_ f: Facts) -> [(String, String)] {
        var out: [(String, String)] = []
        if let v = f.botVersion { out.append(("DS-Bot", v)) }
        if let v = f.dshVersion { out.append(("DSH", v)) }
        if let v = f.os { out.append((I18n.tr("系统", "OS"), v)) }
        if let v = f.node { out.append(("Node", v)) }
        if let v = f.team { out.append((I18n.tr("团队", "Team"), v)) }
        if let v = f.models { out.append((I18n.tr("模型", "Models"), v)) }
        if let v = f.readOnly { out.append((I18n.tr("只读", "Read-only"), v)) }
        return out
    }

    /// 服务端时间文案：服务端时钟可能略快，晚于当前时间的时刻按「刚刚」处理。
    public static func timeText(_ ms: Int64, now: Int64, zone: TimeZone) -> String {
        SecretsSettings.formatTime(min(ms, now), now: now, zone: zone)
    }

    /// 模型调用失败码文案（上游 client.js FAILURES）。
    static func knownFailure(_ code: String?) -> String? {
        switch code {
        case "MISSING_CREDENTIAL": return I18n.tr("模型没有 API key", "The model has no API key")
        case "INVALID_CREDENTIAL": return I18n.tr("API key 格式不对", "The API key is not in the right format")
        case "AUTH": return I18n.tr("API key 被拒绝", "The API key was rejected")
        case "CONTENT_POLICY": return I18n.tr("模型服务拦截了该内容", "The model service blocked the content")
        case "QUOTA", "ACCOUNT_QUOTA": return I18n.tr("账号额度不足", "The account is out of quota")
        case "ACCOUNT_SIGN_IN_REQUIRED": return I18n.tr("DeepSeek 账号需要登录", "The DeepSeek account needs a sign-in")
        case "ACCOUNT_SIGNED_OUT": return I18n.tr("DeepSeek 账号已退出登录", "The DeepSeek account is signed out")
        case "ACCOUNT_TOKEN_INVALID": return I18n.tr("DeepSeek 账号登录已失效", "The DeepSeek account sign-in has expired")
        case "RATE_LIMIT": return I18n.tr("对模型的请求过多", "Too many requests to the model")
        case "CONTEXT_WINDOW_EXCEEDED": return I18n.tr("对话超出模型的上下文长度", "The conversation is too long for the model")
        case "INVALID_REQUEST": return I18n.tr("模型服务拒绝了请求", "The model service refused the request")
        case "SERVER": return I18n.tr("模型服务出错", "The model service failed")
        case "TIMEOUT": return I18n.tr("模型回答超时", "The model took too long to answer")
        case "TRANSPORT": return I18n.tr("无法连接模型服务", "Could not reach the model service")
        case "MODEL_SWITCH_COMPACTION_FAILED": return I18n.tr("切换模型时对话压缩失败", "The conversation could not be compacted for the model switch")
        case "SESSION": return I18n.tr("其群聊会话无法打开", "Its group conversation could not open")
        case "SESSION_RESET": return I18n.tr("其群聊会话无法打开，下次将新开会话", "Its group conversation could not open, so it starts a new one next turn")
        default: return nil
        }
    }

    /// 条目摘要（上游 entrySummary）：模型调用条目的已知失败码显示友好文案，其余显示原文。
    public static func entrySummary(_ e: Entry) -> String {
        if e.source == "turn" {
            if let known = knownFailure(e.code) { return known }
            if !e.text.isEmpty { return e.text }
            return e.code ?? I18n.tr("未知错误", "Unknown error")
        }
        return e.text
    }

    /// 条目来源（上游 SOURCES）。
    public static func sourceLabel(_ source: String) -> String {
        switch source {
        case "turn": return I18n.tr("模型调用", "Model call")
        case "browser": return I18n.tr("浏览器", "Browser")
        default: return "DS-Bot"
        }
    }

    /// 条目副标题：时间 · Bot · 位置 · 来源。
    public static func entryMeta(_ e: Entry, now: Int64, zone: TimeZone) -> String {
        var parts: [String] = [timeText(e.time, now: now, zone: zone)]
        if let bot = e.bot { parts.append(bot) }
        if let where_ = e.where_ { parts.append(where_) }
        parts.append(sourceLabel(e.source))
        return parts.joined(separator: " · ")
    }

    /// 条目错误码标签（含 HTTP 状态）；无错误码时 nil。
    public static func codeTag(_ e: Entry) -> String? {
        guard let code = e.code else { return nil }
        return e.status.map { "\(code) \($0)" } ?? code
    }

    /// diagnostics-log 应答：纯文本；不是字符串时 nil。
    public static func logText(_ value: JsonValue?) -> String? {
        value?.stringValue
    }

    /// 端点请求体。
    public enum Requests {
        public static func check(fresh: Bool) -> String { "{\"fresh\":\(fresh)}" }
        public static func install() -> String { "{}" }
        public static func dshInstall() -> String { "{}" }
        public static func stars() -> String { "{}" }

        /// 只带界面类型与语言，不带浏览器 UA 与客户端错误（macOS 端 surface=macos）。
        public static func diagnostics(lang: I18n.Lang) -> String {
            "{\"client\":{\"surface\":\"macos\",\"language\":\(lang == .en ? "\"en\"" : "\"zh\"")}}"
        }

        public static func log() -> String { "{}" }
        public static func clear() -> String { "{}" }
    }
}
