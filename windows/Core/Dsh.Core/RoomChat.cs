namespace Dsh.Core;

/// <summary>
/// 群聊解码、成员名册归属与 0.3.10 轮次事件渲染（与 RoomChat.kt / RoomChat.swift 对齐）。
/// </summary>
public static class RoomChat
{
    /// <summary>
    /// room-chat 的一页。<see cref="Tip"/> 是不带 cursor 的首屏应答带的增量游标（0.4.3 起，只在内存里流转）；
    /// <see cref="Incremental"/> 为 true 表示这是带 after: tip 请求命中的增量页（只有新条目，没有 cursor 与 announcement）。
    /// </summary>
    public sealed record RoomPage(
        string? RoomId,
        IReadOnlyList<DsbotModels.ChatItem> Items,
        IReadOnlyList<string> Running,
        IReadOnlyList<string> Speaking,
        DshJsonValue? Cursor,
        string? Announcement = null,
        DshJsonValue? Tip = null,
        bool Incremental = false);

    public sealed record Speaker(string? BotId, string? Name, string? Color);

    public static RoomPage DecodeRoomPage(DshJsonValue value)
    {
        var obj = value.AsObject;
        var items = new List<DsbotModels.ChatItem>();
        if (obj?.GetArray("items") is { } arr)
        {
            foreach (var item in arr)
            {
                var o = item.AsObject;
                items.Add(new DsbotModels.ChatItem(
                    Kind: o?.GetNonEmptyString("kind"),
                    Text: o?.GetNonEmptyString("text"),
                    Time: o?.GetLong("time"),
                    Seq: o?.GetLong("seq"),
                    Turn: o?.GetLong("turn"),
                    Raw: item));
            }
        }
        DshJsonValue? cursor = null;
        if (obj?.TryGetValue("cursor", out var cv) is true && cv is not DshJsonNull)
        {
            cursor = cv;
        }
        DshJsonValue? tip = null;
        if (obj?.TryGetValue("tip", out var tv) is true && tv is not DshJsonNull)
        {
            tip = tv;
        }
        return new RoomPage(
            RoomId: obj?.GetNonEmptyString("roomId"),
            Items: items,
            Running: RunningOf(obj),
            Speaking: IdsOf(obj?["speaking"]),
            Cursor: cursor,
            Announcement: obj?.GetNonEmptyString("announcement"),
            Tip: tip,
            Incremental: obj?.GetBool("incremental") == true);
    }

    /// <summary>
    /// 群聊的一页渲染成条目。<paramref name="includeFailureDetails"/> 为 true 时 failed 轮次事件带上
    /// HTTP 状态码与供应商请求 id（像素办公室）；经典界面不传，输出不变。
    /// </summary>
    public static IReadOnlyList<ChatRender.Item> RenderRoom(
        RoomPage page,
        IReadOnlyDictionary<string, Speaker>? roster = null,
        bool includeFailureDetails = false)
    {
        var output = new List<ChatRender.Item>();
        foreach (var raw in page.Items)
        {
            if (RoundEventLine(raw, roster, includeFailureDetails) is { } round)
            {
                output.Add(new ChatRender.Item.SystemLine(round));
                continue;
            }
            var item = ChatRender.RenderItem(raw);
            if (item is null)
            {
                output.AddRange(ChatRender.Extras(raw));
                continue;
            }
            if (item is ChatRender.Item.Message { Data: var msg } && !msg.FromUser &&
                SpeakerOf(raw, roster) is { Name: not null } sp)
            {
                output.Add(new ChatRender.Item.Message(msg.WithSpeaker(sp.Name, sp.Color)));
                output.AddRange(ChatRender.Extras(raw));
                continue;
            }
            output.Add(item);
            output.AddRange(ChatRender.Extras(raw));
        }
        return output;
    }

    public static Speaker? SpeakerOf(DsbotModels.ChatItem item, IReadOnlyDictionary<string, Speaker>? roster = null)
    {
        var obj = item.Raw?.AsObject;
        var botId = obj?.GetNonEmptyString("botId");
        if (botId is null) return null;
        Speaker? known = null;
        roster?.TryGetValue(botId, out known);
        return new Speaker(
            botId,
            known?.Name ?? obj!.GetNonEmptyString("name"),
            known?.Color ?? obj!.GetNonEmptyString("color"));
    }

    public static IReadOnlyDictionary<string, Speaker> Roster(DshJsonValue? state)
    {
        var map = new Dictionary<string, Speaker>(StringComparer.Ordinal);
        if (state?.AsObject?.GetArray("bots") is not { } bots) return map;
        foreach (var b in bots)
        {
            if (b.AsObject is not { } o) continue;
            var id = o.GetNonEmptyString("id");
            if (id is null) continue;
            map[id] = new Speaker(id, o.GetNonEmptyString("name"), o.GetNonEmptyString("color"));
        }
        return map;
    }

    // ---- 群端点请求构造 ----

    public static string RoomChatRequest(string roomId, string? cursorJson = null) =>
        cursorJson is not null
            ? $"{{\"roomId\":{JsonString.Of(roomId)},\"cursor\":{cursorJson}}}"
            : $"{{\"roomId\":{JsonString.Of(roomId)}}}";

    /// <summary>
    /// 增量刷新的请求：room-chat {roomId, after: tip}（不带 cursor；0.4.3 起）。tip 原样带回服务端，
    /// 服务端无变化或安全增量时回 incremental 页，有疑点时 fail-closed 退回整页。
    /// </summary>
    public static string RoomTipRequest(string roomId, DshJsonValue tip) =>
        $"{{\"roomId\":{JsonString.Of(roomId)},\"after\":{DshJson.Encode(tip)}}}";

    /// <summary>feed 的 room 事件载荷 {"roomId":"…"} 里的房间（已打开的群据此做一次增量刷新）；解析不了返回 null。</summary>
    public static string? RoomFeedTarget(string? dataJson) =>
        (dataJson is null ? null : DshJson.Parse(dataJson))?.AsObject?.GetNonEmptyString("roomId");

    public static string StopRoomWork(string roomId) => $"{{\"roomId\":{JsonString.Of(roomId)}}}";
    public static string RoomProgress(string roomId) => $"{{\"roomId\":{JsonString.Of(roomId)}}}";
    public static string GoalDraft(string roomId, string text) => $"{{\"roomId\":{JsonString.Of(roomId)},\"text\":{JsonString.Of(text)}}}";
    public static string GoalControl(string roomId, string action) => $"{{\"roomId\":{JsonString.Of(roomId)},\"action\":{JsonString.Of(action)}}}";

    private static readonly HashSet<string> RoundEvents =
    [
        "done", "stopped", "working", "approval", "failed", "missed", "lookup", "resumed", "cut"
    ];

    private static readonly Dictionary<string, (string Zh, string En)> Failures = new(StringComparer.Ordinal)
    {
        ["MISSING_CREDENTIAL"] = ("模型还没有 API Key", "The model has no API key"),
        ["INVALID_CREDENTIAL"] = ("API Key 格式不对", "The API key is not in the right format"),
        ["AUTH"] = ("API 密钥无效", "The API key was rejected"),
        ["CONTENT_POLICY"] = ("模型服务的内容审核拦截了这条内容", "The model service blocked the content"),
        ["QUOTA"] = ("账户额度已用尽", "The account is out of quota"),
        ["ACCOUNT_QUOTA"] = ("账户额度已用尽", "The account is out of quota"),
        ["ACCOUNT_SIGN_IN_REQUIRED"] = ("DeepSeek 账号需要登录", "The DeepSeek account needs a sign-in"),
        ["ACCOUNT_SIGNED_OUT"] = ("DeepSeek 账号已退出登录", "The DeepSeek account is signed out"),
        ["ACCOUNT_TOKEN_INVALID"] = ("DeepSeek 账号的登录失效了", "The DeepSeek account sign-in has expired"),
        ["RATE_LIMIT"] = ("模型请求太频繁", "Too many requests to the model"),
        ["CONTEXT_WINDOW_EXCEEDED"] = ("对话太长，超出模型上限", "The conversation is too long for the model"),
        ["INVALID_REQUEST"] = ("模型服务拒绝了请求", "The model service refused the request"),
        ["SERVER"] = ("模型服务出错", "The model service failed"),
        ["TIMEOUT"] = ("模型响应超时", "The model took too long to answer"),
        ["TRANSPORT"] = ("连不上模型服务", "Could not reach the model service"),
        ["MODEL_SWITCH_COMPACTION_FAILED"] = ("切换模型时无法压缩对话", "The conversation could not be compacted for the model switch"),
        ["SESSION"] = ("它的群聊会话打不开", "Its group conversation could not open"),
        ["SESSION_RESET"] = ("它的群聊会话打不开，下次会换一个新的", "Its group conversation could not open, so it starts a new one next time"),
    };

    /// <summary>
    /// 轮次事件的系统行文案。<paramref name="includeFailureDetails"/> 为 true 时 failed 的原因后面带上
    /// HTTP 状态码与供应商请求 id（0.4.7 透传的 status 与 requestId；像素办公室用）；不传时与改动前逐字相同。
    /// </summary>
    public static string? RoundEventLine(
        DsbotModels.ChatItem raw,
        IReadOnlyDictionary<string, Speaker>? roster = null,
        bool includeFailureDetails = false)
    {
        if (raw.Raw?.AsObject is not { } obj || raw.Kind != "event") return null;
        var ev = obj.GetNonEmptyString("event");
        if (ev is null || !RoundEvents.Contains(ev)) return null;

        string? rosterName = null;
        if (obj.GetNonEmptyString("botId") is { } bid && roster is not null && roster.TryGetValue(bid, out var sp))
        {
            rosterName = sp.Name;
        }
        var name = rosterName ?? obj.GetNonEmptyString("name") ?? I18n.Tr("某个 Bot", "a Bot");
        var text = obj.GetNonEmptyString("text");

        return ev switch
        {
            "working" => I18n.Tr($"{name} 开始做了", $"{name} started on it"),
            "approval" => I18n.Tr($"{name} 停下来等你批准", $"{name} paused for your approval"),
            "done" => I18n.Tr($"{name} 做完了", $"{name} finished its work"),
            "stopped" => I18n.Tr($"你停下了 {name} 的工作", $"You stopped {name}'s work"),
            "missed" => I18n.Tr($"{name} 没有及时回应", $"{name} didn't answer in time"),
            "lookup" => text is not null
                ? I18n.Tr($"{name} 在自己的对话里查找「{text}」", $"{name} looked up its own chat for “{text}”")
                : I18n.Tr($"{name} 查看了自己的对话", $"{name} looked up its own chat"),
            "resumed" => I18n.Tr($"{name} 的工作被重启打断，已经接着做", $"{name} was cut off by a restart and picked its work back up"),
            "cut" => I18n.Tr($"{name} 的工作又被重启打断，已停下", $"{name} was cut off by a restart again and stopped"),
            _ => FormatFailed(obj, name, text, includeFailureDetails)
        };
    }

    private static string FormatFailed(DshJsonObject obj, string name, string? text, bool includeFailureDetails)
    {
        var code = obj.GetNonEmptyString("code");
        string? label = null;
        if (code is not null && Failures.TryGetValue(code, out var pair))
        {
            label = I18n.Tr(pair.Zh, pair.En);
        }
        var reason = label ?? text ?? code ?? I18n.Tr("未知错误", "Unknown error");
        if (includeFailureDetails)
        {
            var detail = FailedEventDetail(obj);
            if (detail.Length > 0) reason += detail;
        }
        return I18n.Tr(
            $"{name} 停下了：{reason}。换个模型，或让它继续。",
            $"{name} stopped: {reason}. Switch its model or ask it to go on.");
    }

    /// <summary>
    /// failed 事件的详情后缀（与 Android 的 failedEventDetail 同形）：status（HTTP 码）→ 「 · HTTP &lt;n&gt;」、
    /// requestId（供应商请求 id）→ 「 · 请求 id &lt;id&gt;」；不是 failed 事件或两个字段都没有时返回空串。
    /// </summary>
    public static string FailedEventDetail(DshJsonObject obj)
    {
        if (obj.GetNonEmptyString("event") != "failed") return "";
        var parts = new List<string>();
        if (obj.GetLong("status") is { } status) parts.Add("HTTP " + status.ToString(System.Globalization.CultureInfo.InvariantCulture));
        if (obj.GetNonEmptyString("requestId") is { } requestId)
        {
            parts.Add(I18n.Tr($"请求 id {requestId}", $"request id {requestId}"));
        }
        return parts.Count == 0 ? "" : " · " + string.Join(" · ", parts);
    }

    private static IReadOnlyList<string> RunningOf(DshJsonObject? obj)
    {
        if (obj is null || !obj.TryGetValue("running", out var running)) return [];
        return running switch
        {
            DshJsonArray => IdsOf(running),
            DshJsonBool { Value: true } => IdsOf(obj["speaking"]),
            _ => []
        };
    }

    private static IReadOnlyList<string> IdsOf(DshJsonValue? value) => value switch
    {
        DshJsonArray arr => arr.Items.Select(v => v.AsString).Where(s => !string.IsNullOrEmpty(s)).Select(s => s!).ToList(),
        DshJsonString { Value: { Length: > 0 } s } => [s],
        _ => []
    };
}
