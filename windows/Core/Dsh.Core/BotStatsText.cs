using System.Globalization;

namespace Dsh.Core;

/// <summary>
/// 统计与 Bot 间记录人话格式化（与 BotStatsText.kt / BotStatsText.swift 对齐）。
/// </summary>
public static class BotStatsText
{
    public static string RunStats(DshJsonValue value)
    {
        if (value.AsObject is not { } obj) return "";
        var lines = new List<string>();

        if (obj.GetObject("sessionStats") is { } session)
        {
            var turns = session.GetLong("turns");
            var steps = session.GetLong("steps");
            if (turns is not null || steps is not null)
            {
                var line = I18n.Tr("对话 ", "Session ");
                if (turns is not null) line += I18n.Tr($"{turns} 轮", $"{turns} turns");
                if (turns is not null && steps is not null) line += " · ";
                if (steps is not null) line += I18n.Tr($"{steps} 步", $"{steps} steps");
                lines.Add(line);
            }
            var llmMs = session.GetLong("llmMs");
            var toolMs = session.GetLong("toolMs");
            if (llmMs is not null || toolMs is not null)
            {
                var line = I18n.Tr("耗时 ", "Time ");
                if (llmMs is not null) line += I18n.Tr($"模型 {Duration(llmMs.Value)}", $"model {Duration(llmMs.Value)}");
                if (llmMs is not null && toolMs is not null) line += " · ";
                if (toolMs is not null) line += I18n.Tr($"工具 {Duration(toolMs.Value)}", $"tools {Duration(toolMs.Value)}");
                lines.Add(line);
            }
        }

        if (obj.GetObject("tokenUsage") is { } usage)
        {
            var uncached = usage.GetLong("uncachedInputTokens");
            var output = usage.GetLong("outputTokens");
            var cacheRead = usage.GetLong("cacheReadTokens");
            if (uncached is not null || output is not null || cacheRead is not null)
            {
                var parts = new List<string>();
                if (uncached is not null) parts.Add(I18n.Tr($"输入 {Count(uncached.Value)}", $"input {Count(uncached.Value)}"));
                if (output is not null) parts.Add(I18n.Tr($"输出 {Count(output.Value)}", $"output {Count(output.Value)}"));
                if (cacheRead is not null) parts.Add(I18n.Tr($"缓存读取 {Count(cacheRead.Value)}", $"cache read {Count(cacheRead.Value)}"));
                lines.Add(I18n.Tr("Token：", "Tokens: ") + string.Join(" · ", parts));
            }
        }

        if (obj.GetObject("contextPressure") is { } pressure &&
            pressure.GetLong("pressureTokens") is { } used &&
            pressure.GetLong("contextWindow") is > 0 and var window)
        {
            var pct = (used * 100) / window;
            lines.Add(I18n.Tr(
                $"上下文 {Count(used)} / {Count(window)}（{pct}%）",
                $"Context {Count(used)} / {Count(window)} ({pct}%)"));
        }

        return string.Join("\n", lines);
    }

    public static string Exchanges(DshJsonValue value)
    {
        if (value.AsArray is not { } arr) return "";
        if (arr.Count == 0) return I18n.Tr("暂无 Bot 间记录", "No messages between Bots yet");
        return string.Join("\n", arr.Select(item =>
            item.AsObject is { } obj && FirstText(obj) is { } text
                ? $"· {text}"
                : $"· {DshJson.Encode(item)}"));
    }

    private static string? FirstText(DshJsonObject obj)
    {
        foreach (var key in new[] { "text", "content", "summary", "title", "question", "answer", "name" })
        {
            if (obj.GetNonBlankString(key) is { } s)
            {
                return s.Length > 200 ? s[..200] : s;
            }
        }
        return null;
    }

    public static string Duration(long ms)
    {
        var s = ms / 1000;
        if (s >= 3600)
        {
            var val = (s / 3600.0).ToString("F1", CultureInfo.InvariantCulture);
            return I18n.Tr($"{val} 小时", $"{val} h");
        }
        if (s >= 60)
        {
            var val = (s / 60.0).ToString("F1", CultureInfo.InvariantCulture);
            return I18n.Tr($"{val} 分钟", $"{val} min");
        }
        return I18n.Tr($"{s} 秒", $"{s} s");
    }

    public static string Count(long n)
    {
        if (n >= 1_000_000) return (n / 1_000_000.0).ToString("F2", CultureInfo.InvariantCulture) + "M";
        if (n >= 10_000) return $"{n / 1000}K";
        return n.ToString(CultureInfo.InvariantCulture);
    }
}
