import Foundation

/// 团队的 DSH Agent（macos-agents）：上游每个团队至多一个，是普通 dsh 会话而不是 Bot
/// （ds-bot 0.3.10 agents.js）。解码 state.agents 与 live work.agents，校验会话标题，
/// 生成各端点请求体。端点形态见 tech/dsbot-api 的 dsh-agent-endpoints-0310；
/// 畸形字段一律降级，绝不抛异常。
public enum DshAgents: Sendable {
    public static let titleMax = 80
    public static let capability = "agents"

    public struct Agent: Equatable, Sendable {
        public let id: String
        public let name: String
        public let sessions: [String]
        public let createdAt: Int64?

        /// 最新会话（agent-chat 读的就是它）；全部归档后为 nil。
        public var currentSession: String? { sessions.last }
    }

    /// state.agents（数组；也兼容对象映射）；缺 id 的条目跳过。
    public static func agents(_ state: JsonObject?) -> [Agent] {
        guard let state else { return [] }
        let raw = state["agents"]
        let list: [JsonValue]
        if let array = raw?.arrayValue {
            list = array
        } else if let object = raw?.objectValue {
            list = object.entries.map(\.value)
        } else {
            return []
        }
        return list.compactMap { entry in
            guard let obj = entry.objectValue, let id = obj.string("id") else { return nil }
            return Agent(
                id: id,
                name: obj.string("name") ?? "DSH Agent",
                sessions: obj.stringList("sessions"),
                createdAt: obj.int64("createdAt")
            )
        }
    }

    public static func agentOf(_ state: JsonObject?, _ id: String) -> Agent? {
        agents(state).first { $0.id == id }
    }

    /// live work.agents 里有该 Agent 即在工作中。
    public static func running(_ state: JsonObject?, _ id: String) -> Bool {
        state?.object("work")?.object("agents")?.object(id) != nil
    }

    /// 能否添加：远端声明 agents 能力且团队还没有 DSH Agent。
    public static func canAdd(_ capabilities: Capabilities, _ state: JsonObject?) -> Bool {
        capabilities.has(capability) && state != nil && agents(state).isEmpty
    }

    /// 会话标题校验：trim 后不能为空；超过 80 字由服务端截断，这里提示。
    public static func titleProblem(_ title: String) -> String? {
        if title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return I18n.tr("请输入会话标题", "Enter a session title")
        }
        if title.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count > titleMax {
            return I18n.tr("标题最多 80 字", "A title holds at most 80 characters")
        }
        return nil
    }

    // MARK: - 请求体（POST /api/bot 的 payload）

    public enum Requests: Sendable {
        public static func add() -> String { "{}" }

        /// agent-chat；cursorJson 为上一页应答里原样透传的 cursor（JSON 文本），加载更早时带上。
        public static func chat(agentId: String, cursorJson: String? = nil) -> String {
            "{\"agentId\":\(JsonString.of(agentId))" + (cursorJson.map { ",\"cursor\":\($0)" } ?? "") + "}"
        }

        public static func newSession(agentId: String) -> String {
            "{\"agentId\":\(JsonString.of(agentId))}"
        }

        public static func archive(agentId: String, sessionId: String) -> String {
            "{\"agentId\":\(JsonString.of(agentId)),\"sessionId\":\(JsonString.of(sessionId))}"
        }

        public static func rename(agentId: String, sessionId: String, title: String) -> String {
            "{\"agentId\":\(JsonString.of(agentId)),\"sessionId\":\(JsonString.of(sessionId)),\"title\":\(JsonString.of(title.trimmingCharacters(in: .whitespacesAndNewlines)))}"
        }

        public static func remove(agentId: String) -> String {
            "{\"agentId\":\(JsonString.of(agentId))}"
        }

        public static func stop(agentId: String) -> String {
            "{\"agentId\":\(JsonString.of(agentId))}"
        }
    }
}
