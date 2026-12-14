using System.Runtime.CompilerServices;
using System.Text;
using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class BotChatCoreTests
{
    private sealed class XorProtector : ICookieProtector
    {
        public byte[] Protect(byte[] plaintext) => plaintext.Select(b => (byte)(b ^ 0x11)).ToArray();
        public byte[] Unprotect(byte[] ciphertext) => ciphertext.Select(b => (byte)(b ^ 0x11)).ToArray();
    }

    private sealed class FakeHttp(Func<HttpRequestSpec, HttpResponseSpec> handler) : IHttpTransport
    {
        public List<string> Bodies { get; } = [];
        public Task<HttpResponseSpec> SendAsync(HttpRequestSpec request, CancellationToken cancellationToken = default)
        {
            if (request.Body is not null) lock (Bodies) Bodies.Add(Encoding.UTF8.GetString(request.Body));
            return Task.FromResult(handler(request));
        }
    }

    private sealed class FakeSse : ISseStream
    {
        public Task<IAsyncEnumerable<string>> OpenAsync(string url, IReadOnlyList<(string Name, string Value)> headers, CancellationToken cancellationToken = default)
            => Task.FromResult(HoldHello(cancellationToken));

        private static async IAsyncEnumerable<string> HoldHello([EnumeratorCancellation] CancellationToken ct)
        {
            yield return "id: b:1\nevent: hello\ndata: {\"revision\":1694,\"api\":1,\"boot\":\"b\",\"seq\":1,\"resumed\":false}\n\n";
            await Task.Delay(Timeout.InfiniteTimeSpan, ct).ConfigureAwait(false);
        }
    }

    [Fact]
    public void BotChatApi_PayloadsMatchUpstreamContract()
    {
        Assert.Equal("""{"botId":"b1"}""", BotChatApi.ChatPayload("b1"));
        Assert.Equal("""{"botId":"b1","cursor":{"part":"p1","beforeSeq":10}}""",
            BotChatApi.ChatPayload("b1", DshJson.Parse("""{"part":"p1","beforeSeq":10}""")));
        Assert.Equal("""{"sessionId":"s1","text":"hi"}""", BotChatApi.SendPayload("s1", "hi"));
        Assert.Equal("""{"botId":"b1"}""", BotChatApi.StopMemberWorkPayload("b1"));
        Assert.Equal("""{"botId":"b1","roomId":"r1"}""", BotChatApi.StopMemberWorkPayload("b1", "r1"));
        Assert.Equal("""{"sessionId":"s1"}""", BotChatApi.ResumePayload("s1"));
        Assert.Equal("""{"botId":"b1"}""", BotChatApi.LegacyNewPartPayload("b1"));
        Assert.Equal("""{"sessionId":"s1"}""", BotChatApi.RunStatsPayload("s1"));
        Assert.Equal("""{"botId":"b1"}""", BotChatApi.ExchangePayload("b1"));
    }

    [Fact]
    public void Outbox_TwoPassReconcile_PreventsFailedFromStealingNewSendConfirmation()
    {
        var outbox = new Outbox();
        var failed = outbox.Add("k1", "hello   world", "hello world", window: 10);
        outbox.SetState(failed.Id, Outbox.EntryState.Failed);
        var sent = outbox.Add("k1", "hello world", "hello world", window: 10);
        outbox.SetState(sent.Id, Outbox.EntryState.Sent);

        // 仅收到一条顺序 > 10 的确认行：第一轮先消掉 Sent，不能被 Failed 抢走
        var removed = outbox.Reconcile("k1",
        [
            new Outbox.UserRow(10, "hello world"), // order == window，不匹配
            new Outbox.UserRow(11, "hello world")
        ]);
        Assert.Equal([sent.Id], removed);
        var remaining = Assert.Single(outbox.Entries("k1"));
        Assert.Equal(failed.Id, remaining.Id);

        // 若再收到第二条确认行（说明失败那条其实已送达），第二轮也会消掉
        var removed2 = outbox.Reconcile("k1", [new Outbox.UserRow(12, "hello world")]);
        Assert.Equal([failed.Id], removed2);
        Assert.Empty(outbox.Entries("k1"));
    }

    [Fact]
    public void ChatCache_AndScrollMemory_EnforceLruCapacityAndInvalidate()
    {
        var cache = new ChatCache<string>(capacity: 2);
        var k1 = ChatCache<string>.Key("h1", "bot", "b1");
        var k2 = ChatCache<string>.Key("h1", "bot", "b2");
        var k3 = ChatCache<string>.Key("h1", "bot", "b3");

        cache.Put(k1, new ChatCache<string>.CachedEntry(["m1"], null, "s1"));
        cache.Put(k2, new ChatCache<string>.CachedEntry(["m2"], null, "s2"));
        Assert.NotNull(cache.Entry(k1)); // touch k1 -> k2 becomes oldest
        cache.Put(k3, new ChatCache<string>.CachedEntry(["m3"], null, "s3"));

        Assert.Null(cache.Entry(k2));
        Assert.NotNull(cache.Entry(k1));
        Assert.NotNull(cache.Entry(k3));
        cache.Invalidate(k1);
        Assert.Null(cache.Entry(k1));

        var scroll = new ScrollMemory(capacity: 2);
        scroll.Save(k1, new ScrollMemory.Position(120.5, false));
        scroll.Save(k2, new ScrollMemory.Position(0, true));
        scroll.Save(k3, new ScrollMemory.Position(50, false));
        Assert.Null(scroll.Get(k1));
        Assert.Equal(50, scroll.Get(k3)!.Value.VerticalOffset);
    }

    [Fact]
    public async Task Controller_ChatApiMethods_FetchSendAndCallActions()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"dsh-chat-ctrl-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        try
        {
            var cfg = new HarnessConfigStore(dir);
            cfg.Save("http://127.0.0.1:13080/");
            var cookies = new SessionCookieStore(dir, new XorProtector());
            cookies.ReplaceCookies([new SessionCookie("dsh-auth-1", "ok", new Dictionary<string, string>())], "http://127.0.0.1:13080/");

            var online = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var probe = new FakeHttp(_ => new HttpResponseSpec(200, [], []));
            var api = new FakeHttp(req =>
            {
                var body = Encoding.UTF8.GetString(req.Body ?? []);
                if (body.Contains("\"endpoint\":\"update-check\""))
                    return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(TestFixtures.DsbotText("update-check-047.json")));
                if (body.Contains("\"endpoint\":\"hello\""))
                    return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(TestFixtures.DsbotText("hello.json")));
                if (body.Contains("\"endpoint\":\"state\""))
                    return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(TestFixtures.DsbotText("state-full.json")));
                if (body.Contains("\"endpoint\":\"chat\""))
                    return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(TestFixtures.DsbotText("chat-page.json")));
                if (body.Contains("\"endpoint\":\"send\""))
                    return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes("""{"ok":true,"value":{}}"""));
                return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes("""{"ok":true,"value":{"sessionStats":{"turns":3}}}"""));
            });

            var controller = new WindowsSessionController(cfg, cookies, probe, api, new FakeSse(),
                onSnapshot: s => { if (s.Screen == WindowsScreenKind.Connected && s.Status == WindowsConnectionStatus.Online) online.TrySetResult(true); });
            controller.Start();
            await online.Task.WaitAsync(TimeSpan.FromSeconds(5));

            var page = await controller.FetchChatPageAsync("b1");
            Assert.NotNull(page);
            Assert.True(page!.Items.Count > 0);
            Assert.True(await controller.SendChatMessageAsync("s1", "hello"));
            var stats = await controller.CallBotActionAsync("run-stats", BotChatApi.RunStatsPayload("s1"));
            Assert.IsType<DsbotApi.Result.Ok>(stats);
            Assert.True(await controller.RefreshStateAsync());

            controller.Stop();
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Fact]
    public void PartChainAndCursorFollowDsBot047Chain()
    {
        // 0.4.7 state.bots[].parts 只列旧分段；分段链 = 旧分段（去掉当前会话）+ 当前会话，段号即 chat cursor.part
        Assert.Equal(new[] { "p0", "p1", "cur" }, BotChatApi.PartChain(new[] { "p0", "p1" }, "cur"));
        Assert.Equal(new[] { "p0", "cur" }, BotChatApi.PartChain(new[] { "p0", "cur" }, "cur"));
        Assert.Equal(new[] { "p0" }, BotChatApi.PartChain(new[] { "p0" }, null));
        Assert.Empty(BotChatApi.PartChain(Array.Empty<string>(), null));
        Assert.Equal("""{"part":1}""", DshJson.Encode(BotChatApi.PartCursor(1)));
        Assert.Equal("""{"botId":"b1","cursor":{"part":0}}""", BotChatApi.ChatPayload("b1", BotChatApi.PartCursor(0)));
    }

    [Fact]
    public void NewPartUsesNewPartWithUnknownEndpointFallbackOnly()
    {
        Assert.Equal("""{"botId":"b1","sessionId":"s1"}""", BotChatApi.NewPartPayload("b1", "s1"));
        Assert.Equal("""{"botId":"b1"}""", BotChatApi.NewPartPayload("b1", null));
        Assert.True(BotChatApi.ShouldFallbackNewPart(new DsbotApi.Result.BotError("bot/not-found", "Unknown endpoint new-part")));
        Assert.False(BotChatApi.ShouldFallbackNewPart(new DsbotApi.Result.BotError("bot/not-found", "Unknown Bot")));
        Assert.False(BotChatApi.ShouldFallbackNewPart(new DsbotApi.Result.BotError("bot/refused", "This conversation does not need an overflow recovery switch")));
        Assert.False(BotChatApi.ShouldFallbackNewPart(new DsbotApi.Result.Ok(DshJsonNull.Instance)));
    }
}
