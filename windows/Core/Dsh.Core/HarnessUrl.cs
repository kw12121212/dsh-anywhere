using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;

namespace Dsh.Core;

/// <summary>
/// harness URL 校验、token 剥离、脱敏与 tailnet 主机判定（与桌面 url-validation.ts、
/// Android HarnessUrl.kt/TailnetRouting.kt、macOS HarnessUrl.swift 及 testdata/harness-url-vectors.json 对齐）。
/// </summary>
public static partial class HarnessUrl
{
    public enum ErrorCategory
    {
        Empty,
        Malformed,
        NotAbsolute,
        UnsupportedScheme
    }

    /// <summary>
    /// 错误对象不回显原始输入或 token（遵循 security-secrets/no-input-echo-errors）。
    /// </summary>
    public sealed class ValidationException(ErrorCategory category)
        : Exception(ToCategoryKey(category))
    {
        public ErrorCategory Category { get; } = category;

        public static string ToCategoryKey(ErrorCategory category) => category switch
        {
            ErrorCategory.Empty => "empty",
            ErrorCategory.Malformed => "malformed",
            ErrorCategory.NotAbsolute => "notAbsolute",
            ErrorCategory.UnsupportedScheme => "unsupportedScheme",
            _ => "malformed"
        };
    }

    private const string TokenParam = "token";

    [GeneratedRegex("^([a-zA-Z][a-zA-Z0-9+.-]*):")]
    private static partial Regex SchemeRegex();

    [GeneratedRegex("%(?![0-9a-fA-F]{2})")]
    private static partial Regex InvalidPercentRegex();

    /// <summary>
    /// 校验用户输入并返回去掉 token 参数的干净地址；只接受带主机名的 http/https 绝对地址。
    /// </summary>
    public static string Normalize(string raw)
    {
        var trimmed = raw.Trim();
        if (trimmed.Length == 0)
        {
            throw new ValidationException(ErrorCategory.Empty);
        }

        var schemeMatch = SchemeRegex().Match(trimmed);
        if (!schemeMatch.Success)
        {
            throw new ValidationException(ErrorCategory.NotAbsolute);
        }

        var scheme = schemeMatch.Groups[1].Value.ToLowerInvariant();
        if (scheme is not ("http" or "https"))
        {
            throw new ValidationException(ErrorCategory.UnsupportedScheme);
        }

        if (InvalidPercentRegex().IsMatch(trimmed))
        {
            throw new ValidationException(ErrorCategory.Malformed);
        }

        if (!TryParseHttpParts(trimmed, scheme, out var parts))
        {
            throw new ValidationException(ErrorCategory.Malformed);
        }

        var authority = BuildAuthority(parts.Scheme, parts.UserInfo, parts.Host, parts.Port);
        var path = string.IsNullOrEmpty(parts.Path) ? "/" : parts.Path;
        var query = StripToken(parts.Query);

        var sb = new StringBuilder();
        sb.Append(parts.Scheme).Append("://").Append(authority).Append(path);
        if (query is not null) sb.Append('?').Append(query);
        if (parts.Fragment is not null) sb.Append('#').Append(parts.Fragment);
        return sb.ToString();
    }

    /// <summary>
    /// 校验并返回错误类别；合法返回 null。
    /// </summary>
    public static ErrorCategory? GetErrorCategory(string raw)
    {
        try
        {
            _ = Normalize(raw);
            return null;
        }
        catch (ValidationException ex)
        {
            return ex.Category;
        }
    }

    /// <summary>
    /// 判断地址的查询参数中是否含有 token。
    /// </summary>
    public static bool HasToken(string raw)
    {
        var trimmed = raw.Trim();
        var schemeMatch = SchemeRegex().Match(trimmed);
        if (!schemeMatch.Success) return false;
        var scheme = schemeMatch.Groups[1].Value.ToLowerInvariant();
        if (scheme is not ("http" or "https")) return false;
        if (InvalidPercentRegex().IsMatch(trimmed)) return false;
        if (!TryParseHttpParts(trimmed, scheme, out var parts) || parts.Query is null) return false;

        foreach (var part in parts.Query.Split('&'))
        {
            if (part.Length > 0 && IsTokenPart(part)) return true;
        }
        return false;
    }

    /// <summary>
    /// 日志脱敏：去掉 token 参数并隐藏密码；无法解析时不回显原文。
    /// </summary>
    public static string Redact(string raw)
    {
        var trimmed = raw.Trim();
        var schemeMatch = SchemeRegex().Match(trimmed);
        if (!schemeMatch.Success) return "<无法解析的地址>";
        var scheme = schemeMatch.Groups[1].Value.ToLowerInvariant();
        if (scheme is not ("http" or "https")) return "<无法解析的地址>";
        if (InvalidPercentRegex().IsMatch(trimmed)) return "<无法解析的地址>";
        if (!TryParseHttpParts(trimmed, scheme, out var parts)) return "<无法解析的地址>";

        string? redactedUserInfo = null;
        if (parts.UserInfo is not null)
        {
            var colon = parts.UserInfo.IndexOf(':');
            redactedUserInfo = colon >= 0
                ? $"{parts.UserInfo[..colon]}:xxxxx"
                : parts.UserInfo;
        }

        var authority = BuildAuthority(parts.Scheme, redactedUserInfo, parts.Host, parts.Port);
        var path = string.IsNullOrEmpty(parts.Path) ? "/" : parts.Path;
        var query = StripToken(parts.Query);

        var sb = new StringBuilder();
        sb.Append(parts.Scheme).Append("://").Append(authority).Append(path);
        if (query is not null) sb.Append('?').Append(query);
        if (parts.Fragment is not null) sb.Append('#').Append(parts.Fragment);
        return sb.ToString();
    }

    /// <summary>
    /// 提取合法 http/https 地址的主机名（IPv6 不含方括号），失败返回 null。
    /// </summary>
    public static string? ExtractHost(string raw)
    {
        var trimmed = raw.Trim();
        var schemeMatch = SchemeRegex().Match(trimmed);
        if (!schemeMatch.Success) return null;
        var scheme = schemeMatch.Groups[1].Value.ToLowerInvariant();
        if (scheme is not ("http" or "https")) return null;
        if (InvalidPercentRegex().IsMatch(trimmed)) return null;
        if (!TryParseHttpParts(trimmed, scheme, out var parts)) return null;
        return parts.Host.StartsWith('[') && parts.Host.EndsWith(']')
            ? parts.Host[1..^1]
            : parts.Host;
    }

    /// <summary>
    /// 提取规范化源（scheme://host[:nonDefaultPort]），用于同源与 cookie 绑定。
    /// </summary>
    public static string? CanonicalOrigin(string raw)
    {
        var trimmed = raw.Trim();
        var schemeMatch = SchemeRegex().Match(trimmed);
        if (!schemeMatch.Success) return null;
        var scheme = schemeMatch.Groups[1].Value.ToLowerInvariant();
        if (scheme is not ("http" or "https")) return null;
        if (InvalidPercentRegex().IsMatch(trimmed)) return null;
        if (!TryParseHttpParts(trimmed, scheme, out var parts)) return null;
        var authority = BuildAuthority(parts.Scheme, null, parts.Host, parts.Port);
        return $"{parts.Scheme}://{authority}";
    }

    /// <summary>
    /// 提取 Host 请求头值（host[:nonDefaultPort]）。
    /// </summary>
    public static string? HostHeader(string raw)
    {
        var trimmed = raw.Trim();
        var schemeMatch = SchemeRegex().Match(trimmed);
        if (!schemeMatch.Success) return null;
        var scheme = schemeMatch.Groups[1].Value.ToLowerInvariant();
        if (scheme is not ("http" or "https")) return null;
        if (InvalidPercentRegex().IsMatch(trimmed)) return null;
        if (!TryParseHttpParts(trimmed, scheme, out var parts)) return null;
        return BuildAuthority(parts.Scheme, null, parts.Host, parts.Port);
    }

    /// <summary>
    /// 判断主机名是否属于 Tailscale tailnet（*.ts.net、100.64.0.0/10 CGNAT、fd7a:115c:a1e0::/48）。
    /// </summary>
    public static bool IsTailnetHost(string host)
    {
        var cleaned = host.Trim().TrimEnd('.').ToLowerInvariant();
        if (cleaned.StartsWith('[') && cleaned.EndsWith(']'))
        {
            cleaned = cleaned[1..^1];
        }
        if (cleaned.Length == 0) return false;

        if (cleaned.EndsWith(".ts.net", StringComparison.Ordinal))
        {
            return cleaned.Length > ".ts.net".Length;
        }

        if (IPAddress.TryParse(cleaned, out var ip))
        {
            var bytes = ip.GetAddressBytes();
            if (ip.AddressFamily == AddressFamily.InterNetwork && bytes.Length == 4)
            {
                // 100.64.0.0/10 -> 100.64..127.*
                return bytes[0] == 100 && bytes[1] is >= 64 and <= 127;
            }
            if (ip.AddressFamily == AddressFamily.InterNetworkV6 && bytes.Length == 16)
            {
                // fd7a:115c:a1e0::/48
                return bytes[0] == 0xfd && bytes[1] == 0x7a &&
                       bytes[2] == 0x11 && bytes[3] == 0x5c &&
                       bytes[4] == 0xa1 && bytes[5] == 0xe0;
            }
        }
        return false;
    }

    private readonly record struct ParsedHttpParts(
        string Scheme,
        string? UserInfo,
        string Host,
        int? Port,
        string Path,
        string? Query,
        string? Fragment);

    private static bool TryParseHttpParts(string input, string expectedScheme, out ParsedHttpParts parts)
    {
        parts = default;
        var prefix = expectedScheme + "://";
        if (!input.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        var rest = input[prefix.Length..];
        // Fragment
        string? fragment = null;
        var hashIdx = rest.IndexOf('#');
        if (hashIdx >= 0)
        {
            fragment = rest[(hashIdx + 1)..];
            rest = rest[..hashIdx];
        }

        // Query
        string? query = null;
        var qIdx = rest.IndexOf('?');
        if (qIdx >= 0)
        {
            query = rest[(qIdx + 1)..];
            rest = rest[..qIdx];
        }

        // Authority & Path
        string authorityRaw;
        string path;
        var slashIdx = rest.IndexOf('/');
        if (slashIdx >= 0)
        {
            authorityRaw = rest[..slashIdx];
            path = rest[slashIdx..];
        }
        else
        {
            authorityRaw = rest;
            path = "";
        }

        if (authorityRaw.Length == 0) return false;
        // 拒绝 authority、path、query、fragment 中的空白与控制字符（含 \r/\n 防头注入与非法 URL）
        if (HasWhitespaceOrControl(authorityRaw) || HasWhitespaceOrControl(path) ||
            (query is not null && HasWhitespaceOrControl(query)) ||
            (fragment is not null && HasWhitespaceOrControl(fragment)))
        {
            return false;
        }

        string? userInfo = null;
        var hostPort = authorityRaw;
        var atIdx = authorityRaw.LastIndexOf('@');
        if (atIdx >= 0)
        {
            userInfo = authorityRaw[..atIdx];
            hostPort = authorityRaw[(atIdx + 1)..];
        }

        if (hostPort.Length == 0) return false;

        string host;
        int? port = null;
        if (hostPort.StartsWith('['))
        {
            var closeBracket = hostPort.IndexOf(']');
            if (closeBracket <= 1) return false;
            var inner = hostPort[1..closeBracket];
            if (!IPAddress.TryParse(inner, out var ipv6) || ipv6.AddressFamily != AddressFamily.InterNetworkV6)
            {
                return false;
            }
            host = "[" + ipv6.ToString().ToLowerInvariant() + "]";
            var afterBracket = hostPort[(closeBracket + 1)..];
            if (afterBracket.Length > 0)
            {
                if (!afterBracket.StartsWith(':')) return false;
                var portStr = afterBracket[1..];
                if (!TryParsePort(portStr, out var parsedPort)) return false;
                port = parsedPort;
            }
        }
        else
        {
            var colonIdx = hostPort.LastIndexOf(':');
            if (colonIdx >= 0)
            {
                var h = hostPort[..colonIdx];
                var portStr = hostPort[(colonIdx + 1)..];
                if (h.Length == 0 || !IsValidHost(h)) return false;
                if (!TryParsePort(portStr, out var parsedPort)) return false;
                host = h.ToLowerInvariant();
                port = parsedPort;
            }
            else
            {
                if (!IsValidHost(hostPort)) return false;
                host = hostPort.ToLowerInvariant();
            }
        }

        parts = new ParsedHttpParts(expectedScheme, userInfo, host, port, path, query, fragment);
        return true;
    }

    private static bool HasWhitespaceOrControl(string value)
    {
        foreach (var ch in value)
        {
            if (ch <= 0x20 || ch == 0x7F) return true;
        }
        return false;
    }

    private static bool TryParsePort(string text, out int port)
    {
        port = 0;
        if (text.Length == 0) return false;
        foreach (var ch in text)
        {
            if (ch < '0' || ch > '9') return false;
        }
        return int.TryParse(text, out port) && port is >= 0 and <= 65535;
    }

    private static bool IsValidHost(string host)
    {
        foreach (var ch in host)
        {
            if (ch is '[' or ']' or ':' or '/' or '?' or '#' or '@' or '%' or ' ' or '\t' or '\r' or '\n')
            {
                return false;
            }
        }
        return true;
    }

    private static string BuildAuthority(string scheme, string? userInfo, string host, int? port)
    {
        var sb = new StringBuilder();
        if (userInfo is not null) sb.Append(userInfo).Append('@');
        sb.Append(host);
        if (port is int p)
        {
            var isDefault = (scheme == "http" && p == 80) || (scheme == "https" && p == 443);
            if (!isDefault) sb.Append(':').Append(p);
        }
        return sb.ToString();
    }

    private static string? StripToken(string? rawQuery)
    {
        if (rawQuery is null) return null;
        var kept = new List<string>();
        foreach (var part in rawQuery.Split('&'))
        {
            if (part.Length > 0 && !IsTokenPart(part))
            {
                kept.Add(part);
            }
        }
        return kept.Count == 0 ? null : string.Join("&", kept);
    }

    private static bool IsTokenPart(string part)
    {
        var eq = part.IndexOf('=');
        var rawKey = eq >= 0 ? part[..eq] : part;
        var decoded = DecodePercentUtf8(rawKey.Replace('+', ' '));
        return decoded == TokenParam;
    }

    private static string? DecodePercentUtf8(string input)
    {
        var utf8 = Encoding.UTF8.GetBytes(input);
        var outBytes = new List<byte>(utf8.Length);
        for (var i = 0; i < utf8.Length; i++)
        {
            if (utf8[i] == (byte)'%')
            {
                if (i + 2 >= utf8.Length) return null;
                var hi = HexVal(utf8[i + 1]);
                var lo = HexVal(utf8[i + 2]);
                if (hi < 0 || lo < 0) return null;
                outBytes.Add((byte)((hi << 4) | lo));
                i += 2;
            }
            else
            {
                outBytes.Add(utf8[i]);
            }
        }
        try
        {
            return new UTF8Encoding(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true)
                .GetString(outBytes.ToArray());
        }
        catch (DecoderFallbackException)
        {
            return null;
        }
    }

    private static int HexVal(byte b) => b switch
    {
        >= (byte)'0' and <= (byte)'9' => b - '0',
        >= (byte)'a' and <= (byte)'f' => b - 'a' + 10,
        >= (byte)'A' and <= (byte)'F' => b - 'A' + 10,
        _ => -1
    };
}
