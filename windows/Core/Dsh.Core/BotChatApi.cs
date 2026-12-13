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

    /// <summary>
    /// DS-Bot 0.4.7 私聊分段链（parts.js partsOf）：state.bots[].parts 只列旧分段，链 = 旧分段（去掉当前会话）+ 当前会话；
    /// 下标即 chat cursor.part。私聊分页与查看旧分段都走 chat {botId, cursor}——earlier 只读给定会话之前的分段，接不住当前段游标。
    /// </summary>
    public static IReadOnlyList<string> PartChain(IReadOnlyList<string> parts, string? currentSessionId)
    {
        var chain = parts.Where(p => !string.IsNullOrEmpty(p) && p != currentSessionId).ToList();
        if (!string.IsNullOrEmpty(currentSessionId)) chain.Add(currentSessionId);
        return chain;
    }

    /// <summary>定位到第 part 段末尾的 chat 游标 {"part": part}。</summary>
    public static DshJsonValue PartCursor(int part) =>
        new DshJsonObject(new[] { new KeyValuePair<string, DshJsonValue>("part", new DshJsonNumber(part.ToString(System.Globalization.CultureInfo.InvariantCulture))) });

    public static string SendPayload(string sessionId, string text) =>
        $"{{\"sessionId\":{JsonString.Of(sessionId)},\"text\":{JsonString.Of(text)}}}";

    public static string StopMemberWorkPayload(string botId, string? roomId = null) =>
        roomId is not null
            ? $"{{\"botId\":{JsonString.Of(botId)},\"roomId\":{JsonString.Of(roomId)}}}"
            : $"{{\"botId\":{JsonString.Of(botId)}}}";

    public static string ResumePayload(string sessionId) =>
        $"{{\"sessionId\":{JsonString.Of(sessionId)}}}";

    /// <summary>0.4.3 起的新建分段 new-part {botId, sessionId?}（tech dsbot-api chat-recovery-043）。</summary>
    public static string NewPartPayload(string botId, string? sessionId) =>
        sessionId is not null
            ? $"{{\"botId\":{JsonString.Of(botId)},\"sessionId\":{JsonString.Of(sessionId)}}}"
            : $"{{\"botId\":{JsonString.Of(botId)}}}";

    /// <summary>旧远端回退：bot-new-part {botId}，只在 new-part 回 Unknown endpoint 时使用。</summary>
    public static string LegacyNewPartPayload(string botId) =>
        $"{{\"botId\":{JsonString.Of(botId)}}}";

    /// <summary>new-part 只在远端缺端点（bot/not-found + Unknown endpoint）时回退；业务拒绝不回退。</summary>
    public static bool ShouldFallbackNewPart(DsbotApi.Result res) => ModelProviders.IsUnknownEndpoint(res);

    public static string RunStatsPayload(string sessionId) =>
        $"{{\"sessionId\":{JsonString.Of(sessionId)}}}";

    public static string ExchangePayload(string botId) =>
        $"{{\"botId\":{JsonString.Of(botId)}}}";

    public static string FileTextPayload(string sessionId, string attachmentJson) =>
        $"{{\"sessionId\":{JsonString.Of(sessionId)},\"file\":{attachmentJson}}}";
}
