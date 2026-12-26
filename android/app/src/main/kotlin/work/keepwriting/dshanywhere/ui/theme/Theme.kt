package work.keepwriting.dshanywhere.ui.theme

import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.luminance
import work.keepwriting.core.DesignTokens
import work.keepwriting.core.TeamPrefs
import work.keepwriting.dshanywhere.pixelAccentInk

/**
 * ui/theme 是 app 视觉基准的唯一出处（android-theme-system；tech 规则 app-color-literals-in-theme）：
 * Color(0x 字面量只允许出现在本包，语义状态色与 Bot 色一律由 core DesignTokens（testdata/design/tokens.json
 * 锁定）派生；团队配色仍由调用侧以 TeamPrefs.palette 计算后经 [AppTheme] 的 colorScheme 传入
 * （dsbot-prefs-theme），本模块不感知团队偏好。
 */

/** 24 位 RGB（0xRRGGBB）→ Color：统一替代散落各处的 Color(0xFF000000.toInt() or rgb) 拼色。 */
fun fromRgb(rgb: Int): Color = Color(0xFF000000.toInt() or (rgb and 0xFFFFFF))

/**
 * 像素办公室场景画布固定色（HUD 已随主题；像素版深色画布、建筑内部叠层底与状态点，与 Electron 像素版同值，不随团队主题变化）。
 * 像素视图只引用这些常量，Theme 之外不得再写 Color(0x 字面量（app-color-literals-in-theme）。
 */
val PixelHudCanvasBackground: Color = Color(0xFF23222A)
val PixelHudCanvasOverlay: Color = Color(0xFF1F242D)
val PixelHudPendingDot: Color = Color(0xFFF59E0B)
val PixelHudWorkingDot: Color = Color(0xFF22C55E)
val PixelHudIdleDot: Color = Color(0xFF94A3B8)

/** 未连接团队（首次设置、错误页、连接中）时的 DeepSeek 品牌调色板：直接取共享令牌 deepseek 主题
 *  （unconnected-theme：浅色品牌 #4d6bfe、深色 #5b7bff，不再使用系统动态配色）。 */
fun deepSeekPalette(dark: Boolean): TeamPrefs.Palette {
    val t = DesignTokens.THEMES.getValue("deepseek").let { if (dark) it.dark else it.light }
    return TeamPrefs.Palette(
        bg = DesignTokens.parseRgb(t.bg),
        bubble = DesignTokens.parseRgb(t.bubble),
        card = DesignTokens.parseRgb(t.card),
        text = DesignTokens.parseRgb(t.text),
        user = DesignTokens.parseRgb(t.user),
        userText = DesignTokens.parseRgb(t.userText),
        accent = DesignTokens.parseRgb(t.accent),
    )
}

/** 语义色对：fg 用于文字/图标，container 用于其底色（浅/深两组由 DesignTokensTest 锁定 WCAG ≥ 4.5:1）。 */
data class SemanticColors(
    val success: Color,
    val successContainer: Color,
    val warning: Color,
    val warningContainer: Color,
    val danger: Color,
    val dangerContainer: Color,
    val info: Color,
    val infoContainer: Color,
    val link: Color,
    val linkContainer: Color,
    val diffAdd: Color,
    val diffAddContainer: Color,
    val diffRemove: Color,
    val diffRemoveContainer: Color,
)

/** 语义状态色与 Bot 颜色（DesignTokens.SEMANTIC / BOT_COLORS 按明暗取值）以及 DS-Bot 现代界面表面色。 */
class ExtendedColors internal constructor(
    val dark: Boolean,
    private val fallback: Color,
    private val onSurface: Color,
    /** 弱化墨色的透明度；null 取经典值（深 0.56 / 浅 0.52），像素主题传 0.7。 */
    inkMutedAlpha: Float? = null,
) {
    /** DS-Bot 工作中绿点（--bt-green）。 */
    val workingDot: Color = fromRgb(0x00C972)

    /** DS-Bot 待处理星标橙（--bt-star）。 */
    val pendingDot: Color = fromRgb(0xFF9700)

    /** 柔和底色（搜索框、圆形柔按钮、行内代码、工具胶囊）。 */
    val subtleFill: Color = onSurface.copy(alpha = if (dark) 0.08f else 0.055f)

    /** 代码块与表格表头底色。 */
    val codeBg: Color = onSurface.copy(alpha = if (dark) 0.11f else 0.055f)

    /** 发丝分隔线（--bt-line）。 */
    val hairline: Color = onSurface.copy(alpha = if (dark) 0.12f else 0.08f)

    /** 悬浮输入卡、顶部名片胶囊与卡片描边（--bt-line-2）。 */
    val cardBorder: Color = onSurface.copy(alpha = if (dark) 0.15f else 0.11f)

    /** 弱化次要墨色（时间戳、图标、辅助文案）。 */
    val inkMuted: Color = onSurface.copy(alpha = inkMutedAlpha ?: if (dark) 0.56f else 0.52f)

    /** 形象未取到颜色时的兜底墨色。 */
    private val fallbackInk: Color = fromRgb(if (dark) 0x6E737B else 0x8A8F98)

    val semantic: SemanticColors = run {
        fun pair(id: String): Pair<Color, Color> {
            val token = DesignTokens.SEMANTIC.getValue(id).let { if (dark) it.dark else it.light }
            return fromRgb(DesignTokens.parseRgb(token.fg)) to fromRgb(DesignTokens.parseRgb(token.container))
        }
        val (success, successC) = pair("success")
        val (warning, warningC) = pair("warning")
        val (danger, dangerC) = pair("danger")
        val (info, infoC) = pair("info")
        val (link, linkC) = pair("link")
        val (diffAdd, diffAddC) = pair("diffAdd")
        val (diffRemove, diffRemoveC) = pair("diffRemove")
        SemanticColors(
            success, successC, warning, warningC, danger, dangerC,
            info, infoC, link, linkC, diffAdd, diffAddC, diffRemove, diffRemoveC,
        )
    }

    /** 颜色名（DS-Bot 经典色系）→ 头像圈/名字色；未知色名回退主题色。
     *  全 app 唯一的 Bot 颜色映射（合并自 TeamPage 与 RoomChatPage 的两份副本）；
     *  别名规范化（charcoal/graphite→gray）与取值单点复用 core DesignTokens.botColorHex（评审 SHOULD FIX）。 */
    fun bot(name: String?): Color {
        val hex = DesignTokens.botColorHex(name, dark, "")
        return if (hex.isEmpty()) fallback else fromRgb(DesignTokens.parseRgb(hex))
    }

    /** 十六进制色串（#RRGGBB 或 #RGB）→ Color（供形象头像附加图层与渐变使用）。 */
    fun hexColor(hex: String?): Color {
        val raw = hex?.removePrefix("#")?.trim() ?: return fallbackInk
        val full = when (raw.length) {
            3 -> buildString { for (c in raw) { append(c); append(c) } }
            6 -> raw
            else -> return fallbackInk
        }
        val parsed = full.toIntOrNull(16) ?: return fallbackInk
        return fromRgb(parsed)
    }

    /** DS-Bot 形象头像墨色（按明暗取 AvatarShapes.INKS 变体，#rrggbb 原样）。 */
    fun markInk(color: String?): Color = hexColor(work.keepwriting.core.AvatarShapes.inkHex(color, dark))

    /** DS-Bot 形象渐变色阶（如 aurora）；非渐变色返回 null。 */
    fun markGradient(color: String?): List<Pair<Float, Color>>? =
        work.keepwriting.core.AvatarShapes.GRADIENTS[color]?.map { stop ->
            stop.offset.toFloat().coerceIn(0f, 1f) to hexColor(stop.color)
        }
}

/** 扩展色入口：读取处 AppColors().bot("red") / AppColors().semantic.success，明暗或主题变化只重组读取处
 *  （教训 compose-key-compose-7f09bd：不得用 key() 整体重建换取刷新）。 */
val LocalExtendedColors = staticCompositionLocalOf<ExtendedColors> {
    error("ExtendedColors not provided; wrap content in AppTheme")
}

@Composable
fun AppColors(): ExtendedColors = LocalExtendedColors.current

/**
 * App 外观基准入口：包装 MaterialTheme（Typography/Shapes 见同包），并经 CompositionLocal 提供
 * [ExtendedColors]。colorScheme 由调用侧计算（团队主题经 teamColorScheme(TeamPrefs.palette)，
 * 未连接经 teamColorScheme(deepSeekPalette)），本函数不决定配色来源。
 */
@Composable
fun AppTheme(
    colorScheme: ColorScheme,
    dark: Boolean,
    content: @Composable () -> Unit,
) {
    val extended = remember(colorScheme, dark) { ExtendedColors(dark, colorScheme.primary, colorScheme.onSurface) }
    MaterialTheme(
        colorScheme = colorScheme,
        typography = AppTypography,
        shapes = AppShapes,
    ) {
        androidx.compose.runtime.CompositionLocalProvider(LocalExtendedColors provides extended) {
            content()
        }
    }
}

/** WCAG 对比度（两侧相对亮度取高 / 低后按 (L+0.05)/(L+0.05) 求比），与测试里的实算同口径。 */
internal fun contrastOn(a: Color, b: Color): Float {
    val la = a.luminance()
    val lb = b.luminance()
    val hi = maxOf(la, lb)
    val lo = minOf(la, lb)
    return (hi + 0.05f) / (lo + 0.05f)
}

/**
 * 压在 [surface] 上仍可读的强调色：强调色本身已 ≥ 4.5 就原样返回；否则朝该表面上更可读的纯黑 / 纯白
 * （[pixelAccentInk]）分 20 步逐级靠近，取首个 ≥ 4.5 的中间色，尽量保住强调色观感；兜底纯黑 / 白。
 */
internal fun readableAccentOn(accent: Color, surface: Color): Color {
    if (contrastOn(accent, surface) >= 4.5f) return accent
    val target = pixelAccentInk(surface)
    for (step in 1..20) {
        val candidate = lerp(accent, target, step / 20f)
        if (contrastOn(candidate, surface) >= 4.5f) return candidate
    }
    return target
}
