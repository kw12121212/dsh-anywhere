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

    private readonly int _capacity = Math.Max(1, capacity);
    private readonly List<string> _order = [];
    private readonly Dictionary<string, CachedEntry> _map = new(StringComparer.Ordinal);

    public int Count => _map.Count;
    public IReadOnlyList<string> Keys => _order.ToList();

    public static string Key(string? host, string kind, string id) => $"{host ?? ""}:{kind}:{id}";

    public CachedEntry? Entry(string key)
    {
        if (!_map.TryGetValue(key, out var found)) return null;
        Touch(key);
        return found;
    }

    public void Put(string key, CachedEntry entry)
    {
        _map[key] = entry;
        Touch(key);
    }

    public void Invalidate(string key)
    {
        _map.Remove(key);
        _order.Remove(key);
    }

    /// <summary>全部清空（offline-cache-manage：清除离线缓存时随本地库一起作废）。</summary>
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
