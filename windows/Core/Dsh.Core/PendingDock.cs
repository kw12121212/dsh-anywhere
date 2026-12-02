namespace Dsh.Core;

/// <summary>
/// 待处理停靠区（与 android/core PendingDock.kt / macOS PendingDock.swift 对齐）：
/// 汇集当前聊天全部待处理项并按优先级稳定排序（学习/审批 → 提问 → 密钥/连接器/邮件 → 交接 → 卡片），
/// 支持 DS-Bot 0.4.3 密钥 delivery=vault/ref/file 校验与保留空白/换行，并构造各作答端点 payload。
/// </summary>
public static class PendingDock
{
    public const int SecretMinValue = 4;
    public const int SecretMaxValue = 16384;

    public enum Kind
    {
        Learning = 0,
        Approval = 1,
        Question = 2,
        Secret = 3,
        Connector = 4,
        Mail = 5,
        Handoff = 6,
        View = 7
    }

    public static int RankOf(Kind kind) => kind switch
    {
        Kind.Learning or Kind.Approval => 0,
        Kind.Question => 1,
        Kind.Secret or Kind.Connector or Kind.Mail => 2,
        Kind.Handoff => 3,
        Kind.View => 4,
        _ => 9
    };

    public static string LabelOf(Kind kind) => kind switch
    {
        Kind.Learning => I18n.Tr("学习审批", "Learning"),
        Kind.Approval => I18n.Tr("审批", "Approval"),
        Kind.Question => I18n.Tr("提问", "Question"),
        Kind.Secret => I18n.Tr("密钥请求", "Key request"),
        Kind.Connector => I18n.Tr("连接器请求", "Connector"),
        Kind.Mail => I18n.Tr("邮件发送", "Mail"),
        Kind.Handoff => I18n.Tr("浏览器交接", "Browser handoff"),
        Kind.View => I18n.Tr("卡片", "Card"),
        _ => ""
    };

    public abstract record Payload
    {
        public sealed record Option(string Label, string? Description);

        public sealed record Question(
            string SessionId,
            string Id,
            string Prompt,
            string? Detail,
            IReadOnlyList<Option> Options,
            bool MultiSelect,
            bool AllowCustom) : Payload;

        public sealed record Approval(string Id, string Tool, string? Reason, string? TaskTitle) : Payload;

        /// <summary>
        /// DS-Bot 0.4.3 密钥请求：delivery 为 vault（默认）/ ref（一次性引用）/ file（临时文件）。
        /// ref 与 file 保留首尾空白与结尾换行；file 另按原长 <= 16384 校验。
        /// </summary>
        public sealed record Secret(string Id, string Name, string? Purpose, string? Kind, string Delivery = "vault") : Payload
        {
            public bool RawValue => Delivery is "ref" or "file";

            public string Submitted(string typed) => RawValue ? typed : typed.Trim();

            public string? Problem(string typed)
            {
                var trimmed = typed.Trim();
                if (trimmed.Length < SecretMinValue)
                {
                    return I18n.Tr($"密钥值至少需要 {SecretMinValue} 个字符", $"At least {SecretMinValue} characters required");
                }
                if (trimmed.Length > SecretMaxValue)
                {
                    return I18n.Tr($"密钥值不能超过 {SecretMaxValue} 个字符", $"At most {SecretMaxValue} characters allowed");
                }
                if (Delivery == "file" && typed.Length > SecretMaxValue)
                {
                    return I18n.Tr($"密钥值（含首尾空白）不能超过 {SecretMaxValue} 个字符", $"At most {SecretMaxValue} characters, including surrounding whitespace");
                }
                return null;
            }
        }

        public sealed record View(string SessionId, string Id, string? Title, DshJsonObject? Raw) : Payload;
        public sealed record Handoff(string BotId, string CallId, string? Note) : Payload;
        public sealed record Learning(string Id, string BotId, string Kind, string Action, string? Name, string? Path, string? Why, string? Content, string? PreviousContent) : Payload;
        public sealed record Connector(string Id, string? ConnectorId, string? Name, string? Reason) : Payload;
        public sealed record Mail(string Id, string? Subject, string? To, string? Preview) : Payload;
    }

    public sealed record Item(string Id, Kind Kind, string Title, Payload Data);

    public static IReadOnlyList<Item> Collect(
        DshJsonObject? state,
        IReadOnlySet<string> sessionIds,
        string? botId,
        string? roomId,
        IReadOnlySet<string>? answered = null)
    {
        if (state is null) return [];
        var output = new List<Item>();

        if (botId is not null && state.GetObject("learning")?.GetArray(botId) is { } learnings)
        {
            foreach (var l in learnings)
            {
                if (l.AsObject is not { } o) continue;
                var id = o.GetNonEmptyString("id");
                if (id is null) continue;
                var payload = new Payload.Learning(
                    id, botId, o.GetNonEmptyString("kind") ?? "skill", o.GetNonEmptyString("action") ?? "update",
                    o.GetNonEmptyString("name"), o.GetNonEmptyString("path"), o.GetNonEmptyString("why"),
                    o.GetString("content"), o.GetObject("previous")?.GetString("content"));
                output.Add(new Item(id, Kind.Learning, payload.Name ?? payload.Path ?? LabelOf(Kind.Learning), payload));
            }
        }

        if (state.GetObject("work")?.GetArray("approvals") is { } approvals)
        {
            foreach (var a in approvals)
            {
                if (a.AsObject is not { } o || o.GetBool("answerable") == false) continue;
                var aId = o.GetNonEmptyString("id") ?? o.GetNonEmptyString("callId");
                if (aId is null) continue;
                var match = roomId is not null
                    ? o.GetNonEmptyString("roomId") == roomId
                    : botId is not null && o.GetNonEmptyString("botId") == botId && o.GetNonEmptyString("roomId") is null;
                if (!match) continue;
                var tool = o.GetNonEmptyString("tool") ?? o.GetNonEmptyString("title") ?? LabelOf(Kind.Approval);
                var taskTitle = o.GetNonEmptyString("taskTitle");
                var title = taskTitle is not null ? $"{taskTitle} · {tool}" : tool;
                output.Add(new Item(aId, Kind.Approval, title, new Payload.Approval(aId, tool, o.GetNonEmptyString("reason") ?? o.GetNonEmptyString("why"), taskTitle)));
            }
        }

        if (state.GetObject("questions") is { } questions)
        {
            foreach (var (sid, qVal) in questions.Entries)
            {
                if (!sessionIds.Contains(sid) || qVal.AsObject is not { } o) continue;
                var qId = o.GetNonEmptyString("id") ?? o.GetNonEmptyString("callId") ?? sid;
                var prompt = o.GetNonEmptyString("question") ?? o.GetNonEmptyString("title") ?? LabelOf(Kind.Question);
                var opts = (o.GetArray("options") ?? [])
                    .Select(v => v.AsObject)
                    .Where(opt => opt is not null && opt.GetNonEmptyString("label") is not null)
                    .Select(opt => new Payload.Option(opt!.GetNonEmptyString("label")!, opt.GetNonEmptyString("description")))
                    .ToList();
                var payload = new Payload.Question(sid, qId, prompt, o.GetNonEmptyString("detail"), opts, o.GetBool("multiSelect") == true, o.GetBool("allowCustom") != false);
                output.Add(new Item(qId, Kind.Question, prompt, payload));
            }
        }

        if (botId is not null)
        {
            if (state.GetObject("secretRequests")?.GetArray(botId) is { } secrets)
            {
                foreach (var s in secrets)
                {
                    if (s.AsObject is not { } o || (o.GetNonBlankString("status") ?? "pending") != "pending") continue;
                    var sId = o.GetNonEmptyString("id") ?? o.GetNonEmptyString("callId");
                    var sName = o.GetNonEmptyString("name");
                    if (sId is null || sName is null) continue;
                    var delivery = o.GetNonEmptyString("delivery") ?? "vault";
                    output.Add(new Item(sId, Kind.Secret, sName, new Payload.Secret(sId, sName, o.GetNonEmptyString("purpose"), o.GetNonEmptyString("kind"), delivery)));
                }
            }

            if (state.GetObject("connectorRequests")?.GetArray(botId) is { } connectors)
            {
                foreach (var c in connectors)
                {
                    if (c.AsObject is not { } o || (o.GetNonBlankString("status") ?? "pending") != "pending") continue;
                    var cId = o.GetNonEmptyString("id");
                    if (cId is null) continue;
                    var name = o.GetNonEmptyString("name") ?? o.GetNonEmptyString("connectorId") ?? LabelOf(Kind.Connector);
                    output.Add(new Item(cId, Kind.Connector, name, new Payload.Connector(cId, o.GetNonEmptyString("connectorId"), name, o.GetNonEmptyString("reason"))));
                }
            }

            if (state.GetObject("mailRequests")?.GetArray(botId) is { } mails)
            {
                foreach (var m in mails)
                {
                    if (m.AsObject is not { } o || (o.GetNonBlankString("status") ?? "pending") != "pending") continue;
                    var mId = o.GetNonEmptyString("id");
                    if (mId is null) continue;
                    var subject = o.GetNonEmptyString("subject") ?? LabelOf(Kind.Mail);
                    output.Add(new Item(mId, Kind.Mail, subject, new Payload.Mail(mId, subject, o.GetNonEmptyString("to"), o.GetNonEmptyString("preview"))));
                }
            }

            if (state.GetObject("browserHolds")?.GetObject(botId) is { } hold &&
                hold.GetNonEmptyString("callId") is { } callId &&
                hold.GetString("state") == "waiting")
            {
                var hId = $"handoff:{botId}:{callId}";
                var note = hold.GetNonEmptyString("note") ?? LabelOf(Kind.Handoff);
                output.Add(new Item(hId, Kind.Handoff, note, new Payload.Handoff(botId, callId, note)));
            }
        }

        if (state.GetObject("views") is { } views)
        {
            foreach (var (sid, vVal) in views.Entries)
            {
                if (!sessionIds.Contains(sid) || vVal.AsObject is not { } o) continue;
                var vId = o.GetNonEmptyString("id") ?? sid;
                var title = o.GetNonEmptyString("title") ?? LabelOf(Kind.View);
                output.Add(new Item(vId, Kind.View, title, new Payload.View(sid, vId, title, o)));
            }
        }

        return output
            .Where(item => answered is null || !answered.Contains(item.Id))
            .OrderBy(item => RankOf(item.Kind))
            .ToList();
    }

    // ---- 作答请求体构造 ----

    public static string ApprovePayload(string id, bool approved) =>
        $"{{\"id\":{JsonString.Of(id)},\"approved\":{(approved ? "true" : "false")}}}";

    public static string AnswerPayload(string sessionId, string questionId, IReadOnlyList<string> selected, string? custom = null)
    {
        var selJson = "[" + string.Join(",", selected.Select(JsonString.Of)) + "]";
        var customPart = !string.IsNullOrEmpty(custom) ? $",\"custom\":{JsonString.Of(custom)}" : "";
        return $"{{\"sessionId\":{JsonString.Of(sessionId)},\"id\":{JsonString.Of(questionId)},\"answers\":[{{\"selected\":{selJson}{customPart}}}]}}";
    }

    public static string ViewReplyPayload(string sessionId, string viewId, string action, string valuesJson = "{}") =>
        $"{{\"sessionId\":{JsonString.Of(sessionId)},\"viewId\":{JsonString.Of(viewId)},\"action\":{JsonString.Of(action)},\"values\":{valuesJson}}}";

    public static string SecretSetPayload(string name, string value, string? requestId = null) =>
        requestId is not null
            ? $"{{\"name\":{JsonString.Of(name)},\"value\":{JsonString.Of(value)},\"requestId\":{JsonString.Of(requestId)}}}"
            : $"{{\"name\":{JsonString.Of(name)},\"value\":{JsonString.Of(value)}}}";

    public static string LearningAnswerPayload(string botId, string proposalId, bool approved) =>
        $"{{\"botId\":{JsonString.Of(botId)},\"id\":{JsonString.Of(proposalId)},\"approved\":{(approved ? "true" : "false")}}}";

    public static string ConnectorCancelPayload(string id) => $"{{\"id\":{JsonString.Of(id)}}}";

    public static string BrowserGiveBackPayload(string botId, string callId, string result) =>
        $"{{\"botId\":{JsonString.Of(botId)},\"callId\":{JsonString.Of(callId)},\"result\":{JsonString.Of(result)}}}";

    public static string MailSendAnswerPayload(string id, bool approved) =>
        $"{{\"id\":{JsonString.Of(id)},\"approved\":{(approved ? "true" : "false")}}}";
}
