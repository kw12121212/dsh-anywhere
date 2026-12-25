package work.keepwriting.dshanywhere.ui.theme

import androidx.compose.material3.ColorScheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import work.keepwriting.core.TeamPrefs
import work.keepwriting.dshanywhere.pixelAccentInk

/**
 * 团队主题配色 → Material3 配色（dsbot-prefs-theme；自 TeamPrefsPage 移入 ui/theme）：
 * primary/secondary/tertiary=强调色；强调色上的文字（onPrimary/onSecondary/onTertiary）取纯黑/纯白中
 * WCAG 对比度更高者（见 [pixelAccentInk]）——任意强调色（含自定义）都 ≥ 4.5:1，与像素界面同口径，
 * 不再取 core 的深墨/白（深墨 0x141414 在 deepseek、fei 的浅色强调色上只有 4.33 / 4.49）。
 * 背景/卡片/气泡/用户气泡按主题，分隔线取文字色的网页端透明度；不加色调叠层（surfaceTint=背景）。
 */
fun teamColorScheme(p: TeamPrefs.Palette, dark: Boolean): ColorScheme {
    val base = if (dark) darkColorScheme() else lightColorScheme()
    val accent = fromRgb(p.accent)
    val ink = pixelAccentInk(accent)
    val text = fromRgb(p.text)
    return base.copy(
        primary = accent,
        onPrimary = ink,
        secondary = accent,
        onSecondary = ink,
        tertiary = accent,
        onTertiary = ink,
        background = fromRgb(p.bg),
        onBackground = text,
        surface = fromRgb(p.bg),
        onSurface = text,
        surfaceTint = fromRgb(p.bg),
        surfaceVariant = fromRgb(p.bubble),
        onSurfaceVariant = text.copy(alpha = 0.7f),
        primaryContainer = fromRgb(p.user),
        onPrimaryContainer = fromRgb(p.userText),
        secondaryContainer = fromRgb(p.bubble),
        onSecondaryContainer = text,
        tertiaryContainer = fromRgb(p.bubble),
        onTertiaryContainer = text,
        surfaceContainerLowest = fromRgb(p.bg),
        surfaceContainerLow = fromRgb(p.bg),
        surfaceContainer = fromRgb(p.card),
        surfaceContainerHigh = fromRgb(p.card),
        surfaceContainerHighest = fromRgb(p.bubble),
        outline = text.copy(alpha = 0.36f),
        outlineVariant = text.copy(alpha = 0.15f),
    )
}
