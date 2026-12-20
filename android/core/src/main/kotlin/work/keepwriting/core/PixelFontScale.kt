package work.keepwriting.core

import kotlin.math.max

/**
 * 像素字体字号换算（纯逻辑）：Fusion Pixel 12px 的字形只有在设备像素为 12 的整数倍时才清晰。
 * 把「12 × N × level 设备像素」折算成 sp：sp = 12 × N × level / (density × fontScale)，
 * 其中 N = max(1, round(density))，保证字号是 12 的整数倍个设备像素且不受系统字体缩放影响。
 */
object PixelFontScale {
    /** 像素字体的基准字形边长（设备像素）。 */
    const val BASE_PX = 12

    /** 字号档位的设备像素倍数：1 为正文，2 为标题等。 */
    const val LEVEL_BODY = 1
    const val LEVEL_TITLE = 2

    /**
     * 某档位的 sp 字号。density / fontScale 非有限或不是正数时按 1；
     * N = max(1, round(density))（四舍五入，与 JS 的 Math.round 同口径）。
     */
    fun fontSp(level: Int, density: Float, fontScale: Float): Float {
        val d = validOrOne(density)
        val f = validOrOne(fontScale)
        val n = max(1, java.lang.Math.round(d))
        return (BASE_PX * n * level / (d * f)).toFloat()
    }

    private fun validOrOne(value: Float): Float = if (value.isFinite() && value > 0f) value else 1f
}
