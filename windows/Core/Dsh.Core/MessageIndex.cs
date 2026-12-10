namespace Dsh.Core;

/// <summary>
/// 离线消息索引的纯逻辑（offline-cache-manage，与 android/core 的 MessageIndex.kt 对齐）：保存聊天页应答时
/// 从中抽取用户与机器人文本消息的行，供侧栏搜索在本地索引里找消息。行怎么抽、LIKE 模式怎么转义（含大小写
/// 折叠——winsqlite3 的 LIKE 只对 ASCII 不区分大小写）、命中怎么归并到团队列表条目都在这里；SQL 与线程在
/// 存储实现（windows/App 的 SqliteOfflineCacheStore）里。索引只是缓存：被淘汰的聊天页对应的行不单独删除，
/// 服务器已删除的消息会留到被上限淘汰或清除缓存。
/// </summary>
public static class MessageIndex
{
    /// <summary>text 只存前 4000 字（UTF-16 单元，先截断再折叠），超长截断。</summary>
    public const int TextMaxLength = 4000;

    /// <summary>搜索按消息时间从新到旧最多取这么多条，再归并到条目。</summary>
    public const int MaxResults = 30;

    public const string BotKind = "bot";
    public const string RoomKind = "room";
    public const string AgentKind = "agent";
    public const string SessionKind = "session";

    /// <summary>一条消息索引行：主键是前四列（源、聊天引用、消息标识），重读即覆盖。</summary>
    public sealed record Row(
        string Origin,
        string ChatKind,
        string ChatRef,
        string ItemKey,
        string Role,
        string Text,
        string TextFolded,
        long? Time,
        long WrittenAt);

    /// <summary>存储里按 LIKE 模式查回来的命中（带原文，供片段生成与内存里的复核）。</summary>
    public sealed record CachedMessage(string ChatKind, string ChatRef, string ItemKey, string Text, long? Time);

    /// <summary>归并进团队列表条目后的一条搜索结果：点它进入 EntryId 对应的聊天。</summary>
    public sealed record Hit(TeamHome.EntryKind EntryKind, string EntryId, string ChatName, string Snippet, long? Time);

    /// <summary>大小写折叠：LIKE 之前把文本与查询词都折成小写，弥补 SQLite LIKE 只折叠 ASCII 的缺口。</summary>
    public static string Fold(string text) => text.ToLowerInvariant();

    /// <summary>
    /// 从页面类端点的成功应答原文里抽取消息行：kind 为 user / bot 且 text 非空的条目。
    /// 聊天引用来自请求体：chat → (bot, botId)，room-chat → (room, roomId)，agent-chat → (agent, sessionId)、
    /// earlier → (session, sessionId)。非页面端点、请求体缺引用或应答解析不出成功信封时没有行。
    /// </summary>
    public static IReadOnlyList<Row> ExtractRows(string origin, string endpoint, string payloadJson, string rawBody, long writtenAtMs)
    {
        var (chatKind, chatRef) = ChatRefOf(endpoint, payloadJson);
        if (chatRef is null) return [];
        if (DshJson.Parse(rawBody)?.AsObject is not { } envelope ||
            envelope.GetBool("ok") != true ||
            envelope["value"]?.AsObject?.GetArray("items") is not { } items)
        {
            return [];
        }
        var rows = new List<Row>();
        for (var i = 0; i < items.Count; i++)
        {
            if (items[i].AsObject is not { } item) continue;
            var kind = item.GetNonEmptyString("kind");
            if (kind is not ("user" or "bot")) continue;
            var text = item.GetNonEmptyString("text");
            if (text is null) continue;
            var time = item.GetLong("time");
            var clipped = text.Length > TextMaxLength ? text[..TextMaxLength] : text;
            rows.Add(new Row(
                Origin: origin,
                ChatKind: chatKind,
                ChatRef: chatRef,
                ItemKey: ItemKeyOf(item.GetLong("seq"), time, i),
                Role: kind,
                Text: clipped,
                TextFolded: Fold(clipped),
                Time: time,
                WrittenAt: writtenAtMs));
        }
        return rows;
    }

    /// <summary>端点 → （聊天类别, 请求体里的引用）：agent-chat 与 earlier 同按 sessionId 归并到条目。</summary>
    public static (string ChatKind, string? ChatRef) ChatRefOf(string endpoint, string payloadJson)
    {
        var payload = DshJson.Parse(payloadJson)?.AsObject;
        if (payload is null) return (SessionKind, null);
        switch (endpoint)
        {
            case "chat":
                return (BotKind, payload.GetNonEmptyString("botId"));
            case "room-chat":
                return (RoomKind, payload.GetNonEmptyString("roomId"));
            case "agent-chat":
                return (AgentKind, payload.GetNonEmptyString("sessionId"));
            case "earlier":
                return (SessionKind, payload.GetNonEmptyString("sessionId"));
            default:
                return (SessionKind, null);
        }
    }

    /// <summary>消息标识：有 seq 用 s&lt;seq&gt;，否则 t&lt;time&gt;-&lt;条目序号&gt;（同一应答内唯一即可）。</summary>
    public static string ItemKeyOf(long? seq, long? time, int index) =>
        seq is { } s ? $"s{s}" : $"t{time ?? 0}-{index}";

    /// <summary>LIKE '%词%' 模式：转义 %、_ 与 \（配 ESCAPE '\'），词里的通配符按字面匹配。</summary>
    public static string LikePattern(string query)
    {
        var sb = new System.Text.StringBuilder(query.Length + 8);
        sb.Append('%');
        foreach (var ch in query)
        {
            if (ch is '%' or '_' or '\\') sb.Append('\\');
            sb.Append(ch);
        }
        sb.Append('%');
        return sb.ToString();
    }

    /// <summary>搜索入口统一用这个模式：先折叠大小写再转义，调用方不会漏掉折叠。</summary>
    public static string SearchPattern(string query) => LikePattern(Fold(query));

    /// <summary>
    /// 把命中归并到团队列表条目：按内存里的大小写不敏感匹配复核一遍（LIKE 之外再兜一层，也用来定位片段），
    /// 目标条目已不在当前团队列表里的命中丢掉。一条消息一条结果，保持输入的顺序（消息时间从新到旧，
    /// 与 Android 一致；同一聊天有多条匹配就列多条）。
    /// 输入应已按时间从新到旧（存储查询的排序），这里最多取 <see cref="MaxResults"/> 条。
    /// </summary>
    public static IReadOnlyList<Hit> GroupHits(IReadOnlyList<CachedMessage> messages, string query, TeamHome.Team? team)
    {
        if (team is null || string.IsNullOrEmpty(query)) return [];
        var results = new List<Hit>();
        foreach (var message in messages.Take(MaxResults))
        {
            var at = message.Text.IndexOf(query, StringComparison.InvariantCultureIgnoreCase);
            if (at < 0) continue;
            var entry = ResolveEntry(message, team);
            if (entry is null) continue;
            results.Add(new Hit(entry.Kind, entry.Id, entry.Name, SnippetOf(message.Text, at, query.Length), message.Time));
        }
        return results;
    }

    private static TeamHome.Entry? ResolveEntry(CachedMessage message, TeamHome.Team team)
    {
        foreach (var section in team.Sections)
        {
            foreach (var entry in section.Entries)
            {
                switch (message.ChatKind)
                {
                    case BotKind:
                        if (entry.Kind == TeamHome.EntryKind.Bot && entry.Id == message.ChatRef) return entry;
                        break;
                    case RoomKind:
                        if (entry.Kind == TeamHome.EntryKind.Room && entry.Id == message.ChatRef) return entry;
                        break;
                    default:
                        // agent / session：按条目的 sessionId 或 parts 归并
                        if (entry.SessionId == message.ChatRef || entry.PartsList.Contains(message.ChatRef)) return entry;
                        break;
                }
            }
        }
        return null;
    }

    /// <summary>匹配处前后各带一点上下文的片段，超长用省略号截断。</summary>
    private static string SnippetOf(string text, int at, int length)
    {
        const int before = 12;
        const int after = 24;
        var start = Math.Max(0, at - before);
        var end = Math.Min(text.Length, at + length + after);
        return (start > 0 ? "…" : "") + text[start..end] + (end < text.Length ? "…" : "");
    }
}
