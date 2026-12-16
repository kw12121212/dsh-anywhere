package work.keepwriting.dshanywhere.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import work.keepwriting.dshanywhere.tr

/**
 * 设置族共享组件（android-settings-polish 起，android-shell-scaffold 修订）：SettingsRow/SectionCard
 * 是设置子页的行与分组基线——M3 ListItem 承载行（48dp 触达、行内波纹、无障碍角色），分组为圆角容器
 * 卡片；各页旧的 SectionTitle/ValueRow/SwitchRow 帮助函数一律委托到这里，保证约 20 个子页观感一致。
 * PageHeader 已随外壳 TopAppBar 统一页头而退役删除（标题由 ShellTopBar 集中映射）。
 */

/** 设置行：标题（+可选副标题）+ 尾部值文字；可点行带 ListItem 波纹与无障碍语义。 */
@Composable
fun SettingsRow(
    title: String,
    value: String? = null,
    hint: String? = null,
    enabled: Boolean = true,
    valueWidth: Dp = 160.dp,
    onClick: (() -> Unit)? = null,
) {
    ListItem(
        headlineContent = { Text(title, style = MaterialTheme.typography.bodyLarge) },
        supportingContent = hint?.let { hintText -> { Text(hintText, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) } },
        trailingContent = value?.let { v ->
            {
                Text(
                    v,
                    style = MaterialTheme.typography.bodyMedium,
                    color = if (enabled) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    modifier = Modifier.padding(start = 8.dp).size(width = valueWidth, height = 44.dp),
                )
            }
        },
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
        modifier = Modifier
            .fillMaxWidth()
            .let { m -> if (onClick != null && enabled) m.clickable(onClick = onClick) else m },
    )
}

/**
 * 分组容器：设置子页的圆角卡片分组（surfaceContainer 底、主题圆角），组内放 SettingsRow 等行。
 */
@Composable
fun SectionCard(
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainer,
        shape = MaterialTheme.shapes.medium,
        modifier = modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
    ) {
        Column(modifier = Modifier.fillMaxWidth()) { content() }
    }
}


/** 拖拽手柄图标：三条短横线（icons-core 无 DragHandle，且构建约定不引入 extended），带朗读名。 */
@Composable
fun DragHandleIcon(tint: Color, modifier: Modifier = Modifier) {
    val desc = tr("拖动排序", "Drag to reorder")
    Canvas(
        modifier = modifier
            .size(width = 14.dp, height = 12.dp)
            .semantics { contentDescription = desc },
    ) {
        val step = size.height / 3f
        for (i in 0..2) {
            val y = step * (i + 0.5f)
            drawLine(tint, Offset(0f, y), Offset(size.width, y), strokeWidth = 2.dp.toPx())
        }
    }
}
