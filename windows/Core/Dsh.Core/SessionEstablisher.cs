namespace Dsh.Core;

public abstract record SessionEstablishResult
{
    public sealed record Ok : SessionEstablishResult
    {
        public static readonly Ok Instance = new();
        private Ok() { }
    }

    public sealed record Rejected(int StatusCode) : SessionEstablishResult;
    public sealed record NetworkError(ProbeFailureReason Reason) : SessionEstablishResult;
}

/// <summary>
/// 原生建立 dsh 会话（与 NativeSession.establish / SessionEstablisher.swift 对齐）：
/// 只对带 token 地址发起一次请求（跟随最多 5 次同源重定向），按当次签发的 dsh-auth-* 判定成功并加密落盘。
/// </summary>
public sealed class SessionEstablisher(IHttpTransport transport, SessionCookieStore cookieStore, int maxRedirects = 5)
{
    private static readonly HashSet<int> RedirectStatusCodes = [301, 302, 303, 307, 308];

    public async Task<SessionEstablishResult> EstablishAsync(string tokenUrl, CancellationToken cancellationToken = default)
    {
        var trimmed = tokenUrl.Trim();
        var expectedOrigin = HarnessUrl.CanonicalOrigin(trimmed);
        var hostHeader = HarnessUrl.HostHeader(trimmed);
        if (expectedOrigin is null || hostHeader is null)
        {
            return new SessionEstablishResult.NetworkError(ProbeFailureReason.Other);
        }

        // 每次尝试独立收集新签发的 dsh-auth-* cookie，防止陈旧持久化 cookie 掩盖无效 token。
        var collected = new List<SessionCookie>();
        var currentUrl = trimmed;
        var redirects = 0;

        while (true)
        {
            var headers = new List<(string Name, string Value)> { ("Host", hostHeader) };
            if (collected.Count > 0)
            {
                headers.Add(("Cookie", SessionCookies.HeaderFor(collected)));
            }

            HttpResponseSpec response;
            try
            {
                response = await transport.SendAsync(new HttpRequestSpec("GET", currentUrl, headers), cancellationToken).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                return new SessionEstablishResult.NetworkError(ProbeFailure.Classify(ex));
            }

            foreach (var rawHeader in response.HeadersNamed("Set-Cookie"))
            {
                foreach (var single in SessionCookies.SplitSetCookieHeader(rawHeader))
                {
                    var parsed = SessionCookies.ParseSetCookie(single);
                    if (parsed is not null && SessionCookies.IsAuthCookie(parsed.Name) && parsed.Value.Length > 0)
                    {
                        collected.RemoveAll(c => c.Name == parsed.Name);
                        collected.Add(parsed);
                    }
                }
            }

            if (RedirectStatusCodes.Contains(response.StatusCode) &&
                redirects < maxRedirects &&
                response.Header("Location") is { Length: > 0 } location &&
                HttpLocation.Resolve(currentUrl, location) is { } nextUrl &&
                HarnessUrl.CanonicalOrigin(nextUrl) == expectedOrigin)
            {
                currentUrl = nextUrl;
                redirects++;
                continue;
            }

            if (collected.Count > 0)
            {
                try
                {
                    cookieStore.ReplaceCookies(collected, trimmed);
                }
                catch
                {
                    return new SessionEstablishResult.NetworkError(ProbeFailureReason.Other);
                }
                return SessionEstablishResult.Ok.Instance;
            }

            return new SessionEstablishResult.Rejected(response.StatusCode);
        }
    }
}
