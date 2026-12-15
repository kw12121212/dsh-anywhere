package work.keepwriting.dshanywhere

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import work.keepwriting.core.MessageCollapse

/**
 * 聊天长内容消息共享正文组件：短消息直接渲染 MarkdownText 零改动；
 * 长消息（>400 字或 >8 行）默认展示安全预览与 >=48dp 双语展开/收起按钮。
 */
@Composable
internal fun CollapsibleMessageBody(
    markdown: String,
    expanded: Boolean,
    onToggle: () -> Unit,
    onCopyBlock: (String) -> Unit,
    onOpenLink: (String, Boolean) -> Unit,
    collapse: MessageCollapse.Result = remember(markdown) { MessageCollapse.evaluate(markdown) },
    buttonColor: Color = MaterialTheme.colorScheme.primary,
) {
    if (!collapse.collapsible) {
        MarkdownText(markdown, onCopyBlock = onCopyBlock, onOpenLink = onOpenLink)
        return
    }
    Column {
        MarkdownText(
            markdown = if (expanded) markdown else collapse.previewMarkdown,
            onCopyBlock = onCopyBlock,
            onOpenLink = onOpenLink,
        )
        val label = if (expanded) {
            tr("收起 ▴", "Collapse ▴")
        } else {
            tr("展开全文 ▾", "Expand full text ▾")
        }
        val a11yLabel = if (expanded) {
            tr("收起", "Collapse")
        } else {
            tr("展开全文", "Expand full text")
        }
        val a11yState = if (expanded) {
            tr("已展开", "Expanded")
        } else {
            tr("已折叠", "Collapsed")
        }
        TextButton(
            onClick = onToggle,
            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
            modifier = Modifier
                .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                .semantics {
                    contentDescription = a11yLabel
                    stateDescription = a11yState
                },
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.labelLarge,
                color = buttonColor,
            )
        }
    }
}
