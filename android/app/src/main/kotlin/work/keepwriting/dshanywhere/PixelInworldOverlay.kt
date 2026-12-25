package work.keepwriting.dshanywhere

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import work.keepwriting.core.INWORLD_BORDER
import work.keepwriting.core.InworldPanel
import work.keepwriting.core.InworldPanelKind
import work.keepwriting.core.PixelCameraFrame
import work.keepwriting.core.RoomGoalStageState
import work.keepwriting.core.inworldPanelsSignature

/** 信息面板文字层的一行：双语可读名（给读屏）与显示文本（数据 + 经 I18n 的状态文字；数据本身不翻译）。 */
internal data class InworldTextRow(val aria: String, val text: String)

/** 面板的可读名称（与 Electron i18n 的 panelAria 同一措辞）。 */
internal fun inworldPanelLabel(kind: InworldPanelKind): String = when (kind) {
    InworldPanelKind.WHITEBOARD -> tr("白板任务", "Whiteboard tasks")
    InworldPanelKind.STICKY_WALL -> tr("便签墙待办", "Sticky notes")
    InworldPanelKind.GOAL_BAR -> tr("目标条进度", "Goal progress")
    InworldPanelKind.MONITOR -> tr("显示器工具", "Monitor tool")
}

/** 任务状态文字：数据里的 status 键经 I18n；没登记的键原样显示。 */
internal fun inworldTaskStatusLabel(status: String): String = when (status) {
    "active" -> tr("进行中", "Active")
    "review" -> tr("待复核", "Review")
    "blocked" -> tr("受阻", "Blocked")
    "done" -> tr("已完成", "Done")
    "cancelled" -> tr("已取消", "Cancelled")
    else -> status
}

/** 阶段状态的（中，英）文字。 */
private fun stageLabelParts(state: RoomGoalStageState?): Pair<String, String> = when (state) {
    RoomGoalStageState.PENDING -> "待开始" to "Pending"
    RoomGoalStageState.ACTIVE -> "进行中" to "Active"
    RoomGoalStageState.DONE -> "已完成" to "Done"
    null -> "" to ""
}

/** 一块面板的文字行（与 Electron inworldRowViews 同一行序与措辞）；摘要态每面板只有一行。 */
internal fun inworldRowTexts(panel: InworldPanel): List<InworldTextRow> {
    val out = ArrayList<InworldTextRow>()
    when (panel) {
        is InworldPanel.Whiteboard -> {
            val count = panel.tasks.size + panel.overflow
            if (panel.compact) {
                val summary = tr("$count 项任务", "$count tasks")
                out.add(InworldTextRow(aria = summary, text = summary))
            } else {
                for (task in panel.tasks) {
                    val status = inworldTaskStatusLabel(task.status)
                    out.add(
                        InworldTextRow(
                            aria = tr("任务：${task.goal}（$status）", "Task: ${task.goal} ($status)"),
                            text = "${task.goal} · $status"
                        )
                    )
                }
                if (panel.overflow > 0) {
                    out.add(InworldTextRow(aria = tr("还有 ${panel.overflow} 项任务", "${panel.overflow} more tasks"), text = "+${panel.overflow}"))
                }
            }
        }
        is InworldPanel.StickyWall -> {
            val open = panel.todos.count { !it.done }
            if (panel.compact) {
                val summary = tr("$open/${panel.todos.size} 项未完成", "$open/${panel.todos.size} open")
                out.add(InworldTextRow(aria = summary, text = summary))
            } else {
                val done = tr("已完成", "Done")
                val notDone = tr("未完成", "Open")
                for (todo in panel.todos) {
                    val state = if (todo.done) done else notDone
                    out.add(
                        InworldTextRow(
                            aria = tr("待办：${todo.text}（$state）", "To-do: ${todo.text} ($state)"),
                            text = "${todo.text} · $state"
                        )
                    )
                }
                if (panel.overflow > 0) {
                    out.add(InworldTextRow(aria = tr("还有 ${panel.overflow} 项待办", "${panel.overflow} more to-dos"), text = "+${panel.overflow}"))
                }
            }
        }
        is InworldPanel.GoalBar -> {
            val goal = panel.goal
            val progressZh = "已完成 ${goal.done}/${goal.total} 个阶段"
            val progressEn = "${goal.done} of ${goal.total} stages done"
            val summary = "${goal.done}/${goal.total}"
            val current = goal.currentTitle
            if (panel.compact) {
                out.add(
                    InworldTextRow(
                        aria = tr("群目标：${goal.title}，$progressZh", "Group goal: ${goal.title}, $progressEn"),
                        text = summary
                    )
                )
            } else {
                out.add(InworldTextRow(aria = tr("群目标：${goal.title}", "Group goal: ${goal.title}"), text = goal.title))
                if (current == null) {
                    out.add(InworldTextRow(aria = tr(progressZh, progressEn), text = summary))
                } else {
                    val (stateZh, stateEn) = stageLabelParts(goal.currentState)
                    out.add(
                        InworldTextRow(
                            aria = tr(
                                "$progressZh，当前阶段：$current（$stateZh）",
                                "$progressEn, Current stage: $current ($stateEn)"
                            ),
                            text = "$summary · $current"
                        )
                    )
                }
            }
        }
        is InworldPanel.Monitor -> out.add(
            InworldTextRow(aria = tr("正在使用的工具：${panel.tool}", "Tool in use: ${panel.tool}"), text = panel.tool)
        )
    }
    return out
}

/**
 * 建筑内部场景内只读信息面板的文字层（android-pixel-building t5，对齐 Electron electron-office-inworld-info；
 * 面板几何、避让与摘要由 core 的 PixelInworldInfo.kt 纯逻辑给出，本文件只排文字）：
 * 叠在画布之上、热区与气泡之下。每块面板是一个合并读屏的组（可读名称是面板名），每行是带双语可读名的一行文字
 * （HUD 卡片底色、像素字体、单行省略截断），按位图里的形状对齐；与任一可见小人的身体框或状态图标相交的面板只保留位图图形、
 * 不渲染文字；镜头 CSS 缩放 <3 时每面板只有一行摘要。只显示：不拦截指针（触控落到下层画布与热区）、不进键盘焦点；
 * 文字内容按 inworldPanelsSignature 重建，位置随镜头与小人位移逐帧更新。
 */
@Composable
internal fun PixelInworldOverlay(
    panels: List<InworldPanel>,
    frame: PixelCameraFrame,
    density: Float,
    modifier: Modifier = Modifier
) {
    // CSS 像素每世界源像素的倍数：与 core 算锚点同一口径（camera.scale / dpr）
    val k = frame.scale / density
    // 文字内容只在数据、是否显示文字或摘要标记、界面语言变化时重建（签名与语言都不变就复用），位置每帧按当前面板算。
    // 状态标签、摘要、溢出提示与读屏文案都经 I18n 取当前语言，而签名里没有语言：I18n.lang 必须一起当键，
    // 否则只切语言、房间数据没变时文字会停在旧语言（组合期读 I18n.lang 即订阅语言切换）
    val signature = inworldPanelsSignature(panels)
    val lang = work.keepwriting.core.I18n.lang
    val texts = remember(signature, lang) { panels.map { if (it.textVisible) inworldRowTexts(it) else emptyList() } }
    Box(modifier = modifier.clipToBounds()) {
        for ((index, panel) in panels.withIndex()) {
            val rows = texts.getOrNull(index) ?: continue
            if (rows.isEmpty()) continue
            // 面板未裁剪的原点（CSS 像素）与钳在画布内的锚点：组放在锚点处，行相对未裁剪原点排布
            val originX = (panel.rect.x - frame.x) * k
            val originY = (panel.rect.y - frame.y) * k
            val anchorLeft = maxOf(0.0, originX)
            val anchorTop = maxOf(0.0, originY)
            Box(
                modifier = Modifier
                    .offset { IntOffset(anchorLeft.dp.roundToPx(), anchorTop.dp.roundToPx()) }
                    .size(panel.anchor.width.dp, panel.anchor.height.dp)
                    .semantics(mergeDescendants = true) { contentDescription = inworldPanelLabel(panel.kind) }
            ) {
                for ((row, text) in panel.rows.zip(rows)) {
                    val left = (originX + row.inset * k - anchorLeft).toFloat()
                    val top = (originY + row.top * k - anchorTop).toFloat()
                    val width = ((panel.rect.width - row.inset - INWORLD_BORDER) * k).toFloat()
                    val height = (row.height * k).toFloat()
                    Box(
                        modifier = Modifier
                            .offset { IntOffset(left.dp.roundToPx(), top.dp.roundToPx()) }
                            .size(width.dp, height.dp)
                            .clipToBounds()
                            .background(MaterialTheme.colorScheme.surfaceContainer)
                            .padding(horizontal = 1.dp)
                            .semantics { contentDescription = text.aria },
                        contentAlignment = Alignment.CenterStart
                    ) {
                        Text(
                            text = text.text,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }
        }
    }
}
