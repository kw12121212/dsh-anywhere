using System.Globalization;
using System.Text;

namespace Dsh.Core;

/// <summary>
/// 有界诊断待发队列（每份一文件、原子落盘、超限丢最旧、损坏丢弃；目录由调用方注入）。
/// </summary>
public sealed class DiagnosticsQueue(
    string directory,
    int capacity = DiagLimits.DefaultQueueCapacity,
    Func<long>? nowMillis = null)
{
    public sealed record Named(string Name, DiagReport Report);

    private readonly object _lock = new();
    private readonly Func<long> _nowMillis = nowMillis ?? (() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
    private readonly int _capacity = Math.Max(1, capacity);

    public string DirectoryPath { get; } = directory;

    public void Add(DiagReport report)
    {
        lock (_lock)
        {
            try
            {
                Directory.CreateDirectory(DirectoryPath);
                var name = FileName(_nowMillis(), report.Id);
                var tmpPath = Path.Combine(DirectoryPath, $".{name}.{Guid.NewGuid():N}.tmp");
                var targetPath = Path.Combine(DirectoryPath, name);
                try
                {
                    File.WriteAllText(tmpPath, DiagJson.EncodeReport(report), new UTF8Encoding(false));
                    File.Move(tmpPath, targetPath, overwrite: true);
                }
                finally
                {
                    if (File.Exists(tmpPath))
                    {
                        try { File.Delete(tmpPath); } catch { /* ignore */ }
                    }
                }
                EnforceCapacityUnlocked();
            }
            catch
            {
                // 诊断落盘绝不抛异常影响主流程
            }
        }
    }

    public IReadOnlyList<Named> Load()
    {
        lock (_lock)
        {
            var names = ListNamesUnlocked();
            var output = new List<Named>();
            foreach (var name in names)
            {
                var path = Path.Combine(DirectoryPath, name);
                try
                {
                    var text = File.ReadAllText(path, Encoding.UTF8);
                    var report = DiagJson.DecodeReport(text);
                    if (report is not null)
                    {
                        output.Add(new Named(name, report));
                    }
                    else
                    {
                        try { File.Delete(path); } catch { /* ignore */ }
                    }
                }
                catch
                {
                    try { File.Delete(path); } catch { /* ignore */ }
                }
            }
            return output;
        }
    }

    public void Remove(IEnumerable<string> names)
    {
        lock (_lock)
        {
            foreach (var name in names)
            {
                var path = Path.Combine(DirectoryPath, name);
                if (File.Exists(path))
                {
                    try { File.Delete(path); } catch { /* ignore */ }
                }
            }
        }
    }

    public void Clear()
    {
        lock (_lock)
        {
            foreach (var name in ListNamesUnlocked())
            {
                var path = Path.Combine(DirectoryPath, name);
                try { File.Delete(path); } catch { /* ignore */ }
            }
        }
    }

    private IReadOnlyList<string> ListNamesUnlocked()
    {
        if (!Directory.Exists(DirectoryPath)) return [];
        try
        {
            return Directory.GetFiles(DirectoryPath)
                .Select(Path.GetFileName)
                .Where(n => n is not null && !n.StartsWith('.') && n.EndsWith(".json", StringComparison.Ordinal))
                .Select(n => n!)
                .OrderBy(n => n, StringComparer.Ordinal)
                .ToList();
        }
        catch
        {
            return [];
        }
    }

    private void EnforceCapacityUnlocked()
    {
        var names = ListNamesUnlocked();
        var excess = names.Count - _capacity;
        for (var i = 0; i < excess; i++)
        {
            try { File.Delete(Path.Combine(DirectoryPath, names[i])); } catch { /* ignore */ }
        }
    }

    private static string FileName(long millis, string id)
    {
        var safeMillis = Math.Max(0L, millis).ToString("D19", CultureInfo.InvariantCulture);
        return $"{safeMillis}-{id}.json";
    }
}

/// <summary>
/// 批量组包：每批 ≤20 份且编码后 ≤1 MiB，保持时间序。
/// </summary>
public static class DiagBatching
{
    public static IReadOnlyList<IReadOnlyList<DiagnosticsQueue.Named>> Batches(
        IReadOnlyList<DiagnosticsQueue.Named> items,
        int maxReports = DiagLimits.MaxBatchReports,
        int maxBytes = DiagLimits.MaxBatchBytes)
    {
        var output = new List<IReadOnlyList<DiagnosticsQueue.Named>>();
        var current = new List<DiagnosticsQueue.Named>();
        var currentBytes = 14; // {"reports":[]}

        foreach (var item in items)
        {
            var itemBytes = DiagJson.EncodedSize(item.Report);
            var sep = current.Count > 0 ? 1 : 0;
            if (current.Count > 0 && (current.Count >= maxReports || currentBytes + sep + itemBytes > maxBytes))
            {
                output.Add(current);
                current = [];
                currentBytes = 14;
                sep = 0;
            }
            current.Add(item);
            currentBytes += sep + itemBytes;
        }
        if (current.Count > 0) output.Add(current);
        return output;
    }
}
