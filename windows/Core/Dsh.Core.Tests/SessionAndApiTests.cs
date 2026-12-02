using System.Net.Sockets;
using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class SessionAndApiTests
{
    [Fact]
    public void SessionExpiredDetection_MatchesFixedMarkerAndShared401Fixture()
    {
        var fixture401 = TestFixtures.DsbotText("error-401-body.txt");
        Assert.True(SessionAuth.IsSessionExpired(401, "text/plain; charset=utf-8", fixture401));
        Assert.True(SessionAuth.IsSessionExpired(
            401, "text/plain; charset=utf-8",
            "dsh web authentication required; reopen the URL printed by dsh web.\n"));
        Assert.False(SessionAuth.IsSessionExpired(401, "text/plain", "other body"));
        Assert.False(SessionAuth.IsSessionExpired(401, "text/html", SessionAuth.ExpiredMarker));
        Assert.False(SessionAuth.IsSessionExpired(200, "text/plain", SessionAuth.ExpiredMarker));
        Assert.False(SessionAuth.IsSessionExpired(401, "application/json", null));
    }

    [Fact]
    public void TokenHistoryCheck_IgnoresCurrentEntry()
    {
        var urls = new[]
        {
            "https://a.example.test/?token=x",
            "https://b.example.test/",
            "https://c.example.test/"
        };
        Assert.True(SessionAuth.HasTokenInHistory(urls, 1));
        Assert.True(SessionAuth.HasTokenInHistory(urls, 2));
        // 当前条目自身的 token 不计
        Assert.False(SessionAuth.HasTokenInHistory(urls, 0));
    }

    [Fact]
    public void SplitSetCookieHeader_KeepsExpiresComma_SplitsMultiple()
    {
        var combined = "dsh-auth-a=v1; Path=/; SameSite=Strict; Expires=Wed, 21 Oct 2026 07:28:00 GMT, dsh-auth-b=v2; Path=/; HttpOnly";
        var parts = SessionCookies.SplitSetCookieHeader(combined);
        Assert.Equal(2, parts.Count);
        Assert.StartsWith("dsh-auth-a=v1", parts[0]);
        Assert.Contains("Expires=Wed, 21 Oct 2026 07:28:00 GMT", parts[0]);
        Assert.StartsWith("dsh-auth-b=v2", parts[1]);
    }

    [Fact]
    public void CookieParseFilterAndRoundtrip()
    {
        Assert.True(SessionCookies.IsAuthCookie("dsh-auth-1"));
        Assert.False(SessionCookies.IsAuthCookie("session"));

        var cookie = SessionCookies.ParseSetCookie("dsh-auth-1=abc; Path=/; Secure; HttpOnly; SameSite=Strict");
        Assert.NotNull(cookie);
        Assert.Equal("dsh-auth-1", cookie!.Name);
        Assert.Equal("abc", cookie.Value);
        Assert.Equal("/", cookie.Attributes["path"]);
        Assert.Equal("Strict", cookie.Attributes["samesite"]);
        Assert.True(cookie.Attributes.ContainsKey("httponly"));

        var headerCookies = SessionCookies.ParseCookieHeader("dsh-auth-1=abc; other=x");
        Assert.Equal(2, headerCookies.Count);

        var all = new List<SessionCookie>
        {
            new("dsh-auth-1", "abc", new Dictionary<string, string>()),
            new("other", "x", new Dictionary<string, string>())
        };
        var serialized = SessionCookies.Serialize(all);
        Assert.Equal("dsh-auth-1\tabc", serialized);
        var back = SessionCookies.Deserialize(serialized);
        var single = Assert.Single(back);
        Assert.Equal("dsh-auth-1", single.Name);
        Assert.Equal("abc", single.Value);
        Assert.Equal("dsh-auth-1=abc", SessionCookies.HeaderFor(SessionCookies.AuthCookies(all)));
        // Cookie.ToString 必须脱敏，不得泄露明文值
        Assert.DoesNotContain("abc", single.ToString());
        Assert.Equal("Cookie(dsh-auth-1=***)", single.ToString());
    }

    [Fact]
    public void SetupCheck_VerifyOrderAndHints()
    {
        var stages = new List<SetupCheck.Stage>();
        var ok = SetupCheck.Verify(
            "http://127.0.0.1:13080/?token=abc",
            _ => ProbeResult.ReachableOk(),
            s => stages.Add(s));
        Assert.True(ok.Ok);
        Assert.Equal("http://127.0.0.1:13080/", ok.CleanUrl);
        Assert.Equal([SetupCheck.Stage.Probe], stages);

        var invalid = SetupCheck.Verify("ftp://x.test/", _ => throw new InvalidOperationException("不应探测"));
        Assert.False(invalid.Ok);
        Assert.Equal(HarnessUrl.ErrorCategory.UnsupportedScheme, invalid.ErrorCategory);

        var unreachable = SetupCheck.Verify("https://host.ts.net/", _ => ProbeResult.Unreachable(ProbeFailureReason.Dns));
        Assert.False(unreachable.Ok);
        Assert.Equal(ProbeFailureReason.Dns, unreachable.UnreachableReason);
        // Reason 缺省时回退 Other，不抛出异常
        var fallback = SetupCheck.Verify("https://example.com/", _ => new ProbeResult(false));
        Assert.False(fallback.Ok);
        Assert.Equal(ProbeFailureReason.Other, fallback.UnreachableReason);
        Assert.Equal(SetupCheck.Hint.CheckTailscale, SetupCheck.ErrorHint("https://host.tail1234.ts.net/"));
        Assert.Equal(SetupCheck.Hint.CheckAddress, SetupCheck.ErrorHint("https://example.com/"));
    }

    [Fact]
    public void ProbeFailure_ClassifiesByExceptionChain()
    {
        Assert.Equal(ProbeFailureReason.Timeout, ProbeFailure.Classify(new OperationCanceledException()));
        Assert.Equal(ProbeFailureReason.Dns,
            ProbeFailure.Classify(new Exception("wrap", new SocketException((int)SocketError.HostNotFound))));
        Assert.Equal(ProbeFailureReason.Refused,
            ProbeFailure.Classify(new SocketException((int)SocketError.ConnectionRefused)));
        Assert.Equal(ProbeFailureReason.Other, ProbeFailure.Classify(new Exception("plain")));
    }

    [Fact]
    public void ApiEnvelope_BuildUrlAndParse()
    {
        Assert.Equal(
            "{\"endpoint\":\"state\",\"payload\":{\"since\":1694}}",
            DsbotApi.BuildRequest("state", "{\"since\":1694}"));
        Assert.Equal(
            "{\"endpoint\":\"hello\",\"payload\":null}",
            DsbotApi.BuildRequest("hello", ""));
        Assert.Equal("https://dsh.example.test/api/bot", DsbotApi.Url("https://dsh.example.test/", "/api/bot"));
        Assert.Equal("https://dsh.example.test/api/bot", DsbotApi.Url("https://dsh.example.test", "/api/bot"));

        var okEnvelope = DshJson.Parse("""{"ok":true,"value":{"revision":6975}}""")!;
        var ok = Assert.IsType<DsbotApi.Result.Ok>(DsbotApi.ParseResponse(200, DshJson.Encode(okEnvelope)));
        Assert.Equal("6975", ok.Value.AsObject!.GetScalar("revision"));

        var errEnvelope = DshJson.Parse("""{"ok":false,"error":{"code":"bot/not-found","message":"Unknown endpoint provider-models-save","details":{}}}""")!;
        var err = Assert.IsType<DsbotApi.Result.BotError>(DsbotApi.ParseResponse(200, DshJson.Encode(errEnvelope)));
        Assert.Equal("bot/not-found", err.Code);
        Assert.Equal(DsbotApi.Reason.NotFound, DsbotApi.ReasonOf(err.Code));

        var fixtureErr = Assert.IsType<DsbotApi.Result.BotError>(
            DsbotApi.ParseResponse(200, TestFixtures.DsbotText("error-envelope.json")));
        Assert.False(string.IsNullOrEmpty(fixtureErr.Code));

        Assert.Equal(DsbotApi.Reason.AuthExpired, Assert.IsType<DsbotApi.Result.Failure>(DsbotApi.ParseResponse(401, "x")).Reason);
        Assert.Equal(DsbotApi.Reason.ForbiddenHost, Assert.IsType<DsbotApi.Result.Failure>(DsbotApi.ParseResponse(403, "x")).Reason);
        // exact-path-construction：405 + Allow: GET, HEAD 识别为 SPA 静态兜底路径构造缺陷
        Assert.True(DsbotApi.IsSpaFallback(405, "GET, HEAD"));
        Assert.False(DsbotApi.IsSpaFallback(405, "POST"));
        var spaFail = Assert.IsType<DsbotApi.Result.Failure>(DsbotApi.ParseResponse(405, "", "GET, HEAD"));
        Assert.Equal(405, spaFail.Status);
        Assert.Equal(DsbotApi.Reason.ServerError, spaFail.Reason);
        Assert.Equal(DsbotApi.Reason.Network, Assert.IsType<DsbotApi.Result.Failure>(DsbotApi.ParseResponse(502, "x")).Reason);
        Assert.Equal(DsbotApi.Reason.ServerError, Assert.IsType<DsbotApi.Result.Failure>(DsbotApi.ParseResponse(200, "not json")).Reason);
        Assert.Equal(DsbotApi.Reason.ServerError, Assert.IsType<DsbotApi.Result.Failure>(DsbotApi.ParseResponse(200, "[1]")).Reason);

        Assert.Equal(DsbotApi.Reason.BadInput, DsbotApi.ReasonOf("bot/invalid"));
        Assert.Equal(DsbotApi.Reason.Refused, DsbotApi.ReasonOf("bot/unknown"));
    }

    [Fact]
    public async Task TransportClient_SendsEnvelopeAndDecodes()
    {
        HttpRequestSpec? captured = null;
        var transport = new FakeTransport(req =>
        {
            captured = req;
            return new HttpResponseSpec(200, [("Content-Type", "application/json")],
                System.Text.Encoding.UTF8.GetBytes("""{"ok":true,"value":{"api":1}}"""));
        });

        var result = await DsbotTransportClient.CallBotEndpointAsync(
            transport, "https://dsh.example.test/", "hello", "{\"api\":[1]}");

        Assert.IsType<DsbotApi.Result.Ok>(result);
        Assert.NotNull(captured);
        Assert.Equal("POST", captured!.Method);
        Assert.Equal("https://dsh.example.test/api/bot", captured.Url);
        Assert.Equal("{\"endpoint\":\"hello\",\"payload\":{\"api\":[1]}}",
            System.Text.Encoding.UTF8.GetString(captured.Body!));

        // 传输层收到 405 + Allow: GET, HEAD 识别为 SPA 兜底错误（ServerError）
        var spaTransport = new FakeTransport(_ => new HttpResponseSpec(405, [("Allow", "GET, HEAD")], []));
        var spaRes = Assert.IsType<DsbotApi.Result.Failure>(
            await DsbotTransportClient.CallBotEndpointAsync(spaTransport, "https://dsh.example.test/", "state"));
        Assert.Equal(DsbotApi.Reason.ServerError, spaRes.Reason);
    }

    private sealed class FakeTransport(Func<HttpRequestSpec, HttpResponseSpec> handler) : IHttpTransport
    {
        public Task<HttpResponseSpec> SendAsync(HttpRequestSpec request, CancellationToken cancellationToken = default)
            => Task.FromResult(handler(request));
    }
}
