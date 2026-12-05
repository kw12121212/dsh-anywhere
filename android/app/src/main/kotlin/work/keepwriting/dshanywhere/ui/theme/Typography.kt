package work.keepwriting.dshanywhere.ui.theme

import androidx.compose.material3.Typography
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.sp

/**
 * 中文友好 Typography：在 Material 3 阶梯上把过紧的行高放宽到 ≈1.4–1.5（汉字无升降水位，1.1–1.25
 * 的西文行高会贴行），display/headline/title/body 的字距归零（拉丁字距加在汉字间只是噪点）；
 * label 两档维持默认行高——徽标与芯片是高度敏感的单行场景。字号本身不动，避免布局位移。
 */
val AppTypography = Typography(
    displayLarge = TextStyle(fontSize = 57.sp, lineHeight = 80.sp, letterSpacing = 0.sp),
    displayMedium = TextStyle(fontSize = 45.sp, lineHeight = 64.sp, letterSpacing = 0.sp),
    displaySmall = TextStyle(fontSize = 36.sp, lineHeight = 52.sp, letterSpacing = 0.sp),
    headlineLarge = TextStyle(fontSize = 32.sp, lineHeight = 46.sp, letterSpacing = 0.sp),
    headlineMedium = TextStyle(fontSize = 28.sp, lineHeight = 40.sp, letterSpacing = 0.sp),
    headlineSmall = TextStyle(fontSize = 24.sp, lineHeight = 34.sp, letterSpacing = 0.sp),
    titleLarge = TextStyle(fontSize = 22.sp, lineHeight = 32.sp, letterSpacing = 0.sp),
    titleMedium = TextStyle(fontSize = 16.sp, lineHeight = 24.sp, letterSpacing = 0.sp),
    titleSmall = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, letterSpacing = 0.sp),
    bodyLarge = TextStyle(fontSize = 16.sp, lineHeight = 24.sp, letterSpacing = 0.sp),
    bodyMedium = TextStyle(fontSize = 14.sp, lineHeight = 21.sp, letterSpacing = 0.sp),
    bodySmall = TextStyle(fontSize = 12.sp, lineHeight = 18.sp, letterSpacing = 0.sp),
)
