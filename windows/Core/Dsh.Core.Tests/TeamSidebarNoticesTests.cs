using System.Runtime.CompilerServices;
using System.Text;
using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class TeamSidebarNoticesTests
{
    private sealed class XorProtector : ICookieProtector
    {
        public byte[] Protect(byte[] plaintext) => plaintext.Select(b => (byte)(b ^ 0x22)).ToArray();
        public byte[] Unprotect(byte[] ciphertext) => ciphertext.Select(b => (byte)(b ^ 0x22)).ToArray();
    }

    private sealed class FakeHttp(Func<HttpRequestSpec, HttpResponseSpec> handler) : IHttpTransport
    {
        public Task<HttpResponseSpec> SendAsync(HttpRequestSpec request, CancellationToken cancellationToken = default)
            => Task.FromResult(handler(request));
    }

    private sealed class FakeSse(Func<int, CancellationToken, IAsyncEnumerable<string>> opener) : ISseStream
    {
        private int _n;
        public Task<IAsyncEnumerable<string>> OpenAsync(string url, IReadOnlyList<(string Name, string Value)> headers, CancellationToken cancellationToken = default)
            => Task.FromResult(opener(Interlocked.Increment(ref _n), cancellationToken));
    }

    private static string MakeTempDir()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"dsh-sidebar-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        return dir;
    }

    [Fact]
    public void ReadState_SeedMonotonicHostIsolation_AndAtomicStore()
    {
        var dir = MakeTempDir();
        try
        {
            var store = new ReadStateStore(dir);
            var rs = store.Load();
            Assert.False(rs.Knows("host-a"));

            // 首次打底防满屏未读，二次 seed 不覆盖
            rs = rs.Seed("host-a", [new("bot-1", 1000L), new("bot-2", 2000L)]);
            Assert.True(rs.Knows("host-a"));
            Assert.False(rs.IsUnread("host-a", "bot-1", 1000L, open: false));
            Assert.True(rs.IsUnread("host-a", "bot-1", 1500L, open: false));
            Assert.False(rs.IsUnread("host-a", "bot-1", 1500L, open: true)); // 打开中不算未读

            // 单调前移，倒退忽略
            rs = rs.Mark("host-a", "bot-1", 1500L);
            rs = rs.Mark("host-a", "bot-1", 1200L);
            Assert.Equal(1500L, rs.SeenAt("host-a", "bot-1"));
            Assert.Equal(0L, rs.SeenAt("host-b", "bot-1")); // 跨主机隔离

            store.Save(rs);
            var reloaded = store.Load();
            Assert.Equal(1500L, reloaded.SeenAt("host-a", "bot-1"));
            Assert.Equal(2000L, reloaded.SeenAt("host-a", "bot-2"));

            // 损坏文件容错回空
            File.WriteAllText(Path.Combine(dir, ReadState.FileName), "{corrupt");
            Assert.False(store.Load().Knows("host-a"));
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Fact]
    public void NativePrefs_RoundTripAndCorruptFallback()
    {
        var dir = MakeTempDir();
        try
        {
            var store = new NativePrefsStore(dir);
            var def = store.Load();
            Assert.True(def.NoticeBannerEnabled);
            Assert.Null(def.LastChatId);

            store.Save(new NativePrefs(NoticeBannerEnabled: false, LastChatId: "bot-main", ThemeMode: "dark", LanguageMode: "en"));
            var loaded = store.Load();
            Assert.False(loaded.NoticeBannerEnabled);
            Assert.Equal("bot-main", loaded.LastChatId);
            Assert.Equal("dark", loaded.ThemeMode);
            Assert.Equal("en", loaded.LanguageMode);

            File.WriteAllText(Path.Combine(dir, NativePrefs.FileName), "not-json");
            Assert.True(store.Load().NoticeBannerEnabled);
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Fact]
    public void NativePrefs_IgnoresTheRetiredOfficeToggleKey()
    {
        // 像素办公室已下线（windows-pixel-retire）：旧机器的 prefs.json 里可能还留着 pixelOfficeEnabled，
        // 读取时无害忽略、其余偏好照常读出，下次保存不再写出该键
        var dir = MakeTempDir();
        try
        {
            var store = new NativePrefsStore(dir);
            foreach (var legacy in new[] { "true", "false" })
            {
                File.WriteAllText(
                    Path.Combine(dir, NativePrefs.FileName),
                    $$"""{"noticeBannerEnabled": false, "lastChatId": "bot-main", "themeMode": "dark", "languageMode": "en", "pixelOfficeEnabled": {{legacy}}}""");
                var loaded = store.Load();
                Assert.Equal(new NativePrefs(NoticeBannerEnabled: false, LastChatId: "bot-main", ThemeMode: "dark", LanguageMode: "en"), loaded);

                store.Save(loaded);
                var saved = File.ReadAllText(Path.Combine(dir, NativePrefs.FileName));
                Assert.DoesNotContain("pixelOfficeEnabled", saved);
                Assert.Equal(loaded, store.Load());
            }
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Fact]
    public void NoticeCursor_AndNeedsYouSummary_FromRealFixtures()
    {
        var cursor = new NoticeCursor();
        Assert.IsType<NoticeCursor.HelloAction.None>(cursor.OnHello("boot-1", 5));
        // 同 boot 新 seq -> Fill
        var fill = Assert.IsType<NoticeCursor.HelloAction.Fill>(cursor.OnHello("boot-1", 8));
        Assert.Equal("boot-1", fill.Boot);
        Assert.Equal(5, fill.Since);
        // 实时 notice 去重
        var n6 = new Notices.Notice(6, 100, "b1", "Bot1", "message", null, null, null, "hello");
        Assert.True(cursor.OnLiveNotice(n6));
        Assert.False(cursor.OnLiveNotice(n6));
        // boot 变化 -> Reset
        Assert.IsType<NoticeCursor.HelloAction.Reset>(cursor.OnHello("boot-2", 1));

        // NeedsYou 汇总
        var stateJson = """
            {
              "revision": 10,
              "bots": [{"id":"b1","name":"Alpha","sessionId":"s1"}],
              "rooms": [{"id":"r1","name":"Group1","sessionId":"rs1","members":["b1"]}],
              "work": {"approvals":[{"id":"a1","botId":"b1","tool":"bash","answerable":true}]},
              "questions": {"s1":{"botId":"b1","question":"Pick?"}},
              "views": {"rs1":{"title":"Chart"}},
              "secretRequests": {"b1":[{"id":"sec1","name":"API_KEY","status":"pending"}]}
            }
            """;
        var state = DsbotModels.DecodeState(DshJson.Parse(stateJson)!)!;
        var summary = NeedsYou.Collect(state);
        Assert.Equal(4, summary.TotalCount);
        Assert.Equal(4, summary.Sections.Count);
    }

    [Fact]
    public async Task Controller_NoticeBanner_EmitsForNonCurrent_SuppressesCurrentAndDisabled()
    {
        var dir = MakeTempDir();
        try
        {
            var cfg = new HarnessConfigStore(dir);
            cfg.Save("http://127.0.0.1:13080/");
            var cookies = new SessionCookieStore(dir, new XorProtector());
            cookies.ReplaceCookies([new SessionCookie("dsh-auth-1", "ok", new Dictionary<string, string>())], "http://127.0.0.1:13080/");

            var noticesOn = true;
            var banners = new List<NoticeBanner>();
            var gotBanner = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);

            async IAsyncEnumerable<string> StreamNotices([EnumeratorCancellation] CancellationToken ct)
            {
                yield return "id: b:1\nevent: hello\ndata: {\"revision\":1694,\"api\":1,\"boot\":\"b1\",\"seq\":1,\"resumed\":false}\n\n";
                await Task.Delay(30, ct);
                // 当前打开 b-open -> 抑制
                yield return "id: b:2\nevent: notice\ndata: {\"seq\":2,\"botId\":\"b-open\",\"name\":\"OpenBot\",\"kind\":\"message\",\"text\":\"ignored\"}\n\n";
                await Task.Delay(30, ct);
                // 非当前 b-other -> 弹出横幅
                yield return "id: b:3\nevent: notice\ndata: {\"seq\":3,\"botId\":\"b-other\",\"name\":\"OtherBot\",\"kind\":\"question\",\"text\":\"Need answer\"}\n\n";
                await Task.Delay(Timeout.InfiniteTimeSpan, ct);
            }

            var probe = new FakeHttp(_ => new HttpResponseSpec(200, [], []));
            var api = new FakeHttp(req =>
            {
                var body = Encoding.UTF8.GetString(req.Body ?? []);
                if (body.Contains("\"endpoint\":\"update-check\""))
                    return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(TestFixtures.DsbotText("update-check-047.json")));
                if (body.Contains("\"endpoint\":\"hello\""))
                    return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(TestFixtures.DsbotText("hello.json")));
                return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(TestFixtures.DsbotText("state-full.json")));
            });

            var controller = new WindowsSessionController(
                cfg, cookies, probe, api,
                new FakeSse((_, ct) => StreamNotices(ct)),
                noticesEnabled: () => noticesOn,
                onSnapshot: s =>
                {
                    if (s.NoticeBanner is { } b)
                    {
                        lock (banners) banners.Add(b);
                        gotBanner.TrySetResult(true);
                    }
                });

            controller.SetCurrentTarget("b-open");
            controller.Start();
            await gotBanner.Task.WaitAsync(TimeSpan.FromSeconds(5));

            var banner = Assert.Single(banners);
            Assert.Equal("b-other", banner.Target);
            Assert.Contains("OtherBot", banner.Text);
            Assert.Contains("Need answer", banner.Text);

            controller.DismissNotice(banner.Id);
            Assert.Null(controller.CurrentSnapshot.NoticeBanner);
            controller.Stop();
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }
}
