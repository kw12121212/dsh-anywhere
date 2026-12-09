using System.Text;

namespace Dsh.Core;

/// <summary>读应答缓存的一条登记（键、写入时间、字节数），用于上限淘汰。</summary>
public sealed record OfflineCacheEntry(string Key, long TimeMs, int Bytes);

/// <summary>读应答上限：条数与总字节数（一页聊天应答常见几十 KB，400 条 / 8 MB 足够常用规模）。</summary>
public sealed record OfflineCacheLimits(int MaxEntries = 400, long MaxBytes = 8L * 1024 * 1024);

/// <summary>
/// 离线缓存的持久化接口（offline-viewing）：由 windows/App 用 SQLite 实现，测试用内存实现。
/// 实现必须保证多线程调用安全；任何异常都允许抛出，由 <see cref="OfflineCache"/> 统一吞掉。
/// </summary>
public interface IOfflineCacheStore
{
    /// <summary>写入或替换一条读应答（应答原文，即 {"ok":true,"value":…} 的 HTTP 响应体）。</summary>
    void PutResponse(string key, string origin, string endpoint, string bodyText, long timeMs);

    string? GetResponse(string key);

    /// <summary>该源的全部读应答，按写入时间从旧到新（同一时刻保持写入先后）。</summary>
    IReadOnlyList<OfflineCacheEntry> Entries(string origin);

    void DeleteResponses(IReadOnlyList<string> keys);

    /// <summary>整份替换该源的团队列表（state 应答原文）。</summary>
    void PutState(string origin, string stateJson, long timeMs);

    string? GetState(string origin);

    /// <summary>删除 <paramref name="keep"/> 以外所有源的缓存（读应答与团队列表）。</summary>
    void PurgeOtherOrigins(string keep);
}

/// <summary>
/// 离线查看的纯策略（offline-viewing，与 android/core 的 OfflineCache.kt 对齐）：哪些读取可以缓存、
/// 缓存键怎么组成、什么时候回退到缓存、超限时淘汰谁。存储与线程都不在 Core——<see cref="IOfflineCacheStore"/>
/// 由 windows/App 实现，xUnit 用内存实现。
///
/// - 可缓存的只有聊天读取（chat / agent-chat / room-chat / earlier）；团队列表（state 应答）单独整份保存；
///   send 等写操作的应答一律不进缓存。
/// - 回退只在网络失败时发生：拿不到 HTTP 状态（主机不可达、超时、安全连接失败）才用缓存；
///   BotError、会话失效（401）与 Host 未受信任（403）照常交给调用方。
/// - 缓存按 harness 源（scheme://host[:port]，不含 token）隔离；读应答有条数与字节上限，超出后从最旧的淘汰，
///   刚写入的那条总是保留。
/// - 存储的任何异常都吞掉：缓存只是锦上添花，不能反过来弄坏在线读取。
///
/// 本类不持有可变状态，同一个实例可以在线程间共用。
/// </summary>
public sealed class OfflineCache
{
    private readonly IOfflineCacheStore _store;
    private readonly OfflineCacheLimits _limits;
    private readonly Func<long> _clockMs;

    /// <summary>可缓存的读取端点：私聊页、Agent 会话页、群聊页与更早分页。</summary>
    public static readonly IReadOnlySet<string> CacheableEndpoints =
        new HashSet<string>(StringComparer.Ordinal) { "chat", "agent-chat", "room-chat", "earlier" };

    public OfflineCache(IOfflineCacheStore store, OfflineCacheLimits? limits = null, Func<long>? clockMs = null)
    {
        _store = store;
        _limits = limits ?? new OfflineCacheLimits();
        if (_limits.MaxEntries < 1) throw new ArgumentOutOfRangeException(nameof(limits), "MaxEntries must be at least 1");
        if (_limits.MaxBytes < 1) throw new ArgumentOutOfRangeException(nameof(limits), "MaxBytes must be at least 1");
        _clockMs = clockMs ?? (() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
    }

    /// <summary>harness 源：scheme://host[:port]，不含路径、查询与 token；无法解析返回 null（不缓存）。</summary>
    public string? OriginOf(string? cleanUrl) =>
        string.IsNullOrWhiteSpace(cleanUrl) ? null : HarnessUrl.CanonicalOrigin(cleanUrl);

    /// <summary>缓存键：源|端点|请求体（请求体原样参与，同一次读取得到同一个键）。</summary>
    public static string CacheKey(string origin, string endpoint, string payloadJson) =>
        $"{origin}|{endpoint}|{payloadJson}";

    public static bool IsCacheable(string endpoint) => CacheableEndpoints.Contains(endpoint);

    /// <summary>是否网络失败：没有 HTTP 状态的失败（传输层异常），区别于有状态码的失败与业务错误。</summary>
    public static bool IsNetworkFailure(DsbotApi.Result result) =>
        result is DsbotApi.Result.Failure { Status: null, Reason: DsbotApi.Reason.Network };

    /// <summary>
    /// 读取成功（200 且合法信封）时把应答原文写入缓存并做上限淘汰。不可缓存的端点、失败的结果
    /// 与解析不了的信封都不写。
    /// </summary>
    public void RecordResponse(string? origin, string endpoint, string payloadJson, DsbotApi.Result result, string? rawBody)
    {
        if (origin is null || rawBody is null || result is not DsbotApi.Result.Ok || !IsCacheable(endpoint)) return;
        try
        {
            var key = CacheKey(origin, endpoint, payloadJson);
            _store.PutResponse(key, origin, endpoint, rawBody, _clockMs());
            EvictOverLimit(origin, key);
        }
        catch
        {
            // 缓存写不进去只是下次没有离线内容，不能影响在线读取
        }
    }

    /// <summary>
    /// 网络失败时回退：该读取可缓存、结果是没有 HTTP 状态的失败、且库里有同一键的应答时，用缓存应答
    /// 解析出的成功结果代替；其余一律返回原结果。缓存的应答坏了（解析不出成功信封）也返回原结果。
    /// </summary>
    public DsbotApi.Result Fallback(string? origin, string endpoint, string payloadJson, DsbotApi.Result result)
    {
        if (origin is null || !IsCacheable(endpoint) || !IsNetworkFailure(result)) return result;
        string? cached;
        try
        {
            cached = _store.GetResponse(CacheKey(origin, endpoint, payloadJson));
        }
        catch
        {
            return result;
        }
        if (cached is null) return result;
        return DsbotApi.ParseResponse(200, cached) as DsbotApi.Result.Ok ?? result;
    }

    /// <summary>团队列表（state 应答原文）整份保存；没有源或不合法的信封不写。</summary>
    public void SaveState(string? origin, string? stateJson)
    {
        if (origin is null || string.IsNullOrWhiteSpace(stateJson)) return;
        if (DsbotApi.ParseResponse(200, stateJson) is not DsbotApi.Result.Ok) return;
        try
        {
            _store.PutState(origin, stateJson, _clockMs());
        }
        catch
        {
            // 同上：写不进去不影响在线
        }
    }

    /// <summary>该源上次保存的团队列表原文；没有或读失败返回 null。</summary>
    public string? LoadState(string? origin)
    {
        if (origin is null) return null;
        try
        {
            return _store.GetState(origin);
        }
        catch
        {
            return null;
        }
    }

    /// <summary>换到另一个源：其它源的缓存不再需要，立即清除（换地址后不得看到上一个源的聊天）。</summary>
    public void PurgeOtherOrigins(string? origin)
    {
        if (origin is null) return;
        try
        {
            _store.PurgeOtherOrigins(origin);
        }
        catch
        {
            // 清不掉只是多占一点空间
        }
    }

    /// <summary>
    /// 上限淘汰：条数或总字节数超出上限时从最旧的删起；刚写入的 <paramref name="justWritten"/> 总是保留
    /// （即使它自己就超过上限，最新读到的内容也比留空有用）。
    /// </summary>
    private void EvictOverLimit(string origin, string justWritten)
    {
        var entries = _store.Entries(origin);
        if (entries.Count <= 1) return;
        long count = entries.Count;
        long bytes = 0;
        foreach (var entry in entries) bytes += entry.Bytes;
        if (count <= _limits.MaxEntries && bytes <= _limits.MaxBytes) return;
        var doomed = new List<string>();
        foreach (var entry in entries)
        {
            if (count <= _limits.MaxEntries && bytes <= _limits.MaxBytes) break;
            if (entry.Key == justWritten) break;
            doomed.Add(entry.Key);
            count -= 1;
            bytes -= entry.Bytes;
        }
        if (doomed.Count > 0) _store.DeleteResponses(doomed);
    }

    /// <summary>UTF-8 字节数（存储实现登记条目时用）。</summary>
    public static int ByteCount(string text) => Encoding.UTF8.GetByteCount(text);
}
