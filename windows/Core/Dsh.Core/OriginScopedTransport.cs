namespace Dsh.Core;

public enum OriginScopeErrorKind
{
    InvalidUrl,
    CrossOriginBlocked
}

public sealed class OriginScopeException(OriginScopeErrorKind kind, string message) : Exception(message)
{
    public OriginScopeErrorKind Kind { get; } = kind;
}

public enum FeedStreamErrorKind
{
    AuthExpired,
    ForbiddenHost,
    HttpStatus,
    InvalidResponse
}

public sealed class FeedStreamException(FeedStreamErrorKind kind, int? statusCode = null, string? message = null)
    : Exception(message ?? kind.ToString())
{
    public FeedStreamErrorKind Kind { get; } = kind;
    public int? StatusCode { get; } = statusCode;
}

/// <summary>
/// 请求头安全策略（遵循 tech/dsbot-api auth-cookie-and-host）：限定同源、注入 Host/Cookie、剥离 Origin/Referer/Sec-Fetch-*。
/// </summary>
public static class OriginHeaderPolicy
{
    private static readonly HashSet<string> ForbiddenExact = new(StringComparer.OrdinalIgnoreCase)
    {
        "origin", "referer", "host", "cookie"
    };

    public static IReadOnlyList<(string Name, string Value)> Sanitize(
        string url,
        string allowedBaseUrl,
        string? cookieHeader,
        IReadOnlyList<(string Name, string Value)>? headers = null)
    {
        var targetOrigin = HarnessUrl.CanonicalOrigin(url);
        var allowedOrigin = HarnessUrl.CanonicalOrigin(allowedBaseUrl);
        var host = HarnessUrl.HostHeader(allowedBaseUrl);
        if (targetOrigin is null || allowedOrigin is null || host is null)
        {
            throw new OriginScopeException(OriginScopeErrorKind.InvalidUrl, "无效的目标或基准地址");
        }
        if (targetOrigin != allowedOrigin)
        {
            throw new OriginScopeException(OriginScopeErrorKind.CrossOriginBlocked, "禁止跨源请求");
        }

        var output = new List<(string Name, string Value)> { ("Host", host) };
        if (!string.IsNullOrEmpty(cookieHeader))
        {
            output.Add(("Cookie", cookieHeader));
        }
        if (headers is not null)
        {
            foreach (var (name, value) in headers)
            {
                var trimmed = name.Trim();
                if (ForbiddenExact.Contains(trimmed) || trimmed.StartsWith("sec-fetch-", StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }
                output.Add((name, value));
            }
        }
        return output;
    }
}

/// <summary>
/// 绑定到已保存 harness canonical origin 的 IHttpTransport 装饰器。
/// </summary>
public sealed class OriginScopedHttpTransport(string baseUrl, IHttpTransport inner, SessionCookieStore cookieStore) : IHttpTransport
{
    public Task<HttpResponseSpec> SendAsync(HttpRequestSpec request, CancellationToken cancellationToken = default)
    {
        var sanitized = OriginHeaderPolicy.Sanitize(
            request.Url,
            baseUrl,
            cookieStore.CookieHeader(baseUrl),
            request.Headers);
        return inner.SendAsync(request with { Headers = sanitized }, cancellationToken);
    }
}
