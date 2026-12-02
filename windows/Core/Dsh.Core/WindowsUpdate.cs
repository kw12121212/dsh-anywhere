using System.Text;

namespace Dsh.Core;

/// <summary>
/// Windows 原生客户端自更新纯逻辑（windows-self-update）：
/// latest.json 的 windows 子对象解析（向后兼容 Android 顶层字段与 macos 子对象）、
/// 文件名防篡改推导、版本比较、sha256 十六进制校验、仅 https 更新源校验，以及
/// 退出后静默安装自动重启（失败回退交互安装）的 PowerShell 引导脚本构造。
/// </summary>
public static class WindowsUpdate
{
    public sealed record Manifest(
        string Version,
        string Installer,
        string Sha256,
        long? Size);

    public sealed record CheckResult(bool HasUpdate, Manifest? Manifest)
    {
        public static readonly CheckResult UpToDate = new(false, null);
        public static CheckResult Available(Manifest manifest) => new(true, manifest);
    }

    public static string ExpectedInstallerName(string version) =>
        $"dsh-anywhere_{version}_windows_amd64_installer.exe";

    public static bool TryParseSemVer(string? raw, out (int Major, int Minor, int Patch) parsed)
    {
        parsed = default;
        if (string.IsNullOrWhiteSpace(raw)) return false;
        var trimmed = raw.Trim();
        // 去掉可能附带的 +metadata 或前导 v（仅在严格比对时要求纯 x.y.z）
        var parts = trimmed.Split('.');
        if (parts.Length != 3) return false;
        if (!TryParseNonNegInt(parts[0], out var major)) return false;
        if (!TryParseNonNegInt(parts[1], out var minor)) return false;
        if (!TryParseNonNegInt(parts[2], out var patch)) return false;
        parsed = (major, minor, patch);
        return true;
    }

    public static int CompareVersions(string left, string right)
    {
        if (!TryParseSemVer(left, out var a) || !TryParseSemVer(right, out var b))
            return 0;
        var c = a.Major.CompareTo(b.Major);
        if (c != 0) return c;
        c = a.Minor.CompareTo(b.Minor);
        if (c != 0) return c;
        return a.Patch.CompareTo(b.Patch);
    }

    public static bool IsHex64(string? value)
    {
        if (value is null || value.Length != 64) return false;
        foreach (var ch in value)
        {
            var isHex = (ch >= '0' && ch <= '9')
                || (ch >= 'a' && ch <= 'f')
                || (ch >= 'A' && ch <= 'F');
            if (!isHex) return false;
        }
        return true;
    }

    /// <summary>
    /// 解析 latest.json：只读顶层 windows 子对象（Android 顶层字段与 macos 子对象保持忽略与兼容）。
    /// 缺字段、版本号非法、installer 不等于按版本推导的约定名或 sha256 非 64 位 hex 时返回 null。
    /// </summary>
    public static Manifest? ParseManifest(DshJsonValue? root)
    {
        var win = root?.AsObject?.GetObject("windows");
        if (win is null) return null;

        var version = win.GetNonEmptyString("version");
        if (version is null || !TryParseSemVer(version, out _)) return null;

        // 资产名必须与版本号严格匹配，杜绝清单注入任意文件名或路径穿越。
        var installer = win.GetNonEmptyString("installer");
        if (installer is null || !string.Equals(installer, ExpectedInstallerName(version), StringComparison.Ordinal))
            return null;

        var sha256 = win.GetNonEmptyString("sha256");
        if (!IsHex64(sha256)) return null;

        long? size = null;
        if (win.GetLong("size") is { } parsedSize && parsedSize >= 0)
        {
            size = parsedSize;
        }

        return new Manifest(version, installer, sha256!.ToLowerInvariant(), size);
    }

    /// <summary>
    /// 判断清单版本是否高于当前运行版本。当前版本可带构建后缀（如 1.10.0+abc 或 1.10.0.0），提取前 3 段比对。
    /// </summary>
    public static CheckResult Check(Manifest? manifest, string? currentVersion)
    {
        if (manifest is null) return CheckResult.UpToDate;
        var normalizedCurrent = NormalizeCurrentVersion(currentVersion);
        if (normalizedCurrent is null) return CheckResult.UpToDate;
        return CompareVersions(manifest.Version, normalizedCurrent) > 0
            ? CheckResult.Available(manifest)
            : CheckResult.UpToDate;
    }

    public static string? NormalizeCurrentVersion(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var s = raw.Trim();
        var plus = s.IndexOf('+');
        if (plus >= 0) s = s[..plus];
        var dash = s.IndexOf('-');
        if (dash >= 0) s = s[..dash];
        var parts = s.Split('.');
        if (parts.Length < 3) return null;
        var candidate = $"{parts[0]}.{parts[1]}.{parts[2]}";
        return TryParseSemVer(candidate, out _) ? candidate : null;
    }

    public static bool Sha256Matches(string? computed, string? expected)
    {
        if (!IsHex64(computed) || !IsHex64(expected)) return false;
        return string.Equals(computed, expected, StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>更新源地址约束：仅接受 https:// 且带非空主机、无用户凭据、无 query/fragment。</summary>
    public static bool SourceValid(string? url)
    {
        if (string.IsNullOrWhiteSpace(url)) return false;
        var trimmed = url.Trim();
        if (!trimmed.StartsWith("https://", StringComparison.OrdinalIgnoreCase)) return false;
        if (!Uri.TryCreate(trimmed, UriKind.Absolute, out var uri)) return false;
        if (!string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase)) return false;
        if (string.IsNullOrEmpty(uri.Host)) return false;
        if (!string.IsNullOrEmpty(uri.UserInfo)) return false;
        if (!string.IsNullOrEmpty(uri.Query) || !string.IsNullOrEmpty(uri.Fragment)) return false;
        return true;
    }

    public static string ManifestUrl(string source)
    {
        var root = source.Trim().TrimEnd('/');
        return $"{root}/latest.json";
    }

    public static string InstallerUrl(string source, Manifest manifest)
    {
        var root = source.Trim().TrimEnd('/');
        return $"{root}/{manifest.Installer}";
    }

    /// <summary>
    /// 构造独立 PowerShell 静默升级引导脚本：
    /// 1. 等待原进程 PID 退出（最多 30s），避免安装文件占用；
    /// 2. 静默运行 Inno Setup 安装程序（/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /CLOSEAPPLICATIONS /FORCECLOSEAPPLICATIONS）；
    /// 3. ExitCode == 0 时重新启动应用并尝试清理临时安装包；
    /// 4. ExitCode != 0 时以交互模式打开安装程序，交给用户手动完成。
    /// </summary>
    public static string BuildSilentUpgradePowerShellScript(int parentPid, string installerPath, string appExePath)
    {
        var escapedInstaller = EscapePowerShellSingleQuoted(installerPath);
        var escapedApp = EscapePowerShellSingleQuoted(appExePath);
        return string.Join("\n", [
            "$ErrorActionPreference = 'SilentlyContinue'",
            $"$parentPid = {parentPid}",
            $"$installer = '{escapedInstaller}'",
            $"$appExe = '{escapedApp}'",
            "for ($i = 0; $i -lt 60; $i++) {",
            "  if (-not (Get-Process -Id $parentPid -ErrorAction SilentlyContinue)) { break }",
            "  Start-Sleep -Milliseconds 500",
            "}",
            "$p = Start-Process -FilePath $installer -ArgumentList '/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART','/CLOSEAPPLICATIONS','/FORCECLOSEAPPLICATIONS' -Wait -PassThru",
            "if ($p -and $p.ExitCode -eq 0) {",
            "  if (Test-Path -LiteralPath $appExe) { Start-Process -FilePath $appExe }",
            "  Remove-Item -LiteralPath $installer -Force -ErrorAction SilentlyContinue",
            "} else {",
            "  if (Test-Path -LiteralPath $installer) { Start-Process -FilePath $installer }",
            "}"
        ]);
    }

    public static string EncodePowerShellCommand(string script) =>
        Convert.ToBase64String(Encoding.Unicode.GetBytes(script));

    public static string FormatByteSize(long bytes)
    {
        if (bytes < 1024) return $"{bytes} B";
        if (bytes < 1024 * 1024) return $"{bytes / 1024.0:F1} KB";
        return $"{bytes / (1024.0 * 1024.0):F1} MB";
    }

    private static string EscapePowerShellSingleQuoted(string value) =>
        value.Replace("'", "''", StringComparison.Ordinal);

    private static bool TryParseNonNegInt(string token, out int value)
    {
        value = 0;
        if (token.Length == 0) return false;
        foreach (var ch in token)
        {
            if (ch < '0' || ch > '9') return false;
        }
        return int.TryParse(token, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out value);
    }
}
