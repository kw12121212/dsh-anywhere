package work.keepwriting.dshanywhere

import android.graphics.Bitmap
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import work.keepwriting.core.PIXEL_CELL_CORRIDOR
import work.keepwriting.core.PIXEL_CELL_DOOR
import work.keepwriting.core.PIXEL_CELL_FLOOR
import work.keepwriting.core.PIXEL_CELL_OPEN_FLOOR
import work.keepwriting.core.PIXEL_CELL_WALL
import work.keepwriting.core.PixelAtlasBin
import work.keepwriting.core.PixelFloorLayout
import work.keepwriting.core.PixelFrameRect
import work.keepwriting.core.PixelFramesManifest
import work.keepwriting.core.PixelRoomBox
import kotlin.math.max

/**
 * 像素图集位图构建与无插值真实场景渲染器：
 * - 由 frames.json 调色板与 atlas.bin 调色板索引字节构建 ImageBitmap（不解码 PNG）
 * - Canvas 绘制强制 FilterQuality.None 与整数倍缩放
 * - 完整绘制房间外墙/地板/门/走廊/家具（桌/显示器/白板/绿植/沙发）、角色精灵与头顶状态图标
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
    val dw = rect.w * s
    val dh = rect.h * s
    if (dstX + dw < 0 || dstY + dh < 0 || dstX > size.width || dstY > size.height) return
    drawImage(
        image = atlas,
        srcOffset = IntOffset(rect.x, rect.y),
        srcSize = IntSize(rect.w, rect.h),
        dstOffset = IntOffset(dstX, dstY),
        dstSize = IntSize(dw, dh),
        filterQuality = FilterQuality.None
    )
}

/** 用 frames.json 角色零件组合绘制真实角色精灵 + 头顶状态图标（零 drawRect 色块占位）。 */
fun DrawScope.drawPixelCharacterSprite(
    atlas: ImageBitmap,
    manifest: PixelFramesManifest,
    cellX: Int,
    cellY: Int,
    originX: Int,
    originY: Int,
    scale: Int,
    statusIconKey: String,
    stepPhase: Int
) {
    val s = max(1, scale)
    val tilePx = 16 * s
    val px = originX + cellX * tilePx
    val py = originY + cellY * tilePx
    val bob = if (stepPhase % 2 == 1) -s else 0

    // 按层次叠画真实角色部件（腿 -> 躯干 -> 手臂 -> 头）
    manifest.frames["part.leg.down"]?.let { r ->
        drawPixelFrameCrisp(atlas, r, px + 5 * s, py + 6 * s + bob, s)
    }
    manifest.frames["part.torso.down"]?.let { r ->
        drawPixelFrameCrisp(atlas, r, px + 3 * s, py + 2 * s + bob, s)
    }
    manifest.frames["part.arm.down"]?.let { r ->
        drawPixelFrameCrisp(atlas, r, px + 1 * s, py + 3 * s + bob, s)
        drawPixelFrameCrisp(atlas, r, px + 11 * s, py + 3 * s + bob, s)
    }
    manifest.frames["part.head.down"]?.let { r ->
        drawPixelFrameCrisp(atlas, r, px + 1 * s, py - 8 * s + bob, s)
    }
    // 头顶状态图标（来自 frames.json statusIcons）
    manifest.frames[statusIconKey]?.let { icon ->
        drawPixelFrameCrisp(atlas, icon, px, py - 20 * s + bob, s)
    }
}

/** 绘制完整楼层像素场景：房间外墙、门、地板、走廊、家具、走动角色精灵与头顶状态图标（含视口裁剪）。 */
fun DrawScope.drawPixelFloorScene(
    atlas: ImageBitmap,
    manifest: PixelFramesManifest,
    layout: PixelFloorLayout,
    actors: List<PixelActorState>,
    originX: Int,
    originY: Int,
    scale: Int
) {
    val s = max(1, scale)
    val tilePx = 16 * s
    val floorTile = manifest.frames["tile.floor"]
    val wallTile = manifest.frames["tile.wall"]
    val doorTile = manifest.frames["tile.door"]
    val corridorTile = manifest.frames["tile.corridor"]
    val deskTile = manifest.frames["tile.desk"]
    val monitorTile = manifest.frames["tile.monitor"]
    val whiteboardTile = manifest.frames["tile.whiteboard"]
    val plantTile = manifest.frames["tile.plant"]
    val sofaTile = manifest.frames["tile.sofa"]

    // 1. 基础地形瓦片（地板/外墙/门/走廊/开放区）
    for (gy in 0 until layout.height) {
        val py = originY + gy * tilePx
        if (py + tilePx < 0 || py > size.height) continue
        for (gx in 0 until layout.width) {
            val px = originX + gx * tilePx
            if (px + tilePx < 0 || px > size.width) continue
            val tile = when (layout.cellKind(gx, gy)) {
                PIXEL_CELL_WALL -> wallTile
                PIXEL_CELL_FLOOR, PIXEL_CELL_OPEN_FLOOR -> floorTile
                PIXEL_CELL_DOOR -> doorTile
                PIXEL_CELL_CORRIDOR -> corridorTile
                else -> null
            }
            if (tile != null) {
                drawPixelFrameCrisp(atlas, tile, px, py, s)
            }
        }
    }

    // 2. 房间家具（白板、绿植、沙发、工位桌与显示器）
    for (room in layout.rooms) {
        val ix = room.interior.x
        val iy = room.interior.y
        whiteboardTile?.let { drawPixelFrameCrisp(atlas, it, originX + ix * tilePx, originY + iy * tilePx, s) }
        plantTile?.let { drawPixelFrameCrisp(atlas, it, originX + (ix + room.interior.width - 1) * tilePx, originY + iy * tilePx, s) }
        if (room.interior.height >= 4) {
            sofaTile?.let {
                drawPixelFrameCrisp(atlas, it, originX + ix * tilePx, originY + (iy + room.interior.height - 1) * tilePx, s)
            }
        }
        for (seat in room.seats) {
            val deskY = (seat.y - 1).coerceAtLeast(iy)
            deskTile?.let { drawPixelFrameCrisp(atlas, it, originX + seat.x * tilePx, originY + deskY * tilePx, s) }
            monitorTile?.let { drawPixelFrameCrisp(atlas, it, originX + seat.x * tilePx, originY + deskY * tilePx, s) }
        }
    }

    // 开放区工位桌与显示器
    for (i in 0 until layout.openSeatCount) {
        val seat = layout.openAreaSeat(i) ?: continue
        val deskY = (seat.y - 1).coerceAtLeast(layout.openArea?.y ?: 0)
        deskTile?.let { drawPixelFrameCrisp(atlas, it, originX + seat.x * tilePx, originY + deskY * tilePx, s) }
        monitorTile?.let { drawPixelFrameCrisp(atlas, it, originX + seat.x * tilePx, originY + deskY * tilePx, s) }
    }

    // 3. 角色精灵 + 头顶状态图标
    for (actor in actors) {
        drawPixelCharacterSprite(
            atlas = atlas,
            manifest = manifest,
            cellX = actor.pos.x,
            cellY = actor.pos.y,
            originX = originX,
            originY = originY,
            scale = s,
            statusIconKey = actor.status.iconKey,
            stepPhase = actor.stepPhase
        )
    }
}

/** 绘制单个房间内部像素场景（放大倍率更清晰地呈现墙/门/地板/家具/角色精灵/头顶状态图标）。 */
fun DrawScope.drawPixelRoomScene(
    atlas: ImageBitmap,
    manifest: PixelFramesManifest,
    room: PixelRoomBox,
    actors: List<PixelActorState>,
    scale: Int
) {
    val s = max(1, scale)
    val tilePx = 16 * s
    val floorTile = manifest.frames["tile.floor"]
    val wallTile = manifest.frames["tile.wall"]
    val doorTile = manifest.frames["tile.door"]
    val deskTile = manifest.frames["tile.desk"]
    val monitorTile = manifest.frames["tile.monitor"]
    val whiteboardTile = manifest.frames["tile.whiteboard"]
    val plantTile = manifest.frames["tile.plant"]
    val sofaTile = manifest.frames["tile.sofa"]

    for (ly in 0 until room.height) {
        for (lx in 0 until room.width) {
            val gx = room.x + lx
            val gy = room.y + ly
            val tile = when {
                gx == room.door.x && gy == room.door.y -> doorTile
                lx == 0 || ly == 0 || lx == room.width - 1 || ly == room.height - 1 -> wallTile
                else -> floorTile
            }
            if (tile != null) {
                drawPixelFrameCrisp(atlas, tile, lx * tilePx, ly * tilePx, s)
            }
        }
    }

    whiteboardTile?.let { drawPixelFrameCrisp(atlas, it, 1 * tilePx, 1 * tilePx, s) }
    plantTile?.let { drawPixelFrameCrisp(atlas, it, (room.width - 2) * tilePx, 1 * tilePx, s) }
    if (room.height >= 6) {
        sofaTile?.let { drawPixelFrameCrisp(atlas, it, 1 * tilePx, (room.height - 2) * tilePx, s) }
    }
    for (seat in room.seats) {
        val lx = seat.x - room.x
        val ly = (seat.y - room.y - 1).coerceAtLeast(1)
        deskTile?.let { drawPixelFrameCrisp(atlas, it, lx * tilePx, ly * tilePx, s) }
        monitorTile?.let { drawPixelFrameCrisp(atlas, it, lx * tilePx, ly * tilePx, s) }
    }

    for (actor in actors) {
        val lx = (actor.pos.x - room.x).coerceIn(1, room.width - 2)
        val ly = (actor.pos.y - room.y).coerceIn(1, room.height - 2)
        drawPixelCharacterSprite(
            atlas = atlas,
            manifest = manifest,
            cellX = lx,
            cellY = ly,
            originX = 0,
            originY = 0,
            scale = s,
            statusIconKey = actor.status.iconKey,
            stepPhase = actor.stepPhase
        )
    }
}
