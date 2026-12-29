package work.keepwriting.dshanywhere

import android.util.LruCache
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.withTimeoutOrNull
import work.keepwriting.core.MarkdownParse.InlineKind
import work.keepwriting.core.MarkdownParse.InlinePart
import work.keepwriting.core.MarkdownParse.MdBlock
import work.keepwriting.dshanywhere.ui.theme.AppColors
import work.keepwriting.dshanywhere.ui.theme.readableAccentOn
import kotlin.time.TimeSource

/**
 * Markdown 块级解析 LRU 缓存：避免列表滚动重组或流式期间重复解析同一段 Markdown，
 * 与 macOS 端缓存策略一致，确保长对话滑动帧率稳定。
 */
private object MarkdownBlockCache {
    private val cache = LruCache<String, List<MdBlock>>(256)

    fun parse(markdown: String): List<MdBlock> {
        if (markdown.length > 16_000) return work.keepwriting.core.MarkdownParse.parseBlocks(markdown)
        cache.get(markdown)?.let { return it }
        val parsed = work.keepwriting.core.MarkdownParse.parseBlocks(markdown)
        cache.put(markdown, parsed)
        return parsed
    }
}

/**
 * 轻量 Markdown 渲染（对齐 DS-Bot 网页端排版节奏）：
 * 块间舒适间距、悬挂缩进列表、带复制栏与横向滚动的圆角代码块、带底色胶囊的行内代码、
 * 细边框圆角表格与可点/长按打开方式的链接。解析在 core 的 MarkdownParse 并经进程内 LRU 缓存。
 */
@Composable
fun MarkdownText(
    markdown: String,
    onCopyBlock: ((String) -> Unit)? = null,
    /** 链接打开回调：[chooser] 为 false 走默认应用，true 时由上层弹「选择打开方式」。 */
    onOpenLink: ((url: String, chooser: Boolean) -> Unit)? = null,
    /** 列表标记的弱化色：缺省取主题 inkMuted；压在用户气泡底上时由气泡改传气泡内容色以保证对比度。 */
    muted: Color = AppColors().inkMuted,
    /**
     * 代码块所在的父表面色：代码块底色是半透明叠层，要先与它合成出实际底色，才能为标题 / 复制按钮选出可读的黑或白。
     * 缺省取 surface；压在气泡底上时由气泡改传气泡所在表面。
     */
    surface: Color = MaterialTheme.colorScheme.surface,
) {
    val blocks = rememberBlocks(markdown)
    Column {
        blocks.forEachIndexed { idx, block ->
            if (idx > 0) {
                val gap = when {
                    block is MdBlock.Heading -> 10.dp
                    blocks[idx - 1] is MdBlock.Heading -> 5.dp
                    block is MdBlock.Bullet && blocks[idx - 1] is MdBlock.Bullet -> 4.dp
                    block is MdBlock.Ordered && blocks[idx - 1] is MdBlock.Ordered -> 4.dp
                    block is MdBlock.Task && blocks[idx - 1] is MdBlock.Task -> 4.dp
                    block is MdBlock.Code || blocks[idx - 1] is MdBlock.Code -> 8.dp
                    block is MdBlock.Table || blocks[idx - 1] is MdBlock.Table -> 8.dp
                    else -> 6.dp
                }
                Spacer(Modifier.height(gap))
            }
            when (block) {
                is MdBlock.Heading -> InlineText(
                    block.parts,
                    onOpenLink,
                    style = when (block.level) {
                        1 -> MaterialTheme.typography.titleLarge
                        2 -> MaterialTheme.typography.titleMedium
                        else -> MaterialTheme.typography.titleSmall
                    },
                    outer = SpanStyle(fontWeight = FontWeight.SemiBold),
                )
                is MdBlock.Bullet -> ListItemRow(marker = "•", muted = muted) {
                    InlineText(block.parts, onOpenLink)
                }
                is MdBlock.Ordered -> ListItemRow(marker = "${block.index}.", muted = muted) {
                    InlineText(block.parts, onOpenLink)
                }
                is MdBlock.Task -> ListItemRow(marker = if (block.checked) "☑" else "☐", muted = muted) {
                    InlineText(block.parts, onOpenLink)
                }
                is MdBlock.Code -> MdCodeBlock(block.code, onCopyBlock, muted = muted, surface = surface)
                is MdBlock.Table -> MdTable(block, onOpenLink, onCopyBlock, surface = surface)
                is MdBlock.Paragraph -> InlineText(block.parts, onOpenLink)
                is MdBlock.Image -> MdImage(block)
            }
        }
    }
}

@Composable
private fun ListItemRow(marker: String, muted: Color, content: @Composable () -> Unit) {
    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
        Text(
            marker,
            style = MaterialTheme.typography.bodyMedium,
            color = muted,
            modifier = Modifier.padding(end = 6.dp),
        )
        Box(modifier = Modifier.weight(1f)) { content() }
    }
}

@Composable
private fun MdCodeBlock(code: String, onCopyBlock: ((String) -> Unit)?, muted: Color, surface: Color) {
    val colors = AppColors()
    // 标题与复制按钮：按代码块底色压在父表面后的实际底色取纯黑 / 纯白里对比度更高者，任意主题 / 明暗都 ≥ 4.5
    // （强调色在十档里 8 档 < 4.5，mono 两档与气泡同色只剩 1.00）。
    val codeInk = pixelAccentInk(colors.codeBg.compositeOver(surface))
    Surface(
        color = colors.codeBg,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, colors.hairline),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column {
            if (onCopyBlock != null) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 10.dp, end = 6.dp, top = 4.dp, bottom = 2.dp),
                ) {
                    Text(
                        tr("代码", "Code"),
                        style = MaterialTheme.typography.labelSmall,
                        color = codeInk,
                    )
                    Text(
                        tr("复制", "Copy"),
                        style = MaterialTheme.typography.labelSmall,
                        color = codeInk,
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .clickable { onCopyBlock(code) }
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                    )
                }
                HorizontalDivider(thickness = 0.5.dp, color = colors.hairline)
            }
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 10.dp, vertical = 8.dp),
            ) {
                Text(
                    code,
                    style = MaterialTheme.typography.bodySmall.copy(
                        fontFamily = FontFamily.Monospace,
                        fontSize = 12.5.sp,
                        lineHeight = 18.sp,
                    ),
                )
            }
        }
    }
}

@Composable
private fun MdTable(table: MdBlock.Table, onOpenLink: ((String, Boolean) -> Unit)?, onCopy: ((String) -> Unit)?, surface: Color) {
    val colors = AppColors()
    // 「复制表格」「展开」压在气泡表面上，强调色在十档里 8 档 < 4.5（mono 两档与气泡同色只剩 1.00）：按所在表面换成可读的强调色。
    val actionInk = readableAccentOn(MaterialTheme.colorScheme.primary, surface)
    // 展开弹窗铺满整屏，底色是 surface 而不是气泡底。
    val dialogInk = readableAccentOn(MaterialTheme.colorScheme.primary, MaterialTheme.colorScheme.surface)
    val widths = remember(table) { columnWidths(table) }
    var expanded by remember { mutableStateOf(false) }
    Surface(
        color = Color.Transparent,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, colors.hairline),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
                val minTableWidth = maxWidth
                Box(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
                    TableGrid(table, widths, onOpenLink, minWidth = minTableWidth)
                }
            }
            HorizontalDivider(thickness = 0.5.dp, color = colors.hairline)
            Row(
                horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.End),
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 2.dp),
            ) {
                if (onCopy != null) {
                    Text(
                        tr("复制表格", "Copy table"),
                        style = MaterialTheme.typography.labelSmall,
                        color = actionInk,
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .clickable { onCopy(work.keepwriting.core.MarkdownParse.tsv(table)) }
                            .padding(horizontal = 8.dp, vertical = 5.dp),
                    )
                }
                Text(
                    tr("展开", "Expand"),
                    style = MaterialTheme.typography.labelSmall,
                    color = actionInk,
                    modifier = Modifier
                        .clip(RoundedCornerShape(6.dp))
                        .clickable { expanded = true }
                        .padding(horizontal = 8.dp, vertical = 5.dp),
                )
            }
        }
    }
    if (expanded) {
        Dialog(onDismissRequest = { expanded = false }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
            Surface(modifier = Modifier.fillMaxSize()) {
                Column(modifier = Modifier.fillMaxSize().systemBarsPadding()) {
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                        if (onCopy != null) TextButton(onClick = { onCopy(work.keepwriting.core.MarkdownParse.tsv(table)) }, colors = ButtonDefaults.textButtonColors(contentColor = dialogInk)) { Text(tr("复制表格", "Copy table")) }
                        TextButton(onClick = { expanded = false }, colors = ButtonDefaults.textButtonColors(contentColor = dialogInk)) { Text(tr("关闭", "Close")) }
                    }
                    Box(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).horizontalScroll(rememberScrollState()).padding(12.dp)) {
                        TableGrid(table, widths, onOpenLink)
                    }
                }
            }
        }
    }
}

@Composable
private fun TableGrid(
    table: MdBlock.Table,
    widths: List<androidx.compose.ui.unit.Dp>,
    onOpenLink: ((String, Boolean) -> Unit)?,
    minWidth: androidx.compose.ui.unit.Dp = 0.dp,
) {
    val colors = AppColors()
    val contentWidth = widths.fold(0.dp) { a, b -> a + b } + 16.dp
    val gridWidth = maxOf(contentWidth, minWidth)
    Column(modifier = Modifier.widthIn(min = gridWidth)) {
        Row(modifier = Modifier.width(gridWidth).background(colors.codeBg).padding(horizontal = 8.dp, vertical = 6.dp)) {
            table.header.forEachIndexed { i, cell ->
                InlineText(
                    cell,
                    onOpenLink,
                    style = MaterialTheme.typography.labelMedium,
                    outer = SpanStyle(fontWeight = FontWeight.SemiBold),
                    modifier = Modifier.width(widths.getOrElse(i) { 64.dp }).padding(end = 8.dp),
                )
            }
        }
        HorizontalDivider(modifier = Modifier.width(gridWidth), thickness = 0.5.dp, color = colors.hairline)
        table.rows.forEachIndexed { r, row ->
            Row(modifier = Modifier.width(gridWidth).padding(horizontal = 8.dp, vertical = 5.dp)) {
                row.forEachIndexed { i, cell ->
                    InlineText(
                        cell,
                        onOpenLink,
                        style = MaterialTheme.typography.bodySmall,
                        modifier = Modifier.width(widths.getOrElse(i) { 64.dp }).padding(end = 8.dp),
                    )
                }
            }
            if (r != table.rows.lastIndex) {
                HorizontalDivider(modifier = Modifier.width(gridWidth), thickness = 0.5.dp, color = colors.hairline)
            }
        }
    }
}

private fun columnWidths(table: MdBlock.Table): List<androidx.compose.ui.unit.Dp> =
    columnWeights(table).map { (it * 8.5f + 12f).coerceIn(56f, 240f).dp }

val LocalMarkdownImageLoader = androidx.compose.runtime.staticCompositionLocalOf<((String, (ByteArray?) -> Unit) -> Unit)?> { null }

@Composable
private fun MdImage(block: MdBlock.Image) {
    val loader = LocalMarkdownImageLoader.current
    var attempt by remember(block.src) { mutableStateOf(0) }
    var bitmap by remember(block.src) { mutableStateOf<android.graphics.Bitmap?>(null) }
    var failed by remember(block.src) { mutableStateOf(false) }
    val main = remember { android.os.Handler(android.os.Looper.getMainLooper()) }
    androidx.compose.runtime.LaunchedEffect(block.src, attempt) {
        failed = false
        if (loader == null) {
            failed = true
            return@LaunchedEffect
        }
        loader(block.src) { bytes ->
            val bmp = bytes?.let { decodeSampled(it, 1080) }
            main.post { if (bmp != null) bitmap = bmp else failed = true }
        }
    }
    val bmp = bitmap
    when {
        bmp != null -> androidx.compose.foundation.Image(
            bitmap = bmp.asImageBitmap(),
            contentDescription = block.alt.ifEmpty { tr("图片", "Image") },
            contentScale = androidx.compose.ui.layout.ContentScale.Fit,
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(max = 240.dp)
                .padding(vertical = 4.dp)
                .clip(RoundedCornerShape(10.dp)),
        )
        failed && loader == null -> Text(block.alt.ifEmpty { block.src.substringAfterLast('/') }, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        failed -> Text(
            block.alt.ifEmpty { block.src.substringAfterLast('/') } + tr("（取不到，点按重试）", " (unavailable, tap to retry)"),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.clickable { attempt++ }.padding(vertical = 4.dp),
        )
        else -> Text(tr("图片加载中…", "Loading image…"), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(vertical = 4.dp))
    }
}

private fun decodeSampled(bytes: ByteArray, maxSide: Int): android.graphics.Bitmap? {
    val bounds = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
    android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    var sample = 1
    while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= maxSide) sample *= 2
    return android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size, android.graphics.BitmapFactory.Options().apply { inSampleSize = sample })
}

private fun columnWeights(table: MdBlock.Table): List<Float> {
    val columns = maxOf(table.header.size, table.rows.maxOfOrNull { it.size } ?: 0)
    return (0 until columns).map { i ->
        val widths = sequenceOf(table.header.getOrNull(i)) + table.rows.asSequence().map { it.getOrNull(i) }
        val widest = widths.filterNotNull().maxOfOrNull { parts ->
            parts.sumOf { p -> p.text.sumOf { ch -> if (isWideChar(ch)) 2L else 1L } }
        } ?: 1L
        widest.coerceIn(2L, 48L).toFloat()
    }
}

private fun isWideChar(c: Char): Boolean = Character.UnicodeScript.of(c.code) in WIDE_SCRIPTS

private val WIDE_SCRIPTS = setOf(
    Character.UnicodeScript.HAN,
    Character.UnicodeScript.HANGUL,
    Character.UnicodeScript.HIRAGANA,
    Character.UnicodeScript.KATAKANA,
)

private const val LINK_LONG_PRESS_MS = 350L

object LinkLongPress {
    private var at = 0L

    fun mark() {
        at = android.os.SystemClock.uptimeMillis()
    }

    fun recent(): Boolean = android.os.SystemClock.uptimeMillis() - at < 1500
}

private const val LINK_HIT_SLACK = 8f

@Composable
private fun InlineText(
    parts: List<InlinePart>,
    onOpenLink: ((String, Boolean) -> Unit)?,
    style: androidx.compose.ui.text.TextStyle = MaterialTheme.typography.bodyMedium,
    outer: SpanStyle? = null,
    modifier: Modifier = Modifier,
) {
    val styled = parts
    val colors = AppColors()
    val linkColor = colors.semantic.link
    // 像素主题下链接带底色（不裸放在气泡底板上）；经典界面为 null，等同不设背景
    val linkBackground = LocalPixelLinkBackground.current
    val inlineCodeBg = LocalContentColor.current.copy(alpha = 0.07f)
    if (onOpenLink == null) {
        Text(buildAnnotatedString(styled, null, outer, linkColor, linkBackground, inlineCodeBg), style = style, modifier = modifier)
        return
    }
    val haptic = LocalHapticFeedback.current
    var linkRects by remember { mutableStateOf<List<Pair<Rect, String>>>(emptyList()) }
    Text(
        buildAnnotatedString(styled, { url -> linkAnnotation(url, linkColor, linkBackground) { onOpenLink(url, false) } }, outer, linkColor, linkBackground, inlineCodeBg),
        style = style,
        onTextLayout = { layout ->
            linkRects = linkRanges(styled).mapNotNull { (s, e, url) ->
                rangeRect(layout, s, e)?.let { it to url }
            }
        },
        modifier = (
            if (styled.any { it.kind == InlineKind.LINK }) Modifier.linkLongPress(
                onLongPress = { pos ->
                    val url = linkRects.firstOrNull { it.first.inflate(LINK_HIT_SLACK).contains(pos) }?.second
                    if (url != null) {
                        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
                        LinkLongPress.mark()
                        onOpenLink(url, true)
                    }
                    url != null
                },
            ) else Modifier
            ) then modifier,
    )
}

private fun rangeRect(layout: androidx.compose.ui.text.TextLayoutResult, s: Int, e: Int): Rect? {
    var out: Rect? = null
    for (i in s until e.coerceAtMost(layout.layoutInput.text.length)) {
        val b = runCatching { layout.getBoundingBox(i) }.getOrNull() ?: continue
        val cur = out
        out = if (cur == null) b else Rect(
            minOf(cur.left, b.left), minOf(cur.top, b.top),
            maxOf(cur.right, b.right), maxOf(cur.bottom, b.bottom),
        )
    }
    return out
}

private fun Modifier.linkLongPress(onLongPress: (Offset) -> Boolean): Modifier = pointerInput(Unit) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        val start = down.position
        val startAt = TimeSource.Monotonic.markNow()
        var fired = false
        while (true) {
            val remaining = LINK_LONG_PRESS_MS - startAt.elapsedNow().inWholeMilliseconds
            val event = if (remaining > 0) withTimeoutOrNull(remaining) {
                awaitPointerEvent(PointerEventPass.Initial)
            } else null
            if (event == null) {
                if (!fired) {
                    fired = true
                    if (!onLongPress(start)) return@awaitEachGesture
                }
                while (true) {
                    val ev = awaitPointerEvent(PointerEventPass.Initial)
                    val change = ev.changes.firstOrNull { it.id == down.id } ?: continue
                    change.consume()
                    if (!change.pressed) return@awaitEachGesture
                }
            }
            val change = event.changes.firstOrNull { it.id == down.id } ?: continue
            when {
                !change.pressed -> return@awaitEachGesture
                event.type == PointerEventType.Move && !fired &&
                    (change.position - start).getDistance() > viewConfiguration.touchSlop * 4 ->
                    return@awaitEachGesture
            }
        }
    }
}

private fun linkRanges(parts: List<InlinePart>): List<Triple<Int, Int, String>> {
    val out = mutableListOf<Triple<Int, Int, String>>()
    var cursor = 0
    for (p in parts) {
        val url = p.url
        if (p.kind == InlineKind.LINK && url != null) out.add(Triple(cursor, cursor + p.text.length, url))
        cursor += p.text.length
    }
    return out
}

private fun linkAnnotation(url: String, linkColor: Color, linkBackground: Color?, onClick: () -> Unit): LinkAnnotation.Clickable {
    val style = SpanStyle(color = linkColor, background = linkBackground ?: Color.Unspecified)
    return LinkAnnotation.Clickable(tag = url, styles = TextLinkStyles(style), linkInteractionListener = {
        onClick()
    })
}

private fun buildAnnotatedString(
    parts: List<InlinePart>,
    makeLink: ((String) -> LinkAnnotation.Clickable)?,
    outer: SpanStyle? = null,
    linkColor: Color,
    linkBackground: Color?,
    inlineCodeBg: Color,
) = buildAnnotatedString {
    withStyle(outer ?: SpanStyle()) {
        parts.forEach { part ->
            when (part.kind) {
                InlineKind.BOLD -> withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(part.text) }
                InlineKind.ITALIC -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(part.text) }
                InlineKind.CODE -> withStyle(
                    SpanStyle(
                        fontFamily = FontFamily.Monospace,
                        fontSize = 13.5.sp,
                        background = inlineCodeBg,
                    ),
                ) { append(part.text) }
                InlineKind.LINK -> {
                    val url = part.url
                    if (url != null && makeLink != null) {
                        withStyle(SpanStyle(color = linkColor, background = linkBackground ?: Color.Unspecified)) {
                            pushLink(makeLink(url))
                            append(part.text)
                            pop()
                        }
                    } else {
                        withStyle(SpanStyle(color = linkColor, background = linkBackground ?: Color.Unspecified)) { append(part.text) }
                    }
                }
                InlineKind.PLAIN -> append(part.text)
            }
        }
    }
}

@Composable
private fun rememberBlocks(markdown: String): List<MdBlock> =
    remember(markdown) { MarkdownBlockCache.parse(markdown) }
