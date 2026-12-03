package work.keepwriting.dshanywhere

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import work.keepwriting.core.Json
import work.keepwriting.core.TeamInbox

/**
 * 统一收件箱页（dsbot043-inbox / dsbot043-paused-work）：展示 DS-Bot 0.4.3 的 state.inbox（live.inbox），
 * 按「等你决定 / 需要修复 / Bot 的建议」三组排序呈现全部待处理条目，点按跳到对应处理页
 * （私聊/群聊停靠区或暂停条、后台任务详情、浏览器交接、Bot 详情或密钥/连接器/邮箱/电脑操控设置）。
 * 收件箱摘要仅在内存界面渲染，不写入日志与诊断上报。
 */
@Composable
fun InboxPage(
    state: Json.Value.Object?,
    onBack: () -> Unit,
    onNavigate: (TeamInbox.Target) -> Unit,
) {
    val inbox = remember(state) { TeamInbox.decode(state) }
    // 每 60 秒刷新一次相对等待时长
    var nowMs by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(inbox?.count) {
        nowMs = System.currentTimeMillis()
        while (true) {
            delay(60_000L)
            nowMs = System.currentTimeMillis()
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp),
        ) {
            TextButton(onClick = onBack) { Text(tr("返回", "Back")) }
            Column(modifier = Modifier.weight(1f)) {
                Text(tr("需要你处理", "Needs you"), style = MaterialTheme.typography.titleMedium)
                if (inbox != null && inbox.count > 0) {
                    Text(
                        tr("共 ${inbox.count} 项等待处理", "${inbox.count} waiting for you"),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        HorizontalDivider()
        if (inbox == null || inbox.isEmpty) {
            Column(
                modifier = Modifier.fillMaxSize().padding(24.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    TeamInbox.emptyText(),
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        } else {
            LazyColumn(modifier = Modifier.fillMaxSize()) {
                for (group in TeamInbox.Group.entries) {
                    val groupItems = inbox.itemsIn(group)
                    if (groupItems.isEmpty()) continue
                    item(key = "header:${group.key}") {
                        InboxGroupHeader(group = group, count = groupItems.size)
                    }
                    items(groupItems, key = { "item:${it.id}" }) { item ->
                        InboxItemRow(
                            item = item,
                            state = state,
                            nowMs = nowMs,
                            onNavigate = onNavigate,
                        )
                        HorizontalDivider()
                    }
                }
                item(key = "bottom-pad") { Spacer(Modifier.height(16.dp)) }
            }
        }
    }
}

@Composable
private fun InboxGroupHeader(group: TeamInbox.Group, count: Int) {
    val accent = when (group) {
        TeamInbox.Group.DECIDE -> MaterialTheme.colorScheme.primary
        TeamInbox.Group.FIX -> MaterialTheme.colorScheme.error
        TeamInbox.Group.SUGGEST -> MaterialTheme.colorScheme.tertiary
    }
    Surface(
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.5f),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        ) {
            Text(
                group.label(),
                style = MaterialTheme.typography.labelLarge,
                color = accent,
            )
            Text(
                count.toString(),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun InboxItemRow(
    item: TeamInbox.Item,
    state: Json.Value.Object?,
    nowMs: Long,
    onNavigate: (TeamInbox.Target) -> Unit,
) {
    val primary = TeamInbox.primaryTarget(item)
    val secondary = TeamInbox.secondaryTarget(item, state)
    val waitText = TeamInbox.waitLabel(item.at, nowMs)
    val tagContainer = when (item.group) {
        TeamInbox.Group.DECIDE -> MaterialTheme.colorScheme.primaryContainer
        TeamInbox.Group.FIX -> MaterialTheme.colorScheme.errorContainer
        TeamInbox.Group.SUGGEST -> MaterialTheme.colorScheme.tertiaryContainer
    }
    val tagContent = when (item.group) {
        TeamInbox.Group.DECIDE -> MaterialTheme.colorScheme.onPrimaryContainer
        TeamInbox.Group.FIX -> MaterialTheme.colorScheme.onErrorContainer
        TeamInbox.Group.SUGGEST -> MaterialTheme.colorScheme.onTertiaryContainer
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .then(if (primary != null) Modifier.clickable { onNavigate(primary) } else Modifier)
            .padding(horizontal = 16.dp, vertical = 12.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(
                TeamInbox.sourceLabel(item),
                style = MaterialTheme.typography.titleSmall,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Surface(
                color = tagContainer,
                shape = MaterialTheme.shapes.small,
            ) {
                Text(
                    TeamInbox.kindTag(item.kind),
                    style = MaterialTheme.typography.labelSmall,
                    color = tagContent,
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                )
            }
            if (waitText.isNotEmpty()) {
                Text(
                    waitText,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Spacer(Modifier.height(4.dp))
        Text(
            TeamInbox.summary(item),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 3,
            overflow = TextOverflow.Ellipsis,
        )
        val showPauseHint = item.kind == "paused" || item.kind == "room-paused"
        if (showPauseHint || secondary != null) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
                modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
            ) {
                if (showPauseHint) {
                    val hint = when {
                        primary == null -> tr("暂无法操作", "Action unavailable")
                        item.kind == "room-paused" -> tr("点按进入群聊继续", "Tap to continue in group")
                        else -> tr("点按进入对话继续或取消", "Tap to continue or cancel")
                    }
                    Text(
                        hint,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                } else {
                    Spacer(Modifier.weight(1f))
                }
                if (secondary != null) {
                    TextButton(onClick = { onNavigate(secondary.second) }) {
                        Text(secondary.first)
                    }
                }
            }
        }
    }
}
