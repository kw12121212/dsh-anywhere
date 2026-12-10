namespace Dsh.Core;

/// <summary>
/// DS-Bot state/chat 响应的可降级解码模型（与 android/core DsbotModels.kt 对齐）：强类型字段只覆盖
/// 已测基准确认存在的部分，未知字段与类型不匹配字段保留在 Raw（原始 DshJsonValue 节点）里——
/// /api/bot 是无稳定承诺的内部接口，升级后新增或变形的字段必须能降级显示而不是抛错
/// （tech/dsbot-api 的 version-baseline-and-degrade）。
/// </summary>
public static partial class DsbotModels
{
    [System.Text.RegularExpressions.GeneratedRegex(@"^-?(?:0|[1-9][0-9]*)$")]
    private static partial System.Text.RegularExpressions.Regex StrictJsonIntRegex();
    /// <summary>state 全量视图。Revision 是同步的锚点；Raw 保留完整原始对象。</summary>
    public sealed record State(
        string Revision,
        string? LiveKey,
        IReadOnlyList<string> MainBotIds,
        IReadOnlyList<Bot> Bots,
        IReadOnlyList<Room> Rooms,
        DshJsonObject Raw);

    public sealed record Bot(
        string Id,
        string? SessionId,
        IReadOnlyList<string> Parts,
        bool Waiting,
        DshJsonObject Raw);

    public sealed record Room(
        string Id,
        string? SessionId,
        IReadOnlyList<string> Members,
        DshJsonObject Raw);

    /// <summary>state 增量应答：unchanged=true 时可能只有三键，也可能重发 live 字段集。</summary>
    public sealed record StateDelta(
        string? Revision,
        bool Unchanged,
        string? LiveKey,
        /// <summary>应答里是否带 live 字段集（activity/work 等）——带则需要合并到本地。</summary>
        bool HasLiveFields,
        DshJsonObject Raw);

    public sealed record ChatPage(string? SessionId, IReadOnlyList<ChatItem> Items, DshJsonValue? Cursor);

    public sealed record ChatItem(
        string? Kind,
        string? Text,
        long? Time,
        long? Seq,
        long? Turn,
        DshJsonValue? Raw);

    /// <summary>state 应答里的 modelsKey（模型目录签名；models 请求增量协商用）。</summary>
    public static string? ModelsKey(DshJsonObject? raw) => raw?.GetString("modelsKey");

    /// <summary>
    /// state 请求的参数：since（revision，数字原样）、live（live 键）、models（上次的 modelsKey）。
    /// 上游 channel.js 只在 since 命中且 models 未给或与当前目录签名相同时回 unchanged；服务商与 key
    /// 的写入只换模型目录、不推进团队 revision。没有任何参数时为 "{}"（全量取）。
    /// </summary>
    public static string StatePayload(string? since, string? live, string? models)
    {
        var parts = new List<string>();
        if (since is not null)
        {
            var isNumeric = StrictJsonIntRegex().IsMatch(since);
            parts.Add("\"since\":" + (isNumeric ? since : JsonString.Of(since)));
        }
        if (live is not null)
        {
            parts.Add("\"live\":" + JsonString.Of(live));
        }
        if (since is not null && models is not null)
        {
            parts.Add("\"models\":" + JsonString.Of(models));
        }
        return "{" + string.Join(",", parts) + "}";
    }

    public static State? DecodeState(DshJsonValue value)
    {
        if (value.AsObject is not { } obj) return null;
        // 全量要求 bots 键存在：增量应答也总带 revision，但不含 bots——判别依据是键形态而非 revision
        // （仅凭 revision 会把增量当空全量清空团队页）。
        if (!obj.ContainsKey("bots")) return null;
        var revision = obj.GetScalar("revision");
        if (revision is null) return null;

        var bots = new List<Bot>();
        if (obj.GetArray("bots") is { } botArr)
        {
            foreach (var b in botArr)
            {
                if (DecodeBot(b) is { } bot) bots.Add(bot);
            }
        }

        var rooms = new List<Room>();
        if (obj.GetArray("rooms") is { } roomArr)
        {
            foreach (var r in roomArr)
            {
                if (DecodeRoom(r) is { } room) rooms.Add(room);
            }
        }

        return new State(
            Revision: revision,
            LiveKey: obj.GetString("liveKey"),
            MainBotIds: obj.GetStringList("mainBotIds"),
            Bots: bots,
            Rooms: rooms,
            Raw: obj);
    }

    private static Bot? DecodeBot(DshJsonValue value)
    {
        if (value.AsObject is not { } obj) return null;
        var id = obj.GetString("id");
        if (id is null) return null;
        return new Bot(
            Id: id,
            SessionId: obj.GetString("sessionId"),
            Parts: obj.GetStringList("parts"),
            Waiting: obj.GetBool("waiting") ?? false,
            Raw: obj);
    }

    private static Room? DecodeRoom(DshJsonValue value)
    {
        if (value.AsObject is not { } obj) return null;
        var id = obj.GetString("id");
        if (id is null) return null;
        return new Room(
            Id: id,
            SessionId: obj.GetString("sessionId"),
            Members: obj.GetStringList("members"),
            Raw: obj);
    }

    /// <summary>state 增量应答解码：结构不完整时返回 null（调用方按全量刷新降级）。</summary>
    public static StateDelta? DecodeStateDelta(DshJsonValue value)
    {
        if (value.AsObject is not { } obj) return null;
        var unchanged = obj.GetBool("unchanged");
        if (unchanged is null) return null;
        var knownKeys = new HashSet<string>(StringComparer.Ordinal) { "revision", "unchanged", "liveKey" };
        var hasLiveFields = obj.Keys.Any(k => !knownKeys.Contains(k));
        return new StateDelta(
            Revision: obj.GetScalar("revision"),
            Unchanged: unchanged.Value,
            LiveKey: obj.GetString("liveKey"),
            HasLiveFields: hasLiveFields,
            Raw: obj);
    }

    /// <summary>
    /// feed 的 message 事件里，用户行所在的对象（windows-offline-send-queue）。DS-Bot 把消息放在事件数据的 item 里
    /// （与 Android 的解析一致）：发送箱的对账要靠用户行及时确认本地行（内存发送箱与离线队列），所以用户行从 item 里读；
    /// 机器人消息仍由 stream 定格，不在 item 里找，沿用事件数据本身。item 不是对象、或不是用户行时原样返回 <paramref name="frame"/>。
    /// </summary>
    public static DshJsonObject FeedMessageObject(DshJsonObject frame) =>
        frame["item"]?.AsObject is { } nested && nested.GetNonEmptyString("kind") == "user" ? nested : frame;

    public static ChatPage DecodeChatPage(DshJsonValue value)
    {
        var obj = value.AsObject;
        var items = new List<ChatItem>();
        if (obj?.GetArray("items") is { } arr)
        {
            foreach (var item in arr)
            {
                var o = item.AsObject;
                items.Add(new ChatItem(
                    Kind: o?.GetString("kind"),
                    Text: o?.GetString("text"),
                    Time: o?.GetLong("time"),
                    Seq: o?.GetLong("seq"),
                    Turn: o?.GetLong("turn"),
                    Raw: item));
            }
        }

        // chat/earlier 应答的下一页 cursor：保留原始值形态透传（0.3.x 实测为对象
        // {"part","beforeSeq"}；字符串/数字形态也放行），JSON null 与缺键同样视为到最早。
        DshJsonValue? cursor = null;
        if (obj?.TryGetValue("cursor", out var cursorVal) is true && cursorVal is not DshJsonNull)
        {
            cursor = cursorVal;
        }
        return new ChatPage(obj?.GetString("sessionId"), items, cursor);
    }

    /// <summary>
    /// 把增量应答的 live 字段集（HasLiveFields 时服务端重发的 work/questions/views 等）
    /// 合并进当前全量 state：条目结构不变、live 键整体覆盖；无 live 字段时原样返回。
    /// </summary>
    public static State MergeDelta(State state, StateDelta delta)
    {
        if (!delta.HasLiveFields) return state;
        var merged = new List<KeyValuePair<string, DshJsonValue>>(state.Raw.Entries);
        var replaced = new Dictionary<string, int>(StringComparer.Ordinal);
        for (var i = 0; i < merged.Count; i++) replaced[merged[i].Key] = i;
        foreach (var (k, v) in delta.Raw.Entries)
        {
            if (k is "revision" or "unchanged" or "liveKey") continue;
            if (replaced.TryGetValue(k, out var idx))
            {
                merged[idx] = new KeyValuePair<string, DshJsonValue>(k, v);
            }
            else
            {
                merged.Add(new KeyValuePair<string, DshJsonValue>(k, v));
            }
        }
        var mergedObj = new DshJsonObject(merged);
        return new State(
            Revision: delta.Revision ?? state.Revision,
            LiveKey: delta.LiveKey ?? state.LiveKey,
            MainBotIds: state.MainBotIds,
            Bots: state.Bots,
            Rooms: state.Rooms,
            Raw: mergedObj);
    }
}
