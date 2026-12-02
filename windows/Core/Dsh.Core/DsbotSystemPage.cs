using System.Globalization;

namespace Dsh.Core;

/// <summary>「关于 DS Bot」系统页纯逻辑（版本 Facts、更新按钮状态机、星数紧凑显示与诊断日志）。</summary>
public static class DsbotSystemPage
{
    public sealed record BotUpdate(string? Current, string? Latest, bool Available, string Phase, string? Installed, string? Error);
    public sealed record DshUpdate(string? Current, string? Verified, bool Available, string Phase, string? Installed, string? Error, string? BlockedBy);
    public sealed record UpdateView(BotUpdate Bot, DshUpdate? Dsh);

    public enum ButtonState { None, Check, CheckDisabled, Install, Retry, Installing }

    public sealed record UpdateRow(string? Hint, ButtonState Button, string ButtonLabel);

    public enum BaselineState { Matched, Mismatched, Unknown }

    public sealed record Facts(
        string? BotVersion,
        string? DshVersion,
        BaselineState BotBaseline,
        BaselineState DshBaseline,
        string? Os,
        string? Node,
        string? Team,
        string? ReadOnlyReason);

    public sealed record DiagLogEntry(long Time, string Level, string Source, string Text, string? Bot, string? Code);

    public static UpdateView DecodeUpdate(DshJsonValue? botValue, DshJsonValue? dshValue)
    {
        var bot = DecodeBot(botValue?.AsObject);
        var dsh = dshValue?.AsObject is { } d ? DecodeDsh(d) : null;
        return new UpdateView(bot, dsh);
    }

    private static BotUpdate DecodeBot(DshJsonObject? o)
    {
        if (o is null) return new BotUpdate(null, null, false, "idle", null, null);
        return new BotUpdate(
            o.GetNonEmptyString("current"),
            o.GetNonEmptyString("latest"),
            o.GetBool("available") == true,
            o.GetNonEmptyString("phase") ?? "idle",
            o.GetNonEmptyString("installed"),
            o.GetNonEmptyString("error"));
    }

    private static DshUpdate DecodeDsh(DshJsonObject o) => new(
        o.GetNonEmptyString("current"),
        o.GetNonEmptyString("verified"),
        o.GetBool("available") == true,
        o.GetNonEmptyString("phase") ?? "idle",
        o.GetNonEmptyString("installed"),
        o.GetNonEmptyString("error"),
        o.GetNonEmptyString("blockedBy"));

    /// <summary>更新行按钮状态机（对齐 ds-bot update.js 的 view）：检查/安装/重试/安装中。</summary>
    public static UpdateRow UpdateRowFor(BotUpdate bot, BaselineState baseline)
    {
        if (bot.Phase == "installing") return new UpdateRow(null, ButtonState.Installing, I18n.Tr("安装中...", "Installing..."));
        if (bot.Phase == "error") return new UpdateRow(bot.Error, ButtonState.Retry, I18n.Tr("重试", "Retry"));
        if (bot.Available && bot.Latest is not null)
        {
            var hint = baseline == BaselineState.Mismatched
                ? I18n.Tr($"可更新到 {bot.Latest}", $"Update to {bot.Latest} available")
                : I18n.Tr($"新版本 {bot.Latest} 可安装", $"New version {bot.Latest} ready to install");
            return new UpdateRow(hint, ButtonState.Install, I18n.Tr("安装更新", "Install update"));
        }
        var installedNote = bot.Installed is not null ? I18n.Tr($"已安装 {bot.Installed}", $"Installed {bot.Installed}") : null;
        return new UpdateRow(installedNote, ButtonState.Check, I18n.Tr("检查更新", "Check for updates"));
    }

    public static Facts BuildFacts(DshJsonObject? state, DsbotVersions.Remote? remote)
    {
        var botV = remote?.DsBot;
        var dshV = remote?.Dsh;
        return new Facts(
            botV,
            dshV,
            BaselineOf(botV, DsbotVersions.BaselineDsBot),
            BaselineOf(dshV, DsbotVersions.BaselineDsh),
            state?.GetNonEmptyString("os"),
            state?.GetNonEmptyString("node"),
            state?.GetNonEmptyString("team"),
            state?.GetNonEmptyString("readOnly"));
    }

    private static BaselineState BaselineOf(string? version, string baseline) =>
        version is null ? BaselineState.Unknown
        : version == baseline ? BaselineState.Matched
        : BaselineState.Mismatched;

    public static string CompactStars(long stars) => stars switch
    {
        >= 1_000_000 => (stars / 1_000_000.0).ToString("0.#", CultureInfo.InvariantCulture) + "M",
        >= 1_000 => (stars / 1_000.0).ToString("0.#", CultureInfo.InvariantCulture) + "K",
        _ => stars.ToString(CultureInfo.InvariantCulture)
    };

    public static IReadOnlyList<DiagLogEntry> DecodeDiagLog(DshJsonValue? value)
    {
        var arr = value?.AsObject?.GetArray("rows") ?? value?.AsArray;
        if (arr is null) return [];
        return arr
            .Select(v => v.AsObject)
            .Where(o => o is not null)
            .Select(o => new DiagLogEntry(
                o!.GetLong("time") ?? 0,
                o.GetString("level") ?? "info",
                o.GetString("source") ?? "",
                o.GetString("text") ?? "",
                o.GetNonEmptyString("bot"),
                o.GetNonEmptyString("code")))
            .ToList();
    }

    public static string UpdateCheckPayload() => "{}";
    public static string UpdateInstallPayload() => "{}";
    public static string DshUpdateInstallPayload() => "{}";
    public static string RepoStarsPayload() => "{}";
    public static string DiagnosticsPayload() => "{}";
    public static string DiagnosticsLogPayload(string? before = null) =>
        before is not null ? $"{{\"before\":{JsonString.Of(before)}}}" : "{}";
    public static string DiagnosticsClearPayload() => "{}";
}
