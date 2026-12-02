namespace Dsh.Core;

/// <summary>
/// Side chat 旁路提问请求构造与 state.sideChats 解码（与 SideChat.kt / SideChat.swift 对齐）。
/// </summary>
public static class SideChat
{
    public sealed record SideSession(string Id, IReadOnlyList<DsbotModels.ChatItem> Entries);

    public sealed record Qa(string Id, string Question, string? Answer, bool Working);

    public static string NewSide(string sessionId) => $"{{\"sessionId\":{JsonString.Of(sessionId)}}}";

    public static string Ask(string sessionId, string text, string? snapshotJson = null) =>
        snapshotJson is not null
            ? $"{{\"sessionId\":{JsonString.Of(sessionId)},\"text\":{JsonString.Of(text)},\"snapshot\":{snapshotJson}}}"
            : $"{{\"sessionId\":{JsonString.Of(sessionId)},\"text\":{JsonString.Of(text)}}}";

    public static string AskRecent(string sessionId, string text, string? snapshotJson = null) =>
        snapshotJson is not null
            ? $"{{\"sessionId\":{JsonString.Of(sessionId)},\"text\":{JsonString.Of(text)},\"recent\":true,\"snapshot\":{snapshotJson}}}"
            : $"{{\"sessionId\":{JsonString.Of(sessionId)},\"text\":{JsonString.Of(text)},\"recent\":true}}";

    public static IReadOnlyList<Qa> DecodeForBot(DshJsonObject? state, string? botId)
    {
        if (state is null || string.IsNullOrEmpty(botId)) return [];
        var list = state.GetObject("sideChats")?.GetArray(botId);
        return list is null ? [] : DecodeQa(list);
    }

    public static bool TryParseSideCommand(string input, out string? question)
    {
        question = null;
        var trimmed = input.Trim();
        if (trimmed == "/side")
        {
            question = "";
            return true;
        }
        if (trimmed.StartsWith("/side ", StringComparison.Ordinal))
        {
            question = trimmed["/side ".Length..].Trim();
            return true;
        }
        return false;
    }

    public static string Cancel(string sideId) => $"{{\"sideId\":{JsonString.Of(sideId)}}}";
    public static string Close(string sideId) => $"{{\"sideId\":{JsonString.Of(sideId)}}}";
    public static string BtwDelete(string id) => $"{{\"id\":{JsonString.Of(id)}}}";

    public static string? DecodeChatId(DshJsonValue value) => value.AsObject?.GetString("chatId");

    public static IReadOnlyList<SideSession> DecodeSideSessions(DshJsonObject state)
    {
        var output = new List<SideSession>();
        if (state.GetObject("sideChats") is not { } sideChats) return output;
        foreach (var (_, arrVal) in sideChats.Entries)
        {
            if (arrVal.AsArray is not { } sessions) continue;
            foreach (var s in sessions)
            {
                if (s.AsObject is not { } o || o.GetString("id") is not { } id) continue;
                var entries = new List<DsbotModels.ChatItem>();
                if (o.GetArray("entries") is { } arr)
                {
                    foreach (var item in arr)
                    {
                        var io = item.AsObject;
                        entries.Add(new DsbotModels.ChatItem(
                            io?.GetString("kind"),
                            io?.GetString("text"),
                            io?.GetLong("time"),
                            io?.GetLong("seq"),
                            io?.GetLong("turn"),
                            item));
                    }
                }
                output.Add(new SideSession(id, entries));
            }
        }
        return output;
    }

    public static IReadOnlyList<Qa> DecodeQa(IReadOnlyList<DshJsonValue> sessions)
    {
        var output = new List<Qa>();
        foreach (var s in sessions)
        {
            if (s.AsObject is not { } session) continue;
            if (session.GetNonEmptyString("question") is { } q)
            {
                output.Add(new Qa(
                    session.GetNonEmptyString("id") ?? q,
                    q,
                    session.GetNonEmptyString("answer"),
                    session.GetString("status") == "working"));
                continue;
            }
            var entries = session.GetArray("entries");
            var qText = entries?.FirstOrDefault(e => e.AsObject?.GetString("kind") == "user")?.AsObject?.GetNonEmptyString("text");
            var aText = entries?.FirstOrDefault(e => e.AsObject?.GetString("kind") == "bot")?.AsObject?.GetNonEmptyString("text");
            if (qText is not null)
            {
                output.Add(new Qa(
                    session.GetNonEmptyString("id") ?? qText,
                    qText,
                    aText,
                    session.GetString("status") == "working"));
            }
        }
        return output;
    }

    public static string SnapshotOf(IReadOnlyList<(bool FromUser, string Text)> messages, int max = 5)
    {
        var tail = max > 0 ? messages.Skip(Math.Max(0, messages.Count - max)) : [];
        var items = tail.Select(m => $"{{\"role\":{JsonString.Of(m.FromUser ? "user" : "assistant")},\"text\":{JsonString.Of(m.Text)}}}");
        return "[" + string.Join(",", items) + "]";
    }
}
