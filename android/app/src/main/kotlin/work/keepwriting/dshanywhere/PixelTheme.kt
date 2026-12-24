package work.keepwriting.dshanywhere

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Card
import androidx.compose.material3.CardColors
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import work.keepwriting.core.PixelTokens
import work.keepwriting.core.PixelFontScale
import work.keepwriting.dshanywhere.ui.theme.ExtendedColors
import work.keepwriting.dshanywhere.ui.theme.LocalExtendedColors

/**
 * Android 像素界面主题（android-pixel-scene-alive）：只在像素界面套用（PixelOfficeScreen 及其像素面板），经典界面不引用。
 * - 字体：Electron 同款 Fusion Pixel 12px 的 GB2312 + ASCII + 常用标点子集；字号取 12 的整数倍个设备像素（不受系统字体缩放影响）；
 *   缺字由系统字体回退，不改任何文案。
 * - 配色：底色、面板、边框、强调色与状态色全部取自共享设计令牌 DesignTokens.PixelTokens（像素源码不出现令牌外的色值字面量）。
 * - 皮肤：0 圆角、1dp 像素边框、无阴影；字重一律常规（像素字体不做合成粗体）。
 */

/** 像素字体：Fusion Pixel 12px 子集（res/font/pixel_fusion.ttf）。 */
val PixelFontFamily = FontFamily(Font(R.font.pixel_fusion))

/**
 * 像素配色：夜间叠加色做底、描边墨色做卡片、傍晚叠加色与走廊暗阶做面板、墙面亮阶 / 暗阶做正文与次要文字、
 * 工作中状态蓝做强调色、各材质暗阶做容器色，状态色直接取状态令牌。
 */
object PixelHudColors {
    private fun token(value: String): Color = Color(android.graphics.Color.parseColor(value))

    /** 界面底色：夜间叠加色（场景色板里最暗的一档）。 */
    val background = token(PixelTokens.DAYLIGHT_NIGHT)

    /** 卡片底色：描边墨色。 */
    val card = token(PixelTokens.OUTLINE_INK)

    /** 面板底色：傍晚叠加色；再抬一层用走廊暗阶。 */
    val panel = token(PixelTokens.DAYLIGHT_DUSK)
    val panelRaised = token(PixelTokens.CORRIDOR.dark)

    /** 正文用墙面亮阶（暖白），次要文字用墙面暗阶。 */
    val ink = token(PixelTokens.WALL.light)
    val inkMuted = token(PixelTokens.WALL.dark)

    /** 强调色：工作中状态蓝；压在亮黄警示色上的文字用夜间叠加色。 */
    val accent = status("working")
    val accentInk = token(PixelTokens.DAYLIGHT_NIGHT)

    /** 边框：走廊基阶。 */
    val border = token(PixelTokens.CORRIDOR.base)

    /** 信息色与各类容器色：门的基阶 / 暗阶、屋顶备用暗阶、家具暗阶、屋顶暗阶。 */
    val info = token(PixelTokens.DOOR.base)
    val infoContainer = token(PixelTokens.DOOR.dark)
    val linkContainer = token(PixelTokens.ROOF_ALT.dark)
    val warnContainer = token(PixelTokens.FURNITURE.dark)
    val dangerContainer = token(PixelTokens.ROOF.dark)

    /** 状态色（working / waiting / error / done / paused / offline）与描边墨色取自共享设计令牌。 */
    private fun status(key: String): Color = token(PixelTokens.STATUS.getValue(key))
    val working = status("working")
    val warn = status("waiting")
    val danger = status("error")
    val ok = status("done")
    val paused = status("paused")
    val offline = status("offline")
    val outlineInk = token(PixelTokens.OUTLINE_INK)
}

/** 像素界面的暗色配色。 */
val PixelColorScheme: ColorScheme = darkColorScheme(
    primary = PixelHudColors.accent,
    onPrimary = PixelHudColors.ink,
    primaryContainer = PixelHudColors.linkContainer,
    onPrimaryContainer = PixelHudColors.ink,
    secondary = PixelHudColors.info,
    onSecondary = PixelHudColors.ink,
    secondaryContainer = PixelHudColors.infoContainer,
    onSecondaryContainer = PixelHudColors.ink,
    tertiary = PixelHudColors.warn,
    onTertiary = PixelHudColors.accentInk,
    tertiaryContainer = PixelHudColors.warnContainer,
    onTertiaryContainer = PixelHudColors.ink,
    error = PixelHudColors.danger,
    onError = PixelHudColors.ink,
    errorContainer = PixelHudColors.dangerContainer,
    onErrorContainer = PixelHudColors.ink,
    background = PixelHudColors.background,
    onBackground = PixelHudColors.ink,
    surface = PixelHudColors.background,
    onSurface = PixelHudColors.ink,
    surfaceVariant = PixelHudColors.panel,
    onSurfaceVariant = PixelHudColors.inkMuted,
    // 取消 Material 3 抬升表面的主色蒙层
    surfaceTint = PixelHudColors.background,
    outline = PixelHudColors.border,
    outlineVariant = PixelHudColors.border,
    surfaceContainerLowest = PixelHudColors.outlineInk,
    surfaceContainerLow = PixelHudColors.card,
    surfaceContainer = PixelHudColors.card,
    surfaceContainerHigh = PixelHudColors.panel,
    surfaceContainerHighest = PixelHudColors.panelRaised
)

/** 0 圆角：所有 Material 形状都是矩形（圆角阶梯取 0dp，Material 的形状表只收圆角形状）。 */
private val SquareCorner = RoundedCornerShape(0.dp)
val PixelHudShapes = Shapes(
    extraSmall = SquareCorner,
    small = SquareCorner,
    medium = SquareCorner,
    large = SquareCorner,
    extraLarge = SquareCorner
)

/**
 * 像素字号：各档位的设备像素字号都是 12 × N 的整数倍（N = max(1, round(density))，由 PixelFontScale 换算成 sp），
 * 正文与标签 12×N、中标题 24×N、大标题 36×N；行高取字号的 1.5 或 1.25 倍，仍是整数个设备像素；字重一律常规。
 */
fun PixelTypography(density: Float, fontScale: Float): Typography {
    fun style(level: Int, lineHeightMultiple: Float): TextStyle = TextStyle(
        fontFamily = PixelFontFamily,
        fontWeight = FontWeight.Normal,
        fontStyle = FontStyle.Normal,
        fontSize = PixelFontScale.fontSp(level, density, fontScale).sp,
        lineHeight = (PixelFontScale.fontSp(level, density, fontScale) * lineHeightMultiple).sp,
        letterSpacing = 0.sp
    )
    return Typography(
        titleLarge = style(level = 3, lineHeightMultiple = 1.25f),
        titleMedium = style(level = 2, lineHeightMultiple = 1.25f),
        titleSmall = style(level = 1, lineHeightMultiple = 1.5f),
        bodyLarge = style(level = 2, lineHeightMultiple = 1.5f),
        bodyMedium = style(level = 1, lineHeightMultiple = 1.5f),
        bodySmall = style(level = 1, lineHeightMultiple = 1.5f),
        labelLarge = style(level = 1, lineHeightMultiple = 1.5f),
        labelMedium = style(level = 1, lineHeightMultiple = 1.5f),
        labelSmall = style(level = 1, lineHeightMultiple = 1.5f)
    )
}

/**
 * 像素界面主题：MaterialTheme 套像素配色、0 圆角与像素字号；只在像素界面入口调用。
 * 同时覆盖 LocalExtendedColors，按固定深色取值：像素界面不随系统明暗变化，子树里的 AppColors() 不能再继承经典主题
 * （浅色系统下会把深色字压在深色卡片上）。
 */
@Composable
fun PixelHudTheme(content: @Composable () -> Unit) {
    val density = LocalDensity.current
    val extended = remember { ExtendedColors(dark = true, fallback = PixelHudColors.accent, onSurface = PixelHudColors.ink) }
    CompositionLocalProvider(LocalExtendedColors provides extended) {
        MaterialTheme(
            colorScheme = PixelColorScheme,
            shapes = PixelHudShapes,
            typography = PixelTypography(density = density.density, fontScale = density.fontScale),
            content = content
        )
    }
}

/** 像素面板皮肤：面板底色 + 1dp 像素边框，矩形无阴影。 */
fun Modifier.pixelPanel(borderWidth: Dp = 1.dp): Modifier = this
    .background(PixelHudColors.panel, RectangleShape)
    .border(borderWidth, PixelHudColors.border, RectangleShape)

/** 像素卡片皮肤：0 圆角、1dp 像素边框、无阴影（替代 Material 卡片默认的圆角与投影）。 */
@Composable
fun PixelCard(
    modifier: Modifier = Modifier,
    colors: CardColors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
    content: @Composable ColumnScope.() -> Unit
) {
    Card(
        modifier = modifier,
        shape = RectangleShape,
        colors = colors,
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
        content = content
    )
}
