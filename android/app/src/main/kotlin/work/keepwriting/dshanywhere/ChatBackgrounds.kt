package work.keepwriting.dshanywhere

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.ShaderBrush
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.luminance
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import work.keepwriting.core.ChatBackground
import work.keepwriting.core.Json
import work.keepwriting.core.SecretsSettings

/**
 * 聊天背景取图与渲染（dsbot043-appearance）：
 * [BackgroundPictures] 经 ManageApi.read 只读通道按 id 拉取 background-picture（READS 白名单，
 * 只读宿主可读），解码降采样位图并按 id 进程内缓存（不落盘）；图片以内容 sha256 寻址、拉取幂等，
 * 内存缓存即可覆盖会话内切换。渲染对齐网页端三层绘制（client.js body::before/::after）：
 * paint（颜色/角度渐变/图片按 fit，模糊只影响图片层）→ 变暗遮罩（浅色白、深色黑，dim%）→
 * 主题面色遮罩（surface%，缺省 88）；失败或 null 降级为无图，不弹错误。
 */

/** 背景图进程内缓存：至多 4 张降采样位图；拉取在途去重，解码在单线程后台执行。 */
object BackgroundPictures {
    private const val MAX_ENTRIES = 4
    private const val MAX_DIMEN = 2048

    private val cache = object : LruCache<String, Bitmap>(MAX_ENTRIES) {
        override fun sizeOf(key: String, value: Bitmap): Int = 1
    }
    private val inFlight = HashMap<String, MutableList<(Bitmap?) -> Unit>>()
    private val io = java.util.concurrent.Executors.newSingleThreadExecutor { r -> Thread(r, "chat-bg-pictures").apply { isDaemon = true } }
    private val main = Handler(Looper.getMainLooper())

    fun cached(id: String): Bitmap? = cache.get(id)

    /** 拉取并解码一张背景图；结果回主线程，失败或不存在的 id 得 null（调用方降级为无图）。 */
    fun fetch(
        id: String,
        read: (endpoint: String, payload: String, cb: (work.keepwriting.core.DsbotApi.Result) -> Unit) -> Unit,
        onReady: (Bitmap?) -> Unit,
    ) {
        cached(id)?.let { onReady(it); return }
        val listeners = synchronized(inFlight) { inFlight.getOrPut(id) { mutableListOf() }.also { it.add(onReady) } }
        if (listeners.size > 1) return // 已有在途请求，等它分发
        read(ChatBackground.PICTURE, ChatBackground.Requests.picture(id)) { r ->
            val value = (r as? work.keepwriting.core.DsbotApi.Result.Ok)?.value
            val picture = ChatBackground.decodePicture(value)
            if (picture == null) {
                finish(id, null)
                return@read
            }
            io.execute {
                val bmp = decodeSampled(picture.image)
                main.post { finish(id, bmp) }
            }
        }
    }

    private fun finish(id: String, bmp: Bitmap?) {
        val listeners = synchronized(inFlight) { inFlight.remove(id) } ?: return
        if (bmp != null) cache.put(id, bmp)
        for (l in listeners) l(bmp)
    }

    /** dataURL base64 → 位图；按边界降采样到至多 2048px（12MB 上限图的内存峰值控制），失败返回 null。 */
    private fun decodeSampled(dataUrl: String): Bitmap? = runCatching {
        val comma = dataUrl.indexOf(",") + 1
        if (comma <= 0) return@runCatching null
        val bytes = Base64.decode(dataUrl.substring(comma), Base64.DEFAULT)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        var sample = 1
        while (bounds.outWidth / sample > MAX_DIMEN || bounds.outHeight / sample > MAX_DIMEN) sample *= 2
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
    }.getOrNull()
}

/**
 * 背景渲染层：绘制顺序对齐网页端——paint（含图片模糊）→ 变暗遮罩 → 主题面色遮罩。
 * [pictureOf] 为取图通道（无图或不可用时图片层不渲染）；surface 遮罩用当前 Material 主题背景色。
 */
@Composable
fun BoxScope.ChatBackgroundLayer(
    background: ChatBackground.Background,
    pictureOf: ((id: String, onReady: (ImageBitmap?) -> Unit) -> Unit)?,
) {
    when (val k = background.kind) {
        is ChatBackground.Kind.Color ->
            Box(modifier = Modifier.fillMaxSize().background(work.keepwriting.dshanywhere.ui.theme.fromRgb(k.color)))
        is ChatBackground.Kind.Gradient ->
            Box(
                modifier = Modifier.fillMaxSize().drawBehind {
                    val e = ChatBackground.gradientEnds(k.angle, size.width.toDouble(), size.height.toDouble())
                    drawRect(
                        Brush.linearGradient(
                            listOf(
                                work.keepwriting.dshanywhere.ui.theme.fromRgb(k.from),
                                work.keepwriting.dshanywhere.ui.theme.fromRgb(k.to),
                            ),
                            start = androidx.compose.ui.geometry.Offset(e[0].toFloat(), e[1].toFloat()),
                            end = androidx.compose.ui.geometry.Offset(e[2].toFloat(), e[3].toFloat()),
                        ),
                    )
                },
            )
        is ChatBackground.Kind.Image -> {
            var bmp by remember(k.id) { mutableStateOf<ImageBitmap?>(BackgroundPictures.cached(k.id)?.asImageBitmap()) }
            LaunchedEffect(k.id) {
                if (bmp == null && pictureOf != null) pictureOf(k.id) { b -> if (b != null) bmp = b }
            }
            val image = bmp
            if (image != null) {
                val blur = if (background.blur > 0) Modifier.blur(background.blur.dp) else Modifier
                when (k.fit) {
                    "tile" -> Box(
                        modifier = Modifier.fillMaxSize().then(blur).drawBehind {
                            val shader = android.graphics.BitmapShader(
                                image.asAndroidBitmap(),
                                android.graphics.Shader.TileMode.REPEAT,
                                android.graphics.Shader.TileMode.REPEAT,
                            )
                            drawRect(ShaderBrush(shader))
                        },
                    )
                    "contain" -> Image(image, contentDescription = null, contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize().then(blur))
                    else -> Image(image, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize().then(blur))
                }
            }
            // 取图失败或未回来：图片层不渲染（降级为无图），其余遮罩照旧——对齐 picture-failure-degrades
        }
    }
    // 变暗遮罩：浅色白、深色黑（veilColors），alpha = dim%
    if (background.dim > 0) {
        val darkNow = MaterialTheme.colorScheme.background.luminance() < 0.5f
        val veil = if (darkNow) Color.Black else Color.White
        Box(modifier = Modifier.fillMaxSize().background(veil.copy(alpha = background.dim / 100f)))
    }
    // 主题面色遮罩：surface%（缺省 88）——网页端 wash 层，消息内容浮于其上仍按主题配色
    val surface = (background.surface ?: ChatBackground.SURFACE_DEFAULT) / 100f
    Box(modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background.copy(alpha = surface)))
}

/**
 * 详情页「聊天背景」行（dsbot043-appearance）：显示当前背景摘要（自身背景，无则跟随团队），
 * 进入选择器可选颜色/渐变或清除；写经 set-chat-background 单次发出、在途禁用、失败显示服务端原因。
 * 0.4.3 之前远端不显示（isSupported 按 imageLimits 字段存在判定）；只读宿主禁用而背景渲染保留。
 */
@Composable
fun ChatBackgroundRow(
    state: Json.Value.Object?,
    botId: String?,
    roomId: String?,
    api: ManageApi,
) {
    if (!ChatBackground.isSupported(state)) return
    val own = remember(state, botId, roomId) { ChatBackground.own(state, botId, roomId) }
    val team = remember(state) { ChatBackground.team(state) }
    val readOnly = remember(state) { SecretsSettings.readOnlyReason(state) != null }
    val key = "chat-bg:${roomId ?: botId}"
    val busy = key in api.inFlight
    var open by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    ErrorLine(error) { error = null }
    ValueRow(
        label = tr("聊天背景", "Chat background"),
        value = own?.let(ChatBackground::summary)
            ?: if (team != null) tr("跟随团队", "Follow team") else tr("默认", "Default"),
        hint = if (own == null && team != null) {
            tr("未单独设置，使用团队背景（${ChatBackground.summary(team)}）。", "Not set for this chat; the team background applies (${ChatBackground.summary(team)}).")
        } else {
            null
        },
        enabled = !busy && !readOnly,
    ) { open = true }
    if (open) {
        ChatBackgroundPickerDialog(
            own = own,
            onClear = {
                open = false
                api.action(key, ChatBackground.SET, ChatBackground.Requests.setChat(botId, roomId, null), {}) { error = it }
            },
            onPick = { payload ->
                open = false
                api.action(key, ChatBackground.SET, ChatBackground.Requests.setChat(botId, roomId, payload), {}) { error = it }
            },
            onDismiss = { open = false },
        )
    }
}

/**
 * 背景选择器：颜色（#rrggbb）或渐变（双色 + 角度 0–359），本地按 cleanBackground 规则校验
 * （非法输入本地提示且不发送）；图片背景与模糊/变暗微调在电脑上的网页端操作。
 */
@Composable
private fun ChatBackgroundPickerDialog(
    own: ChatBackground.Background?,
    onPick: (String) -> Unit,
    onClear: () -> Unit,
    onDismiss: () -> Unit,
) {
    var mode by remember { mutableStateOf(if (own?.kind is ChatBackground.Kind.Gradient) "gradient" else "color") }
    var color by remember { mutableStateOf((own?.kind as? ChatBackground.Kind.Color)?.let { "#%06x".format(it.color) } ?: "") }
    var from by remember { mutableStateOf((own?.kind as? ChatBackground.Kind.Gradient)?.let { "#%06x".format(it.from) } ?: "") }
    var to by remember { mutableStateOf((own?.kind as? ChatBackground.Kind.Gradient)?.let { "#%06x".format(it.to) } ?: "") }
    var angle by remember { mutableStateOf(((own?.kind as? ChatBackground.Kind.Gradient)?.angle ?: ChatBackground.ANGLE_DEFAULT).toString()) }
    val colorOk = color.isNotBlank() && ChatBackground.parseHex(color) != null
    val fromOk = ChatBackground.parseHex(from) != null
    val toOk = ChatBackground.parseHex(to) != null
    val angleOk = ChatBackground.parseAngle(angle) != null
    val hexHint = tr("#rrggbb 颜色值", "A #rrggbb color")
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(tr("聊天背景", "Chat background")) },
        text = { Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
            Row {
                FilterChip(selected = mode == "color", onClick = { mode = "color" }, label = { Text(tr("颜色", "Color")) }, modifier = Modifier.padding(end = 4.dp))
                FilterChip(selected = mode == "gradient", onClick = { mode = "gradient" }, label = { Text(tr("渐变", "Gradient")) })
            }
            if (mode == "color") {
                OutlinedTextField(
                    value = color,
                    onValueChange = { color = it.take(7) },
                    label = { Text(tr("颜色", "Color")) },
                    singleLine = true,
                    isError = color.isNotBlank() && !colorOk,
                    supportingText = { Text(if (color.isNotBlank() && !colorOk) tr("须为 #rrggbb", "Must be #rrggbb") else hexHint) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii),
                    modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
                )
            } else {
                OutlinedTextField(value = from, onValueChange = { from = it.take(7) }, label = { Text(tr("起始色", "From")) }, singleLine = true,
                    isError = !fromOk, supportingText = { Text(if (!fromOk) tr("须为 #rrggbb", "Must be #rrggbb") else hexHint) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii), modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp))
                OutlinedTextField(value = to, onValueChange = { to = it.take(7) }, label = { Text(tr("结束色", "To")) }, singleLine = true,
                    isError = !toOk, supportingText = { Text(if (!toOk) tr("须为 #rrggbb", "Must be #rrggbb") else hexHint) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii), modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp))
                OutlinedTextField(value = angle, onValueChange = { angle = it.take(3) }, label = { Text(tr("角度", "Angle")) }, singleLine = true,
                    isError = !angleOk,
                    supportingText = { Text(tr("0–${ChatBackground.ANGLE_MAX}（0 向上，顺时针）", "0-${ChatBackground.ANGLE_MAX} (0 is up, clockwise)")) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp))
            }
            Text(
                tr("图片背景与模糊、变暗微调在电脑上的网页端设置。", "Picture backgrounds and blur/dim tuning are set in the web app on the computer."),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = 8.dp),
            )
        } },
        confirmButton = {
            TextButton(
                enabled = if (mode == "color") colorOk else fromOk && toOk && angleOk,
                onClick = {
                    if (mode == "color") {
                        ChatBackground.parseHex(color)?.let { onPick(ChatBackground.Requests.color(it)) }
                    } else {
                        val f = ChatBackground.parseHex(from)
                        val t = ChatBackground.parseHex(to)
                        val a = ChatBackground.parseAngle(angle)
                        if (f != null && t != null && a != null) onPick(ChatBackground.Requests.gradient(f, t, a))
                    }
                },
            ) { Text(tr("保存", "Save")) }
        },
        dismissButton = {
            Row {
                if (own != null) TextButton(onClick = onClear) { Text(tr("清除", "Clear")) }
                TextButton(onClick = onDismiss) { Text(tr("取消", "Cancel")) }
            }
        },
    )
}
