package work.keepwriting.dshanywhere

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp
import work.keepwriting.core.JumpButton
import work.keepwriting.core.Outbox

/**
 * 发送箱本地行（dsbot-outbox-retry）：在反向贴底列表中倒序渲染在最新消息之下（最接近底部锚点），
 * 发送中显示「发送中…」，已发送待确认显示「已发送，等待确认」与「删除」，未发送显示「未发送，点按重试」与「删除」。
 * 离线查看时排进离线队列的消息（chat-offline-send-queue）映射成同一族行，排队中显示「排队中，联网后自动发送」与「删除」。
 */
fun LazyListScope.outboxItems(
    entries: List<Outbox.Entry>,
    onRetry: (Long) -> Unit,
    onDelete: (Long) -> Unit,
    reversed: Boolean = true,
) {
    val ordered = if (reversed) entries.asReversed() else entries
    items(ordered, key = { "outbox-${it.id}" }) { entry ->
        Box(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 3.dp), contentAlignment = Alignment.CenterEnd) {
            Column(horizontalAlignment = Alignment.End) {
                Surface(
                    color = if (entry.state == Outbox.State.FAILED) {
                        MaterialTheme.colorScheme.errorContainer
                    } else {
                        MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.72f)
                    },
                    contentColor = if (entry.state == Outbox.State.FAILED) {
                        MaterialTheme.colorScheme.onErrorContainer
                    } else {
                        MaterialTheme.colorScheme.onPrimaryContainer
                    },
                    shape = RoundedCornerShape(topStart = 18.dp, topEnd = 18.dp, bottomStart = 18.dp, bottomEnd = 5.dp),
                    modifier = Modifier.padding(start = 44.dp),
                ) {
                    Text(entry.display, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(horizontal = 13.dp, vertical = 9.dp))
                }
                when (entry.state) {
                    // 离线排队（chat-offline-send-queue）：请求还没发出，联网后自动补发；可以删除，没有重试
                    Outbox.State.QUEUED -> Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            tr("排队中，联网后自动发送", "Queued. It sends automatically once back online"),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        TextButton(onClick = { onDelete(entry.id) }) {
                            Text(tr("删除", "Delete"), style = MaterialTheme.typography.labelSmall)
                        }
                    }
                    Outbox.State.SENDING -> Text(
                        tr("发送中…", "Sending…"),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(top = 2.dp, end = 4.dp),
                    )
                    Outbox.State.SENT -> Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            tr("已发送，等待确认", "Sent, waiting for confirmation"),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        TextButton(onClick = { onDelete(entry.id) }) {
                            Text(tr("删除", "Delete"), style = MaterialTheme.typography.labelSmall)
                        }
                    }
                    Outbox.State.FAILED -> Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        TextButton(onClick = { onRetry(entry.id) }) {
                            Text(tr("未发送，点按重试", "Not sent, tap to retry"), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.error)
                        }
                        TextButton(onClick = { onDelete(entry.id) }) {
                            Text(tr("删除", "Delete"), style = MaterialTheme.typography.labelSmall)
                        }
                    }
                }
            }
        }
    }
}

/** 自己发送后回到贴底（反向布局中索引 0 即底部），成功时给一次轻触感反馈。 */
@Composable
fun OutboxEffects(
    listState: LazyListState,
    sendScrollSignal: Int,
    sentSignal: Int,
    jump: JumpButton? = null,
) {
    val initialScroll = remember { sendScrollSignal }
    val initialSent = remember { sentSignal }
    val reducedMotion = rememberReducedMotion()
    LaunchedEffect(sendScrollSignal) {
        if (sendScrollSignal != initialScroll) {
            jump?.onJumped()
            try {
                if (listState.firstVisibleItemIndex > 0 || listState.firstVisibleItemScrollOffset > 0) {
                    if (reducedMotion) listState.scrollToItem(0, 0)
                    else listState.animateScrollToItem(0, 0)
                }
            } finally {
                jump?.onJumpEnded()
            }
        }
    }
    val view = LocalView.current
    LaunchedEffect(sentSignal) {
        if (sentSignal != initialSent) {
            Haptics.confirm(view)
        }
    }
}
