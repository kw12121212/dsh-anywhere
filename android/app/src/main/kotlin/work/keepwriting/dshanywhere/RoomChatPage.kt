package work.keepwriting.dshanywhere

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilledIconButton
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Send
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import work.keepwriting.core.ChatRender
import work.keepwriting.core.RoomChat
import work.keepwriting.core.TeamHome

/**
 * 群聊页（dsbot-group-chat）：成员消息流（speaker 名称/颜色标识、[PASS] 经 ChatRender
 * 不可见）、公告、@ 提及弹层（成员过滤）、引用聊天选择、停止群/成员、room-progress、
 * 群目标 goal-draft/goal-control。渲染组件与私聊共用（MarkdownText 等）。
 */
@Composable
fun RoomChatPage(
    controller: RoomChatController,
    roomId: String,
    entry: TeamHome.Entry?,
    /** 头像引用解析（dsbot043-presets-room-avatar）：0.4.3 imageRef 经只读 avatar 端点取回。 */
    avatarApi: ManageApi? = null,
    /** 语音听写转写通道（dsbot043-voice-input）：null（或 state 的 live.speech 非真）时不显示麦克风。 */
    voiceTranscribe: ((audioBase64: String, onDone: (text: String?, error: String?) -> Unit) -> Unit)? = null,
    memberNames: List<String> = emptyList(),
    memberIds: List<String> = emptyList(),
    onOpenLink: (String, Boolean) -> Unit = { _, _ -> },
    /** 最近 state 快照（含 live 字段），派生群目标条、群内电脑操作请求与成员工作短语（dsbot-chat-bars-0310）。 */
    state: work.keepwriting.core.Json.Value.Object? = null,
    barInFlight: List<String> = emptyList(),
    onBarAction: (String, String, String) -> Unit = { _, _, _ -> },
    /** 文件与图片取回（dsbot-reader-files）。 */
    media: ChatMedia? = null,
    /** 打开群详情页（dsbot-folders）。 */
    onOpenDetails: () -> Unit = {},
    /** 点按提及 chip 跳对应 Bot 私聊（dsbot047-mentions；botId 参数）。 */
    onOpenBot: (String) -> Unit = {},
    /** 打开群内搜索页（dsbot-group-search）。 */
    onOpenSearch: () -> Unit = {},
    /** 远端 hello 为 LEGACY（0.3.6）：群无 todos/tasks 字段时不显示「待办与任务」入口（dsbot-room-todos-tasks）。 */
    legacyHost: Boolean = true,
    /** 打开群共享待办与任务看板（dsbot-room-todos-tasks）。 */
    onOpenBoard: () -> Unit = {},
    /** 聊天背景（dsbot043-appearance）：群自身背景优先、无则团队背景；null 不渲染任何层。 */
    background: work.keepwriting.core.ChatBackground.Background? = null,
    /** 背景图取回通道（background-picture 只读端点）；null 时图片背景降级为无图。 */
    pictureOf: ((id: String, onReady: (androidx.compose.ui.graphics.ImageBitmap?) -> Unit) -> Unit)? = null,
) {
    val listState = rememberLazyListState()
    val jump = rememberJumpButton(roomId)
    val mediaUi = rememberChatMediaUi()
    OutboxEffects(listState, controller.sendScrollSignal, controller.sentSignal)
    // 待处理停靠区已作答的 id（dsbot-pending-dock）：随聊天记忆，只在主线程增删
    val dockAnswered = remember(roomId) { androidx.compose.runtime.mutableStateListOf<String>() }
    var input by remember { mutableStateOf("") }
    var showMentions by remember { mutableStateOf(false) }
    var showGoalDialog by remember { mutableStateOf(false) }
    var goalText by remember { mutableStateOf("") }
    var showRefPicker by remember { mutableStateOf(false) }
    var showAttachMenu by remember { mutableStateOf(false) }
    val clipboard = LocalClipboardManager.current
    val members = remember(memberNames) { memberNames }
    val context = androidx.compose.ui.platform.LocalContext.current

    // 附件选取（相册 / 文件；与私聊同通道：加入附件栏即上传，就绪后随消息提交）
    val pickImage = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) controller.addAttachmentFromUri(context.contentResolver, uri, pickedAsImage = true)
    }
    val pickFile = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) controller.addAttachmentFromUri(context.contentResolver, uri, pickedAsImage = false)
    }

    // 名册先于首读设置：成员名称与颜色以 state.bots 为先（dsbot-group-rounds）
    val roster = remember(state) { RoomChat.roster(state) }
    // 团队条目索引（android-chat-polish）：群聊发言者头像按 botId 匹配（图片优先/首字符回退）
    val speakerEntries = remember(state) {
        state?.let { raw ->
            work.keepwriting.core.DsbotModels.decodeState(raw)?.let { s ->
                work.keepwriting.core.TeamHome.assemble(s).sections.flatMap { sec -> sec.entries }.associateBy { it.id }
            }
        } ?: emptyMap()
    }
    SideEffect { controller.roster = roster }
    LaunchedEffect(roomId) { controller.open(roomId) }
    LaunchedEffect(controller.jumpSignal) {
        if (controller.rows.isNotEmpty()) listState.scrollToItem(controller.rows.size)
    }

    val roomRaw = remember(state, roomId) {
        (state?.members?.get("rooms") as? work.keepwriting.core.Json.Value.Array)?.items
            ?.firstOrNull { ((it as? work.keepwriting.core.Json.Value.Object)?.members?.get("id") as? work.keepwriting.core.Json.Value.StringValue)?.value == roomId }
            as? work.keepwriting.core.Json.Value.Object
    }
    val goal = remember(roomRaw) { work.keepwriting.core.ChatBars.goal(roomRaw) }
    val showBoard = work.keepwriting.core.RoomBoard.supported(roomRaw, legacyHost)
    val board = remember(roomRaw, work.keepwriting.core.I18n.lang) { work.keepwriting.core.RoomBoard.board(roomRaw) }
    val roomAsks = remember(state, roomId) { work.keepwriting.core.ChatBars.computerAsks(state, roomId = roomId) }
    val roomWork = remember(state, roomId) { work.keepwriting.core.ChatBars.roomWork(state, roomId) }
    // 群工作委派状态（dsbot047-delegations）：0.4.7 live.work.delegations，旧远端无键为空表
    val delegations = remember(state, roomId) { work.keepwriting.core.ChatBars.delegations(state, roomId) }
    val roomIdlePause = remember(state, roomId) { work.keepwriting.core.PausedWork.roomIdlePause(state, roomId) }
    val roomPausedWorks = remember(state, roomId) { work.keepwriting.core.PausedWork.forRoom(state, roomId) }
    val idToName = remember(memberIds, members) { memberIds.zip(members).toMap() }

    // 聊天背景（dsbot043-appearance）：群自身背景优先、无则团队背景；三层绘制垫在整个页面之下
    Box(modifier = Modifier.fillMaxSize()) {
        background?.let { ChatBackgroundLayer(it, pictureOf) }
    // 输入容器随键盘上移（android-chat-polish）：API≤34 adjustResize 下 ime inset 已被窗口消费、此处为空操作；
    // Android 15+ edge-to-edge 下输入区由 imePadding 抬到键盘上方
    Column(modifier = Modifier.fillMaxSize().imePadding()) {
        // 群头像头部（dsbot043-presets-room-avatar）：有照片时显示头像与群名；无照片不占位
        rememberAvatarImage(entry?.avatar, entry?.avatarRef, roomId = roomId, api = avatarApi)?.let { bmp ->
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp)) {
                Image(bmp, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.size(32.dp).clip(CircleShape))
                entry?.name?.let { Text("  $it", style = MaterialTheme.typography.titleSmall) }
            }
        }
        // 0.4.3 群接力上限暂停条与群内暂停工作条（dsbot043-paused-work）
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
        // 群目标条（进行中/起草中/已暂停才显示），点按打开既有目标操作对话框
        if (goal != null) GoalBar(goal) { showGoalDialog = true }
        // 运行中成员的工作短语（live work.rooms；远端未返回时保留原「工作中」行）
        if (roomWork.isNotEmpty()) {
            Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 2.dp)) {
                for ((botId, doing) in roomWork.take(3)) {
                    WorkPhraseLine(tr("${idToName[botId] ?: botId}：${work.keepwriting.core.WorkPhrase.phrase(doing)}", "${idToName[botId] ?: botId}: ${work.keepwriting.core.WorkPhrase.phrase(doing)}"))
                }
                if (roomWork.size > 3) {
                    Text(tr("另有 ${roomWork.size - 3} 位成员工作中", "${roomWork.size - 3} more members working"), style = MaterialTheme.typography.labelSmall)
                }
            }
        } else if (controller.running.isNotEmpty() || members.isNotEmpty()) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 2.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                if (controller.running.isNotEmpty()) {
                    // running 是 bot id：经名册映射为成员名（无映射时保留 id）
                    val names = controller.running.map { idToName[it] ?: it }
                    Text(
                        tr("工作中：${names.joinToString("、").take(24)}", "Working: ${names.joinToString(", ").take(24)}"),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.tertiary,
                        modifier = Modifier.align(Alignment.CenterVertically),
                    )
                }
            }
        }
        // 群工作委派状态行（dsbot047-delegations）：前 2 条 + 溢出计数，含完成时间；旧远端无键整块隐藏
        if (delegations.isNotEmpty()) {
            Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 2.dp)) {
                for (d in delegations.take(2)) {
                    val label = work.keepwriting.core.ChatBars.delegationStatusLabel(d.status)
                    val finished = d.finishedAt?.let {
                        java.text.DateFormat.getDateTimeInstance(java.text.DateFormat.MEDIUM, java.text.DateFormat.SHORT).format(java.util.Date(it))
                    }
                    val name = idToName[d.botId] ?: d.botId
                    WorkPhraseLine(
                        if (finished != null) tr("委派给 $name：$label（$finished）", "Delegated to $name: $label ($finished)")
                        else tr("委派给 $name：$label", "Delegated to $name: $label"),
                    )
                }
                if (delegations.size > 2) {
                    Text(tr("另有 ${delegations.size - 2} 项委派", "${delegations.size - 2} more delegations"), style = MaterialTheme.typography.labelSmall)
                }
            }
        }
        controller.announcement?.let {
            Text(
                tr("公告：$it", "Notice: $it"),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.primary,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
            )
        }
        Box(modifier = Modifier.weight(1f)) {
            if (controller.rows.isEmpty() && controller.outbox.isEmpty()) {
                work.keepwriting.dshanywhere.ui.components.StatusPanel(
                    title = tr("群聊还没有消息", "No messages in this group yet"),
                    modifier = Modifier.align(Alignment.Center),
                )
            } else {
                // pca b1c7d5db：items(List) 把 list[index] 读取延迟到测量期（LazyDsl 内联 contentType/item lambda），
                // rows 由 executor 线程并发增删，scrollToItem 强制重测按旧索引读活表会越界崩溃；
                // 组合期冻结快照（core chatRowsSnapshot），测量期只读不可变副本，索引恒有效。
                val rowsSnapshot = work.keepwriting.core.chatRowsSnapshot(controller.rows)
                LazyColumn(state = listState, modifier = Modifier.fillMaxSize()) {
                    if (controller.canLoadEarlier) {
                        item(key = "load-earlier") {
                            TextButton(onClick = { controller.loadEarlier() }, modifier = Modifier.fillMaxWidth()) {
                                Text(tr("更早的消息", "Earlier messages"))
                            }
                        }
                    }
                    items(rowsSnapshot.size, key = { rowsSnapshot[it].key }) { rowIndex ->
                        val row = rowsSnapshot[rowIndex]
                        when (val item = row.item) {
                            is ChatRender.Item.Message -> MessageBubble(
                                fromUser = item.fromUser,
                                markdown = item.markdown,
                                speakerName = item.speakerName,
                                speakerColorKey = item.speakerColor,
                                via = item.via,
                                mentions = item.mentionBotIds.map { it to (idToName[it] ?: it) },
                                onOpenMention = onOpenBot,
                                onLongPress = { mediaUi.menuFor = item },
                                onCopyBlock = { clipboard.setText(AnnotatedString(it)) },
                                onOpenLink = onOpenLink,
                                // 群里被截断的长帖：「阅读全文」经 file-text（dsbot-reader-files）
                                onReadFull = if (item.wholeFileJson != null && media != null) ({ mediaUi.menuFor = null; mediaUi.readFull(media, item.wholeFileJson!!) { controller.postNotice(it) } }) else null,
                                // 发言者头像（android-chat-polish）：按名册 botId 匹配团队条目（图片优先/首字符回退）
                                speakerAvatar = if (!item.fromUser && item.speakerName != null) ({
                                    val spName = item.speakerName
                                    val spBotId = item.speakerBotId
                                    val spColor = item.speakerColor
                                    ChatSpeakerAvatar(entry = spBotId?.let(speakerEntries::get), name = spName ?: "", colorKey = spColor, api = avatarApi)
                                }) else null,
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
                            is ChatRender.Item.ToolCard -> Text(
                                tr("工具调用：${item.name ?: "未知"}", "Tool call: ${item.name ?: "unknown"}"),
                                style = MaterialTheme.typography.labelMedium,
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 2.dp),
                            )
                            is ChatRender.Item.FileAttachment -> Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable {
                                        // 与私聊同语义：直接交系统应用打开；失败时给出提示
                                        controller.readAttachment(item.refJson) { bytes ->
                                            if (bytes != null) {
                                                val name = item.name ?: "attachment"
                                                if (!AttachmentOpen.openWith(context, name, bytes)) {
                                                    controller.postNotice(tr("没有应用能打开 $name", "No app can open $name"))
                                                }
                                            }
                                        }
                                    }
                                    .padding(horizontal = 12.dp, vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(tr("📎 ${item.name ?: "附件"}", "📎 ${item.name ?: "Attachment"}"), style = MaterialTheme.typography.bodyMedium)
                            }
                            is ChatRender.Item.InteractiveCard -> {
                                // 0.3.10 聊天里的卡片条目是回复记录（只读）；待处理项在下方停靠区（dsbot-pending-dock）
                                CardView(
                                    card = work.keepwriting.core.Cards.asReadOnly(item.card),
                                    onAnswer = { ep, pj -> controller.answerCard(ep, pj) { } },
                                    onNotice = { controller.postNotice(it) },
                                )
                            }
                            is ChatRender.Item.Btw -> Text(
                                "💬 " + item.text,
                                style = MaterialTheme.typography.bodySmall,
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 2.dp),
                            )
                            is ChatRender.Item.ViaTag -> work.keepwriting.core.StagedAttachments.viaLabel(item.via)?.let { label ->
                                Text(
                                    label,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 2.dp),
                                )
                            }
                            is ChatRender.Item.SystemLine -> Text(
                                item.text ?: "",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 2.dp),
                            )
                            is ChatRender.Item.Image -> ChatImageThumb(item, media, pageSessionId = roomId, onOpen = {
                                mediaUi.gallery = ChatRender.gallery(controller.rows.map { it.item }, item)
                            })
                            is ChatRender.Item.TimeSeparator -> ChatTimeSeparator(item.at)
                        }
                    }
                    // 发送箱本地行（发送中 / 未发送点按重试 / 删除；dsbot-outbox-retry）
                    outboxItems(controller.outbox, onRetry = { controller.retryOutbox(it) }, onDelete = { controller.deleteOutbox(it) })
                }
            }
            // 缓存滚动恢复/保存与「回到最新 / N 条新消息」（dsbot-chat-cache）
            ChatScrollSupport(
                chatId = roomId,
                listState = listState,
                jump = jump,
                // 组合期间读 rows（快照隔离，executor 线程并发修改不影响）；只在条数或末行变化时重算
                rowKeys = remember(controller.rows.size, controller.rows.lastOrNull()?.key) { controller.rows.map { it.key } },
                // 末行是用户消息（本机发出的经 feed/刷新确认后带 seq）时跟随到底
                lastIsMine = (controller.rows.lastOrNull()?.item as? ChatRender.Item.Message)?.fromUser == true,
                freezeAway = { controller.streamingText != null },
                restoreSignal = controller.restoreSignal,
                restorePosition = { controller.restorePosition },
                onSave = { i, o -> controller.saveScroll(i, o) },
            )
        }
        ComputerAskCards(asks = roomAsks, inFlight = barInFlight, whoOf = { idToName[it] }) { ask, answer ->
            onBarAction(
                "computer:${ask.id}", "computer-app-answer",
                "{\"id\":${work.keepwriting.core.JsonString.of(ask.id)},\"answer\":\"$answer\"}",
            )
        }
        // 待处理停靠区：群会话与成员群内会话（rooms[].sessionId 与 parts）的提问/卡片，以及 roomId 归属的审批
        val roomSessions = remember(roomRaw) {
            val o = roomRaw?.members
            setOfNotNull((o?.get("sessionId") as? work.keepwriting.core.Json.Value.StringValue)?.value, roomId) +
                ((o?.get("parts") as? work.keepwriting.core.Json.Value.Array)?.items?.mapNotNull { (it as? work.keepwriting.core.Json.Value.StringValue)?.value } ?: emptyList())
        }
        val dockItems = remember(state, roomSessions, dockAnswered.size, work.keepwriting.core.I18n.lang) {
            work.keepwriting.core.PendingDock.collect(state, roomSessions, botId = null, roomId = roomId, answered = dockAnswered.toSet())
        }
        // 按聊天重置停靠区的展开/收起状态
        androidx.compose.runtime.key(roomId) {
            DockArea(
                items = dockItems,
                onAnswer = { ep, pj, done -> controller.answerCard(ep, pj, done) },
                onAnswered = { dockAnswered.add(it) },
                onNotice = { controller.postNotice(it) },
            )
        }
        if (controller.streamingText != null || controller.busy) {
            ThinkingPill(modifier = Modifier.padding(horizontal = 16.dp, vertical = 2.dp))
        }
        // 图标工具栏 + 溢出菜单（android-chat-polish，决策 toolbar-overflow-split）：高频「搜索/＋引用」常驻图标，
        // 低频「进度/统计/目标/详情/群看板」收溢出文本菜单
        var overflow by remember { mutableStateOf(false) }
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            IconButton(onClick = onOpenSearch) {
                Icon(Icons.Filled.Search, contentDescription = tr("搜索", "Search"))
            }
            IconButton(onClick = { showRefPicker = true }, enabled = members.isNotEmpty()) {
                QuoteIcon(MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Spacer(Modifier.weight(1f))
            Box {
                IconButton(onClick = { overflow = true }) {
                    Icon(Icons.Filled.MoreVert, contentDescription = tr("更多操作", "More actions"))
                }
                DropdownMenu(expanded = overflow, onDismissRequest = { overflow = false }) {
                    if (showBoard) DropdownMenuItem(text = { Text(work.keepwriting.core.RoomBoard.Copy.entryLabel(board)) }, onClick = { overflow = false; onOpenBoard() })
                    DropdownMenuItem(text = { Text(tr("进度", "Progress")) }, onClick = { overflow = false; controller.showProgress() })
                    DropdownMenuItem(text = { Text(tr("统计", "Stats")) }, onClick = { overflow = false; controller.showStats(memberIds, members) })
                    DropdownMenuItem(text = { Text(tr("目标", "Goal")) }, onClick = { overflow = false; showGoalDialog = true })
                    DropdownMenuItem(text = { Text(tr("详情", "Details")) }, onClick = { overflow = false; onOpenDetails() })
                }
            }
        }
        controller.notice?.let {
            Text(
                it,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.error,
                maxLines = 2,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 2.dp),
            )
        }
        // 附件栏：后台采样缩略图/文件 chip + 大小 + 上传状态 + 移除/重试（与私聊同构）
        AttachmentPreviewStrip(
            attachments = controller.attachments,
            onRemove = { controller.removeAttachment(it) },
            onRetry = { controller.retryAttachment(it) },
        )
        // 语音听写（dsbot043-voice-input）：live.speech 为真时输入栏左侧按住说话，转写文字追加进输入框
        val dictation = if (voiceTranscribe != null && work.keepwriting.core.VoiceInput.speechLive(state)) {
            rememberVoiceDictation(voiceTranscribe).also { d -> d.onTranscribed = { text -> input += text } }
        } else {
            null
        }
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = { showAttachMenu = true }) {
                Icon(Icons.Filled.Add, contentDescription = tr("添加附件", "Add attachment"))
            }
            dictation?.let { VoiceDictationButton(it) }
            // 回车发送（团队偏好 Enter 键发送）：与发送按钮同条件
            val enterToSend = LocalTeamPrefs.current.enterToSend
            // 切回单行时草稿里的换行折成空格（单行框只显示首行，避免看不见的换行被发出去）
            androidx.compose.runtime.LaunchedEffect(enterToSend) {
                if (enterToSend && input.contains('\n')) input = input.replace('\n', ' ')
            }
            val sendFromKey = {
                val text = input.trim()
                val ready = controller.attachments.all { it.status == "ready" }
                if (!controller.busy && ready && (text.isNotEmpty() || controller.attachments.isNotEmpty()) && controller.sendOrAttach(text)) input = ""
            }
            OutlinedTextField(
                value = input,
                onValueChange = { fresh ->
                    input = fresh
                    // 输入以 @ 结尾触发成员提及弹层
                    showMentions = fresh.isNotEmpty() && fresh.last() == '@'
                },
                placeholder = { Text(tr("发消息（@ 提及成员）", "Message (@ to mention)")) },
                // 单行（用户反馈：群聊输入框两行太高，一行足够）；@ 弹层不受影响。
                // 团队偏好关闭 Enter 发送时回车换行，输入框随换行长高（至多 4 行）
                singleLine = enterToSend,
                maxLines = if (enterToSend) 1 else 4,
                keyboardOptions = enterImeOptions(enterToSend),
                keyboardActions = androidx.compose.foundation.text.KeyboardActions(onSend = { sendFromKey() }),
                modifier = Modifier.weight(1f).enterSends(enterToSend) { sendFromKey() },
            )
            Spacer(Modifier.size(8.dp))
            if (controller.busy) {
                ThinkingPill()
            } else {
                FilledIconButton(
                    onClick = {
                        val text = input.trim()
                        if ((text.isNotEmpty() || controller.attachments.isNotEmpty()) && controller.sendOrAttach(text)) input = ""
                    },
                    enabled = (input.isNotBlank() || controller.attachments.isNotEmpty()) &&
                        controller.attachments.all { it.status == "ready" },
                ) {
                    Icon(Icons.Filled.Send, contentDescription = tr("发送", "Send"))
                }
            }
        }
        dictation?.let { VoiceDictationNotice(it) }
    }
    }

    // 群统计弹窗：逐成员汇总（core 的 BotStatsText 翻译）
    controller.statsText?.let { body ->
        AlertDialog(
            onDismissRequest = { controller.dismissStats() },
            title = { Text(tr("群统计", "Group stats")) },
            text = {
                androidx.compose.foundation.text.selection.SelectionContainer {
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
        // 附件入口底部面板（android-chat-polish，与私聊共享 ChatAttachSheet；群无拍照入口）
        ChatAttachSheet(
            onDismiss = { showAttachMenu = false },
            onPickPhoto = {
                pickImage.launch(androidx.activity.result.PickVisualMediaRequest(
                    ActivityResultContracts.PickVisualMedia.ImageOnly,
                ))
            },
            onPickFile = { pickFile.launch("*/*") },
        )
    }

    // @ 提及弹层：过滤群成员
    if (showMentions && members.isNotEmpty()) {
        AlertDialog(
            onDismissRequest = { showMentions = false },
            title = { Text(tr("提及成员", "Mention a member")) },
            text = {
                Column {
                    members.forEach { name ->
                        TextButton(onClick = {
                            input = input.dropLast(1) + "@" + name + " "
                            showMentions = false
                        }) { Text("@$name") }
                    }
                }
            },
            confirmButton = {},
            dismissButton = { TextButton(onClick = { showMentions = false }) { Text(tr("取消", "Cancel")) } },
        )
    }

    // 群目标：草稿文本 + 控制操作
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

    // 引用聊天：选择一个 Bot 聊天作为上下文（以引用标注随消息发送）
    if (showRefPicker && members.isNotEmpty()) {
        AlertDialog(
            onDismissRequest = { showRefPicker = false },
            title = { Text(tr("引用一个聊天", "Quote a chat")) },
            text = {
                Column {
                    members.forEach { name ->
                        TextButton(onClick = {
                            input = (if (input.isBlank()) "" else input + " ") + tr("（引用了 $name 的聊天）", "(Quoted $name's chat)")
                            showRefPicker = false
                        }) { Text(name) }
                    }
                }
            },
            confirmButton = {},
            dismissButton = { TextButton(onClick = { showRefPicker = false }) { Text(tr("取消", "Cancel")) } },
        )
    }

    // 查看层：长按菜单、阅读器、交付文件菜单、图片查看器（dsbot-reader-files）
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
private fun MessageBubble(
    fromUser: Boolean,
    markdown: String,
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
) {
    // 平铺布局（团队偏好，dsbot-prefs-theme）：不画气泡、整宽靠左，自己的消息以「你」标注
    val flat = LocalTeamPrefs.current.flat
    val viaText = if (fromUser) work.keepwriting.core.StagedAttachments.viaLabel(via) else null
    Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
        horizontalAlignment = if (fromUser && !flat) Alignment.End else Alignment.Start,
    ) {
        Row(verticalAlignment = Alignment.Top) {
            // 群聊发言者头像（android-chat-polish）：图片优先/团队色圆底+首字符回退，与名称标识并存
            if (!fromUser && speakerName != null && speakerAvatar != null && !flat) {
                speakerAvatar()
                Spacer(Modifier.width(8.dp))
            }
            Surface(
                color = when {
                    flat -> androidx.compose.ui.graphics.Color.Transparent
                    fromUser -> MaterialTheme.colorScheme.primaryContainer
                    else -> MaterialTheme.colorScheme.surfaceVariant
                },
                // 气泡圆角取主题令牌（android-chat-polish：large 16dp）。点按不触发复制（易误触，android-chat-polish）；
                // 长按出菜单（dsbot-reader-files），链接手势由 MarkdownText 先消费
                shape = MaterialTheme.shapes.large,
                modifier = (if (flat) Modifier.fillMaxWidth() else Modifier.widthIn(max = 320.dp)).combinedClickable(onClick = {}, onLongClick = { if (!LinkLongPress.recent()) onLongPress() }),
            ) {
                Column(modifier = Modifier.padding(if (flat) 4.dp else 10.dp)) {
                    if (flat && fromUser) Text(tr("你", "You"), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                    if (!fromUser && speakerName != null) {
                        Text(
                            speakerName,
                            style = MaterialTheme.typography.labelSmall,
                            color = speakerColorKey?.let { work.keepwriting.dshanywhere.ui.theme.AppColors().bot(it) } ?: MaterialTheme.colorScheme.primary,
                        )
                    }
                    MarkdownText(markdown, onCopyBlock = onCopyBlock, onOpenLink = onOpenLink)
                    if (onReadFull != null) {
                        TextButton(onClick = onReadFull) { Text(tr("阅读全文", "Read full text")) }
                    }
                }
            }
        }
        if (viaText != null) {
            Text(
                viaText,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = 2.dp, start = 4.dp, end = 4.dp),
            )
        }
        if (mentions.isNotEmpty()) MentionChips(mentions, onOpenMention)
    }
}
