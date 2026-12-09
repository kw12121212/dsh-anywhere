namespace Dsh.Core;

/// <summary>
/// 纯数据 HTTP 请求/响应描述（不含网络 IO；由 windows/App 注入 HttpClient 实现）。
/// </summary>
public sealed record HttpRequestSpec(
    string Method,
    string Url,
    IReadOnlyList<(string Name, string Value)> Headers,
    byte[]? Body = null)
{
    public string? Header(string name)
    {
        foreach (var (n, v) in Headers)
        {
            if (string.Equals(n, name, StringComparison.OrdinalIgnoreCase)) return v;
        }
        return null;
    }
}

public sealed record HttpResponseSpec(
    int StatusCode,
    IReadOnlyList<(string Name, string Value)> Headers,
    byte[] Body)
{
    public string BodyText => System.Text.Encoding.UTF8.GetString(Body);

    public IReadOnlyList<string> HeadersNamed(string name)
    {
        var list = new List<string>();
        foreach (var (n, v) in Headers)
        {
            if (string.Equals(n, name, StringComparison.OrdinalIgnoreCase)) list.Add(v);
        }
        return list;
    }

    public string? Header(string name) => HeadersNamed(name).FirstOrDefault();
}

/// <summary>
/// HTTP 传输注入接口（windows/App 通过 HttpClient 实现并注入；Dsh.Core 不发网络 IO）。
/// </summary>
public interface IHttpTransport
{
    Task<HttpResponseSpec> SendAsync(HttpRequestSpec request, CancellationToken cancellationToken = default);
}

/// <summary>
/// SSE 事件流注入接口：打开长连接并逐块输出原始 UTF-8 文本。
/// </summary>
public interface ISseStream
{
    Task<IAsyncEnumerable<string>> OpenAsync(string url, IReadOnlyList<(string Name, string Value)> headers, CancellationToken cancellationToken = default);
}

/// <summary>
/// 抽象 WebSocket 文本会话接口（由 App 注入传输实现；Dsh.Core 不含 IO）。
/// </summary>
public interface IMuxTextSession : IDisposable
{
    void SendText(string text);
    string? ReceiveText();
}

/// <summary>
/// Dsh.Core 协议客户端聚合：URL 构造、请求信封与响应解码（纯逻辑，传输经 IHttpTransport 注入）。
/// </summary>
public static class DsbotTransportClient
{
    /// <summary>
    /// 构造发往 /api/bot 的请求（信封 JSON 体；需要应答原文的调用方自己发送，再交给 DsbotApi.ParseResponse）。
    /// </summary>
    public static HttpRequestSpec BuildBotRequest(
        string baseUrl,
        string endpoint,
        string payloadJson = "{}",
        IReadOnlyList<(string Name, string Value)>? extraHeaders = null)
    {
        var url = DsbotApi.Url(baseUrl, "/api/bot");
        var headers = new List<(string Name, string Value)>
        {
            ("Content-Type", "application/json")
        };
        if (extraHeaders is not null) headers.AddRange(extraHeaders);
        return new HttpRequestSpec("POST", url, headers, System.Text.Encoding.UTF8.GetBytes(DsbotApi.BuildRequest(endpoint, payloadJson)));
    }

    /// <summary>
    /// POST /api/bot 的统一入口：构造信封、发送并解码（DsbotApi.ParseResponse）。
    /// </summary>
    public static async Task<DsbotApi.Result> CallBotEndpointAsync(
        IHttpTransport transport,
        string baseUrl,
        string endpoint,
        string payloadJson = "{}",
        IReadOnlyList<(string Name, string Value)>? extraHeaders = null,
        CancellationToken cancellationToken = default)
    {
        var response = await transport.SendAsync(BuildBotRequest(baseUrl, endpoint, payloadJson, extraHeaders), cancellationToken).ConfigureAwait(false);
        return DsbotApi.ParseResponse(response.StatusCode, response.BodyText, response.Header("Allow"));
    }
}
