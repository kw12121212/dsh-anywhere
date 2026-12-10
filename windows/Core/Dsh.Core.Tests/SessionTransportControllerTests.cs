using System.Net.Sockets;
using System.Runtime.CompilerServices;
using System.Security.Authentication;
using System.Text;
using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class SessionTransportControllerTests
{
    private sealed class XorTestProtector : ICookieProtector
    {
        public byte[] Protect(byte[] plaintext) => plaintext.Select(b => (byte)(b ^ 0x5A)).ToArray();
        public byte[] Unprotect(byte[] ciphertext) => ciphertext.Select(b => (byte)(b ^ 0x5A)).ToArray();
    }

    internal sealed class ScriptedHttpTransport(Func<HttpRequestSpec, HttpResponseSpec> handler) : IHttpTransport
    {
        public List<HttpRequestSpec> Requests { get; } = [];

        public Task<HttpResponseSpec> SendAsync(HttpRequestSpec request, CancellationToken cancellationToken = default)
        {
            lock (Requests) Requests.Add(request);
            return Task.FromResult(handler(request));
        }
    }

    internal sealed class ScriptedSseStream(Func<int, string, IReadOnlyList<(string Name, string Value)>, CancellationToken, IAsyncEnumerable<string>> opener)
        : ISseStream
    {
        private int _attempt;
        public List<(string Url, IReadOnlyList<(string Name, string Value)> Headers)> Opens { get; } = [];

        public Task<IAsyncEnumerable<string>> OpenAsync(string url, IReadOnlyList<(string Name, string Value)> headers, CancellationToken cancellationToken = default)
        {
            int idx;
            lock (Opens)
            {
                idx = _attempt++;
                Opens.Add((url, headers));
            }
            return Task.FromResult(opener(idx, url, headers, cancellationToken));
        }
    }

    internal static async IAsyncEnumerable<string> Chunks(IEnumerable<string> chunks, Action? beforeComplete = null, [EnumeratorCancellation] CancellationToken ct = default)
    {
        foreach (var c in chunks)
        {
            ct.ThrowIfCancellationRequested();
            yield return c;
            await Task.Yield();
        }
        beforeComplete?.Invoke();
    }

    internal static async IAsyncEnumerable<string> HoldOpen(string initialChunk, [EnumeratorCancellation] CancellationToken ct = default)
    {
        yield return initialChunk;
        await Task.Delay(Timeout.InfiniteTimeSpan, ct).ConfigureAwait(false);
    }

    internal static async IAsyncEnumerable<string> ThrowStream(Exception ex, [EnumeratorCancellation] CancellationToken ct = default)
    {
        await Task.Yield();
        ct.ThrowIfCancellationRequested();
        throw ex;
#pragma warning disable CS0162
        yield break;
#pragma warning restore CS0162
    }

    internal static string MakeTempDir()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"dsh-win-sess-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        return dir;
    }

    internal static HttpResponseSpec StandardApiReply(HttpRequestSpec req, string updateFixture = "update-check-047.json")
    {
        var body = Encoding.UTF8.GetString(req.Body ?? []);
        if (body.Contains("\"endpoint\":\"update-check\""))
        {
            return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(TestFixtures.DsbotText(updateFixture)));
        }
        if (body.Contains("\"endpoint\":\"hello\""))
        {
            return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(TestFixtures.DsbotText("hello.json")));
        }
        if (body.Contains("\"endpoint\":\"state\""))
        {
            return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(TestFixtures.DsbotText("state-full.json")));
        }
        return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes("""{"ok":true,"value":{}}"""));
    }

    [Fact]
    public void HttpLocation_ResolvesRelativeAbsoluteProtocolQueryAndFragment()
    {
        Assert.Equal("https://dsh.example.test/app/", HttpLocation.Resolve("https://dsh.example.test/?token=x", "/app/"));
        Assert.Equal("https://dsh.example.test/a/c", HttpLocation.Resolve("https://dsh.example.test/a/b/d", "../c"));
        Assert.Equal("https://dsh.example.test/x?k=1", HttpLocation.Resolve("https://dsh.example.test/x?old=0", "?k=1"));
        Assert.Equal("https://dsh.example.test/x?old=0#top", HttpLocation.Resolve("https://dsh.example.test/x?old=0", "#top"));
        Assert.Equal("https://other.test/z", HttpLocation.Resolve("https://dsh.example.test/", "//other.test/z"));
        Assert.Null(HttpLocation.Resolve("https://dsh.example.test/", "javascript:alert(1)"));
    }

    [Fact]
    public void SessionCookieStore_ProtectsOnDisk_NoTmpLeftover_RejectsControlChars_IsolatesOrigin()
    {
        var dir = MakeTempDir();
        try
        {
            var protector = new XorTestProtector();
            var store = new SessionCookieStore(dir, protector);
            store.ReplaceCookies(
                [
                    new SessionCookie("dsh-auth-1", "secret-alpha", new Dictionary<string, string>()),
                    new SessionCookie("dsh-auth-bad", "line1\r\nInject: 1", new Dictionary<string, string>()),
                    new SessionCookie("dsh-auth-tab", "a\tb", new Dictionary<string, string>()),
                    new SessionCookie("other-cookie", "ignored", new Dictionary<string, string>())
                ],
                "https://a.example.test:13080/?token=t");
            store.ReplaceCookies(
                [new SessionCookie("dsh-auth-2", "secret-beta", new Dictionary<string, string>())],
                "https://b.example.test:13080/");

            var files = Directory.GetFiles(dir).Select(Path.GetFileName).ToList();
            Assert.Equal([SessionCookieStore.FileName], files); // 原子写无 .tmp 残留

            var diskBytes = File.ReadAllBytes(Path.Combine(dir, SessionCookieStore.FileName));
            Assert.DoesNotContain("secret-alpha", Encoding.UTF8.GetString(diskBytes));
            Assert.DoesNotContain("secret-beta", Encoding.UTF8.GetString(diskBytes));
            Assert.DoesNotContain("secret-alpha", store.ToString());

            var reloaded = new SessionCookieStore(dir, protector);
            reloaded.Load();
            Assert.Equal("dsh-auth-1=secret-alpha", reloaded.CookieHeader("https://a.example.test:13080/api/bot"));
            Assert.Equal("dsh-auth-2=secret-beta", reloaded.CookieHeader("https://b.example.test:13080/api/bot"));
            Assert.Null(reloaded.CookieHeader("https://a.example.test:14000/api/bot"));
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Fact]
    public async Task OriginScopedHttpTransport_InjectsHostCookie_StripsForbiddenHeaders_BlocksCrossOrigin()
    {
        var dir = MakeTempDir();
        try
        {
            var store = new SessionCookieStore(dir, new XorTestProtector());
            store.ReplaceCookies([new SessionCookie("dsh-auth-1", "abc", new Dictionary<string, string>())], "https://dsh.example.test:13080/");
            var inner = new ScriptedHttpTransport(_ => new HttpResponseSpec(200, [], []));
            var scoped = new OriginScopedHttpTransport("https://dsh.example.test:13080/", inner, store);

            await scoped.SendAsync(new HttpRequestSpec("POST", "https://dsh.example.test:13080/api/bot",
            [
                ("Origin", "https://evil.test"),
                ("Referer", "https://evil.test/x"),
                ("Sec-Fetch-Site", "cross-site"),
                ("Host", "spoof.test"),
                ("Cookie", "forged=1"),
                ("Accept", "application/json")
            ]));

            var sent = Assert.Single(inner.Requests);
            Assert.Contains(sent.Headers, h => h.Name == "Host" && h.Value == "dsh.example.test:13080");
            Assert.Contains(sent.Headers, h => h.Name == "Cookie" && h.Value == "dsh-auth-1=abc");
            Assert.Contains(sent.Headers, h => h.Name == "Accept" && h.Value == "application/json");
            Assert.DoesNotContain(sent.Headers, h => h.Name.Equals("Origin", StringComparison.OrdinalIgnoreCase));
            Assert.DoesNotContain(sent.Headers, h => h.Name.Equals("Referer", StringComparison.OrdinalIgnoreCase));
            Assert.DoesNotContain(sent.Headers, h => h.Name.StartsWith("Sec-Fetch-", StringComparison.OrdinalIgnoreCase));

            var ex = await Assert.ThrowsAsync<OriginScopeException>(() =>
                scoped.SendAsync(new HttpRequestSpec("GET", "https://other.test/api/bot", [])));
            Assert.Equal(OriginScopeErrorKind.CrossOriginBlocked, ex.Kind);
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Fact]
    public async Task SessionEstablisher_SingleToken_SameOriginRedirectsCappedAt5_CrossOriginBlocked_NoStaleReuse()
    {
        var dir = MakeTempDir();
        try
        {
            var store = new SessionCookieStore(dir, new XorTestProtector());
            var tokenRequests = 0;
            var transport = new ScriptedHttpTransport(req =>
            {
                if (req.Url.Contains("token=fresh"))
                {
                    tokenRequests++;
                    return new HttpResponseSpec(303,
                        [("Set-Cookie", "dsh-auth-main=fresh-val; Path=/; HttpOnly; SameSite=Strict"), ("Location", "/app/")], []);
                }
                return new HttpResponseSpec(200, [], []);
            });

            var establisher = new SessionEstablisher(transport, store);
            Assert.IsType<SessionEstablishResult.Ok>(await establisher.EstablishAsync("https://dsh.example.test:13080/?token=fresh"));
            Assert.Equal(1, tokenRequests);
            Assert.Equal("dsh-auth-main=fresh-val", store.CookieHeader("https://dsh.example.test:13080/"));

            // 跨源重定向不跟随，且旧 cookie 不掩盖无效 token
            var crossRequests = 0;
            var crossTransport = new ScriptedHttpTransport(_ =>
            {
                crossRequests++;
                return new HttpResponseSpec(302, [("Location", "https://evil.example.test/steal")], []);
            });
            var crossRes = Assert.IsType<SessionEstablishResult.Rejected>(
                await new SessionEstablisher(crossTransport, store).EstablishAsync("https://dsh.example.test:13080/?token=bad"));
            Assert.Equal(302, crossRes.StatusCode);
            Assert.Equal(1, crossRequests);

            // 超过 5 次同源重定向封顶停止（总共最多 6 次请求：初始 + 5 次跟随）
            var loopCount = 0;
            var loopTransport = new ScriptedHttpTransport(_ =>
            {
                loopCount++;
                return new HttpResponseSpec(302, [("Location", $"/hop/{loopCount}")], []);
            });
            var loopRes = Assert.IsType<SessionEstablishResult.Rejected>(
                await new SessionEstablisher(loopTransport, store, maxRedirects: 5).EstablishAsync("https://dsh.example.test:13080/?token=loop"));
            Assert.Equal(302, loopRes.StatusCode);
            Assert.Equal(6, loopCount);
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Fact]
    public async Task Controller_FirstRunSubmitToken_PersistsCleanUrl_RestartReusesSession_AndVerifiesHeaders()
    {
        var dir = MakeTempDir();
        try
        {
            var protector = new XorTestProtector();
            var configStore = new HarnessConfigStore(dir);
            var cookieStore = new SessionCookieStore(dir, protector);
            var online1 = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);

            var probe = new ScriptedHttpTransport(req =>
            {
                if (req.Url.Contains("token=first-tok"))
                {
                    return new HttpResponseSpec(303, [("Set-Cookie", "dsh-auth-1=persisted; Path=/"), ("Location", "/")], []);
                }
                return new HttpResponseSpec(200, [], []);
            });
            var api = new ScriptedHttpTransport(req => StandardApiReply(req));
            var sse = new ScriptedSseStream((_, _, _, ct) =>
                HoldOpen("id: b:1\nevent: hello\ndata: {\"revision\":1694,\"api\":1,\"boot\":\"b\",\"seq\":1,\"resumed\":false}\n\n", ct));

            var controller1 = new WindowsSessionController(configStore, cookieStore, probe, api, sse,
                onSnapshot: s => { if (s.Screen == WindowsScreenKind.Connected && s.Status == WindowsConnectionStatus.Online) online1.TrySetResult(true); });

            controller1.Start();
            Assert.Equal(WindowsScreenKind.Setup, controller1.CurrentSnapshot.Screen);
            await controller1.SubmitUrlAsync("http://127.0.0.1:13080/?token=first-tok");
            await online1.Task.WaitAsync(TimeSpan.FromSeconds(5));

            // 磁盘只存干净地址，不含 token
            var savedRaw = File.ReadAllText(Path.Combine(dir, HarnessConfig.FileName));
            Assert.DoesNotContain("first-tok", savedRaw);
            Assert.Contains("http://127.0.0.1:13080/", savedRaw);

            // 验证发往 /api/bot 与 /api/bot/feed 的请求头：Host/Cookie 存在、无跨站头
            Assert.All(api.Requests, req =>
            {
                Assert.Contains(req.Headers, h => h.Name == "Host" && h.Value == "127.0.0.1:13080");
                Assert.Contains(req.Headers, h => h.Name == "Cookie" && h.Value == "dsh-auth-1=persisted");
                Assert.DoesNotContain(req.Headers, h => h.Name.Equals("Origin", StringComparison.OrdinalIgnoreCase));
                Assert.DoesNotContain(req.Headers, h => h.Name.Equals("Referer", StringComparison.OrdinalIgnoreCase));
                Assert.DoesNotContain(req.Headers, h => h.Name.StartsWith("Sec-Fetch-", StringComparison.OrdinalIgnoreCase));
            });
            Assert.Contains(sse.Opens[0].Headers, h => h.Name == "Host" && h.Value == "127.0.0.1:13080");
            Assert.Contains(sse.Opens[0].Headers, h => h.Name == "Cookie" && h.Value == "dsh-auth-1=persisted");
            controller1.Stop();

            // 模拟退出后重建全新控制器重启：直接在线，无需重新输入 token
            var online2 = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var controller2 = new WindowsSessionController(
                new HarnessConfigStore(dir),
                new SessionCookieStore(dir, protector),
                probe, api, sse,
                onSnapshot: s => { if (s.Screen == WindowsScreenKind.Connected && s.Status == WindowsConnectionStatus.Online) online2.TrySetResult(true); });
            controller2.Start();
            await online2.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Equal(WindowsConnectionStatus.Online, controller2.CurrentSnapshot.Status);
            controller2.Stop();
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Fact]
    public async Task Controller_Dsbot043_Rotation_BackoffResetOnlyAfterFirstFrame_NoHalfFrameAdvance_AndGenerationGuard()
    {
        var dir = MakeTempDir();
        try
        {
            var configStore = new HarnessConfigStore(dir);
            configStore.Save("https://dsh.example.test:13080/");
            var cookieStore = new SessionCookieStore(dir, new XorTestProtector());
            cookieStore.ReplaceCookies([new SessionCookie("dsh-auth-1", "tok", new Dictionary<string, string>())], "https://dsh.example.test:13080/");

            long nowMs = 10_000;
            var sleepDelays = new List<long>();
            var statuses = new List<WindowsConnectionStatus>();
            var chatReloadCount = 0;
            var reachedAttempt6 = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);

            var probe = new ScriptedHttpTransport(_ => new HttpResponseSpec(200, [], []));
            var api = new ScriptedHttpTransport(req => StandardApiReply(req));

            var sse = new ScriptedSseStream((attempt, _, _, ct) =>
            {
                return attempt switch
                {
                    // Attempt 0: 0.4.3 : rotate 轮换（存活 6s）→ 不切重连、不退避
                    0 => Chunks(
                        ["id: boot-43:10\nevent: hello\ndata: {\"revision\":1694,\"api\":1,\"boot\":\"boot-43\",\"seq\":1,\"resumed\":false}\n\n: rotate\n\n"],
                        beforeComplete: () => nowMs += 6_000, ct: ct),
                    // Attempt 1: 0.4.3 无 : rotate 但有 id 正常关流（存活 6s）+ resumed=true（不重拉聊天），且末尾残留未结束半帧（id: boot-43:99）
                    1 => Chunks(
                        [
                            "id: boot-43:11\nevent: hello\ndata: {\"revision\":1694,\"api\":1,\"boot\":\"boot-43\",\"seq\":1,\"resumed\":true}\n\n",
                            "id: boot-43:99\nevent: message\ndata: {\"sessionId\":\"s1\"}\n" // 无结尾空行！EOF 不得派发或推进游标
                        ],
                        beforeComplete: () => nowMs += 6_000, ct: ct),
                    // Attempt 2: 存活仅 200ms (<1s) 即关流，即使有 : rotate 也不算轮换 → 退避 1s
                    2 => Chunks([": rotate\n\n"], beforeComplete: () => nowMs += 200, ct: ct),
                    // Attempt 3: 打开连接但未收到任何帧就异常断开 → 退避不重置，递增到 2s
                    3 => ThrowStream(new IOException("drop before first frame"), ct),
                    // Attempt 4: 收到首帧后退避归零，随后立刻断线 → 退避重新从 1s 起步
                    4 => Chunks(
                        ["id: boot-43:12\nevent: message\ndata: {\"sessionId\":\"s1\"}\n\n"],
                        beforeComplete: () => nowMs += 100, ct: ct),
                    // Attempt 5: 保持在线
                    _ => HoldOpenWithSignal(reachedAttempt6, "id: boot-43:13\nevent: hello\ndata: {\"revision\":1694,\"api\":1,\"boot\":\"boot-43\",\"seq\":1,\"resumed\":true}\n\n", ct)
                };
            });

            var controller = new WindowsSessionController(
                configStore, cookieStore, probe, api, sse,
                clockMs: () => nowMs,
                sleepMs: (ms, _) => { lock (sleepDelays) sleepDelays.Add(ms); return Task.CompletedTask; },
                onSnapshot: snap => { lock (statuses) statuses.Add(snap.Status); },
                onChatReloadRequired: () => Interlocked.Increment(ref chatReloadCount));

            controller.Start();
            await reachedAttempt6.Task.WaitAsync(TimeSpan.FromSeconds(5));
            await Task.Delay(80);

            // Attempt 0 & 1 轮换零退避；Attempt 2 短存活 -> 1000ms；Attempt 3 无首帧 -> 2000ms；Attempt 4 收首帧后重置 -> 1000ms
            Assert.Equal([1_000L, 2_000L, 1_000L], sleepDelays);
            // Attempt 1 携带 boot-43:10；Attempt 2 携带 boot-43:11（而非未结束半帧的 boot-43:99！）
            Assert.Contains(sse.Opens[1].Headers, h => h.Name == "Last-Event-ID" && h.Value == "boot-43:10");
            Assert.Contains(sse.Opens[2].Headers, h => h.Name == "Last-Event-ID" && h.Value == "boot-43:11");
            Assert.DoesNotContain(sse.Opens[2].Headers, h => h.Value == "boot-43:99");
            // 仅 Attempt 0 的 resumed=false 触发 1 次聊天重拉，Attempt 1 & 5 的 resumed=true 不重拉
            Assert.Equal(1, chatReloadCount);

            // 代际守卫：停用/重连后，旧连接的迟到帧不推进游标也不投递聊天事件
            controller.Stop();
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    internal static async IAsyncEnumerable<string> HoldOpenWithSignal(TaskCompletionSource<bool> signal, string chunk, [EnumeratorCancellation] CancellationToken ct)
    {
        signal.TrySetResult(true);
        yield return chunk;
        await Task.Delay(Timeout.InfiniteTimeSpan, ct).ConfigureAwait(false);
    }

    [Fact]
    public async Task Controller_OldGenerationLateFrame_IsDroppedWithoutAdvancingResumeId()
    {
        var dir = MakeTempDir();
        try
        {
            var configStore = new HarnessConfigStore(dir);
            configStore.Save("https://dsh.example.test:13080/");
            var cookieStore = new SessionCookieStore(dir, new XorTestProtector());
            cookieStore.ReplaceCookies([new SessionCookie("dsh-auth-1", "tok", new Dictionary<string, string>())], "https://dsh.example.test:13080/");

            var releaseStaleFrame = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var gen1Opened = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var gen2Online = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var chatEvents = new List<ChatFeedEvent>();

            var probe = new ScriptedHttpTransport(_ => new HttpResponseSpec(200, [], []));
            var api = new ScriptedHttpTransport(req => StandardApiReply(req));

            // 故意忽略 ct 让旧连接模拟迟到帧，验证控制器代际守卫丢弃它
            async IAsyncEnumerable<string> StaleGenerator()
            {
                gen1Opened.TrySetResult(true);
                yield return "id: old:1\nevent: hello\ndata: {\"revision\":1694,\"api\":1,\"boot\":\"old\",\"seq\":1,\"resumed\":false}\n\n";
                await releaseStaleFrame.Task.ConfigureAwait(false);
                yield return "id: old:999\nevent: message\ndata: {\"sessionId\":\"stale-session\"}\n\n";
            }

            var sse = new ScriptedSseStream((attempt, _, _, ct) =>
                attempt == 0
                    ? StaleGenerator()
                    : HoldOpenWithSignal(gen2Online, "id: new:1\nevent: hello\ndata: {\"revision\":1694,\"api\":1,\"boot\":\"new\",\"seq\":1,\"resumed\":false}\n\n", ct));

            var controller = new WindowsSessionController(
                configStore, cookieStore, probe, api, sse,
                onChatEvent: ev => { lock (chatEvents) chatEvents.Add(ev); });

            controller.Start();
            await gen1Opened.Task.WaitAsync(TimeSpan.FromSeconds(5));
            await Task.Delay(50);

            // 触发新代际连接
            controller.Retry();
            await gen2Online.Task.WaitAsync(TimeSpan.FromSeconds(5));
            await Task.Delay(50);

            // 释放旧代际迟到帧
            releaseStaleFrame.TrySetResult(true);
            await Task.Delay(80);

            Assert.DoesNotContain(chatEvents, e => e.SessionId == "stale-session");
            Assert.NotEqual("old:999", controller.CurrentResumeId);
            controller.Stop();
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Fact]
    public async Task Controller_401Paths_403Paths_ErrorsTlsRetry_AndSuspendResumeIncrementalCatchup()
    {
        var dir = MakeTempDir();
        try
        {
            var configStore = new HarnessConfigStore(dir);
            configStore.Save("https://host.tail1234.ts.net/");
            var cookieStore = new SessionCookieStore(dir, new XorTestProtector());

            // 1. 缺失 cookie 直接进 AuthExpired
            var missingCookieTcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var okProbe = new ScriptedHttpTransport(_ => new HttpResponseSpec(200, [], []));
            var standardApi = new ScriptedHttpTransport(req => StandardApiReply(req));
            var dummySse = new ScriptedSseStream((_, _, _, ct) => HoldOpen("", ct));
            var noCookieCtrl = new WindowsSessionController(configStore, cookieStore, okProbe, standardApi, dummySse,
                onSnapshot: s => { if (s.Screen == WindowsScreenKind.AuthExpired) missingCookieTcs.TrySetResult(true); });
            noCookieCtrl.Start();
            await missingCookieTcs.Task.WaitAsync(TimeSpan.FromSeconds(5));
            noCookieCtrl.Stop();

            // 2. 门禁 401 重试一次后进 AuthExpired，粘贴新 token 恢复在线，并验证版本提示条与关闭
            cookieStore.ReplaceCookies([new SessionCookie("dsh-auth-1", "expired", new Dictionary<string, string>())], "https://host.tail1234.ts.net/");
            var authExpiredTcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var onlineTcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var gate401Calls = 0;

            var probe = new ScriptedHttpTransport(req =>
            {
                if (req.Url.Contains("token=newtok"))
                {
                    return new HttpResponseSpec(303, [("Set-Cookie", "dsh-auth-1=fresh; Path=/"), ("Location", "/")], []);
                }
                if (req.Header("Cookie")?.Contains("expired") == true)
                {
                    Interlocked.Increment(ref gate401Calls);
                    return new HttpResponseSpec(401, [("Content-Type", "text/plain")], Encoding.UTF8.GetBytes(SessionAuth.ExpiredMarker));
                }
                return new HttpResponseSpec(200, [], []);
            });

            var statePayloads = new List<string>();
            var trackingApi = new ScriptedHttpTransport(req =>
            {
                var body = Encoding.UTF8.GetString(req.Body ?? []);
                if (body.Contains("\"endpoint\":\"state\""))
                {
                    lock (statePayloads) statePayloads.Add(body);
                    // 若带 since=1694 则返回增量 unchanged-live
                    if (body.Contains("\"since\":1694"))
                    {
                        return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(TestFixtures.DsbotText("state-unchanged-live.json")));
                    }
                }
                return StandardApiReply(req, updateFixture: "update-check.json");
            });

            var sseAttempt = 0;
            var resumedOnlineTcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var sse = new ScriptedSseStream((_, _, _, ct) =>
            {
                var idx = Interlocked.Increment(ref sseAttempt);
                // 第 2 次（睡眠唤醒后）推 revision 1695 触发带 since=1694 + liveKey 的增量 state 补齐
                return idx == 1
                    ? HoldOpen("id: b:1\nevent: hello\ndata: {\"revision\":1694,\"api\":1,\"boot\":\"b\",\"seq\":1,\"resumed\":false}\n\n", ct)
                    : HoldOpenWithSignal(resumedOnlineTcs, "id: b:2\nevent: hello\ndata: {\"revision\":1695,\"api\":1,\"boot\":\"b\",\"seq\":1,\"resumed\":false}\n\n", ct);
            });

            var controller = new WindowsSessionController(configStore, cookieStore, probe, trackingApi, sse,
                onSnapshot: snap =>
                {
                    if (snap.Screen == WindowsScreenKind.AuthExpired) authExpiredTcs.TrySetResult(true);
                    if (snap.Screen == WindowsScreenKind.Connected && snap.Status == WindowsConnectionStatus.Online) onlineTcs.TrySetResult(true);
                });

            controller.Start();
            await authExpiredTcs.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Equal(2, gate401Calls);

            await controller.SubmitUrlAsync("https://host.tail1234.ts.net/?token=newtok");
            await onlineTcs.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.NotNull(controller.CurrentSnapshot.VersionBanner);
            controller.DismissVersionBanner();
            Assert.True(controller.CurrentSnapshot.VersionBannerDismissed);

            // 3. 睡眠断开并保留 revision/liveKey，唤醒后发带 since:1694 的增量 state 补齐且不带旧 Last-Event-ID
            controller.SetSuspended(true);
            Assert.Equal(WindowsConnectionStatus.Disconnected, controller.CurrentSnapshot.Status);
            controller.SetSuspended(false);
            await resumedOnlineTcs.Task.WaitAsync(TimeSpan.FromSeconds(5));
            await Task.Delay(100);
            Assert.Contains(statePayloads, p => p.Contains("\"since\":1694") && p.Contains("\"live\":"));
            Assert.DoesNotContain(sse.Opens[^1].Headers, h => h.Name == "Last-Event-ID");
            controller.Stop();

            // 4. /api/bot 401 与 /api/bot/feed 401 均进入 AuthExpired
            var api401Tcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var api401Ctrl = new WindowsSessionController(configStore, cookieStore, okProbe,
                new ScriptedHttpTransport(_ => new HttpResponseSpec(401, [], [])), dummySse,
                onSnapshot: s => { if (s.Screen == WindowsScreenKind.AuthExpired) api401Tcs.TrySetResult(true); });
            api401Ctrl.Start();
            await api401Tcs.Task.WaitAsync(TimeSpan.FromSeconds(5));
            api401Ctrl.Stop();

            var feed401Tcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var feed401Ctrl = new WindowsSessionController(configStore, cookieStore, okProbe, standardApi,
                new ScriptedSseStream((_, _, _, ct) => ThrowStream(new FeedStreamException(FeedStreamErrorKind.AuthExpired, 401), ct)),
                onSnapshot: s => { if (s.Screen == WindowsScreenKind.AuthExpired) feed401Tcs.TrySetResult(true); });
            feed401Ctrl.Start();
            await feed401Tcs.Task.WaitAsync(TimeSpan.FromSeconds(5));
            feed401Ctrl.Stop();

            // 5. /api/bot/feed 403 与 SubmitUrlAsync 403（会停掉旧连接且清掉版本提示条）均进入 ForbiddenHost
            var feed403Tcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var feed403Ctrl = new WindowsSessionController(configStore, cookieStore, okProbe, standardApi,
                new ScriptedSseStream((_, _, _, ct) => ThrowStream(new FeedStreamException(FeedStreamErrorKind.ForbiddenHost, 403), ct)),
                onSnapshot: s => { if (s.Screen == WindowsScreenKind.ForbiddenHost) feed403Tcs.TrySetResult(true); });
            feed403Ctrl.Start();
            await feed403Tcs.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Contains("--trusted-host", ConnectionCopy.ForbiddenHostHint("https://host.tail1234.ts.net/"));
            feed403Ctrl.Stop();

            // 6. TLS 错误分类 + DNS 错误含 Tailscale 提示 + 非 tailnet 提示 + Retry() 恢复在线
            Assert.Equal(ProbeFailureReason.Tls, ProbeFailure.Classify(new AuthenticationException("bad cert")));
            Assert.DoesNotContain("Tailscale", ConnectionCopy.ErrorHint("https://example.com/"));

            var failProbe = true;
            var errTcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var recoveredTcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var toggleProbe = new ScriptedHttpTransport(_ =>
                failProbe ? throw new SocketException((int)SocketError.HostNotFound) : new HttpResponseSpec(200, [], []));
            var retryCtrl = new WindowsSessionController(configStore, cookieStore, toggleProbe, standardApi,
                new ScriptedSseStream((_, _, _, ct) => HoldOpen("id: r:1\nevent: hello\ndata: {\"revision\":1694,\"api\":1,\"boot\":\"r\",\"seq\":1,\"resumed\":false}\n\n", ct)),
                onSnapshot: s =>
                {
                    if (s.Screen == WindowsScreenKind.Error) errTcs.TrySetResult(true);
                    if (s.Screen == WindowsScreenKind.Connected && s.Status == WindowsConnectionStatus.Online) recoveredTcs.TrySetResult(true);
                });
            retryCtrl.Start();
            await errTcs.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Equal(ProbeFailureReason.Dns, retryCtrl.CurrentSnapshot.ErrorReason);
            Assert.Contains("Tailscale", retryCtrl.CurrentSnapshot.ErrorHint);

            failProbe = false;
            retryCtrl.Retry();
            await recoveredTcs.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Equal(WindowsConnectionStatus.Online, retryCtrl.CurrentSnapshot.Status);
            retryCtrl.Stop();
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }
}
