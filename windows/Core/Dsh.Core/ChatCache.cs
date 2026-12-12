namespace Dsh.Core;

/// <summary>
/// 最近 capacity 个聊天的纯内存 LRU 缓存（聊天内容绝不落盘；与 ChatCache.kt / ChatCache.swift 对齐）。
/// </summary>
public sealed class ChatCache<T>(int capacity = ChatCacheDefaults.Capacity)
{
    public sealed record CachedEntry(
        IReadOnlyList<T> Items,
        DshJsonValue? Cursor,
        string? SessionId,
        string? Extra = null);

    private readonly ChatStateCache<CachedEntry> _states = new(capacity);

    public int Count => _states.Count;
    public IReadOnlyList<string> Keys => _states.Keys;

    public static string Key(string? host, string kind, string id) => $"{host ?? ""}:{kind}:{id}";

    public CachedEntry? Entry(string key) => _states.Get(key);

    public void Put(string key, CachedEntry entry) => _states.Put(key, entry);

    public void Invalidate(string key) => _states.Invalidate(key);

    /// <summary>全部清空（offline-cache-manage：清除离线缓存时随本地库一起作废）。</summary>
    public void Clear() => _states.Clear();
}

/// <summary>
/// 最近 capacity 个聊天的纯内存 LRU 状态缓存（与 <see cref="ChatCache{T}"/> 同一套淘汰规则，内容绝不落盘）：
/// ChatCache 存的是聊天页；像素聊天面板用它按聊天保存整份内存状态（群聊的服务端条目原文、增量游标与翻页游标）。
/// </summary>
public sealed class ChatStateCache<TState>(int capacity = ChatCacheDefaults.Capacity)
{
    private readonly int _capacity = Math.Max(1, capacity);
    private readonly List<string> _order = [];
    private readonly Dictionary<string, TState> _map = new(StringComparer.Ordinal);

    public int Count => _map.Count;
    public IReadOnlyList<string> Keys => _order.ToList();

    public static string Key(string? host, string kind, string id) => $"{host ?? ""}:{kind}:{id}";

    /// <summary>取一个聊天的状态；读到会把它记为最近使用。</summary>
    public TState? Get(string key)
    {
        if (!_map.TryGetValue(key, out var found)) return default;
        Touch(key);
        return found;
    }

    public void Put(string key, TState state)
    {
        _map[key] = state;
        Touch(key);
    }

    public void Invalidate(string key)
    {
        _map.Remove(key);
        _order.Remove(key);
    }

    public void Clear()
    {
        _map.Clear();
        _order.Clear();
    }

    private void Touch(string key)
    {
        _order.Remove(key);
        _order.Add(key);
        while (_order.Count > _capacity)
        {
            var oldest = _order[0];
            _order.RemoveAt(0);
            _map.Remove(oldest);
        }
    }
}

public static class ChatCacheDefaults
{
    public const int Capacity = 16;
    public const int ScrollCapacity = 50;
}

/// <summary>
/// 最近 capacity 个聊天的内存滚动位置记忆（垂直偏移像素）。
/// </summary>
public sealed class ScrollMemory(int capacity = ChatCacheDefaults.ScrollCapacity)
{
    public readonly record struct Position(double VerticalOffset, bool AtBottom);

    private readonly int _capacity = Math.Max(1, capacity);
    private readonly List<string> _order = [];
    private readonly Dictionary<string, Position> _map = new(StringComparer.Ordinal);

    public Position? Get(string key)
    {
        if (!_map.TryGetValue(key, out var pos)) return null;
        _order.Remove(key);
        _order.Add(key);
        return pos;
    }

    public void Save(string key, Position position)
    {
        _map[key] = position;
        _order.Remove(key);
        _order.Add(key);
        while (_order.Count > _capacity)
        {
            var oldest = _order[0];
            _order.RemoveAt(0);
            _map.Remove(oldest);
        }
    }

    public void Clear(string key)
    {
        _map.Remove(key);
        _order.Remove(key);
    }

    /// <summary>全部清空（offline-cache-manage：清除离线缓存时随本地库一起作废）。</summary>
    public void ClearAll()
    {
        _map.Clear();
        _order.Clear();
    }
}
