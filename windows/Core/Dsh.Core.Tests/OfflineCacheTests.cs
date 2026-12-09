using System.Text;
using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

/// <summary>
/// 内存版离线缓存存储（xUnit 用）。<see cref="FailNext"/> 让下一次写入抛出指定异常，
/// 用来验证策略层吞掉存储异常、不影响在线读取。
/// </summary>
internal sealed class MemoryOfflineCacheStore : IOfflineCacheStore
{
    private readonly object _lock = new();
    private readonly Dictionary<string, (string Origin, string Endpoint, string Body, long TimeMs, long Seq)> _responses = [];
    private long _seq;
    private readonly Dictionary<string, (string Json, long TimeMs)> _states = [];

    public Exception? FailNext { get; set; }

    public void PutResponse(string key, string origin, string endpoint, string bodyText, long timeMs)
    {
        Exception? boom;
        lock (_lock)
        {
            boom = FailNext;
            FailNext = null;
        }
        if (boom is not null) throw boom;
        lock (_lock) _responses[key] = (origin, endpoint, bodyText, timeMs, ++_seq);
    }

    public string? GetResponse(string key)
    {
        lock (_lock) return _responses.TryGetValue(key, out var entry) ? entry.Body : null;
    }

    public IReadOnlyList<OfflineCacheEntry> Entries(string origin)
    {
        lock (_lock)
        {
            return _responses
                .Where(kv => kv.Value.Origin == origin)
                // 与 SQLite 存储一致：按写入时间、同一时刻按写入先后
                .OrderBy(kv => kv.Value.TimeMs).ThenBy(kv => kv.Value.Seq)
                .Select(kv => new OfflineCacheEntry(kv.Key, kv.Value.TimeMs, OfflineCache.ByteCount(kv.Value.Body)))
                .ToList();
        }
    }

    public void DeleteResponses(IReadOnlyList<string> keys)
    {
        lock (_lock)
        {
            foreach (var key in keys) _responses.Remove(key);
        }
    }

    public void PutState(string origin, string stateJson, long timeMs)
    {
        lock (_lock) _states[origin] = (stateJson, timeMs);
    }

    public string? GetState(string origin)
    {
        lock (_lock) return _states.TryGetValue(origin, out var entry) ? entry.Json : null;
    }

    public void PurgeOtherOrigins(string keep)
    {
        lock (_lock)
        {
            foreach (var key in _responses.Where(kv => kv.Value.Origin != keep).Select(kv => kv.Key).ToList())
            {
                _responses.Remove(key);
            }
            foreach (var origin in _states.Keys.Where(o => o != keep).ToList())
            {
                _states.Remove(origin);
            }
        }
    }
}

/// <summary>offline-viewing：离线缓存策略（可缓存范围、回退条件、缓存键、上限淘汰、按源隔离）。</summary>
public sealed class OfflineCacheTests
{
    private const string ChatBody = """{"ok":true,"value":{"sessionId":"s1","messages":[{"seq":1,"text":"hello"}]}}""";

    private static string N(int i) => "{\"n\":" + i + "}";

    private static DsbotApi.Result.Ok Ok(string body) =>
        DsbotApi.ParseResponse(200, body) as DsbotApi.Result.Ok ?? throw new InvalidOperationException();

    [Fact]
    public void Origin_StripsPathQueryAndToken_AndRejectsUnparsableUrls()
    {
        var cache = new OfflineCache(new MemoryOfflineCacheStore());
        Assert.Equal("https://h.example.test:13080", cache.OriginOf("https://h.example.test:13080/?token=secret#frag"));
        Assert.Equal("http://127.0.0.1:13090", cache.OriginOf("http://127.0.0.1:13090"));
        Assert.Equal("https://h.example.test", cache.OriginOf("https://h.example.test:443/"));
        Assert.Null(cache.OriginOf("ftp://h.example.test/"));
        Assert.Null(cache.OriginOf("not a url"));
        Assert.Null(cache.OriginOf(null));
        Assert.Null(cache.OriginOf("   "));
    }

    [Fact]
    public void CacheKey_CombinesOriginEndpointAndPayload()
    {
        var key = OfflineCache.CacheKey("http://a:1", "chat", """{"botId":"b1"}""");
        Assert.Equal("""http://a:1|chat|{"botId":"b1"}""", key);
        Assert.NotEqual(key, OfflineCache.CacheKey("http://a:2", "chat", """{"botId":"b1"}"""));
        Assert.NotEqual(key, OfflineCache.CacheKey("http://a:1", "room-chat", """{"botId":"b1"}"""));
        Assert.NotEqual(key, OfflineCache.CacheKey("http://a:1", "chat", """{"botId":"b2"}"""));
    }

    [Fact]
    public void OnlyChatReadsAreCacheable_WritesAndStateAreNot()
    {
        foreach (var endpoint in new[] { "chat", "agent-chat", "room-chat", "earlier" })
        {
            Assert.True(OfflineCache.IsCacheable(endpoint));
        }
        foreach (var endpoint in new[] { "send", "state", "stop-member-work", "image", "file-download", "CHAT", "" })
        {
            Assert.False(OfflineCache.IsCacheable(endpoint));
        }
    }

    [Fact]
    public void NetworkFailure_MeansNoHttpStatus_AtAll()
    {
        Assert.True(OfflineCache.IsNetworkFailure(new DsbotApi.Result.Failure(null, DsbotApi.Reason.Network)));
        // 有状态码的 HTTP 失败、会话失效、Host 未受信任与业务错误都不算网络失败
        Assert.False(OfflineCache.IsNetworkFailure(new DsbotApi.Result.Failure(500, DsbotApi.Reason.Network)));
        Assert.False(OfflineCache.IsNetworkFailure(new DsbotApi.Result.Failure(401, DsbotApi.Reason.AuthExpired)));
        Assert.False(OfflineCache.IsNetworkFailure(new DsbotApi.Result.Failure(403, DsbotApi.Reason.ForbiddenHost)));
        Assert.False(OfflineCache.IsNetworkFailure(new DsbotApi.Result.BotError("bot/not-found", "nope")));
        Assert.False(OfflineCache.IsNetworkFailure(Ok(ChatBody)));
    }

    [Fact]
    public void RecordResponse_StoresRawBody_OnlyForSuccessfulCacheableReads()
    {
        var store = new MemoryOfflineCacheStore();
        var cache = new OfflineCache(store, clockMs: () => 42);
        const string origin = "http://a:1";

        cache.RecordResponse(origin, "chat", """{"botId":"b1"}""", Ok(ChatBody), ChatBody);
        Assert.Equal(ChatBody, store.GetResponse(OfflineCache.CacheKey(origin, "chat", """{"botId":"b1"}""")));
        Assert.Equal(42, Assert.Single(store.Entries(origin)).TimeMs);

        // 写操作、失败结果、没有原文、没有源：都不写
        cache.RecordResponse(origin, "send", "{}", Ok("""{"ok":true,"value":{}}"""), """{"ok":true,"value":{}}""");
        cache.RecordResponse(origin, "chat", """{"botId":"b2"}""", new DsbotApi.Result.Failure(null, DsbotApi.Reason.Network), null);
        cache.RecordResponse(origin, "chat", """{"botId":"b3"}""", new DsbotApi.Result.BotError("bot/not-found", "x"), """{"ok":false}""");
        cache.RecordResponse(origin, "chat", """{"botId":"b4"}""", Ok(ChatBody), null);
        cache.RecordResponse(null, "chat", """{"botId":"b5"}""", Ok(ChatBody), ChatBody);
        Assert.Single(store.Entries(origin));
    }

    [Fact]
    public void Fallback_ReturnsCachedSuccess_OnlyForNetworkFailuresOfCacheableReads()
    {
        var store = new MemoryOfflineCacheStore();
        var cache = new OfflineCache(store);
        const string origin = "http://a:1";
        const string payload = """{"botId":"b1"}""";
        cache.RecordResponse(origin, "chat", payload, Ok(ChatBody), ChatBody);

        var networkFailure = new DsbotApi.Result.Failure(null, DsbotApi.Reason.Network);
        var fallback = cache.Fallback(origin, "chat", payload, networkFailure);
        Assert.Equal(DshJson.Encode(Ok(ChatBody).Value), DshJson.Encode(Assert.IsType<DsbotApi.Result.Ok>(fallback).Value));

        // 同一键的其它失败原样返回，绝不拿缓存顶替
        Assert.Equal(new DsbotApi.Result.Failure(500, DsbotApi.Reason.Network),
            cache.Fallback(origin, "chat", payload, new DsbotApi.Result.Failure(500, DsbotApi.Reason.Network)));
        var authExpired = new DsbotApi.Result.Failure(401, DsbotApi.Reason.AuthExpired);
        Assert.Equal(authExpired, cache.Fallback(origin, "chat", payload, authExpired));
        var forbidden = new DsbotApi.Result.Failure(403, DsbotApi.Reason.ForbiddenHost);
        Assert.Equal(forbidden, cache.Fallback(origin, "chat", payload, forbidden));
        var botError = new DsbotApi.Result.BotError("bot/not-found", "nope");
        Assert.Equal(botError, cache.Fallback(origin, "chat", payload, botError));

        // 没缓存的键、不可缓存的端点、没有源：仍是原结果
        Assert.Same(networkFailure, cache.Fallback(origin, "chat", """{"botId":"other"}""", networkFailure));
        Assert.Same(networkFailure, cache.Fallback(origin, "send", payload, networkFailure));
        Assert.Same(networkFailure, cache.Fallback(null, "chat", payload, networkFailure));

        // 即使库里混进了写操作的应答（写入侧本不该存），写操作也绝不回退
        store.PutResponse(OfflineCache.CacheKey(origin, "send", payload), origin, "send", ChatBody, 9);
        Assert.Same(networkFailure, cache.Fallback(origin, "send", payload, networkFailure));

        // 成功的结果不需要回退
        var success = Ok(ChatBody);
        Assert.Same(success, cache.Fallback(origin, "chat", payload, success));
    }

    [Fact]
    public void Fallback_IgnoresCorruptedCacheEntry()
    {
        var store = new MemoryOfflineCacheStore();
        const string origin = "http://a:1";
        const string payload = "{}";
        store.PutResponse(OfflineCache.CacheKey(origin, "room-chat", payload), origin, "room-chat", "not json", 1);
        var networkFailure = new DsbotApi.Result.Failure(null, DsbotApi.Reason.Network);
        Assert.Same(networkFailure, new OfflineCache(store).Fallback(origin, "room-chat", payload, networkFailure));
    }

    [Fact]
    public void Eviction_DropsOldestFirst_WhenEntryCountExceedsLimit_AndKeepsTheNewest()
    {
        var store = new MemoryOfflineCacheStore();
        long now = 0;
        var cache = new OfflineCache(store, new OfflineCacheLimits(MaxEntries: 3, MaxBytes: 1_000_000), clockMs: () => now);
        for (var i = 0; i < 5; i++)
        {
            now = i + 1;
            cache.RecordResponse("http://a:1", "chat", N(i), Ok(ChatBody), ChatBody);
        }
        var remaining = store.Entries("http://a:1").Select(e => e.Key).ToList();
        Assert.Equal(3, remaining.Count);
        Assert.Contains(OfflineCache.CacheKey("http://a:1", "chat", N(4)), remaining);
        Assert.DoesNotContain(OfflineCache.CacheKey("http://a:1", "chat", N(0)), remaining);

        // 上限按源各自计：另一个源的条目不占额度、也不被淘汰
        now = 99;
        cache.RecordResponse("http://b:1", "chat", N(0), Ok(ChatBody), ChatBody);
        Assert.Single(store.Entries("http://b:1"));
    }

    [Fact]
    public void Eviction_DropsOldestUntilUnderByteLimit_ButNeverTheEntryJustWritten()
    {
        var store = new MemoryOfflineCacheStore();
        var body = """{"ok":true,"value":{"text":"0123456789"}}""";
        var bytes = OfflineCache.ByteCount(body);
        Assert.Equal(41, bytes);
        const string origin = "http://a:1";
        var roomy = new OfflineCache(store, new OfflineCacheLimits(MaxEntries: 100, MaxBytes: 5 * bytes));
        for (var i = 0; i < 5; i++)
        {
            roomy.RecordResponse(origin, "chat", N(i), Ok(body), body);
        }
        // 正好等于上限：5 条全在
        Assert.Equal(5, store.Entries(origin).Count);

        // 上限只容得下 2 条：再写一条就从最旧的删起，剩下最新两条
        var tight = new OfflineCache(store, new OfflineCacheLimits(MaxEntries: 100, MaxBytes: 2 * bytes + 10));
        tight.RecordResponse(origin, "chat", N(5), Ok(body), body);
        Assert.Equal(
            [OfflineCache.CacheKey(origin, "chat", N(4)), OfflineCache.CacheKey(origin, "chat", N(5))],
            store.Entries(origin).Select(e => e.Key).ToList());

        // 刚写入的那条自己就超过上限：更旧的照样淘汰，它自己保留
        var huge = """{"ok":true,"value":{"text":"0123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789"}}""";
        tight.RecordResponse(origin, "chat", N(6), Ok(huge), huge);
        Assert.Equal([OfflineCache.CacheKey(origin, "chat", N(6))], store.Entries(origin).Select(e => e.Key).ToList());
    }

    [Fact]
    public void State_IsSavedAndLoadedWhole_PerOrigin_AndOnlyForValidEnvelopes()
    {
        var store = new MemoryOfflineCacheStore();
        var cache = new OfflineCache(store);
        cache.SaveState("http://a:1", TestFixtures.DsbotText("state-full.json"));
        cache.SaveState("http://b:1", TestFixtures.DsbotText("state-full.json"));
        Assert.Equal(TestFixtures.DsbotText("state-full.json"), cache.LoadState("http://a:1"));

        // 非成功信封、空内容、没有源：不写
        cache.SaveState("http://c:1", """{"ok":false,"error":{"code":"x"}}""");
        cache.SaveState("http://c:1", "not json");
        cache.SaveState("http://d:1", "  ");
        cache.SaveState(null, TestFixtures.DsbotText("state-full.json"));
        Assert.Null(cache.LoadState("http://c:1"));
        Assert.Null(cache.LoadState("http://d:1"));
        Assert.Null(cache.LoadState(null));
        Assert.Null(cache.LoadState("http://never:1"));
    }

    [Fact]
    public void PurgeOtherOrigins_KeepsOnlyTheGivenOrigin()
    {
        var store = new MemoryOfflineCacheStore();
        var cache = new OfflineCache(store);
        cache.RecordResponse("http://a:1", "chat", "{}", Ok(ChatBody), ChatBody);
        cache.RecordResponse("http://b:1", "chat", "{}", Ok(ChatBody), ChatBody);
        cache.SaveState("http://a:1", TestFixtures.DsbotText("state-full.json"));
        cache.SaveState("http://b:1", TestFixtures.DsbotText("state-full.json"));

        cache.PurgeOtherOrigins("http://a:1");
        Assert.Empty(store.Entries("http://b:1"));
        Assert.Null(cache.LoadState("http://b:1"));
        Assert.Single(store.Entries("http://a:1"));
        Assert.NotNull(cache.LoadState("http://a:1"));
        cache.PurgeOtherOrigins(null);
    }

    [Fact]
    public void StoreFailures_NeverEscape_AndLeaveTheCallerWithTheOriginalResult()
    {
        var store = new MemoryOfflineCacheStore { FailNext = new IOException("disk full") };
        var cache = new OfflineCache(store);
        cache.RecordResponse("http://a:1", "chat", "{}", Ok(ChatBody), ChatBody); // 写失败：静默
        var networkFailure = new DsbotApi.Result.Failure(null, DsbotApi.Reason.Network);
        Assert.Same(networkFailure, cache.Fallback("http://a:1", "chat", "{}", networkFailure));

        // 读失败同样静默
        var throwingRead = new ThrowingReadStore();
        var readCache = new OfflineCache(throwingRead);
        Assert.Same(networkFailure, readCache.Fallback("http://a:1", "chat", "{}", networkFailure));
        Assert.Null(readCache.LoadState("http://a:1"));
        readCache.SaveState("http://a:1", TestFixtures.DsbotText("state-full.json"));
        readCache.PurgeOtherOrigins("http://a:1");
        readCache.RecordResponse("http://a:1", "chat", "{}", Ok(ChatBody), ChatBody);
    }

    private sealed class ThrowingReadStore : IOfflineCacheStore
    {
        public void PutResponse(string key, string origin, string endpoint, string bodyText, long timeMs) => throw new IOException("io");
        public string? GetResponse(string key) => throw new IOException("io");
        public IReadOnlyList<OfflineCacheEntry> Entries(string origin) => throw new IOException("io");
        public void DeleteResponses(IReadOnlyList<string> keys) => throw new IOException("io");
        public void PutState(string origin, string stateJson, long timeMs) => throw new IOException("io");
        public string? GetState(string origin) => throw new IOException("io");
        public void PurgeOtherOrigins(string keep) => throw new IOException("io");
    }

    [Fact]
    public void Limits_MustBePositive()
    {
        Assert.Throws<ArgumentOutOfRangeException>(() => new OfflineCache(new MemoryOfflineCacheStore(), new OfflineCacheLimits(MaxEntries: 0)));
        Assert.Throws<ArgumentOutOfRangeException>(() => new OfflineCache(new MemoryOfflineCacheStore(), new OfflineCacheLimits(MaxBytes: 0)));
        Assert.Equal(400, new OfflineCacheLimits().MaxEntries);
        Assert.Equal(8L * 1024 * 1024, new OfflineCacheLimits().MaxBytes);
    }

    [Fact]
    public void ByteCount_IsUtf8ByteLength()
    {
        Assert.Equal(5, OfflineCache.ByteCount("hello"));
        Assert.Equal(6, OfflineCache.ByteCount("你好"));
        Assert.Equal(Encoding.UTF8.GetByteCount(ChatBody), OfflineCache.ByteCount(ChatBody));
    }

    [Fact]
    public void OfflineStatusText_IsLocalized()
    {
        using (I18n.WithLang(Lang.Zh)) Assert.Equal("离线", ConnectionCopy.StatusText(WindowsConnectionStatus.Offline));
        using (I18n.WithLang(Lang.En)) Assert.Equal("Offline", ConnectionCopy.StatusText(WindowsConnectionStatus.Offline));
    }
}
