package work.keepwriting.dshanywhere

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import work.keepwriting.core.AvatarShapes
import work.keepwriting.core.ChatRender
import work.keepwriting.core.MessageCollapse
import work.keepwriting.core.TeamHome
import work.keepwriting.dshanywhere.ui.theme.AppColors

/**
 * 私聊页（对齐 DS-Bot 现代视觉与零跳动定位）：
 * - LazyColumn(reverseLayout = true) + 固定 `"bottom-anchor"` 贴底：进页即贴底、长消息不裁切、
 *   流式输出与实时活动行放入消息流内部自然上推、加载更早消息零位移、上翻阅读历史绝不被拉回；
 * - DS-Bot 悬浮圆角输入卡（ChatComposerCard）+ 顶栏统一操作，去除底部冗余双工具栏；
 * - 保留附件、语音听写、待处理停靠区、排队/插话、修复卡、分段切换、统计与媒体查看全部能力。
 */

/** 输入框实际显示内容的持有对象（实现评审 R2）：不是 Compose 状态——只在 onValueChange 与每次重组后的 SideEffect 里更新。BotChatPage 与 RoomChatPage 共用。 */
internal class DraftFieldText(var value: String)

@Composable
fun BotChatPage(
    controller: ChatController,
    botId: String,
    parts: List<String>,
    entry: TeamHome.Entry? = null,
    avatarApi: ManageApi? = null,
    /** 顶栏触发「切换旧分段」弹窗的一次性信号。 */
    openPartsSignal: Int = 0,
    onOpenSide: () -> Unit = {},
    /** 打开 Bot 详情页（dsbot-bot-manage）。 */
    onOpenDetails: () -> Unit = {},
    /** 点按提及 chip 跳对应 Bot 私聊（dsbot047-mentions；botId 参数）。 */
    onOpenBot: (String) -> Unit = {},
    /** DSH Agent 模式（dsbot-member-agents）：隐藏附件与恢复入口。 */
    agentMode: Boolean = false,
    onAgentMenu: () -> Unit = {},
    onOpenLink: (String, Boolean) -> Unit = { _, _ -> },
    state: work.keepwriting.core.Json.Value.Object? = null,
    entrySessionId: String? = null,
    barInFlight: List<String> = emptyList(),
    onBarAction: (String, String, String) -> Unit = { _, _, _ -> },
    queueUpdateSupported: Boolean = true,
    media: ChatMedia? = null,
    onOpenBrowser: ((String) -> Unit)? = null,
    onOpenConnector: ((String) -> Unit)? = null,
    onOpenProviders: (() -> Unit)? = null,
    onOpenTask: ((String) -> Unit)? = null,
    background: work.keepwriting.core.ChatBackground.Background? = null,
    pictureOf: ((id: String, onReady: (androidx.compose.ui.graphics.ImageBitmap?) -> Unit) -> Unit)? = null,
    voiceTranscribe: ((audioBase64: String, onDone: (text: String?, error: String?) -> Unit) -> Unit)? = null,
    onInfo: (String) -> Unit = {},
) {
    val listState = remember(botId) { LazyListState() }
    val jump = rememberJumpButton(botId)
    val mediaUi = rememberChatMediaUi()
    OutboxEffects(listState, controller.sendScrollSignal, controller.sentSignal, jump)
    val dockAnswered = remember(botId) { androidx.compose.runtime.mutableStateListOf<String>() }
    // 输入框草稿（chat-draft-persistence）：按会话键（宿主 + bot/agent + id）从本机装载，每次变化立即保存，不依赖连接状态；
    // 失败回退由 restoreChatDraft 写入并递增 chatDraftRevision，这里重读——只在草稿与当前输入不同时回写，
    // 其它会话的回退不打断正在编辑的光标 / 输入法组合态
    val draftKey = controller.draftKey(botId)
    val prefs = PhonePrefsStore.current
    var input by remember(draftKey) { mutableStateOf(prefs?.loadChatDraft(draftKey) ?: "") }
    // 实现评审 R2（B3）：输入框有自己的编辑缓冲，重组后才换成新内容——退回已写进 input、输入框还没重画时敲字，回调给的是旧缓冲加新字；
    // 用普通持有对象记「输入框实际显示的内容」，每次重组后同步，onValueChange 以它为 base（不以 input 为 base，否则整段覆盖丢掉退回文字）
    val fieldText = remember(draftKey) { DraftFieldText(input) }
    SideEffect { fieldText.value = input }
    fun setDraft(value: String) {
        // 实现评审 R1（B3）：带上页面旧值；失败退回恰好在这一帧到了存储，保存会把退回文字并入，合并结果立即回填输入框
        val base = input
        input = value
        val effective = prefs?.saveChatDraft(draftKey, value, base) ?: value
        if (effective != input) input = effective
    }
    // 输入框回调专用（R2）：base 取缓冲、先把它更新成新值再保存，同一帧连来两次输入也不会把退回文字盖掉
    fun setDraftFromInput(value: String) {
        val base = fieldText.value
        fieldText.value = value
        input = value
        val effective = prefs?.saveChatDraft(draftKey, value, base) ?: value
        if (effective != input) input = effective
    }
    val draftRevision = prefs?.chatDraftRevision ?: 0
    LaunchedEffect(draftRevision, draftKey) {
        val loaded = prefs?.loadChatDraft(draftKey) ?: ""
        if (loaded != input) input = loaded
    }
    var collapseState by remember(botId) { mutableStateOf(MessageCollapse.CollapseState()) }
    var showPartsDialog by remember(botId) { mutableStateOf(false) }
    // 0.4.7 分段链：state.bots[].parts 只列旧分段，去掉当前会话后再加当前段（末项为当前段，下标即 chat cursor.part）
    val partChain = remember(parts, entrySessionId) { work.keepwriting.core.BotParts.partChain(parts, entrySessionId) }
    var showAttachMenu by remember(botId) { mutableStateOf(false) }
    var viewingFile by remember { mutableStateOf<Pair<String, ByteArray>?>(null) }
    val clipboard = LocalClipboardManager.current
    val context = LocalContext.current
    val colors = AppColors()
    val hasBackground = background != null

    val initialPartsSignal = remember(botId) { openPartsSignal }
    LaunchedEffect(botId, openPartsSignal) {
        if (openPartsSignal != initialPartsSignal && partChain.size > 1) showPartsDialog = true
    }

    val pickImage = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) controller.addAttachmentFromUri(context.contentResolver, uri, pickedAsImage = true)
    }
    val pickFile = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) controller.addAttachmentFromUri(context.contentResolver, uri, pickedAsImage = false)
    }
    var cameraUri by remember { mutableStateOf<Uri?>(null) }
    val takePicture = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val uri = cameraUri
        cameraUri = null
        if (uri != null) {
            if (ok) {
                controller.addAttachmentFromUri(context.contentResolver, uri, deleteAfterRead = true, pickedAsImage = true)
            } else {
                runCatching { context.contentResolver.delete(uri, null, null) }
            }
        }
    }
    var pendingSaveBytes by remember { mutableStateOf<ByteArray?>(null) }
    val saveFile = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("*/*")) { uri ->
        val bytes = pendingSaveBytes
        if (uri != null && bytes != null) {
            runCatching {
                context.contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
                onInfo(tr("已保存", "Saved"))
            }.onFailure { controller.postNotice(tr("保存失败", "Save failed")) }
        }
        pendingSaveBytes = null
    }

    LaunchedEffect(botId) { controller.open(botId) }
    val cleanParts = remember(state, botId) { work.keepwriting.core.DsbotModels.cleanPartsOf(state, botId) }
    val rosterNames = remember(state) { work.keepwriting.core.Mentions.rosterNames(state) }

    // 切换分段或强制跳底时回到索引 0（反向列表即精确底缘）
    val initialJump = remember(botId) { controller.jumpSignal }
    LaunchedEffect(botId, controller.jumpSignal) {
        if (controller.jumpSignal != initialJump) {
            jump.onJumped()
            listState.scrollToItem(0, 0)
            jump.onJumpEnded()
        }
    }

    // 目标级呈现（all-platform-chat-cache-first）：只在当前呈现目标等于本页目标时渲染内容/流式/本地行；
    // 目标切换首帧（contentTarget 还是上一目标或 null）绝不先显示上一会话的消息、提示或空态。
    val targetBound = controller.contentTarget == botId
    val rows = if (targetBound) controller.rows else emptyList()
    val outbox = if (targetBound) controller.outbox else emptyList()
    val streamingText = if (targetBound) controller.streamingText else null
    val botExists = remember(state, botId) { work.keepwriting.core.ChatRecovery.botExists(state, botId) }
    val sessionMissing = remember(state, botId, agentMode) { !agentMode && work.keepwriting.core.ChatRecovery.isSessionMissing(state, botId) }
    // 进入对话的显示阶段交给 core 纯逻辑（all-platform-chat-cache-first）：目标未绑定/首屏未落定显示加载态，
    // 有内容优先显示内容，空态只在加载完成且确认无内容时出现；页面只做映射。
    val entryPhase = work.keepwriting.core.ChatEntryState.phase(
        work.keepwriting.core.ChatEntryState.Input(
            targetBound = targetBound,
            loading = controller.openingEmpty,
            offline = controller.offlineHint != null,
            hasRows = rows.isNotEmpty(),
            failed = controller.loadErrorCode != null || sessionMissing,
            offlineEmpty = controller.offlineEmptyText != null,
        ),
    )
    val canRecover = remember(botExists, agentMode, sessionMissing, controller.loadErrorCode, controller.loadErrorMessage, rows.size) {
        work.keepwriting.core.ChatRecovery.shouldOfferSessionRecovery(
            botExists = botExists,
            agentMode = agentMode,
            sessionMissing = sessionMissing,
            loadErrorCode = controller.loadErrorCode,
            loadErrorMessage = controller.loadErrorMessage,
            hasRows = rows.isNotEmpty(),
        )
    }

    val pausedWorks = remember(state, botId, agentMode) {
        if (agentMode) emptyList() else work.keepwriting.core.PausedWork.forBot(state, botId)
    }
    val shownSid = controller.shownSessionId
    val viewingCurrent = shownSid != null && shownSid == entrySessionId
    val canBackgroundTarget = remember(state, shownSid, botId, agentMode, viewingCurrent) {
        if (agentMode || !viewingCurrent) null
        else work.keepwriting.core.QueueSteer.canBackgroundFor(state, shownSid)?.takeIf { it.botId == botId }
    }
    val workEntry = remember(state, botId) { work.keepwriting.core.ChatBars.botWork(state, botId) }
    val botLook = remember(entry, botId) { entry?.look ?: AvatarShapes.lookOf(botId, null, entry?.color) }
    val showActivity = targetBound && (controller.working || controller.busy)
    val livePhrase = if (controller.working && workEntry != null) {
        work.keepwriting.core.WorkPhrase.phrase(workEntry) +
            (if (workEntry.members["roomId"] is work.keepwriting.core.Json.Value.StringValue) tr("（群聊中）", " (in a group)") else "")
    } else {
        null
    }

    Box(modifier = Modifier.fillMaxSize()) {
        background?.let { ChatBackgroundLayer(it, pictureOf) }
        Column(modifier = Modifier.fillMaxSize().imePadding()) {
            if (canBackgroundTarget != null) {
                MoveToBackgroundBar(
                    busy = "move-bg:${canBackgroundTarget.sessionId}" in barInFlight,
                    onMoveToBackground = {
                        val opId = work.keepwriting.core.QueueSteer.newOperationId()
                        onBarAction(
                            "move-bg:${canBackgroundTarget.sessionId}",
                            work.keepwriting.core.QueueSteer.ENDPOINT_MOVE_TO_BACKGROUND,
                            work.keepwriting.core.QueueSteer.moveToBackgroundRequest(canBackgroundTarget, opId),
                        )
                    },
                )
            }
            if (pausedWorks.isNotEmpty()) {
                androidx.compose.runtime.key(botId) {
                    PausedWorkBar(
                        items = pausedWorks,
                        state = state,
                        inFlight = barInFlight,
                        onResume = { item ->
                            onBarAction("paused:${item.id}", "resume-work", work.keepwriting.core.PausedWork.resumeWorkRequest(item.id))
                        },
                        onCancel = { item, reason ->
                            onBarAction("paused:${item.id}", "cancel-work", work.keepwriting.core.PausedWork.cancelWorkRequest(item.id, reason))
                        },
                    )
                }
            }
            // 进入对话的加载态（all-platform-chat-cache-first）：目标未绑定或当前目标首屏（缓存查询/首次刷新）未落定且没有内容时
            // 显示明确加载态，不先给空态；离线查看沿用既有「正在查找本地缓存」提示
            val entryLoading = work.keepwriting.core.ChatEntryState.isEntryLoading(entryPhase)
            val offlineOpening = controller.offlineHint != null && entryLoading
            Box(modifier = Modifier.weight(1f)) {
                if (rows.isEmpty() && outbox.isEmpty() && streamingText == null && (!showActivity || offlineOpening)) {
                    // 离线查看中且本地没有这个聊天的缓存：显示离线提示，而不是加载失败的恢复卡或「还没有消息」（offline-viewing）
                    val offlineEmpty = if (targetBound) controller.offlineEmptyText else null
                    if (offlineEmpty != null && controller.offlineHint != null && controller.loadErrorCode == "network") {
                        work.keepwriting.dshanywhere.ui.components.StatusPanel(
                            title = offlineEmpty,
                            modifier = Modifier.align(Alignment.Center),
                        )
                    } else if (targetBound && (controller.loadErrorCode != null || sessionMissing)) {
                        SessionRecoveryCard(
                            sessionMissing = sessionMissing,
                            loadErrorCode = controller.loadErrorCode,
                            canRecover = canRecover,
                            recovering = controller.recoveringSession,
                            onRetry = { controller.retryOpen() },
                            onRecover = { controller.recoverSession() },
                            modifier = Modifier.align(Alignment.Center),
                        )
                    } else if (offlineOpening) {
                        // 离线查看中首屏读取在途：先不给「还没有消息」，等结果——库里有缓存就上屏，没有才提示暂无缓存
                        work.keepwriting.dshanywhere.ui.components.StatusPanel(
                            title = tr("离线，正在查找本地缓存…", "Offline, looking for cached content…"),
                            modifier = Modifier.align(Alignment.Center),
                        )
                    } else if (entryLoading) {
                        work.keepwriting.dshanywhere.ui.components.StatusPanel(
                            title = tr("加载中…", "Loading…"),
                            modifier = Modifier.align(Alignment.Center),
                        )
                    } else {
                        work.keepwriting.dshanywhere.ui.components.StatusPanel(
                            title = tr("还没有消息，发送第一条开始对话", "No messages yet. Send the first one to start."),
                            modifier = Modifier.align(Alignment.Center),
                        )
                    }
                } else {
                    val bottomPrefixCount = 1 +
                        (if (showActivity) 1 else 0) +
                        (if (streamingText != null) 1 else 0) +
                        outbox.size
                    LazyColumn(
                        state = listState,
                        reverseLayout = true,
                        contentPadding = PaddingValues(top = 8.dp, bottom = 4.dp),
                        modifier = Modifier.fillMaxSize(),
                    ) {
                        // 索引 0：固定底部锚点，贴底时流式增长与新消息到来绝不跳动或裁切
                        item(key = "bottom-anchor") {
                            Spacer(Modifier.height(CHAT_BOTTOM_ANCHOR_DP))
                        }
                        if (showActivity) {
                            item(key = "live-activity") {
                                ChatActivityStreamRow(
                                    phrase = livePhrase,
                                    avatarLook = if (!agentMode) botLook else null,
                                    avatarBotId = if (!agentMode) botId else null,
                                    api = avatarApi,
                                )
                            }
                        }
                        if (streamingText != null) {
                            item(key = "streaming") {
                                StreamingBubble(streamingText)
                            }
                        }
                        outboxItems(
                            entries = outbox,
                            onRetry = { controller.retryOutbox(it) },
                            onDelete = { controller.deleteOutbox(it) },
                            reversed = true,
                        )
                        items(count = rows.size, key = { idx -> rows[rows.lastIndex - idx].key }) { idx ->
                            val chronoIdx = rows.lastIndex - idx
                            val row = rows[chronoIdx]
                            val prevMsg = rows.getOrNull(chronoIdx - 1)?.item as? ChatRender.Item.Message
                            when (val item = row.item) {
                                is ChatRender.Item.Message -> MessageBubble(
                                    fromUser = item.fromUser,
                                    markdown = item.markdown,
                                    chained = prevMsg != null && prevMsg.fromUser == item.fromUser,
                                    via = item.via,
                                    mentions = item.mentionBotIds.map { it to (rosterNames[it] ?: it) },
                                    onOpenMention = onOpenBot,
                                    onLongPress = { mediaUi.menuFor = item },
                                    onCopyBlock = { clipboard.setText(AnnotatedString(it)) },
                                    onOpenLink = onOpenLink,
                                    expanded = collapseState.isExpanded(row.key.toString()),
                                    onToggleCollapse = { collapseState = collapseState.toggle(row.key.toString()) },
                                )
                                is ChatRender.Item.PresentedFile -> PresentedFileRow(
                                    item = item,
                                    progress = media?.progress?.takeIf { it.key == media.keyOf(item) },
                                    onClick = { if (media != null) mediaUi.fileSheet = item },
                                    onCancel = { media?.cancel() },
                                )
                                is ChatRender.Item.UserFile -> UserFileRow(
                                    item = item,
                                    progress = media?.progress?.takeIf { it.key == media.keyOf(item) },
                                    onClick = { if (media != null) mediaUi.userFileSheet = item },
                                    onCancel = { media?.cancel() },
                                )
                                is ChatRender.Item.ToolCard -> ToolCardRow(item)
                                is ChatRender.Item.TimeSeparator -> ChatTimeSeparator(item.at, hasBackground = hasBackground)
                                is ChatRender.Item.Image -> ChatImageThumb(item, media, pageSessionId = controller.shownSessionId, onOpen = {
                                    val refJson = item.attachmentRefJson
                                    if (refJson != null) {
                                        mediaUi.gallery = ChatRender.gallery(rows.map { it.item }, item)
                                    } else {
                                        item.ref?.let { ref ->
                                            runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(ref))) }
                                        }
                                    }
                                })
                                is ChatRender.Item.FileAttachment -> Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 14.dp, vertical = 4.dp)
                                        .clickable {
                                            controller.readAttachment(item.refJson) { bytes ->
                                                if (bytes != null) {
                                                    val name = item.name ?: "attachment"
                                                    if (!AttachmentOpen.openWith(context, name, bytes)) {
                                                        viewingFile = name to bytes
                                                    }
                                                }
                                            }
                                        },
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(tr("📎 ${item.name ?: "附件文件"}", "📎 ${item.name ?: "Attachment"}"), style = MaterialTheme.typography.bodyMedium)
                                }
                                is ChatRender.Item.InteractiveCard -> {
                                    CardView(
                                        card = work.keepwriting.core.Cards.asReadOnly(item.card),
                                        onAnswer = { ep, pj -> controller.answerCard(ep, pj) { } },
                                        onNotice = { controller.postNotice(it) },
                                    )
                                }
                                is ChatRender.Item.Btw -> {
                                    var deleted by remember(row.key) { mutableStateOf(false) }
                                    if (!deleted) {
                                        Surface(
                                            color = MaterialTheme.colorScheme.tertiaryContainer,
                                            shape = RoundedCornerShape(12.dp),
                                            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 3.dp),
                                        ) {
                                            Row(modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                                                Text("💬 ${item.from?.let { "$it: " } ?: ""}${item.text}", style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                                                TextButton(onClick = {
                                                    val sid = controller.shownSessionId
                                                    val id = item.id
                                                    if (sid != null && id != null) {
                                                        controller.answerCard("btw-delete", work.keepwriting.core.PendingDock.Requests.btwDelete(sid, id)) { ok ->
                                                            if (ok) deleted = true
                                                        }
                                                    }
                                                }) { Text(tr("删除", "Delete")) }
                                            }
                                        }
                                    }
                                }
                                is ChatRender.Item.ViaTag -> work.keepwriting.core.StagedAttachments.viaLabel(item.via)?.let { label ->
                                    Text(
                                        label,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = colors.inkMuted,
                                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 2.dp),
                                    )
                                }
                                is ChatRender.Item.SystemLine -> Text(
                                    item.text ?: "",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = colors.inkMuted,
                                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 2.dp),
                                )
                            }
                        }
                        item(key = "earlier-header") {
                            ChatEarlierHeader(
                                canLoadEarlier = controller.canLoadEarlier,
                                loadingEarlier = controller.loadingEarlier,
                                onLoadEarlier = { controller.loadEarlier() },
                            )
                        }
                    }
                    ChatScrollSupport(
                        chatId = botId,
                        listState = listState,
                        jump = jump,
                        rowKeys = remember(rows) { rows.map { it.key } },
                        bottomPrefixCount = bottomPrefixCount,
                        lastIsMine = (rows.lastOrNull()?.item as? ChatRender.Item.Message)?.fromUser == true,
                        restoreSignal = controller.restoreSignal,
                        restoreAnchor = { controller.restoreAnchor },
                        onSave = { atBottom, key, off -> controller.saveScrollAnchor(atBottom, key, off) },
                        onNearTop = { controller.prefetchEarlierPage() },
                    )
                }
            }
            (if (targetBound) controller.notice else null)?.let {
                Text(
                    it,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.error,
                    maxLines = 2,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 3.dp),
                )
            }
            // 在线刷新失败/缓存回退后仍显示缓存内容：内联提示 + 重试（离线由既有的离线提示覆盖，不显示本条）
            if (targetBound && controller.offlineHint == null && rows.isNotEmpty() && controller.syncFailed) {
                SyncFailedNotice(onRetry = { controller.retrySync() })
            }
            AttachmentPreviewStrip(
                attachments = controller.attachments,
                onRemove = { controller.removeAttachment(it) },
                onRetry = { controller.retryAttachment(it) },
            )
            if (sessionMissing && (rows.isNotEmpty() || outbox.isNotEmpty())) {
                SessionRecoveryCard(
                    sessionMissing = true,
                    loadErrorCode = controller.loadErrorCode,
                    canRecover = canRecover,
                    recovering = controller.recoveringSession,
                    onRetry = { controller.retryOpen() },
                    onRecover = { controller.recoverSession() },
                )
            }
            val activeSid = controller.shownSessionId ?: entrySessionId
            val repair = remember(state, botId, activeSid, work.keepwriting.core.I18n.lang) {
                work.keepwriting.core.ChatBars.repair(state, botId, sessionId = activeSid)
            }
            val asks = remember(state, botId) { work.keepwriting.core.ChatBars.computerAsks(state, botId = botId) }
            val tasks = remember(state, botId) { work.keepwriting.core.ChatBars.tasks(state, botId) }
            val computerBusy = remember(state, botId) { work.keepwriting.core.ChatBars.computerBusy(state, botId) }
            val idJson = work.keepwriting.core.JsonString.of(botId)
            if (repair != null) {
                RepairCard(
                    repair = repair,
                    busy = "resume:$botId" in barInFlight,
                    onRetry = { onBarAction("resume:$botId", "resume", "{\"botId\":$idJson}") },
                    onTopUp = { onOpenLink(work.keepwriting.core.ChatBars.TOP_UP_URL, false) },
                    onOpenProviders = onOpenProviders,
                    newPartBusy = controller.startingNewPart,
                    onStartNewPart = if (!agentMode) ({ controller.newPart(repair.failureSessionId) }) else null,
                    onSwitchModel = if (!agentMode) onOpenDetails else null,
                )
            }
            ComputerAskCards(asks = asks, inFlight = barInFlight) { ask, answer ->
                onBarAction(
                    "computer:${ask.id}", "computer-app-answer",
                    "{\"id\":${work.keepwriting.core.JsonString.of(ask.id)},\"answer\":\"$answer\"}",
                )
            }
            if (computerBusy) {
                ComputerStopBar(busy = "computer-stop:$botId" in barInFlight) {
                    onBarAction("computer-stop:$botId", "computer-stop", "{\"botId\":$idJson}")
                }
            }
            if (tasks.isNotEmpty()) {
                TaskBar(
                    tasks = tasks,
                    inFlight = barInFlight,
                    onOpen = onOpenTask?.let { fn -> { task -> fn(task.id) } },
                ) { task ->
                    onBarAction(
                        "task:${task.id}", "bot-stop-task",
                        "{\"botId\":$idJson,\"taskId\":${work.keepwriting.core.JsonString.of(task.id)}}",
                    )
                }
            }
            val dockItems = remember(state, shownSid, viewingCurrent, dockAnswered.size, work.keepwriting.core.I18n.lang) {
                if (shownSid == null) return@remember emptyList()
                work.keepwriting.core.PendingDock.collect(
                    state = state,
                    sessionIds = setOfNotNull(shownSid),
                    botId = botId,
                    roomId = null,
                    answered = dockAnswered.toSet(),
                ).filter { viewingCurrent || (it.kind != work.keepwriting.core.PendingDock.Kind.LEARNING && it.kind != work.keepwriting.core.PendingDock.Kind.HANDOFF) }
            }
            androidx.compose.runtime.key(botId) {
                // 待处理卡限高收紧（fix-android-pixel-chat-ime-and-layout）：按聊天容器实际高度给 DockArea 一个上限，给输入卡 / 发送钮预留 ≥96dp；
                // 经典全屏页走同一页面也传 cap。BoxWithConstraints 是 Column 的无 weight 子项，maxHeight 是扣掉前面固定兄弟后的剩余高，
                // 0.45 倍通常小于可用高一半，键盘弹起与否上限通常都由 cap 决定（卡内可滚动）；焦点在待处理卡内时上限保底 120dp
                //（fix-android-pixel-chat-followups），实际高度仍受剩余高约束，横屏 + 键盘下打字时卡片不会归零
                BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
                    DockArea(
                        items = dockItems,
                        onAnswer = { ep, pj, done -> controller.answerCard(ep, pj, done) },
                        onAnswered = { dockAnswered.add(it) },
                        onNotice = { controller.postNotice(it) },
                        onOpenBrowser = onOpenBrowser,
                        onOpenConnector = onOpenConnector,
                        state = state,
                        maxHeightCap = minOf(maxHeight * 0.45f, (maxHeight - 96.dp).coerceAtLeast(0.dp)),
                    )
                }
            }
            val supportsQueue = remember(state, agentMode, viewingCurrent) {
                !agentMode && viewingCurrent && work.keepwriting.core.QueueSteer.supportsQueue(state)
            }
            val queuedItems = remember(state, shownSid, supportsQueue) {
                if (supportsQueue) work.keepwriting.core.QueueSteer.queueFor(state, shownSid) else emptyList()
            }
            if (queuedItems.isNotEmpty() && shownSid != null) {
                androidx.compose.runtime.key(shownSid) {
                    QueueBar(
                        sessionId = shownSid,
                        items = queuedItems,
                        inFlight = barInFlight,
                        queueUpdateSupported = queueUpdateSupported,
                        onSteerOne = { item ->
                            val lockKey = "queue:$shownSid:${item.id}"
                            if (queueUpdateSupported) {
                                onBarAction(
                                    lockKey,
                                    work.keepwriting.core.QueueSteer.ENDPOINT_QUEUE_UPDATE,
                                    work.keepwriting.core.QueueSteer.queueUpdateSteerRequest(shownSid, item.id),
                                )
                            } else {
                                onBarAction(
                                    lockKey,
                                    work.keepwriting.core.QueueSteer.ENDPOINT_STEER_QUEUE,
                                    work.keepwriting.core.QueueSteer.steerQueueRequest(shownSid, listOf(item.id)),
                                )
                            }
                        },
                        onEditOne = { item, newText ->
                            onBarAction(
                                "queue:$shownSid:${item.id}",
                                work.keepwriting.core.QueueSteer.ENDPOINT_QUEUE_UPDATE,
                                work.keepwriting.core.QueueSteer.queueUpdateEditRequest(shownSid, item.id, newText),
                            )
                        },
                        onRemoveOne = { item ->
                            onBarAction(
                                "queue:$shownSid:${item.id}",
                                work.keepwriting.core.QueueSteer.ENDPOINT_QUEUE_UPDATE,
                                work.keepwriting.core.QueueSteer.queueUpdateRemoveRequest(shownSid, item.id),
                            )
                        },
                        onSteerAll = {
                            val lockKey = "queue:$shownSid:steer-all"
                            if (queueUpdateSupported) {
                                onBarAction(
                                    lockKey,
                                    work.keepwriting.core.QueueSteer.ENDPOINT_QUEUE_UPDATE,
                                    work.keepwriting.core.QueueSteer.queueUpdateSteerAllRequest(shownSid, queuedItems.map { it.id }),
                                )
                            } else {
                                onBarAction(
                                    lockKey,
                                    work.keepwriting.core.QueueSteer.ENDPOINT_STEER_QUEUE,
                                    work.keepwriting.core.QueueSteer.steerQueueRequest(shownSid),
                                )
                            }
                        },
                    )
                }
            }
            val attachmentsReady = controller.attachments.all { it.status == "ready" }
            // 离线查看时带附件也把发送交给控制器，由它提示「离线时暂不支持发送附件」并保留输入（chat-offline-send-queue）：
            // 附件多半因断网上传失败，按就绪态拦下的话发送键没有任何反应，用户不知道这条为什么没排队
            val canTapSend = attachmentsReady || controller.offlineHint != null
            val hasDraft = input.isNotBlank() || controller.attachments.isNotEmpty()
            val dictation = if (voiceTranscribe != null && work.keepwriting.core.VoiceInput.speechLive(state)) {
                rememberVoiceDictation(controller.voiceDictations, draftKey, voiceTranscribe).also { d ->
                    d.onTranscribed = { text -> setDraft(input + text) }
                    // 离线查看（offline-media-outbox）：录音不转写，排进离线语音队列，联网后自动转写发送
                    d.offlineAvailable = { controller.offlineHint != null }
                    d.canQueueOffline = { controller.canQueueOfflineVoice() }
                    // 归属在开始录音时按本页的 botId 快照：切聊天后离线录音仍排进原聊天（offline-voice-target）
                    d.captureOfflineTarget = { controller.snapshotOfflineVoiceTarget(botId) }
                    d.onRecordedOffline = { bytes, target -> controller.queueOfflineVoice(bytes, target) }
                }
            } else {
                null
            }
            val enterToSend = LocalTeamPrefs.current.enterToSend
            val canSendIdle = !controller.working && !(controller.interrupted && !agentMode) && !controller.busy &&
                hasDraft && canTapSend
            // 待复用 requestId（chat-draft-persistence）：失败回退的草稿未编辑就重发时复用原值，避免重复投递；带附件时不复用
            val reusableRequestId = if (controller.attachments.isEmpty()) prefs?.chatDraftRequestId(draftKey) else null
            val doSend: () -> Unit = {
                val text = input.trim()
                // 发送受理后的清除（实现评审 R1 B3）：记下刚发出的内容，受理后只在存储仍是它时才清——发送极快失败、退回已先写进存储的文字不被清掉
                val sentDraft = input
                if (canSendIdle && (text.isNotEmpty() || controller.attachments.isNotEmpty()) && controller.sendOrAttach(text, requestId = reusableRequestId)) {
                    // 清了就清空输入；没清（存储已变）则把存储里的内容回填输入框，退回的文字不丢
                    val cleared = prefs?.clearChatDraft(draftKey, expected = sentDraft) ?: true
                    input = if (cleared) "" else (prefs?.loadChatDraft(draftKey) ?: "")
                }
            }
            ChatComposerCard(
                value = input,
                onValueChange = { setDraftFromInput(it) },
                placeholder = if (agentMode) tr("发送消息给 DSH Agent…", "Message DSH Agent…") else tr("发消息…", "Message…"),
                enterToSend = enterToSend,
                singleLine = false,
                maxLines = 5,
                onAttach = if (!agentMode) ({ showAttachMenu = true }) else null,
                voiceLeading = if (dictation != null) ({ VoiceDictationButton(dictation) }) else null,
                working = controller.working,
                interrupted = controller.interrupted && !agentMode,
                busy = controller.busy,
                canSend = hasDraft && canTapSend,
                onSend = doSend,
                onStop = { controller.stop() },
                onResume = { controller.resume() },
                showQueueSteer = controller.working && supportsQueue && hasDraft,
                queueSteerEnabled = attachmentsReady,
                onQueue = {
                    val text = input.trim()
                    // 发送受理后的清除（实现评审 R1 B3）：同 doSend，只在存储仍是刚发出的内容时才清
                    val sentDraft = input
                    if ((text.isNotEmpty() || controller.attachments.isNotEmpty()) &&
                        controller.sendOrAttach(text, mode = work.keepwriting.core.QueueSteer.MODE_QUEUE, requestId = reusableRequestId)
                    ) {
                        val cleared = prefs?.clearChatDraft(draftKey, expected = sentDraft) ?: true
                        input = if (cleared) "" else (prefs?.loadChatDraft(draftKey) ?: "")
                    }
                },
                onSteer = {
                    val text = input.trim()
                    // 发送受理后的清除（实现评审 R1 B3）：同 doSend，只在存储仍是刚发出的内容时才清
                    val sentDraft = input
                    if ((text.isNotEmpty() || controller.attachments.isNotEmpty()) &&
                        controller.sendOrAttach(text, mode = work.keepwriting.core.QueueSteer.MODE_STEER, requestId = reusableRequestId)
                    ) {
                        val cleared = prefs?.clearChatDraft(draftKey, expected = sentDraft) ?: true
                        input = if (cleared) "" else (prefs?.loadChatDraft(draftKey) ?: "")
                    }
                },
            )
            dictation?.let { VoiceDictationNotice(it) }
        }
    }

    controller.statsText?.let { body ->
        AlertDialog(
            onDismissRequest = { controller.dismissStats() },
            title = { Text(tr("统计", "Stats")) },
            text = {
                SelectionContainer {
                    Text(
                        body,
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier
                            .verticalScroll(rememberScrollState())
                            .heightIn(max = 420.dp),
                    )
                }
            },
            confirmButton = { TextButton(onClick = { controller.dismissStats() }) { Text(tr("关闭", "Close")) } },
        )
    }
    if (showAttachMenu) {
        ChatAttachSheet(
            onDismiss = { showAttachMenu = false },
            onPickPhoto = {
                pickImage.launch(
                    androidx.activity.result.PickVisualMediaRequest(
                        ActivityResultContracts.PickVisualMedia.ImageOnly,
                    ),
                )
            },
            onTakePhoto = {
                val uri = CameraOutput.newUri(context)
                cameraUri = uri
                if (uri != null) takePicture.launch(uri)
            },
            onPickFile = { pickFile.launch("*/*") },
        )
    }
    if (showPartsDialog && partChain.size > 1) {
        AlertDialog(
            onDismissRequest = { showPartsDialog = false },
            title = { Text(tr("切换分段", "Switch part")) },
            text = {
                Column {
                    partChain.forEachIndexed { i, sid ->
                        val isClean = sid in cleanParts
                        TextButton(
                            onClick = {
                                showPartsDialog = false
                                controller.openPart(i, partChain.size)
                            },
                        ) {
                            Text(
                                tr(
                                    "分段 ${i + 1}${if (i == partChain.lastIndex) "（当前）" else ""}${if (isClean) " · 已弃置" else ""}",
                                    "Part ${i + 1}${if (i == partChain.lastIndex) " (current)" else ""}${if (isClean) " · discarded" else ""}",
                                ),
                                color = if (isClean) MaterialTheme.colorScheme.onSurfaceVariant else LocalContentColor.current,
                            )
                        }
                    }
                }
            },
            confirmButton = {},
            dismissButton = {
                TextButton(onClick = { showPartsDialog = false }) { Text(tr("取消", "Cancel")) }
            },
        )
    }
    if (media != null) {
        ChatMediaOverlays(
            ui = mediaUi,
            media = media,
            sessionId = controller.shownSessionId,
            onNotice = { controller.postNotice(it) },
            readAttachment = { ref, cb -> controller.readAttachment(ref, cb) },
        )
    } else {
        mediaUi.gallery?.let { (images, start) ->
            ImageGalleryDialog(
                images = images, start = start,
                load = { image, preview, cb -> val ref = image.attachmentRefJson; if (preview || ref == null) cb(null) else controller.readAttachment(ref, cb) },
                onSave = { bytes -> if (saveToGallery(context, bytes)) onInfo(tr("已保存到相册", "Saved to Photos")) else controller.postNotice(tr("保存失败", "Save failed")) },
                onDismiss = { mediaUi.gallery = null },
            )
        }
        mediaUi.menuFor?.let { m ->
            MessageMenuSheet(
                onDismiss = { mediaUi.menuFor = null },
                onCopy = { clipboard.setText(AnnotatedString(m.markdown)) },
                onSelect = { mediaUi.reader = m.markdown to null },
            )
        }
        mediaUi.reader?.let { (text, note) -> ReaderDialog(text, note) { mediaUi.reader = null } }
    }
    viewingFile?.let { (name, bytes) ->
        Dialog(onDismissRequest = { viewingFile = null }) {
            Surface(shape = MaterialTheme.shapes.large) {
                Column(modifier = Modifier.padding(14.dp)) {
                    Text(tr("文件：$name（${bytes.size} 字节）", "File: $name (${bytes.size} bytes)"), style = MaterialTheme.typography.bodyMedium)
                    Row(horizontalArrangement = Arrangement.End, modifier = Modifier.fillMaxWidth()) {
                        TextButton(onClick = {
                            AttachmentOpen.openWith(context, name, bytes)
                            viewingFile = null
                        }) { Text(tr("用其他应用打开", "Open with another app")) }
                        TextButton(onClick = {
                            pendingSaveBytes = bytes
                            saveFile.launch(name)
                            viewingFile = null
                        }) { Text(tr("保存", "Save")) }
                        TextButton(onClick = { viewingFile = null }) { Text(tr("关闭", "Close")) }
                    }
                }
            }
        }
    }
}

/** 相机输出的 FileProvider URI（dsbot-attachments；拍完读字节即抛弃）。 */
object CameraOutput {
    fun newUri(context: android.content.Context): Uri? = runCatching {
        val dir = java.io.File(context.cacheDir, "camera").apply { mkdirs() }
        val file = java.io.File(dir, "shot-${System.currentTimeMillis()}.jpg")
        androidx.core.content.FileProvider.getUriForFile(
            context, context.packageName + ".fileprovider", file,
        )
    }.getOrNull()
}

@Composable
internal fun MessageBubble(
    fromUser: Boolean,
    markdown: String,
    chained: Boolean = false,
    via: String? = null,
    mentions: List<Pair<String, String>> = emptyList(),
    onOpenMention: (String) -> Unit = {},
    onLongPress: () -> Unit,
    onCopyBlock: (String) -> Unit,
    onOpenLink: (String, Boolean) -> Unit,
    expanded: Boolean = true,
    onToggleCollapse: (() -> Unit)? = null,
) {
    val flat = LocalTeamPrefs.current.flat
    val colors = AppColors()
    val markdownMuted = if (fromUser && !flat) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurfaceVariant
    // 代码块底色是半透明叠层：按气泡实际所在表面合成后，才选得出可读的代码块标题 / 复制色。
    val markdownSurface = when {
        flat -> MaterialTheme.colorScheme.surface
        fromUser -> MaterialTheme.colorScheme.primaryContainer
        else -> MaterialTheme.colorScheme.surfaceContainer
    }
    val collapseEval = remember(markdown) { MessageCollapse.evaluate(markdown) }
    val collapsibleToggleEnabled = onToggleCollapse != null && collapseEval.collapsible
    val viaText = if (fromUser) work.keepwriting.core.StagedAttachments.viaLabel(via) else null
    val topPad = if (chained) 2.dp else 6.dp
    val bubbleShape = when {
        flat -> RoundedCornerShape(0.dp)
        fromUser -> RoundedCornerShape(
            topStart = 18.dp,
            topEnd = if (chained) 6.dp else 18.dp,
            bottomStart = 18.dp,
            bottomEnd = 5.dp,
        )
        else -> RoundedCornerShape(
            topStart = if (chained) 6.dp else 18.dp,
            topEnd = 18.dp,
            bottomStart = 5.dp,
            bottomEnd = 18.dp,
        )
    }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 12.dp, end = 12.dp, top = topPad, bottom = 2.dp),
        horizontalAlignment = if (fromUser && !flat) Alignment.End else Alignment.Start,
    ) {
        Surface(
            color = when {
                flat -> Color.Transparent
                fromUser -> MaterialTheme.colorScheme.primaryContainer
                else -> MaterialTheme.colorScheme.surfaceContainer
            },
            contentColor = when {
                flat -> MaterialTheme.colorScheme.onSurface
                fromUser -> MaterialTheme.colorScheme.onPrimaryContainer
                else -> MaterialTheme.colorScheme.onSurface
            },
            shape = bubbleShape,
            border = if (!flat && !fromUser) BorderStroke(1.dp, colors.hairline) else null,
            // 手机自适应宽度：短消息自然贴合内容，长消息与代码块/表格随屏幕宽度伸展，不硬写桌面固定像素宽
            modifier = (
                when {
                    flat -> Modifier.fillMaxWidth()
                    fromUser -> Modifier.padding(start = 44.dp)
                    else -> Modifier.padding(end = 16.dp)
                }
                ).combinedClickable(
                    onClickLabel = if (collapsibleToggleEnabled) {
                        if (expanded) tr("收起", "Collapse") else tr("展开全文", "Expand full text")
                    } else null,
                    role = if (collapsibleToggleEnabled) Role.Button else null,
                    onClick = {
                        if (collapsibleToggleEnabled) onToggleCollapse?.invoke()
                    },
                    onLongClick = { if (!LinkLongPress.recent()) onLongPress() },
                ),
        ) {
            Column(
                modifier = if (flat) {
                    Modifier.padding(horizontal = 4.dp, vertical = 4.dp)
                } else {
                    Modifier.padding(horizontal = 13.dp, vertical = 9.dp)
                },
            ) {
                if (flat && fromUser && !chained) {
                    Text(tr("你", "You"), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                }
                if (onToggleCollapse != null) {
                    CollapsibleMessageBody(
                        markdown = markdown,
                        expanded = expanded,
                        onToggle = onToggleCollapse,
                        onCopyBlock = onCopyBlock,
                        onOpenLink = onOpenLink,
                        collapse = collapseEval,
                        buttonColor = if (fromUser && !flat) {
                            MaterialTheme.colorScheme.onPrimaryContainer
                        } else {
                            MaterialTheme.colorScheme.primary
                        },
                        muted = markdownMuted,
                        surface = markdownSurface,
                    )
                } else {
                    MarkdownText(markdown, onCopyBlock = onCopyBlock, onOpenLink = onOpenLink, muted = markdownMuted, surface = markdownSurface)
                }
            }
        }
        if (viaText != null) {
            Text(
                viaText,
                style = MaterialTheme.typography.labelSmall,
                color = colors.inkMuted,
                modifier = Modifier.padding(top = 2.dp, start = 4.dp, end = 4.dp),
            )
        }
        if (mentions.isNotEmpty()) MentionChips(mentions, onOpenMention)
    }
}

/** 0.4.7 提及 chips（dsbot047-mentions）：去重保序的「@成员名」，点按跳对应 Bot 私聊。 */
@Composable
internal fun MentionChips(mentions: List<Pair<String, String>>, onOpenMention: (String) -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(top = 3.dp, start = 4.dp, end = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        for ((botId, label) in mentions.take(6)) {
            AssistChip(
                onClick = { onOpenMention(botId) },
                label = { Text("@$label", style = MaterialTheme.typography.labelSmall) },
                modifier = Modifier.height(26.dp),
            )
        }
        if (mentions.size > 6) {
            Text("+${mentions.size - 6}", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.align(Alignment.CenterVertically))
        }
    }
}

@Composable
internal fun StreamingBubble(text: String) {
    val colors = AppColors()
    Row(
        modifier = Modifier.fillMaxWidth().padding(start = 12.dp, end = 28.dp, top = 4.dp, bottom = 4.dp),
        horizontalArrangement = Arrangement.Start,
    ) {
        Surface(
            color = MaterialTheme.colorScheme.surfaceContainer,
            contentColor = MaterialTheme.colorScheme.onSurface,
            shape = RoundedCornerShape(topStart = 18.dp, topEnd = 18.dp, bottomStart = 5.dp, bottomEnd = 18.dp),
            border = BorderStroke(1.dp, colors.hairline),
        ) {
            Column(modifier = Modifier.padding(horizontal = 13.dp, vertical = 9.dp)) {
                MarkdownText(text, surface = MaterialTheme.colorScheme.surfaceContainer)
            }
        }
    }
}

@Composable
internal fun ToolCardRow(item: ChatRender.Item.ToolCard) {
    val colors = AppColors()
    Surface(
        color = colors.subtleFill,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, colors.hairline),
        modifier = Modifier.padding(horizontal = 14.dp, vertical = 3.dp),
    ) {
        Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 7.dp)) {
            Text(
                tr("工具调用：${item.name ?: "未知"}", "Tool call: ${item.name ?: "unknown"}"),
                style = MaterialTheme.typography.labelMedium,
                fontFamily = FontFamily.Monospace,
            )
            item.summary?.let {
                Text(it, style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
            }
        }
    }
}
