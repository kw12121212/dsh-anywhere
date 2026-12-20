package work.keepwriting.core

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * 动画时钟的纯逻辑（对齐 Electron animation-clock.ts 的取帧与格间偏移）：定时器、生命周期与重绘都在 app 渲染层，
 * 这里只给节拍间隔、按帧数取模的帧序号与走动一格的整数像素偏移。
 */

/** 节拍间隔（毫秒）：常驻低频时钟每 150 毫秒一拍，走动仍是 150 毫秒一格。 */
const val PIXEL_BEAT_MS = 150

/** 整数像素偏移。 */
data class PixelOffset(val x: Int, val y: Int) {
    companion object {
        val ZERO = PixelOffset(0, 0)
    }
}

object PixelAnimation {
    /** 按帧数取模得到帧序号；staticFrames（减少动态效果）时恒为首帧，单帧动作自然恒定。 */
    fun frameIndexFor(animTick: Int, frameCount: Int, staticFrames: Boolean = false): Int {
        if (staticFrames) return 0
        if (frameCount <= 0) return 0
        return (abs(animTick.toLong()) % frameCount).toInt()
    }

    /**
     * 上一格到当前格的整数像素偏移（加在当前格的落点上）：progress 为 0 时落在上一格，为 1 时对齐当前格；
     * 两格楼层不同、任一为空或格宽非正时偏移为 0（首帧与跨层切换不插值）。
     * 取整语义照 JS 的 Math.round（floor(x + 0.5)），避免亚像素模糊。
     */
    fun stepOffset(
        fromFloor: String?,
        from: PixelGridPoint?,
        toFloor: String?,
        to: PixelGridPoint?,
        progress: Float,
        cellPx: Int
    ): PixelOffset {
        if (fromFloor == null || from == null || toFloor == null || to == null) return PixelOffset.ZERO
        if (fromFloor != toFloor) return PixelOffset.ZERO
        if (cellPx <= 0) return PixelOffset.ZERO
        val p = min(1.0, max(0.0, progress.toDouble()))
        if (p >= 1.0) return PixelOffset.ZERO
        val remain = 1.0 - p
        return PixelOffset(
            x = java.lang.Math.round((from.x - to.x) * remain * cellPx).toInt(),
            y = java.lang.Math.round((from.y - to.y) * remain * cellPx).toInt()
        )
    }

    /** 减少动态效果（系统动画时长为 0）时取静态首帧。 */
    fun staticFramesFor(reducedMotion: Boolean): Boolean = reducedMotion
}
