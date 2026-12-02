using System.Text;

namespace Dsh.Core;

/// <summary>
/// 会话 cookie 落盘加解密抽象（windows/App 注入 DPAPI CurrentUser；Dsh.Core 保持纯 BCL 跨平台可测）。
/// </summary>
public interface ICookieProtector
{
    byte[] Protect(byte[] plaintext);
    byte[] Unprotect(byte[] ciphertext);
}

/// <summary>
/// 按 canonical origin 隔离的 dsh-auth-* 会话 cookie 私有存储（经 ICookieProtector 加密后原子落盘，不入日志）。
/// </summary>
public sealed class SessionCookieStore(string directory, ICookieProtector protector)
{
    public const string FileName = "session-cookies.dat";
    public const string TmpPrefix = ".session-cookies.";

    private readonly object _lock = new();
    private Dictionary<string, List<SessionCookie>> _buckets = new(StringComparer.Ordinal);

    public string DirectoryPath { get; } = directory;
    private string FilePath => Path.Combine(DirectoryPath, FileName);

    public override string ToString()
    {
        int count;
        lock (_lock) count = _buckets.Count;
        return $"SessionCookieStore(origins: {count})";
    }

    public void Load()
    {
        if (!File.Exists(FilePath))
        {
            lock (_lock) _buckets = new(StringComparer.Ordinal);
            return;
        }

        string text;
        try
        {
            var encrypted = File.ReadAllBytes(FilePath);
            if (encrypted.Length == 0)
            {
                lock (_lock) _buckets = new(StringComparer.Ordinal);
                return;
            }
            var plain = protector.Unprotect(encrypted);
            text = Encoding.UTF8.GetString(plain);
        }
        catch
        {
            lock (_lock) _buckets = new(StringComparer.Ordinal);
            return;
        }

        var loaded = new Dictionary<string, List<SessionCookie>>(StringComparer.Ordinal);
        foreach (var rawLine in text.Split('\n'))
        {
            var line = rawLine.TrimEnd('\r');
            var parts = line.Split('\t');
            if (parts.Length != 3) continue;
            var origin = HarnessUrl.CanonicalOrigin(parts[0]);
            var name = parts[1];
            var value = parts[2];
            if (origin is null || !SessionCookies.IsAuthCookie(name) || value.Length == 0) continue;

            if (!loaded.TryGetValue(origin, out var list))
            {
                list = [];
                loaded[origin] = list;
            }
            list.RemoveAll(c => c.Name == name);
            list.Add(new SessionCookie(name, value, new Dictionary<string, string>()));
        }

        lock (_lock) _buckets = loaded;
    }

    public IReadOnlyList<SessionCookie> CookiesForUrl(string url)
    {
        var origin = HarnessUrl.CanonicalOrigin(url);
        if (origin is null) return [];
        lock (_lock)
        {
            return _buckets.TryGetValue(origin, out var list) ? list.ToList() : [];
        }
    }

    public bool HasAuthCookies(string url) => CookiesForUrl(url).Count > 0;

    public string? CookieHeader(string url)
    {
        var list = CookiesForUrl(url);
        return list.Count == 0 ? null : SessionCookies.HeaderFor(list);
    }

    public void ReplaceCookies(IEnumerable<SessionCookie> newCookies, string url)
    {
        var origin = HarnessUrl.CanonicalOrigin(url);
        if (origin is null) return;

        var deduplicated = new List<SessionCookie>();
        foreach (var c in SessionCookies.AuthCookies(newCookies))
        {
            if (c.Value.Length == 0 || HasControlChar(c.Name) || HasControlChar(c.Value)) continue;
            deduplicated.RemoveAll(existing => existing.Name == c.Name);
            deduplicated.Add(new SessionCookie(c.Name, c.Value, new Dictionary<string, string>()));
        }

        Dictionary<string, List<SessionCookie>> snapshot;
        lock (_lock)
        {
            if (deduplicated.Count == 0)
            {
                _buckets.Remove(origin);
            }
            else
            {
                _buckets[origin] = deduplicated;
            }
            snapshot = CloneBuckets(_buckets);
        }
        Persist(snapshot);
    }

    public void Clear(string url)
    {
        var origin = HarnessUrl.CanonicalOrigin(url);
        if (origin is null) return;
        Dictionary<string, List<SessionCookie>> snapshot;
        lock (_lock)
        {
            _buckets.Remove(origin);
            snapshot = CloneBuckets(_buckets);
        }
        Persist(snapshot);
    }

    private static bool HasControlChar(string text)
    {
        foreach (var ch in text)
        {
            if (ch < 0x20 || ch == 0x7F) return true;
        }
        return false;
    }

    private static Dictionary<string, List<SessionCookie>> CloneBuckets(Dictionary<string, List<SessionCookie>> src) =>
        src.ToDictionary(kv => kv.Key, kv => kv.Value.ToList(), StringComparer.Ordinal);

    private void Persist(Dictionary<string, List<SessionCookie>> snapshot)
    {
        Directory.CreateDirectory(DirectoryPath);
        var lines = new List<string>();
        foreach (var origin in snapshot.Keys.OrderBy(k => k, StringComparer.Ordinal))
        {
            foreach (var c in snapshot[origin])
            {
                if (SessionCookies.IsAuthCookie(c.Name) && c.Value.Length > 0)
                {
                    lines.Add($"{origin}\t{c.Name}\t{c.Value}");
                }
            }
        }
        var plaintext = Encoding.UTF8.GetBytes(string.Join("\n", lines));
        var protectedBytes = protector.Protect(plaintext);
        var tmpPath = Path.Combine(DirectoryPath, $"{TmpPrefix}{Guid.NewGuid():N}.tmp");
        try
        {
            File.WriteAllBytes(tmpPath, protectedBytes);
            File.Move(tmpPath, FilePath, overwrite: true);
        }
        finally
        {
            if (File.Exists(tmpPath))
            {
                try { File.Delete(tmpPath); } catch { /* ignore cleanup error */ }
            }
        }
    }
}
