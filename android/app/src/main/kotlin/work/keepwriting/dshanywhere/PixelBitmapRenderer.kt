package work.keepwriting.dshanywhere

import android.graphics.Bitmap
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import work.keepwriting.core.PIXEL_CAMERA_CELL_PX
import work.keepwriting.core.PIXEL_CELL_CORRIDOR
import work.keepwriting.core.PIXEL_CELL_DOOR
import work.keepwriting.core.PIXEL_CELL_FLOOR
import work.keepwriting.core.PIXEL_CELL_OPEN_FLOOR
import work.keepwriting.core.PIXEL_CELL_WALL
import work.keepwriting.core.PIXEL_SPRITE_BODY
import work.keepwriting.core.DONE_PARTICLE_SIZE
import work.keepwriting.core.DONE_PARTICLE_SLOT
import work.keepwriting.core.DoneEffect
import work.keepwriting.core.AmbientSprite
import work.keepwriting.core.Atlas
import work.keepwriting.core.AtlasImage
import work.keepwriting.core.PixelAppearance
import work.keepwriting.core.Cell
import work.keepwriting.core.DAYLIGHT_COLORS
import work.keepwriting.core.DaylightColorKey
import work.keepwriting.core.DaylightState
import work.keepwriting.core.LampGlow
import work.keepwriting.core.Rgba
import work.keepwriting.core.daylightOverlay
import work.keepwriting.core.hexToRgba
import work.keepwriting.core.InworldDrawLayer
import work.keepwriting.core.lampGlow
import work.keepwriting.core.mixPalette
import work.keepwriting.core.seasonGroundTile
import work.keepwriting.core.seasonTreeTile
import work.keepwriting.core.townLampCells
import work.keepwriting.core.townTreeCells
import work.keepwriting.core.PixelAtlasBin
import work.keepwriting.core.PixelFloorLayout
import work.keepwriting.core.PixelFrameRect
import work.keepwriting.core.PixelFramesManifest
import work.keepwriting.core.PixelFurniture
import work.keepwriting.core.PixelFurniturePlacer
import work.keepwriting.core.PixelGridPoint
import work.keepwriting.core.PixelSprite
import work.keepwriting.core.PixelSpriteGeometry
import work.keepwriting.core.PixelViewport
import work.keepwriting.core.PixelWorldPoint
import work.keepwriting.core.TownTiles
import work.keepwriting.core.benchCells
import work.keepwriting.core.firstFrame
import work.keepwriting.core.paletteFor
import work.keepwriting.core.readImageIndices
import work.keepwriting.core.resolvePart
import work.keepwriting.core.selectFrame
import work.keepwriting.core.statusIcon
import work.keepwriting.core.townAlertCell
import work.keepwriting.core.townBuildingTile
import work.keepwriting.core.townGroundTile
import work.keepwriting.core.townRoofTile
import work.keepwriting.core.FriendshipTileAt
import work.keepwriting.core.bulletinBoardCells
import work.keepwriting.core.calendarBoardCells
import kotlin.math.min
import kotlin.math.max

/**
 * 像素图集位图构建与无插值场景渲染器（android-pixel-scene-alive：家具摆放器 + 取帧 + 镜头视口）：
 * - 由 frames.json 调色板与 atlas.bin 调色板索引字节构建 ImageBitmap（不解码 PNG）
 * - Canvas 绘制强制 FilterQuality.None 与整数倍缩放
 * - 画布按镜头视口（源像素偏移 + 整数倍）绘制：外墙/地板/门/走廊、七种家具（PixelFurniturePlacer）、
 *   小人帧（按核心派发的外观逐部件换肤色与服装主色，对齐 Electron drawSprite）与头顶状态图标、环境生物；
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

/** 画布上一个角色的绘制输入：Bot / Agent 小人或环境生物。 */
enum class PixelSpriteKind { CHARACTER, AMBIENT }

/**
 * 画布上一个角色的绘制输入：帧左上角的画布设备像素落点、朝向、动作与帧序号。
 * 小人带核心派生的外观与头顶状态图；环境生物带本帧的图像 id。
 */
data class PixelSpriteDraw(
    val id: String,
    val kind: PixelSpriteKind,
    val originX: Int,
    val originY: Int,
    val facing: String,
    val anim: String,
    val frameIndex: Int,
    /** 头顶状态图（帧清单 statusIcons 登记的图像 id）；环境生物为 null。 */
    val statusIconImage: String?,
    /** 核心派生的外观（PixelBuiltScene.appearanceOf）：决定部件图像与肤色、服装主色。环境生物为 null。 */
    val appearance: PixelAppearance?,
    /** 环境生物本帧的图像 id（atlas.ambient 的 frames 两帧轮换）。 */
    val ambientImage: String?,
    /**
     * 完成态动效（android-pixel-avatar t4，status 为 done 的 Bot）：打勾图标的纵向偏移与四粒粒子，由 core doneEffectFor 按 doneSeen 与 tick 算出；
     * 减少动态效果、其它状态、环境生物与玩家化身为 null——图标落点与不传时逐像素一致。
     */
    val done: DoneEffect? = null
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

/** 环境生物的世界源像素落点：帧清单的站立基点（anchor）对齐格底边中点像素，16×16、anchor (8,15) 的母版帧正好铺满当前格。 */
fun PixelSpriteGeometry.ambientOrigin(cell: PixelGridPoint, sprite: AmbientSprite): PixelWorldPoint = PixelWorldPoint(
    x = cell.x * PIXEL_CAMERA_CELL_PX + PIXEL_CAMERA_CELL_PX / 2 - sprite.anchor.x,
    y = (cell.y + 1) * PIXEL_CAMERA_CELL_PX - (sprite.anchor.y + 1)
)

/**
 * 角色的世界源像素落点 → 画布设备像素：静止取当前格；走动且非静态态按节拍进度从上一格插值到当前格
 * （PixelSpriteGeometry / PixelAnimation.stepOffset，与 Electron 小人层同一规则），再按镜头视口滚动偏移与整数倍换算。
 */
fun PixelActorState.toSpriteDraw(
    atlas: Atlas,
    viewport: PixelViewport,
    anim: String,
    frameIndex: Int,
    staticFrames: Boolean,
    stepProgress: Float,
    /** 表现朝向覆盖（建筑内部同房间的举手 Bot 面向玩家化身）：非空时取代场景的 facing，只影响取帧，不改 Scene 输出。 */
    facingOverride: String? = null,
    /** 完成态动效（见 [PixelSpriteDraw.done]）。 */
    done: DoneEffect? = null
): PixelSpriteDraw? {
    val s = max(1, viewport.scale.toInt())
    val origin = when (kind) {
        PixelActorKind.AMBIENT -> PixelSpriteGeometry.ambientOrigin(pos, ambient ?: return null)
        PixelActorKind.BOT, PixelActorKind.AGENT -> {
            val who = PixelSprite(id = id, floorId = floorId, cell = pos, moving = moving, targetCell = targetCell ?: pos)
            val previous = fromPos?.let { listOf(PixelSprite(id = id, floorId = floorId, cell = it)) }
            PixelSpriteGeometry.worldOrigin(who, previous, staticFrames, stepProgress) ?: return null
        }
    }
    val ambientKind = kind == PixelActorKind.AMBIENT
    return PixelSpriteDraw(
        id = id,
        kind = if (ambientKind) PixelSpriteKind.AMBIENT else PixelSpriteKind.CHARACTER,
        originX = origin.x * s - viewport.scrollX,
        originY = origin.y * s - viewport.scrollY,
        facing = facingOverride ?: facing,
        anim = anim,
        frameIndex = frameIndex,
        statusIconImage = if (ambientKind) null else statusIcon(atlas, status ?: "idle")?.image,
        appearance = appearance,
        ambientImage = if (ambientKind) ambient?.frames?.getOrNull(frameIndex) else null,
        done = if (ambientKind) null else done
    )
}

/**
 * 部件位图缓存：同一外观下同一图像只解码一次。小人的肤色与服装主色按外观替换帧清单保留槽位后的调色板
 * （paletteFor），与 Electron drawSprite 同一口径；环境生物与瓦片用原调色板。
 */
object PixelPartBitmaps {
    private const val MAX_IMAGES = 4096
    private val cache = object : LinkedHashMap<String, HashMap<PixelAppearance, ImageBitmap>>(128, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, HashMap<PixelAppearance, ImageBitmap>>?): Boolean = size > MAX_IMAGES
    }

    fun get(atlas: Atlas, image: AtlasImage, appearance: PixelAppearance): ImageBitmap =
        cache.getOrPut(image.id) { HashMap() }.getOrPut(appearance) { decode(atlas, image, appearance) }

    private fun decode(atlas: Atlas, image: AtlasImage, appearance: PixelAppearance): ImageBitmap =
        decodeIndices(paletteFor(atlas, appearance, null), readImageIndices(atlas, image), image.width, image.height)

    /** 按调色板变体解码的瓦片缓存（android-pixel-building t6：傍晚 / 夜晚的预混合场景瓦片、去掉草地底色的路灯瓦片）：键 = 变体键 + 图像 id。 */
    private const val MAX_VARIANTS = 512
    private val variants = object : LinkedHashMap<String, ImageBitmap>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, ImageBitmap>?): Boolean = size > MAX_VARIANTS
    }

    /** 同一变体下同一图像只按给定调色板解码一次（索引不在调色板范围内的像素透明）。 */
    fun tinted(atlas: Atlas, image: AtlasImage, variantKey: String, palette: List<Rgba>): ImageBitmap =
        variants.getOrPut("$variantKey|${image.id}") { decodeIndices(palette, readImageIndices(atlas, image), image.width, image.height) }

    /** 是否已有该变体（预热门用：只解码还没缓存的）。 */
    fun hasVariant(image: AtlasImage, variantKey: String): Boolean = variants.containsKey("$variantKey|${image.id}")

    private fun decodeIndices(paletteRgba: List<Rgba>, indices: ByteArray, width: Int, height: Int): ImageBitmap {
        val palette = paletteRgba.map { (it.a shl 24) or (it.r shl 16) or (it.g shl 8) or it.b }.toIntArray()
        val pixels = IntArray(indices.size) { i ->
            val idx = indices[i].toInt() and 0xFF
            if (idx in palette.indices) palette[idx] else 0
        }
        return Bitmap.createBitmap(pixels, width, height, Bitmap.Config.ARGB_8888).asImageBitmap()
    }
}

/**
 * 画一个角色（对齐 Electron drawSprite / draw-town 的环境生物）：
 * - 小人：动作与朝向选出姿态帧（找不到退回该朝向的待机首帧、再退回朝下的待机首帧），按帧的布局逐槽位取部件图像——
 *   占位符按外观解析，需要道具而外观没有道具的槽位不画；部件像素按外观的调色板解码。落点只取布局槽位的 dx / dy 加该帧的整体起伏 bob，
 *   部件按 frame.resolvedDir 解析（朝右取左向部件、不做水平镜像；帧清单登记的 flip 镜像标记只解析、不参与绘制）。
 *   头顶状态图标画在帧上方居中。
 * - 环境生物：16×16 母版帧按两帧轮换，原调色板。
 * 减少动态效果时调用方恒传首帧序号。
 */
fun DrawScope.drawPixelCharacterSprite(
    atlasBitmap: ImageBitmap,
    atlas: Atlas,
    sprite: PixelSpriteDraw,
    scale: Int
) {
    val s = max(1, scale)
    when (sprite.kind) {
        PixelSpriteKind.AMBIENT -> {
            val image = sprite.ambientImage?.let { atlas.images[it] } ?: return
            drawPixelFrameCrisp(atlasBitmap, PixelFrameRect(image.x, image.y, image.width, image.height), sprite.originX, sprite.originY, s)
        }
        PixelSpriteKind.CHARACTER -> {
            val appearance = sprite.appearance ?: return
            val frame = selectFrame(atlas, sprite.anim, sprite.facing, sprite.frameIndex)
                ?: firstFrame(atlas, "idle", sprite.facing)
                ?: firstFrame(atlas, "idle", "down")
                ?: return
            for (slot in atlas.layouts[frame.layout] ?: emptyList()) {
                val partId = resolvePart(slot, frame.resolvedDir, appearance) ?: continue
                val image = atlas.images[partId] ?: continue
                val part = PixelPartBitmaps.get(atlas, image, appearance)
                // 落点 = 布局槽位 + 整体起伏，不加槽位位移、不做镜像（对齐 Electron drawSprite 的 destX / destY）
                drawImage(
                    image = part,
                    srcOffset = IntOffset(0, 0),
                    srcSize = IntSize(image.width, image.height),
                    dstOffset = IntOffset(sprite.originX + slot.dx * s, sprite.originY + (slot.dy + frame.bob) * s),
                    dstSize = IntSize(image.width * s, image.height * s),
                    filterQuality = FilterQuality.None
                )
            }
            // 头顶状态图标：画在小人帧上方居中（帧清单 statusIcons）。
            // 完成动效（android-pixel-avatar t4）：正常动效下打勾图标按完成年龄上下跳动（iconDy），四周画四粒 2×2 的 status.done 色粒子；
            // 没有完成动效时图标落点与不传时逐像素一致。
            val icon = sprite.statusIconImage?.let { atlas.images[it] } ?: return
            val frameW = atlas.characterFrame.width
            val done = sprite.done
            drawPixelFrameCrisp(
                atlasBitmap,
                PixelFrameRect(icon.x, icon.y, icon.width, icon.height),
                sprite.originX + ((frameW - icon.width) / 2) * s,
                sprite.originY + (-icon.height + (done?.iconDy ?: 0)) * s,
                s
            )
            if (done != null) {
                val colour = atlas.paletteByName[DONE_PARTICLE_SLOT]?.rgba ?: return
                val side = DONE_PARTICLE_SIZE * s
                val viewW = size.width.toInt()
                val viewH = size.height.toInt()
                for (particle in done.particles) {
                    val x0 = max(0, sprite.originX + particle.x * s)
                    val y0 = max(0, sprite.originY + particle.y * s)
                    val x1 = min(viewW, sprite.originX + (particle.x + DONE_PARTICLE_SIZE) * s)
                    val y1 = min(viewH, sprite.originY + (particle.y + DONE_PARTICLE_SIZE) * s)
                    if (x1 <= x0 || y1 <= y0) continue
                    drawRect(
                        color = Color(colour.r, colour.g, colour.b, colour.a),
                        topLeft = Offset(x0.toFloat(), y0.toFloat()),
                        size = Size((x1 - x0).toFloat(), (y1 - y0).toFloat())
                    )
                }
            }
        }
    }
}

/**
 * 按镜头视口绘制整层像素场景：外墙、门、地板、走廊（1）；家具层（2）用 PixelFurniturePlacer.placeRoom / placeOpenArea 画全七种家具，
 * 盖在瓦片之上、小人之下；信息面板图形层（2b，建筑内部才传）：面板底、边框、状态形状、勾选框、进度分段与工具标记，家具之上、小人之下；
 * 角色层（3）：环境生物画在建筑与村民之下，小人按落点画家序（y 升序、同 y 按 x 升序）绘制。
 * 视口：整数倍、scrollX / scrollY 为内容左上角的滚动偏移（负数表示居中留白）；落在视口外的瓦片与小人不画。
 */
fun DrawScope.drawPixelFloorScene(
    atlasBitmap: ImageBitmap,
    manifest: PixelFramesManifest,
    atlas: Atlas,
    layout: PixelFloorLayout,
    sprites: List<PixelSpriteDraw>,
    viewport: PixelViewport,
    /** 建筑内部场景内只读信息面板的图形（core toInworldDrawLayer）；小镇全景与 Bot 私聊不传，一笔不画。 */
    inworld: InworldDrawLayer? = null,
    /** 建筑内部工位旁的好感度装饰（android-pixel-farm-growth t5，core roomFriendshipDecorations）：家具之上、小人之下；不传不画。 */
    decorations: List<FriendshipTileAt> = emptyList()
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
                drawPixelFrameCrisp(atlasBitmap, tile, px, py, s)
            }
        }
    }

    // 2. 家具层：摆放只读布局（与 Electron draw-floor 同一规则与优先级），视口只用来跳过视口外的整格
    val furniture = ArrayList<PixelFurniture>()
    for (room in layout.rooms) furniture.addAll(PixelFurniturePlacer.placeRoom(room))
    furniture.addAll(PixelFurniturePlacer.placeOpenArea(layout))
    for (item in furniture) {
        val rect = manifest.frames[furnitureTileId(item.tile) ?: continue] ?: continue
        drawPixelFrameCrisp(atlasBitmap, rect, ox + item.x * tilePx, oy + item.y * tilePx, s)
    }
    // 2a. 工位旁的好感度装饰（android-pixel-farm-growth t5）：家具之上、小人之下；图集缺瓦片时跳过那一格
    for (item in decorations) {
        val rect = manifest.frames["tile.${item.tile}"] ?: continue
        drawPixelFrameCrisp(atlasBitmap, rect, ox + item.x * tilePx, oy + item.y * tilePx, s)
    }

    // 2b. 信息面板图形层（electron-office-inworld-info）：家具之上、小人之下；色块的世界源像素矩形由 core 纯逻辑给出，这里只填色
    if (inworld != null) paintInworldMarks(inworld, atlas, s, ox, oy)

    // 3. 角色层：环境生物在小人之下；小人层 + 头顶状态图标按落点（脚底基线）画家序，下方的盖住上方的
    for (sprite in sprites) {
        if (sprite.kind != PixelSpriteKind.AMBIENT) continue
        if (sprite.originX > size.width || sprite.originY > size.height) continue
        drawPixelCharacterSprite(atlasBitmap, atlas, sprite, s)
    }
    for (sprite in sprites.filter { it.kind == PixelSpriteKind.CHARACTER }.sortedWith(compareBy({ it.originY }, { it.originX }))) {
        if (sprite.originX > size.width || sprite.originY > size.height) continue
        drawPixelCharacterSprite(atlasBitmap, atlas, sprite, s)
    }
}

/**
 * 信息面板图形层：把纯逻辑给出的世界源像素色块按镜头换算填进画布——两端各取 Math.round 并裁剪到画布
 * （与 Electron draw-floor 的 fillRectClipped 同一取整）；色值只取既有图集调色板槽位，图集缺该槽位时跳过这一块，不报错。
 */
private fun DrawScope.paintInworldMarks(layer: InworldDrawLayer, atlas: Atlas, s: Int, ox: Int, oy: Int) {
    for (mark in layer.marks) {
        val rgba = atlas.paletteByName[mark.slot.slotName]?.rgba ?: continue
        val x0 = maxOf(0, Math.round(ox + mark.rect.x * s).toInt())
        val y0 = maxOf(0, Math.round(oy + mark.rect.y * s).toInt())
        val x1 = minOf(size.width.toInt(), Math.round(ox + (mark.rect.x + mark.rect.width) * s).toInt())
        val y1 = minOf(size.height.toInt(), Math.round(oy + (mark.rect.y + mark.rect.height) * s).toInt())
        if (x1 <= x0 || y1 <= y0) continue
        drawRect(
            color = Color(rgba.r, rgba.g, rgba.b, rgba.a),
            topLeft = Offset(x0.toFloat(), y0.toFloat()),
            size = Size((x1 - x0).toFloat(), (y1 - y0).toFloat())
        )
    }
}

/** 小镇全景的活动迹象：屋顶取色编号（buildingIndexMap）、有人工作的建筑（亮窗）与等待处理的建筑（「!」）。 */
data class PixelTownSigns(
    val roofOf: Map<String, Int> = emptyMap(),
    val working: Set<String> = emptySet(),
    val pending: Set<String> = emptySet()
)

/** 画家序里的一项：下沿（包围盒底边或小人脚底）的设备像素 y、左缘 x 与绘制动作。 */
private class TownPainterItem(val base: Int, val x: Int, val draw: () -> Unit)

/** 小镇全景瓦片用的调色板变体：原色（直接画图集位图）、场景预混合（傍晚 / 夜晚）、路灯（草地槽位置透明）。 */
internal enum class TownPalette { ORIGINAL, SCENE, LAMP }

/** 小镇全景里路灯的瓦片 id（自带草地底色的全不透明瓦片）。 */
private const val TOWN_TILE_LAMP = "town-lamp"

/** 小镇全景里农场路牌的瓦片 id（android-pixel-farm-growth t4）。 */
internal const val TOWN_TILE_FARM_SIGN = "town-farm-sign"

/** 路灯瓦片自带底色所用的色槽前缀（grass.light / base / dark）：对路灯置透明，让季节 / 预混合的草地透出来。 */
private const val LAMP_GROUND_SLOT_PREFIX = "grass."

/**
 * 小镇全景当前档位下的三份调色板（对齐 Electron draw-town.ts）：
 * - 原调色板：白天（或不传 daylight）的场景瓦片、亮窗、「!」、小人与状态图标；
 * - 场景预混合：傍晚 / 夜晚把非灯光场景瓦片（地面、广场家具、建筑）的调色板与 dusk / night 色按 mixPalette 预混合
 *   （约 0.28 / 0.52，色值只取共享设计令牌 PixelTokens.DAYLIGHT_*；场景外底色不参与）；
 * - 路灯：grass.* 槽位置透明（底色让给季节 / 预混合草地），灯柱与灯头保持原色、傍晚 / 夜晚不被压暗。
 */
internal class TownPalettes(atlas: Atlas, daylight: DaylightState?) {
    val tilePalette = atlas.palette.map { it.rgba }
    private val overlay = if (daylight == null) null else daylightOverlay(daylight.phase)
    val scene: List<Rgba>? = overlay?.let { mixPalette(tilePalette, it.color, it.alpha) }
    val lamp: List<Rgba> = tilePalette.mapIndexed { index, rgba ->
        if ((atlas.palette.getOrNull(index)?.name ?: "").startsWith(LAMP_GROUND_SLOT_PREFIX)) rgba.copy(a = 0) else rgba
    }

    /** 场景瓦片该用的变体：白天就是原色。 */
    val sceneVariant: TownPalette = if (scene == null) TownPalette.ORIGINAL else TownPalette.SCENE
}

/**
 * 按镜头视口绘制小镇全景（对齐 Electron draw-town.ts）：
 * 1. 地面层：道路画 town-path、广场开放区画 town-plaza、其余格画草地并按哈希取杂草变体（townGroundTile；给了季节走 seasonGroundTile）；
 * 1b. 季节装饰（传了 daylight 才有）：装饰树随地面一起预混合；路灯只把灯柱与灯头用原调色板画在季节地面之上，
 *     傍晚 / 夜晚在路灯格与四周一圈叠 daylight.lamp 暖色光晕（lampGlow；只落在小镇范围内的地面之上，随后被家具、建筑与小人盖住）；
 * 2. 广场开放工位的家具（placeOpenArea）与广场长椅（benchCells）——建筑包围盒内不画室内家具与地板；
 * 2c. 环境生物：地面之上、建筑与村民之下；
 * 3. 建筑外观（屋顶在上、窗行在中、门 / 墙立面在下）与室外小人按画家序同层绘制：以下沿（包围盒底边、小人脚底）的设备像素 y 升序、
 *    同 y 按 x 升序——有人工作的亮窗是灯光，保持原色不参与预混合；在建筑里的小人不画（调用方按 isIndoors 滤掉），全景不画进度、气泡与名字标签；
 * 4. 等待处理的建筑：包围盒顶行正上方一行、门列画 town-alert（原色；最上层，不被建筑与小人盖住）。
 * 视口：整数倍、scrollX / scrollY 为内容左上角的滚动偏移；落在视口外的整格跳过；图集缺某瓦片时跳过那一格，不报错。
 */
fun DrawScope.drawPixelTownScene(
    atlasBitmap: ImageBitmap,
    manifest: PixelFramesManifest,
    atlas: Atlas,
    layout: PixelFloorLayout,
    signs: PixelTownSigns,
    sprites: List<PixelSpriteDraw>,
    viewport: PixelViewport,
    /** 昼夜与季节（android-pixel-building t6）：传了才换季节草地、种装饰树与路灯、按时段预混合场景瓦片；不传保持无季节的基线。 */
    daylight: DaylightState? = null,
    /** 公告栏与日历牌的瓦片（android-pixel-avatar t5）：广场开放区顶行居中两格与最右一格，随场景预混合；不传一块不画。 */
    boards: PixelTownBoardsPaint? = null,
    /** 农场路牌的格（android-pixel-farm-growth t4：core farmSignCell，主路行最东格）：画 tile.town-farm-sign，随场景预混合；不传不画。 */
    farmSign: PixelGridPoint? = null,
    /** 小镇成长（android-pixel-farm-growth t5）：已解锁项目的瓦片、社区告示牌与开放区工位旁的好感度装饰；随场景预混合；不传不画。 */
    growth: PixelTownGrowthPaint? = null
    ,
    /** 广场信箱（android-pixel-farm-growth t6：core mailboxCell，开放区顶行倒数第二格）：已读 / 未读两态瓦片，随场景预混合；不传不画。 */
    mailbox: PixelMailboxPaint? = null
) {
    val s = max(1, viewport.scale.toInt())
    val tilePx = PIXEL_CAMERA_CELL_PX * s
    val ox = -viewport.scrollX
    val oy = -viewport.scrollY
    val viewW = size.width.toInt()
    val viewH = size.height.toInt()
    val palettes = TownPalettes(atlas, daylight)
    val sceneVariant = palettes.sceneVariant
    val sceneKey = "scene:${daylight?.phase?.key}"
    fun onScreen(px: Int, py: Int, w: Int = tilePx, h: Int = tilePx): Boolean = px < viewW && py < viewH && px + w > 0 && py + h > 0

    /** 按调色板变体画一整格瓦片：原色直接取图集位图；预混合 / 路灯按变体调色板解码（同一变体同一图像只解码一次）。 */
    fun paintImage(imageId: String, gx: Int, gy: Int, variant: TownPalette) {
        val px = ox + gx * tilePx
        val py = oy + gy * tilePx
        if (!onScreen(px, py)) return
        if (variant == TownPalette.ORIGINAL) {
            val rect = manifest.frames[imageId]
            if (rect != null) drawPixelFrameCrisp(atlasBitmap, rect, px, py, s)
            return
        }
        val image = atlas.images[imageId] ?: return
        val palette = if (variant == TownPalette.SCENE) palettes.scene ?: return else palettes.lamp
        val key = if (variant == TownPalette.SCENE) sceneKey else "lamp"
        drawImage(
            image = PixelPartBitmaps.tinted(atlas, image, key, palette),
            dstOffset = IntOffset(px, py),
            dstSize = IntSize(tilePx, tilePx),
            filterQuality = FilterQuality.None
        )
    }

    fun paintTile(tileId: String, gx: Int, gy: Int, variant: TownPalette = TownPalette.ORIGINAL) =
        paintImage("tile.$tileId", gx, gy, variant)

    // 1. 地面层：整张小镇铺草地 / 道路 / 广场（有季节时草地换季节瓦片，道路与广场不分季节），整格落在视口外的跳过
    for (gy in 0 until layout.height) {
        for (gx in 0 until layout.width) {
            paintTile(townGroundTile(gx, gy, layout.cellKind(gx, gy), daylight?.season), gx, gy, sceneVariant)
        }
    }

    // 1b. 季节装饰：装饰树随地面一起预混合；路灯用去掉草地底色的变体画在季节地面之上，傍晚 / 夜晚叠路灯光晕
    if (daylight != null) {
        val treeTile = seasonTreeTile(daylight.season)
        for (at in townTreeCells(layout)) paintTile(treeTile, at.x, at.y, sceneVariant)
        val glow = lampGlow(daylight.phase, hexToRgba(DAYLIGHT_COLORS.getValue(DaylightColorKey.LAMP)))
        // 点亮路灯项目（android-pixel-farm-growth t5，返工 B2a）：解锁后路灯格换亮灯瓦片，仍走路灯调色板（草地槽透明、灯柱灯头不压暗）与光晕
        val litLamps = if (growth == null) emptySet() else growth.lampCells.mapTo(HashSet()) { "${it.x},${it.y}" }
        for (at in townLampCells(layout)) {
            if (!onScreen(ox + at.x * tilePx, oy + at.y * tilePx)) continue
            paintTile(if ("${at.x},${at.y}" in litLamps) TOWN_TILE_LAMP_LIT else TOWN_TILE_LAMP, at.x, at.y, TownPalette.LAMP)
            if (glow != null) paintLampGlow(layout, at, glow, ox, oy, tilePx, viewW, viewH)
        }
    }

    // 2. 广场开放工位的家具：每个开放区座位正下方一格工位桌、桌右侧一格显示器；建筑包围盒内不画室内家具
    for (item in PixelFurniturePlacer.placeOpenArea(layout)) {
        paintImage(furnitureTileId(item.tile) ?: continue, item.x, item.y, sceneVariant)
    }

    // 2b. 广场长椅（环境生物的锚点，与场景共用 ambient 的 benchCells）
    for (bench in benchCells(layout)) paintTile(TownTiles.BENCH, bench.x, bench.y, sceneVariant)

    // 2b'. 公告栏（广场开放区顶行居中两格：贴纸张 / 空白板）与日历牌（顶行最右一格）：广场家具与长椅之上、环境生物与建筑之前，
    //      随场景预混合；位置只由布局决定（core bulletinBoardCells / calendarBoardCells），缺广场或宽度不足时没有
    if (boards != null) {
        val bulletin = bulletinBoardCells(layout)
        if (bulletin.size == 2) {
            paintTile(boards.bulletinLeft, bulletin[0].x, bulletin[0].y, sceneVariant)
            paintTile(boards.bulletinRight, bulletin[1].x, bulletin[1].y, sceneVariant)
        }
        for (cell in calendarBoardCells(layout)) paintTile(boards.calendarTile, cell.x, cell.y, sceneVariant)
    }

    // 2b''. 农场路牌（主路行最东格）：与广场家具同层、随场景预混合；位置只由布局决定，没有主路行时没有
    if (farmSign != null) paintTile(TOWN_TILE_FARM_SIGN, farmSign.x, farmSign.y, sceneVariant)

    // 2b''. 小镇成长（android-pixel-farm-growth t5）：项目瓦片按表顺序覆盖（后解锁的盖在先解锁的之上，透明处透出下层）、社区告示牌
    //      （core projectBoardCell，缺省不画）、开放区工位旁的好感度装饰（地面 / 家具之上、小人之下）；0 心不画；不改布局 / 寻路 / 占用
    if (growth != null) {
        for (tile in growth.groundTiles) paintImage("tile.${tile.tile}", tile.x, tile.y, sceneVariant)
        growth.projectBoard?.let { paintTile(growth.projectBoardTile, it.x, it.y, sceneVariant) }
        for (item in growth.decorations) paintTile(item.tile, item.x, item.y, sceneVariant)
    }

    // 2b''. 广场信箱（android-pixel-farm-growth t6）：位置只由布局决定（core mailboxCell），缺广场或冲突时没有
    if (mailbox != null) paintTile(mailbox.tile, mailbox.cell.x, mailbox.cell.y, sceneVariant)

    // 2c. 环境生物：地面、广场家具与长椅之后，建筑与村民之前；原调色板，不参与昼夜预混合
    for (sprite in sprites) {
        if (sprite.kind != PixelSpriteKind.AMBIENT) continue
        if (!onScreen(sprite.originX, sprite.originY)) continue
        drawPixelCharacterSprite(atlasBitmap, atlas, sprite, s)
    }

    // 3. 建筑外观与室外小人按画家序同层绘制：下沿 y 升序、同 y 按 x 升序（稳定排序）
    val frameW = atlas.characterFrame.width * s
    val frameH = atlas.characterFrame.height * s
    val layer = ArrayList<TownPainterItem>()
    for (room in layout.rooms) {
        val roof = townRoofTile(signs.roofOf[room.roomId] ?: 0)
        val lit = room.roomId in signs.working
        layer.add(
            TownPainterItem(base = (room.y + room.height) * tilePx + oy, x = room.x * tilePx + ox) {
                for (gy in room.y until room.y + room.height) {
                    for (gx in room.x until room.x + room.width) {
                        val tileId = townBuildingTile(room, gx, gy, roof, lit) ?: continue
                        // 有人工作的亮窗是灯光：保持窗框与原色，不参与预混合，也不用 lamp 色替代
                        val variant = if (tileId == TownTiles.WINDOW_LIT) TownPalette.ORIGINAL else sceneVariant
                        paintTile(tileId, gx, gy, variant)
                    }
                    // 金色招牌项目（android-pixel-farm-growth t5，返工 B2a）：画在本建筑立面之后（门列、屋顶行），不被建筑盖住
                    val signs = if (growth == null) emptyList() else growth.signTiles
                    for (sign in signs) {
                        if (sign.x == room.door.x && sign.y == room.y + room.height - 3) paintTile(sign.tile, sign.x, sign.y, sceneVariant)
                    }
                }
            }
        )
    }
    for (sprite in sprites) {
        if (sprite.kind != PixelSpriteKind.CHARACTER) continue
        if (!onScreen(sprite.originX, sprite.originY, frameW, frameH)) continue
        layer.add(TownPainterItem(base = sprite.originY + frameH, x = sprite.originX) { drawPixelCharacterSprite(atlasBitmap, atlas, sprite, s) })
    }
    for (item in layer.sortedWith(compareBy<TownPainterItem> { it.base }.thenBy { it.x })) item.draw()

    // 4. 等待处理的建筑：包围盒顶行正上方一行、门列画「!」（原色；最上层，不被建筑与小人盖住）
    for (room in layout.rooms) {
        if (room.roomId !in signs.pending) continue
        val alert = townAlertCell(room)
        paintTile(TownTiles.ALERT, alert.x, alert.y)
    }
}

/**
 * 路灯光晕（傍晚 / 夜晚）：路灯格本格按 centerAlpha、四周一圈 8 格按 ringAlpha，把 daylight.lamp 暖色以 source-over 叠在已画的地面之上
 * （与 Electron tintPixel 同一算法：底色按 1 − alpha 保留、暖色按 alpha 叠加）；只落在小镇范围内（不染场景外底色），
 * 画在建筑与小人之前，所以随后被它们盖住。
 */
private fun DrawScope.paintLampGlow(
    layout: PixelFloorLayout,
    at: Cell,
    glow: LampGlow,
    ox: Int,
    oy: Int,
    cellPx: Int,
    viewW: Int,
    viewH: Int
) {
    for (dy in -1..1) {
        for (dx in -1..1) {
            val gx = at.x + dx
            val gy = at.y + dy
            if (gx < 0 || gy < 0 || gx >= layout.width || gy >= layout.height) continue
            val x0 = maxOf(0, ox + gx * cellPx)
            val y0 = maxOf(0, oy + gy * cellPx)
            val x1 = minOf(viewW, ox + (gx + 1) * cellPx)
            val y1 = minOf(viewH, oy + (gy + 1) * cellPx)
            if (x1 <= x0 || y1 <= y0) continue
            val alpha = if (dx == 0 && dy == 0) glow.centerAlpha else glow.ringAlpha
            drawRect(
                color = Color(glow.color.r, glow.color.g, glow.color.b, Math.round(alpha * 255).toInt()),
                topLeft = Offset(x0.toFloat(), y0.toFloat()),
                size = Size((x1 - x0).toFloat(), (y1 - y0).toFloat())
            )
        }
    }
}

/**
 * 昼夜与四季的预热门（android-pixel-building t6）：档位或季节变化时先把当季要用的瓦片变体解码进缓存——
 * 当季草地的全部哈希变体（seasonGroundTile）、装饰树（seasonTreeTile）的场景预混合变体与路灯的去草地底变体——首帧不在绘制里逐块解码。
 */
fun prewarmTownDaylight(atlas: Atlas, daylight: DaylightState?) {
    val palettes = TownPalettes(atlas, daylight)
    if (daylight == null) return
    val scene = palettes.scene
    val tiles = LinkedHashSet<String>()
    for (hash in 0 until 7) tiles += "tile.${seasonGroundTile(daylight.season, hash)}"
    tiles += "tile.${seasonTreeTile(daylight.season)}"
    val sceneKey = "scene:${daylight.phase.key}"
    for (imageId in tiles) {
        val image = atlas.images[imageId] ?: continue
        if (scene != null && !PixelPartBitmaps.hasVariant(image, sceneKey)) PixelPartBitmaps.tinted(atlas, image, sceneKey, scene)
    }
    atlas.images["tile.$TOWN_TILE_LAMP"]?.let { image ->
        if (!PixelPartBitmaps.hasVariant(image, "lamp")) PixelPartBitmaps.tinted(atlas, image, "lamp", palettes.lamp)
    }
}
