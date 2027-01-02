package work.keepwriting.dshanywhere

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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import work.keepwriting.core.AvatarShapes
import work.keepwriting.core.ChatBars
import work.keepwriting.core.ChatRender
import work.keepwriting.core.MessageCollapse
import work.keepwriting.core.RoomChat
import work.keepwriting.core.TeamHome
import work.keepwriting.dshanywhere.ui.theme.AppColors

/**
 * 群聊页（对齐 DS-Bot 现代视觉、无顶部已完成任务占位、零跳动定位）：
 * - 已完成/已终止的委派任务不再堆放在聊天顶部，统一收纳至「群详情」页的委派记录区；
 * - 正在进行中的成员工作与流式内容放入消息流末尾（反向列表紧邻底部锚点），贴底阅读零跳动；
 * - 同成员连续消息自动归组（省略重复头像与名字，缩紧段间距）；
 * - 聊天操作收口至顶栏（搜索 + 溢出菜单），「引用聊天」收进输入卡 `+` 面板。
 */
@Composable
fun RoomChatPage(
    controller: RoomChatController,
    roomId: String,
    entry: TeamHome.Entry?,
    avatarApi: ManageApi? = null,
    voiceTranscribe: ((audioBase64: String, onDone: (text: String?, error: String?) -> Unit) -> Unit)? = null,
    memberNames: List<String> = emptyList(),
    memberIds: List<String> = emptyList(),
    onOpenLink: (String, Boolean) -> Unit = { _, _ -> },
    state: work.keepwriting.core.Json.Value.Object? = null,
    barInFlight: List<String> = emptyList(),
    onBarAction: (String, String, String) -> Unit = { _, _, _ -> },
    media: ChatMedia? = null,
    onOpenDetails: () -> Unit = {},
    onOpenBot: (String) -> Unit = {},
    onOpenSearch: () -> Unit = {},
    legacyHost: Boolean = true,
    onOpenBoard: () -> Unit = {},
    background: work.keepwriting.core.ChatBackground.Background? = null,
    pictureOf: ((id: String, onReady: (androidx.compose.ui.graphics.ImageBitmap?) -> Unit) -> Unit)? = null,
    /** 顶栏触发「群目标」弹窗的一次性信号。 */
    openGoalSignal: Int = 0,
) {
    val listState = remember(roomId) { LazyListState() }
    val jump = rememberJumpButton(roomId)
    val mediaUi = rememberChatMediaUi()
    OutboxEffects(listState, controller.sendScrollSignal, controller.sentSignal, jump)
    val dockAnswered = remember(roomId) { androidx.compose.runtime.mutableStateListOf<String>() }
    // 输入框草稿（chat-draft-persistence）：按会话键（宿主 + room + id）从本机装载，每次变化立即保存，不依赖连接状态；
    // 失败回退由 restoreChatDraft 写入并递增 chatDraftRevision，这里重读——只在草稿与当前输入不同时回写，
    // 其它群的回退不打断正在编辑的光标 / 输入法组合态
    val draftKey = controller.draftKey(roomId)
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
    var showMentions by remember(roomId) { mutableStateOf(false) }
    var showGoalDialog by remember(roomId) { mutableStateOf(false) }
    var collapseState by remember(roomId) { mutableStateOf(MessageCollapse.CollapseState()) }
    var goalText by remember(roomId) { mutableStateOf("") }
    var showRefPicker by remember(roomId) { mutableStateOf(false) }
    var showAttachMenu by remember(roomId) { mutableStateOf(false) }
    var showAnnouncementDialog by remember(roomId) { mutableStateOf(false) }
    val clipboard = LocalClipboardManager.current
    val members = remember(memberNames) { memberNames }
    val context = LocalContext.current
    val colors = AppColors()
    val hasBackground = background != null

    val initialGoalSignal = remember(roomId) { openGoalSignal }
    LaunchedEffect(roomId, openGoalSignal) {
        if (openGoalSignal != initialGoalSignal) showGoalDialog = true
    }

    val pickImage = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) controller.addAttachmentFromUri(context.contentResolver, uri, pickedAsImage = true)
    }
    val pickFile = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) controller.addAttachmentFromUri(context.contentResolver, uri, pickedAsImage = false)
    }

    val roster = remember(state) { RoomChat.roster(state) }
    val speakerEntries = remember(state) {
        state?.let { raw ->
            work.keepwriting.core.DsbotModels.decodeState(raw)?.let { s ->
                TeamHome.assemble(s).sections.flatMap { sec -> sec.entries }.associateBy { it.id }
            }
        } ?: emptyMap()
    }
    SideEffect { controller.roster = roster }
    LaunchedEffect(roomId) { controller.open(roomId) }

    val initialJump = remember(roomId) { controller.jumpSignal }
    LaunchedEffect(roomId, controller.jumpSignal) {
        if (controller.jumpSignal != initialJump) {
            jump.onJumped()
            listState.scrollToItem(0, 0)
            jump.onJumpEnded()
        }
    }

    // 目标级呈现（all-platform-chat-cache-first）：只在当前呈现目标等于本页目标时渲染内容/流式/本地行；
    // 目标切换首帧（contentTarget 还是上一目标或 null）绝不先显示上一群聊的消息、提示或空态。
    val targetBound = controller.contentTarget == roomId
    val rows = if (targetBound) controller.rows else emptyList()
    val outbox = if (targetBound) controller.outbox else emptyList()
    val streamingText = if (targetBound) controller.streamingText else null
    // 进入群聊的显示阶段交给 core 纯逻辑（all-platform-chat-cache-first）：目标未绑定/首屏未落定显示加载态，
    // 有内容优先显示内容，空态只在加载完成且确认无内容时出现；页面只做映射。
    val entryPhase = work.keepwriting.core.ChatEntryState.phase(
        work.keepwriting.core.ChatEntryState.Input(
            targetBound = targetBound,
            loading = controller.openingEmpty,
            offline = controller.offlineHint != null,
            hasRows = rows.isNotEmpty(),
            failed = controller.loadErrorCode != null,
            offlineEmpty = controller.offlineEmptyText != null,
        ),
    )
    val roomRaw = remember(state, roomId) {
        (state?.members?.get("rooms") as? work.keepwriting.core.Json.Value.Array)?.items
            ?.firstOrNull { ((it as? work.keepwriting.core.Json.Value.Object)?.members?.get("id") as? work.keepwriting.core.Json.Value.StringValue)?.value == roomId }
            as? work.keepwriting.core.Json.Value.Object
    }
    val goal = remember(roomRaw) { ChatBars.goal(roomRaw) }
    val roomAsks = remember(state, roomId) { ChatBars.computerAsks(state, roomId = roomId) }
    val roomWork = remember(state, roomId) { ChatBars.roomWork(state, roomId) }
    // 只在消息流底部呈现「正在进行」的委派或成员工作；已完成/失败/停止的委派绝不放在聊天顶部占位
    val activeDelegations = remember(state, roomId) { ChatBars.activeDelegations(state, roomId) }
    val roomIdlePause = remember(state, roomId) { work.keepwriting.core.PausedWork.roomIdlePause(state, roomId) }
    val roomPausedWorks = remember(state, roomId) { work.keepwriting.core.PausedWork.forRoom(state, roomId) }
    val idToName = remember(memberIds, members) { memberIds.zip(members).toMap() }

    // 合并为流内实时活动列表（去重：同一成员优先显示 roomWork 详细短语，其次进行中委派，再次 running）
    val activeLines = remember(roomWork, activeDelegations, controller.running, idToName, speakerEntries, work.keepwriting.core.I18n.lang) {
        val seen = LinkedHashSet<String>()
        val out = ArrayList<Triple<String, AvatarShapes.Look?, String>>()
        for ((bid, doing) in roomWork) {
            if (seen.add(bid)) {
                val name = idToName[bid] ?: speakerEntries[bid]?.name ?: bid
                val look = speakerEntries[bid]?.look ?: AvatarShapes.lookOf(bid, null, speakerEntries[bid]?.color)
                val phrase = tr("$name：${work.keepwriting.core.WorkPhrase.phrase(doing)}", "$name: ${work.keepwriting.core.WorkPhrase.phrase(doing)}")
                out.add(Triple(bid, look, phrase))
            }
        }
        for (d in activeDelegations) {
            if (seen.add(d.botId)) {
                val name = idToName[d.botId] ?: speakerEntries[d.botId]?.name ?: d.botId
                val look = speakerEntries[d.botId]?.look ?: AvatarShapes.lookOf(d.botId, null, speakerEntries[d.botId]?.color)
                val statusLabel = ChatBars.delegationStatusLabel(d.status)
                out.add(Triple(d.botId, look, tr("$name · $statusLabel", "$name · $statusLabel")))
            }
        }
        for (bid in controller.running) {
            if (seen.add(bid)) {
                val name = idToName[bid] ?: speakerEntries[bid]?.name ?: bid
                val look = speakerEntries[bid]?.look ?: AvatarShapes.lookOf(bid, null, speakerEntries[bid]?.color)
                out.add(Triple(bid, look, tr("$name 工作中…", "$name is working…")))
            }
        }
        out
    }
    // 停止入口只给正在本群工作的成员（成员工作条与流式提示）；只有委派记录的成员未必在跑，不给停止
    val workingMembers = remember(roomWork, controller.running) { roomWork.map { it.first }.toSet() + controller.running }
    val showLiveActivity = targetBound && (activeLines.isNotEmpty() || controller.busy)

    Box(modifier = Modifier.fillMaxSize()) {
        background?.let { ChatBackgroundLayer(it, pictureOf) }
        Column(modifier = Modifier.fillMaxSize().imePadding()) {
            // 仅真正需要用户操作的控制条保留在顶部，且保持轻薄不堆叠历史状态
            if (roomIdlePause != null) {
                RoomIdlePauseBar(
                    pause = roomIdlePause,
                    busy = "room-pause:$roomId" in barInFlight,
                    onContinue = {
                        onBarAction("room-pause:$roomId", "resume-room-pause", work.keepwriting.core.PausedWork.resumeRoomPauseRequest(roomId))
                    },
                )
            }
            if (roomPausedWorks.isNotEmpty()) {
                androidx.compose.runtime.key(roomId) {
                    PausedWorkBar(
                        items = roomPausedWorks,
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
            if (goal != null) GoalBar(goal) { showGoalDialog = true }
            controller.announcement?.takeIf { it.isNotBlank() }?.let { ann ->
                Surface(
                    color = colors.subtleFill,
                    shape = RoundedCornerShape(12.dp),
                    border = BorderStroke(1.dp, colors.hairline),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 4.dp)
                        .clickable { showAnnouncementDialog = true },
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                    ) {
                        Text(
                            tr("公告", "Notice"),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.primary,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Text(
                            ann.replace('\n', ' '),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
            // 空列表且没有来自 state 的运行状态、目标进度等活动时才显示中央状态面板
            // 进入群聊的加载态（all-platform-chat-cache-first）：目标未绑定或首屏未落定且无内容时显示加载中，不先给空态
            val entryLoading = work.keepwriting.core.ChatEntryState.isEntryLoading(entryPhase)
            val emptyWithoutActivity = rows.isEmpty() && outbox.isEmpty() && streamingText == null && !showLiveActivity
            Box(modifier = Modifier.weight(1f)) {
                if (emptyWithoutActivity) {
                    // 离线查看中且本地没有这个群的缓存：显示离线提示而不是「群聊还没有消息」；首屏读取在途时先说明在找缓存
                    val offlineEmpty = if (targetBound) controller.offlineEmptyText else null
                    val failed = targetBound && controller.loadErrorCode != null
                    work.keepwriting.dshanywhere.ui.components.StatusPanel(
                        title = when {
                            offlineEmpty != null && controller.offlineHint != null -> offlineEmpty
                            controller.offlineHint != null && entryLoading ->
                                tr("离线，正在查找本地缓存…", "Offline, looking for cached content…")
                            entryLoading -> tr("加载中…", "Loading…")
                            failed -> if (controller.loadErrorCode == "network")
                                tr("加载群聊失败（网络）", "Could not load group chat (network)")
                            else tr("加载群聊失败", "Could not load group chat")
                            else -> tr("群聊还没有消息", "No messages in this group yet")
                        },
                        actions = if (failed) listOf(
                            work.keepwriting.dshanywhere.ui.components.StatusAction(tr("重试", "Retry"), { controller.retryOpen() }),
                        ) else emptyList(),
                        error = failed,
                        modifier = Modifier.align(Alignment.Center),
                    )
                } else {
                    val bottomPrefixCount = 1 +
                        (if (showLiveActivity) 1 else 0) +
                        (if (streamingText != null) 1 else 0) +
                        outbox.size
                    LazyColumn(
                        state = listState,
                        reverseLayout = true,
                        contentPadding = PaddingValues(top = 8.dp, bottom = 4.dp),
                        modifier = Modifier.fillMaxSize(),
                    ) {
                        item(key = "bottom-anchor") {
                            Spacer(Modifier.height(CHAT_BOTTOM_ANCHOR_DP))
                        }
                        if (showLiveActivity) {
                            item(key = "live-activity") {
                                Column(modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp)) {
                                    if (activeLines.isEmpty()) {
                                        ChatActivityStreamRow(phrase = null)
                                    } else {
                                        for ((bid, look, phrase) in activeLines.take(2)) {
                                            ChatActivityStreamRow(
                                                phrase = phrase,
                                                avatarLook = look,
                                                avatarBotId = bid,
                                                api = avatarApi,
                                                onStop = if (bid in workingMembers) ({ controller.stopMember(bid) }) else null,
                                                stopping = bid in controller.stoppingMembers,
                                                memberName = idToName[bid] ?: speakerEntries[bid]?.name ?: bid,
                                            )
                                        }
                                        if (activeLines.size > 2) {
                                            Text(
                                                tr("另有 ${activeLines.size - 2} 位成员工作中", "${activeLines.size - 2} more members working"),
                                                style = MaterialTheme.typography.labelSmall,
                                                color = colors.inkMuted,
                                                modifier = Modifier.padding(start = 50.dp, bottom = 4.dp),
                                            )
                                        }
                                    }
                                }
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
                                is ChatRender.Item.Message -> {
                                    val chained = prevMsg != null && prevMsg.fromUser == item.fromUser && (
                                        item.fromUser ||
                                            (item.speakerBotId != null && item.speakerBotId == prevMsg.speakerBotId) ||
                                            (item.speakerBotId == null && item.speakerName != null && item.speakerName == prevMsg.speakerName)
                                        )
                                    val spEntry = item.speakerBotId?.let(speakerEntries::get)
                                    RoomMessageBubble(
                                        fromUser = item.fromUser,
                                        markdown = item.markdown,
                                        chained = chained,
                                        speakerName = item.speakerName,
                                        speakerColorKey = spEntry?.look?.color ?: item.speakerColor,
                                        via = item.via,
                                        mentions = item.mentionBotIds.map { it to (idToName[it] ?: it) },
                                        onOpenMention = onOpenBot,
                                        onLongPress = { mediaUi.menuFor = item },
                                        onCopyBlock = { clipboard.setText(AnnotatedString(it)) },
                                        onOpenLink = onOpenLink,
                                        onReadFull = if (item.wholeFileJson != null && media != null) {
                                            { mediaUi.menuFor = null; mediaUi.readFull(media, item.wholeFileJson!!) { controller.postNotice(it) } }
                                        } else {
                                            null
                                        },
                                        speakerAvatar = if (!item.fromUser && item.speakerName != null) {
                                            {
                                                val spLook = spEntry?.look ?: AvatarShapes.lookOf(
                                                    botId = item.speakerBotId ?: item.speakerName ?: "",
                                                    avatar = null,
                                                    color = item.speakerColor,
                                                )
                                                BotAvatar(
                                                    look = spLook,
                                                    photo = spEntry?.avatar,
                                                    photoRef = spEntry?.avatarRef,
                                                    botId = item.speakerBotId,
                                                    api = avatarApi,
                                                    size = 20.dp,
                                                )
                                            }
                                        } else {
                                            null
                                        },
                                        expanded = collapseState.isExpanded(row.key.toString()),
                                        onToggleCollapse = { collapseState = collapseState.toggle(row.key.toString()) },
                                    )
                                }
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
                                is ChatRender.Item.FileAttachment -> Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable {
                                            controller.readAttachment(item.refJson) { bytes ->
                                                if (bytes != null) {
                                                    val name = item.name ?: "attachment"
                                                    if (!AttachmentOpen.openWith(context, name, bytes)) {
                                                        controller.postNotice(tr("没有应用能打开 $name", "No app can open $name"))
                                                    }
                                                }
                                            }
                                        }
                                        .padding(horizontal = 14.dp, vertical = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(tr("📎 ${item.name ?: "附件"}", "📎 ${item.name ?: "Attachment"}"), style = MaterialTheme.typography.bodyMedium)
                                }
                                is ChatRender.Item.InteractiveCard -> {
                                    CardView(
                                        card = work.keepwriting.core.Cards.asReadOnly(item.card),
                                        onAnswer = { ep, pj -> controller.answerCard(ep, pj) { } },
                                        onNotice = { controller.postNotice(it) },
                                    )
                                }
                                is ChatRender.Item.Btw -> Text(
                                    "💬 " + item.text,
                                    style = MaterialTheme.typography.bodySmall,
                                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 2.dp),
                                )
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
                                is ChatRender.Item.Image -> ChatImageThumb(item, media, pageSessionId = roomId, onOpen = {
                                    mediaUi.gallery = ChatRender.gallery(rows.map { it.item }, item)
                                })
                                is ChatRender.Item.TimeSeparator -> ChatTimeSeparator(item.at, hasBackground = hasBackground)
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
                        chatId = roomId,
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
            ComputerAskCards(asks = roomAsks, inFlight = barInFlight, whoOf = { idToName[it] }) { ask, answer ->
                onBarAction(
                    "computer:${ask.id}", "computer-app-answer",
                    "{\"id\":${work.keepwriting.core.JsonString.of(ask.id)},\"answer\":\"$answer\"}",
                )
            }
            val roomSessions = remember(roomRaw) {
                val o = roomRaw?.members
                setOfNotNull((o?.get("sessionId") as? work.keepwriting.core.Json.Value.StringValue)?.value, roomId) +
                    ((o?.get("parts") as? work.keepwriting.core.Json.Value.Array)?.items?.mapNotNull { (it as? work.keepwriting.core.Json.Value.StringValue)?.value } ?: emptyList())
            }
            val dockItems = remember(state, roomSessions, dockAnswered.size, work.keepwriting.core.I18n.lang) {
                work.keepwriting.core.PendingDock.collect(state, roomSessions, botId = null, roomId = roomId, answered = dockAnswered.toSet())
            }
            androidx.compose.runtime.key(roomId) {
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
                        maxHeightCap = minOf(maxHeight * 0.45f, (maxHeight - 96.dp).coerceAtLeast(0.dp)),
                    )
                }
            }
            // 离线查看中本地没有这个群的缓存、但列表区仍显示着来自上次 state 的目标进度与运行状态：离线提示显示在这里
            // （空列表时已在列表区中央显示，不重复）
            val offlineEmptyNotice = if (targetBound) controller.offlineEmptyText else null
            if (offlineEmptyNotice != null && controller.offlineHint != null && !emptyWithoutActivity) {
                Text(
                    offlineEmptyNotice,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 3.dp),
                )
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
            val dictation = if (voiceTranscribe != null && work.keepwriting.core.VoiceInput.speechLive(state)) {
                rememberVoiceDictation(controller.voiceDictations, draftKey, voiceTranscribe).also { d ->
                    d.onTranscribed = { text -> setDraft(input + text) }
                    // 离线查看（offline-media-outbox）：录音不转写，排进离线语音队列，联网后自动转写发送
                    d.offlineAvailable = { controller.offlineHint != null }
                    d.canQueueOffline = { controller.canQueueOfflineVoice() }
                    // 归属在开始录音时按本页的 roomId 快照：切聊天后离线录音仍排进原群（offline-voice-target）
                    d.captureOfflineTarget = { controller.snapshotOfflineVoiceTarget(roomId) }
                    d.onRecordedOffline = { bytes, target -> controller.queueOfflineVoice(bytes, target) }
                }
            } else {
                null
            }
            val enterToSend = LocalTeamPrefs.current.enterToSend
            LaunchedEffect(enterToSend) {
                // 回车发送模式下把已有草稿里的换行压成空格：同样走 setDraft，保存的草稿与输入框一致
                if (enterToSend && input.contains('\n')) setDraft(input.replace('\n', ' '))
            }
            val attachmentsReady = controller.attachments.all { it.status == "ready" }
            // 离线查看时带附件也把发送交给控制器，由它提示「离线时暂不支持发送附件」并保留输入（chat-offline-send-queue）：
            // 附件多半因断网上传失败，按就绪态拦下的话发送键没有任何反应，用户不知道这条为什么没排队
            val canTapSend = attachmentsReady || controller.offlineHint != null
            val hasDraft = input.isNotBlank() || controller.attachments.isNotEmpty()
            // 待复用 requestId（chat-draft-persistence）：失败回退的草稿未编辑就重发时复用原值，避免重复投递；带附件时不复用
            val reusableRequestId = if (controller.attachments.isEmpty()) prefs?.chatDraftRequestId(draftKey) else null
            val doSend: () -> Unit = {
                val text = input.trim()
                // 发送受理后的清除（实现评审 R1 B3）：记下刚发出的内容，受理后只在存储仍是它时才清——发送极快失败、退回已先写进存储的文字不被清掉
                val sentDraft = input
                if (!controller.busy && canTapSend && (text.isNotEmpty() || controller.attachments.isNotEmpty()) && controller.sendOrAttach(text, requestId = reusableRequestId)) {
                    // 清了就清空输入；没清（存储已变）则把存储里的内容回填输入框，退回的文字不丢
                    val cleared = prefs?.clearChatDraft(draftKey, expected = sentDraft) ?: true
                    input = if (cleared) "" else (prefs?.loadChatDraft(draftKey) ?: "")
                }
            }
            ChatComposerCard(
                value = input,
                onValueChange = { fresh ->
                    setDraftFromInput(fresh)
                    showMentions = fresh.isNotEmpty() && fresh.last() == '@'
                },
                placeholder = tr("发消息（@ 提及成员）", "Message (@ to mention)"),
                enterToSend = enterToSend,
                singleLine = enterToSend,
                maxLines = if (enterToSend) 1 else 4,
                onAttach = { showAttachMenu = true },
                voiceLeading = if (dictation != null) ({ VoiceDictationButton(dictation) }) else null,
                busy = controller.busy,
                canSend = hasDraft && canTapSend,
                onSend = doSend,
            )
            dictation?.let { VoiceDictationNotice(it) }
        }
    }

    if (showAnnouncementDialog && controller.announcement != null) {
        AlertDialog(
            onDismissRequest = { showAnnouncementDialog = false },
            title = { Text(tr("群公告", "Group notice")) },
            text = {
                SelectionContainer {
                    Text(
                        controller.announcement ?: "",
                        style = MaterialTheme.typography.bodyMedium,
                        modifier = Modifier.verticalScroll(rememberScrollState()).heightIn(max = 360.dp),
                    )
                }
            },
            confirmButton = { TextButton(onClick = { showAnnouncementDialog = false }) { Text(tr("关闭", "Close")) } },
        )
    }
    controller.statsText?.let { body ->
        AlertDialog(
            onDismissRequest = { controller.dismissStats() },
            title = { Text(tr("群统计", "Group stats")) },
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
            onPickFile = { pickFile.launch("*/*") },
            onQuoteChat = if (members.isNotEmpty()) ({ showRefPicker = true }) else null,
        )
    }
    if (showMentions && members.isNotEmpty()) {
        AlertDialog(
            onDismissRequest = { showMentions = false },
            title = { Text(tr("提及成员", "Mention a member")) },
            text = {
                Column {
                    members.forEach { name ->
                        TextButton(onClick = {
                            setDraft(input.dropLast(1) + "@" + name + " ")
                            showMentions = false
                        }) { Text("@$name") }
                    }
                }
            },
            confirmButton = {},
            dismissButton = { TextButton(onClick = { showMentions = false }) { Text(tr("取消", "Cancel")) } },
        )
    }
    if (showGoalDialog) {
        AlertDialog(
            onDismissRequest = { showGoalDialog = false },
            title = { Text(tr("群目标", "Group goal")) },
            text = {
                Column {
                    OutlinedTextField(
                        value = goalText,
                        onValueChange = { goalText = it },
                        placeholder = { Text(tr("写下这个群要达成什么（≤2000 字）", "Write what this group should achieve (≤ 2000 chars)")) },
                        maxLines = 4,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    TextButton(onClick = {
                        if (goalText.isNotBlank()) controller.goalDraft(goalText.trim())
                        goalText = ""
                    }) { Text(tr("生成草稿", "Draft")) }
                    TextButton(onClick = { controller.goalControl("confirm") }) { Text(tr("确认草稿", "Confirm draft")) }
                    TextButton(onClick = { controller.goalControl("advance") }) { Text(tr("推进下一阶段", "Next stage")) }
                }
            },
            confirmButton = {},
            dismissButton = { TextButton(onClick = { showGoalDialog = false }) { Text(tr("关闭", "Close")) } },
        )
    }
    if (showRefPicker && members.isNotEmpty()) {
        AlertDialog(
            onDismissRequest = { showRefPicker = false },
            title = { Text(tr("引用一个聊天", "Quote a chat")) },
            text = {
                Column {
                    members.forEach { name ->
                        TextButton(onClick = {
                            setDraft((if (input.isBlank()) "" else input + " ") + tr("（引用了 $name 的聊天）", "(Quoted $name's chat)"))
                            showRefPicker = false
                        }) { Text(name) }
                    }
                }
            },
            confirmButton = {},
            dismissButton = { TextButton(onClick = { showRefPicker = false }) { Text(tr("取消", "Cancel")) } },
        )
    }
    if (media != null) {
        ChatMediaOverlays(
            ui = mediaUi,
            media = media,
            sessionId = roomId,
            onNotice = { controller.postNotice(it) },
            readAttachment = { ref, cb -> controller.readAttachment(ref, cb) },
        )
    }
}

@Composable
private fun RoomMessageBubble(
    fromUser: Boolean,
    markdown: String,
    chained: Boolean,
    speakerName: String?,
    speakerColorKey: String?,
    via: String? = null,
    mentions: List<Pair<String, String>> = emptyList(),
    onOpenMention: (String) -> Unit = {},
    speakerAvatar: (@Composable () -> Unit)? = null,
    onLongPress: () -> Unit,
    onCopyBlock: (String) -> Unit,
    onOpenLink: (String, Boolean) -> Unit,
    onReadFull: (() -> Unit)? = null,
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
    val topPad = if (chained) 2.dp else 7.dp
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
        // 手机窄屏优化：不占用左侧固定头像槽（避免窄屏下压缩正文与代码块宽度），
        // 改为「20dp 迷你 DS-Bot 头像 + 成员名」紧凑单行头置于气泡上方，连续发言自动折叠隐藏。
        if (!fromUser && speakerName != null && !chained && !flat) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.padding(start = 2.dp, bottom = 4.dp),
            ) {
                speakerAvatar?.invoke()
                Text(
                    speakerName,
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = speakerColorKey?.let { colors.markInk(it) } ?: MaterialTheme.colorScheme.primary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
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
                if (flat && !fromUser && speakerName != null && !chained) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier.padding(bottom = 2.dp),
                    ) {
                        speakerAvatar?.invoke()
                        Text(
                            speakerName,
                            style = MaterialTheme.typography.labelMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = speakerColorKey?.let { colors.markInk(it) } ?: MaterialTheme.colorScheme.primary,
                        )
                    }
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
                if (onReadFull != null) {
                    TextButton(onClick = onReadFull) { Text(tr("阅读全文", "Read full text")) }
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
