package work.keepwriting.dshanywhere

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import work.keepwriting.core.JumpButton
import work.keepwriting.core.ReverseScrollDistance
import work.keepwriting.core.ScrollAnchorMemory
import work.keepwriting.dshanywhere.ui.theme.AppColors

/** 反向布局索引 0 固定底部锚点的高度（与列表内 Spacer(4.dp) 一致）。 */
internal val CHAT_BOTTOM_ANCHOR_DP = 4.dp

/**
 * 每个聊天一份「回到最新」状态（对齐 DS-Bot 网页端 25px 贴底阈值，移动端取 32dp）：
 * 离开底缘超过 32dp 即判为离底，不再被流式输出或新消息拽回底部。
 */
@Composable
fun rememberJumpButton(chatId: String): JumpButton {
    val thresholdPx = with(LocalDensity.current) { 32.dp.toPx() }
    return remember(chatId) { JumpButton(thresholdPx) }
}

/**
 * 反向贴底聊天列表（LazyColumn reverseLayout = true，索引 0 为固定底部锚点）的滚动定位与
 * DS-Bot 风格「回到最新 / N 条新消息」浮层，私聊与群聊共用：
 * - 索引 0 为固定 `"bottom-anchor"`：停在底部时流式增长、新消息追加、键盘弹出自然向上推开，零跳动；
 * - 上翻离底（>32dp）阅读历史时，新增消息与流式只插在视口下方，Compose 按可见行 key 自动保位、绝不拉回；
 * - 更早消息追加到反向列表末尾（视觉顶部），已有行下标不变，阅读位置纹丝不动；
 * - 离开聊天时按「是否贴底 / 最靠底可见消息行 key + 偏移」保存锚点，重进精确复位；
 * - 离底无新消息显示居中圆形下箭头按钮（网页端 `.bt-to-bottom`），有新消息显示强调色胶囊（`.bt-news`）。
 */
@Composable
fun BoxScope.ChatScrollSupport(
    chatId: String,
    listState: LazyListState,
    jump: JumpButton,
    /** 按时间从旧到新的行 key 序列（不可变快照）。 */
    rowKeys: List<Long>,
    /** 索引 0 底部锚点 + 流式/活动行 + 发送箱占用的底部前置项总数，用于换算反向列表下标。 */
    bottomPrefixCount: Int,
    lastIsMine: Boolean,
    restoreSignal: Int,
    restoreAnchor: () -> Pair<String, ScrollAnchorMemory.Anchor>?,
    onSave: (atBottom: Boolean, rowKey: Long?, offsetPx: Int) -> Unit,
    /**
     * 列表顶端（更早一端）进入接近范围时回调（边沿触发，离开后再次接近才再触发）：页面转给控制器提前预取更早一页
     * （prefetch-buffer）。null 表示不预取。
     */
    onNearTop: (() -> Unit)? = null,
) {
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current
    val reducedMotion = rememberReducedMotion()
    val anchorHeightPx = with(density) { CHAT_BOTTOM_ANCHOR_DP.toPx() }
    val farFallbackPx = with(density) { 240.dp.toPx() }

    var away by remember(chatId) { mutableStateOf(jump.away) }
    var newCount by remember(chatId) { mutableIntStateOf(jump.newCount) }
    var pillLabel by remember(chatId) { mutableStateOf<String?>(jump.label()) }

    fun syncJumpUi() {
        away = jump.away
        newCount = jump.newCount
        pillLabel = jump.label()
    }

    val latestRowKeys by rememberUpdatedState(rowKeys)
    val latestPrefix by rememberUpdatedState(bottomPrefixCount)
    val latestOnSave by rememberUpdatedState(onSave)
    val latestOnNearTop by rememberUpdatedState(onNearTop)

    // 进入页面或恢复信号变化时按锚点恢复（all-platform-chat-cache-first）：缓存优先进入时先显示加载态，
    // ChatScrollSupport 在缓存行上屏后才首次组合，而 restoreSignal 可能已在组合前自增——首次组合时若恢复请求
    // 就属于本会话（id == chatId）也执行一次，不能把本会话的恢复信号当作「上一次进入」忽略。
    LaunchedEffect(chatId, restoreSignal) {
        val (id, anchor) = restoreAnchor() ?: return@LaunchedEffect
        if (id != chatId) return@LaunchedEffect
        if (anchor.atBottom || anchor.rowKey == null) {
            jump.onJumped()
            syncJumpUi()
            listState.scrollToItem(0, 0)
            jump.onJumpEnded()
        } else {
            val keys = latestRowKeys
            val chronologicalIdx = keys.indexOf(anchor.rowKey)
            if (chronologicalIdx >= 0) {
                val reversedIdx = keys.lastIndex - chronologicalIdx
                val targetIndex = (latestPrefix + reversedIdx).coerceAtLeast(0)
                listState.scrollToItem(targetIndex, anchor.offsetPx.coerceAtLeast(0))
            }
        }
    }

    DisposableEffect(chatId) {
        onDispose {
            if (!jump.away) {
                latestOnSave(true, null, 0)
            } else {
                val visible = listState.layoutInfo.visibleItemsInfo
                val firstIdx = listState.firstVisibleItemIndex
                val firstInfo = visible.firstOrNull { it.index == firstIdx }
                val firstKey = firstInfo?.key as? Long
                if (firstKey != null) {
                    latestOnSave(false, firstKey, listState.firstVisibleItemScrollOffset)
                } else {
                    val fallbackRow = visible.firstOrNull { it.key is Long }
                    if (fallbackRow != null) {
                        latestOnSave(false, fallbackRow.key as Long, 0)
                    } else {
                        latestOnSave(true, null, 0)
                    }
                }
            }
        }
    }

    // 滚动期防抖保存（fix-android-anchor-persist-on-scroll）：force-stop / 进程被杀不会执行 onDispose，只在离开页面时保存会让
    // 最新阅读位置从未落盘、重启后贴底。停止滚动约 400ms 后按「是否贴底 / 最靠底可见行 key + 偏移」保存，
    // 值未变不重发（distinctUntilChanged），与 onDispose 的保存口径一致；onDispose 即时保存仍保留。
    // wasAway 守卫（R1 B1）：首帧与从未离底时不落盘——此时持久化锚点的恢复 / 水合可能尚未完成，无条件写贴底会把待恢复的
    // 锚点覆写成贴底；只有离过底、再回到底部时才存贴底。离底一出现就置 wasAway（含不到 400ms 就回底：防抖被回底取消也不丢，
    // fix-android-anchor-quick-bottom），不等防抖结束才记。
    LaunchedEffect(chatId, listState) {
        var wasAway = false
        snapshotFlow {
            val info = listState.layoutInfo
            val firstIdx = listState.firstVisibleItemIndex
            val firstInfo = info.visibleItemsInfo.firstOrNull { it.index == firstIdx }
            val key = (firstInfo?.key as? Long) ?: info.visibleItemsInfo.firstOrNull { it.key is Long }?.key as? Long
            // 首可见项不是消息行（底部锚点、流式、活动行、发送箱这类项）时偏移按 0，与 onDispose 的口径一致
            val offset = if (firstInfo?.key is Long) listState.firstVisibleItemScrollOffset else 0
            Triple(away, key, offset)
        }
            .distinctUntilChanged()
            .collectLatest { (awayNow, key, offset) ->
                // 离底一出现就记下，不等防抖结束
                if (awayNow) wasAway = true
                delay(ANCHOR_PERSIST_DEBOUNCE_MS)
                if (awayNow) {
                    if (key != null) latestOnSave(false, key, offset)
                } else if (wasAway) {
                    latestOnSave(true, null, 0)
                    wasAway = false
                }
            }
    }

    // 精确离底距离监听：无估算漂移，上翻超过 32dp 立即解除贴底
    LaunchedEffect(listState, jump) {
        snapshotFlow {
            val info = listState.layoutInfo
            ReverseScrollDistance.belowPx(
                totalItems = info.totalItemsCount,
                firstVisibleIndex = listState.firstVisibleItemIndex,
                firstVisibleOffsetPx = listState.firstVisibleItemScrollOffset,
                bottomAnchorHeightPx = anchorHeightPx,
                fallbackFarPx = farFallbackPx,
            )
        }.collect { distance ->
            jump.onDistance(distance)
            syncJumpUi()
        }
    }

    // 更早一页的提前预取（prefetch-buffer）：反向布局里列表末尾就是视觉顶端（更早一端），末尾只剩不到一屏的项没进入视口即「接近顶部」
    LaunchedEffect(listState, jump) {
        var near = false
        snapshotFlow {
            val info = listState.layoutInfo
            val lastVisible = info.visibleItemsInfo.lastOrNull()?.index ?: -1
            info.totalItemsCount > 0 && info.totalItemsCount - 1 - lastVisible <= NEAR_TOP_ITEMS
        }.collect { isNear ->
            if (isNear == near) return@collect
            near = isNear
            if (isNear) latestOnNearTop?.invoke()
        }
    }

    // 末尾新增检测：离底时只计数不滚动；贴底或自己刚发的消息确保留在底部（已在 (0,0) 则零动画）
    val lastKey = rowKeys.lastOrNull()
    var prevLastKey by remember(chatId) { mutableStateOf(lastKey) }
    LaunchedEffect(chatId, lastKey) {
        val prev = prevLastKey
        prevLastKey = lastKey
        if (prev == null || lastKey == null || prev == lastKey) return@LaunchedEffect
        val keys = latestRowKeys
        val prevIndex = keys.indexOf(prev)
        if (prevIndex < 0) return@LaunchedEffect // 整体替换（换聊天、切分段）：不计数不强拉
        val appended = keys.size - 1 - prevIndex
        if (appended <= 0) return@LaunchedEffect
        if (jump.away && !lastIsMine) {
            jump.onAppended(appended)
            syncJumpUi()
        } else {
            val alreadyPinned = listState.firstVisibleItemIndex == 0 && listState.firstVisibleItemScrollOffset == 0
            jump.onJumped()
            syncJumpUi()
            if (!alreadyPinned) {
                try {
                    if (reducedMotion) listState.scrollToItem(0, 0)
                    else listState.animateScrollToItem(0, 0)
                } finally {
                    jump.onJumpEnded()
                }
            } else {
                jump.onJumpEnded()
            }
        }
    }

    val colors = AppColors()
    val jumpAction: () -> Unit = {
        jump.onJumped()
        syncJumpUi()
        scope.launch {
            try {
                if (reducedMotion) listState.scrollToItem(0, 0)
                else listState.animateScrollToItem(0, 0)
            } finally {
                jump.onJumpEnded()
            }
        }
    }

    AnimatedVisibility(
        visible = away,
        enter = if (reducedMotion) fadeIn() else fadeIn() + scaleIn(initialScale = 0.88f),
        exit = if (reducedMotion) fadeOut() else fadeOut() + scaleOut(targetScale = 0.88f),
        modifier = Modifier
            .align(Alignment.BottomCenter)
            .padding(bottom = 10.dp),
    ) {
        if (newCount > 0) {
            // DS-Bot 强调色新消息胶囊（.bt-news）
            val label = pillLabel ?: tr("$newCount 条新消息", "$newCount new messages")
            Surface(
                onClick = jumpAction,
                color = MaterialTheme.colorScheme.primary,
                contentColor = MaterialTheme.colorScheme.onPrimary,
                shape = RoundedCornerShape(9999.dp),
                shadowElevation = 4.dp,
                modifier = Modifier.minimumInteractiveComponentSize(),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                ) {
                    ArrowDownIcon(MaterialTheme.colorScheme.onPrimary, desc = null)
                    Text(label, style = MaterialTheme.typography.labelLarge)
                }
            }
        } else {
            // DS-Bot 居中圆形回到底部浮钮（.bt-to-bottom）：视觉 38dp，触控区 ≥48dp
            val desc = tr("回到最新", "Jump to latest")
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .minimumInteractiveComponentSize()
                    .semantics {
                        contentDescription = desc
                        role = Role.Button
                    },
            ) {
                Surface(
                    onClick = jumpAction,
                    color = MaterialTheme.colorScheme.surfaceContainer,
                    contentColor = MaterialTheme.colorScheme.onSurface,
                    shape = CircleShape,
                    border = BorderStroke(1.dp, colors.cardBorder),
                    shadowElevation = 4.dp,
                    modifier = Modifier.size(38.dp),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        ArrowDownIcon(MaterialTheme.colorScheme.onSurface, desc = null)
                    }
                }
            }
        }
    }
}

/** 滚动停止后多久把阅读锚点落盘（滚动期防抖保存，fix-android-anchor-persist-on-scroll）。 */
private const val ANCHOR_PERSIST_DEBOUNCE_MS = 400L

/** 列表顶端之后还剩多少项没进入视口算「接近顶部」（提前预取更早一页的触发范围，约一屏）。 */
private const val NEAR_TOP_ITEMS = 6
