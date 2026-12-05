package work.keepwriting.dshanywhere.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

/**
 * 状态反馈组件族（android-state-feedback）：整页面板（连接错误/重认证/403/隧道）与空态的统一呈现。
 * 结构为 图标（可选，槽位）+ 标题 + 若干正文行 + 动作按钮行；[error] 为真时标题与图标取语义错误色。
 * 组件只负责内容与自身居中排版，落位（整页居中/列表区内居中）由调用方承载；
 * 按钮动作 [StatusAction.filled]=true 用实心 Button、否则 OutlinedButton，顺序即呈现顺序。
 */
@Composable
fun StatusPanel(
    title: String,
    body: List<String> = emptyList(),
    actions: List<StatusAction> = emptyList(),
    icon: (@Composable () -> Unit)? = null,
    error: Boolean = false,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier.padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (icon != null) {
            icon()
            Spacer(Modifier.height(16.dp))
        }
        Text(
            title,
            style = MaterialTheme.typography.titleMedium,
            color = if (error) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
        )
        body.forEach { line ->
            Spacer(Modifier.height(8.dp))
            Text(line, style = MaterialTheme.typography.bodyMedium)
        }
        if (actions.isNotEmpty()) {
            Spacer(Modifier.height(24.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                actions.forEach { action ->
                    if (action.filled) {
                        Button(onClick = action.onClick) { Text(action.label) }
                    } else {
                        OutlinedButton(onClick = action.onClick) { Text(action.label) }
                    }
                }
            }
        }
    }
}

/** 状态面板动作：label 为按钮文案，filled=true 呈现为主按钮。 */
class StatusAction(val label: String, val onClick: () -> Unit, val filled: Boolean = true)
