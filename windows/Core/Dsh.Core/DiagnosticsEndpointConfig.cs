using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;

namespace Dsh.Core;

public enum DiagnosticsEndpointStatus
{
    Missing,
    Invalid,
    Ok
}

public readonly record struct DiagnosticsEndpointLoadResult(DiagnosticsEndpointStatus Status, string? Endpoint = null)
{
    public static readonly DiagnosticsEndpointLoadResult Missing = new(DiagnosticsEndpointStatus.Missing);
    public static readonly DiagnosticsEndpointLoadResult Invalid = new(DiagnosticsEndpointStatus.Invalid);
    public static DiagnosticsEndpointLoadResult Ok(string endpoint) => new(DiagnosticsEndpointStatus.Ok, endpoint);
}

/// <summary>
/// 诊断上报端点的校验、解析与序列化（与桌面 validateDiagnosticsEndpoint、macOS DiagnosticsEndpointConfig 对齐）：
/// 仅接受带主机名的 https 绝对地址且不含 query、userInfo、控制字符与非法百分号转义；
/// 小写主机、去默认 443 端口、空路径补 /、剥离 fragment。
/// </summary>
public static partial class DiagnosticsEndpointConfig
{
    public const string FileName = "diagnostics.json";
    public const string TmpPrefix = ".diagnostics.json.";

    [GeneratedRegex("%(?![0-9a-fA-F]{2})")]
    private static partial Regex InvalidPercentRegex();

    public static string? Validate(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var trimmed = raw.Trim();
        foreach (var ch in trimmed)
        {
            if (ch <= 0x20 || ch == 0x7F) return null;
        }
        if (!trimmed.StartsWith("https://", StringComparison.OrdinalIgnoreCase)) return null;
        if (InvalidPercentRegex().IsMatch(trimmed)) return null;

        var rest = trimmed["https://".Length..];
        var hashIdx = rest.IndexOf('#');
        var beforeFragment = hashIdx >= 0 ? rest[..hashIdx] : rest;
        if (beforeFragment.Contains('?')) return null;

        var slashIdx = beforeFragment.IndexOf('/');
        var authority = slashIdx >= 0 ? beforeFragment[..slashIdx] : beforeFragment;
        var path = slashIdx >= 0 ? beforeFragment[slashIdx..] : "/";
        if (path.Length == 0) path = "/";

        if (authority.Length == 0 || authority.Contains('@')) return null;

        string host;
        int? port = null;
        if (authority.StartsWith('['))
        {
            var closeBracket = authority.IndexOf(']');
            if (closeBracket <= 1) return null;
            var inner = authority[1..closeBracket];
            if (!IPAddress.TryParse(inner, out var ip) || ip.AddressFamily != AddressFamily.InterNetworkV6) return null;
            host = "[" + ip.ToString().ToLowerInvariant() + "]";
            var after = authority[(closeBracket + 1)..];
            if (after.Length > 0)
            {
                if (!after.StartsWith(':') || !TryParsePort(after[1..], out var p)) return null;
                port = p;
            }
        }
        else
        {
            var colon = authority.LastIndexOf(':');
            if (colon >= 0)
            {
                var h = authority[..colon];
                var portStr = authority[(colon + 1)..];
                if (h.Length == 0 || !IsValidHost(h)) return null;
                if (portStr.Length > 0)
                {
                    if (!TryParsePort(portStr, out var p)) return null;
                    port = p;
                }
                host = h.ToLowerInvariant();
            }
            else
            {
                if (!IsValidHost(authority)) return null;
                host = authority.ToLowerInvariant();
            }
        }

        var portSuffix = port is int pv && pv != 443 ? $":{pv}" : "";
        return $"https://{host}{portSuffix}{path}";
    }

    public static DiagnosticsEndpointLoadResult ParseContent(string? content)
    {
        if (content is null) return DiagnosticsEndpointLoadResult.Missing;
        var obj = DshJson.Parse(content)?.AsObject;
        var raw = obj?.GetString("diagnosticsEndpoint");
        var validated = Validate(raw);
        return validated is null
            ? DiagnosticsEndpointLoadResult.Invalid
            : DiagnosticsEndpointLoadResult.Ok(validated);
    }

    public static string Serialize(string endpoint) =>
        $"{{\n  \"diagnosticsEndpoint\": {JsonString.Of(endpoint)}\n}}\n";

    private static bool IsValidHost(string host)
    {
        foreach (var ch in host)
        {
            if (ch is '[' or ']' or ':' or '/' or '?' or '#' or '@' or '%' or ' ' or '\t' or '\r' or '\n') return false;
        }
        return true;
    }

    private static bool TryParsePort(string text, out int port)
    {
        port = 0;
        if (text.Length == 0) return false;
        foreach (var ch in text)
        {
            if (ch < '0' || ch > '9') return false;
        }
        return int.TryParse(text, out port) && port is >= 1 and <= 65535;
    }
}

/// <summary>
/// 独立 diagnostics.json 的原子持久化存储（目录由调用方注入）。
/// </summary>
public sealed class DiagnosticsEndpointStore(string directory)
{
    public string DirectoryPath { get; } = directory;
    private string FilePath => Path.Combine(DirectoryPath, DiagnosticsEndpointConfig.FileName);

    public bool Exists() => File.Exists(FilePath);

    public DiagnosticsEndpointLoadResult Load()
    {
        if (!File.Exists(FilePath)) return DiagnosticsEndpointLoadResult.Missing;
        try
        {
            var text = File.ReadAllText(FilePath, Encoding.UTF8);
            return DiagnosticsEndpointConfig.ParseContent(text);
        }
        catch
        {
            return DiagnosticsEndpointLoadResult.Invalid;
        }
    }

    public string Save(string rawEndpoint)
    {
        var validated = DiagnosticsEndpointConfig.Validate(rawEndpoint)
            ?? throw new ArgumentException("诊断端点仅支持合法 https 地址", nameof(rawEndpoint));
        Directory.CreateDirectory(DirectoryPath);
        var tmpPath = Path.Combine(DirectoryPath, $"{DiagnosticsEndpointConfig.TmpPrefix}{Guid.NewGuid():N}.tmp");
        try
        {
            File.WriteAllText(tmpPath, DiagnosticsEndpointConfig.Serialize(validated), new UTF8Encoding(false));
            File.Move(tmpPath, FilePath, overwrite: true);
            return validated;
        }
        finally
        {
            if (File.Exists(tmpPath))
            {
                try { File.Delete(tmpPath); } catch { /* ignore */ }
            }
        }
    }

    public void Clear()
    {
        if (File.Exists(FilePath))
        {
            try { File.Delete(FilePath); } catch { /* ignore */ }
        }
    }
}
