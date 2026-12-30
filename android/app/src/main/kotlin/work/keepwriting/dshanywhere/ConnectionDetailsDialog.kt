package work.keepwriting.dshanywhere

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import work.keepwriting.core.SetupCheck

/**
 * 连接详情（android-connection-status-compact）：顶栏状态胶囊长按、三个溢出菜单「连接详情」与版本不一致提示标记的
 * 共同落点，经典壳与像素壳共用（NativeShell 顶层持有开关）。取代占屏的离线提示条与整行版本提示条：
 * - 始终显示连接状态与干净地址（[offlineNotice] 的地址优先，否则 [cleanUrlText]；不含 token），以及「重试」「修改地址」；
 * - 仅离线查看时（[offlineNotice] 非空）显示离线原因与按地址分类的检查提示；
 * - 有离线排队时显示排队条数（chat-offline-send-queue）；
 * - 版本不一致且本次未关闭时显示远端版本与基准不一致说明和「本次不再提示」（version-banner）。
 */
@Composable
internal fun ConnectionDetailsDialog(
    statusText: String,
    cleanUrlText: String,
    offlineNotice: OfflineNotice?,
    queuedSends: Int,
    versionBanner: Pair<String, String>?,
    versionBannerDismissed: Boolean,
    /** 绑定家里电脑后的当前路线；没有绑定时为 null。 */
    route: String?,
    /** 已选的路线偏好与各条路线没有连上的原因，逐行显示。 */
    routeNotes: List<String>,
    /** 固定了路线时可以切回自动；没有固定时为 null。 */
    onAutoRoute: (() -> Unit)?,
    /** 绑定后需要用户处理的问题：说明、按钮文字与动作。 */
    problem: Triple<String, String, () -> Unit>?,
    onRetry: () -> Unit,
    onChangeAddress: () -> Unit,
    onDismissVersionBanner: () -> Unit,
    onDismiss: () -> Unit,
) {
    val address = offlineNotice?.cleanUrl ?: cleanUrlText
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.connection_details_title)) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.connection_details_status, statusText), style = MaterialTheme.typography.bodyMedium)
                if (address.isNotEmpty()) {
                    Text(stringResource(R.string.connection_details_address, address), style = MaterialTheme.typography.bodySmall)
                }
                if (route != null) {
                    Text(tr("当前路线：$route", "Current route: $route"), style = MaterialTheme.typography.bodySmall)
                    for (note in routeNotes) Text(note, style = MaterialTheme.typography.bodySmall)
                    if (onAutoRoute != null) TextButton(onClick = onAutoRoute) { Text(tr("切回自动", "Back to automatic")) }
                }
                if (problem != null) {
                    Text(problem.first, style = MaterialTheme.typography.bodySmall)
                    TextButton(onClick = problem.third) { Text(problem.second) }
                }
                if (offlineNotice != null) {
                    val hintRes = when {
                        route != null -> R.string.error_hint_home
                        SetupCheck.errorHint(offlineNotice.cleanUrl) == SetupCheck.Hint.CHECK_TAILSCALE -> R.string.error_hint_tailscale
                        else -> R.string.error_hint_address
                    }
                    Text(offlineNotice.reason, style = MaterialTheme.typography.bodySmall)
                    Text(
                        stringResource(hintRes),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                if (queuedSends > 0) {
                    Text(
                        if (queuedSends == 1) tr("1 条消息排队中，联网后自动发送", "1 message queued. It sends automatically once back online")
                        else tr("$queuedSends 条消息排队中，联网后自动发送", "$queuedSends messages queued. They send automatically once back online"),
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
                if (versionBanner != null && !versionBannerDismissed) {
                    Text(
                        stringResource(R.string.version_banner_mismatch, versionBanner.first, versionBanner.second),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.tertiary,
                    )
                    TextButton(onClick = onDismissVersionBanner) {
                        Text(stringResource(R.string.version_banner_dismiss))
                    }
                }
            }
        },
        confirmButton = {
            Button(onClick = onRetry) { Text(stringResource(R.string.error_retry)) }
        },
        dismissButton = {
            Row {
                TextButton(onClick = onChangeAddress) { Text(stringResource(R.string.error_change_address)) }
                TextButton(onClick = onDismiss) { Text(tr("关闭", "Close")) }
            }
        },
    )
}
