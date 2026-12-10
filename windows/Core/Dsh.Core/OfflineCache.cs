using System.Text;

namespace Dsh.Core;

/// <summary>读应答缓存的一条登记（键、端点、写入时间、字节数），用于分类上限淘汰。</summary>
public sealed record OfflineCacheEntry(string Key, string Endpoint, long TimeMs, int Bytes);

/// <summary>
/// 读应答上限：条数与总字节数。页面类沿用 400 条 / 8 MB（一页聊天应答常见几十 KB，offline-viewing）；
/// 媒体类应答大一两个数量级，另给 300 条 / 96 MB（offline-cache-manage），两类分开计算、分开淘汰。
/// </summary>
public sealed record OfflineCacheLimits(int MaxEntries = 400, long MaxBytes = 8L * 1024 * 1024)
{
    /// <summary>媒体类应答的默认上限（300 条 / 96 MB）。</summary>
    public static OfflineCacheLimits DefaultMedia { get; } = new(300, 96L * 1024 * 1024);
}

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

    /// <summary>删除 <paramref name="keep"/> 以外所有源的缓存（读应答、团队列表与消息索引）。</summary>
    void PurgeOtherOrigins(string keep);

    /// <summary>
    /// 批量写入消息索引行（主键：源、聊天引用、消息标识，重读即覆盖）。每个源最多保留 20000 行，
    /// 超出按写入时间从最旧的删起（offline-cache-manage）。
    /// </summary>
    void PutMessages(IReadOnlyList<MessageIndex.Row> rows);

    /// <summary>按 LIKE 模式（已折叠大小写并转义，查询须配 ESCAPE 子句）查某源的消息索引，按消息时间从新到旧最多 limit 条。</summary>
    IReadOnlyList<MessageIndex.CachedMessage> SearchMessages(string origin, string likePattern, int limit);

    /// <summary>清除全部源的离线内容（读应答、团队列表与消息索引；DELETE 后由实现负责 VACUUM）。</summary>
    void ClearAll();

    /// <summary>离线缓存库文件的占用字节数（库文件及 -wal / -shm 的合计）；没有缓存时为 0。</summary>
    long UsageBytes();
}

/// <summary>
/// 离线查看的纯策略（offline-viewing 与 offline-cache-manage，与 android/core 的 OfflineCache.kt 对齐）：哪些读取
/// 可以缓存、缓存键怎么组成、什么时候回退到缓存、超限时淘汰谁。存储与线程都不在 Core——<see cref="IOfflineCacheStore"/>
/// 由 windows/App 实现，xUnit 用内存实现。
///
/// - 可缓存的读取分两类：页面（chat / agent-chat / room-chat / earlier，保存时顺带抽取消息行写入消息索引）与
///   媒体（image / file-download / file-text；Windows 不渲染 markdown 图片，不缓存 markdown-image）。两类各有
///   条数与字节上限并分别淘汰，媒体不会挤掉聊天页；团队列表（state 应答）单独整份保存；
///   send 等写操作的应答一律不进缓存。
/// - 回退只在网络失败时发生：拿不到 HTTP 状态（主机不可达、超时、安全连接失败）才用缓存；
///   BotError、会话失效（401）与 Host 未受信任（403）照常交给调用方。
/// - 缓存按 harness 源（scheme://host[:port]，不含 token）隔离；每类读应答有条数与字节上限，超出后从最旧的淘汰，
///   刚写入的那条总是保留；单个媒体应答超过 <see cref="MaxMediaResponseBytes"/> 的不保存。
/// - 存储的任何异常都吞掉：缓存只是锦上添花，不能反过来弄坏在线读取。
///
/// 本类不持有可变状态，同一个实例可以在线程间共用。
/// </summary>
public sealed class OfflineCache
{
    private readonly IOfflineCacheStore _store;
    private readonly OfflineCacheLimits _limits;
    private readonly OfflineCacheLimits _mediaLimits;
    private readonly Func<long> _clockMs;

    /// <summary>页面类端点：私聊页、Agent 会话页、群聊页与更早分页（应答还会进消息索引）。</summary>
    public static readonly IReadOnlySet<string> PageEndpoints =
        new HashSet<string>(StringComparer.Ordinal) { "chat", "agent-chat", "room-chat", "earlier" };

    /// <summary>媒体类端点：图片（预览与原图）、文件分块与文件全文；每块下载应答各自成一条缓存。</summary>
    public static readonly IReadOnlySet<string> MediaEndpoints =
        new HashSet<string>(StringComparer.Ordinal) { "image", "file-download", "file-text" };

    /// <summary>全部可缓存端点（页面 ∪ 媒体）。</summary>
    public static readonly IReadOnlySet<string> CacheableEndpoints =
        new HashSet<string>(PageEndpoints.Concat(MediaEndpoints), StringComparer.Ordinal);

    /// <summary>单个媒体应答的大小上限（16 MB）：超过的不保存，避免一个超大文件占满预算。</summary>
    public const long MaxMediaResponseBytes = 16L * 1024 * 1024;

    public OfflineCache(
        IOfflineCacheStore store,
        OfflineCacheLimits? limits = null,
        Func<long>? clockMs = null,
        OfflineCacheLimits? mediaLimits = null)
    {
        _store = store;
        _limits = limits ?? new OfflineCacheLimits();
        _mediaLimits = mediaLimits ?? OfflineCacheLimits.DefaultMedia;
        if (_limits.MaxEntries < 1) throw new ArgumentOutOfRangeException(nameof(limits), "MaxEntries must be at least 1");
        if (_limits.MaxBytes < 1) throw new ArgumentOutOfRangeException(nameof(limits), "MaxBytes must be at least 1");
        if (_mediaLimits.MaxEntries < 1) throw new ArgumentOutOfRangeException(nameof(mediaLimits), "MaxEntries must be at least 1");
        if (_mediaLimits.MaxBytes < 1) throw new ArgumentOutOfRangeException(nameof(mediaLimits), "MaxBytes must be at least 1");
        _clockMs = clockMs ?? (() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
    }

    /// <summary>harness 源：scheme://host[:port]，不含路径、查询与 token；无法解析返回 null（不缓存）。</summary>
    public string? OriginOf(string? cleanUrl) =>
        string.IsNullOrWhiteSpace(cleanUrl) ? null : HarnessUrl.CanonicalOrigin(cleanUrl);

    /// <summary>缓存键：源|端点|请求体（请求体原样参与，同一次读取得到同一个键）。</summary>
    public static string CacheKey(string origin, string endpoint, string payloadJson) =>
        $"{origin}|{endpoint}|{payloadJson}";

    public static bool IsCacheable(string endpoint) => CacheableEndpoints.Contains(endpoint);

    /// <summary>页面类端点（聊天页读取，应答还进消息索引）。</summary>
    public static bool IsPageEndpoint(string endpoint) => PageEndpoints.Contains(endpoint);

    /// <summary>媒体类端点（图片 / 文件分块 / 文件全文）。</summary>
    public static bool IsMediaEndpoint(string endpoint) => MediaEndpoints.Contains(endpoint);

    /// <summary>是否网络失败：没有 HTTP 状态的失败（传输层异常），区别于有状态码的失败与业务错误。</summary>
    public static bool IsNetworkFailure(DsbotApi.Result result) =>
        result is DsbotApi.Result.Failure { Status: null, Reason: DsbotApi.Reason.Network };

    /// <summary>
    /// 读取成功（200 且合法信封）时把应答原文写入缓存并做分类上限淘汰。不可缓存的端点、失败的结果
    /// 与解析不了的信封都不写；页面类应答还顺带抽取消息行写入消息索引（offline-cache-manage）；
    /// 单个媒体应答超过 <see cref="MaxMediaResponseBytes"/> 的不保存，也不影响其它应答的保存。
    /// </summary>
    public void RecordResponse(string? origin, string endpoint, string payloadJson, DsbotApi.Result result, string? rawBody)
    {
        if (origin is null || rawBody is null || result is not DsbotApi.Result.Ok || !IsCacheable(endpoint)) return;
        if (IsMediaEndpoint(endpoint) && ByteCount(rawBody) > MaxMediaResponseBytes) return;
        try
        {
            var key = CacheKey(origin, endpoint, payloadJson);
            var now = _clockMs();
            _store.PutResponse(key, origin, endpoint, rawBody, now);
            if (IsPageEndpoint(endpoint))
            {
                // 消息索引与缓存内容在同一处产生（同一写入路径），写库失败同样静默
                var rows = MessageIndex.ExtractRows(origin, endpoint, payloadJson, rawBody, now);
                if (rows.Count > 0) _store.PutMessages(rows);
            }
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

    /// <summary>换到另一个源：其它源的缓存（读应答、团队列表与消息索引）不再需要，立即清除（换地址后不得看到上一个源的聊天与消息）。</summary>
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

    /// <summary>在本地消息索引里按 LIKE 模式找消息（只查本地，绝不发网络请求）；读失败按没有命中处理。</summary>
    public IReadOnlyList<MessageIndex.CachedMessage> SearchMessages(string? origin, string likePattern, int limit)
    {
        if (origin is null) return [];
        try
        {
            return _store.SearchMessages(origin, likePattern, limit);
        }
        catch
        {
            return [];
        }
    }

    /// <summary>清除缓存：本地库里全部源的离线内容（读应答、团队列表与消息索引）一次清空。</summary>
    public void ClearAll()
    {
        try
        {
            _store.ClearAll();
        }
        catch
        {
            // 清不掉只是多占一点空间
        }
    }

    /// <summary>离线缓存库文件（含 -wal / -shm）的占用字节数；读不到按 0 计。</summary>
    public long UsageBytes()
    {
        try
        {
            return _store.UsageBytes();
        }
        catch
        {
            return 0;
        }
    }

    /// <summary>
    /// 上限淘汰（按类别分别计算，offline-cache-manage）：页面与媒体各按自己的条数与字节上限从最旧的删起，
    /// 媒体溢出不会挤掉聊天页；刚写入的 <paramref name="justWritten"/> 总是保留
    /// （即使它自己就超过上限，最新读到的内容也比留空有用）。
    /// </summary>
    private void EvictOverLimit(string origin, string justWritten)
    {
        var entries = _store.Entries(origin);
        if (entries.Count <= 1) return;
        EvictCategoryOverLimit(entries, justWritten, PageEndpoints, _limits);
        EvictCategoryOverLimit(entries, justWritten, MediaEndpoints, _mediaLimits);
    }

    private void EvictCategoryOverLimit(
        IReadOnlyList<OfflineCacheEntry> entries,
        string justWritten,
        IReadOnlySet<string> endpoints,
        OfflineCacheLimits limits)
    {
        long count = 0;
        long bytes = 0;
        foreach (var entry in entries)
        {
            if (!endpoints.Contains(entry.Endpoint)) continue;
            count += 1;
            bytes += entry.Bytes;
        }
        if (count <= limits.MaxEntries && bytes <= limits.MaxBytes) return;
        var doomed = new List<string>();
        foreach (var entry in entries)
        {
            if (count <= limits.MaxEntries && bytes <= limits.MaxBytes) break;
            if (entry.Key == justWritten) break;
            if (!endpoints.Contains(entry.Endpoint)) continue;
            doomed.Add(entry.Key);
            count -= 1;
            bytes -= entry.Bytes;
        }
        if (doomed.Count > 0) _store.DeleteResponses(doomed);
    }

    /// <summary>UTF-8 字节数（存储实现登记条目时用）。</summary>
    public static int ByteCount(string text) => Encoding.UTF8.GetByteCount(text);
}
