package work.keepwriting.dshanywhere

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import work.keepwriting.core.ApprovalReview
import work.keepwriting.core.BotManage
import work.keepwriting.core.Json

/**
 * 代审批记录页（dsbot043-approval-review）：展示 state.approvalReviews[]（最多 100 条，新到旧），
 * 支持全队视图（从团队偏好页进入）与单 Bot / 单群视图（从 Bot 详情页或群详情页进入）。
 * 所有原因与记录仅在内存界面显示，不写入日志与诊断上报。
 */
@Composable
fun ApprovalReviewsPage(
    state: Json.Value.Object?,
    filter: ApprovalReview.Filter,
    onBack: () -> Unit,
) {
    val title = when (filter) {
        ApprovalReview.Filter.All -> tr("代审批记录", "Approval reviews")
        is ApprovalReview.Filter.Bot -> {
            val name = BotManage.profileOf(state, filter.botId)?.name.orEmpty()
            if (name.isNotEmpty()) tr("代审批记录：$name", "Approval reviews: $name") else tr("代审批记录", "Approval reviews")
        }
        is ApprovalReview.Filter.Room -> {
            val name = work.keepwriting.core.WorkFolders.roomName(state, filter.roomId).orEmpty()
            if (name.isNotEmpty()) tr("代审批记录：$name", "Approval reviews: $name") else tr("代审批记录", "Approval reviews")
        }
    }
    val entries = remember(state, filter) {
        ApprovalReview.filterEntries(ApprovalReview.decodeEntries(state), filter)
    }
    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp),
        ) {
            TextButton(onClick = onBack) { Text(tr("返回", "Back")) }
            Column(modifier = Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.titleMedium)
                Text(
                    tr("共 ${entries.size} 条（最多保留 ${ApprovalReview.MAX_ENTRIES} 条）", "${entries.size} total (up to ${ApprovalReview.MAX_ENTRIES} kept)"),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        HorizontalDivider()
        if (entries.isEmpty()) {
            Column(
                modifier = Modifier.fillMaxSize().padding(24.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    tr("暂无代审批记录", "No approval reviews yet"),
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    tr("为 Bot 或群启用「替我审批」后，模型自动复核与退回记录会显示在这里。", "Automatic review verdicts and fallbacks will appear here once a Bot or group uses Review for me."),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 8.dp),
                )
            }
        } else {
            LazyColumn(modifier = Modifier.fillMaxSize()) {
                items(entries, key = { it.id }) { entry ->
                    val ownerText = when (filter) {
                        ApprovalReview.Filter.All -> ApprovalReview.ownerLabel(state, entry)
                        is ApprovalReview.Filter.Room -> ApprovalReview.botLabel(state, entry.botId)
                        is ApprovalReview.Filter.Bot -> null
                    }
                    ApprovalReviewRow(state = state, entry = entry, ownerText = ownerText)
                    HorizontalDivider()
                }
            }
        }
    }
}

@Composable
private fun ApprovalReviewRow(
    state: Json.Value.Object?,
    entry: ApprovalReview.AuditEntry,
    ownerText: String?,
) {
    val outcomeColor = when (entry.outcome) {
        "allow" -> MaterialTheme.colorScheme.primary
        "reject" -> MaterialTheme.colorScheme.error
        else -> MaterialTheme.colorScheme.onSurfaceVariant
    }
    val meta = buildList {
        ApprovalReview.formatTime(entry.at)?.let(::add)
        entry.model?.let { ref -> add(BotManage.modelName(state, ref) ?: ref) }
        ApprovalReview.riskLabel(entry.riskLevel)?.let(::add)
    }.joinToString(" · ")
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        if (ownerText != null) {
            Text(
                ownerText,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(
                entry.tool.ifEmpty { tr("工具", "Tool") },
                style = MaterialTheme.typography.titleSmall,
                modifier = Modifier.weight(1f),
            )
            Text(
                ApprovalReview.outcomeLabel(entry.outcome),
                style = MaterialTheme.typography.labelMedium,
                color = outcomeColor,
            )
        }
        entry.displayReason()?.let { reason ->
            Text(
                reason,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurface,
            )
        }
        if (meta.isNotEmpty()) {
            Text(
                meta,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}
