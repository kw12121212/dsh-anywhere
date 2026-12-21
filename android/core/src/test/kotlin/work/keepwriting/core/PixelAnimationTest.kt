package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/**
 * 动画时钟纯逻辑（数值照 Electron animation-clock.test.ts）与七态映射：
 * 帧序号取模与静态首帧、走动一格的整数像素偏移边界、减少动态效果取静态帧。
 */
class PixelAnimationTest {
    @Test
    fun beatIsOneHundredFiftyMilliseconds() {
        assertEquals(150, PIXEL_BEAT_MS)
    }

    @Test
    fun frameIndexCyclesByFrameCount() {
        // 2 帧的动作 0、1、0、1，4 帧的动作 0、1、2、3、0
        assertEquals(listOf(0, 1, 0, 1, 0), (0..4).map { PixelAnimation.frameIndexFor(it, 2) })
        assertEquals(listOf(0, 1, 2, 3, 0, 1), (0..5).map { PixelAnimation.frameIndexFor(it, 4) })
    }

    @Test
    fun staticFramesAndSingleOrEmptySetsStayOnFirstFrame() {
        for (t in listOf(0, 1, 2, 3, 7, 100)) {
            assertEquals(0, PixelAnimation.frameIndexFor(t, 2, staticFrames = true))
            assertEquals(0, PixelAnimation.frameIndexFor(t, 4, staticFrames = true))
        }
        assertEquals(0, PixelAnimation.frameIndexFor(9, 1))
        assertEquals(0, PixelAnimation.frameIndexFor(9, 0))
        assertEquals(0, PixelAnimation.frameIndexFor(9, -2))
        assertEquals(1, PixelAnimation.frameIndexFor(-3, 2))
    }

    @Test
    fun stepOffsetGoesFromPreviousCellToCurrentCellInWholePixels() {
        val from = PixelGridPoint(3, 2)
        val to = PixelGridPoint(4, 2)
        fun step(a: PixelGridPoint, b: PixelGridPoint, progress: Float, cellPx: Int = 16) =
            PixelAnimation.stepOffset("f1", a, "f1", b, progress, cellPx)
        assertEquals(PixelOffset(-16, 0), step(from, to, 0f))
        assertEquals(PixelOffset(0, 0), step(from, to, 1f))
        assertEquals(PixelOffset(-8, 0), step(from, to, 0.5f))
        assertEquals(PixelOffset(-12, 0), step(from, to, 0.25f))
        // 纵向走动与斜向（两轴）也成立；位移取整
        assertEquals(PixelOffset(0, -16), step(PixelGridPoint(3, 2), PixelGridPoint(3, 4), 0.5f))
        assertEquals(PixelOffset(0, -32), step(PixelGridPoint(3, 2), PixelGridPoint(3, 4), 0f))
        // 斜向（两轴）：-1 格 × 0.5 × 15 = -7.5，JS 的 Math.round 向正无穷半入得 -7
        assertEquals(PixelOffset(-7, -7), step(PixelGridPoint(3, 2), PixelGridPoint(4, 3), 0.5f, 15))
        // 超出 0 到 1 的进度被钳住
        assertEquals(PixelOffset(0, 0), step(from, to, 2f))
        assertEquals(PixelOffset(-16, 0), step(from, to, -1f))
    }

    @Test
    fun stepOffsetIsZeroAcrossFloorsForNullInputOrNonPositiveCell() {
        val from = PixelGridPoint(3, 2)
        val to = PixelGridPoint(4, 2)
        val zero = PixelOffset.ZERO
        assertEquals(zero, PixelAnimation.stepOffset("f1", from, "f2", to, 0.5f, 16))
        assertEquals(zero, PixelAnimation.stepOffset(null, null, "f1", to, 0.5f, 16))
        assertEquals(zero, PixelAnimation.stepOffset("f1", null, "f1", to, 0.5f, 16))
        assertEquals(zero, PixelAnimation.stepOffset("f1", from, null, null, 0.5f, 16))
        assertEquals(zero, PixelAnimation.stepOffset("f1", from, "f1", null, 0.5f, 16))
        assertEquals(zero, PixelAnimation.stepOffset("f1", from, "f1", to, 0.5f, 0))
        assertEquals(zero, PixelAnimation.stepOffset("f1", from, "f1", to, 0.5f, -16))
    }

    @Test
    fun staticFramesFollowsReducedMotion() {
        assertEquals(true, PixelAnimation.staticFramesFor(reducedMotion = true))
        assertEquals(false, PixelAnimation.staticFramesFor(reducedMotion = false))
    }

    @Test
    fun statusEvaluationFollowsTheSceneSpecPriority() {
        // 【适配理由：旧 PixelStatusMapper 的固定优先级（done 高于 waiting）与 scene-spec 的 states-priority 不符，映射器已移除，
        //   状态判定改由 StatusContext 按规格评估；七态图标键互不相同、按优先级取第一个成立的意图不变】
        val spec = PixelSceneTestkit.loadSceneSpec()
        assertEquals(listOf("error", "offline", "paused", "waiting", "working", "done", "idle"), spec.list("states", "states-priority", "priority"))
        assertEquals(BOT_STATUSES, spec.list("states", "states-priority", "priority"))
        // 七态各有一套互不相同的图标键，状态到动作的映射登记在帧清单 stateAnims
        val atlas = PixelSceneTestkit.loadAtlas()
        assertEquals(7, BOT_STATUSES.map { statusIcon(atlas, it)?.image }.toSet().size)
        for (status in BOT_STATUSES) {
            assertEquals("icon.$status", statusIcon(atlas, status)?.image)
            assertTrue(framesOfAnim(atlas, animForStatus(atlas, status) ?: error("缺 $status 的动作")).isNotEmpty(), status)
        }
    }
}
