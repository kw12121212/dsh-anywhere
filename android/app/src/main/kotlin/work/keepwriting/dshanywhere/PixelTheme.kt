package work.keepwriting.dshanywhere

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Card
import androidx.compose.material3.CardColors
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import work.keepwriting.core.PixelFontScale
import work.keepwriting.dshanywhere.ui.theme.AppColors
import work.keepwriting.dshanywhere.ui.theme.ExtendedColors
import work.keepwriting.dshanywhere.ui.theme.LocalExtendedColors

/**
 * Android 像素界面主题（android-pixel-scene-alive）：只在像素界面套用（PixelOfficeScreen 及其像素面板），经典界面不引用。
 * - 字体：Electron 同款 Fusion Pixel 12px 的 GB2312 + ASCII + 常用标点子集；字号取 12 的整数倍个设备像素（不受系统字体缩放影响）；
 *   缺字由系统字体回退，不改任何文案。
 * - 配色：HUD、聊天面板、卡片与对话框继承 AppTheme 的团队主题 / 强调色 / 本机明暗，语义状态色取 AppColors().semantic；
 *   只有强调色上的文字改取黑白中对比度较高者。像素场景 Canvas 配色固定，不在这里（画布固定色常量在 ui/theme）。
 * - 皮肤：0 圆角、1dp 像素边框、无阴影；字重一律常规（像素字体不做合成粗体）。
 */

/** 像素字体：Fusion Pixel 12px 子集（res/font/pixel_fusion.ttf）。 */
val PixelFontFamily = FontFamily(Font(R.font.pixel_fusion))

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

/** 像素界面里链接的底色：像素主题提供语义链接容器色；经典界面为 null，链接不带底色。 */
val LocalPixelLinkBackground = staticCompositionLocalOf<Color?> { null }

/** 强调色上的文字：纯黑与纯白中取 WCAG 对比度较高者（与 Electron 像素版同口径），任意强调色都不低于 4.5:1。 */
internal fun pixelAccentInk(color: Color): Color {
    val l = color.luminance()
    return if ((l + 0.05f) * (l + 0.05f) > 1.05f * 0.05f) Color.Black else Color.White
}

/**
 * 像素界面主题：继承外层团队主题配色，只换强调色上的文字、0 圆角与像素字号；只在像素界面入口调用。
 * 像素子树的弱化文字取 0.7 透明度（与 Electron 像素版一致），链接带语义链接容器底色。
 */
@Composable
fun PixelHudTheme(content: @Composable () -> Unit) {
    val density = LocalDensity.current
    val inherited = MaterialTheme.colorScheme
    val scheme = remember(inherited) {
        inherited.copy(
            onPrimary = pixelAccentInk(inherited.primary),
            onSecondary = pixelAccentInk(inherited.secondary),
            onTertiary = pixelAccentInk(inherited.tertiary)
        )
    }
    val base = AppColors()
    val extended = remember(scheme, base.dark) {
        ExtendedColors(dark = base.dark, fallback = scheme.primary, onSurface = scheme.onSurface, inkMutedAlpha = 0.7f)
    }
    CompositionLocalProvider(
        LocalExtendedColors provides extended,
        LocalPixelLinkBackground provides extended.semantic.linkContainer
    ) {
        MaterialTheme(
            colorScheme = scheme,
            shapes = PixelHudShapes,
            typography = PixelTypography(density = density.density, fontScale = density.fontScale),
            content = content
        )
    }
}

/** 像素面板皮肤：主题面板底色 + 1dp 像素边框，矩形无阴影。 */
@Composable
fun Modifier.pixelPanel(borderWidth: Dp = 1.dp): Modifier = this
    .background(MaterialTheme.colorScheme.surfaceVariant, RectangleShape)
    .border(borderWidth, MaterialTheme.colorScheme.outline, RectangleShape)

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
