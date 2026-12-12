namespace Dsh.Core;

/// <summary>
/// 群聊解码、成员名册归属与 0.3.10 轮次事件渲染（与 RoomChat.kt / RoomChat.swift 对齐）。
/// </summary>
public static class RoomChat
{
    public sealed record RoomPage(
        string? RoomId,
        IReadOnlyList<DsbotModels.ChatItem> Items,
        IReadOnlyList<string> Running,
        IReadOnlyList<string> Speaking,
        DshJsonValue? Cursor,
        string? Announcement = null);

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
        return new RoomPage(
            RoomId: obj?.GetNonEmptyString("roomId"),
            Items: items,
            Running: RunningOf(obj),
            Speaking: IdsOf(obj?["speaking"]),
            Cursor: cursor,
            Announcement: obj?.GetNonEmptyString("announcement"));
    }

    public static IReadOnlyList<ChatRender.Item> RenderRoom(RoomPage page, IReadOnlyDictionary<string, Speaker>? roster = null)
    {
        var output = new List<ChatRender.Item>();
        foreach (var raw in page.Items)
        {
            if (RoundEventLine(raw, roster) is { } round)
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

    public static string? RoundEventLine(DsbotModels.ChatItem raw, IReadOnlyDictionary<string, Speaker>? roster = null)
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
            _ => FormatFailed(obj, name, text)
        };
    }

    private static string FormatFailed(DshJsonObject obj, string name, string? text)
    {
        var code = obj.GetNonEmptyString("code");
        string? label = null;
        if (code is not null && Failures.TryGetValue(code, out var pair))
        {
            label = I18n.Tr(pair.Zh, pair.En);
        }
        var reason = label ?? text ?? code ?? I18n.Tr("未知错误", "Unknown error");
        return I18n.Tr(
            $"{name} 停下了：{reason}。换个模型，或让它继续。",
            $"{name} stopped: {reason}. Switch its model or ask it to go on.");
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
