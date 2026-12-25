package work.keepwriting.dshanywhere

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import work.keepwriting.core.PixelChatPolicy
import work.keepwriting.core.FriendshipState
import work.keepwriting.core.TeamHome

/**
 * 像素面板主题（android-pixel-scene-alive 起并入像素皮肤）：像素字体、像素配色、0 圆角与像素边框统一由 PixelTheme.kt
 * 的 PixelHudTheme 提供；保留本入口给既有像素面板调用，经典界面不引用。
 */
@Composable
fun PixelMonospaceTheme(content: @Composable () -> Unit) = PixelHudTheme(content)

/**
 * 像素风私聊容器（方案 A）：直接内嵌既有 BotChatPage + SideChatPanel，外层套 PixelMonospaceTheme。
 * 私聊对话框可收起（fix-android-pixel-private-chat-collapse，与群聊 PixelRoomDialog 同一套做法）：
 * - [modifier] 给定对话框的尺寸（宽屏右侧列宽 / 竖屏贴底高度，收起后为把手），主体与把手都填满它；
 * - 标题区紧凑双行：第 1 行标题（单行省略）+ 心数 + 收起聊天 + 返回，第 2 行分段 + 旁路，可点控件都不小于 48dp；
 * - 收起时主体只隐藏不卸载（paneHidden）：草稿、输入、滚动与控制器状态都留着，并清掉输入焦点；收起后只剩把手，
 *   把手的视觉文案由调用方给（[handleLabel]：宽屏紧凑、竖屏可带 Bot 名），收起 / 展开的可读名都带 Bot 名；
 * - 返回键：旁路没打开时（含收起态）直接 [onBack] 关闭私聊；旁路是模态底部表单，打开时返回键先由它处理；
 * - 收起状态由调用方按 botId 存本机（PhonePrefsStore），本组件只收 collapsed 与回调。
 */
@Composable
fun PixelBotChatView(
    connection: NativeShellConnection,
    botId: String,
    entry: TeamHome.Entry?,
    onBack: () -> Unit,
    onOpenBot: (String) -> Unit,
    /** 好感度（android-pixel-farm-growth t5）：像素内 Bot 私聊标题区显示同款心数；群聊不传（不显示单个心数）。 */
    friendship: FriendshipState? = null,
    /** 对话框的尺寸（宽屏右侧列宽 / 竖屏贴底高度，收起后为把手）：主体与把手都填满它。 */
    modifier: Modifier = Modifier,
    /** 收起状态由调用方按 botId 存本机，这里只收状态与回调。 */
    collapsed: Boolean = false,
    onToggleCollapsed: () -> Unit = {},
    /** 收起后把手上的视觉文案：宽屏窄把手用「聊天」，竖屏横条可带 Bot 名。 */
    handleLabel: String = tr("聊天", "Chat"),
) {
    var showSidePanel by remember(botId) { mutableStateOf(false) }
    var openPartsSignal by remember(botId) { mutableStateOf(0) }
    val rawState = connection.stateSnapshot?.raw
    val hasImageLimits = rawState?.members?.containsKey("imageLimits") == true
    val attachmentsAllowed = PixelChatPolicy.isAttachmentEntryEnabled(hasImageLimits = hasImageLimits, readOnly = false)
    val sandboxSafeBlank = PixelChatPolicy.allowSandboxSubresourceOrNavigation("about:blank")
    val botName = entry?.name ?: botId
    val collapseLabel = tr("收起聊天：$botName", "Collapse chat: $botName")
    val expandLabel = tr("展开聊天：$botName", "Expand chat: $botName")
    val focusManager = LocalFocusManager.current

    LaunchedEffect(botId) {
        connection.chatController.open(botId)
    }
    // 收起时主体只隐藏不卸载：清掉它的输入焦点，键盘不悬空
    LaunchedEffect(collapsed) {
        if (collapsed) focusManager.clearFocus()
    }
    // 返回键（含收起态）：旁路没打开时直接关闭私聊；旁路是模态底部表单，打开时返回键先由它处理
    BackHandler(enabled = !showSidePanel) { onBack() }

    val openSide: () -> Unit = {
        val sid = entry?.sessionId
        if (sid != null) {
            connection.sideChatController.snapshotProvider = {
                connection.chatController.rows.mapNotNull { r ->
                    (r.item as? work.keepwriting.core.ChatRender.Item.Message)?.let { m -> m.fromUser to m.markdown }
                }
            }
            connection.sideChatController.open(sid)
            showSidePanel = true
        } else {
            connection.sideChatController.postNoticeStatic(tr("会话信息不可用，无法侧问", "Session info unavailable"))
        }
    }

    PixelMonospaceTheme {
        Box(modifier = modifier) {
            // 对话框主体：收起时只隐藏不卸载（paneHidden），尺寸由调用方的 modifier 给定
            Column(modifier = Modifier.fillMaxSize().paneHidden(collapsed).pixelPanel()) {
                Surface(tonalElevation = 1.dp) {
                    Column(modifier = Modifier.fillMaxWidth()) {
                        // 第 1 行：标题（单行省略）+ 收起聊天 + 返回
                        // fix-android-pixel-chat-ime-and-layout：心数不再挤在第 1 行（411dp 宽下标题被挤成「私聊：…」），移到第 2 行行尾
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            Text(
                                text = tr("私聊：$botName", "Chat: $botName"),
                                style = MaterialTheme.typography.titleSmall,
                                modifier = Modifier.weight(1f),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            TextButton(
                                onClick = onToggleCollapsed,
                                modifier = Modifier
                                    .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                                    .semantics { contentDescription = collapseLabel }
                            ) {
                                Text(tr("收起聊天", "Collapse chat"))
                            }
                            TextButton(
                                onClick = onBack,
                                modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                            ) {
                                Text(tr("返回", "Back"))
                            }
                        }
                        // 第 2 行：分段 + 旁路（心数用 Spacer(weight) 推到行尾；返工 B3b：只有 Bot 私聊且账本可用时显示，群聊 / Agent 标题不显示）
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 2.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            TextButton(
                                onClick = { openPartsSignal++ },
                                modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                            ) {
                                Text(tr("分段", "Parts"))
                            }
                            TextButton(
                                onClick = openSide,
                                modifier = Modifier
                                    .defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                                    .semantics { contentDescription = tr("打开 Side chat 旁路", "Open Side chat") }
                            ) {
                                Text(tr("旁路", "Side"))
                            }
                            Spacer(Modifier.weight(1f))
                            if (friendship != null) {
                                FriendshipHearts(state = friendship)
                            }
                        }
                    }
                }
                // 聊天面板始终挂载：收起只隐藏不卸载
                Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                    BotChatPage(
                        controller = connection.chatController,
                        botId = botId,
                        parts = emptyList(),
                        entry = entry,
                        avatarApi = connection.manageApi,
                        openPartsSignal = openPartsSignal,
                        onOpenSide = openSide,
                        onOpenBot = onOpenBot,
                        state = rawState,
                        entrySessionId = entry?.sessionId,
                        media = if (attachmentsAllowed && sandboxSafeBlank) connection.media else connection.media,
                        voiceTranscribe = connection.manageApi.transcribe,
                        onInfo = { msg ->
                            // 策略门卫：在线失败不自动重发，手动重试复用同一 requestId
                            val canAuto = PixelChatPolicy.shouldAutoRetrySend(failedOnline = true, queuedOffline = false)
                            if (!canAuto) {
                                PixelChatPolicy.retryRequestId(botId)
                            }
                            connection.postSnackbar(msg)
                        }
                    )
                }
            }
            // 收起后只剩把手（盖在隐藏的主体之上）：不小于 48dp，可读名带 Bot 名，点击展开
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
                            text = handleLabel,
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }
        }
        if (showSidePanel) {
            SideChatPanel(controller = connection.sideChatController, onDismiss = { showSidePanel = false })
        }
    }
}

/**
 * 像素风群聊容器（方案 A）：直接内嵌既有 RoomChatPage，外层套 PixelMonospaceTheme。
 */
@Composable
fun PixelRoomChatView(
    connection: NativeShellConnection,
    roomId: String,
    entry: TeamHome.Entry?,
    memberNames: List<String>,
    memberIds: List<String>,
    onOpenBoard: () -> Unit,
    onOpenBot: (String) -> Unit,
) {
    val rawState = connection.stateSnapshot?.raw
    LaunchedEffect(roomId) {
        connection.roomChatController.open(roomId)
    }
    PixelMonospaceTheme {
        RoomChatPage(
            controller = connection.roomChatController,
            roomId = roomId,
            entry = entry,
            avatarApi = connection.manageApi,
            memberNames = memberNames,
            memberIds = memberIds,
            state = rawState,
            media = connection.media,
            voiceTranscribe = connection.manageApi.transcribe,
            onOpenBot = onOpenBot,
            legacyHost = false,
            onOpenBoard = onOpenBoard,
        )
    }
}
