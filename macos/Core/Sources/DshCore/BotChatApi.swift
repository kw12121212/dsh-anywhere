import Foundation

/// 私聊端点族（bot-chat，形态以 tech/dsbot-api FINDINGS 登记与 Android 实现为准）：
/// 请求体构造与轻量结果。应答条目分页复用 `DsbotModels.decodeChatPage`。
public enum BotChatApi: Sendable {
    /// chat {botId, cursor?}（首页与预取；cursor 透传上一页原始值）。
    public static func chatPayload(botId: String, cursor: JsonValue? = nil) -> String {
        var out = "{\"botId\":\(JsonString.of(botId))"
        if let cursor {
            out += ",\"cursor\":\(Json.encode(cursor))"
        }
        return out + "}"
    }

    /// DS-Bot 0.4.7 私聊分段链（parts.js partsOf）：state.bots[].parts 只列旧分段，链 = 旧分段（去掉当前会话）+ 当前会话；
    /// 下标即 chat cursor.part。私聊分页与查看旧分段都走 chat {botId, cursor}——earlier 只读给定会话之前的分段，接不住当前段游标。
    public static func partChain(parts: [String], current: String?) -> [String] {
        var chain = parts.filter { !$0.isEmpty && $0 != current }
        if let current, !current.isEmpty { chain.append(current) }
        return chain
    }

    /// 定位到第 part 段末尾的 chat 游标 {"part": part}。
    public static func partCursor(_ part: Int) -> JsonValue {
        .object(JsonObject([("part", .number(String(part)))]))
    }

    /// send {sessionId, text}（纯文本）。
    public static func sendPayload(sessionId: String, text: String) -> String {
        "{\"sessionId\":\(JsonString.of(sessionId)),\"text\":\(JsonString.of(text))}"
    }

    /// stop-member-work {roomId:"", botId}（私聊停止；roomId 空串为私聊形态）。
    public static func stopPayload(botId: String) -> String {
        "{\"roomId\":\"\",\"botId\":\(JsonString.of(botId))}"
    }

    /// resume {botId}。
    public static func resumePayload(botId: String) -> String {
        "{\"botId\":\(JsonString.of(botId))}"
    }

    /// 0.4.3 起的新建分段 new-part {botId, sessionId?}（tech dsbot-api chat-recovery-043）。
    public static func newPartPayload(botId: String, sessionId: String?) -> String {
        guard let sessionId else { return "{\"botId\":\(JsonString.of(botId))}" }
        return "{\"botId\":\(JsonString.of(botId)),\"sessionId\":\(JsonString.of(sessionId))}"
    }

    /// 旧远端回退：bot-new-part {botId}，只在 new-part 回 Unknown endpoint 时使用。
    public static func legacyNewPartPayload(botId: String) -> String {
        "{\"botId\":\(JsonString.of(botId))}"
    }

    /// new-part 只在远端缺端点（bot/not-found + Unknown endpoint）时回退；业务拒绝不回退。
    public static func shouldFallbackNewPart(_ result: DsbotApi.Result) -> Bool {
        if case .botError(let code, let message) = result {
            return code == "bot/not-found" && message.lowercased().contains("unknown endpoint")
        }
        return false
    }

    /// run-stats {botId}。
    public static func runStatsPayload(botId: String) -> String {
        "{\"botId\":\(JsonString.of(botId))}"
    }

    /// exchange {}（团队级 Bot 间记录）。
    public static let exchangePayload = "{}"
}
