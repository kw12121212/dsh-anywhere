package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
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
    fun statusMapperCoversSevenStatesWithBackwardCompatibleDefaults() {
        // 既有四参调用的结果不变
        assertEquals(PixelActorStatus.WAITING, PixelStatusMapper.map(hasPending = true, busy = false))
        assertEquals(PixelActorStatus.WORKING, PixelStatusMapper.map(hasPending = false, busy = true))
        assertEquals(PixelActorStatus.IDLE, PixelStatusMapper.map(hasPending = false, busy = false))
        assertEquals(PixelActorStatus.ERROR, PixelStatusMapper.map(hasPending = true, busy = true, error = true))
        assertEquals(PixelActorStatus.OFFLINE, PixelStatusMapper.map(hasPending = false, busy = false, offline = true))
        assertEquals(PixelActorStatus.PAUSED, PixelStatusMapper.map(hasPending = false, busy = false, paused = true))
        assertEquals(PixelActorStatus.DONE, PixelStatusMapper.map(hasPending = false, busy = false, done = true))
    }

    @Test
    fun statusMapperPriorityIsErrorOfflinePausedDoneWaitingWorkingIdle() {
        val all = PixelStatusMapper.map(hasPending = true, busy = true, offline = true, error = true, paused = true, done = true)
        assertEquals(PixelActorStatus.ERROR, all)
        assertEquals(
            PixelActorStatus.OFFLINE,
            PixelStatusMapper.map(hasPending = true, busy = true, offline = true, paused = true, done = true)
        )
        assertEquals(PixelActorStatus.PAUSED, PixelStatusMapper.map(hasPending = true, busy = true, paused = true, done = true))
        assertEquals(PixelActorStatus.DONE, PixelStatusMapper.map(hasPending = true, busy = true, done = true))
        assertEquals(PixelActorStatus.WAITING, PixelStatusMapper.map(hasPending = true, busy = true))
        assertEquals(PixelActorStatus.WORKING, PixelStatusMapper.map(hasPending = false, busy = true))
        assertEquals(PixelActorStatus.IDLE, PixelStatusMapper.map(hasPending = false, busy = false))
        // 七态各有一套图标键与动作
        assertEquals(7, PixelActorStatus.values().size)
        assertEquals(7, PixelActorStatus.values().map { it.iconKey }.toSet().size)
    }
}
