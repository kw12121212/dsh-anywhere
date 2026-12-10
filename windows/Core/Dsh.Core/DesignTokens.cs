namespace Dsh.Core;

/// <summary>
/// 跨端共享品牌设计令牌常量（windows-design-tokens，tech/design-tokens 的 design-tokens-single-source）：
/// 唯一真相源为仓库根 testdata/design/tokens.json；由 DesignTokensTests 逐项锁定一致且验证语义色 WCAG 对比度 >= 4.5:1。
/// </summary>
public static class DesignTokens
{
    public const int SchemaVersion = 1;
    public const int DarkInkRgb = 0x141414;

    public sealed record ThemePaletteHex(
        string Bg,
        string Bubble,
        string Card,
        string Text,
        string User,
        string UserText,
        string Accent);

    public sealed record ThemeToken(
        string Id,
        string Label,
        ThemePaletteHex Light,
        ThemePaletteHex Dark);

    public sealed record AccentToken(
        string Name,
        string Light,
        string Dark);

    public sealed record DualColor(
        string Light,
        string Dark);

    public sealed record SemanticPair(
        string Fg,
        string Container);

    public sealed record SemanticToken(
        SemanticPair Light,
        SemanticPair Dark);

    public static class Spacing
    {
        public const int Xs = 4;
        public const int Sm = 8;
        public const int Md = 12;
        public const int Lg = 16;
        public const int Xl = 24;
        public const int Xxl = 32;
    }

    public static class Radius
    {
        public const int Sm = 4;
        public const int Md = 8;
        public const int Lg = 12;
        public const int Xl = 16;
        public const int Full = 9999;
    }

    public static readonly IReadOnlyDictionary<string, ThemeToken> Themes = new Dictionary<string, ThemeToken>(StringComparer.Ordinal)
    {
        ["deepseek"] = new(
            "deepseek",
            "DeepSeek",
            new("#fcfcfc", "#eeeeee", "#ffffff", "#141414", "#070707", "#fcfcfc", "#4d6bfe"),
            new("#141414", "#262626", "#1f1f1f", "#f2f2f2", "#f2f2f2", "#141414", "#5b7bff")),
        ["mono"] = new(
            "mono",
            "Mono",
            new("#ffffff", "#f0f0f0", "#ffffff", "#0d0d0d", "#0d0d0d", "#ffffff", "#0d0d0d"),
            new("#0f0f0f", "#242424", "#1c1c1c", "#f4f4f4", "#f4f4f4", "#0f0f0f", "#f4f4f4")),
        ["paper"] = new(
            "paper",
            "Paper",
            new("#faf9f5", "#ebe7dc", "#ffffff", "#1f1e1b", "#2b2a26", "#faf9f5", "#d97757"),
            new("#1f1e1b", "#34322d", "#2a2925", "#f3f0e8", "#f3f0e8", "#1f1e1b", "#e08a6d")),
        ["moonlight"] = new(
            "moonlight",
            "Moonlight",
            new("#f7f9fc", "#e5ebf5", "#ffffff", "#121826", "#1e3a8a", "#ffffff", "#1e86ff"),
            new("#0b1020", "#1a2340", "#141c33", "#e8edf7", "#3b6fd8", "#ffffff", "#4f9dff")),
        // 0.4.3 新增的第五套内置主题（dsbot043-appearance；网页端另带 serif 回复字体，各端只取配色）
        ["fei"] = new(
            "fei",
            "Fei",
            new("#faf6ee", "#efe8db", "#fdfbf7", "#211f1b", "#e2eeec", "#163f46", "#1e8294"),
            new("#1d1c19", "#2d2b26", "#27251f", "#f2ede3", "#1f4a51", "#e6f1f0", "#3fa9ba"))
    };

    public static readonly IReadOnlyList<AccentToken> Accents =
    [
        new("deepseek", "#4D6BFE", "#6A84FF"),
        new("charcoal", "#141416", "#F1F2F4"),
        new("graphite", "#2D2D2D", "#D6D6DA"),
        new("rose", "#EC2F6B", "#FF5A7A"),
        new("sky", "#0AA8D6", "#2EE6E0"),
        new("tangerine", "#FF6900", "#FF8A2E"),
        new("cobalt", "#082DFF", "#5C78FF")
    ];

    public static readonly IReadOnlyDictionary<string, DualColor> BotColors = new Dictionary<string, DualColor>(StringComparer.Ordinal)
    {
        ["red"] = new("#E53935", "#EF5350"),
        ["orange"] = new("#FB8C00", "#FFA726"),
        ["yellow"] = new("#FDD835", "#FFEE58"),
        ["green"] = new("#43A047", "#66BB6A"),
        ["cyan"] = new("#00ACC1", "#26C6DA"),
        ["blue"] = new("#1E88E5", "#42A5F5"),
        ["violet"] = new("#8E24AA", "#BA68C8"),
        ["magenta"] = new("#D81B60", "#EC407A"),
        ["gray"] = new("#757575", "#9E9E9E"),
        ["deepseek"] = new("#4D6BFE", "#6A84FF")
    };

    public static readonly IReadOnlyDictionary<string, SemanticToken> Semantic = new Dictionary<string, SemanticToken>(StringComparer.Ordinal)
    {
        ["success"] = new(new("#166534", "#DCFCE7"), new("#4ADE80", "#143522")),
        ["warning"] = new(new("#92400E", "#FEF3C7"), new("#FBBF24", "#3A280C")),
        ["danger"] = new(new("#B91C1C", "#FEE2E2"), new("#F87171", "#3B1518")),
        ["info"] = new(new("#1D4ED8", "#DBEAFE"), new("#60A5FA", "#162A4A")),
        ["link"] = new(new("#2563EB", "#EFF6FF"), new("#7CA2FF", "#192647")),
        ["diffAdd"] = new(new("#166534", "#DCFCE7"), new("#6EE7B7", "#123526")),
        ["diffRemove"] = new(new("#991B1B", "#FEE2E2"), new("#FCA5A5", "#3B1619"))
    };

    /// <summary>按团队偏好解析当前主题配色（未知主题回退 deepseek；深色下预设强调色映射至 dark 变体）。</summary>
    public static ThemePaletteHex ResolvePalette(TeamPrefsRecord prefs, bool dark)
    {
        var themeId = Themes.ContainsKey(prefs.Theme) ? prefs.Theme : "deepseek";
        var token = Themes[themeId];
        var basePalette = dark ? token.Dark : token.Light;
        if (string.IsNullOrEmpty(prefs.Accent)) return basePalette;

        string mapped = prefs.Accent;
        if (dark)
        {
            var preset = Accents.FirstOrDefault(a => string.Equals(a.Light, prefs.Accent, StringComparison.Ordinal));
            if (preset is not null) mapped = preset.Dark;
        }
        return basePalette with { Accent = mapped };
    }

    /// <summary>Bot 颜色名唯一映射（charcoal/graphite/black 归入 gray，rose 归入 magenta，未知回退 fallback）。</summary>
    public static string BotColorHex(string? name, bool dark, string? fallback = null)
    {
        var canonical = name?.Trim().ToLowerInvariant() switch
        {
            "charcoal" or "graphite" or "black" => "gray",
            "rose" => "magenta",
            var other => other
        };
        if (canonical is not null && BotColors.TryGetValue(canonical, out var dual))
        {
            return dark ? dual.Dark : dual.Light;
        }
        return fallback ?? (dark ? BotColors["gray"].Dark : BotColors["gray"].Light);
    }

    public static SemanticPair SemanticOf(string key, bool dark)
    {
        var token = Semantic.TryGetValue(key, out var found) ? found : Semantic["info"];
        return dark ? token.Dark : token.Light;
    }

    public static int ParseRgb(string hex)
    {
        var s = hex.StartsWith('#') ? hex[1..] : hex;
        return int.Parse(s, System.Globalization.NumberStyles.HexNumber, System.Globalization.CultureInfo.InvariantCulture);
    }

    public static (byte R, byte G, byte B) ParseRgbBytes(string hex)
    {
        var rgb = ParseRgb(hex);
        return ((byte)((rgb >> 16) & 0xFF), (byte)((rgb >> 8) & 0xFF), (byte)(rgb & 0xFF));
    }

    public static double Luminance(int rgb)
    {
        static double Channel(int c)
        {
            var v = c / 255.0;
            return v <= 0.04045 ? v / 12.92 : Math.Pow((v + 0.055) / 1.055, 2.4);
        }

        var r = Channel((rgb >> 16) & 0xFF);
        var g = Channel((rgb >> 8) & 0xFF);
        var b = Channel(rgb & 0xFF);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }

    public static double ContrastRatio(string fgHex, string bgHex)
    {
        var l1 = Luminance(ParseRgb(fgHex));
        var l2 = Luminance(ParseRgb(bgHex));
        var lighter = Math.Max(l1, l2);
        var darker = Math.Min(l1, l2);
        return (lighter + 0.05) / (darker + 0.05);
    }

    public static string InkOnAccent(string accentHex)
    {
        var l = Luminance(ParseRgb(accentHex)) + 0.05;
        return l * l > 1.05 * (Luminance(DarkInkRgb) + 0.05) ? "#141414" : "#FFFFFF";
    }
}

/// <summary>
/// 像素场景配色（tech/design-tokens 的 design-tokens-single-source 的 pixel 段）：
/// 唯一真相源为仓库根 testdata/design/tokens.json 的 pixel 段；由 DesignTokensTests 逐项锁定一致。
/// 场景色板不随明暗主题切换。
/// </summary>
public static class PixelTokens
{
    /// <summary>场景色板（scene 与 character）去重后的色值上限。</summary>
    public const int SceneColorLimit = 32;

    public sealed record Ramp(string Light, string Base, string Dark);

    public sealed record SkinTones(string Light, string Dark);

    public sealed record HairTones(string Dark, string Mid, string Light);

    public static readonly Ramp Floor = new("#d8c39a", "#c2a878", "#a0865c");
    public static readonly Ramp Wall = new("#e6e1d6", "#cdc7b9", "#a59e8f");
    public static readonly Ramp Door = new("#7fa3b5", "#5b8296", "#3e5f71");
    public static readonly Ramp Corridor = new("#bcbfc6", "#9a9ea7", "#767a84");
    public static readonly Ramp Furniture = new("#c98f6b", "#a66b48", "#7b4c32");
    public const string OutlineInk = "#26262e";

    public static readonly SkinTones Skin = new("#f1c9a5", "#b8825a");
    public static readonly HairTones Hair = new("#2b1d14", "#7a4a2a", "#d8b56d");

    public static readonly IReadOnlyDictionary<string, string> Status = new Dictionary<string, string>(StringComparer.Ordinal)
    {
        ["idle"] = "#8a8f98",
        ["working"] = "#2f7de1",
        ["waiting"] = "#e8a33d",
        ["error"] = "#d94a4a",
        ["done"] = "#4caf50",
        ["paused"] = "#7a5cc4",
        ["offline"] = "#4a4f58"
    };

    /// <summary>小人主色映射：逐项等于 botColors 的 light 套（与聊天成员色同源）。</summary>
    public static readonly IReadOnlyDictionary<string, string> BotMainColors = new Dictionary<string, string>(StringComparer.Ordinal)
    {
        ["red"] = "#E53935",
        ["orange"] = "#FB8C00",
        ["yellow"] = "#FDD835",
        ["green"] = "#43A047",
        ["cyan"] = "#00ACC1",
        ["blue"] = "#1E88E5",
        ["violet"] = "#8E24AA",
        ["magenta"] = "#D81B60",
        ["gray"] = "#757575",
        ["deepseek"] = "#4D6BFE"
    };
}
