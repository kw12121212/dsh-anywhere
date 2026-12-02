namespace Dsh.Core;

/// <summary>
/// RFC 3986 相对 Location 解析（覆盖绝对地址、协议相对、查询串相对、片段与相对路径；与 HttpLocation.swift 对齐）。
/// </summary>
public static class HttpLocation
{
    public static string? Resolve(string baseUrl, string location)
    {
        var loc = location.Trim();
        var baseTrimmed = baseUrl.Trim();
        if (loc.Length == 0 || !TryParseBase(baseTrimmed, out var baseParts))
        {
            return null;
        }

        if (LeadingScheme(loc) is { } schemeRaw)
        {
            var scheme = schemeRaw.ToLowerInvariant();
            if (scheme is not ("http" or "https")) return null;
            return HarnessUrl.CanonicalOrigin(loc) is not null ? loc : null;
        }

        if (loc.StartsWith("//", StringComparison.Ordinal))
        {
            var candidate = $"{baseParts.Scheme}:{loc}";
            return HarnessUrl.CanonicalOrigin(candidate) is not null ? candidate : null;
        }

        if (loc.StartsWith('#'))
        {
            var baseQueryPart = baseParts.Query is not null ? $"?{baseParts.Query}" : "";
            return $"{baseParts.Scheme}://{baseParts.Authority}{baseParts.Path}{baseQueryPart}{loc}";
        }

        if (loc.StartsWith('?'))
        {
            return $"{baseParts.Scheme}://{baseParts.Authority}{baseParts.Path}{loc}";
        }

        var (rawPath, query, fragment) = SplitPathQueryFragment(loc);
        string mergedPath;
        if (rawPath.StartsWith('/'))
        {
            mergedPath = NormalizeDotSegments(rawPath);
        }
        else
        {
            var lastSlash = baseParts.Path.LastIndexOf('/');
            var dir = lastSlash >= 0 ? baseParts.Path[..(lastSlash + 1)] : "/";
            mergedPath = NormalizeDotSegments(dir + rawPath);
        }

        var result = $"{baseParts.Scheme}://{baseParts.Authority}{mergedPath}";
        if (query is not null) result += $"?{query}";
        if (fragment is not null) result += $"#{fragment}";
        return result;
    }

    private readonly record struct BaseParts(string Scheme, string Authority, string Path, string? Query);

    private static bool TryParseBase(string raw, out BaseParts parts)
    {
        parts = default;
        var schemeRaw = LeadingScheme(raw);
        if (schemeRaw is null) return false;
        var scheme = schemeRaw.ToLowerInvariant();
        if (scheme is not ("http" or "https")) return false;

        var prefix = scheme + "://";
        if (!raw.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return false;
        var rest = raw[prefix.Length..];
        var hash = rest.IndexOf('#');
        var beforeFragment = hash >= 0 ? rest[..hash] : rest;

        var q = beforeFragment.IndexOf('?');
        var beforeQuery = q >= 0 ? beforeFragment[..q] : beforeFragment;
        var query = q >= 0 ? beforeFragment[(q + 1)..] : null;

        var slash = beforeQuery.IndexOf('/');
        var authority = slash >= 0 ? beforeQuery[..slash] : beforeQuery;
        var path = slash >= 0 ? beforeQuery[slash..] : "/";
        if (authority.Length == 0) return false;

        parts = new BaseParts(scheme, authority, path.Length == 0 ? "/" : path, query);
        return true;
    }

    private static (string Path, string? Query, string? Fragment) SplitPathQueryFragment(string text)
    {
        var hash = text.IndexOf('#');
        var beforeFragment = hash >= 0 ? text[..hash] : text;
        var fragment = hash >= 0 ? text[(hash + 1)..] : null;
        var q = beforeFragment.IndexOf('?');
        return q >= 0
            ? (beforeFragment[..q], beforeFragment[(q + 1)..], fragment)
            : (beforeFragment, null, fragment);
    }

    private static string NormalizeDotSegments(string path)
    {
        var hasTrailingSlash = path.EndsWith('/') || path.EndsWith("/.", StringComparison.Ordinal) ||
                               path.EndsWith("/..", StringComparison.Ordinal) || path is "." or "..";
        var stack = new List<string>();
        foreach (var seg in path.Split('/', StringSplitOptions.RemoveEmptyEntries))
        {
            if (seg == ".") continue;
            if (seg == "..")
            {
                if (stack.Count > 0) stack.RemoveAt(stack.Count - 1);
            }
            else
            {
                stack.Add(seg);
            }
        }
        var result = "/" + string.Join("/", stack);
        if (hasTrailingSlash && result != "/") result += "/";
        return result;
    }

    private static string? LeadingScheme(string text)
    {
        if (text.Length == 0 || !char.IsAsciiLetter(text[0])) return null;
        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i];
            if (c == ':') return text[..i];
            if (!char.IsAsciiLetterOrDigit(c) && c is not ('+' or '.' or '-')) return null;
        }
        return null;
    }
}
