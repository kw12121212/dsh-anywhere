namespace Dsh.Core;

/// <summary>
/// DS-Bot API 信封与结果解码（契约来自 tech/dsbot-api 与 android/core DsbotApi.kt / macOS DsbotApi.swift 对齐）：
/// POST /api/bot 请求体 {"endpoint":…,"payload":…}，响应 {"ok":true,"value":…} 或
/// {"ok":false,"error":{code,message,details}}。纯构造与纯解码，传输由调用方注入。
/// </summary>
public static class DsbotApi
{
    public enum Reason
    {
        BadInput,
        Refused,
        Stale,
        NotFound,
        ReadOnly,
        FeatureOff,
        ServerError,
        Network,
        AuthExpired,
        ForbiddenHost
    }

    public abstract record Result
    {
        /// <summary>ok:true 的 value 原始节点（由调用方按端点解码）。</summary>
        public sealed record Ok(DshJsonValue Value) : Result;

        /// <summary>ok:false 的 bot 前缀错误。</summary>
        public sealed record BotError(string Code, string Message) : Result;

        /// <summary>非 200 或非 JSON 等 HTTP/协议层失败。</summary>
        public sealed record Failure(int? Status, Reason Reason) : Result;
    }

    /// <summary>
    /// 构造请求信封 JSON（payloadJson 必须是合法 JSON 文本或空串表示 null）。
    /// </summary>
    public static string BuildRequest(string endpoint, string payloadJson = "{}") =>
        "{\"endpoint\":" + JsonString.Of(endpoint) + ",\"payload\":" + (payloadJson.Length == 0 ? "null" : payloadJson) + "}";

    /// <summary>
    /// 基准地址 + 子路径的统一拼接（tech/dsbot-api exact-path-construction）：
    /// 基准先去尾部斜杠再拼子路径，禁止手写字符串拼接。
    /// </summary>
    public static string Url(string baseUrl, string path) => baseUrl.TrimEnd('/') + path;

    /// <summary>
    /// 识别 dsh SPA 静态兜底路径构造缺陷（tech/dsbot-api exact-path-construction）：
    /// POST 命中未注册/双斜杠路径落到静态路由时返回 405 且 Allow 含 GET 与 HEAD。
    /// </summary>
    public static bool IsSpaFallback(int status, string? allowHeader)
    {
        if (status != 405 || string.IsNullOrWhiteSpace(allowHeader)) return false;
        var methods = allowHeader.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        var hasGet = methods.Any(m => string.Equals(m, "GET", StringComparison.OrdinalIgnoreCase));
        var hasHead = methods.Any(m => string.Equals(m, "HEAD", StringComparison.OrdinalIgnoreCase));
        return hasGet && hasHead;
    }

    /// <summary>
    /// 解码响应：200 且合法 JSON 走 ok/fail 信封；401 按会话失效、403 按 Host/Origin 拒绝、
    /// 405 + Allow: GET, HEAD 识别为 SPA 兜底路径缺陷（Reason.ServerError），其余归 HTTP 失败。
    /// </summary>
    public static Result ParseResponse(int status, string bodyText, string? allowHeader = null)
    {
        if (status == 401) return new Result.Failure(401, Reason.AuthExpired);
        if (status == 403) return new Result.Failure(403, Reason.ForbiddenHost);
        if (IsSpaFallback(status, allowHeader)) return new Result.Failure(405, Reason.ServerError);
        if (status != 200) return new Result.Failure(status, Reason.Network);

        var root = DshJson.Parse(bodyText);
        if (root?.AsObject is not { } obj) return new Result.Failure(200, Reason.ServerError);

        if (obj.GetBool("ok") == true)
        {
            return new Result.Ok(obj["value"] ?? DshJsonNull.Instance);
        }

        if (obj.GetObject("error") is { } err)
        {
            var code = err.GetString("code") ?? "bot/error";
            var message = err.GetString("message") ?? "";
            return new Result.BotError(code, message);
        }
        return new Result.Failure(200, Reason.ServerError);
    }

    /// <summary>
    /// bot 前缀错误码 → 用户可读原因（未登记的 bot 码归 Refused——dsh 上游语义即拒绝类）。
    /// </summary>
    public static Reason ReasonOf(string code) => code switch
    {
        "bot/invalid" => Reason.BadInput,
        "bot/stale" => Reason.Stale,
        "bot/not-found" => Reason.NotFound,
        "bot/read-only" => Reason.ReadOnly,
        "bot/browser-off" => Reason.FeatureOff,
        "bot/internal" => Reason.ServerError,
        _ => Reason.Refused
    };
}
