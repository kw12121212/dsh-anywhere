package work.keepwriting.dshanywhere

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.LruCache
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import work.keepwriting.core.ChatRender
import work.keepwriting.core.TeamHome
import work.keepwriting.dshanywhere.ui.theme.AppColors
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * 聊天页共用界面件（android-chat-polish）：时间分隔行、图片内联缩略图（经 ChatMedia preview 通道 +
 * attachmentId 缓存）、群聊发言者头像、附件底部面板与工具栏自绘图标（核心集缺失，按 DragHandleIcon
 * 先例自绘并带朗读名；tech 规则 android-icons-core-only 不引入 material-icons-extended）。
 */

/** 消息时间戳的本地显示（android-chat-polish）：今天 HH:mm，其余带日期，中英文跟随 tr。 */
fun formatChatTime(at: Long): String {
    val zone = ZoneId.systemDefault()
    val t = Instant.ofEpochMilli(at).atZone(zone)
    return if (t.toLocalDate() == java.time.LocalDate.now(zone)) {
        DateTimeFormatter.ofPattern("HH:mm", Locale.getDefault()).format(t)
    } else {
        val pattern = tr("M月d日 HH:mm", "MMM d · HH:mm")
        runCatching { DateTimeFormatter.ofPattern(pattern, Locale.getDefault()).format(t) }.getOrElse { DateTimeFormatter.ofPattern("MM-dd HH:mm", Locale.getDefault()).format(t) }
    }
}

/** 时间分隔行（android-chat-polish）：半透明 surface 胶囊承载 labelSmall 时间文本，插于超阈值相邻消息之间。 */
@Composable
fun ChatTimeSeparator(at: Long) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.Center,
    ) {
        Surface(
            color = MaterialTheme.colorScheme.surface.copy(alpha = 0.86f),
            shape = RoundedCornerShape(9999.dp),
        ) {
            Text(
                formatChatTime(at),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 3.dp),
            )
        }
    }
}

/** 进程内缩略图缓存（android-chat-polish）：按 attachmentId 缓存解码后的小图，容量按位图字节数计（上限 12MB）。 */
private object ChatThumbCache {
    private val cache = object : LruCache<String, Bitmap>(12 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap): Int = value.byteCount
    }
    fun get(id: String): Bitmap? = cache.get(id)
    fun put(id: String, bmp: Bitmap) = cache.put(id, bmp)
}

/** 字节 → ≤[maxW] 宽的位图（比例保持；解码失败返回 null）。 */
internal fun decodeThumb(bytes: ByteArray, maxW: Int = 480): Bitmap? = runCatching {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    var sample = 1
    while (bounds.outWidth / (sample * 2) >= maxW) sample *= 2
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
}.getOrNull()

/**
 * 图片消息内联缩略图（android-chat-polish）：attachmentRefJson 经 ChatMedia.image 取图——先 preview
 * 小图、宿主未声明 image-preview 能力时回退原图（字节仍降采样），data: URL 后台线程直解；按 attachmentId
 * 缓存。无取回通道/解码失败降级为文件名文本行；点按行为不变（[onOpen]）。[pageSessionId] 为条目未带
 * sessionId 时的兜底（对齐查看器的 image.sessionId ?: pageSessionId）。
 */
@Composable
fun ChatImageThumb(item: ChatRender.Item.Image, media: ChatMedia?, pageSessionId: String? = null, onOpen: () -> Unit) {
    val key = item.attachmentRefJson?.let { json ->
        runCatching {
            (work.keepwriting.core.Json.parse(json) as? work.keepwriting.core.Json.Value.Object)
                ?.members?.get("attachmentId") as? work.keepwriting.core.Json.Value.StringValue
        }.getOrNull()?.value
    }
    var bmp by remember(item.attachmentRefJson, item.ref) { mutableStateOf(key?.let(ChatThumbCache::get)) }
    val main = remember { Handler(Looper.getMainLooper()) }
    LaunchedEffect(item.attachmentRefJson, item.ref) {
        if (bmp != null) return@LaunchedEffect
        if (item.attachmentRefJson != null && media != null && key != null) {
            val sid = item.sessionId ?: pageSessionId ?: ""
            media.image(sid, item.attachmentRefJson!!, preview = true) { bytes ->
                // 宿主无 image-preview 能力时 preview 路径回 null：回退原图再降采样（评审修复）
                if (bytes == null) {
                    media.image(sid, item.attachmentRefJson!!, preview = false) { orig ->
                        val decoded = orig?.let(::decodeThumb)
                        if (decoded != null) ChatThumbCache.put(key, decoded)
                        if (decoded != null) main.post { bmp = decoded }
                    }
                } else {
                    val decoded = decodeThumb(bytes) // bytes 非空分支：直接降采样
                    if (decoded != null) ChatThumbCache.put(key, decoded)
                    if (decoded != null) main.post { bmp = decoded }
                }
            }
        } else if (item.ref?.startsWith("data:") == true) {
            // data: URL（mock 与内嵌形态）：解码挪到后台线程，避免大图卡主线程（评审修复）
            Thread {
                runCatching { Base64.decode(item.ref!!.substringAfter(','), Base64.DEFAULT) }.getOrNull()
                    ?.let(::decodeThumb)?.let { decoded ->
                        ChatThumbCache.put("data:${item.ref.hashCode()}", decoded)
                        main.post { bmp = decoded }
                    }
            }.apply { isDaemon = true }.start()
        }
    }
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 2.dp)) {
        val b = bmp
        if (b != null) {
            Image(
                b.asImageBitmap(),
                contentDescription = item.name ?: tr("图片", "Image"),
                contentScale = ContentScale.FillWidth,
                modifier = Modifier
                    .widthIn(max = 300.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .clickable(enabled = item.attachmentRefJson != null && media != null, onClick = onOpen),
            )
            item.name?.let { name ->
                Text(
                    name,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 2.dp, start = 4.dp),
                )
            }
        } else if (item.attachmentRefJson != null || item.ref != null) {
            Text(
                item.name ?: tr("图片", "Image"),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier
                    .clip(RoundedCornerShape(8.dp))
                    .clickable(enabled = item.attachmentRefJson != null && media != null, onClick = onOpen)
                    .padding(horizontal = 4.dp, vertical = 4.dp),
            )
        }
    }
}

/**
 * 群聊发言者头像（android-chat-polish）：条目有头像图片显示圆形头像，无图回退团队色圆底 + 名称首字符；
 * 与 speakerName 文字标识并存。用户自己发送的消息不显示（调用方控制）。
 */
@Composable
fun ChatSpeakerAvatar(entry: TeamHome.Entry?, name: String, colorKey: String?, api: ManageApi?) {
    val bmp = entry?.let { rememberAvatarImage(it.avatar, it.avatarRef, botId = it.id, api = api) }
    Box {
        Surface(
            color = entry?.color?.let { AppColors().bot(it) } ?: colorKey?.let { AppColors().bot(it) }
                ?: MaterialTheme.colorScheme.primary,
            shape = CircleShape,
            modifier = Modifier.size(28.dp),
        ) {}
        if (bmp != null) {
            Image(
                bmp,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.size(28.dp).clip(CircleShape),
            )
        } else {
            Text(
                name.take(1),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onPrimary,
                modifier = Modifier.align(Alignment.Center),
            )
        }
    }
}

/** 附件入口底部面板（android-chat-polish）：两页共享，替换原 AlertDialog；条目为图标 + 文案。 */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
fun ChatAttachSheet(
    onDismiss: () -> Unit,
    onPickPhoto: () -> Unit,
    onPickFile: () -> Unit,
    onTakePhoto: (() -> Unit)? = null,
) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        AttachRow(
            desc = tr("从相册选择图片", "Choose from photos"),
            icon = { tint -> GalleryIcon(tint) },
            onClick = { onDismiss(); onPickPhoto() },
        )
        if (onTakePhoto != null) {
            AttachRow(
                desc = tr("拍照", "Take photo"),
                icon = { tint -> CameraIcon(tint, desc = null) },
                onClick = { onDismiss(); onTakePhoto() },
            )
        }
        AttachRow(
            desc = tr("选择文件", "Choose file"),
            icon = { tint -> DocIcon(tint) },
            onClick = { onDismiss(); onPickFile() },
        )
        TextButton(
            onClick = onDismiss,
            modifier = Modifier.fillMaxWidth().padding(bottom = 18.dp),
        ) { Text(tr("取消", "Cancel")) }
    }
}

@Composable
private fun AttachRow(desc: String, icon: @Composable (Color) -> Unit, onClick: () -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 24.dp, vertical = 14.dp),
    ) {
        icon(MaterialTheme.colorScheme.onSurface)
        Spacer(Modifier.width(18.dp))
        Text(desc, style = MaterialTheme.typography.bodyLarge)
    }
}

// ---- 工具栏与面板自绘图标（核心集缺失；DragHandleIcon 先例） ----

/** 「新分段」：圆角对话块加一条横隔线，示意在对话中开新的一段。desc 为 null 时装饰性（相邻文字标签承载语义）。 */
@Composable
fun NewPartIcon(tint: Color, modifier: Modifier = Modifier, desc: String? = tr("新分段", "New part")) {
    Canvas(modifier = modifier.size(width = 20.dp, height = 18.dp).semantics { desc?.let { contentDescription = it } }) {
        val stroke = Stroke(width = 1.8.dp.toPx())
        val r = CornerRadius(4.dp.toPx())
        drawRoundRect(color = tint, cornerRadius = r, style = stroke)
        val y = size.height * 0.38f
        drawLine(tint, Offset(2.dp.toPx(), y), Offset(size.width - 2.dp.toPx(), y), strokeWidth = stroke.width)
    }
}

/** 「侧问」：对话气泡加向右的箭头，示意另起一条支线提问。 */
@Composable
fun SideChatIcon(tint: Color, modifier: Modifier = Modifier, desc: String = tr("侧问", "Side chat")) {
    Canvas(modifier = modifier.size(width = 20.dp, height = 18.dp).semantics { contentDescription = desc }) {
        val stroke = Stroke(width = 1.8.dp.toPx())
        val r = CornerRadius(4.dp.toPx())
        drawRoundRect(color = tint, topLeft = Offset.Zero, size = androidx.compose.ui.geometry.Size(size.width * 0.72f, size.height * 0.78f), cornerRadius = r, style = stroke)
        // 气泡尾
        drawLine(tint, Offset(size.width * 0.18f, size.height * 0.78f), Offset(size.width * 0.1f, size.height * 0.95f), strokeWidth = stroke.width)
        // 右侧箭头（支线）
        val y = size.height * 0.85f
        drawLine(tint, Offset(size.width * 0.55f, y), Offset(size.width - 1.dp.toPx(), y), strokeWidth = stroke.width)
        drawLine(tint, Offset(size.width - 3.5.dp.toPx(), y - 2.5.dp.toPx()), Offset(size.width - 1.dp.toPx(), y), strokeWidth = stroke.width)
        drawLine(tint, Offset(size.width - 3.5.dp.toPx(), y + 2.5.dp.toPx()), Offset(size.width - 1.dp.toPx(), y), strokeWidth = stroke.width)
    }
}

/** 「＋引用」：一对引号（双逗形），示意引用一条发言。 */
@Composable
fun QuoteIcon(tint: Color, modifier: Modifier = Modifier, desc: String = tr("引用", "Quote")) {
    Canvas(modifier = modifier.size(width = 18.dp, height = 16.dp).semantics { contentDescription = desc }) {
        val w = 2.4.dp.toPx()
        fun quote(x: Float) {
            drawLine(tint, Offset(x, 2.dp.toPx()), Offset(x, size.height * 0.55f), strokeWidth = w)
            drawLine(tint, Offset(x, size.height * 0.55f), Offset(x + 4.dp.toPx(), size.height * 0.55f), strokeWidth = w)
            drawLine(tint, Offset(x, size.height * 0.55f), Offset(x, size.height - 2.dp.toPx()), strokeWidth = w)
        }
        quote(2.dp.toPx())
        quote(size.width - 7.dp.toPx())
    }
}

/** 「相册图片」：相框 + 太阳 + 山。desc 为 null 时装饰性（相邻文字标签承载语义）。 */
@Composable
fun GalleryIcon(tint: Color, modifier: Modifier = Modifier, desc: String? = tr("图片", "Photo")) {
    Canvas(modifier = modifier.size(20.dp).semantics { desc?.let { contentDescription = it } }) {
        val stroke = Stroke(width = 1.8.dp.toPx())
        drawRoundRect(color = tint, cornerRadius = CornerRadius(3.dp.toPx()), style = stroke)
        drawCircle(tint, radius = 1.8.dp.toPx(), center = Offset(size.width * 0.32f, size.height * 0.32f))
        drawLine(tint, Offset(size.width * 0.15f, size.height * 0.78f), Offset(size.width * 0.45f, size.height * 0.45f), strokeWidth = stroke.width)
        drawLine(tint, Offset(size.width * 0.45f, size.height * 0.45f), Offset(size.width * 0.68f, size.height * 0.68f), strokeWidth = stroke.width)
        drawLine(tint, Offset(size.width * 0.58f, size.height * 0.78f), Offset(size.width * 0.85f, size.height * 0.48f), strokeWidth = stroke.width)
    }
}

/** 「拍照」：相机机身 + 镜头。desc 为 null 时装饰性（相邻文字标签承载语义）。 */
@Composable
fun CameraIcon(tint: Color, modifier: Modifier = Modifier, desc: String? = tr("拍照", "Camera")) {
    Canvas(modifier = modifier.size(20.dp).semantics { desc?.let { contentDescription = it } }) {
        val stroke = Stroke(width = 1.8.dp.toPx())
        drawRoundRect(color = tint, topLeft = Offset(0f, size.height * 0.22f), size = androidx.compose.ui.geometry.Size(size.width, size.height * 0.7f), cornerRadius = CornerRadius(3.dp.toPx()), style = stroke)
        drawLine(tint, Offset(size.width * 0.32f, size.height * 0.22f), Offset(size.width * 0.42f, size.height * 0.08f), strokeWidth = stroke.width)
        drawLine(tint, Offset(size.width * 0.42f, size.height * 0.08f), Offset(size.width * 0.58f, size.height * 0.08f), strokeWidth = stroke.width)
        drawLine(tint, Offset(size.width * 0.58f, size.height * 0.08f), Offset(size.width * 0.68f, size.height * 0.22f), strokeWidth = stroke.width)
        drawCircle(tint, radius = size.minDimension * 0.18f, center = Offset(size.width * 0.5f, size.height * 0.58f), style = stroke)
    }
}

/** 「文件」：页形（折角）+ 两行文字。desc 为 null 时装饰性（相邻文字标签承载语义）。 */
@Composable
fun DocIcon(tint: Color, modifier: Modifier = Modifier, desc: String? = tr("文件", "File")) {
    Canvas(modifier = modifier.size(18.dp).semantics { desc?.let { contentDescription = it } }) {
        val stroke = Stroke(width = 1.8.dp.toPx())
        val fold = size.width * 0.32f
        // 页轮廓（折角在右上）
        val path = androidx.compose.ui.graphics.Path().apply {
            moveTo(0f, 0f)
            lineTo(size.width - fold, 0f)
            lineTo(size.width, fold)
            lineTo(size.width, size.height)
            lineTo(0f, size.height)
            close()
        }
        drawPath(path, tint, style = stroke)
        drawLine(tint, Offset(size.width - fold, 0f), Offset(size.width - fold, fold), strokeWidth = stroke.width)
        drawLine(tint, Offset(size.width * 0.22f, size.height * 0.5f), Offset(size.width * 0.78f, size.height * 0.5f), strokeWidth = stroke.width)
        drawLine(tint, Offset(size.width * 0.22f, size.height * 0.74f), Offset(size.width * 0.6f, size.height * 0.74f), strokeWidth = stroke.width)
    }
}
