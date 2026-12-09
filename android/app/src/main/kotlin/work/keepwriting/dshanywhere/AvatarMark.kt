package work.keepwriting.dshanywhere

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import work.keepwriting.core.AvatarShapes
import work.keepwriting.dshanywhere.ui.theme.AppColors
import java.util.concurrent.ConcurrentHashMap

/**
 * 网页端 DS-Bot 形象头像绘制（与 macOS AvatarMark.swift 同源）：
 * - 身体与两只眼睛合成一条 Path 按 [PathFillType.EvenOdd] 奇偶填充，得到与网页端 mask 等价的眼睛镂空；
 * - 附加图层（如鲸鱼白肚）同样合并眼睛以奇偶填充；
 * - 渐变色（aurora）按形象坐标系的 (18,10)→(78,92) 绘制线性渐变；
 * - 几何解析结果按形象 id 进程内缓存，滚动期间零重复解析。
 */
private object AvatarGeometryCache {
    private val cache = ConcurrentHashMap<String, AvatarShapes.Geometry>()

    fun resolve(shape: String?): AvatarShapes.Geometry {
        val id = AvatarShapes.shapeId(shape)
        return cache.computeIfAbsent(id) { AvatarShapes.geometry(it) }
    }
}

private fun buildEvenOddPath(
    polygons: List<AvatarShapes.Polygon>,
    eyes: List<AvatarShapes.Polygon> = emptyList(),
): Path {
    val path = Path().apply { fillType = PathFillType.EvenOdd }
    fun addPolys(list: List<AvatarShapes.Polygon>) {
        for (poly in list) {
            val pts = poly.points
            if (pts.isEmpty()) continue
            path.moveTo(pts[0].x.toFloat(), pts[0].y.toFloat())
            for (i in 1 until pts.size) {
                path.lineTo(pts[i].x.toFloat(), pts[i].y.toFloat())
            }
            if (poly.closed) path.close()
        }
    }
    addPolys(polygons)
    addPolys(eyes)
    return path
}

/** 绘制单个 DS-Bot 向量形象（无照片时的原生形象）。 */
@Composable
fun AvatarMark(
    shape: String,
    color: String,
    modifier: Modifier = Modifier,
) {
    val colors = AppColors()
    val geometry = remember(shape) { AvatarGeometryCache.resolve(shape) }
    val bodyPath = remember(geometry) { buildEvenOddPath(geometry.body, geometry.eyes) }
    val layerPaths = remember(geometry) {
        geometry.layers.map { layer ->
            Triple(buildEvenOddPath(layer.polygons, geometry.eyes), layer.fill, layer.opacity.toFloat())
        }
    }
    val ink = colors.markInk(color)
    val gradientStops = colors.markGradient(color)
    val layerColors = layerPaths.map { (_, fill, alpha) -> colors.hexColor(fill).copy(alpha = alpha) }

    Canvas(modifier = modifier) {
        val side = minOf(size.width, size.height)
        if (side <= 0f) return@Canvas
        val scale = side / AvatarShapes.VIEW_BOX_SIZE.toFloat()
        val dx = (size.width - side) / 2f
        val dy = (size.height - side) / 2f
        withTransform({
            translate(dx, dy)
            scale(scale, scale, pivot = Offset.Zero)
        }) {
            if (gradientStops != null) {
                val brush = Brush.linearGradient(
                    colorStops = gradientStops.toTypedArray(),
                    start = Offset(AvatarShapes.GRADIENT_START.x.toFloat(), AvatarShapes.GRADIENT_START.y.toFloat()),
                    end = Offset(AvatarShapes.GRADIENT_END.x.toFloat(), AvatarShapes.GRADIENT_END.y.toFloat()),
                )
                drawPath(bodyPath, brush = brush)
            } else {
                drawPath(bodyPath, color = ink)
            }
            for (i in layerPaths.indices) {
                drawPath(layerPaths[i].first, color = layerColors[i])
            }
        }
    }
}

/**
 * Bot 头像统一入口：设置了照片显示圆形照片，否则显示 DS-Bot 向量形象（按 botId / shape / color 确定）。
 */
@Composable
fun BotAvatar(
    look: AvatarShapes.Look?,
    photo: String? = look?.image,
    photoRef: String? = look?.imageRef,
    botId: String? = null,
    api: ManageApi? = null,
    size: Dp = 40.dp,
    modifier: Modifier = Modifier,
) {
    val bmp = rememberAvatarImage(photo, photoRef, botId = botId, api = api)
    if (bmp != null) {
        Image(
            bmp,
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = modifier.size(size).clip(CircleShape),
        )
    } else {
        val resolved = look ?: AvatarShapes.lookOf(botId = botId, avatar = null, color = null)
        AvatarMark(
            shape = resolved.shape,
            color = resolved.color,
            modifier = modifier.size(size),
        )
    }
}

/**
 * 群聊头像统一入口（与网页端 DS-Bot `.bt-cluster` 对齐）：
 * 群设置了照片时显示圆形群照片；否则将前 2 位成员的 DS-Bot 形象斜向叠放，无成员时回退首字圆底。
 */
@Composable
fun RoomAvatar(
    memberLooks: List<Pair<String, AvatarShapes.Look>>,
    name: String,
    photo: String? = null,
    photoRef: String? = null,
    roomId: String? = null,
    api: ManageApi? = null,
    size: Dp = 40.dp,
    modifier: Modifier = Modifier,
) {
    val bmp = rememberAvatarImage(photo, photoRef, roomId = roomId, api = api)
    if (bmp != null) {
        Image(
            bmp,
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = modifier.size(size).clip(CircleShape),
        )
        return
    }
    val shown = memberLooks.take(2)
    if (shown.isEmpty()) {
        Box(modifier = modifier.size(size), contentAlignment = Alignment.Center) {
            Surface(
                color = MaterialTheme.colorScheme.surfaceVariant,
                shape = CircleShape,
                modifier = Modifier.size(size),
            ) {}
            Text(
                name.take(1),
                style = MaterialTheme.typography.titleSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        return
    }
    if (shown.size == 1) {
        val (bid, look) = shown[0]
        BotAvatar(look = look, botId = bid, api = api, size = size, modifier = modifier)
        return
    }
    val piece = size * 0.64f
    val shift = size * 0.16f
    Box(modifier = modifier.size(size), contentAlignment = Alignment.Center) {
        BotAvatar(
            look = shown[0].second,
            botId = shown[0].first,
            api = api,
            size = piece,
            modifier = Modifier.offset(x = -shift, y = -shift * 0.6f),
        )
        BotAvatar(
            look = shown[1].second,
            botId = shown[1].first,
            api = api,
            size = piece,
            modifier = Modifier.offset(x = shift, y = shift * 0.6f),
        )
    }
}
