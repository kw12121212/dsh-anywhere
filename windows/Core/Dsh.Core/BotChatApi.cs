namespace Dsh.Core;

/// <summary>
/// 私聊端点请求体构造（与 BotChatApi.swift / Android 聊天请求对齐）。
/// </summary>
public static class BotChatApi
{
    public static string ChatPayload(string botId, DshJsonValue? cursor = null) =>
        cursor is not null
            ? $"{{\"botId\":{JsonString.Of(botId)},\"cursor\":{DshJson.Encode(cursor)}}}"
            : $"{{\"botId\":{JsonString.Of(botId)}}}";

    public static string EarlierPayload(string sessionId, DshJsonValue cursor) =>
        $"{{\"sessionId\":{JsonString.Of(sessionId)},\"cursor\":{DshJson.Encode(cursor)}}}";

    public static string SendPayload(string sessionId, string text) =>
        $"{{\"sessionId\":{JsonString.Of(sessionId)},\"text\":{JsonString.Of(text)}}}";

    public static string StopMemberWorkPayload(string botId, string? roomId = null) =>
        roomId is not null
            ? $"{{\"botId\":{JsonString.Of(botId)},\"roomId\":{JsonString.Of(roomId)}}}"
            : $"{{\"botId\":{JsonString.Of(botId)}}}";

    public static string ResumePayload(string sessionId) =>
        $"{{\"sessionId\":{JsonString.Of(sessionId)}}}";

    public static string BotNewPartPayload(string botId) =>
        $"{{\"botId\":{JsonString.Of(botId)}}}";

    public static string BotOpenPartPayload(string botId, string partSessionId) =>
        $"{{\"botId\":{JsonString.Of(botId)},\"sessionId\":{JsonString.Of(partSessionId)}}}";

    public static string RunStatsPayload(string sessionId) =>
        $"{{\"sessionId\":{JsonString.Of(sessionId)}}}";

    public static string ExchangePayload(string botId) =>
        $"{{\"botId\":{JsonString.Of(botId)}}}";

    public static string FileTextPayload(string sessionId, string attachmentJson) =>
        $"{{\"sessionId\":{JsonString.Of(sessionId)},\"file\":{attachmentJson}}}";
}
