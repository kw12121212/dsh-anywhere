package work.keepwriting.dshanywhere

import android.graphics.Bitmap
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import work.keepwriting.core.PixelAtlasBin
import work.keepwriting.core.PixelFrameRect
import kotlin.math.max

/**
 * 像素图集位图构建与无插值渲染器：
 * - 由 frames.json 调色板与 atlas.bin 调色板索引字节构建 ImageBitmap（不解码 PNG）
 * - Canvas 绘制强制 FilterQuality.None 与整数倍缩放，保证像素锐利无模糊
 */
object PixelBitmapRenderer {
    fun buildAtlasBitmap(bundle: PixelAssetsBundle): ImageBitmap {
        val w = bundle.manifest.width
        val h = bundle.manifest.height
        val palette = bundle.manifest.paletteArgb
        val pixels = IntArray(w * h)
        for (y in 0 until h) {
            for (x in 0 until w) {
                val idx = PixelAtlasBin.pixelIndexAt(bundle.atlasBytes, w, h, x, y)
                pixels[y * w + x] = if (idx in palette.indices) palette[idx] else 0
            }
        }
        val bmp = Bitmap.createBitmap(pixels, w, h, Bitmap.Config.ARGB_8888)
        return bmp.asImageBitmap()
    }
}

fun DrawScope.drawPixelFrameCrisp(
    atlas: ImageBitmap,
    rect: PixelFrameRect,
    dstX: Int,
    dstY: Int,
    scale: Int
) {
    val s = max(1, scale)
    drawImage(
        image = atlas,
        srcOffset = IntOffset(rect.x, rect.y),
        srcSize = IntSize(rect.w, rect.h),
        dstOffset = IntOffset(dstX, dstY),
        dstSize = IntSize(rect.w * s, rect.h * s),
        filterQuality = FilterQuality.None
    )
}

/**
 * 绘制无插值缩放的图集缩略预览或地板瓦片（强制 FilterQuality.None，支持视口裁剪）。
 */
fun DrawScope.drawPixelTileBand(
    atlas: ImageBitmap,
    originX: Int,
    originY: Int,
    widthPx: Int,
    heightPx: Int,
    scale: Int,
    tint: Color
) {
    val s = max(1, scale)
    val tileW = minOf(16, atlas.width)
    val tileH = minOf(16, atlas.height)
    val stepX = tileW * s
    val stepY = tileH * s
    var y = originY
    while (y < originY + heightPx) {
        if (y + stepY >= 0 && y <= size.height) {
            var x = originX
            while (x < originX + widthPx) {
                if (x + stepX >= 0 && x <= size.width) {
                    drawImage(
                        image = atlas,
                        srcOffset = IntOffset(0, 0),
                        srcSize = IntSize(tileW, tileH),
                        dstOffset = IntOffset(x, y),
                        dstSize = IntSize(stepX, stepY),
                        filterQuality = FilterQuality.None
                    )
                }
                x += stepX
            }
        }
        y += stepY
    }
    drawRect(color = tint.copy(alpha = 0.08f))
}
