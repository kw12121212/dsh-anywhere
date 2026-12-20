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
import work.keepwriting.core.PIXEL_CAMERA_CELL_PX
import work.keepwriting.core.PIXEL_SPRITE_BODY
import work.keepwriting.core.PixelAppearanceResolver
import work.keepwriting.core.PixelAtlasBin
import work.keepwriting.core.PixelCharacterFrame
import work.keepwriting.core.PixelFloorLayout
import work.keepwriting.core.PixelFrameRect
import work.keepwriting.core.PixelFurniture
import work.keepwriting.core.PixelFramesManifest
import work.keepwriting.core.PixelFurniturePlacer
import work.keepwriting.core.PixelSprite
import work.keepwriting.core.PixelSpriteGeometry
import work.keepwriting.core.PixelViewport
import kotlin.math.max

/**
 * 像素图集位图构建与无插值场景渲染器（android-pixel-scene-alive：家具摆放器 + 帧清单取帧 + 镜头视口）：
 * - 由 frames.json 调色板与 atlas.bin 调色板索引字节构建 ImageBitmap（不解码 PNG）
 * - Canvas 绘制强制 FilterQuality.None 与整数倍缩放
 * - 楼层画布按镜头视口（源像素偏移 + 整数倍）绘制：外墙/地板/门/走廊、七种家具（PixelFurniturePlacer）、小人帧与头顶状态图标；
 *   落在视口外的瓦片与小人整格跳过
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

/**
 * 画布上一个小人的绘制输入：帧左上角的画布设备像素落点、朝向、动作与帧序号；
 * 头顶状态图标键（玩家化身等不画图标时为 null）。
 */
data class PixelSpriteDraw(
    val id: String,
    val originX: Int,
    val originY: Int,
    val facing: String,
    val anim: String,
    val frameIndex: Int,
    val statusIconKey: String?
)

/** 家具瓦片 id（帧清单 images 的 id）：七种家具各一块瓦片；没登记的瓦片名不画。 */
private fun furnitureTileId(tile: String): String? = when (tile) {
    PixelFurniturePlacer.TILE_DESK -> "tile.desk"
    PixelFurniturePlacer.TILE_MONITOR -> "tile.monitor"
    PixelFurniturePlacer.TILE_WHITEBOARD -> "tile.whiteboard"
    PixelFurniturePlacer.TILE_PLANT -> "tile.plant"
    PixelFurniturePlacer.TILE_SOFA -> "tile.sofa"
    PixelFurniturePlacer.TILE_STICKY_WALL -> "tile.sticky-wall"
    PixelFurniturePlacer.TILE_GOAL_BAR -> "tile.goal-bar"
    else -> null
}

/** 小人身体框在画布上的矩形（设备像素）：热区叠层与高亮框共用，与角色帧的落点同一口径。 */
fun PixelSpriteDraw.bodyRect(scale: Int) = androidx.compose.ui.geometry.Rect(
    left = (originX + PIXEL_SPRITE_BODY.x * scale).toFloat(),
    top = (originY + PIXEL_SPRITE_BODY.y * scale).toFloat(),
    right = (originX + (PIXEL_SPRITE_BODY.x + PIXEL_SPRITE_BODY.width) * scale).toFloat(),
    bottom = (originY + (PIXEL_SPRITE_BODY.y + PIXEL_SPRITE_BODY.height) * scale).toFloat()
)

/**
 * 小人世界源像素落点 → 画布设备像素：静止取当前格；走动且非静态态按节拍进度从上一格插值到当前格
 * （PixelSpriteGeometry / PixelAnimation.stepOffset，与 Electron 小人层同一规则），再按镜头视口滚动偏移与整数倍换算。
 */
fun PixelActorState.toSpriteDraw(
    manifest: PixelFramesManifest,
    viewport: PixelViewport,
    anim: String,
    frameIndex: Int,
    staticFrames: Boolean,
    stepProgress: Float
): PixelSpriteDraw? {
    val who = PixelSprite(id = id, floorId = floorId, cell = pos, moving = moving, targetCell = pos)
    val previous = fromPos?.let { listOf(PixelSprite(id = id, floorId = floorId, cell = it)) }
    val origin = PixelSpriteGeometry.worldOrigin(who, previous, staticFrames, stepProgress) ?: return null
    val s = max(1, viewport.scale.toInt())
    return PixelSpriteDraw(
        id = id,
        originX = origin.x * s - viewport.scrollX,
        originY = origin.y * s - viewport.scrollY,
        facing = facing,
        anim = anim,
        frameIndex = frameIndex,
        statusIconKey = manifest.statusIconKey(status.name.lowercase())
    )
}

/**
 * 按帧清单取帧画小人：动作与朝向选出姿态帧（找不到退回该朝向的待机首帧、再退回朝下的待机首帧），
 * 按帧的布局逐槽位画部件——落点只取布局槽位的 dx / dy 加该帧的整体起伏 bob，部件按 frame.resolvedDir 解析（朝右取左向部件、不做水平镜像）。
 * 与 Electron drawSprite 的归档现状逐像素一致：帧清单登记的 deltas 槽位位移与 flip 镜像标记只解析、不参与绘制
 * （android-pixel-scene-alive 返工，design 决策 animation-frame-parity-baseline-electron）。
 * 头顶状态图标画在帧上方居中。减少动态效果时调用方恒传首帧序号。
 */
fun DrawScope.drawPixelCharacterSprite(
    atlas: ImageBitmap,
    manifest: PixelFramesManifest,
    sprite: PixelSpriteDraw,
    scale: Int
) {
    val s = max(1, scale)
    val frame: PixelCharacterFrame = manifest.selectFrame(sprite.anim, sprite.facing, sprite.frameIndex)
        ?: manifest.firstFrame("idle", sprite.facing)
        ?: manifest.firstFrame("idle", "down")
        ?: return
    val appearance = PixelAppearanceResolver.resolve(sprite.id, isMainBot = sprite.id == "bot-1")
    val frameW = manifest.characterFrameWidth
    for (slot in manifest.slotsFor(frame.layout)) {
        val partId = manifest.resolvePart(slot, frame.resolvedDir, appearance.body, appearance.hair, appearance.outfit) ?: continue
        val image = manifest.frames[partId] ?: continue
        // 落点 = 布局槽位 + 整体起伏，不加槽位位移、不做镜像（对齐 Electron drawSprite 的 destX / destY）
        drawPixelFrameCrisp(atlas, image, sprite.originX + slot.dx * s, sprite.originY + (slot.dy + frame.bob) * s, s)
    }
    // 头顶状态图标：画在小人帧上方居中（帧清单 statusIcons）
    val iconKey = sprite.statusIconKey ?: return
    val icon = manifest.frames[iconKey] ?: return
    drawPixelFrameCrisp(atlas, icon, sprite.originX + ((frameW - icon.w) / 2) * s, sprite.originY - icon.h * s, s)
}

/**
 * 按镜头视口绘制整层像素场景：外墙、门、地板、走廊（1）；家具层（2）用 PixelFurniturePlacer.placeRoom / placeOpenArea 画全七种家具，
 * 盖在瓦片之上、小人之下；小人层（3）按落点画家序（y 升序、同 y 按 x 升序）绘制。
 * 视口：整数倍、scrollX / scrollY 为内容左上角的滚动偏移（负数表示居中留白）；落在视口外的瓦片与小人不画。
 */
fun DrawScope.drawPixelFloorScene(
    atlas: ImageBitmap,
    manifest: PixelFramesManifest,
    layout: PixelFloorLayout,
    sprites: List<PixelSpriteDraw>,
    viewport: PixelViewport
) {
    val s = max(1, viewport.scale.toInt())
    val tilePx = PIXEL_CAMERA_CELL_PX * s
    val ox = -viewport.scrollX
    val oy = -viewport.scrollY
    val floorTile = manifest.frames["tile.floor"]
    val wallTile = manifest.frames["tile.wall"]
    val doorTile = manifest.frames["tile.door"]
    val corridorTile = manifest.frames["tile.corridor"]

    // 1. 基础地形瓦片（地板/外墙/门/走廊/开放区沿用地板）
    for (gy in 0 until layout.height) {
        val py = oy + gy * tilePx
        if (py + tilePx < 0 || py > size.height) continue
        for (gx in 0 until layout.width) {
            val px = ox + gx * tilePx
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

    // 2. 家具层：摆放只读布局（与 Electron draw-floor 同一规则与优先级），视口只用来跳过视口外的整格
    val furniture = ArrayList<PixelFurniture>()
    for (room in layout.rooms) furniture.addAll(PixelFurniturePlacer.placeRoom(room))
    furniture.addAll(PixelFurniturePlacer.placeOpenArea(layout))
    for (item in furniture) {
        val rect = manifest.frames[furnitureTileId(item.tile) ?: continue] ?: continue
        drawPixelFrameCrisp(atlas, rect, ox + item.x * tilePx, oy + item.y * tilePx, s)
    }

    // 3. 小人层 + 头顶状态图标：画家序按落点（脚底基线），下方的盖住上方的
    for (sprite in sprites.sortedWith(compareBy({ it.originY }, { it.originX }))) {
        if (sprite.originX > size.width || sprite.originY > size.height) continue
        drawPixelCharacterSprite(atlas, manifest, sprite, s)
    }
}
