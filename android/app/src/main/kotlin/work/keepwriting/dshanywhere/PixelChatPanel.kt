package work.keepwriting.dshanywhere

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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import work.keepwriting.core.PixelChatPolicy
import work.keepwriting.core.TeamHome

/**
 * 像素风等宽主题：使用系统等宽字体与整数倍字号，不引入自定义像素字体文件。
 */
@Composable
fun PixelMonospaceTheme(content: @Composable () -> Unit) {
    val base = MaterialTheme.typography
    val mono = base.copy(
        titleMedium = base.titleMedium.copy(fontFamily = FontFamily.Monospace, fontSize = 16.sp, lineHeight = 22.sp),
        titleSmall = base.titleSmall.copy(fontFamily = FontFamily.Monospace, fontSize = 14.sp, lineHeight = 20.sp),
        bodyLarge = base.bodyLarge.copy(fontFamily = FontFamily.Monospace, fontSize = 14.sp, lineHeight = 20.sp),
        bodyMedium = base.bodyMedium.copy(fontFamily = FontFamily.Monospace, fontSize = 14.sp, lineHeight = 20.sp),
        bodySmall = base.bodySmall.copy(fontFamily = FontFamily.Monospace, fontSize = 12.sp, lineHeight = 16.sp),
        labelLarge = base.labelLarge.copy(fontFamily = FontFamily.Monospace, fontSize = 14.sp, lineHeight = 18.sp),
        labelMedium = base.labelMedium.copy(fontFamily = FontFamily.Monospace, fontSize = 12.sp, lineHeight = 16.sp),
        labelSmall = base.labelSmall.copy(fontFamily = FontFamily.Monospace, fontSize = 12.sp, lineHeight = 16.sp),
    )
    MaterialTheme(
        colorScheme = MaterialTheme.colorScheme,
        typography = mono,
        shapes = MaterialTheme.shapes,
        content = content
    )
}

/**
 * 像素风私聊容器（方案 A）：直接内嵌既有 BotChatPage + SideChatPanel，外层套 PixelMonospaceTheme。
 */
@Composable
fun PixelBotChatView(
    connection: NativeShellConnection,
    botId: String,
    entry: TeamHome.Entry?,
    onBack: () -> Unit,
    onOpenBot: (String) -> Unit,
) {
    var showSidePanel by remember(botId) { mutableStateOf(false) }
    var openPartsSignal by remember(botId) { mutableStateOf(0) }
    val rawState = connection.stateSnapshot?.raw
    val hasImageLimits = rawState?.members?.containsKey("imageLimits") == true
    val attachmentsAllowed = PixelChatPolicy.isAttachmentEntryEnabled(hasImageLimits = hasImageLimits, readOnly = false)
    val sandboxSafeBlank = PixelChatPolicy.allowSandboxSubresourceOrNavigation("about:blank")

    LaunchedEffect(botId) {
        connection.chatController.open(botId)
    }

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
        Column(modifier = Modifier.fillMaxSize()) {
            Surface(tonalElevation = 1.dp) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    Text(
                        text = tr("私聊：${entry?.name ?: botId}", "Chat: ${entry?.name ?: botId}"),
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.weight(1f)
                    )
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
                    TextButton(
                        onClick = onBack,
                        modifier = Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 48.dp)
                    ) {
                        Text(tr("返回", "Back"))
                    }
                }
            }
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
            onOpenBot = onOpenBot,
            legacyHost = false,
            onOpenBoard = onOpenBoard,
        )
    }
}
