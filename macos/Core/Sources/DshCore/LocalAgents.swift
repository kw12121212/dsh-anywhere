import Foundation

/// 本地 Agent（macos-agents）：local-agents 应答（{available, detected[], custom[]}）与
/// local-agent-models 应答解码、简短版本、登录状态文案、自定义 Agent 表单校验与参数切分、
/// local-agent-* 请求体。复刻 ds-bot 0.3.10 的 src/host/local-agents/index.js（localAgentsEndpoint）、
/// engines.js（validateCustom）与 client.js（LocalAgentsPage、AgentSignInRow、AgentForm、shortVersion）
///（tech/dsbot-api 的 local-agent-endpoints）。0.3.6 已有，入口不门控；畸形字段降级不抛异常。
public enum LocalAgents: Sendable {
    /// 服务端会扫描电脑、运行 CLI 探测或启动 CLI 的端点：长超时、不阻塞其他请求。
    public static let slowEndpoints: Set<String> = ["local-agents", "local-agent-refresh", "local-agent-models", "local-agent-add"]

    public static let nameMax = 40

    public struct Detected: Equatable, Sendable {
        public let route: String
        public let name: String
        public let path: String?
        public let version: String?
        public let signIn: String?
        public let signedIn: Bool?
    }

    public struct Custom: Equatable, Sendable {
        public let id: String
        public let name: String
        public let command: String
        public let args: [String]
        public let route: String?
        public let available: Bool
    }

    public struct View: Equatable, Sendable {
        public let available: Bool
        public let detected: [Detected]
        public let custom: [Custom]
    }

    public struct Model: Equatable, Sendable {
        public let id: String
        public let name: String
    }

    /// local-agents / local-agent-refresh 应答；不是对象时 nil。available 缺省视为可用（明确 false 才不可用）。
    public static func decode(_ value: JsonValue?) -> View? {
        guard let obj = value?.objectValue else { return nil }
        let detected = (obj.array("detected") ?? []).compactMap { entry -> Detected? in
            guard let d = entry.objectValue, let route = d.nonEmptyString("route") else { return nil }
            return Detected(
                route: route,
                name: d.string("name") ?? route,
                path: d.nonEmptyString("path"),
                version: d.nonEmptyString("version"),
                signIn: d.nonBlankString("signIn"),
                signedIn: d.bool("signedIn")
            )
        }
        let custom = (obj.array("custom") ?? []).compactMap { entry -> Custom? in
            guard let c = entry.objectValue, let id = c.nonEmptyString("id") else { return nil }
            return Custom(
                id: id,
                name: c.string("name") ?? id,
                command: c.string("command") ?? "",
                args: c.stringList("args"),
                route: c.string("route"),
                available: c.bool("available") != false
            )
        }
        return View(available: obj.bool("available") != false, detected: detected, custom: custom)
    }

    /// local-agent-models 应答。
    public static func models(_ value: JsonValue?) -> [Model] {
        (value?.arrayValue ?? []).compactMap { entry in
            guard let obj = entry.objectValue, let id = obj.nonEmptyString("id") else { return nil }
            return Model(id: id, name: obj.nonEmptyString("name") ?? id)
        }
    }

    /// 简短版本（网页端 shortVersion）：去掉结尾括号说明与开头的程序名。
    public static func shortVersion(_ version: String?) -> String {
        guard let version, !version.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return "" }
        var out = version
        out = out.replacingOccurrences(of: #"\s*\([^)]*\)\s*$"#, with: "", options: .regularExpression)
        out = out.replacingOccurrences(of: #"^[a-z][\w-]*\s+(?=v?\d)"#, with: "", options: [.regularExpression, .caseInsensitive])
        return out.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// 登录状态文案：已登录 / 未登录 / 未知（nil）。
    public static func signInText(_ d: Detected) -> String? {
        switch d.signedIn {
        case .some(true): return I18n.tr("已登录", "Signed in")
        case .some(false): return I18n.tr("未登录", "Not signed in")
        case .none: return nil
        }
    }

    /// 可以提示登录（有登录命令且尚未确认已登录）。
    public static func canSignIn(_ d: Detected) -> Bool {
        d.signIn != nil && d.signedIn != true
    }

    /// 命令与参数的显示文本。
    public static func commandLine(_ c: Custom) -> String {
        ([c.command] + c.args).joined(separator: " ")
    }

    /// 参数按空白切分（网页端 AgentForm；空白集与 Java \s 对齐：空格/\t/\n/\r/\u{0B}/\u{0C}）。
    public static func splitArgs(_ text: String) -> [String] {
        text.split(whereSeparator: { " \t\n\r\u{0B}\u{0C}".contains($0) }).map(String.init)
    }

    /// 自定义 Agent 的本地预校验（上游 validateCustom）；通过时 nil。
    public static func formProblem(name: String, command: String, args: String) -> String? {
        let cmd = command.trimmingCharacters(in: .whitespacesAndNewlines)
        if name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return I18n.tr("填写名称", "Name is required")
        }
        let isProgram = cmd.range(of: #"^[\w.-]+$"#, options: .regularExpression) != nil
        let isDrive = cmd.range(of: #"^[A-Za-z]:[\\/]"#, options: .regularExpression) != nil
        let cmdOk = !cmd.isEmpty
            && !cmd.contains(where: { $0 == " " || $0 == "\t" || $0 == "\n" || $0 == "\r" })
            && (cmd.hasPrefix("/") || cmd.hasPrefix("~/") || isDrive || isProgram)
        if !cmdOk {
            return I18n.tr("命令须为程序名、绝对路径或 ~/ 路径", "Command must be a program name, an absolute path, or a ~/path")
        }
        if args.contains("\n") || args.contains("\r") || args.contains("\u{0}") {
            return I18n.tr("参数不能包含换行", "Arguments must not contain newlines")
        }
        return nil
    }

    // MARK: - 请求体（local-agents/index.js localAgentsEndpoint 的参数，源码核对）

    public enum Requests: Sendable {
        private static func form(_ name: String, _ command: String, _ args: String) -> String {
            let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
            let units = Array(trimmedName.utf16)
            let clipped = units.count > LocalAgents.nameMax
                ? String(decoding: units.prefix(LocalAgents.nameMax), as: UTF16.self)
                : trimmedName
            return "\"name\":\(JsonString.of(clipped)),\"command\":\(JsonString.of(command.trimmingCharacters(in: .whitespacesAndNewlines))),\"args\":[" + LocalAgents.splitArgs(args).map(JsonString.of).joined(separator: ",") + "]"
        }

        public static func list() -> String { "{}" }
        public static func refresh() -> String { "{}" }
        public static func models(route: String) -> String { "{\"route\":\(JsonString.of(route))}" }
        public static func add(name: String, command: String, args: String) -> String {
            "{" + form(name, command, args) + "}"
        }

        public static func update(id: String, name: String, command: String, args: String) -> String {
            "{\"id\":\(JsonString.of(id))," + form(name, command, args) + "}"
        }

        public static func remove(id: String) -> String {
            "{\"id\":\(JsonString.of(id))}"
        }
    }
}
