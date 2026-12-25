package work.keepwriting.dshanywhere

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import work.keepwriting.core.PIXEL_CAMERA_CELL_PX
import work.keepwriting.core.PixelFramesManifest
import work.keepwriting.dshanywhere.ui.theme.AppColors

/** 对话框体内的页签：聊天 / 成员（成员列表与房间对象入口）。 */
internal enum class PixelRoomDialogTab { CHAT, MEMBERS }

/** 右侧列与房间的间距、房间最小可视宽（CSS 像素；与 Electron DIALOG_GAP_CSS / MIN_ROOM_VIEW_CSS 同值）。 */
internal const val ROOM_DIALOG_GAP_DP = 16
internal const val ROOM_DIALOG_MIN_ROOM_VIEW_DP = 240

/** 收起后贴边把手的边长（CSS 像素，不小于 48）。 */
internal const val ROOM_DIALOG_HANDLE_DP = 48

/** 对话框列宽（CSS 像素）：随主区域宽度取 28%，落在 288–352 之间，且不超过主区域的 46%（1024 宽不横向溢出）。 */
internal fun roomDialogWidthDp(stageWidthDp: Int): Float =
    min((stageWidthDp * 0.28f).coerceIn(288f, 352f), stageWidthDp * 0.46f)

/**
 * 只隐藏不卸载：面板继续参与组合（输入内容、滚动位置与会话状态都保留），尺寸压到 0 并裁掉越界绘制，
 * 清掉它的读屏语义——不显示、不接收触控、不进读屏遍历。
 */
internal fun Modifier.paneHidden(hidden: Boolean): Modifier = if (!hidden) this else this
    .clipToBounds()
    .clearAndSetSemantics { }
    .layout { measurable, constraints ->
        val placeable = measurable.measure(constraints.copy(minWidth = 0, minHeight = 0, maxWidth = 0, maxHeight = 0))
        layout(0, 0) { placeable.place(0, 0) }
    }

/**
 * 建筑内部的可收起聊天对话框（android-pixel-building t4，对齐 Electron electron-office-fullscreen-scene 的聊天对话框）：
 * - 像素边框；标题区显示建筑小图、群名与成员数；体内「聊天 / 成员」两个页签，聊天面板始终挂载、切到成员只隐藏不卸载
 * - 默认展开；标题区的收起按钮与收起后的贴边把手触控区都不小于 48dp，带双语可读名；收起后只剩把手
 * - 收起时对话框主体同样只隐藏不卸载（与切页签同一机制）：未发送的草稿、输入内容、滚动位置与会话状态都留着，展开即恢复
 * - 聊天面板被隐藏时（收起，或切到成员页签）清掉它的输入焦点，键盘不悬空
 * - 收起状态由调用方按目标 id 存本机（PhonePrefsStore），本组件只收 collapsed 与回调
 */
@Composable
internal fun PixelRoomDialog(
    modifier: Modifier,
    title: String,
    memberCount: Int,
    collapsed: Boolean,
    onToggleCollapsed: () -> Unit,
    tab: PixelRoomDialogTab,
    onSelectTab: (PixelRoomDialogTab) -> Unit,
    /** 标题区左侧的小图（建筑门脸）；没有就留空。 */
    sign: (@Composable () -> Unit)?,
    chat: @Composable () -> Unit,
    members: @Composable () -> Unit
) {
    val chatHidden = collapsed || tab != PixelRoomDialogTab.CHAT
    val focusManager = LocalFocusManager.current
    LaunchedEffect(chatHidden) {
        if (chatHidden) focusManager.clearFocus()
    }
    val collapseLabel = tr("收起聊天", "Collapse chat")
    val expandLabel = tr("展开聊天", "Expand chat")
    // 尺寸（宽屏列宽 / 竖屏高度与过渡）由调用方的 modifier 给定；主体与把手都填满它
    Box(modifier = modifier) {
        // 对话框主体：收起时只隐藏不卸载（paneHidden）
        Column(modifier = Modifier.fillMaxSize().paneHidden(collapsed).pixelPanel()) {
            Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                if (sign != null) Box(modifier = Modifier.padding(start = 8.dp)) { sign() }
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .padding(horizontal = 6.dp, vertical = 4.dp)
                ) {
                    Text(
                        text = title,
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        text = tr("${memberCount} 名成员", "$memberCount members"),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1
                    )
                }
                TextButton(
                    onClick = onToggleCollapsed,
                    modifier = Modifier
                        .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                        .semantics { contentDescription = collapseLabel }
                ) {
                    Text(collapseLabel)
                }
            }
            Row(modifier = Modifier.fillMaxWidth()) {
                PixelRoomDialogTabButton(
                    selected = tab == PixelRoomDialogTab.CHAT,
                    label = tr("聊天", "Chat"),
                    modifier = Modifier.weight(1f)
                ) {
                    onSelectTab(PixelRoomDialogTab.CHAT)
                }
                PixelRoomDialogTabButton(
                    selected = tab == PixelRoomDialogTab.MEMBERS,
                    label = tr("成员", "Members"),
                    modifier = Modifier.weight(1f)
                ) {
                    onSelectTab(PixelRoomDialogTab.MEMBERS)
                }
            }
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f)
            ) {
                // 聊天面板始终挂载：切到成员页签只隐藏不卸载
                Box(modifier = Modifier.fillMaxSize().paneHidden(tab != PixelRoomDialogTab.CHAT)) { chat() }
                Box(modifier = Modifier.fillMaxSize().paneHidden(tab != PixelRoomDialogTab.MEMBERS)) { members() }
            }
        }
        // 收起后只剩贴边把手（盖在隐藏的主体之上）
        if (collapsed) {
            Surface(
                shape = RectangleShape,
                color = MaterialTheme.colorScheme.surfaceVariant,
                modifier = Modifier
                    .fillMaxSize()
                    .pixelPanel()
                    .defaultMinSize(minWidth = ROOM_DIALOG_HANDLE_DP.dp, minHeight = ROOM_DIALOG_HANDLE_DP.dp)
                    .clickable(onClickLabel = expandLabel) { onToggleCollapsed() }
                    .semantics { contentDescription = expandLabel }
            ) {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text(
                        text = tr("聊天", "Chat"),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1
                    )
                }
            }
        }
    }
}

/** 对话框页签按钮：触控区不小于 48dp，选中态带 selected 语义；宽度由调用处（行作用域）给。 */
@Composable
private fun PixelRoomDialogTabButton(selected: Boolean, label: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Surface(
        shape = RectangleShape,
        color = if (selected) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainer,
        modifier = modifier
            .defaultMinSize(minHeight = 48.dp)
            .clickable { onClick() }
            .semantics {
                contentDescription = label
                this.selected = selected
            }
    ) {
        Box(modifier = Modifier.padding(horizontal = 6.dp, vertical = 6.dp), contentAlignment = Alignment.Center) {
            Text(text = label, style = MaterialTheme.typography.labelMedium, maxLines = 1)
        }
    }
}

/**
 * 右侧列顶的审批浮层：房间里有等待处理的工具审批时显示（对话框收起后也不隐藏，镜头仍为它让位）；
 * 点按打开审批与写操作中心。菱形符号加颜色双重区分，不只靠颜色。
 */
@Composable
internal fun PixelRoomApprovalDock(count: Int, onOpen: () -> Unit) {
    val description = tr("$count 项等待处理的审批，打开审批与写操作中心", "$count pending approvals; open the approvals center")
    Surface(
        shape = RectangleShape,
        color = AppColors().semantic.warningContainer,
        modifier = Modifier
            .fillMaxWidth()
            .defaultMinSize(minHeight = 48.dp)
            .clickable(onClickLabel = tr("打开审批与写操作中心", "Open the approvals center")) { onOpen() }
            .semantics { contentDescription = description }
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = tr("◆ 等待处理", "◆ Needs you"),
                style = MaterialTheme.typography.labelLarge,
                color = AppColors().semantic.warning
            )
            Text(
                text = tr("$count 项审批", "$count approvals"),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurface
            )
        }
    }
}

/** 标题区的小图：建筑门脸瓦片（town-door）按整数倍放大画在方框里居中；图集缺该瓦片时留空。 */
@Composable
internal fun PixelRoomSignMark(atlas: ImageBitmap, manifest: PixelFramesManifest, modifier: Modifier = Modifier) {
    val rect = manifest.frames["tile.town-door"]
    if (rect == null) {
        Box(modifier)
        return
    }
    Canvas(modifier = modifier) {
        val side = min(size.width, size.height)
        val scale = max(1, (side / PIXEL_CAMERA_CELL_PX).toInt())
        val px = ((size.width - PIXEL_CAMERA_CELL_PX * scale) / 2f).roundToInt()
        val py = ((size.height - PIXEL_CAMERA_CELL_PX * scale) / 2f).roundToInt()
        drawPixelFrameCrisp(atlas, rect, px, py, scale)
    }
}
