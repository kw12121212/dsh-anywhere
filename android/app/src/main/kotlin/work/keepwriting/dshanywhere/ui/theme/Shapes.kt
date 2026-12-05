package work.keepwriting.dshanywhere.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Shapes
import androidx.compose.ui.unit.dp
import work.keepwriting.core.DesignTokens

/** 圆角阶梯取共享令牌 DesignTokens.RADIUS（sm 4 / md 8 / lg 12 / xl 16；胶囊仍用 CircleShape）。 */
val AppShapes = Shapes(
    extraSmall = RoundedCornerShape(DesignTokens.RADIUS.sm.dp),
    small = RoundedCornerShape(DesignTokens.RADIUS.md.dp),
    medium = RoundedCornerShape(DesignTokens.RADIUS.lg.dp),
    large = RoundedCornerShape(DesignTokens.RADIUS.xl.dp),
    extraLarge = RoundedCornerShape(DesignTokens.RADIUS.xl.dp),
)
