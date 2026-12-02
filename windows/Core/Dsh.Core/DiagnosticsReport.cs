using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Dsh.Core;

public static class DiagKind
{
    public const string Crash = "crash";
    public const string Anr = "anr";
    public const string Error = "error";
}

public static class DiagPlatform
{
    public const string DshDesktop = "dsh_desktop";
}

public static class DiagLimits
{
    public const int MaxMessageBytes = 4 << 10;
    public const int MaxStackBytes = 64 << 10;
    public const int MaxBreadcrumbLines = 200;
    public const int MaxBreadcrumbBytes = 1 << 10;
    public const int MaxBatchReports = 20;
    public const int MaxBatchBytes = 1 << 20;
    public const int DefaultQueueCapacity = 50;
}

public sealed record DiagReport(
    string Id,
    string Kind,
    string OccurredAt,
    string AppVersionName,
    long AppVersionCode,
    string Device,
    string OsVersion,
    string Thread,
    string Message,
    string StackTrace,
    IReadOnlyList<string> Breadcrumbs)
{
    public bool Equals(DiagReport? other) =>
        other is not null &&
        Id == other.Id &&
        Kind == other.Kind &&
        OccurredAt == other.OccurredAt &&
        AppVersionName == other.AppVersionName &&
        AppVersionCode == other.AppVersionCode &&
        Device == other.Device &&
        OsVersion == other.OsVersion &&
        Thread == other.Thread &&
        Message == other.Message &&
        StackTrace == other.StackTrace &&
        Breadcrumbs.SequenceEqual(other.Breadcrumbs);

    public override int GetHashCode() => HashCode.Combine(Id, Kind, OccurredAt, AppVersionName, Message);
}

/// <summary>
/// 报告文本脱敏与 UTF-8 安全字节截断（与 android/core DiagText 及 macos/Core DiagText 清单完全对齐）。
/// </summary>
public static partial class DiagText
{
    [GeneratedRegex(@"https?://[^\s""'<>]+")]
    private static partial Regex UrlTokenRegex();

    [GeneratedRegex(@"token=[^&\s""'<>]*")]
    private static partial Regex TokenValueRegex();

    [GeneratedRegex(@"(?i)(""(?:passphrase|secret|secretValue|secret_value|password|apiKey|api_key|clientSecret|client_secret|accessToken|access_token|refreshToken|refresh_token|token|authorization|cookie|audioBase64|audio_base64)""\s*:\s*)""(?:[^""\\]|\\.)*""")]
    private static partial Regex JsonSecretFieldRegex();

    [GeneratedRegex(@"(?i)(""secret-set""[\s\S]*?""value""\s*:\s*)""(?:[^""\\]|\\.)*""")]
    private static partial Regex JsonSecretSetValueRegex();

    [GeneratedRegex(@"(?i)\b((?:DSH_SECRET_[A-Z0-9_]+|passphrase|secret|password|api_key|apiKey|clientSecret|client_secret|dsh-auth[A-Za-z0-9_-]*|audioBase64|audio_base64)\s*[=:]\s*)(?:""(?:[^""\\]|\\.)*""|'(?:[^'\\]|\\.)*'|[^\s&""',;}\]]+)")]
    private static partial Regex KvSecretValueRegex();

    [GeneratedRegex(@"(?i)\b(Authorization\s*:\s*(?:Bearer|Basic)\s+)[^\s""',;}\]]+")]
    private static partial Regex AuthHeaderRegex();

    [GeneratedRegex(@"(?<![A-Za-z0-9])dsb_[A-Za-z0-9_-]{8,}")]
    private static partial Regex McpClientTokenRegex();

    public static string TruncateBytes(string text, int maxBytes)
    {
        if (maxBytes <= 0 || text.Length == 0) return "";
        var bytes = Encoding.UTF8.GetBytes(text);
        if (bytes.Length <= maxBytes) return text;

        var end = maxBytes;
        // 回退 UTF-8 续字节（10xxxxxx），绝不切开多字节字符或代理对
        while (end > 0 && (bytes[end] & 0xC0) == 0x80)
        {
            end--;
        }
        return Encoding.UTF8.GetString(bytes, 0, end);
    }

    public static string Sanitize(string text)
    {
        if (text.Length == 0) return "";
        var redactedUrls = UrlTokenRegex().Replace(text, m => HarnessUrl.Redact(m.Value));
        var noJsonSecrets = JsonSecretFieldRegex().Replace(redactedUrls, "$1\"***\"");
        var noSecretSet = JsonSecretSetValueRegex().Replace(noJsonSecrets, "$1\"***\"");
        var noAuthHeader = AuthHeaderRegex().Replace(noSecretSet, "$1***");
        var noKvSecrets = KvSecretValueRegex().Replace(noAuthHeader, "$1***");
        var noMcpTokens = McpClientTokenRegex().Replace(noKvSecrets, "dsb_***");
        return TokenValueRegex().Replace(noMcpTokens, "token=***");
    }

    public static string Breadcrumb(string line) =>
        TruncateBytes(Sanitize(line), DiagLimits.MaxBreadcrumbBytes);
}

/// <summary>
/// 诊断报告封闭字段集的 JSON 编解码（与 pca POST /api/diagnostics/reports 契约对齐）。
/// </summary>
public static class DiagJson
{
    public static string EncodeReport(DiagReport r)
    {
        var crumbs = string.Join(",", r.Breadcrumbs.Select(JsonString.Of));
        return "{" +
            $"\"id\":{JsonString.Of(r.Id)}," +
            $"\"kind\":{JsonString.Of(r.Kind)}," +
            $"\"platform\":{JsonString.Of(DiagPlatform.DshDesktop)}," +
            $"\"occurred_at\":{JsonString.Of(r.OccurredAt)}," +
            $"\"app_version_name\":{JsonString.Of(r.AppVersionName)}," +
            $"\"app_version_code\":{r.AppVersionCode.ToString(CultureInfo.InvariantCulture)}," +
            $"\"device\":{JsonString.Of(r.Device)}," +
            $"\"os_version\":{JsonString.Of(r.OsVersion)}," +
            $"\"thread\":{JsonString.Of(r.Thread)}," +
            $"\"message\":{JsonString.Of(r.Message)}," +
            $"\"stack_trace\":{JsonString.Of(r.StackTrace)}," +
            $"\"breadcrumbs\":[{crumbs}]" +
            "}";
    }

    public static string EncodeBatch(IReadOnlyList<DiagReport> reports) =>
        "{\"reports\":[" + string.Join(",", reports.Select(EncodeReport)) + "]}";

    public static int EncodedSize(DiagReport r) => Encoding.UTF8.GetByteCount(EncodeReport(r));

    public static DiagReport? DecodeReport(string text)
    {
        if (DshJson.Parse(text)?.AsObject is not { } root) return null;
        var id = root.GetString("id");
        var kind = root.GetString("kind");
        var occurredAt = root.GetString("occurred_at");
        var appVersionName = root.GetString("app_version_name");
        var device = root.GetString("device");
        var osVersion = root.GetString("os_version");
        var thread = root.GetString("thread");
        var message = root.GetString("message");
        var stackTrace = root.GetString("stack_trace");
        if (id is null || kind is null || occurredAt is null || appVersionName is null ||
            device is null || osVersion is null || thread is null || message is null || stackTrace is null)
        {
            return null;
        }
        var versionCode = root.GetLong("app_version_code") ?? 0;
        var crumbs = root.GetStringList("breadcrumbs");
        return new DiagReport(id, kind, occurredAt, appVersionName, versionCode, device, osVersion, thread, message, stackTrace, crumbs);
    }

    public static string FormatUtcRfc3339(long epochMillis) =>
        DateTimeOffset.FromUnixTimeMilliseconds(epochMillis).ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);
}
