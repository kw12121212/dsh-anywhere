using System.Text;
using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class DiagnosticsTests
{
    private static string MakeTempDir()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"dsh-diag-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        return dir;
    }

    [Fact]
    public void DiagText_SanitizesAllCredentialPatterns_AndTruncatesUtf8Safely()
    {
        var sensitive = """
            url=https://user:pw123@dsh.example.test/?token=tok999&a=1
            raw token=bare_secret_val
            json {"apiKey":"sk-secret","password":"my pw","cookie":"dsh-auth-1=abc"}
            {"endpoint":"secret-set","payload":{"name":"MY_KEY","value":"super_secret"}}
            Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig
            dsh-auth-main=cookie_val DSH_SECRET_TOKEN='env_secret'
            mcp=dsb_AbCdEfGh12345678
            """;

        var sanitized = DiagText.Sanitize(sensitive);
        foreach (var leaked in new[] { "pw123", "tok999", "bare_secret_val", "sk-secret", "my pw", "super_secret", "eyJhbGciOiJIUzI1NiJ9", "cookie_val", "env_secret", "AbCdEfGh12345678" })
        {
            Assert.DoesNotContain(leaked, sanitized);
        }
        Assert.Contains("https://user:xxxxx@dsh.example.test/?a=1", sanitized);
        Assert.Contains("dsb_***", sanitized);

        // UTF-8 安全字节截断：中文每字 3 字节，截断到 5 字节只保留 1 个完整汉字（3 字节），不产生 U+FFFD
        var truncated = DiagText.TruncateBytes("你好世界", 5);
        Assert.Equal("你", truncated);
        Assert.True(Encoding.UTF8.GetByteCount(truncated) <= 5);
    }

    [Fact]
    public void DiagnosticsQueue_AtomicBounded_DropsCorrupt_AndBatchesByCountAndBytes()
    {
        var dir = MakeTempDir();
        try
        {
            long tick = 1_700_000_000_000;
            var queue = new DiagnosticsQueue(dir, capacity: 3, nowMillis: () => tick += 10);
            for (var i = 1; i <= 5; i++)
            {
                queue.Add(new DiagReport($"id-{i}", DiagKind.Error, "2026-12-01T00:00:00.000Z", "1.10.0", 11000, "PC", "Win11", "main", $"msg-{i}", "", []));
            }
            // 容量 3：最旧的 id-1、id-2 被删，保留 id-3/4/5
            var loaded = queue.Load();
            Assert.Equal(["id-3", "id-4", "id-5"], loaded.Select(x => x.Report.Id).ToArray());

            // 损坏文件读取时自动丢弃，不阻断正常报告
            File.WriteAllText(Path.Combine(dir, "0000000000000000001-corrupt.json"), "{broken");
            var afterCorrupt = queue.Load();
            Assert.Equal(3, afterCorrupt.Count);
            Assert.False(File.Exists(Path.Combine(dir, "0000000000000000001-corrupt.json")));

            // 批量组包：按数量上限切分
            var batches = DiagBatching.Batches(afterCorrupt, maxReports: 2);
            Assert.Equal(2, batches.Count);
            Assert.Equal(2, batches[0].Count);
            Assert.Single(batches[1]);

            queue.Clear();
            Assert.Empty(queue.Load());
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Fact]
    public async Task DiagnosticsRuntime_UnconfiguredZeroBehavior_CrashNextLaunch_Dedup_And4xxDrop()
    {
        var dir = MakeTempDir();
        try
        {
            string? endpoint = null;
            var sentPayloads = new List<(string Target, string Body)>();
            var nextOutcome = DiagSendOutcome.Delivered;
            var queueDir = Path.Combine(dir, "diagnostics-queue");
            var queue = new DiagnosticsQueue(queueDir);

            var runtime = new DiagnosticsRuntime(new DiagnosticsRuntimeDeps(
                Queue: queue,
                LoadEndpoint: () => endpoint,
                SendAsync: (target, body, _) =>
                {
                    sentPayloads.Add((target, body));
                    return Task.FromResult(nextOutcome);
                },
                AppVersionName: "1.10.0",
                AppVersionCode: 11000,
                Device: "WinPC",
                OsVersion: "Windows 11"));

            // 1. 未配置端点时零行为：不落盘不发请求
            runtime.ReportCrashSync("main", "boom token=abc", "stack");
            await runtime.RecordLoadErrorAsync(ProbeFailureReason.Refused, "http://127.0.0.1:13080/?token=abc");
            await runtime.FlushAsync();
            Assert.False(Directory.Exists(queueDir));
            Assert.Empty(sentPayloads);

            // 2. 配置端点后崩溃仅同步落盘不发请求；下次启动 Flush 补报且无明文凭据
            endpoint = "https://diag.example.ts.net:18790/";
            runtime.ReportCrashSync("ui", "Crash with https://host.ts.net/?token=leak123 and dsh-auth-1=cookieVal", "at MainWindow");
            Assert.Empty(sentPayloads);
            Assert.Single(queue.Load());

            await runtime.FlushAsync();
            var delivered = Assert.Single(sentPayloads);
            Assert.Equal("https://diag.example.ts.net:18790/api/diagnostics/reports", delivered.Target);
            Assert.Contains("\"platform\":\"dsh_desktop\"", delivered.Body);
            Assert.Contains("\"kind\":\"crash\"", delivered.Body);
            Assert.DoesNotContain("leak123", delivered.Body);
            Assert.DoesNotContain("cookieVal", delivered.Body);
            Assert.Empty(queue.Load());

            // 3. 错误态同会话同原因去重（只报 1 份），不同原因可再报
            sentPayloads.Clear();
            await runtime.RecordLoadErrorAsync(ProbeFailureReason.Refused, "http://127.0.0.1:13080/?token=t1");
            await runtime.RecordLoadErrorAsync(ProbeFailureReason.Refused, "http://127.0.0.1:13080/?token=t2");
            Assert.Single(sentPayloads);
            Assert.DoesNotContain("t1", sentPayloads[0].Body);

            // 4. 发送失败保留在队列，4xx 丢弃不再重试
            sentPayloads.Clear();
            nextOutcome = DiagSendOutcome.Failed;
            await runtime.RecordLoadErrorAsync(ProbeFailureReason.Dns, "https://host.ts.net/");
            Assert.Single(queue.Load());

            nextOutcome = DiagSendOutcome.Rejected; // 4xx
            await runtime.FlushAsync();
            Assert.Empty(queue.Load());
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }
}
