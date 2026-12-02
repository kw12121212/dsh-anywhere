using System.Text.RegularExpressions;

namespace Dsh.Core;

/// <summary>
/// 交互卡片模型（与 android/core Cards.kt、macOS Cards.swift 对齐）：Bot 输出不可信——
/// 解析带字段校验、嵌套深度与大小上限，超限或未知类型降级只读文本不崩溃。
/// 卡片条目来源：chat/room-chat 的 answer/closed kind（question 字段）与 state 的
/// questions/views/secretRequests 键；作答经 /api/bot 写端点。
/// </summary>
public static class Cards
{
    public abstract record Card
    {
        /// <summary>只读降级（未知类型/超限/畸形）：显示原始摘要文本，不可交互。</summary>
        public sealed record ReadOnly(string? Title, string Body) : Card;

        /// <summary>审批卡：同意/驳回。</summary>
        public sealed record Approval(string CallId, string? Title, string? Detail) : Card;

        /// <summary>提问卡：单选选项。</summary>
        public sealed record Question(string CallId, string? Title, IReadOnlyList<Question.Option> Options) : Card
        {
            public sealed record Option(string Label, string? Description);
        }

        /// <summary>视图卡（show_view）：文本/指标/表格/公式输入/进度/选择/确认。</summary>
        public sealed record View(string CallId, string? Title, IReadOnlyList<View.Section> Sections) : Card
        {
            public abstract record Section
            {
                public sealed record Text(string Value) : Section;
                public sealed record Metric(string Label, string Value) : Section;
                public sealed record Table(IReadOnlyList<string> Header, IReadOnlyList<IReadOnlyList<string>> Rows) : Section;
                public sealed record Formula(string Name, string? Placeholder) : Section;
                public sealed record Progress(string? Label, int Percent) : Section;
                public sealed record Choice(string Name, IReadOnlyList<string> Options) : Section;
                public sealed record Confirm(string Label) : Section;
            }
        }

        /// <summary>密钥请求卡：值密码形态，不回显不落日志。</summary>
        public sealed record SecretRequest(string CallId, string? Title, string? Hint) : Card;

        /// <summary>学习问答：单选。</summary>
        public sealed record Learning(string CallId, string? Title, IReadOnlyList<string> Options) : Card;

        /// <summary>浏览器交接卡：完成/跳过。</summary>
        public sealed record BrowserHandoff(string CallId, string? Title) : Card;

        /// <summary>沙箱 HTML 卡：App 在隔离 WebView2 显示。</summary>
        public sealed record SandboxHtml(string CallId, string? Title, string Html) : Card;
    }

    /// <summary>解析上限：嵌套深度与条目/字符规模（超限降级 ReadOnly）。</summary>
    public const int MaxDepth = 16;
    public const int MaxItems = 64;
    public const int MaxChars = 64_000;

    /// <summary>从 chat 条目 raw 解析卡片（answer/closed kind 的 question 字段；无 callId 降级只读）。</summary>
    public static Card? FromChatItem(DsbotModels.ChatItem raw)
    {
        if (raw.Raw?.AsObject is not { } obj) return null;
        if (raw.Kind is not ("answer" or "closed")) return null;

        // 0.3.10：kind=answer 且带 answers/handoff/views 的是用户已给出的回复记录，不是待答卡
        if (raw.Kind == "answer" && (obj.ContainsKey("answers") || obj.ContainsKey("handoff") || obj.ContainsKey("views")))
        {
            return AnsweredRecord(obj);
        }

        var nested = obj.GetObject("question")
            ?? FirstObject(obj.GetArray("questions"))
            ?? obj.GetObject("view")
            ?? obj.GetObject("secret");

        // closed（已答/已关闭）条目按只读呈现，不再出交互卡
        if (raw.Kind == "closed")
        {
            return nested is not null
                ? new Card.ReadOnly(nested.GetString("question") ?? nested.GetString("title"), I18n.Tr("已处理", "Handled"))
                : null;
        }

        if (nested is not null)
        {
            var card = Parse(nested);
            // 多问题条目：首卡之外标注余量
            var extra = (obj.GetArray("questions")?.Count ?? 1) - 1;
            if (extra > 0 && card is not null)
            {
                return new Card.ReadOnly(
                    I18n.Tr($"本条含 {extra + 1} 个待办问题", $"This entry has {extra + 1} pending questions"),
                    I18n.Tr("请在网页端逐个处理（原生端暂不支持多问题条目作答）", "Answer them one by one in the web app (multi-question entries are not supported here yet)"));
            }
            return card;
        }

        // 扁平卡：callId 与作答字段在条目顶层
        if (obj.ContainsKey("callId")) return Parse(obj);
        return null;
    }

    private static DshJsonObject? FirstObject(IReadOnlyList<DshJsonValue>? arr) =>
        arr?.FirstOrDefault(v => v.AsObject is not null)?.AsObject;

    /// <summary>
    /// 聊天流里的卡片一律只读：待处理项在停靠区按新参数作答，聊天条目中残留的可作答形态提交必然失败，
    /// 转成只读提示；只读与沙箱 HTML 原样保留。
    /// </summary>
    public static Card AsReadOnly(Card card) => card switch
    {
        Card.ReadOnly r => r,
        Card.SandboxHtml h => h,
        Card.Approval a => new Card.ReadOnly(a.Title ?? I18n.Tr("审批", "Approval"), ReadOnlyHint),
        Card.Question q => new Card.ReadOnly(q.Title ?? I18n.Tr("提问", "Question"), ReadOnlyHint),
        Card.View v => new Card.ReadOnly(v.Title ?? I18n.Tr("卡片", "Card"), ReadOnlyHint),
        Card.SecretRequest s => new Card.ReadOnly(s.Title ?? I18n.Tr("密钥请求", "Key request"), ReadOnlyHint),
        Card.Learning l => new Card.ReadOnly(l.Title ?? I18n.Tr("学习审批", "Learning approval"), ReadOnlyHint),
        Card.BrowserHandoff b => new Card.ReadOnly(b.Title ?? I18n.Tr("浏览器交接", "Browser handoff"), ReadOnlyHint),
        _ => card
    };

    public static string ReadOnlyHint => I18n.Tr("待处理项请在输入框上方的待处理区或网页端处理", "Handle pending items in the panel above the input box or in the web app");

    /// <summary>回复记录的只读摘要：问题文本与所选/自填的答案。</summary>
    private static Card.ReadOnly AnsweredRecord(DshJsonObject obj)
    {
        var questions = obj.GetArray("questions");
        var question = FirstObject(questions)?.GetString("question");
        if (question is not null && questions is { Count: > 1 })
        {
            question = I18n.Tr($"{question}（共 {questions.Count} 个问题）", $"{question} ({questions.Count} questions)");
        }
        var answer = FirstObject(obj.GetArray("answers"));
        var picked = new List<string>();
        if (answer?.GetArray("selected") is { } selected)
        {
            foreach (var s in selected)
            {
                if (s.AsString is { } v) picked.Add(v);
            }
        }
        if (answer?.GetString("custom") is { } custom) picked.Add(custom);

        var title = question is not null
            ? I18n.Tr($"已回答：{question}", $"Answered: {question}")
            : I18n.Tr("已回复", "Replied");
        var body = string.Join("、", picked);
        if (body.Length == 0) body = obj.GetString("text") ?? I18n.Tr("已处理", "Handled");
        return new Card.ReadOnly(title, body[..Math.Min(body.Length, MaxChars)]);
    }

    /// <summary>从 state 的待办键（questions/views/secretRequests 数组元素）解析。</summary>
    public static Card? FromStateEntry(DshJsonValue value) => value.AsObject is { } obj ? Parse(obj) : null;

    /// <summary>统一解析与校验：callId 必有（作答端点需要），否则降级只读。</summary>
    public static Card? Parse(DshJsonObject obj)
    {
        if (DshJson.Encode(obj).Length > MaxChars)
        {
            return new Card.ReadOnly(null, I18n.Tr("卡片内容过大，已折叠", "Card is too large and was collapsed"));
        }
        var callId = obj.GetString("callId") ?? obj.GetString("id");
        if (callId is null) return null;

        var rawKind = obj.GetString("kind") ?? obj.GetString("type");
        var innerType = obj.GetString("type"); // 扁平卡可同时带外层 kind 与真实卡类型 type
        string? kind;
        if (innerType is not null && innerType is not ("answer" or "closed" or "event"))
        {
            kind = innerType;
        }
        else if (rawKind is "answer" or "closed" or "event")
        {
            kind = obj.ContainsKey("options") || obj.ContainsKey("question") ? "question" : null;
        }
        else
        {
            kind = rawKind ?? (obj.ContainsKey("options") || obj.ContainsKey("question") ? "question" : null);
        }

        switch (kind)
        {
            case "approval":
                return new Card.Approval(callId, obj.GetString("title"), obj.GetString("detail") ?? obj.GetString("why"));
            case "question":
            case "ask_user":
                return ParseQuestion(callId, obj);
            case "view":
            case "show_view":
                return ParseView(callId, obj);
            case "secret":
            case "secret-request":
                return new Card.SecretRequest(callId, obj.GetString("title"), obj.GetString("hint"));
            case "learning":
                {
                    var options = NonEmptyStrList(obj, "options");
                    return options.Count == 0
                        ? new Card.ReadOnly(obj.GetString("title"), TruncateRaw(obj))
                        : new Card.Learning(callId, obj.GetString("title"), options.Take(MaxItems).ToList());
                }
            case "browser-handoff":
            case "browser":
                return new Card.BrowserHandoff(callId, obj.GetString("title"));
            case "html":
                {
                    var html = obj.GetString("html");
                    return html is null
                        ? new Card.ReadOnly(obj.GetString("title"), I18n.Tr("空 HTML 卡", "Empty HTML card"))
                        : new Card.SandboxHtml(callId, obj.GetString("title"), html);
                }
            default:
                return null; // 未知类型交由调用方降级
        }
    }

    private static Card ParseQuestion(string callId, DshJsonObject obj)
    {
        var title = obj.GetString("question") ?? obj.GetString("title");
        var options = new List<Card.Question.Option>();
        if (obj.GetArray("options") is { } arr)
        {
            foreach (var item in arr)
            {
                if (item.AsObject is { } o && o.GetString("label") is { } label)
                {
                    options.Add(new Card.Question.Option(label, o.GetString("description")));
                }
            }
        }
        if (options.Count == 0)
        {
            return new Card.ReadOnly(title, TruncateRaw(obj));
        }
        return new Card.Question(callId, title, options.Take(MaxItems).ToList());
    }

    private static Card ParseView(string callId, DshJsonObject obj)
    {
        var title = obj.GetString("title") ?? obj.GetString("question");
        var sections = new List<Card.View.Section>();
        var depth = 0;

        void Walk(DshJsonObject node)
        {
            depth++;
            if (depth > MaxDepth || sections.Count >= MaxItems)
            {
                depth--;
                return;
            }
            foreach (var (key, value) in node.Entries)
            {
                if (sections.Count >= MaxItems) break;
                switch (key)
                {
                    case "text":
                    case "note":
                        if (value.AsString is { } s) sections.Add(new Card.View.Section.Text(s));
                        break;
                    case "metrics":
                        if (value.AsObject is { } m)
                        {
                            foreach (var (mk, mv) in m.Entries)
                            {
                                if (mv.AsString is { } ms) sections.Add(new Card.View.Section.Metric(mk, ms));
                            }
                        }
                        break;
                    case "table":
                        if (value.AsObject is { } t)
                        {
                            var header = NonEmptyStrList(t, "header");
                            var rows = new List<IReadOnlyList<string>>();
                            if (t.GetArray("rows") is { } rowArr)
                            {
                                foreach (var rowVal in rowArr)
                                {
                                    if (rowVal.AsArray is { } cells)
                                    {
                                        rows.Add(cells.Select(c => c.AsString ?? "").ToList());
                                    }
                                }
                            }
                            if (header.Count > 0) sections.Add(new Card.View.Section.Table(header, rows.Take(MaxItems).ToList()));
                        }
                        break;
                    case "formula":
                    case "input":
                        if (value.AsObject is { } f && f.GetString("name") is { } name)
                        {
                            sections.Add(new Card.View.Section.Formula(name, f.GetString("placeholder")));
                        }
                        break;
                    case "progress":
                        if (value.AsObject is { } pr)
                        {
                            var rawPct = pr.GetInt("percent") ?? 0;
                            var clamped = Math.Clamp(rawPct, 0, 100);
                            sections.Add(new Card.View.Section.Progress(pr.GetString("label"), clamped));
                        }
                        break;
                    case "choice":
                        if (value.AsObject is { } c && c.GetString("name") is { } cName)
                        {
                            var opts = NonEmptyStrList(c, "options");
                            if (opts.Count > 0) sections.Add(new Card.View.Section.Choice(cName, opts.Take(MaxItems).ToList()));
                        }
                        break;
                    case "confirm":
                        if (value.AsString is { } conf) sections.Add(new Card.View.Section.Confirm(conf));
                        break;
                    case "sections":
                        if (value.AsArray is { } subArr)
                        {
                            foreach (var sub in subArr)
                            {
                                if (sub.AsObject is { } subObj) Walk(subObj);
                            }
                        }
                        break;
                }
            }
            depth--;
        }

        Walk(obj);
        if (sections.Count == 0)
        {
            return new Card.ReadOnly(title, TruncateRaw(obj));
        }
        return new Card.View(callId, title, sections);
    }

    private static string TruncateRaw(DshJsonObject obj)
    {
        var encoded = DshJson.Encode(obj);
        return encoded[..Math.Min(400, encoded.Length)];
    }

    // ---- 作答 payload 构造 ----

    public static string ApprovalAnswer(string callId, bool approved) =>
        "{\"callId\":" + JsonString.Of(callId) + ",\"approved\":" + (approved ? "true" : "false") + "}";

    public static string AnswerQuestion(string callId, int choice) =>
        "{\"callId\":" + JsonString.Of(callId) + ",\"choice\":" + choice + "}";

    public static string Dismiss(string callId) =>
        "{\"callId\":" + JsonString.Of(callId) + "}";

    public static string ViewReply(string callId, string valuesJson) =>
        "{\"callId\":" + JsonString.Of(callId) + ",\"values\":" + valuesJson + "}";

    public static string SecretSet(string callId, string value) =>
        "{\"callId\":" + JsonString.Of(callId) + ",\"value\":" + JsonString.Of(value) + "}";

    public static string LearningAnswer(string callId, int choice) =>
        "{\"callId\":" + JsonString.Of(callId) + ",\"choice\":" + choice + "}";

    public static string BrowserGiveBack(string callId, string result) =>
        "{\"callId\":" + JsonString.Of(callId) + ",\"result\":" + JsonString.Of(result) + "}";

    private static IReadOnlyList<string> NonEmptyStrList(DshJsonObject obj, string key)
    {
        var list = new List<string>();
        if (obj.GetArray(key) is { } arr)
        {
            foreach (var v in arr)
            {
                if (v.AsString is { } s && s.Length > 0) list.Add(s);
            }
        }
        return list;
    }
}
