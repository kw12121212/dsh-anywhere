using System.Globalization;
using System.Text;

namespace Dsh.Core;

/// <summary>
/// 本机已读状态（与 ReadState.kt / ReadState.swift 逐条对齐）：按 harness 主机分别保存
/// 每个 Bot/群聊的最后已读时间（epoch 毫秒）。单调前移、首次打底防满屏未读、容错解码。
/// </summary>
public sealed class ReadState
{
    public const string FileName = "read-state.json";
    public const string TmpPrefix = ".read-state.json.";

    public static ReadState Empty { get; } = new(new Dictionary<string, Dictionary<string, long>>(StringComparer.Ordinal));

    private readonly Dictionary<string, Dictionary<string, long>> _hosts;

    private ReadState(Dictionary<string, Dictionary<string, long>> hosts) => _hosts = hosts;

    public long SeenAt(string host, string id) =>
        _hosts.TryGetValue(host, out var entries) && entries.TryGetValue(id, out var at) ? at : 0L;

    public bool Knows(string host) =>
        _hosts.TryGetValue(host, out var entries) && entries.Count > 0;

    public ReadState Mark(string host, string id, long at)
    {
        if (at <= 0 || string.IsNullOrEmpty(host) || string.IsNullOrEmpty(id) || at <= SeenAt(host, id))
        {
            return this;
        }
        var nextHosts = Clone(_hosts);
        if (!nextHosts.TryGetValue(host, out var entries))
        {
            entries = new Dictionary<string, long>(StringComparer.Ordinal);
            nextHosts[host] = entries;
        }
        entries[id] = at;
        return new ReadState(nextHosts);
    }

    public ReadState Seed(string host, IEnumerable<KeyValuePair<string, long?>> lastAts)
    {
        if (string.IsNullOrEmpty(host) || Knows(host)) return this;
        var current = this;
        foreach (var (id, at) in lastAts)
        {
            if (at is { } v && v > 0) current = current.Mark(host, id, v);
        }
        return current;
    }

    public ReadState Merge(ReadState other)
    {
        var current = this;
        foreach (var (host, entries) in other._hosts)
        {
            foreach (var (id, at) in entries)
            {
                current = current.Mark(host, id, at);
            }
        }
        return current;
    }

    public bool IsUnread(string host, string id, long? lastAt, bool open) =>
        !open && lastAt is { } v && v > 0 && v > SeenAt(host, id);

    public string Encode()
    {
        var sb = new StringBuilder();
        sb.Append("{\"v\":1,\"hosts\":{");
        var firstHost = true;
        foreach (var host in _hosts.Keys.OrderBy(k => k, StringComparer.Ordinal))
        {
            if (!firstHost) sb.Append(',');
            firstHost = false;
            sb.Append(JsonString.Of(host)).Append(":{");
            var entries = _hosts[host];
            var firstEntry = true;
            foreach (var id in entries.Keys.OrderBy(k => k, StringComparer.Ordinal))
            {
                if (!firstEntry) sb.Append(',');
                firstEntry = false;
                sb.Append(JsonString.Of(id)).Append(':').Append(entries[id].ToString(CultureInfo.InvariantCulture));
            }
            sb.Append('}');
        }
        sb.Append("}}");
        return sb.ToString();
    }

    public static ReadState Decode(string? text)
    {
        if (string.IsNullOrWhiteSpace(text)) return Empty;
        var hostsObj = DshJson.Parse(text)?.AsObject?.GetObject("hosts");
        if (hostsObj is null) return Empty;
        var current = Empty;
        foreach (var (host, value) in hostsObj.Entries)
        {
            if (value.AsObject is not { } entries) continue;
            foreach (var (id, atVal) in entries.Entries)
            {
                if (atVal is DshJsonNumber num && num.AsLong is { } ms && ms > 0)
                {
                    current = current.Mark(host, id, ms);
                }
            }
        }
        return current;
    }

    private static Dictionary<string, Dictionary<string, long>> Clone(Dictionary<string, Dictionary<string, long>> src) =>
        src.ToDictionary(kv => kv.Key, kv => new Dictionary<string, long>(kv.Value, StringComparer.Ordinal), StringComparer.Ordinal);
}

public sealed class ReadStateStore(string directory)
{
    public string DirectoryPath { get; } = directory;
    private string FilePath => Path.Combine(DirectoryPath, ReadState.FileName);

    public ReadState Load()
    {
        if (!File.Exists(FilePath)) return ReadState.Empty;
        try
        {
            return ReadState.Decode(File.ReadAllText(FilePath, Encoding.UTF8));
        }
        catch
        {
            return ReadState.Empty;
        }
    }

    public void Save(ReadState state)
    {
        Directory.CreateDirectory(DirectoryPath);
        var tmpPath = Path.Combine(DirectoryPath, $"{ReadState.TmpPrefix}{Guid.NewGuid():N}.tmp");
        try
        {
            File.WriteAllText(tmpPath, state.Encode(), new UTF8Encoding(false));
            File.Move(tmpPath, FilePath, overwrite: true);
        }
        finally
        {
            if (File.Exists(tmpPath))
            {
                try { File.Delete(tmpPath); } catch { /* ignore */ }
            }
        }
    }
}
