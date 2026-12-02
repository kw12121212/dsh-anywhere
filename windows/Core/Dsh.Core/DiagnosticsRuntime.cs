namespace Dsh.Core;

public enum DiagSendOutcome
{
    Delivered,
    Rejected,
    Failed
}

public sealed record DiagnosticsRuntimeDeps(
    DiagnosticsQueue Queue,
    Func<string?> LoadEndpoint,
    Func<string, string, CancellationToken, Task<DiagSendOutcome>> SendAsync,
    string AppVersionName,
    long AppVersionCode,
    string Device,
    string OsVersion,
    Func<long>? NowMillis = null,
    Func<string>? NewId = null);

/// <summary>
/// 诊断上报运行时（diagnostics-reporting 规格）：
/// - 未配置端点时全部路径零行为（不写文件、不发请求）
/// - 崩溃同步原子落盘（不发网络请求，进程随后按默认终止，下次启动由 FlushAsync 补报）
/// - 错误态按原因同会话去重，落盘后尝试冲刷
/// - 4xx 丢弃该批，网络/5xx 失败保留队列，永不抛错阻塞主流程
/// </summary>
public sealed class DiagnosticsRuntime(DiagnosticsRuntimeDeps deps)
{
    private readonly object _dedupLock = new();
    private readonly HashSet<string> _seenErrors = new(StringComparer.Ordinal);
    private readonly SemaphoreSlim _flushGate = new(1, 1);
    private readonly Func<long> _nowMillis = deps.NowMillis ?? (() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
    private readonly Func<string> _newId = deps.NewId ?? (() => Guid.NewGuid().ToString("D"));

    /// <summary>崩溃类报告：同步原子落盘，绝不发起网络请求。</summary>
    public void ReportCrashSync(string thread, string message, string stackTrace)
    {
        if (deps.LoadEndpoint() is null) return;
        deps.Queue.Add(BuildReport(DiagKind.Crash, thread, message, stackTrace));
    }

    /// <summary>连接错误页错误态：同会话同原因至多上报一次，入队并触发一轮冲刷。</summary>
    public async Task RecordLoadErrorAsync(ProbeFailureReason reason, string? rawOrCleanUrl, CancellationToken cancellationToken = default)
    {
        if (deps.LoadEndpoint() is null) return;
        var key = $"load:{reason}";
        lock (_dedupLock)
        {
            if (!_seenErrors.Add(key)) return;
        }
        var redacted = string.IsNullOrWhiteSpace(rawOrCleanUrl) ? "<未配置>" : HarnessUrl.Redact(rawOrCleanUrl);
        var msg = $"harness 加载失败（{reason}）：{redacted}";
        deps.Queue.Add(BuildReport(DiagKind.Error, "main", msg, ""));
        await FlushAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>按批冲刷待发队列直至排空或遇到网络/5xx 失败（4xx 丢弃该批继续）。</summary>
    public async Task FlushAsync(CancellationToken cancellationToken = default)
    {
        if (deps.LoadEndpoint() is null) return;
        await _flushGate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            while (!cancellationToken.IsCancellationRequested)
            {
                var endpoint = deps.LoadEndpoint();
                if (endpoint is null) return;
                var queued = deps.Queue.Load();
                if (queued.Count == 0) return;

                var batches = DiagBatching.Batches(queued);
                var target = ReportsTarget(endpoint);
                foreach (var batch in batches)
                {
                    var body = DiagJson.EncodeBatch(batch.Select(b => b.Report).ToList());
                    DiagSendOutcome outcome;
                    try
                    {
                        outcome = await deps.SendAsync(target, body, cancellationToken).ConfigureAwait(false);
                    }
                    catch
                    {
                        return;
                    }
                    if (outcome is DiagSendOutcome.Delivered or DiagSendOutcome.Rejected)
                    {
                        deps.Queue.Remove(batch.Select(b => b.Name));
                    }
                    else
                    {
                        return;
                    }
                }
            }
        }
        finally
        {
            _flushGate.Release();
        }
    }

    public static string ReportsTarget(string endpoint) => endpoint.TrimEnd('/') + "/api/diagnostics/reports";

    private DiagReport BuildReport(string kind, string thread, string message, string stackTrace)
    {
        var cleanMsg = DiagText.TruncateBytes(DiagText.Sanitize(message), DiagLimits.MaxMessageBytes);
        var cleanStack = DiagText.TruncateBytes(DiagText.Sanitize(stackTrace), DiagLimits.MaxStackBytes);
        return new DiagReport(
            Id: _newId(),
            Kind: kind,
            OccurredAt: DiagJson.FormatUtcRfc3339(_nowMillis()),
            AppVersionName: deps.AppVersionName,
            AppVersionCode: deps.AppVersionCode,
            Device: deps.Device,
            OsVersion: deps.OsVersion,
            Thread: thread,
            Message: cleanMsg,
            StackTrace: cleanStack,
            Breadcrumbs: []);
    }
}
