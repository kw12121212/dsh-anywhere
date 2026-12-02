using System.Diagnostics;
using System.Net.Http;
using System.Security.Cryptography;
using Dsh.Core;

namespace Dsh.App;

/// <summary>
/// Windows 原生客户端自更新执行器（windows-self-update）：
/// 使用完全独立、禁用 CookieContainer 的 HttpClient 与自托管更新源通信（与 harness 会话彻底隔离），
/// 流式下载安装程序至 %TEMP%\dsh-anywhere-update 并边下边算 SHA-256；校验不符立即删除并拒绝安装；
/// 校验通过后启动独立无窗口 PowerShell 升级引导（等待当前 PID 退出 -> 静默安装 -> 自动重启，失败则打开安装程序交给用户手动完成）。
/// </summary>
internal sealed class WindowsSelfUpdater : IDisposable
{
    private readonly HttpClient _http;

    public WindowsSelfUpdater()
    {
        var handler = new SocketsHttpHandler
        {
            UseCookies = false,
            AllowAutoRedirect = true,
            MaxAutomaticRedirections = 5,
            ConnectTimeout = TimeSpan.FromSeconds(15)
        };
        _http = new HttpClient(handler)
        {
            Timeout = TimeSpan.FromMinutes(15)
        };
        _http.DefaultRequestHeaders.UserAgent.ParseAdd("DSH-Anywhere-Windows-Updater");
    }

    public sealed record CheckOutcome(bool HasUpdate, WindowsUpdate.Manifest? Manifest, string Message);

    public async Task<CheckOutcome> CheckAsync(string sourceUrl, string currentVersion, CancellationToken ct)
    {
        if (!WindowsUpdate.SourceValid(sourceUrl))
        {
            throw new InvalidOperationException("更新源地址无效：仅支持 https:// 开头的完整地址。");
        }

        var manifestUrl = WindowsUpdate.ManifestUrl(sourceUrl);
        using var req = new HttpRequestMessage(HttpMethod.Get, manifestUrl);
        using var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseContentRead, ct);
        if (!resp.IsSuccessStatusCode)
        {
            throw new InvalidOperationException($"检查更新失败：更新源返回 HTTP {(int)resp.StatusCode}。");
        }

        var body = await resp.Content.ReadAsStringAsync(ct);
        var parsed = DshJson.Parse(body);
        var manifest = WindowsUpdate.ParseManifest(parsed);
        if (manifest is null)
        {
            throw new InvalidOperationException("更新清单 latest.json 中缺少合法的 windows 条目。");
        }

        var check = WindowsUpdate.Check(manifest, currentVersion);
        if (!check.HasUpdate || check.Manifest is null)
        {
            return new CheckOutcome(false, null, $"当前已是最新版本（v{WindowsUpdate.NormalizeCurrentVersion(currentVersion) ?? currentVersion}）。");
        }

        var sizeText = check.Manifest.Size is { } sz ? $"（{WindowsUpdate.FormatByteSize(sz)}）" : "";
        return new CheckOutcome(true, check.Manifest, $"发现新版本 v{check.Manifest.Version}{sizeText}，点击「下载并安装」开始更新。");
    }

    /// <summary>
    /// 流式下载安装程序至 %TEMP%\dsh-anywhere-update 并校验 sha256；校验不符立即删除临时文件并抛错。
    /// </summary>
    public async Task<string> DownloadAndVerifyAsync(
        string sourceUrl,
        WindowsUpdate.Manifest manifest,
        IProgress<(long Downloaded, long? Total)>? progress,
        CancellationToken ct)
    {
        if (!WindowsUpdate.SourceValid(sourceUrl))
        {
            throw new InvalidOperationException("更新源地址无效：仅支持 https:// 开头的完整地址。");
        }

        var url = WindowsUpdate.InstallerUrl(sourceUrl, manifest);
        var updateDir = Path.Combine(Path.GetTempPath(), "dsh-anywhere-update");
        Directory.CreateDirectory(updateDir);

        var finalPath = Path.Combine(updateDir, manifest.Installer);
        var partPath = Path.Combine(updateDir, $".{manifest.Installer}.{Guid.NewGuid():N}.part");
        var verified = false;

        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, url);
            using var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
            if (!resp.IsSuccessStatusCode)
            {
                throw new InvalidOperationException($"下载安装包失败：更新源返回 HTTP {(int)resp.StatusCode}。");
            }

            var totalBytes = resp.Content.Headers.ContentLength ?? manifest.Size;
            await using var remoteStream = await resp.Content.ReadAsStreamAsync(ct);
            using var hasher = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);

            await using (var fileStream = new FileStream(partPath, FileMode.Create, FileAccess.Write, FileShare.None, 65536, useAsync: true))
            {
                var buffer = new byte[65536];
                long downloaded = 0;
                int read;
                while ((read = await remoteStream.ReadAsync(buffer, ct)) > 0)
                {
                    await fileStream.WriteAsync(buffer.AsMemory(0, read), ct);
                    hasher.AppendData(buffer, 0, read);
                    downloaded += read;
                    progress?.Report((downloaded, totalBytes));
                }
                await fileStream.FlushAsync(ct);
            }

            var actualHash = Convert.ToHexString(hasher.GetHashAndReset()).ToLowerInvariant();
            if (!WindowsUpdate.Sha256Matches(actualHash, manifest.Sha256))
            {
                TryDeleteFile(partPath);
                throw new InvalidOperationException(
                    $"安装包校验失败（sha256 不匹配：实算 {actualHash[..12]}…，期望 {manifest.Sha256[..12]}…）。已删除临时文件并拒绝安装。");
            }

            File.Move(partPath, finalPath, overwrite: true);
            verified = true;
            return finalPath;
        }
        finally
        {
            if (!verified)
            {
                TryDeleteFile(partPath);
            }
        }
    }

    /// <summary>
    /// 启动独立无窗口 PowerShell 升级引导进程：等待当前应用退出 -> 静默安装 -> 成功重启应用，失败打开安装程序手动安装。
    /// </summary>
    public static void LaunchSilentInstallAndRestart(string installerPath)
    {
        var defaultInstalledExe = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Programs",
            "DSH Anywhere",
            "DshAnywhere.exe");
        var appExe = !string.IsNullOrWhiteSpace(Environment.ProcessPath) && File.Exists(Environment.ProcessPath)
            ? Environment.ProcessPath
            : defaultInstalledExe;

        var script = WindowsUpdate.BuildSilentUpgradePowerShellScript(Environment.ProcessId, installerPath, appExe);
        var encoded = WindowsUpdate.EncodePowerShellCommand(script);

        var psi = new ProcessStartInfo
        {
            FileName = "powershell.exe",
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden
        };
        psi.ArgumentList.Add("-NoProfile");
        psi.ArgumentList.Add("-NonInteractive");
        psi.ArgumentList.Add("-WindowStyle");
        psi.ArgumentList.Add("Hidden");
        psi.ArgumentList.Add("-ExecutionPolicy");
        psi.ArgumentList.Add("Bypass");
        psi.ArgumentList.Add("-EncodedCommand");
        psi.ArgumentList.Add(encoded);

        Process.Start(psi);
    }

    private static void TryDeleteFile(string path)
    {
        try
        {
            if (File.Exists(path)) File.Delete(path);
        }
        catch
        {
            // 忽略清理异常
        }
    }

    public void Dispose() => _http.Dispose();
}
