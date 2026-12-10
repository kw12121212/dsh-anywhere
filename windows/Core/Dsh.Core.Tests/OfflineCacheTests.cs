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
    private readonly Dictionary<(string Origin, string ChatKind, string ChatRef, string ItemKey), MessageIndex.Row> _messages = [];

    public Exception? FailNext { get; set; }

    /// <summary>当前全部消息索引行（断言用）。</summary>
    public IReadOnlyList<MessageIndex.Row> Messages
    {
        get { lock (_lock) return _messages.Values.ToList(); }
    }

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
                .Select(kv => new OfflineCacheEntry(kv.Key, kv.Value.Endpoint, kv.Value.TimeMs, OfflineCache.ByteCount(kv.Value.Body)))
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
            foreach (var key in _messages.Keys.Where(k => k.Origin != keep).ToList())
            {
                _messages.Remove(key);
            }
        }
    }

    public void PutMessages(IReadOnlyList<MessageIndex.Row> rows)
    {
        lock (_lock)
        {
            foreach (var row in rows)
            {
                _messages[(row.Origin, row.ChatKind, row.ChatRef, row.ItemKey)] = row;
            }
        }
    }

    /// <summary>内存版 LIKE：按折叠列做包含匹配（去掉两端 % 并还原转义，与 SQL 的 ESCAPE 语义对齐）。</summary>
    public IReadOnlyList<MessageIndex.CachedMessage> SearchMessages(string origin, string likePattern, int limit)
    {
        var core = UnescapeLikeCore(likePattern);
        lock (_lock)
        {
            return _messages.Values
                .Where(m => m.Origin == origin && m.TextFolded.Contains(core, StringComparison.Ordinal))
                .OrderByDescending(m => m.Time ?? long.MinValue)
                .ThenByDescending(m => m.WrittenAt)
                .Take(limit)
                .Select(m => new MessageIndex.CachedMessage(m.ChatKind, m.ChatRef, m.ItemKey, m.Text, m.Time))
                .ToList();
        }
    }

    public void ClearAll()
    {
        lock (_lock)
        {
            _responses.Clear();
            _states.Clear();
            _messages.Clear();
        }
    }

    public long UsageBytes()
    {
        lock (_lock)
        {
            long total = 0;
            foreach (var entry in _responses.Values) total += OfflineCache.ByteCount(entry.Body);
            foreach (var state in _states.Values) total += OfflineCache.ByteCount(state.Json);
            foreach (var message in _messages.Values) total += OfflineCache.ByteCount(message.Text);
            return total;
        }
    }

    private static string UnescapeLikeCore(string likePattern)
    {
        var core = likePattern.Length >= 2 && likePattern.StartsWith('%') && likePattern.EndsWith('%')
            ? likePattern[1..^1]
            : likePattern;
        var sb = new StringBuilder(core.Length);
        for (var i = 0; i < core.Length; i++)
        {
            if (core[i] == '\\' && i + 1 < core.Length) i++;
            sb.Append(core[i]);
        }
        return sb.ToString();
    }
}

/// <summary>
/// offline-viewing / offline-cache-manage：离线缓存策略（可缓存范围、回退条件、缓存键、分类上限淘汰、按源隔离、
/// 媒体应答缓存与消息索引写入）。
/// [req:windows-app#windows-offline-media-cache]
/// </summary>
public sealed class OfflineCacheTests
{
    private const string ChatBody = """{"ok":true,"value":{"sessionId":"s1","messages":[{"seq":1,"text":"hello"}]}}""";
    private const string ImageBody = """{"ok":true,"value":{"mime":"image/png","data":"aGk="}}""";
    private const string ChunkBody = """{"ok":true,"value":{"name":"a.txt","bytes":"aGk=","size":2,"nextOffset":2,"done":true}}""";
    private const string TextBody = """{"ok":true,"value":{"text":"全文内容","whole":true}}""";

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
    public void PageAndMediaReadsAreCacheable_WritesAndStateAreNot()
    {
        foreach (var endpoint in new[] { "chat", "agent-chat", "room-chat", "earlier" })
        {
            Assert.True(OfflineCache.IsPageEndpoint(endpoint));
            Assert.True(OfflineCache.IsCacheable(endpoint));
        }
        // offline-cache-manage：媒体读取同样可缓存（Windows 不渲染 markdown 图片，不在其列）
        foreach (var endpoint in new[] { "image", "file-download", "file-text" })
        {
            Assert.True(OfflineCache.IsMediaEndpoint(endpoint));
            Assert.False(OfflineCache.IsPageEndpoint(endpoint));
            Assert.True(OfflineCache.IsCacheable(endpoint));
        }
        foreach (var endpoint in new[] { "send", "state", "stop-member-work", "markdown-image", "CHAT", "" })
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
        public void PutMessages(IReadOnlyList<MessageIndex.Row> rows) => throw new IOException("io");
        public IReadOnlyList<MessageIndex.CachedMessage> SearchMessages(string origin, string likePattern, int limit) => throw new IOException("io");
        public void ClearAll() => throw new IOException("io");
        public long UsageBytes() => throw new IOException("io");
    }

    [Fact]
    public void MediaResponses_HaveTheirOwnEntryLimit_AndNeverEvictPages()
    {
        var store = new MemoryOfflineCacheStore();
        long now = 0;
        var cache = new OfflineCache(
            store,
            new OfflineCacheLimits(MaxEntries: 100, MaxBytes: 1_000_000),
            clockMs: () => now,
            mediaLimits: new OfflineCacheLimits(MaxEntries: 2, MaxBytes: 1_000_000));
        const string origin = "http://a:1";
        cache.RecordResponse(origin, "chat", N(0), Ok(ChatBody), ChatBody);
        for (var i = 0; i < 3; i++)
        {
            now = i + 1;
            cache.RecordResponse(origin, "image", $"{{\"i\":{i}}}", Ok(ImageBody), ImageBody);
        }
        // 媒体超限只淘汰最旧的媒体应答，聊天页缓存不受影响
        var remaining = store.Entries(origin).Select(e => e.Key).ToList();
        Assert.Equal(3, remaining.Count);
        Assert.Contains(OfflineCache.CacheKey(origin, "chat", N(0)), remaining);
        Assert.DoesNotContain(OfflineCache.CacheKey(origin, "image", "{\"i\":0}"), remaining);
        Assert.Contains(OfflineCache.CacheKey(origin, "image", "{\"i\":1}"), remaining);
        Assert.Contains(OfflineCache.CacheKey(origin, "image", "{\"i\":2}"), remaining);
    }

    [Fact]
    public void MediaResponses_HaveTheirOwnByteLimit_AndKeepTheNewest()
    {
        var store = new MemoryOfflineCacheStore();
        long now = 0;
        var mediaBytes = OfflineCache.ByteCount(ImageBody);
        var cache = new OfflineCache(
            store,
            new OfflineCacheLimits(MaxEntries: 100, MaxBytes: 1_000_000),
            clockMs: () => ++now,
            mediaLimits: new OfflineCacheLimits(MaxEntries: 100, MaxBytes: 2 * mediaBytes + 10));
        const string origin = "http://a:1";
        for (var i = 0; i < 5; i++)
        {
            cache.RecordResponse(origin, "file-download", N(i), Ok(ImageBody), ImageBody);
        }
        // 只容得下 2 条媒体应答：从最旧的删起，剩下最新两条
        Assert.Equal(
            [OfflineCache.CacheKey(origin, "file-download", N(3)), OfflineCache.CacheKey(origin, "file-download", N(4))],
            store.Entries(origin).Select(e => e.Key).ToList());
    }

    [Fact]
    public void OversizedMediaResponse_IsNotSaved_AndDoesNotAffectOthers()
    {
        var store = new MemoryOfflineCacheStore();
        var cache = new OfflineCache(store, clockMs: () => 1);
        const string origin = "http://a:1";
        var huge = "{\"ok\":true,\"value\":{\"data\":\"" + new string('x', (int)OfflineCache.MaxMediaResponseBytes) + "\"}}";
        Assert.True(OfflineCache.ByteCount(huge) > OfflineCache.MaxMediaResponseBytes);
        cache.RecordResponse(origin, "image", "{}", Ok(huge), huge);
        cache.RecordResponse(origin, "image", "{}2", Ok(ImageBody), ImageBody);
        cache.RecordResponse(origin, "file-text", "{}", Ok(TextBody), TextBody);
        var remaining = store.Entries(origin).Select(e => e.Key).ToList();
        // 超过单条上限的媒体应答不保存；前后的其它应答照常保存
        Assert.Equal([OfflineCache.CacheKey(origin, "image", "{}2"), OfflineCache.CacheKey(origin, "file-text", "{}")], remaining);
    }

    [Fact]
    public void MediaReads_FallBackToCachedResponses_OnNetworkFailure_Only()
    {
        var store = new MemoryOfflineCacheStore();
        var cache = new OfflineCache(store);
        const string origin = "http://a:1";
        var imagePayload = """{"sessionId":"s1","attachment":{"id":"a1"},"preview":true}""";
        var chunkPayload = """{"sessionId":"s1","seq":1,"index":0,"offset":0,"length":524288}""";
        var textPayload = """{"sessionId":"s1","file":{"id":"f1"}}""";
        cache.RecordResponse(origin, "image", imagePayload, Ok(ImageBody), ImageBody);
        cache.RecordResponse(origin, "file-download", chunkPayload, Ok(ChunkBody), ChunkBody);
        cache.RecordResponse(origin, "file-text", textPayload, Ok(TextBody), TextBody);

        var networkFailure = new DsbotApi.Result.Failure(null, DsbotApi.Reason.Network);
        foreach (var (endpoint, payload, body) in new[]
        {
            ("image", imagePayload, ImageBody),
            ("file-download", chunkPayload, ChunkBody),
            ("file-text", textPayload, TextBody),
        })
        {
            var fallback = Assert.IsType<DsbotApi.Result.Ok>(cache.Fallback(origin, endpoint, payload, networkFailure));
            Assert.Equal(
                DshJson.Encode(DsbotApi.ParseResponse(200, body) is DsbotApi.Result.Ok ok ? ok.Value : throw new InvalidOperationException()),
                DshJson.Encode(fallback.Value));
        }

        // 没缓存过的媒体读取仍是原来的失败；有 HTTP 状态的失败与业务错误绝不拿缓存顶替
        Assert.Same(networkFailure, cache.Fallback(origin, "image", """{"sessionId":"s1","attachment":{"id":"never"},"preview":true}""", networkFailure));
        var serverError = new DsbotApi.Result.Failure(500, DsbotApi.Reason.Network);
        Assert.Same(serverError, cache.Fallback(origin, "image", imagePayload, serverError));
        var botError = new DsbotApi.Result.BotError("bot/not-found", "nope");
        Assert.Same(botError, cache.Fallback(origin, "file-text", textPayload, botError));
    }

    [Fact]
    public void PageResponses_AlsoWriteMessageIndexRows_MediaDoesNot()
    {
        var store = new MemoryOfflineCacheStore();
        var cache = new OfflineCache(store, clockMs: () => 7);
        const string origin = "http://a:1";
        var body = """{"ok":true,"value":{"sessionId":"s1","items":[{"kind":"user","seq":5,"time":100,"text":"请整理周报"},{"kind":"bot","time":101,"text":"周报已整理 ÜBUNG"},{"kind":"tool","text":"call"}]}}""";
        cache.RecordResponse(origin, "chat", """{"botId":"b1"}""", Ok(body), body);
        var rows = store.Messages;
        var user = Assert.Single(rows, r => r.Role == "user");
        Assert.Equal(("bot", "b1"), (user.ChatKind, user.ChatRef));
        Assert.Equal("s5", user.ItemKey);
        Assert.Equal("请整理周报", user.Text);
        Assert.Equal(MessageIndex.Fold(user.Text), user.TextFolded);
        Assert.Equal(100L, user.Time);
        Assert.Equal(7L, user.WrittenAt);
        var bot = Assert.Single(rows, r => r.Role == "bot");
        Assert.Equal("t101-1", bot.ItemKey);
        Assert.Contains("übung", bot.TextFolded); // 折叠列不区分大小写，供 LIKE 用

        // 媒体应答与没有 items 的页面应答不写消息行
        cache.RecordResponse(origin, "image", "{}", Ok(ImageBody), ImageBody);
        cache.RecordResponse(origin, "chat", """{"botId":"b2"}""", Ok("""{"ok":true,"value":{"sessionId":"s2"}}"""), """{"ok":true,"value":{"sessionId":"s2"}}""");
        Assert.Equal(2, store.Messages.Count);
    }

    [Fact]
    public void ClearAll_ClearsResponsesStatesAndMessages_UsageDropsToZero()
    {
        var store = new MemoryOfflineCacheStore();
        var cache = new OfflineCache(store, clockMs: () => 1);
        const string origin = "http://a:1";
        cache.RecordResponse(origin, "chat", "{}", Ok(ChatBody), ChatBody);
        cache.RecordResponse(origin, "image", "{}", Ok(ImageBody), ImageBody);
        cache.SaveState(origin, TestFixtures.DsbotText("state-full.json"));
        Assert.True(cache.UsageBytes() > 0);

        cache.ClearAll();
        Assert.Empty(store.Entries(origin));
        Assert.Null(cache.LoadState(origin));
        Assert.Empty(store.Messages);
        Assert.Equal(0, cache.UsageBytes());
        Assert.Empty(cache.SearchMessages(origin, MessageIndex.SearchPattern("周报"), 10));
    }

    [Fact]
    public void Limits_MustBePositive()
    {
        Assert.Throws<ArgumentOutOfRangeException>(() => new OfflineCache(new MemoryOfflineCacheStore(), new OfflineCacheLimits(MaxEntries: 0)));
        Assert.Throws<ArgumentOutOfRangeException>(() => new OfflineCache(new MemoryOfflineCacheStore(), new OfflineCacheLimits(MaxBytes: 0)));
        Assert.Throws<ArgumentOutOfRangeException>(() => new OfflineCache(new MemoryOfflineCacheStore(), mediaLimits: new OfflineCacheLimits(MaxEntries: 0)));
        Assert.Throws<ArgumentOutOfRangeException>(() => new OfflineCache(new MemoryOfflineCacheStore(), mediaLimits: new OfflineCacheLimits(MaxBytes: 0)));
        Assert.Equal(400, new OfflineCacheLimits().MaxEntries);
        Assert.Equal(8L * 1024 * 1024, new OfflineCacheLimits().MaxBytes);
        Assert.Equal(300, OfflineCacheLimits.DefaultMedia.MaxEntries);
        Assert.Equal(96L * 1024 * 1024, OfflineCacheLimits.DefaultMedia.MaxBytes);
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
