namespace Dsh.Core;

/// <summary>
/// 聊天文字的发送结果与 requestId 的沿用（specs/windows-app 的 windows-pixel-chat-core；tech/dsbot-api 的
/// 0.4.7 发送幂等与 chat-recovery-043；tech/pixel-endpoints 的 scene-write-endpoints）。只做载荷构造与结果归类，
/// 传输在会话控制器。发送从不自动重发：手动重试只发一次，并复用同一次发送的 requestId。
/// </summary>
public static class ChatSend
{
    /// <summary>0.4.7 落盘未确认的应答：bot/unavailable，details.requestId 带着重试要用的 id。</summary>
    public const string UnconfirmedCode = "bot/unavailable";

    /// <summary>一次发送的结果类别（私聊经 send，群文字经 session/prompt）。</summary>
    public abstract record Outcome
    {
        /// <summary>服务器已受理：本地行转「已发送，等待确认」，等服务端消息出现后由对账移除。</summary>
        public sealed record Accepted : Outcome
        {
            public static readonly Accepted Instance = new();
            private Accepted() { }
        }

        /// <summary>服务器没能确认这条消息已经落盘，并给了重试要用的 requestId：重试必须用同一个 id（重放去重，不会重复投递）。</summary>
        public sealed record Unconfirmed(string RequestId) : Outcome;

        /// <summary>服务器拒绝：代码与消息只用于挑一句可读原因，界面不直接显示原文。</summary>
        public sealed record Refused(string Code, string Message) : Outcome;

        /// <summary>请求没有拿到应答（主机不可达、超时、传输失败、服务器出错）。</summary>
        public sealed record NetworkFailure : Outcome
        {
            public static readonly NetworkFailure Instance = new();
            private NetworkFailure() { }
        }

        /// <summary>远端没有这个端点（例如 DS-Bot 0.4.3 及更早版本）：不是失败，入口显示「此远端版本不支持」。</summary>
        public sealed record Unsupported : Outcome
        {
            public static readonly Unsupported Instance = new();
            private Unsupported() { }
        }
    }

    /// <summary>生成一条本地消息的去重 requestId（UUID；手动重试原样复用，与 Android 的 newRequestId 对齐）。</summary>
    public static string NewRequestId() => Guid.NewGuid().ToString();

    /// <summary>私聊文字：send {sessionId, text, requestId}。</summary>
    public static string SendPayload(string sessionId, string text, string requestId) =>
        $"{{\"sessionId\":{JsonString.Of(sessionId)},\"text\":{JsonString.Of(text)},\"requestId\":{JsonString.Of(requestId)}}}";

    /// <summary>服务器是否在要求以同一个 requestId 重试：code 是 bot/unavailable 且 details.requestId 非空
    /// （0.4.7 落盘确认失败的形态，与 Android 的 unconfirmedRequestId 对齐）。
    /// </summary>
    public static string? UnconfirmedRequestId(string? code, DshJsonObject? error)
    {
        if (code != UnconfirmedCode || error?.GetObject("details") is not { } details) return null;
        return details.GetString("requestId") is { Length: > 0 } id ? id : null;
    }

    /// <summary>从 ok:false 的应答原文里取出 error 对象（code、message、details）；解析不了或不是失败信封时为 null。</summary>
    public static DshJsonObject? ErrorObjectOf(string? rawBody) =>
        rawBody is null ? null : DshJson.Parse(rawBody)?.AsObject?.GetObject("error");

    /// <summary>端点在这个远端上不存在：bot/not-found 且消息含 Unknown endpoint（旧远端的形态）。</summary>
    public static bool IsUnknownEndpoint(string? code, string? message) =>
        code == "bot/not-found" && message?.Contains("Unknown endpoint", StringComparison.OrdinalIgnoreCase) == true;

    /// <summary>一次发送结束后本地行的状态。</summary>
    public static Outbox.EntryState StateAfter(Outcome outcome) =>
        outcome is Outcome.Accepted ? Outbox.EntryState.Sent : Outbox.EntryState.Failed;

    /// <summary>
    /// 下一次重试要用的 requestId：上一次服务器给了另一个 id（落盘未确认）就用它，否则沿用这条本地行原来的 id。
    /// 传不进原来那个 id 时新生成一个（例如从离线队列取出的行原本没有 id）。
    /// </summary>
    public static string RequestIdForRetry(string? currentRequestId, Outcome? lastOutcome) =>
        lastOutcome is Outcome.Unconfirmed { RequestId: { Length: > 0 } given } ? given
        : currentRequestId is { Length: > 0 } kept ? kept
        : NewRequestId();

    /// <summary>只有未发送的本地行可以重试：发送中重复点按无效，已发送等待确认的行不重发。</summary>
    public static bool CanRetry(Outbox.EntryState state) => state == Outbox.EntryState.Failed;

    /// <summary>私聊 send 的应答归类；<paramref name="error"/> 是应答原文里的 error 对象（取 details 用）。</summary>
    public static Outcome Classify(DsbotApi.Result result, DshJsonObject? error) => result switch
    {
        DsbotApi.Result.Ok => Outcome.Accepted.Instance,
        DsbotApi.Result.BotError err when UnconfirmedRequestId(err.Code, error) is { } retryId => new Outcome.Unconfirmed(retryId),
        DsbotApi.Result.BotError err when IsUnknownEndpoint(err.Code, err.Message) => Outcome.Unsupported.Instance,
        DsbotApi.Result.BotError err => new Outcome.Refused(err.Code, err.Message),
        DsbotApi.Result.Failure { Status: null or >= 500 } => Outcome.NetworkFailure.Instance,
        // 401 / 403 等 4xx：服务器收到了请求但没有受理（会话失效、Host 未受信任），按拒绝处理并带上状态码
        DsbotApi.Result.Failure { Status: { } status } failure => new Outcome.Refused($"http/{status}", failure.Reason.ToString()),
        _ => Outcome.NetworkFailure.Instance,
    };

    /// <summary>
    /// 发送失败的原因文案。只按错误码与已登记的消息挑一句，不回显服务器原文（原文可能带回请求内容）；
    /// 不支持的端点单独给出「此远端版本不支持」。
    /// </summary>
    public static string FailureText(Outcome outcome) => outcome switch
    {
        Outcome.Unsupported => I18n.Tr("此远端版本不支持", "Not supported by this remote version"),
        Outcome.Unconfirmed => I18n.Tr(
            "消息尚未确认保存，可重试同一请求，不会重复发送",
            "The message could not be confirmed saved; retry the same request. It will not be sent twice"),
        Outcome.NetworkFailure => I18n.Tr("网络失败", "Network failure"),
        Outcome.Refused { Code: var code } when code == "bot/read-only" => I18n.Tr("远端当前只读", "The remote is read-only"),
        Outcome.Refused { Code: var code } when code == "bot/stale" => I18n.Tr("会话已经变化，请重新打开这个聊天", "The conversation changed. Reopen this chat"),
        Outcome.Refused { Code: var code } when code == "bot/invalid" => I18n.Tr("消息被判定为无效", "The message was rejected as invalid"),
        Outcome.Refused { Code: var code } when code == "bot/unavailable" => I18n.Tr("这个功能在远端不可用", "This feature is unavailable on the remote"),
        Outcome.Refused { Code: var code } when code.StartsWith("http/401") => I18n.Tr("会话已失效", "The session has expired"),
        Outcome.Refused { Code: var code } when code.StartsWith("http/403") => I18n.Tr("连接被远端拒绝", "The remote refused the connection"),
        Outcome.Refused { Code: var code } when code == "bot/internal" => I18n.Tr("服务器出错，请稍后重试", "The server had an error. Try again later"),
        _ => I18n.Tr("远端拒绝了这条消息", "The remote refused this message"),
    };

    /// <summary>
    /// session/prompt（dsh unary RPC）应答的归类：server-response 信封解析出来的结果，加上 HTTP 状态
    /// （没有信封可解析时据此区分「端点不存在」与「网络失败」）。
    /// </summary>
    public static Outcome ClassifyPrompt(DshMux.Result? result, int? status) => result switch
    {
        DshMux.Result.Ok => Outcome.Accepted.Instance,
        DshMux.Result.Err err when IsUnknownPromptMethod(err) => Outcome.Unsupported.Instance,
        DshMux.Result.Err err when err.Code == "gateway/closed" => Outcome.NetworkFailure.Instance,
        DshMux.Result.Err err => new Outcome.Refused(err.Code, err.Message),
        _ when status is 404 or 405 => Outcome.Unsupported.Instance,
        _ => Outcome.NetworkFailure.Instance,
    };

    /// <summary>
    /// HTTP 网关不认识这个 unary 方法。登记里没有这种应答的错误码，按常见形态认：码里带 unknown / not-found /
    /// method-not-found，或消息写明 unknown method / unknown endpoint。
    /// </summary>
    public static bool IsUnknownPromptMethod(DshMux.Result.Err err)
    {
        var code = err.Code.ToLowerInvariant();
        if (code.Contains("unknown") || code.Contains("not-found") || code.Contains("method-not-found")) return true;
        var message = err.Message.ToLowerInvariant();
        return message.Contains("unknown method") || message.Contains("unknown endpoint")
            || message.Contains("method not found") || message.Contains("not registered");
    }
}

/// <summary>
/// dsh unary RPC 的 HTTP 封装（tech/dsbot-api 的 attachment-path：带附件消息的提交与附件字节读取经
/// POST /api/&lt;channel&gt;/&lt;method&gt; 的 client-request 信封，应答是 server-response 信封）。
/// 像素办公室的群文字经 session/prompt 提交（design 的 room-text-over-session-prompt）。
/// </summary>
public static class DshUnary
{
    public const string PromptMethod = "session/prompt";

    public static string Url(string baseUrl, string method) => DsbotApi.Url(baseUrl, "/api/" + method);

    /// <summary>POST /api/&lt;method&gt;，请求体是 client-request 信封 {type, rpcId, method, payload:{args:{request}}}。</summary>
    public static HttpRequestSpec BuildRequest(string baseUrl, string method, string requestJson, string? rpcId = null) =>
        new(
            "POST",
            Url(baseUrl, method),
            [("Content-Type", "application/json")],
            System.Text.Encoding.UTF8.GetBytes(AttachmentMessages.ClientRequest(rpcId ?? Guid.NewGuid().ToString(), method, requestJson)));

    /// <summary>
    /// 应答归类为 dsh 结果：正文是 server-response 信封时按信封（与 Android 的 muxCall 一致，不看 HTTP 状态）；
    /// 解析不了时返回 null，由调用方结合状态码归类。
    /// </summary>
    public static DshMux.Result? ParseResponse(string bodyText) => AttachmentMessages.ParseServerResponse(bodyText);
}
