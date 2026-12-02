namespace Dsh.Core;

/// <summary>
/// dsh 会话失效判定与导航历史 token 检查（与桌面 session.ts、Android SessionAuth.kt、macOS SessionAuth.swift 对齐）。
/// </summary>
public static class SessionAuth
{
    public const string ExpiredMarker = "dsh web authentication required; reopen the URL printed by dsh web.";

    /// <summary>
    /// 判断响应是否为 dsh 会话失效页：401、text/plain（允许带 charset 参数）且正文 trim 后等于固定标记。
    /// </summary>
    public static bool IsSessionExpired(int status, string? contentType, string? body)
    {
        if (status != 401 || body is null) return false;
        var baseType = contentType?
            .Split(';', 2)[0]
            .Trim()
            .ToLowerInvariant();
        return baseType == "text/plain" && body.Trim() == ExpiredMarker;
    }

    /// <summary>
    /// 导航历史中是否存在含 token 参数且非当前条目的地址。
    /// </summary>
    public static bool HasTokenInHistory(IReadOnlyList<string> urls, int currentIndex)
    {
        for (var i = 0; i < urls.Count; i++)
        {
            if (i != currentIndex && HarnessUrl.HasToken(urls[i])) return true;
        }
        return false;
    }
}
