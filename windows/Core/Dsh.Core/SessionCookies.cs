namespace Dsh.Core;

public sealed record SessionCookie(string Name, string Value, IReadOnlyDictionary<string, string> Attributes)
{
    public override string ToString() => $"Cookie({Name}=***)";
}

/// <summary>
/// dsh 会话 cookie 的解析、筛选与序列化（与 Android SessionCookies.kt、macOS SessionCookies.swift 对齐；cookie 值不写入任何日志）。
/// </summary>
public static class SessionCookies
{
    public static bool IsAuthCookie(string name) => name.StartsWith("dsh-auth-", StringComparison.Ordinal);

    /// <summary>
    /// 拆分被 HTTP 响应合并成单个逗号分隔字符串的 Set-Cookie 头，保留 Expires 日期中的逗号。
    /// </summary>
    public static IReadOnlyList<string> SplitSetCookieHeader(string combined)
    {
        var attrNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "expires", "max-age", "domain", "path", "samesite", "secure", "httponly", "partitioned"
        };
        var result = new List<string>();
        var start = 0;
        var idx = 0;
        while (idx < combined.Length)
        {
            if (combined[idx] == ',')
            {
                // rest = 逗号后去掉空白前缀的剩余文本；restStart 为其在 combined 中的起始下标。
                var restStart = idx + 1;
                while (restStart < combined.Length && (combined[restStart] == ' ' || combined[restStart] == '\t'))
                {
                    restStart++;
                }
                var rest = combined[restStart..];
                var candidate = LeadingTokenBeforeEquals(rest);
                if (candidate is not null && !attrNames.Contains(candidate))
                {
                    var piece = combined[start..idx].Trim();
                    if (piece.Length > 0) result.Add(piece);
                    start = restStart;
                    idx = restStart;
                    continue;
                }
            }
            idx++;
        }
        var tail = combined[start..].Trim();
        if (tail.Length > 0) result.Add(tail);
        return result;
    }

    private static string? LeadingTokenBeforeEquals(string text)
    {
        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i];
            if (c == '=')
            {
                return i > 0 ? text[..i] : null;
            }
            if (!IsCookieTokenChar(c))
            {
                return null;
            }
        }
        return null;
    }

    private static bool IsCookieTokenChar(char c) =>
        c > 0x20 && c < 0x7F && !@"()<>@,;:\""/[]?={}".Contains(c);

    public static SessionCookie? ParseSetCookie(string line)
    {
        var parts = line.Split(';');
        if (parts.Length == 0) return null;
        var first = parts[0].Trim();
        var eq = first.IndexOf('=');
        if (eq <= 0) return null;
        var name = first[..eq].Trim();
        var value = first[(eq + 1)..].Trim();
        if (name.Length == 0 || value.Length == 0) return null;

        var attrs = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        for (var i = 1; i < parts.Length; i++)
        {
            var part = parts[i].Trim();
            if (part.Length == 0) continue;
            var attrEq = part.IndexOf('=');
            if (attrEq >= 0)
            {
                var k = part[..attrEq].Trim().ToLowerInvariant();
                var v = part[(attrEq + 1)..].Trim();
                if (k.Length > 0) attrs[k] = v;
            }
            else
            {
                attrs[part.ToLowerInvariant()] = "";
            }
        }
        return new SessionCookie(name, value, attrs);
    }

    public static IReadOnlyList<SessionCookie> ParseCookieHeader(string header)
    {
        var outCookies = new List<SessionCookie>();
        foreach (var rawPart in header.Split(';'))
        {
            var eq = rawPart.IndexOf('=');
            if (eq <= 0) continue;
            var name = rawPart[..eq].Trim();
            var value = rawPart[(eq + 1)..].Trim();
            if (name.Length == 0 || value.Length == 0) continue;
            outCookies.Add(new SessionCookie(name, value, new Dictionary<string, string>()));
        }
        return outCookies;
    }

    public static IReadOnlyList<SessionCookie> AuthCookies(IEnumerable<SessionCookie> cookies) =>
        cookies.Where(c => IsAuthCookie(c.Name)).ToList();

    public static string HeaderFor(IEnumerable<SessionCookie> cookies) =>
        string.Join("; ", cookies.Select(c => $"{c.Name}={c.Value}"));

    public static string Serialize(IEnumerable<SessionCookie> cookies) =>
        string.Join("\n", AuthCookies(cookies).Select(c => $"{c.Name}\t{c.Value}"));

    public static IReadOnlyList<SessionCookie> Deserialize(string text)
    {
        var result = new List<SessionCookie>();
        foreach (var rawLine in text.Split('\n'))
        {
            var line = rawLine.TrimEnd('\r');
            var tab = line.IndexOf('\t');
            if (tab <= 0) continue;
            var name = line[..tab];
            var value = line[(tab + 1)..];
            if (!IsAuthCookie(name) || value.Length == 0) continue;
            result.Add(new SessionCookie(name, value, new Dictionary<string, string>()));
        }
        return result;
    }
}
