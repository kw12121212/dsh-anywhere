using System.Net.Sockets;
using System.Runtime.CompilerServices;
using System.Text;
using System.Threading.Channels;
using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

/// <summary>
/// offline-viewing / offline-auto-reconnect：WindowsSessionController 在 harness 不可达时的行为——
/// 有内容（屏幕上的或本地库里的团队列表）就保留并进入离线查看，否则是本地错误页；
/// 不可达期间按指数退避自动重连，手动重试归零；换源后不显示也不保留上一个源的缓存。
/// </summary>
public sealed class OfflineViewingTests
{
    internal const string Url = "https://dsh.example.test:13080/";
    internal const string Origin = "https://dsh.example.test:13080";
    private const string ChatPayload = """{"botId":"b1"}""";
    private const string ChatBody = """{"ok":true,"value":{"sessionId":"s1","messages":[{"seq":1,"text":"hello"}]}}""";
    internal const string Hello = "id: b:1\nevent: hello\ndata: {\"revision\":1694,\"api\":1,\"boot\":\"b\",\"seq\":1,\"resumed\":false}\n\n";
    private static readonly DsbotApi.Result.Failure NetworkFailure = new(null, DsbotApi.Reason.Network);

    internal sealed class XorProtector : ICookieProtector
    {
        public byte[] Protect(byte[] plaintext) => plaintext.Select(b => (byte)(b ^ 0x5A)).ToArray();
        public byte[] Unprotect(byte[] ciphertext) => ciphertext.Select(b => (byte)(b ^ 0x5A)).ToArray();
    }

    /// <summary>
    /// 可控的「等待」：前 <paramref name="autoRelease"/> 次立即返回，之后每次都要显式放行，
    /// 这样自动重连的节奏完全由测试掌握，退避不会空转。
    /// </summary>
    internal sealed class SleepGate(int autoRelease = 0)
    {
        private readonly Channel<long> _channel = Channel.CreateUnbounded<long>();
        public List<long> Requested { get; } = [];

        public async Task Sleep(long ms, CancellationToken ct)
        {
            int index;
            lock (Requested)
            {
                Requested.Add(ms);
                index = Requested.Count;
            }
            if (index <= autoRelease) return;
            await _channel.Reader.WaitToReadAsync(ct).ConfigureAwait(false);
            _channel.Reader.TryRead(out _);
        }

        public void Release() => _channel.Writer.TryWrite(0);
    }

    internal sealed class Harness : IDisposable
    {
        public readonly string Dir = SessionTransportControllerTests.MakeTempDir();
        public readonly HarnessConfigStore ConfigStore;
        public readonly SessionCookieStore CookieStore;
        public readonly MemoryOfflineCacheStore Store = new();
        public readonly SleepGate Sleep;
        public readonly List<WindowsSessionSnapshot> Snapshots = [];
        public int ChatReloads;

        public Harness(int autoRelease = 0)
        {
            Sleep = new SleepGate(autoRelease);
            ConfigStore = new HarnessConfigStore(Dir);
            ConfigStore.Save(Url);
            CookieStore = new SessionCookieStore(Dir, new XorProtector());
            CookieStore.ReplaceCookies([new SessionCookie("dsh-auth-1", "tok", new Dictionary<string, string>())], Url);
        }

        public WindowsSessionController Build(
            IHttpTransport probe,
            IHttpTransport api,
            SessionTransportControllerTests.ScriptedSseStream sse,
            bool withCache = true,
            SendQueue.ISendQueueStore? queueStore = null,
            Action? onSendQueueChanged = null) => new(
            ConfigStore, CookieStore, probe, api, sse,
            sleepMs: Sleep.Sleep,
            onSnapshot: s => { lock (Snapshots) Snapshots.Add(s); },
            onChatReloadRequired: () => Interlocked.Increment(ref ChatReloads),
            offlineCache: withCache ? new OfflineCache(Store) : null,
            // windows-offline-send-queue：给了存储就有离线发送队列（界面的发送箱重画通知在 QueuedSendTests 里用到）
            sendQueue: queueStore is null ? null : new SendQueue(queueStore),
            onSendQueueChanged: onSendQueueChanged);

        /// <summary>等到第 <paramref name="after"/> 帧之后第一个满足条件的快照出现并返回它；5 秒内没有就失败。</summary>
        public WindowsSessionSnapshot Wait(Func<WindowsSessionSnapshot, bool> predicate, string what, int after = 0)
        {
            var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(5);
            while (DateTime.UtcNow < deadline)
            {
                lock (Snapshots)
                {
                    foreach (var s in Snapshots.Skip(after))
                    {
                        if (predicate(s)) return s;
                    }
                }
                Thread.Sleep(10);
            }
            throw new TimeoutException($"5 秒内没有等到：{what}");
        }

        public void WaitUntil(Func<bool> condition, string what)
        {
            var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(5);
            while (!condition())
            {
                if (DateTime.UtcNow >= deadline) throw new TimeoutException($"5 秒内没有等到：{what}");
                Thread.Sleep(10);
            }
        }

        /// <summary>用上次在线时留下的团队列表与一个聊天页预置本地库（相当于之前在线用过）。</summary>
        public void SeedCache()
        {
            Store.PutState(Origin, TestFixtures.DsbotText("state-full.json"), 1);
            Store.PutResponse(OfflineCache.CacheKey(Origin, "chat", ChatPayload), Origin, "chat", ChatBody, 2);
        }

        public void Dispose() => Directory.Delete(Dir, recursive: true);
    }

    private static string BodyOf(HttpRequestSpec req) => Encoding.UTF8.GetString(req.Body ?? []);

    private static DsbotApi.Result.Ok OkOf(DsbotApi.Result result) => Assert.IsType<DsbotApi.Result.Ok>(result);

    internal static SessionTransportControllerTests.ScriptedHttpTransport RefusedProbe(Func<bool>? up = null) => new(_ =>
        up?.Invoke() == true
            ? new HttpResponseSpec(200, [], [])
            : throw new SocketException((int)SocketError.ConnectionRefused));

    internal static SessionTransportControllerTests.ScriptedSseStream HoldingFeed() => new((_, _, _, ct) => SessionTransportControllerTests.HoldOpen(Hello, ct));

    internal static SessionTransportControllerTests.ScriptedHttpTransport StandardApi() => new(req => SessionTransportControllerTests.StandardApiReply(req));

    /// <summary>这条请求是不是往 /api/bot 发消息（send 端点）。</summary>
    internal static bool IsSend(HttpRequestSpec req) =>
        Encoding.UTF8.GetString(req.Body ?? []).Contains("\"endpoint\":\"send\"");

    /// <summary>send 请求被服务器受理的应答。</summary>
    internal static readonly HttpResponseSpec SendOk = new(200, [], Encoding.UTF8.GetBytes("""{"ok":true,"value":{}}"""));

    /// <summary>send 请求被服务器拒绝的应答（如会话已不存在）。</summary>
    internal static readonly HttpResponseSpec SendRejected = new(200, [], Encoding.UTF8.GetBytes("""{"ok":false,"error":{"code":"bot/not-found","message":"nope"}}"""));

    /// <summary>
    /// 在线应答：send 请求交给 <paramref name="sendReply"/> 决定（返回 null 表示按受理应答），其余请求按标准应答。
    /// </summary>
    internal static SessionTransportControllerTests.ScriptedHttpTransport OnlineApi(
        Func<HttpRequestSpec, HttpResponseSpec?>? sendReply = null,
        string updateFixture = "update-check-047.json") =>
        new(req => IsSend(req)
            ? sendReply?.Invoke(req) ?? SendOk
            : SessionTransportControllerTests.StandardApiReply(req, updateFixture));

    [Fact]
    public async Task UnreachableAtStart_WithCachedTeam_EntersOfflineViewing_AndServesCachedReadsWithoutNetwork()
    {
        using var h = new Harness();
        h.SeedCache();
        var probe = RefusedProbe();
        var api = new SessionTransportControllerTests.ScriptedHttpTransport(_ => throw new HttpRequestException("down"));
        var sse = HoldingFeed();
        var controller = h.Build(probe, api, sse);
        try
        {
            controller.Start();
            var offline = h.Wait(s => s.OfflineViewing, "离线查看");
            Assert.Equal(WindowsScreenKind.Connected, offline.Screen);
            Assert.Equal(WindowsConnectionStatus.Offline, offline.Status);
            Assert.Equal(ProbeFailureReason.Refused, offline.ErrorReason);
            Assert.Equal(ConnectionCopy.ErrorHint(Url), offline.ErrorHint);
            Assert.Equal(Url, offline.CleanUrl);
            Assert.Null(offline.VersionBanner);
            // 团队列表从本地库回填，原样可看
            Assert.NotNull(offline.Team);
            Assert.NotNull(offline.StateRaw);
            Assert.Equal(11, offline.BotCount);
            Assert.Equal(2, offline.RoomCount);
            Assert.DoesNotContain(h.Snapshots, s => s.Screen == WindowsScreenKind.Error);

            // 离线查看期间，可缓存的读取直接查库：不发网络请求，立即拿到上次读到的应答
            var chat = OkOf(await controller.CallBotActionAsync("chat", ChatPayload));
            Assert.Equal(
                DshJson.Encode(DsbotApi.ParseResponse(200, ChatBody) is DsbotApi.Result.Ok cached ? cached.Value : throw new InvalidOperationException()),
                DshJson.Encode(chat.Value));
            Assert.DoesNotContain(api.Requests, r => BodyOf(r).Contains("\"endpoint\":\"chat\""));

            // 没缓存的读取同样不碰网络：直接是没有 HTTP 状态的失败（界面据此显示「离线，暂无缓存内容」）
            Assert.Equal(NetworkFailure, await controller.CallBotActionAsync("room-chat", """{"roomId":"never-opened"}"""));
            // 写操作不进缓存：照常走网络并按原有方式失败
            Assert.Equal(NetworkFailure, await controller.CallBotActionAsync("send", """{"sessionId":"s1","text":"hi"}"""));
            Assert.Single(api.Requests);
            Assert.Contains("\"endpoint\":\"send\"", BodyOf(api.Requests[0]));
            // 不可达时不建 feed，也不标记在线
            Assert.Empty(sse.Opens);
            Assert.DoesNotContain(h.Snapshots, s => s.Status == WindowsConnectionStatus.Online);
            Assert.Equal([1_000L], h.Sleep.Requested);
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task UnreachableAtStart_WithoutCache_ShowsErrorPage_WithOfflineStatus_AndAutoReconnects()
    {
        using var h = new Harness();
        var serverUp = false;
        var probe = RefusedProbe(() => serverUp);
        var api = StandardApi();
        var sse = HoldingFeed();
        var controller = h.Build(probe, api, sse);
        try
        {
            controller.Start();
            var error = h.Wait(s => s.Screen == WindowsScreenKind.Error, "本地错误页");
            // 什么都没有缓存：仍是原本的错误页（地址、原因、提示俱全），只是状态为离线
            Assert.Equal(WindowsConnectionStatus.Offline, error.Status);
            Assert.False(error.OfflineViewing);
            Assert.Null(error.Team);
            Assert.Equal(ProbeFailureReason.Refused, error.ErrorReason);
            Assert.Equal(ConnectionCopy.ErrorHint(Url), error.ErrorHint);
            Assert.Equal(Url, error.CleanUrl);
            Assert.Equal([1_000L], h.Sleep.Requested);

            // 服务恢复：1 秒后的那次自动重连探测成功 → 回到在线，之后不再排自动重连
            serverUp = true;
            h.Sleep.Release();
            var online = h.Wait(s => s.Status == WindowsConnectionStatus.Online, "恢复在线");
            Assert.Equal(WindowsScreenKind.Connected, online.Screen);
            Assert.False(online.OfflineViewing);
            Assert.NotNull(online.Team);
            await Task.Delay(50);
            Assert.Equal([1_000L], h.Sleep.Requested);
            // 首次门禁 1 次 + 自动重连探测 1 次 + 重连门禁 1 次
            Assert.Equal(3, probe.Requests.Count);
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task OfflineAutoReconnect_BacksOffFromOneSecond_ToSixtySecondCap()
    {
        using var h = new Harness(autoRelease: 8);
        var probe = RefusedProbe();
        var api = StandardApi();
        var sse = HoldingFeed();
        var controller = h.Build(probe, api, sse);
        try
        {
            controller.Start();
            h.WaitUntil(() => h.Sleep.Requested.Count >= 9, "第 9 次自动重连排定");
            Assert.Equal([1_000L, 2_000L, 4_000L, 8_000L, 16_000L, 32_000L, 60_000L, 60_000L, 60_000L], h.Sleep.Requested);
            // 首次门禁 1 次 + 8 次已放行的自动重连探测；第 9 次还在等
            Assert.Equal(9, probe.Requests.Count);
        }
        finally
        {
            controller.Stop();
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task RetryOrReload_WhileUnreachable_KeepsDisplayedContent_AndManualRetryResetsBackoff(bool withCache)
    {
        using var h = new Harness(autoRelease: 3);
        var serverUp = true;
        var probe = RefusedProbe(() => serverUp);
        var api = new SessionTransportControllerTests.ScriptedHttpTransport(req =>
            serverUp ? SessionTransportControllerTests.StandardApiReply(req) : throw new HttpRequestException("down"));
        var sse = HoldingFeed();
        var controller = h.Build(probe, api, sse, withCache);
        try
        {
            controller.Start();
            h.Wait(s => s.Status == WindowsConnectionStatus.Online, "在线");
            await Task.Delay(80); // 等首帧后的补拉（公告游标重置等）结束，内容稳定下来
            var before = controller.CurrentSnapshot;
            Assert.NotNull(before.Team);
            var mark = h.Snapshots.Count;

            // 服务停掉后点「重新加载」/「重试」：内容原样留在屏幕上（即使没有注入本地库），
            // 不出现连接中面板、错误页，也不把团队列表清空
            serverUp = false;
            controller.Retry();
            var offline = h.Wait(s => s.OfflineViewing, "离线查看");
            Assert.Equal(before.StateRaw, offline.StateRaw);
            Assert.Equal(before.BotCount, offline.BotCount);
            Assert.Equal(before.RoomCount, offline.RoomCount);
            Assert.Equal(WindowsScreenKind.Connected, offline.Screen);
            Assert.Equal(WindowsConnectionStatus.Offline, offline.Status);
            Assert.Equal(ProbeFailureReason.Refused, offline.ErrorReason);

            h.WaitUntil(() => h.Sleep.Requested.Count >= 4, "前 3 次自动重连放行");
            Assert.Equal([1_000L, 2_000L, 4_000L, 8_000L], h.Sleep.Requested);

            // 手动重试：立即发起连接（探测请求多了一次），内容仍在，自动重连从 1 秒重新起步
            var probesBefore = probe.Requests.Count;
            controller.Retry();
            h.WaitUntil(() => h.Sleep.Requested.Count >= 5, "手动重试后的第一次自动重连");
            Assert.Equal([1_000L, 2_000L, 4_000L, 8_000L, 1_000L], h.Sleep.Requested);
            await Task.Delay(50);
            Assert.Equal(1, probe.Requests.Count - probesBefore);
            var after = controller.CurrentSnapshot;
            Assert.True(after.OfflineViewing);
            Assert.Equal(before.StateRaw, after.StateRaw);

            // 自第一次重试起，没有任何一帧把内容清空或切到连接中/错误页
            lock (h.Snapshots)
            {
                Assert.All(h.Snapshots.Skip(mark), s =>
                {
                    Assert.Equal(before.StateRaw, s.StateRaw);
                    Assert.Equal(WindowsScreenKind.Connected, s.Screen);
                });
            }
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task FeedDrop_WhileUnreachable_KeepsContent_AndRecoversOnline_WithFreshStateAndChatReload()
    {
        using var h = new Harness();
        var serverUp = true;
        var dropFeed = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var reconnected = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var probe = RefusedProbe(() => serverUp);
        var api = StandardApi();

        async IAsyncEnumerable<string> Droppable()
        {
            yield return Hello;
            await dropFeed.Task.ConfigureAwait(false);
            throw new IOException("connection reset");
        }

        var sse = new SessionTransportControllerTests.ScriptedSseStream((attempt, _, _, ct) =>
            attempt == 0
                ? Droppable()
                : SessionTransportControllerTests.HoldOpenWithSignal(reconnected, Hello, ct));
        var controller = h.Build(probe, api, sse);
        try
        {
            controller.Start();
            h.Wait(s => s.Status == WindowsConnectionStatus.Online, "在线");
            await Task.Delay(80);
            var before = controller.CurrentSnapshot;
            Assert.NotNull(before.Team);
            var mark = h.Snapshots.Count;

            // 在线期间服务停掉、feed 断开：确认不可达后转入离线查看，内容不动
            serverUp = false;
            dropFeed.TrySetResult(true);
            var offline = h.Wait(s => s.OfflineViewing, "离线查看");
            Assert.Equal(before.StateRaw, offline.StateRaw);
            Assert.Equal(WindowsConnectionStatus.Offline, offline.Status);
            Assert.Equal([1_000L], h.Sleep.Requested);

            // 服务恢复后的下一次探测成功：重走完整连接，重新取全量 state 并要求刷新当前聊天页
            var statesBefore = api.Requests.Count(r => BodyOf(r).Contains("\"endpoint\":\"state\""));
            serverUp = true;
            h.Sleep.Release();
            await reconnected.Task.WaitAsync(TimeSpan.FromSeconds(5));
            var back = h.Wait(s => s.Status == WindowsConnectionStatus.Online && !s.OfflineViewing, "恢复在线", after: mark);
            h.WaitUntil(() => Volatile.Read(ref h.ChatReloads) >= 2, "恢复后刷新当前聊天页");
            Assert.Equal("1694", back.StateRevision);
            Assert.Equal(statesBefore + 1, api.Requests.Count(r => BodyOf(r).Contains("\"endpoint\":\"state\"")));
            Assert.Equal(2, h.ChatReloads);
            Assert.Equal(2, sse.Opens.Count);
            Assert.NotNull(h.Store.GetState(Origin));
            await Task.Delay(50);
            Assert.Equal([1_000L], h.Sleep.Requested);

            // 从断线到恢复，内容始终没有被清空，也没有出现错误页
            lock (h.Snapshots)
            {
                Assert.All(h.Snapshots.Skip(mark), s => Assert.NotNull(s.Team));
                Assert.DoesNotContain(h.Snapshots.Skip(mark), s => s.Screen == WindowsScreenKind.Error);
            }
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task FeedDrop_WhileServerStillReachable_ReconnectsWithFeedBackoff_InsteadOfGoingOffline()
    {
        using var h = new Harness(autoRelease: 1);
        var sse = new SessionTransportControllerTests.ScriptedSseStream((attempt, _, _, ct) =>
            attempt == 0
                ? SessionTransportControllerTests.ThrowStream(new IOException("reset"), ct)
                : SessionTransportControllerTests.HoldOpen(Hello, ct));
        var controller = h.Build(RefusedProbe(() => true), StandardApi(), sse);
        try
        {
            controller.Start();
            h.Wait(s => s.Status == WindowsConnectionStatus.Online, "在线");
            Assert.Contains(h.Snapshots, s => s.Status == WindowsConnectionStatus.Reconnecting);
            Assert.DoesNotContain(h.Snapshots, s => s.Status == WindowsConnectionStatus.Offline || s.OfflineViewing);
            Assert.Equal([1_000L], h.Sleep.Requested);
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task OfflineViewing_SurvivesReemit_AndRefreshState_ReconnectsOnceTheServerIsBack()
    {
        using var h = new Harness();
        h.SeedCache();
        var serverUp = false;
        var probe = RefusedProbe(() => serverUp);
        var api = StandardApi();
        var controller = h.Build(probe, api, sse: HoldingFeed());
        try
        {
            controller.Start();
            var offline = h.Wait(s => s.OfflineViewing, "离线查看");

            // 界面因设置变化要求重新上屏（例如乐观补丁增减）：内容照旧，但绝不会被标成在线
            controller.ReemitState();
            var reemitted = controller.CurrentSnapshot;
            Assert.Equal(offline.StateRaw, reemitted.StateRaw);
            Assert.Equal(WindowsConnectionStatus.Offline, reemitted.Status);
            Assert.True(reemitted.OfflineViewing);

            // 离线期间界面要求刷新 state：等同要求重连——不等自动重连的定时，立即发起连接
            serverUp = true;
            Assert.False(await controller.RefreshStateAsync());
            var online = h.Wait(s => s.Status == WindowsConnectionStatus.Online, "恢复在线");
            Assert.False(online.OfflineViewing);
            Assert.NotNull(online.Team);
            Assert.Equal([1_000L], h.Sleep.Requested);
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task Online_FullStateAndChatReadsAreSaved_AndOnlyNetworkFailuresFallBackToThem()
    {
        using var h = new Harness();
        var mode = "ok";
        var api = new SessionTransportControllerTests.ScriptedHttpTransport(req => mode switch
        {
            "down" => throw new HttpRequestException("down"),
            "expired" => new HttpResponseSpec(401, [], []),
            "server-error" => new HttpResponseSpec(500, [], []),
            "bot-error" => new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes("""{"ok":false,"error":{"code":"bot/not-found","message":"nope"}}""")),
            _ => BodyOf(req).Contains("\"endpoint\":\"chat\"")
                ? new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(ChatBody))
                : SessionTransportControllerTests.StandardApiReply(req)
        });
        var controller = h.Build(RefusedProbe(() => true), api, HoldingFeed());
        try
        {
            controller.Start();
            h.Wait(s => s.Status == WindowsConnectionStatus.Online, "在线");

            // 全量 state 上屏后整份写库；聊天读取成功后按「源|端点|请求体」存应答原文
            Assert.Equal(TestFixtures.DsbotText("state-full.json"), h.Store.GetState(Origin));
            var chatKey = OfflineCache.CacheKey(Origin, "chat", ChatPayload);
            OkOf(await controller.CallBotActionAsync("chat", ChatPayload));
            Assert.Equal(ChatBody, h.Store.GetResponse(chatKey));
            var entry = Assert.Single(h.Store.Entries(Origin));
            Assert.Equal(chatKey, entry.Key);
            Assert.Equal(OfflineCache.ByteCount(ChatBody), entry.Bytes);

            // 请求失败（断网、瞬时读错误）：同一键的读取回退到缓存
            mode = "down";
            OkOf(await controller.CallBotActionAsync("chat", ChatPayload));
            Assert.Equal(NetworkFailure, await controller.CallBotActionAsync("chat", """{"botId":"never-read"}"""));
            Assert.Equal(NetworkFailure, await controller.CallBotActionAsync("send", """{"sessionId":"s1","text":"hi"}"""));
            Assert.Equal(NetworkFailure, await controller.CallBotActionAsync("room-chat", """{"roomId":"never-opened"}"""));
            Assert.Single(h.Store.Entries(Origin));

            // 会话失效、服务端错误与业务错误绝不拿缓存顶替
            mode = "expired";
            Assert.Equal(new DsbotApi.Result.Failure(401, DsbotApi.Reason.AuthExpired), await controller.CallBotActionAsync("chat", ChatPayload));
            mode = "server-error";
            Assert.Equal(new DsbotApi.Result.Failure(500, DsbotApi.Reason.Network), await controller.CallBotActionAsync("chat", ChatPayload));
            mode = "bot-error";
            Assert.Equal(new DsbotApi.Result.BotError("bot/not-found", "nope"), await controller.CallBotActionAsync("chat", ChatPayload));
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task SwitchingOrigin_NeverShowsPreviousContentUnderTheNewAddress_AndPurgesItsCache()
    {
        using var h = new Harness();
        const string urlB = "https://other.example.test:13080/";
        var switched = false;
        var bProbes = 0;
        var probe = new SessionTransportControllerTests.ScriptedHttpTransport(req =>
        {
            if (req.Url.Contains("token=tok-b"))
            {
                return new HttpResponseSpec(303, [("Set-Cookie", "dsh-auth-1=fresh-b; Path=/"), ("Location", "/")], []);
            }
            if (switched)
            {
                // 建会话时的跟随请求成功，之后 B 不可达
                return Interlocked.Increment(ref bProbes) == 1
                    ? new HttpResponseSpec(200, [], [])
                    : throw new SocketException((int)SocketError.ConnectionRefused);
            }
            return new HttpResponseSpec(200, [], []);
        });
        var api = new SessionTransportControllerTests.ScriptedHttpTransport(req =>
            switched ? throw new HttpRequestException("down") : SessionTransportControllerTests.StandardApiReply(req));
        var sse = new SessionTransportControllerTests.ScriptedSseStream((attempt, _, _, ct) =>
            attempt == 0
                ? SessionTransportControllerTests.HoldOpen(Hello, ct)
                : SessionTransportControllerTests.ThrowStream(new HttpRequestException("down"), ct));
        var controller = h.Build(probe, api, sse);
        try
        {
            controller.Start();
            h.Wait(s => s.Status == WindowsConnectionStatus.Online, "在线");
            OkOf(await controller.CallBotActionAsync("chat", ChatPayload));
            Assert.NotNull(h.Store.GetState(Origin));
            Assert.Single(h.Store.Entries(Origin));

            // 把地址改成另一个源：B 不可达且没有任何缓存 → 本地错误页，地址已是 B
            switched = true;
            await controller.SubmitUrlAsync(urlB + "?token=tok-b");
            var error = h.Wait(s => s.CleanUrl == urlB && s.Status == WindowsConnectionStatus.Offline, "B 的不可达结果");
            Assert.Equal(WindowsScreenKind.Error, error.Screen);
            Assert.False(error.OfflineViewing);
            Assert.Null(error.Team);

            // 自地址变成 B 起，任何一帧都没有带出 A 的内容；A 的缓存（团队列表与聊天应答）已清除
            lock (h.Snapshots)
            {
                Assert.All(h.Snapshots.Where(s => s.CleanUrl == urlB), s => Assert.Null(s.Team));
            }
            Assert.Empty(h.Store.Entries(Origin));
            Assert.Null(h.Store.GetState(Origin));
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task SuspendDuringOfflineViewing_StopsAutoReconnect_AndResumeReturnsToOfflineViewingWithContent()
    {
        using var h = new Harness();
        h.SeedCache();
        var probe = RefusedProbe();
        var controller = h.Build(probe, StandardApi(), HoldingFeed());
        try
        {
            controller.Start();
            var offline = h.Wait(s => s.OfflineViewing, "离线查看");
            Assert.Equal([1_000L], h.Sleep.Requested);

            // 系统睡眠：重连循环随代际作废（睡眠期间不探测）
            controller.SetSuspended(true);
            Assert.Equal(WindowsConnectionStatus.Disconnected, controller.CurrentSnapshot.Status);
            Assert.Equal(offline.StateRaw, controller.CurrentSnapshot.StateRaw);
            Assert.Single(probe.Requests);

            // 唤醒：仍不可达 → 带着原来的内容回到离线查看，退避从 1 秒重新起步
            controller.SetSuspended(false);
            var again = h.Wait(s => s.Status == WindowsConnectionStatus.Offline && s.OfflineViewing, "唤醒后回到离线查看");
            Assert.Equal(offline.StateRaw, again.StateRaw);
            Assert.Equal(WindowsScreenKind.Connected, again.Screen);
            await Task.Delay(50);
            Assert.Equal([1_000L, 1_000L], h.Sleep.Requested);
            Assert.Equal(2, probe.Requests.Count);
        }
        finally
        {
            controller.Stop();
        }
    }

    [Fact]
    public async Task SuspendOnTheUnreachableErrorPage_ResumesAutoReconnectOnWake()
    {
        using var h = new Harness();
        var serverUp = false;
        var probe = RefusedProbe(() => serverUp);
        var controller = h.Build(probe, StandardApi(), HoldingFeed());
        try
        {
            controller.Start();
            h.Wait(s => s.Screen == WindowsScreenKind.Error, "本地错误页");
            Assert.Equal([1_000L], h.Sleep.Requested);

            // 系统睡眠（没有任何缓存，停在不可达错误页）：界面不变，重连循环随代际作废
            controller.SetSuspended(true);
            Assert.Equal(WindowsScreenKind.Error, controller.CurrentSnapshot.Screen);
            Assert.Equal(WindowsConnectionStatus.Offline, controller.CurrentSnapshot.Status);
            await Task.Delay(50);
            Assert.Equal([1_000L], h.Sleep.Requested);
            Assert.Single(probe.Requests);

            // 唤醒：重新开始连接，退避从 1 秒起步；此时服务已恢复，直接回到在线
            serverUp = true;
            controller.SetSuspended(false);
            var online = h.Wait(s => s.Status == WindowsConnectionStatus.Online, "唤醒后恢复在线");
            Assert.Equal(WindowsScreenKind.Connected, online.Screen);
            await Task.Delay(50);
            Assert.Equal([1_000L], h.Sleep.Requested);
            Assert.Equal(2, probe.Requests.Count);
        }
        finally
        {
            controller.Stop();
        }
    }
}
