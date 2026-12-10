package work.keepwriting.dshanywhere

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Info
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import work.keepwriting.core.SetupCheck

/**
 * 离线提示条（offline-viewing）：harness 不可达但有缓存内容可看时显示在外壳顶部，替代整页错误面板——
 * 内容留在原处，干净地址、按原因分类的说明、检查提示与「重试 / 修改地址」都在这里，信息不丢。
 * 手机宽度下动作按 Material 横幅的窄屏规则放在文字下方；排在布局里而不是悬浮，所以不遮挡页面操作。
 * 离线期间排队的消息条数也显示在这里（chat-offline-send-queue）。
 */
@Composable
internal fun OfflineNoticeBar(notice: OfflineNotice, queued: Int = 0, onRetry: () -> Unit, onChangeAddress: () -> Unit) {
    val hintRes = when (SetupCheck.errorHint(notice.cleanUrl)) {
        SetupCheck.Hint.CHECK_TAILSCALE -> R.string.error_hint_tailscale
        SetupCheck.Hint.CHECK_ADDRESS -> R.string.error_hint_address
    }
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.errorContainer,
        contentColor = MaterialTheme.colorScheme.onErrorContainer,
    ) {
        Column(modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Filled.Info, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text(stringResource(R.string.offline_bar_title), style = MaterialTheme.typography.titleSmall)
            }
            Text(
                "${notice.reason} · ${notice.cleanUrl}",
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(start = 26.dp, top = 2.dp),
            )
            Text(
                stringResource(hintRes),
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(start = 26.dp, top = 2.dp),
            )
            // 离线排队（chat-offline-send-queue）：没有打开的聊天里的排队行只在这里体现为一个条数
            if (queued > 0) {
                Text(
                    if (queued == 1) tr("1 条消息排队中，联网后自动发送", "1 message queued. It sends automatically once back online")
                    else tr("$queued 条消息排队中，联网后自动发送", "$queued messages queued. They send automatically once back online"),
                    style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.padding(start = 26.dp, top = 2.dp),
                )
            }
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = androidx.compose.foundation.layout.Arrangement.End) {
                // 深色下提示条是深红底：文字按钮沿用提示条的前景色，不用主色（蓝字压在深红上对比度不够）
                TextButton(onClick = onChangeAddress) {
                    Text(stringResource(R.string.error_change_address), color = MaterialTheme.colorScheme.onErrorContainer)
                }
                Button(onClick = onRetry, contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 16.dp)) {
                    Text(stringResource(R.string.error_retry))
                }
            }
        }
    }
}
