package work.keepwriting.core

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/**
 * 镜头的纯逻辑测试（数值照 Electron camera.test.ts 的已知值锁定）：楼层与房间的取景矩形、整数倍适配与封顶、居中、
 * 平移与缩放的钳制、缩放锚点守恒、视口换算的负 scroll、过渡插值的首末与中间、对话框让位的右侧 inset。
 */
class PixelCameraTest {
    /** 20×12 格的楼层（源像素 320×192）。 */
    private val floor = PixelFramingRect(0.0, 0.0, 320.0, 192.0)

    /** RoomBox (2, 1, 5, 5) 的房间取景：向上留 32 源像素。 */
    private val room = PixelFramingRect(32.0, -16.0, 80.0, 112.0)

    /** 远大于视口的边界：钳制不会触发，用来单独验证缩放锚点与平移方向。 */
    private val wide = PixelFramingRect(-1000.0, -1000.0, 4000.0, 4000.0)

    private fun roomBox(x: Int, y: Int, width: Int, height: Int): PixelRoomBox = PixelRoomBox(
        roomId = "probe",
        x = x,
        y = y,
        width = width,
        height = height,
        interior = PixelRect(x + 1, y + 1, width - 2, height - 2),
        door = PixelGridPoint(x, y + height - 1),
        seats = emptyList()
    )

    private fun floorLayout(width: Int, height: Int): PixelFloorLayout = PixelFloorLayout(
        rules = PixelLayoutRules(),
        floorId = "probe",
        width = width,
        height = height,
        rooms = emptyList(),
        corridorColumns = emptyList(),
        corridorRows = emptyList(),
        openArea = PixelRect(0, 0, 0, 0),
        openSeatCount = 0,
        cells = ByteArray(width * height)
    )

    @Test
    fun framingRectsUseSixteenSourcePixelsPerCell() {
        assertEquals(floor, PixelCamera.floorFraming(floorLayout(20, 12)))
        assertEquals(PixelFramingRect(0.0, 0.0, 16.0, 16.0), PixelCamera.floorFraming(floorLayout(1, 1)))
        // 房间包围盒换算源像素并向上多留 32 源像素
        assertEquals(room, PixelCamera.roomFraming(roomBox(2, 1, 5, 5)))
        // 首行房间 y=0 时 top 为 −32，不归零
        assertEquals(PixelFramingRect(0.0, -32.0, 64.0, 96.0), PixelCamera.roomFraming(roomBox(0, 0, 4, 4)))
    }

    @Test
    fun fitScaleIsFlooredCappedAndFallsBackToOne() {
        // 受限于较紧的一轴并向下取整，视口放不下时最小为 1
        assertEquals(3.0, PixelCamera.fitScale(floor, 1280, 720), 0.0) // floor(1280/320)=4、floor(720/192)=3
        assertEquals(1.0, PixelCamera.fitScale(floor, 100, 100), 0.0)
        assertEquals(1.0, PixelCamera.fitScale(PixelFramingRect(0.0, 0.0, 0.0, 10.0), 1280, 720), 0.0)
        assertEquals(1.0, PixelCamera.fitScale(floor, 1280, -720), 0.0)
        assertEquals(1.0, PixelCamera.fitScale(floor, 1280, 0), 0.0)
        assertEquals(1.0, PixelCamera.fitScale(PixelFramingRect(0.0, 0.0, Double.NaN, 10.0), 1280, 720), 0.0)
    }

    @Test
    fun fitScaleCapsAtMaxScaleSixteen() {
        assertEquals(16, PIXEL_CAMERA_MAX_SCALE)
        assertEquals(16.0, PixelCamera.fitScale(PixelFramingRect(0.0, 0.0, 16.0, 16.0), 2560, 1440), 0.0) // 未封顶是 90
        assertEquals(16.0, PixelCamera.fitScale(room, 5120, 2880), 0.0) // 未封顶是 25
        assertEquals(12.0, PixelCamera.fitScale(room, 2560, 1440), 0.0) // 未到上限时照常取整
    }

    @Test
    fun fitFrameCentersTheRectWithEqualMargins() {
        val frame = PixelCamera.fitFrame(floor, 1280, 720)
        assertEquals(3.0, frame.scale, 0.0)
        assertEquals(-160.0 / 3, frame.x, 1e-9)
        assertEquals(-24.0, frame.y, 1e-9)
        // 左边距 = −x·scale，右边距 = 视口宽 − 内容宽 − 左边距
        val left = -frame.x * frame.scale
        assertEquals(1280 - 320 * 3 - left, left, 1e-9)
        val top = -frame.y * frame.scale
        assertEquals(720 - 192 * 3 - top, top, 1e-9)
    }

    @Test
    fun clampFrameRoundsScaleAndKeepsItWithinMinAndMax() {
        assertEquals(3.0, PixelCamera.clampFrame(PixelCameraFrame(0.0, 0.0, 2.6), floor, 1280, 720, 3).scale, 0.0)
        assertEquals(1.0, PixelCamera.clampFrame(PixelCameraFrame(0.0, 0.0, 0.2), floor, 1280, 720, 1).scale, 0.0)
        assertEquals(16.0, PixelCamera.clampFrame(PixelCameraFrame(0.0, 0.0, 99.0), floor, 1280, 720, 1).scale, 0.0)
    }

    @Test
    fun clampFrameKeepsViewportOriginInsideBoundsWhenContentIsLarger() {
        // 1280×720 视口、1 倍：x ∈ [100, 420]，y ∈ [50, 330]
        val bounds = PixelFramingRect(100.0, 50.0, 1600.0, 1000.0)
        assertEquals(PixelCameraFrame(100.0, 330.0, 1.0), PixelCamera.clampFrame(PixelCameraFrame(-500.0, 5000.0, 1.0), bounds, 1280, 720, 1))
        assertEquals(PixelCameraFrame(420.0, 50.0, 1.0), PixelCamera.clampFrame(PixelCameraFrame(9000.0, -5000.0, 1.0), bounds, 1280, 720, 1))
        assertEquals(PixelCameraFrame(250.0, 200.0, 1.0), PixelCamera.clampFrame(PixelCameraFrame(250.0, 200.0, 1.0), bounds, 1280, 720, 1))
    }

    @Test
    fun clampFrameCentersAxesThatFitAndIgnoresTheirOffset() {
        // x 轴可平移，y 轴放得下
        val wideX = PixelFramingRect(0.0, 0.0, 1600.0, 640.0)
        val frame = PixelCamera.clampFrame(PixelCameraFrame(0.0, 777.0, 1.0), wideX, 1280, 720, 1)
        assertEquals(0.0, frame.x, 0.0)
        assertEquals(-40.0, frame.y, 0.0)
        val centered = PixelCamera.clampFrame(PixelCameraFrame(777.0, -777.0, 3.0), floor, 1280, 720, 3)
        assertEquals(-160.0 / 3, centered.x, 1e-9)
        assertEquals(-24.0, centered.y, 1e-9)
    }

    @Test
    fun zoomByStepsByIntegersAndStopsAtTheLowerBound() {
        val start = PixelCamera.fitFrame(floor, 1280, 720)
        assertEquals(4.0, PixelCamera.zoomBy(start, floor, 1280, 720, 3, 1).scale, 0.0)
        assertEquals(6.0, PixelCamera.zoomBy(start, floor, 1280, 720, 3, 3).scale, 0.0)
        val down = PixelCamera.zoomBy(start, floor, 1280, 720, 3, -1)
        assertEquals(3.0, down.scale, 0.0)
        assertEquals(start.x, down.x, 1e-9)
        assertEquals(start.y, down.y, 1e-9)
    }

    @Test
    fun zoomByKeepsTheWorldPointUnderTheAnchor() {
        val frame = PixelCameraFrame(10.0, 20.0, 3.0)
        val out = PixelCamera.zoomBy(frame, wide, 1280, 720, 1, 1, 300.0, 180.0)
        assertEquals(PixelCameraFrame(35.0, 35.0, 4.0), out)
        assertEquals(frame.x + 300 / frame.scale, out.x + 300 / out.scale, 1e-9)
        assertEquals(frame.y + 180 / frame.scale, out.y + 180 / out.scale, 1e-9)
    }

    @Test
    fun zoomByDefaultsToViewportCenterAndClampsBetweenMinAndMax() {
        val centered = PixelCamera.zoomBy(PixelCameraFrame(-160.0, -120.0, 1.0), wide, 1280, 720, 1, 1)
        assertEquals(-160 + 640.0, centered.x + 640 / centered.scale, 1e-9)
        assertEquals(-120 + 360.0, centered.y + 360 / centered.scale, 1e-9)
        assertEquals(PixelCameraFrame(0.0, 0.0, 16.0), PixelCamera.zoomBy(PixelCameraFrame(0.0, 0.0, 16.0), wide, 1280, 720, 1, 1))
        assertEquals(PixelCameraFrame(0.0, 0.0, 3.0), PixelCamera.zoomBy(PixelCameraFrame(0.0, 0.0, 3.0), wide, 1280, 720, 3, -1))
    }

    @Test
    fun panByMovesContentRightAndDownThenClamps() {
        assertEquals(
            PixelCameraFrame(80.0, 110.0, 2.0),
            PixelCamera.panBy(PixelCameraFrame(100.0, 100.0, 2.0), wide, 1280, 720, 1, 40.0, -20.0)
        )
        // 平移钳在边界内，放得下的轴保持居中
        val bounds = PixelFramingRect(0.0, 0.0, 1600.0, 640.0)
        assertEquals(
            PixelCameraFrame(0.0, -40.0, 1.0),
            PixelCamera.panBy(PixelCameraFrame(10.0, -40.0, 1.0), bounds, 1280, 720, 1, 500.0, 500.0)
        )
        assertEquals(
            PixelCameraFrame(320.0, -40.0, 1.0),
            PixelCamera.panBy(PixelCameraFrame(10.0, -40.0, 1.0), bounds, 1280, 720, 1, -500.0, -500.0)
        )
    }

    @Test
    fun frameViewportRoundsScrollAndPassesPhysicalSizeThrough() {
        val view = PixelCamera.frameViewport(PixelCamera.fitFrame(floor, 1280, 720), 1280, 720)
        assertEquals(PixelViewport(1280, 720, 3.0, -160, -72), view)
        assertEquals(
            PixelViewport(643, 361, 2.0, 21, -7),
            PixelCamera.frameViewport(PixelCameraFrame(10.4, -3.6, 2.0), 643, 361)
        )
    }

    @Test
    fun interpolateFramingClampsProgressAndMixesEveryField() {
        assertEquals(floor, PixelCamera.interpolateFraming(floor, room, 0.0))
        assertEquals(floor, PixelCamera.interpolateFraming(floor, room, -5.0))
        assertEquals(room, PixelCamera.interpolateFraming(floor, room, 1.0))
        assertEquals(room, PixelCamera.interpolateFraming(floor, room, 2.0))
        assertEquals(PixelFramingRect(16.0, -8.0, 200.0, 152.0), PixelCamera.interpolateFraming(floor, room, 0.5))
    }

    @Test
    fun transitionFrameEndsMatchBothTargetsAndMiddleTakesIntegerScale() {
        val first = PixelCamera.transitionFrame(floor, room, 0.0, 1280, 720)
        assertEquals(3.0, first.scale, 0.0)
        assertEquals(-160.0 / 3, first.x, 1e-9)
        assertEquals(-24.0, first.y, 1e-9)
        val last = PixelCamera.transitionFrame(floor, room, 1.0, 1280, 720)
        assertEquals(6.0, last.scale, 0.0)
        assertEquals(32 - (1280.0 / 6 - 80) / 2, last.x, 1e-9)
        assertEquals(-20.0, last.y, 1e-9)
        val middle = PixelCamera.transitionFrame(floor, room, 0.5, 1280, 720)
        assertEquals(4.0, middle.scale, 0.0) // 插值矩形 200×152：floor(1280/200)=6、floor(720/152)=4
        assertTrue(middle.scale > first.scale)
        assertTrue(middle.scale < last.scale)
    }

    @Test
    fun insetOfZeroLeavesEveryResultUnchanged() {
        val viewW = 1280
        val viewH = 720
        for (rect in listOf(floor, room, wide)) {
            assertEquals(PixelCamera.fitScale(rect, viewW, viewH), PixelCamera.fitScale(rect, viewW, viewH, 0), 0.0)
            assertEquals(PixelCamera.fitFrame(rect, viewW, viewH), PixelCamera.fitFrame(rect, viewW, viewH, 0))
            val frame = PixelCamera.fitFrame(rect, viewW, viewH)
            val fit = PixelCamera.fitScale(rect, viewW, viewH).toInt()
            assertEquals(PixelCamera.clampFrame(frame, rect, viewW, viewH, fit), PixelCamera.clampFrame(frame, rect, viewW, viewH, fit, 0))
            assertEquals(
                PixelCamera.panBy(frame, rect, viewW, viewH, fit, 30.0, -20.0),
                PixelCamera.panBy(frame, rect, viewW, viewH, fit, 30.0, -20.0, 0)
            )
            assertEquals(
                PixelCamera.zoomBy(frame, rect, viewW, viewH, fit, 1, viewW / 2.0, viewH / 2.0),
                PixelCamera.zoomBy(frame, rect, viewW, viewH, fit, 1, viewW / 2.0, viewH / 2.0, 0)
            )
            assertEquals(
                PixelCamera.transitionFrame(floor, rect, 0.5, viewW, viewH),
                PixelCamera.transitionFrame(floor, rect, 0.5, viewW, viewH, 0)
            )
        }
        assertEquals(1280, PixelCamera.availableWidth(1280, 0))
        assertEquals(1280, PixelCamera.availableWidth(1280, -4))
    }

    @Test
    fun insetShrinksAvailableWidthAndCentersInsideTheLeftArea() {
        assertEquals(912, PixelCamera.availableWidth(1280, 368))
        assertEquals(1, PixelCamera.availableWidth(100, 400))
        // 房间取景 80×112：1280 宽下受高度限制 6 倍；可用宽 272（inset 1008）时降到 3 倍
        assertEquals(6.0, PixelCamera.fitScale(room, 1280, 720), 0.0)
        assertEquals(6.0, PixelCamera.fitScale(room, 1280, 720, 368), 0.0)
        assertEquals(3.0, PixelCamera.fitScale(room, 1280, 720, 1008), 0.0)
        // 居中在左侧可用区：内容中心 = 可用区中心，右缘不超过可用宽度；竖直方向不受 inset 影响
        val inset = 368
        val avail = (1280 - inset).toDouble()
        val frame = PixelCamera.fitFrame(room, 1280, 720, inset)
        val contentW = room.width * frame.scale
        assertEquals(room.x - (avail / frame.scale - room.width) / 2, frame.x, 1e-9)
        assertEquals(PixelCamera.fitFrame(room, 1280, 720).y, frame.y, 0.0)
        val left = (room.x - frame.x) * frame.scale
        assertEquals((avail - contentW) / 2, left, 1e-9)
        assertTrue(left + contentW <= avail)
    }

    @Test
    fun dialogInsetIsColumnPlusGapButKeepsTheRoomMinimumVisible() {
        // 宽舞台：让出「列宽 + 间距」（Electron PixelShell：列宽回退 352、间距 16）
        assertEquals(368, PixelCamera.dialogInsetPx(1280, 352, 16, 240))
        assertEquals(368, PixelCamera.dialogInsetPx(800, 352, 16, 240))
        // 舞台变窄到剩给房间的宽度不足最小可视宽 240：只让到房间最小可视宽
        assertEquals(500 - 240, PixelCamera.dialogInsetPx(500, 352, 16, 240))
        assertEquals(300 - 240, PixelCamera.dialogInsetPx(300, 352, 16, 240))
        // 舞台不比最小可视宽宽：不让位
        assertEquals(0, PixelCamera.dialogInsetPx(240, 352, 16, 240))
        assertEquals(0, PixelCamera.dialogInsetPx(200, 352, 16, 240))
        // 列宽或间距不是正数：不让位，也不出负数
        assertEquals(0, PixelCamera.dialogInsetPx(1280, 0, 0, 240))
        assertTrue(PixelCamera.dialogInsetPx(1280, 352, 16, 240) > 0)
    }

    @Test
    fun expandedDialogKeepsTheWholeRoomLeftOfTheColumnAndCollapseReturnsToDefault() {
        val viewW = 1080
        val viewH = 1800
        val inset = PixelCamera.dialogInsetPx(viewW, 560, 32, 480)
        assertEquals(592, inset)
        val avail = PixelCamera.availableWidth(viewW, insetRight = inset).toDouble()
        // 展开：房间整块落在左侧可用区内，右缘不伸进对话框列
        val fit = PixelCamera.fitScale(room, viewW, viewH, insetRight = inset).toInt()
        val expanded = PixelCamera.clampFrame(PixelCamera.fitFrame(room, viewW, viewH, insetRight = inset), room, viewW, viewH, fit, insetRight = inset)
        val rightEdge = (room.x + room.width - expanded.x) * expanded.scale
        assertTrue(rightEdge <= avail, "右缘 $rightEdge 超出可用宽 $avail")
        assertTrue((room.x - expanded.x) * expanded.scale >= 0.0)
        // 收起：insetRight 回到 0，取景回到整块主区域的默认取景（倍数更大、画面更满）
        val collapsed = PixelCamera.fitFrame(room, viewW, viewH, insetRight = 0)
        assertEquals(PixelCamera.fitFrame(room, viewW, viewH), collapsed)
        assertTrue(expanded.scale < collapsed.scale)
        assertEquals((viewW - room.width * collapsed.scale) / 2, (room.x - collapsed.x) * collapsed.scale, 1e-9)
        // 让位宽度在 0 与全量之间变化时（收起 / 展开的过渡），房间右缘始终不超出当时的可用宽
        for (step in 0..4) {
            val partial = inset * step / 4
            val frame = PixelCamera.transitionFrame(room, room, 0.5, viewW, viewH, insetRight = partial)
            val edge = (room.x + room.width - frame.x) * frame.scale
            assertTrue(edge <= PixelCamera.availableWidth(viewW, insetRight = partial) + 1e-9, "insetRight $partial 时右缘 $edge 超出可用宽")
            assertEquals(PixelCamera.fitFrame(room, viewW, viewH, insetRight = partial), frame)
        }
    }

    @Test
    fun insetClampsPanZoomAndTransitionEndFrame() {
        val bounds = wide
        val inset = 368
        val avail = (1280 - inset).toDouble()
        // 4 倍下可视世界宽 = 可用宽 / 4；视口左上角钳在 [边界左缘, 边界左缘 + 边界宽 − 可视世界宽]
        val clamped = PixelCamera.clampFrame(PixelCameraFrame(5000.0, 0.0, 4.0), bounds, 1280, 720, 1, inset)
        assertEquals(-1000 + 4000 - avail / 4, clamped.x, 1e-9)
        assertEquals(-1000.0, PixelCamera.clampFrame(PixelCameraFrame(-5000.0, 0.0, 4.0), bounds, 1280, 720, 1, inset).x, 0.0)
        // 不带 inset 时右缘可以到整个视口宽度
        assertEquals(-1000 + 4000 - 1280 / 4.0, PixelCamera.clampFrame(PixelCameraFrame(5000.0, 0.0, 4.0), bounds, 1280, 720, 1).x, 1e-9)
        // 平移到最右后仍停在让位区左缘
        assertEquals(-1000 + 4000 - avail / 4, PixelCamera.panBy(PixelCameraFrame(-1000.0, -1000.0, 4.0), bounds, 1280, 720, 1, -99999.0, 0.0, inset).x, 1e-9)
        // 缩放：指针下的世界点保持不动（锚点在 640,360），再按可用宽钳制
        val zoomed = PixelCamera.zoomBy(PixelCameraFrame(-1000.0, -1000.0, 4.0), bounds, 1280, 720, 1, 2, 640.0, 360.0, inset)
        assertEquals(-840 - 640.0 / 6, zoomed.x, 1e-9)
        assertEquals(-910 - 360.0 / 6, zoomed.y, 1e-9)
        // 过渡末帧等于带 inset 的取景
        assertEquals(PixelCamera.fitFrame(room, 1280, 720, inset), PixelCamera.transitionFrame(floor, room, 1.0, 1280, 720, inset))
    }
}
