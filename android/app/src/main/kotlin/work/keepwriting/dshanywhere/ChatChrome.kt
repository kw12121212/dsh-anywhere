package work.keepwriting.dshanywhere

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.LruCache
import androidx.compose.foundation.BorderStroke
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
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.IconButton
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
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import work.keepwriting.core.AvatarShapes
import work.keepwriting.core.ChatRender
import work.keepwriting.core.TeamHome
import work.keepwriting.dshanywhere.ui.theme.AppColors
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * 聊天页共用界面件（对齐 DS-Bot 现代视觉）：时间分隔行、图片内联缩略图、
 * 群聊发言者 DS-Bot 形象头像、流内活动指示行、顶部「加载更早」胶囊、附件底部面板与自绘图标。
 */

/** 消息时间戳的本地显示：今天 HH:mm，其余带日期，中英文跟随 tr。 */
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

/** 时间分隔行（对齐网页端 `.bt-time`）：居中弱化时间标签，有背景图时垫轻量半透明胶囊保证可读。 */
@Composable
fun ChatTimeSeparator(at: Long, hasBackground: Boolean = false) {
    val colors = AppColors()
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.Center,
    ) {
        if (hasBackground) {
            Surface(
                color = MaterialTheme.colorScheme.surface.copy(alpha = 0.84f),
                shape = RoundedCornerShape(9999.dp),
            ) {
                Text(
                    formatChatTime(at),
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.inkMuted,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 3.dp),
                )
            }
        } else {
            Text(
                formatChatTime(at),
                style = MaterialTheme.typography.labelSmall,
                color = colors.inkMuted,
            )
        }
    }
}

/** 列表顶部「加载更早 / 已到最早」胶囊行（私聊与群聊共享）。 */
@Composable
fun ChatEarlierHeader(
    canLoadEarlier: Boolean,
    loadingEarlier: Boolean,
    onLoadEarlier: () -> Unit,
) {
    val colors = AppColors()
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp),
    ) {
        if (canLoadEarlier) {
            Surface(
                onClick = onLoadEarlier,
                enabled = !loadingEarlier,
                color = colors.subtleFill,
                shape = RoundedCornerShape(9999.dp),
                border = BorderStroke(1.dp, colors.hairline),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                ) {
                    if (loadingEarlier) {
                        CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(14.dp))
                    }
                    Text(
                        if (loadingEarlier) tr("加载中…", "Loading…") else tr("加载更早消息", "Load earlier"),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        } else {
            Text(
                tr("已到最早", "Reached the beginning"),
                style = MaterialTheme.typography.labelSmall,
                color = colors.inkMuted,
            )
        }
    }
}

/**
 * 消息流内的实时活动行（对齐网页端 `.bt-typing`）：位于最新消息下方（反向列表紧邻底部锚点），
 * 显示成员 DS-Bot 形象头像 + 轻量思考条 + 当前工作短语，不再把状态堆在聊天顶部占地方。
 * [onStop] 非空时行尾显示停止键（群聊页只对在本群工作的成员传入；私聊的停止在输入卡上，不传）。
 */
@Composable
fun ChatActivityStreamRow(
    phrase: String?,
    avatarLook: AvatarShapes.Look? = null,
    avatarBotId: String? = null,
    api: ManageApi? = null,
    modifier: Modifier = Modifier,
    onStop: (() -> Unit)? = null,
    stopping: Boolean = false,
    memberName: String = "",
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = if (onStop != null) 2.dp else 8.dp),
    ) {
        if (avatarLook != null || avatarBotId != null) {
            BotAvatar(look = avatarLook, botId = avatarBotId, api = api, size = 24.dp)
        }
        WorkPhraseLine(phrase = phrase, modifier = Modifier.weight(1f))
        if (onStop != null) {
            ActivityStopButton(
                desc = tr("停止", "Stop") + " · " + memberName,
                stopping = stopping,
                onClick = onStop,
            )
        }
    }
}

/**
 * 成员活动行的停止键（fix-room-stop-entries）：对齐网页端成员条的 Stop。IconButton 保证触控区不小于 48dp，
 * 视觉为细描边圆底内的自绘方块（icons-core-only）；请求进行中禁用并显示进度环。
 */
@Composable
private fun ActivityStopButton(desc: String, stopping: Boolean, onClick: () -> Unit) {
    val colors = AppColors()
    IconButton(
        onClick = onClick,
        enabled = !stopping,
        modifier = Modifier.semantics { contentDescription = desc },
    ) {
        Surface(
            color = colors.subtleFill,
            shape = CircleShape,
            border = BorderStroke(1.dp, colors.hairline),
            modifier = Modifier.size(30.dp),
        ) {
            Box(contentAlignment = Alignment.Center) {
                if (stopping) {
                    CircularProgressIndicator(strokeWidth = 2.dp, color = colors.inkMuted, modifier = Modifier.size(14.dp))
                } else {
                    Canvas(modifier = Modifier.size(12.dp)) {
                        drawRoundRect(colors.inkMuted, cornerRadius = CornerRadius(2.dp.toPx()))
                    }
                }
            }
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

internal fun decodeThumb(bytes: ByteArray, maxW: Int = 480): Bitmap? = runCatching {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    var sample = 1
    while (bounds.outWidth / (sample * 2) >= maxW) sample *= 2
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
}.getOrNull()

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
                if (bytes == null) {
                    media.image(sid, item.attachmentRefJson!!, preview = false) { orig ->
                        val decoded = orig?.let(::decodeThumb)
                        if (decoded != null) ChatThumbCache.put(key, decoded)
                        if (decoded != null) main.post { bmp = decoded }
                    }
                } else {
                    val decoded = decodeThumb(bytes)
                    if (decoded != null) ChatThumbCache.put(key, decoded)
                    if (decoded != null) main.post { bmp = decoded }
                }
            }
        } else if (item.ref?.startsWith("data:") == true) {
            Thread {
                runCatching { Base64.decode(item.ref!!.substringAfter(','), Base64.DEFAULT) }.getOrNull()
                    ?.let(::decodeThumb)?.let { decoded ->
                        ChatThumbCache.put("data:${item.ref.hashCode()}", decoded)
                        main.post { bmp = decoded }
                    }
            }.apply { isDaemon = true }.start()
        }
    }
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 3.dp)) {
        val b = bmp
        if (b != null) {
            Image(
                b.asImageBitmap(),
                contentDescription = item.name ?: tr("图片", "Image"),
                contentScale = ContentScale.FillWidth,
                modifier = Modifier
                    .widthIn(max = 300.dp)
                    .clip(RoundedCornerShape(14.dp))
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

/** 群聊发言者头像：有照片显示照片，否则显示 DS-Bot 形象头像（替代纯色首字圆）。 */
@Composable
fun ChatSpeakerAvatar(entry: TeamHome.Entry?, name: String, colorKey: String?, api: ManageApi?, botId: String? = entry?.id) {
    val look = entry?.look ?: AvatarShapes.lookOf(botId = botId ?: name, avatar = null, color = colorKey)
    BotAvatar(
        look = look,
        photo = entry?.avatar,
        photoRef = entry?.avatarRef,
        botId = botId,
        api = api,
        size = 28.dp,
    )
}

/** 附件与快捷操作底部面板（私聊与群聊共享）。 */
@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
fun ChatAttachSheet(
    onDismiss: () -> Unit,
    onPickPhoto: () -> Unit,
    onPickFile: () -> Unit,
    onTakePhoto: (() -> Unit)? = null,
    onQuoteChat: (() -> Unit)? = null,
) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        AttachRow(
            desc = tr("从相册选择图片", "Choose from photos"),
            icon = { tint -> GalleryIcon(tint, desc = null) },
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
            icon = { tint -> DocIcon(tint, desc = null) },
            onClick = { onDismiss(); onPickFile() },
        )
        if (onQuoteChat != null) {
            AttachRow(
                desc = tr("引用一个聊天", "Quote a chat"),
                icon = { tint -> QuoteIcon(tint, desc = null) },
                onClick = { onDismiss(); onQuoteChat() },
            )
        }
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

// ---- 工具栏与面板自绘图标（核心集缺失；icons-core-only） ----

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

@Composable
fun SideChatIcon(tint: Color, modifier: Modifier = Modifier, desc: String = tr("侧问", "Side chat")) {
    Canvas(modifier = modifier.size(width = 20.dp, height = 18.dp).semantics { contentDescription = desc }) {
        val stroke = Stroke(width = 1.8.dp.toPx())
        val r = CornerRadius(4.dp.toPx())
        drawRoundRect(color = tint, topLeft = Offset.Zero, size = androidx.compose.ui.geometry.Size(size.width * 0.72f, size.height * 0.78f), cornerRadius = r, style = stroke)
        drawLine(tint, Offset(size.width * 0.18f, size.height * 0.78f), Offset(size.width * 0.1f, size.height * 0.95f), strokeWidth = stroke.width)
        val y = size.height * 0.85f
        drawLine(tint, Offset(size.width * 0.55f, y), Offset(size.width - 1.dp.toPx(), y), strokeWidth = stroke.width)
        drawLine(tint, Offset(size.width - 3.5.dp.toPx(), y - 2.5.dp.toPx()), Offset(size.width - 1.dp.toPx(), y), strokeWidth = stroke.width)
        drawLine(tint, Offset(size.width - 3.5.dp.toPx(), y + 2.5.dp.toPx()), Offset(size.width - 1.dp.toPx(), y), strokeWidth = stroke.width)
    }
}

@Composable
fun QuoteIcon(tint: Color, modifier: Modifier = Modifier, desc: String? = tr("引用", "Quote")) {
    Canvas(modifier = modifier.size(width = 18.dp, height = 16.dp).semantics { desc?.let { contentDescription = it } }) {
        val stroke = Stroke(width = 1.8.dp.toPx())
        fun comma(x: Float) {
            drawCircle(tint, radius = 2.6.dp.toPx(), center = Offset(x + 2.6.dp.toPx(), 5.dp.toPx()), style = stroke)
            drawLine(tint, Offset(x + 4.8.dp.toPx(), 6.8.dp.toPx()), Offset(x + 2.4.dp.toPx(), 12.5.dp.toPx()), strokeWidth = stroke.width)
        }
        comma(1.dp.toPx())
        comma(size.width - 7.5.dp.toPx())
    }
}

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

@Composable
fun DocIcon(tint: Color, modifier: Modifier = Modifier, desc: String? = tr("文件", "File")) {
    Canvas(modifier = modifier.size(18.dp).semantics { desc?.let { contentDescription = it } }) {
        val stroke = Stroke(width = 1.8.dp.toPx())
        val fold = size.width * 0.32f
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

/** 在线刷新失败或缓存回退仍显示缓存内容时的内联提示与重试（all-platform-chat-cache-first）：不占屏、不进列表滚动区。 */
@Composable
internal fun SyncFailedNotice(onRetry: () -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            tr("同步失败，正在显示缓存内容", "Sync failed, showing cached content"),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.error,
            maxLines = 2,
            modifier = Modifier.weight(1f).semantics {
                contentDescription = tr("同步失败，正在显示缓存内容", "Sync failed, showing cached content")
            },
        )
        TextButton(onClick = onRetry) {
            Text(tr("重试", "Retry"))
        }
    }
}
