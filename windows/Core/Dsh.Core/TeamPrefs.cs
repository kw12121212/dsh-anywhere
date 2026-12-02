namespace Dsh.Core;

/// <summary>
/// 团队偏好（state.prefs）解码、校验与仅发送改动键的 set-prefs 请求体构造。
/// </summary>
public sealed record TeamPrefsRecord(
    string Theme = "default",
    string Ink = "blue",
    bool CompactMessages = false,
    bool AnimateAvatars = true,
    bool EnterToSend = true,
    string NewBotModel = "",
    int MemoryLimit = 12000,
    int BackgroundAfterSec = 5)
{
    public const int MemoryLimitMin = 1_000;
    public const int MemoryLimitMax = 200_000;
    public const int BackgroundAfterMinSec = 0;
    public const int BackgroundAfterMaxSec = 600;

    public static readonly IReadOnlySet<string> KnownThemes = new HashSet<string>(StringComparer.Ordinal)
    {
        "default", "ocean", "forest", "sunset", "mono", "rose"
    };

    /// <summary>主题名安全回退：未知主题回退 default。</summary>
    public static string NormalizeTheme(string? theme) =>
        !string.IsNullOrEmpty(theme) && KnownThemes.Contains(theme) ? theme! : "default";

    public static TeamPrefsRecord Decode(DshJsonObject? state)
    {
        var p = state?.GetObject("prefs");
        if (p is null) return new TeamPrefsRecord();
        return new TeamPrefsRecord(
            Theme: NormalizeTheme(p.GetNonEmptyString("theme")),
            Ink: p.GetNonEmptyString("ink") ?? "blue",
            CompactMessages: p.GetBool("compactMessages") == true,
            AnimateAvatars: p.GetBool("animateAvatars") != false,
            EnterToSend: p.GetBool("enterToSend") != false,
            NewBotModel: p.GetNonEmptyString("newBotModel") ?? "",
            MemoryLimit: Math.Clamp(p.GetInt("memoryLimit") ?? 12000, MemoryLimitMin, MemoryLimitMax),
            BackgroundAfterSec: Math.Clamp(p.GetInt("backgroundAfter") ?? 5, BackgroundAfterMinSec, BackgroundAfterMaxSec));
    }

    public string? MemoryLimitProblem(int value) =>
        value is < MemoryLimitMin or > MemoryLimitMax
            ? I18n.Tr($"记忆容量需在 {MemoryLimitMin}–{MemoryLimitMax} 之间", $"Must be {MemoryLimitMin}–{MemoryLimitMax}")
            : null;

    public string? BackgroundAfterProblem(int value) =>
        value is < BackgroundAfterMinSec or > BackgroundAfterMaxSec
            ? I18n.Tr($"命令转后台需在 {BackgroundAfterMinSec}–{BackgroundAfterMaxSec} 秒之间", $"Must be {BackgroundAfterMinSec}–{BackgroundAfterMaxSec}s")
            : null;

    /// <summary>
    /// 构造 set-prefs 请求体：仅包含与当前（服务端）记录不同的键；无任何变化返回 null（无变化守卫，不发请求）。
    /// </summary>
    public static string? BuildDiffPayload(TeamPrefsRecord current, TeamPrefsRecord next)
    {
        var parts = new List<string>();
        if (next.Theme != current.Theme) parts.Add($"\"theme\":{JsonString.Of(next.Theme)}");
        if (next.Ink != current.Ink) parts.Add($"\"ink\":{JsonString.Of(next.Ink)}");
        if (next.CompactMessages != current.CompactMessages) parts.Add($"\"compactMessages\":{(next.CompactMessages ? "true" : "false")}");
        if (next.AnimateAvatars != current.AnimateAvatars) parts.Add($"\"animateAvatars\":{(next.AnimateAvatars ? "true" : "false")}");
        if (next.EnterToSend != current.EnterToSend) parts.Add($"\"enterToSend\":{(next.EnterToSend ? "true" : "false")}");
        if (next.NewBotModel != current.NewBotModel) parts.Add($"\"newBotModel\":{JsonString.Of(next.NewBotModel)}");
        if (next.MemoryLimit != current.MemoryLimit) parts.Add($"\"memoryLimit\":{next.MemoryLimit}");
        if (next.BackgroundAfterSec != current.BackgroundAfterSec) parts.Add($"\"backgroundAfter\":{next.BackgroundAfterSec}");
        return parts.Count == 0 ? null : "{" + string.Join(",", parts) + "}";
    }
}
