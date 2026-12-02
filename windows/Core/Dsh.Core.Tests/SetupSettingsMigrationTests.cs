using System.Net.Sockets;
using System.Runtime.CompilerServices;
using System.Text;
using Dsh.Core;
using Xunit;

namespace Dsh.Core.Tests;

public sealed class SetupSettingsMigrationTests
{
    private sealed class XorProtector : ICookieProtector
    {
        public byte[] Protect(byte[] plaintext) => plaintext.Select(b => (byte)(b ^ 0x3C)).ToArray();
        public byte[] Unprotect(byte[] ciphertext) => ciphertext.Select(b => (byte)(b ^ 0x3C)).ToArray();
    }

    private sealed class FakeHttp(Func<HttpRequestSpec, HttpResponseSpec> handler) : IHttpTransport
    {
        public int Calls { get; private set; }
        public Task<HttpResponseSpec> SendAsync(HttpRequestSpec request, CancellationToken cancellationToken = default)
        {
            Calls++;
            return Task.FromResult(handler(request));
        }
    }

    private sealed class FakeSse(Func<int, CancellationToken, IAsyncEnumerable<string>> opener) : ISseStream
    {
        private int _count;
        public int OpenCount => _count;
        public Task<IAsyncEnumerable<string>> OpenAsync(string url, IReadOnlyList<(string Name, string Value)> headers, CancellationToken cancellationToken = default)
            => Task.FromResult(opener(Interlocked.Increment(ref _count), cancellationToken));
    }

    private static async IAsyncEnumerable<string> HoldHello([EnumeratorCancellation] CancellationToken ct)
    {
        yield return "id: b:1\nevent: hello\ndata: {\"revision\":1694,\"api\":1,\"boot\":\"b\",\"seq\":1,\"resumed\":false}\n\n";
        await Task.Delay(Timeout.InfiniteTimeSpan, ct).ConfigureAwait(false);
    }

    private static string MakeTempDir()
    {
        var dir = Path.Combine(Path.GetTempPath(), $"dsh-setup-{Guid.NewGuid():N}");
        Directory.CreateDirectory(dir);
        return dir;
    }

    [Fact]
    public void DiagnosticsEndpointConfig_ValidatesHttpsOnly_AndAtomicRoundTrip()
    {
        Assert.Equal("https://diag.example.ts.net:18790/", DiagnosticsEndpointConfig.Validate("  HTTPS://DIAG.EXAMPLE.TS.NET:18790#frag  "));
        Assert.Equal("https://diag.example.test/api", DiagnosticsEndpointConfig.Validate("https://diag.example.test:443/api"));
        Assert.Equal("https://[::1]:18790/", DiagnosticsEndpointConfig.Validate("https://[0:0:0:0:0:0:0:1]:18790"));

        Assert.Null(DiagnosticsEndpointConfig.Validate(""));
        Assert.Null(DiagnosticsEndpointConfig.Validate("http://diag.example.test/"));
        Assert.Null(DiagnosticsEndpointConfig.Validate("ftp://diag.example.test/"));
        Assert.Null(DiagnosticsEndpointConfig.Validate("https://diag.example.test/?token=abc"));
        Assert.Null(DiagnosticsEndpointConfig.Validate("https://user:pass@diag.example.test/"));
        Assert.Null(DiagnosticsEndpointConfig.Validate("https://diag.example.test/\r\nX:1"));
        Assert.Null(DiagnosticsEndpointConfig.Validate("https://diag.example.test/%zz"));

        var dir = MakeTempDir();
        try
        {
            var store = new DiagnosticsEndpointStore(dir);
            Assert.Equal(DiagnosticsEndpointLoadResult.Missing, store.Load());
            Assert.False(store.Exists());

            var saved = store.Save("https://diag.example.ts.net:18790");
            Assert.Equal("https://diag.example.ts.net:18790/", saved);
            Assert.Equal(DiagnosticsEndpointLoadResult.Ok("https://diag.example.ts.net:18790/"), store.Load());
            Assert.Equal([DiagnosticsEndpointConfig.FileName], Directory.GetFiles(dir).Select(Path.GetFileName).ToList());

            Assert.Throws<ArgumentException>(() => store.Save("http://insecure.test/"));
            Assert.Equal(DiagnosticsEndpointLoadResult.Ok("https://diag.example.ts.net:18790/"), store.Load());

            store.Clear();
            Assert.Equal(DiagnosticsEndpointLoadResult.Missing, store.Load());
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Fact]
    public void ElectronConfigMigrator_ReadonlyMigration_Priority_CorruptNativeNoOverwrite_AndInvalidDiagIgnored()
    {
        var root = MakeTempDir();
        try
        {
            var nativeDir = Path.Combine(root, "native");
            var electronPrimary = Path.Combine(root, "DSH Anywhere");
            var electronFallback = Path.Combine(root, "dsh-anywhere");
            Directory.CreateDirectory(electronPrimary);
            Directory.CreateDirectory(electronFallback);

            var primaryConfigPath = Path.Combine(electronPrimary, "config.json");
            var primaryDiagPath = Path.Combine(electronPrimary, "diagnostics.json");
            var primaryCookiePath = Path.Combine(electronPrimary, "Cookies");
            File.WriteAllText(primaryConfigPath, """{"harnessURL":"https://primary.ts.net/?token=leak123"}""");
            File.WriteAllText(primaryDiagPath, """{"diagnosticsEndpoint":"https://diag.ts.net:18790"}""");
            File.WriteAllText(primaryCookiePath, "sqlite-binary-stub");
            File.WriteAllText(Path.Combine(electronFallback, "config.json"), """{"harnessURL":"https://fallback.ts.net/"}""");

            var beforeConfig = File.ReadAllText(primaryConfigPath);
            var beforeDiag = File.ReadAllText(primaryDiagPath);

            var result = ElectronConfigMigrator.MigrateIfNeeded(nativeDir, [electronPrimary, electronFallback]);
            Assert.True(result.DidMigrateHarnessUrl);
            Assert.Equal("https://primary.ts.net/", result.MigratedHarnessUrl);
            Assert.Equal("https://diag.ts.net:18790/", result.MigratedDiagnosticsEndpoint);

            // 原生落盘无 token，不迁移 cookie 文件
            Assert.Equal(HarnessConfigLoadResult.Ok("https://primary.ts.net/"), new HarnessConfigStore(nativeDir).Load());
            Assert.DoesNotContain("leak123", File.ReadAllText(Path.Combine(nativeDir, "config.json")));
            Assert.Equal(DiagnosticsEndpointLoadResult.Ok("https://diag.ts.net:18790/"), new DiagnosticsEndpointStore(nativeDir).Load());
            Assert.False(File.Exists(Path.Combine(nativeDir, SessionCookieStore.FileName)));

            // Electron 源目录绝对只读
            Assert.Equal(beforeConfig, File.ReadAllText(primaryConfigPath));
            Assert.Equal(beforeDiag, File.ReadAllText(primaryDiagPath));
            Assert.True(File.Exists(primaryCookiePath));

            // 损坏的原生 config.json 绝不触发迁移覆盖
            var corruptNativeDir = Path.Combine(root, "corrupt-native");
            Directory.CreateDirectory(corruptNativeDir);
            File.WriteAllText(Path.Combine(corruptNativeDir, "config.json"), "{broken-json");
            var skipped = ElectronConfigMigrator.MigrateIfNeeded(corruptNativeDir, [electronPrimary]);
            Assert.False(skipped.DidMigrateAnything);
            Assert.Equal("{broken-json", File.ReadAllText(Path.Combine(corruptNativeDir, "config.json")));

            // Electron diagnostics.json 非法（http）时仅迁 harnessURL，忽略非法诊断端点
            var invalidDiagElectron = Path.Combine(root, "invalid-diag-electron");
            var nativeDir2 = Path.Combine(root, "native2");
            Directory.CreateDirectory(invalidDiagElectron);
            File.WriteAllText(Path.Combine(invalidDiagElectron, "config.json"), """{"harnessURL":"http://127.0.0.1:13080/"}""");
            File.WriteAllText(Path.Combine(invalidDiagElectron, "diagnostics.json"), """{"diagnosticsEndpoint":"http://not-https.test/"}""");
            var partial = ElectronConfigMigrator.MigrateIfNeeded(nativeDir2, [invalidDiagElectron]);
            Assert.Equal("http://127.0.0.1:13080/", partial.MigratedHarnessUrl);
            Assert.Null(partial.MigratedDiagnosticsEndpoint);
            Assert.False(new DiagnosticsEndpointStore(nativeDir2).Exists());
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    [Fact]
    public async Task Controller_StartupMigrationShowsReauthWithFlags_AndSaveSettingsUrlSemantics()
    {
        var root = MakeTempDir();
        try
        {
            var nativeDir = Path.Combine(root, "native");
            var electronDir = Path.Combine(root, "DSH Anywhere");
            Directory.CreateDirectory(electronDir);
            File.WriteAllText(Path.Combine(electronDir, "config.json"), """{"harnessURL":"http://127.0.0.1:13080/"}""");
            File.WriteAllText(Path.Combine(electronDir, "diagnostics.json"), """{"diagnosticsEndpoint":"https://diag.example.test/"}""");

            var reauthTcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var onlineTcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var failNextProbe = false;

            var probe = new FakeHttp(req =>
            {
                if (failNextProbe) throw new SocketException((int)SocketError.ConnectionRefused);
                if (req.Url.Contains("token="))
                {
                    return new HttpResponseSpec(303, [("Set-Cookie", "dsh-auth-1=ok; Path=/"), ("Location", "/")], []);
                }
                return new HttpResponseSpec(200, [], []);
            });
            var api = new FakeHttp(req =>
            {
                var body = Encoding.UTF8.GetString(req.Body ?? []);
                if (body.Contains("\"endpoint\":\"update-check\""))
                    return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(TestFixtures.DsbotText("update-check-043.json")));
                if (body.Contains("\"endpoint\":\"hello\""))
                    return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(TestFixtures.DsbotText("hello.json")));
                return new HttpResponseSpec(200, [], Encoding.UTF8.GetBytes(TestFixtures.DsbotText("state-full.json")));
            });
            var sse = new FakeSse((_, ct) => HoldHello(ct));

            var controller = new WindowsSessionController(
                new HarnessConfigStore(nativeDir),
                new SessionCookieStore(nativeDir, new XorProtector()),
                probe, api, sse,
                electronConfigDirectories: [electronDir],
                onSnapshot: snap =>
                {
                    if (snap.Screen == WindowsScreenKind.AuthExpired) reauthTcs.TrySetResult(true);
                    if (snap.Screen == WindowsScreenKind.Connected && snap.Status == WindowsConnectionStatus.Online) onlineTcs.TrySetResult(true);
                });

            // 1. 首次启动命中 Electron 迁移 -> 带入配置但缺 cookie -> 进入带迁移标记的重认证页
            controller.Start();
            await reauthTcs.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.True(controller.CurrentSnapshot.MigratedFromElectron);
            Assert.True(controller.CurrentSnapshot.MigratedDiagnosticsEndpoint);
            Assert.Equal("http://127.0.0.1:13080/", controller.CurrentSnapshot.CleanUrl);

            // 2. 重认证后在线，迁移标记清除
            var authOutcome = await controller.SaveSettingsUrlAsync("http://127.0.0.1:13080/?token=fresh1");
            Assert.IsType<SettingsSaveOutcome.Saved>(authOutcome);
            await onlineTcs.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.False(controller.CurrentSnapshot.MigratedFromElectron);

            // 3. 在线且未改地址（无 token）保存 -> Unchanged，SSE 连接不中断不重开
            var opensBefore = sse.OpenCount;
            var unchangedOutcome = await controller.SaveSettingsUrlAsync("http://127.0.0.1:13080/");
            Assert.IsType<SettingsSaveOutcome.Unchanged>(unchangedOutcome);
            Assert.Equal(opensBefore, sse.OpenCount);

            // 4. 同一地址带新 token 保存 -> 重建会话并重连
            var tokenOutcome = await controller.SaveSettingsUrlAsync("http://127.0.0.1:13080/?token=fresh2");
            Assert.IsType<SettingsSaveOutcome.Saved>(tokenOutcome);
            await Task.Delay(100);
            Assert.True(sse.OpenCount > opensBefore);

            // 5. 保存不可达新地址失败 -> 保留旧配置、不泄露 token
            failNextProbe = true;
            var failed = Assert.IsType<SettingsSaveOutcome.Failed>(
                await controller.SaveSettingsUrlAsync("https://broken.example.test/?token=secret999"));
            Assert.DoesNotContain("secret999", failed.Message);
            Assert.Equal(HarnessConfigLoadResult.Ok("http://127.0.0.1:13080/"), new HarnessConfigStore(nativeDir).Load());

            controller.Stop();
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }
}
