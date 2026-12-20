package work.keepwriting.core

import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/**
 * 镜头（直接移植 Electron camera.ts 的纯逻辑）：取景目标矩形（世界源像素）、整数倍缩放的适配与居中、
 * 平移与缩放的钳制、过渡的目标矩形插值，以及相机帧到绘制视口的换算。
 * 定时器、绘制与手势都留在 app 渲染层，镜头只认矩形；倍数的最小值与步进是整数（整数倍要求由调用方满足）。
 */

/** 一格的边长（源像素）。 */
const val PIXEL_CAMERA_CELL_PX = 16

/**
 * 房间取景向上多留的源像素：RoomBox.y 是不可走的顶外墙，最高可站格是访客位（interior.y = room.y + 1），
 * 它的小人顶在 room.y*16 − 16，状态图标再向上 16，所以留 32 恰好覆盖状态图标与小人的高度。
 */
const val PIXEL_CAMERA_ROOM_HEADROOM = 32

/** 缩放上界：适配倍数与用户缩放都不超过它。 */
const val PIXEL_CAMERA_MAX_SCALE = 16

/** 取景目标矩形，世界源像素坐标（过渡插值时可以是小数）。 */
data class PixelFramingRect(val x: Double, val y: Double, val width: Double, val height: Double)

/**
 * 相机帧：x、y 是视口左上角的世界源像素坐标（内容小于视口而居中时为负的居中值，可以是小数）；
 * scale 是源像素到画布物理像素的整数倍。
 */
data class PixelCameraFrame(val x: Double, val y: Double, val scale: Double)

/** 相机帧换算成的绘制视口：scrollX、scrollY 为负表示内容由居中向右、向下偏移。 */
data class PixelViewport(
    val width: Int,
    val height: Int,
    val scale: Double,
    val scrollX: Int,
    val scrollY: Int
)

object PixelCamera {
    /** 取整语义照 JS 的 Math.round（floor(x + 0.5)，负数的一半向正无穷入；kotlin.math.round 是四舍五入远离零，不能用）。 */
    private fun jsRound(value: Double): Double = java.lang.Math.round(value).toDouble()

    private fun finitePositive(vararg values: Double): Boolean = values.all { it.isFinite() && it > 0 }

    /** 整层取景目标（一格 16 源像素，左上角在原点）。 */
    fun floorFraming(layout: PixelFloorLayout): PixelFramingRect = PixelFramingRect(
        x = 0.0,
        y = 0.0,
        width = layout.width * PIXEL_CAMERA_CELL_PX.toDouble(),
        height = layout.height * PIXEL_CAMERA_CELL_PX.toDouble()
    )

    /** 房间取景目标：房间包围盒换算源像素，并向上多留 32 源像素；top 不钳到 0（首行房间 y=0 时 top 为负）。 */
    fun roomFraming(room: PixelRoomBox): PixelFramingRect {
        val top = room.y * PIXEL_CAMERA_CELL_PX - PIXEL_CAMERA_ROOM_HEADROOM
        val bottom = (room.y + room.height) * PIXEL_CAMERA_CELL_PX
        return PixelFramingRect(
            x = (room.x * PIXEL_CAMERA_CELL_PX).toDouble(),
            y = top.toDouble(),
            width = (room.width * PIXEL_CAMERA_CELL_PX).toDouble(),
            height = (bottom - top).toDouble()
        )
    }

    /**
     * 右侧浮动列让出的宽度（与 Electron PixelShell 的 dialogInsetCss 同一公式，单位由调用方统一：CSS 像素或物理像素）：
     * 对话框展开（或收起后审批浮层仍停在列顶）时取「列宽 + 间距」，并给房间留出最小可视宽；
     * 舞台比最小可视宽还窄、或列宽与间距不是正数时不让位（返回 0）。列宽量不到时由调用方传回退值。
     */
    fun dialogInsetPx(stageWidthPx: Int, dialogWidthPx: Int, gapPx: Int, minRoomViewPx: Int): Int =
        max(0, stageWidthPx - max(minRoomViewPx, stageWidthPx - dialogWidthPx - gapPx))

    /**
     * 取景的可用宽度：视口宽度减去右侧 inset（对话框展开时让出的宽度，至少 1）；inset 不是正数时就是视口宽度。
     */
    fun availableWidth(viewW: Int, insetRight: Int = 0): Int {
        if (insetRight <= 0) return viewW
        return max(1, viewW - insetRight)
    }

    /** 把矩形适配进视口的整数倍：受限于较紧的一轴，最小 1，封顶 MAX_SCALE；任一边不是有限正数时回 1。 */
    fun fitScale(rect: PixelFramingRect, viewW: Int, viewH: Int, insetRight: Int = 0): Double {
        val availW = availableWidth(viewW, insetRight)
        if (!finitePositive(rect.width, rect.height, availW.toDouble(), viewH.toDouble())) return 1.0
        val fit = min(floor(availW / rect.width), floor(viewH / rect.height))
        return min(PIXEL_CAMERA_MAX_SCALE.toDouble(), max(1.0, fit))
    }

    /**
     * 把矩形按适配倍数居中：x、y 是视口左上角的世界坐标，内容小于视口时为负的居中值；
     * 水平方向在左侧可用区（视口减右侧 inset）内居中。
     */
    fun fitFrame(rect: PixelFramingRect, viewW: Int, viewH: Int, insetRight: Int = 0): PixelCameraFrame {
        val scale = fitScale(rect, viewW, viewH, insetRight)
        return PixelCameraFrame(
            x = rect.x - (availableWidth(viewW, insetRight) / scale - rect.width) / 2,
            y = rect.y - (viewH / scale - rect.height) / 2,
            scale = scale
        )
    }

    /** 单轴钳制：内容在该轴不大于视口时居中，否则把视口左上角钳在 [start, start + size − 视口尺寸]。 */
    private fun clampAxis(value: Double, start: Double, size: Double, viewSize: Double): Double {
        if (!(size > viewSize)) return start + (size - viewSize) / 2
        val limit = start + size - viewSize
        return min(limit, max(start, value))
    }

    /**
     * 把相机帧钳成合法取景：倍数取整并钳在 [minScale, MAX_SCALE]；可视世界尺寸 = 视口物理尺寸 / 倍数；
     * 目标边界在某轴上不大于可视尺寸时该轴居中（水平方向在左侧可用区内），否则视口左上角钳在边界内。
     */
    fun clampFrame(
        frame: PixelCameraFrame,
        bounds: PixelFramingRect,
        viewW: Int,
        viewH: Int,
        minScale: Int,
        insetRight: Int = 0
    ): PixelCameraFrame {
        val scale = min(
            PIXEL_CAMERA_MAX_SCALE.toDouble(),
            max(minScale.toDouble(), jsRound(frame.scale))
        )
        return PixelCameraFrame(
            x = clampAxis(frame.x, bounds.x, bounds.width, availableWidth(viewW, insetRight) / scale),
            y = clampAxis(frame.y, bounds.y, bounds.height, viewH / scale),
            scale = scale
        )
    }

    /**
     * 按整数步缩放：新倍数 = 当前倍数取整后加 step，钳在 [minScale, MAX_SCALE]；
     * 锚点（视口物理像素，缺省视口中心）下的世界点保持不动。倍数没有变化（已被上下限挡住）时只返回钳制后的原帧。
     */
    fun zoomBy(
        frame: PixelCameraFrame,
        bounds: PixelFramingRect,
        viewW: Int,
        viewH: Int,
        minScale: Int,
        step: Int,
        anchorX: Double? = null,
        anchorY: Double? = null,
        insetRight: Int = 0
    ): PixelCameraFrame {
        val next = min(
            PIXEL_CAMERA_MAX_SCALE.toDouble(),
            max(minScale.toDouble(), jsRound(frame.scale) + step)
        )
        if (next == frame.scale) return clampFrame(frame, bounds, viewW, viewH, minScale, insetRight)
        val ax = anchorX ?: viewW / 2.0
        val ay = anchorY ?: viewH / 2.0
        val worldX = frame.x + ax / frame.scale
        val worldY = frame.y + ay / frame.scale
        return clampFrame(
            PixelCameraFrame(x = worldX - ax / next, y = worldY - ay / next, scale = next),
            bounds,
            viewW,
            viewH,
            minScale,
            insetRight
        )
    }

    /** 平移：dxPx、dyPx 是让画面内容在屏幕上向右、向下移动的物理像素量（相机反向移动），再钳在边界内。 */
    fun panBy(
        frame: PixelCameraFrame,
        bounds: PixelFramingRect,
        viewW: Int,
        viewH: Int,
        minScale: Int,
        dxPx: Double,
        dyPx: Double,
        insetRight: Int = 0
    ): PixelCameraFrame = clampFrame(
        PixelCameraFrame(x = frame.x - dxPx / frame.scale, y = frame.y - dyPx / frame.scale, scale = frame.scale),
        bounds,
        viewW,
        viewH,
        minScale,
        insetRight
    )

    /** 相机帧换算成绘制视口：scrollX、scrollY 为负表示内容由居中向右、向下偏移，物理宽高原样透传。 */
    fun frameViewport(frame: PixelCameraFrame, viewW: Int, viewH: Int): PixelViewport = PixelViewport(
        width = viewW,
        height = viewH,
        scale = frame.scale,
        scrollX = jsRound(frame.x * frame.scale).toInt(),
        scrollY = jsRound(frame.y * frame.scale).toInt()
    )

    /** 目标矩形的线性插值：progress 先钳到 [0, 1]，四个字段各自插值。 */
    fun interpolateFraming(from: PixelFramingRect, to: PixelFramingRect, progress: Double): PixelFramingRect {
        val t = min(1.0, max(0.0, progress))
        fun mix(a: Double, b: Double): Double = a + (b - a) * t
        return PixelFramingRect(
            x = mix(from.x, to.x),
            y = mix(from.y, to.y),
            width = mix(from.width, to.width),
            height = mix(from.height, to.height)
        )
    }

    /** 过渡中的一帧：把插值矩形按整数倍适配并居中。首帧与末帧分别等于两个目标各自的取景。 */
    fun transitionFrame(
        from: PixelFramingRect,
        to: PixelFramingRect,
        progress: Double,
        viewW: Int,
        viewH: Int,
        insetRight: Int = 0
    ): PixelCameraFrame = fitFrame(interpolateFraming(from, to, progress), viewW, viewH, insetRight)
}
