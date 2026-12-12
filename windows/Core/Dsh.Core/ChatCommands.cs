namespace Dsh.Core;

/// <summary>
/// 私聊命令栏的请求体与结果整理（specs/windows-app 的 windows-pixel-chat-core；tech/dsbot-api 的
/// chat-stats-exchange-and-goal-endpoints 与 chat-recovery-043）：运行统计以 run-stats {botId} 查询，Bot 间消息用
/// exchange {a} 与 exchange-text {id, a}，新建分段用 new-part {botId, sessionId?}。
/// 端点一律按登记形态调用，不照搬经典界面的请求体（经典实现发 sessionId、调用 0.4.7 上已不存在的 bot-open-part
/// 与 bot-new-part，见 tech/pixel-endpoints 的 unregistered-endpoints-divergences）。
/// </summary>
public static class ChatCommands
{
    /// <summary>「此远端版本不支持」：远端没有这个端点时的统一提示，不是错误。</summary>
    public static string UnsupportedText => I18n.Tr("此远端版本不支持", "Not supported by this remote version");

    /// <summary>读端点的应答归类：成功（ok 的 value 原始节点，由调用方按端点解码）、远端没有这个端点、其余失败。</summary>
    public abstract record ReadOutcome
    {
        public sealed record Ok(DshJsonValue Value) : ReadOutcome;

        public sealed record Unsupported : ReadOutcome
        {
            public static readonly Unsupported Instance = new();
            private Unsupported() { }
        }

        public sealed record Failed(DsbotApi.Result Result) : ReadOutcome;
    }

    /// <summary>读端点不在这个远端上：bot/not-found 且消息含 Unknown endpoint（旧远端的形态）。</summary>
    public static bool IsUnsupported(DsbotApi.Result result) =>
        result is DsbotApi.Result.BotError err && ChatSend.IsUnknownEndpoint(err.Code, err.Message);

    public static ReadOutcome Classify(DsbotApi.Result result) => result switch
    {
        DsbotApi.Result.Ok ok => new ReadOutcome.Ok(ok.Value),
        _ when IsUnsupported(result) => ReadOutcome.Unsupported.Instance,
        _ => new ReadOutcome.Failed(result),
    };

    // ---- 运行统计 ----

    /// <summary>run-stats 只带 botId：只发 sessionId 的请求不带 botId，服务端回 bot/not-found "Unknown Bot"。</summary>
    public static string RunStatsPayload(string botId) => $"{{\"botId\":{JsonString.Of(botId)}}}";

    /// <summary>运行统计的人话文本；宿主没有统计（应答为 null 或没有可显示的键）时说明暂无。</summary>
    public static string RunStatsText(DshJsonValue value)
    {
        var text = BotStatsText.RunStats(value);
        return text.Length > 0 ? text : I18n.Tr("暂无运行统计数据。", "No run statistics yet.");
    }

    // ---- Bot 间消息 ----

    public sealed record ExchangeRecord(string? Id, string Text, bool Truncated);

    /// <summary>exchange {a}：Bot <paramref name="botId"/> 与其他 Bot 之间的记录（缺省为团队范围）。</summary>
    public static string ExchangePayload(string botId) => $"{{\"a\":{JsonString.Of(botId)}}}";

    /// <summary>exchange-text {id, a}：一条记录的全文（记录已不在时回 bot/stale）。</summary>
    public static string ExchangeTextPayload(string id, string botId) =>
        $"{{\"id\":{JsonString.Of(id)},\"a\":{JsonString.Of(botId)}}}";

    /// <summary>一条 Bot 间记录里能当正文或标识的键（登记为源码核对：非空条目的字段本机无样本，按容错解码）。</summary>
    private static readonly string[] RecordTextKeys = ["text", "content", "summary", "title", "question", "answer", "name"];
    private static readonly string[] RecordIdKeys = ["id", "exchangeId", "messageId"];

    /// <summary>
    /// exchange 应答整理成记录列表。不是数组或读不出正文时给出通用占位，不回显原始 JSON；
    /// 长文被服务端截断（带 length）时标记出来，界面据此提供「查看全文」。
    /// </summary>
    public static IReadOnlyList<ExchangeRecord> ExchangeRecords(DshJsonValue value)
    {
        if (value.AsArray is not { } arr) return [];
        var records = new List<ExchangeRecord>(arr.Count);
        foreach (var item in arr)
        {
            var obj = item.AsObject;
            var text = obj is null ? null : RecordTextKeys.Select(obj.GetNonBlankString).FirstOrDefault(t => t is not null);
            string? id = null;
            if (obj is not null)
            {
                foreach (var key in RecordIdKeys)
                {
                    if (obj.GetNonEmptyString(key) is { } found)
                    {
                        id = found;
                        break;
                    }
                }
            }
            var truncated = obj?.GetLong("length") is { } length && text is not null && length > text.Length;
            records.Add(new ExchangeRecord(
                id,
                text ?? I18n.Tr("（无法显示的记录）", "(a record that cannot be displayed)"),
                truncated));
        }
        return records;
    }

    /// <summary>exchange-text 应答里的全文：字符串直接返回，对象取正文键；读不出时返回 null。</summary>
    public static string? ExchangeFullText(DshJsonValue value) => value switch
    {
        DshJsonString { Value: { Length: > 0 } text } => text,
        DshJsonObject obj => RecordTextKeys.Select(obj.GetNonBlankString).FirstOrDefault(t => t is not null),
        _ => null,
    };

    // ---- 新建分段 ----

    /// <summary>new-part {botId, sessionId?}：sessionId 可省略（省略时取 Bot 当前的分段）。</summary>
    public static string NewPartPayload(string botId, string? sessionId = null) =>
        sessionId is null
            ? $"{{\"botId\":{JsonString.Of(botId)}}}"
            : $"{{\"botId\":{JsonString.Of(botId)},\"sessionId\":{JsonString.Of(sessionId)}}}";

    /// <summary>new-part 应答 value 里的 {sessionId}；形态不对时返回 null。</summary>
    public static string? NewPartSessionId(DshJsonValue value) =>
        value.AsObject?.GetNonEmptyString("sessionId");

    /// <summary>
    /// 新建分段的结果。服务端只在当前分段记录了上下文溢出、Agent 空闲且团队非只读时允许；
    /// 其余情况回 bot/refused，四种原因各自对应一种结果。
    /// </summary>
    public abstract record NewPartOutcome
    {
        /// <summary>开好了干净的新分段，<see cref="SessionId"/> 是新分段的会话。</summary>
        public sealed record Started(string SessionId) : NewPartOutcome;

        /// <summary>当前分段没有溢出：This conversation does not need an overflow recovery switch。</summary>
        public sealed record NoOverflow : NewPartOutcome
        {
            public static readonly NoOverflow Instance = new();
            private NoOverflow() { }
        }

        /// <summary>Bot 不存在：Unknown Bot。</summary>
        public sealed record UnknownBot : NewPartOutcome
        {
            public static readonly UnknownBot Instance = new();
            private UnknownBot() { }
        }

        /// <summary>还有一轮在进行：Wait for the current turn to finish before starting a new part。</summary>
        public sealed record Busy : NewPartOutcome
        {
            public static readonly Busy Instance = new();
            private Busy() { }
        }

        /// <summary>团队是只读的：DS Bot is read-only in this window。</summary>
        public sealed record ReadOnly : NewPartOutcome
        {
            public static readonly ReadOnly Instance = new();
            private ReadOnly() { }
        }

        /// <summary>远端没有 new-part（0.4.3 之前，或该版本仍只有旧的 bot-new-part）。</summary>
        public sealed record UnsupportedRemote : NewPartOutcome
        {
            public static readonly UnsupportedRemote Instance = new();
            private UnsupportedRemote() { }
        }

        /// <summary>其余失败：<see cref="Code"/> 为 network 或服务器的错误码（不回显原文）。</summary>
        public sealed record Failed(string Code) : NewPartOutcome;
    }

    public static NewPartOutcome ClassifyNewPart(DsbotApi.Result result) => result switch
    {
        DsbotApi.Result.Ok ok when NewPartSessionId(ok.Value) is { } sessionId => new NewPartOutcome.Started(sessionId),
        DsbotApi.Result.Ok => new NewPartOutcome.Failed("bot/internal"),
        DsbotApi.Result.Failure failure => new NewPartOutcome.Failed(
            failure.Status is null or >= 500 ? "network" : $"http/{failure.Status}"),
        DsbotApi.Result.BotError err when ChatSend.IsUnknownEndpoint(err.Code, err.Message) => NewPartOutcome.UnsupportedRemote.Instance,
        DsbotApi.Result.BotError { Message: var unknownBot } when IsUnknownBot(unknownBot) => NewPartOutcome.UnknownBot.Instance,
        DsbotApi.Result.BotError { Code: "bot/read-only" } => NewPartOutcome.ReadOnly.Instance,
        DsbotApi.Result.BotError { Message: var readOnly } when readOnly.Contains("read-only", StringComparison.OrdinalIgnoreCase)
            => NewPartOutcome.ReadOnly.Instance,
        DsbotApi.Result.BotError { Message: var noOverflow } when Mentions(noOverflow, "does not need an overflow recovery switch", "does not need a recovery switch")
            => NewPartOutcome.NoOverflow.Instance,
        DsbotApi.Result.BotError { Message: var busy } when Mentions(busy, "Wait for the current turn to finish", "already moving to a new part")
            => NewPartOutcome.Busy.Instance,
        DsbotApi.Result.BotError err => new NewPartOutcome.Failed(err.Code),
        _ => new NewPartOutcome.Failed("bot/error"),
    };

    private static bool Mentions(string message, params string[] needles) =>
        needles.Any(needle => message.Contains(needle, StringComparison.OrdinalIgnoreCase));

    /// <summary>new-part 的四种拒绝都按 bot/refused 抛出（含未知 Bot），所以只认消息不认错误码。</summary>
    private static bool IsUnknownBot(string? message) =>
        message?.Contains("Unknown Bot", StringComparison.OrdinalIgnoreCase) == true;

    /// <summary>新建分段结果的可读文案（与 Android 的 newPartErrorMessage 同义；不回显服务器原文）。</summary>
    public static string NewPartText(NewPartOutcome outcome) => outcome switch
    {
        NewPartOutcome.Started => I18n.Tr("已新建分段。", "Started a new part."),
        NewPartOutcome.NoOverflow => I18n.Tr(
            "当前对话没有超出上下文上限，不需要新建分段",
            "This conversation doesn't need a new part: it hasn't exceeded its context limit"),
        NewPartOutcome.UnknownBot => I18n.Tr("找不到这个 Bot，它可能已被删除", "Bot not found. It may have been deleted"),
        NewPartOutcome.Busy => I18n.Tr("等当前这一轮结束后再新建分段", "Wait for the current turn to finish before starting a new part"),
        NewPartOutcome.ReadOnly => I18n.Tr("远端当前只读，不能新建分段", "The remote is read-only, so a new part can't be started"),
        NewPartOutcome.UnsupportedRemote => UnsupportedText,
        NewPartOutcome.Failed { Code: "network" } => I18n.Tr("新建分段失败（网络）", "Could not start a new part (network)"),
        _ => I18n.Tr("新建分段失败，请稍后重试", "Could not start a new part. Try again later"),
    };

    /// <summary>读端点失败时的可读文案：网络失败与服务器拒绝分开说，不带状态码以外的细节。</summary>
    public static string ReadFailureText(ReadOutcome.Failed failed) => failed.Result switch
    {
        DsbotApi.Result.Failure { Status: null or >= 500 } => I18n.Tr("读取失败（网络）", "Could not load (network)"),
        DsbotApi.Result.BotError { Code: "bot/read-only" } => I18n.Tr("远端当前只读", "The remote is read-only"),
        DsbotApi.Result.BotError { Code: var code } => I18n.Tr($"远端没有返回数据（{code}）", $"The remote returned no data ({code})"),
        _ => I18n.Tr("读取失败，请稍后重试", "Could not load. Try again later"),
    };
}
