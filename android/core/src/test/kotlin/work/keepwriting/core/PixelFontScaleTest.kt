package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** 像素字体字号换算：各像素密度与系统字体缩放下的 sp、设备像素恒为 12 的整数倍、非法参数按 1。 */
class PixelFontScaleTest {
    @Test
    fun bodyTextStaysTwelveDevicePixelsTimesTheRoundedDensity() {
        // N = max(1, round(density))：1 → 12 设备像素；1.25 → 12；1.5 → 24；2 → 24；2.625 → 36
        assertEquals(12f, PixelFontScale.fontSp(1, 1f, 1f), 1e-6f)
        assertEquals(9.6f, PixelFontScale.fontSp(1, 1.25f, 1f), 1e-6f)
        assertEquals(16f, PixelFontScale.fontSp(1, 1.5f, 1f), 1e-6f)
        assertEquals(12f, PixelFontScale.fontSp(1, 2f, 1f), 1e-6f)
        assertEquals(36f / 2.625f, PixelFontScale.fontSp(1, 2.625f, 1f), 1e-6f)
        assertEquals(12.8f, PixelFontScale.fontSp(1, 3.75f, 1f), 1e-6f) // N = 4 → 48 设备像素
    }

    @Test
    fun systemFontScaleIsDividedOutSoDevicePixelsDoNotChange() {
        assertEquals(12f / 1.3f, PixelFontScale.fontSp(1, 1f, 1.3f), 1e-6f)
        assertEquals(24f / (2f * 1.3f), PixelFontScale.fontSp(1, 2f, 1.3f), 1e-6f)
        assertEquals(24f / (2f * 0.85f), PixelFontScale.fontSp(1, 2f, 0.85f), 1e-6f)
        for (density in listOf(1f, 1.25f, 1.5f, 2f, 2.625f)) {
            for (fontScale in listOf(1f, 1.3f)) {
                for (level in listOf(1, 2, 3)) {
                    val sp = PixelFontScale.fontSp(level, density, fontScale)
                    val devicePx = sp.toDouble() * density * fontScale
                    assertEquals(12.0 * java.lang.Math.round(density) * level, devicePx, 1e-3, "density=$density fontScale=$fontScale level=$level")
                }
            }
        }
    }

    @Test
    fun titleLevelDoublesTheSize() {
        assertEquals(24f, PixelFontScale.fontSp(PixelFontScale.LEVEL_TITLE, 2f, 1f), 1e-6f)
        assertEquals(24f / 1.25f, PixelFontScale.fontSp(PixelFontScale.LEVEL_TITLE, 1.25f, 1f), 1e-6f)
        assertEquals(
            2 * PixelFontScale.fontSp(PixelFontScale.LEVEL_BODY, 2.625f, 1.3f),
            PixelFontScale.fontSp(PixelFontScale.LEVEL_TITLE, 2.625f, 1.3f),
            1e-6f
        )
        assertTrue(PixelFontScale.fontSp(PixelFontScale.LEVEL_BODY, 2f, 1f) > PixelFontScale.fontSp(PixelFontScale.LEVEL_BODY, 2f, 2f))
    }

    @Test
    fun nonFiniteOrNonPositiveDensityAndFontScaleFallBackToOne() {
        val reference = PixelFontScale.fontSp(2, 1f, 1f)
        for (bad in listOf(0f, -1f, Float.NaN, Float.NEGATIVE_INFINITY)) {
            assertEquals(reference, PixelFontScale.fontSp(2, bad, 1f), 1e-6f, "density=$bad")
            assertEquals(reference, PixelFontScale.fontSp(2, 1f, bad), 1e-6f, "fontScale=$bad")
        }
        assertEquals(reference, PixelFontScale.fontSp(2, 0f, 0f), 1e-6f)
        assertEquals(12, PixelFontScale.BASE_PX)
        assertEquals(1, PixelFontScale.LEVEL_BODY)
        assertEquals(2, PixelFontScale.LEVEL_TITLE)
    }
}
