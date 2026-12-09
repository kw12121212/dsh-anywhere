using Dsh.Core;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Windows.UI;
using Windows.UI.ViewManagement;

namespace Dsh.App;

/// <summary>
/// Windows 原生客户端唯一颜色与团队主题解析入口（windows-design-tokens）：
/// 全部 Bot 色、语义色、图表色与团队调色板统一从 Dsh.Core.DesignTokens 与 ThemeResources 解析；
/// 系统高对比度模式下自动回退系统颜色且不覆写 SystemAccentColor。
/// </summary>
internal static class ThemeColorHelper
{
    private static readonly Lazy<AccessibilitySettings?> Accessibility = new(() =>
    {
        try { return new AccessibilitySettings(); }
        catch { return null; }
    });

    private static readonly string[] ChartBotKeys =
    [
        "deepseek", "green", "orange", "red", "violet", "cyan", "magenta", "gray"
    ];

    public static bool IsHighContrast()
    {
        try { return Accessibility.Value?.HighContrast == true; }
        catch { return false; }
    }

    public static bool IsDark(FrameworkElement? element = null)
    {
        if (element is not null)
        {
            return element.ActualTheme == ElementTheme.Dark;
        }
        return Application.Current.RequestedTheme == ApplicationTheme.Dark;
    }

    public static Color FromHex(string hex, byte alpha = 255)
    {
        var (r, g, b) = DesignTokens.ParseRgbBytes(hex);
        return Color.FromArgb(alpha, r, g, b);
    }

    public static Brush ThemeBrush(string resourceKey)
    {
        if (Application.Current.Resources.TryGetValue(resourceKey, out var value) && value is Brush b)
        {
            return b;
        }
        return (Brush)Application.Current.Resources["TextFillColorPrimaryBrush"];
    }

    public static Color BotColor(string? name, bool dark)
    {
        if (IsHighContrast())
        {
            return ResolveSystemColor("SystemColorHighlightColor", Color.FromArgb(255, 255, 255, 255));
        }
        return FromHex(DesignTokens.BotColorHex(name, dark));
    }

    public static Brush BotBrush(string? name, bool dark)
    {
        if (IsHighContrast())
        {
            return ThemeBrush("SystemControlHighlightAccentBrush");
        }
        return new SolidColorBrush(BotColor(name, dark));
    }

    public static Brush SemanticFgBrush(string key, bool dark)
    {
        if (IsHighContrast())
        {
            return key switch
            {
                "link" or "info" => ThemeBrush("DshLinkFgBrush"),
                "warning" or "danger" or "diffRemove" => ThemeBrush("DshDangerFgBrush"),
                _ => ThemeBrush("DshSuccessFgBrush")
            };
        }
        return new SolidColorBrush(FromHex(DesignTokens.SemanticOf(key, dark).Fg));
    }

    public static Brush SemanticContainerBrush(string key, bool dark)
    {
        if (IsHighContrast())
        {
            return ThemeBrush("DshSurfaceSubtleBrush");
        }
        return new SolidColorBrush(FromHex(DesignTokens.SemanticOf(key, dark).Container));
    }

    public static Color ChartSeriesColor(int index, bool dark)
    {
        if (IsHighContrast())
        {
            return ResolveSystemColor("SystemColorHighlightColor", Color.FromArgb(255, 255, 255, 255));
        }
        var key = ChartBotKeys[Math.Abs(index) % ChartBotKeys.Length];
        return FromHex(DesignTokens.BotColorHex(key, dark));
    }

    public static Brush ConnectionStatusBrush(WindowsConnectionStatus status, bool dark) => status switch
    {
        WindowsConnectionStatus.Online => SemanticFgBrush("success", dark),
        // 离线（显示的是上次的内容）与连接中、重连中同属「没连上但在自动重连」，用提醒色，形状仍是空心圆
        WindowsConnectionStatus.Connecting or WindowsConnectionStatus.Reconnecting or WindowsConnectionStatus.Offline => SemanticFgBrush("warning", dark),
        WindowsConnectionStatus.AuthExpired or WindowsConnectionStatus.ForbiddenHost => SemanticFgBrush("danger", dark),
        _ => ThemeBrush("TextFillColorSecondaryBrush")
    };

    public static Brush UnreadBadgeBrush(TeamPrefsRecord prefs, bool dark)
    {
        if (IsHighContrast())
        {
            return ThemeBrush("SystemControlHighlightAccentBrush");
        }
        var pal = DesignTokens.ResolvePalette(prefs, dark);
        return new SolidColorBrush(FromHex(pal.Accent));
    }

    /// <summary>
    /// 将团队偏好配色（强调色与主题表面）应用到主窗口根元素资源；高对比度模式自动回退系统色。
    /// </summary>
    public static void ApplyTeamAppearance(FrameworkElement root, Panel? surfaceContainer, TeamPrefsRecord prefs)
    {
        if (IsHighContrast())
        {
            root.Resources.Remove("SystemAccentColor");
            root.Resources.Remove("AccentFillColorDefaultBrush");
            root.Resources.Remove("SystemControlHighlightAccentBrush");
            if (surfaceContainer is not null) surfaceContainer.Background = null;
            return;
        }

        var dark = IsDark(root);
        var palette = DesignTokens.ResolvePalette(prefs, dark);
        var accentColor = FromHex(palette.Accent);
        var accentBrush = new SolidColorBrush(accentColor);
        var accentTextBrush = new SolidColorBrush(FromHex(DesignTokens.InkOnAccent(palette.Accent)));

        root.Resources["SystemAccentColor"] = accentColor;
        root.Resources["AccentFillColorDefaultBrush"] = accentBrush;
        root.Resources["AccentFillColorSecondaryBrush"] = new SolidColorBrush(FromHex(palette.Accent, 224));
        root.Resources["AccentFillColorTertiaryBrush"] = new SolidColorBrush(FromHex(palette.Accent, 192));
        root.Resources["SystemControlHighlightAccentBrush"] = accentBrush;
        root.Resources["TextOnAccentFillColorPrimaryBrush"] = accentTextBrush;

        // 仅当使用非默认主题时施加轻微主题色调叠加，保留 Mica 通透感（Win10 无 Mica 时仍呈现主题底色）
        if (surfaceContainer is not null)
        {
            var isCustomTheme = DesignTokens.Themes.ContainsKey(prefs.Theme) &&
                                !string.Equals(prefs.Theme, "deepseek", StringComparison.Ordinal);
            surfaceContainer.Background = isCustomTheme
                ? new SolidColorBrush(FromHex(palette.Bg, dark ? (byte)204 : (byte)216))
                : null;
        }
    }

    public static Brush UserBubbleBrush(TeamPrefsRecord prefs, bool dark)
    {
        if (IsHighContrast())
        {
            return ThemeBrush("DshSurfaceSubtleBrush");
        }
        var pal = DesignTokens.ResolvePalette(prefs, dark);
        return new SolidColorBrush(FromHex(pal.Accent, dark ? (byte)54 : (byte)36));
    }

    public static Brush UserBubbleBorderBrush(TeamPrefsRecord prefs, bool dark)
    {
        if (IsHighContrast())
        {
            return ThemeBrush("SystemControlHighlightAccentBrush");
        }
        var pal = DesignTokens.ResolvePalette(prefs, dark);
        return new SolidColorBrush(FromHex(pal.Accent, dark ? (byte)128 : (byte)96));
    }

    private static Color ResolveSystemColor(string key, Color fallback)
    {
        if (Application.Current.Resources.TryGetValue(key, out var v) && v is Color c) return c;
        return fallback;
    }
}
