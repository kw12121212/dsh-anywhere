package work.keepwriting.dshanywhere

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import work.keepwriting.core.AvatarShapes
import work.keepwriting.core.BotManage
import work.keepwriting.core.ChatBars
import work.keepwriting.core.GroupManage
import work.keepwriting.core.Json
import work.keepwriting.core.TeamHome
import work.keepwriting.dshanywhere.ui.theme.AppColors

/** 可搜索的 Bot 多选（成员选择与新建群共用）；私有 Bot 不出现在候选中。 */
@Composable
private fun MemberChecklist(state: Json.Value.Object?, selected: List<String>, locked: String?, onToggle: (String) -> Unit, modifier: Modifier = Modifier) {
    var query by remember { mutableStateOf("") }
    val list = GroupManage.candidates(state, query)
    Column(modifier = modifier) {
        OutlinedTextField(value = query, onValueChange = { query = it }, singleLine = true, label = { Text(tr("搜索 Bot", "Search Bots")) }, modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp))
        LazyColumn(modifier = Modifier.fillMaxWidth()) {
            items(list, key = { it.id }) { c ->
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().clickable(enabled = c.id != locked) { onToggle(c.id) }.padding(horizontal = 16.dp, vertical = 4.dp)) {
                    Checkbox(checked = c.id in selected, enabled = c.id != locked, onCheckedChange = { onToggle(c.id) })
                    Text(c.name + (if (c.isMain) " · Main" else "") + (if (c.id == locked) tr("（管理员）", " (admin)") else ""), style = MaterialTheme.typography.bodyLarge)
                }
            }
        }
    }
}

/**
 * 群详情页（dsbot-folders / dsbot-group-manage / dsbot047-delegations）：
 * 群名、公告、成员（含 DS-Bot 形象胶囊）、委派记录（对齐网页端 GroupDelegations，不再占聊天顶部）、
 * 管理员、回复模式、统一权限、工作文件夹、侧栏置顶/隐藏、删除。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun RoomDetailsPage(
    state: Json.Value.Object?,
    roomId: String,
    api: ManageApi,
    onPickFolder: () -> Unit,
    onDeleted: () -> Unit,
    onOpenMemory: () -> Unit = {},
    onOpenApprovalReviews: () -> Unit = {},
    roomAvatars: Boolean = false,
    onOpenAvatars: () -> Unit = {},
) {
    val room = GroupManage.roomOf(state, roomId)
    if (room == null) {
        Column(modifier = Modifier.fillMaxSize(), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
            Text(tr("找不到这个群聊，它可能已被删除", "This group chat was not found. It may have been deleted"))
            TextButton(onClick = onDeleted) { Text(tr("回到团队", "Back to team")) }
        }
        return
    }
    var error by remember(roomId) { mutableStateOf<String?>(null) }
    var picker by remember { mutableStateOf<String?>(null) }
    var confirmDelete by remember { mutableStateOf(false) }
    var showAllDelegations by remember(roomId) { mutableStateOf(false) }
    val bots = GroupManage.bots(state)
    val botEntries = remember(state) {
        state?.let { raw ->
            work.keepwriting.core.DsbotModels.decodeState(raw)?.let { s ->
                TeamHome.assemble(s).sections.flatMap { it.entries }.associateBy { it.id }
            }
        } ?: emptyMap()
    }
    val delegations = remember(state, roomId) { ChatBars.delegations(state, roomId) }
    val colors = AppColors()
    fun nameOf(id: String) = bots.firstOrNull { it.id == id }?.name ?: id
    fun busy(key: String) = "$roomId:$key" in api.inFlight
    fun act(key: String, endpoint: String, payload: String, onOk: (Json.Value) -> Unit = {}) {
        error = null
        api.action("$roomId:$key", endpoint, payload, onOk) { error = it }
    }
    val R = GroupManage.Requests
    val permissions = BotManage.permissions(state)

    Column(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        ErrorLine(error) { error = null }

        SectionTitle(tr("资料", "Profile"))
        EditableField(
            tr("群名（留空则按成员自动命名）", "Name (leave empty to name it after its members)"),
            if (room.named) room.name else "", busy("name"), maxLength = GroupManage.NAME_MAX,
        ) { act("name", "update-room", R.name(roomId, it)) }
        EditableField(
            tr("公告", "Notice"), room.notice, busy("notice"), multiline = true,
            problem = { GroupManage.noticeProblem(it)?.let(GroupManage::problemText) },
        ) { act("notice", "update-room", R.notice(roomId, it)) }
        if (roomAvatars) {
            ValueRow(
                tr("群头像", "Group avatar"),
                if (room.hasPhoto) tr("已设照片", "Photo set") else tr("未设照片", "No photo"),
                hint = tr("显示在团队页与群聊头部。", "Shown on the team page and the group header."),
            ) { picker = "avatar" }
        }

        SectionTitle(tr("成员（${room.members.size}）", "Members (${room.members.size})"))
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
        ) {
            for (mid in room.members) {
                val entry = botEntries[mid]
                val look = entry?.look ?: AvatarShapes.lookOf(mid, null, entry?.color)
                Surface(
                    color = colors.subtleFill,
                    shape = RoundedCornerShape(9999.dp),
                    border = BorderStroke(1.dp, colors.hairline),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier.padding(start = 5.dp, end = 10.dp, top = 4.dp, bottom = 4.dp),
                    ) {
                        BotAvatar(
                            look = look,
                            photo = entry?.avatar,
                            photoRef = entry?.avatarRef,
                            botId = mid,
                            api = api,
                            size = 20.dp,
                        )
                        Text(
                            nameOf(mid) + if (mid == room.admin) tr(" · 管理员", " · Admin") else "",
                            style = MaterialTheme.typography.labelMedium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
        TextButton(enabled = !busy("members"), onClick = { picker = "members" }, modifier = Modifier.padding(horizontal = 8.dp)) {
            Text(tr("管理成员", "Manage members"))
        }
        ValueRow(tr("管理员", "Admin"), room.admin?.let { nameOf(it) } ?: tr("无", "None"), enabled = !busy("admin")) { picker = "admin" }

        // 委派记录（对齐 DS-Bot GroupDelegations：收纳到群详情页，手机端默认紧凑显示前 3 条并支持展开）
        if (delegations.isNotEmpty()) {
            val ordered = remember(delegations) {
                val active = delegations.filter { !ChatBars.isTerminalDelegation(it.status) }
                val settled = delegations.filter { ChatBars.isTerminalDelegation(it.status) }
                    .sortedByDescending { it.finishedAt ?: it.startedAt ?: 0L }
                active + settled
            }
            val visibleCount = if (showAllDelegations) ordered.size else minOf(3, ordered.size)
            SectionTitle(tr("委派记录（${ordered.size}）", "Delegations (${ordered.size})"))
            Surface(
                color = MaterialTheme.colorScheme.surfaceContainer,
                shape = RoundedCornerShape(14.dp),
                border = BorderStroke(1.dp, colors.hairline),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
            ) {
                Column {
                    ordered.take(visibleCount).forEachIndexed { idx, d ->
                        if (idx > 0) HorizontalDivider(thickness = 0.5.dp, color = colors.hairline)
                        val entry = botEntries[d.botId]
                        val look = entry?.look ?: AvatarShapes.lookOf(d.botId, null, entry?.color)
                        val isActive = !ChatBars.isTerminalDelegation(d.status)
                        val statusLabel = ChatBars.delegationStatusLabel(d.status)
                        val duration = ChatBars.delegationDurationLabel(d.startedAt, d.finishedAt)
                        val finishedText = d.finishedAt?.let { formatChatTime(it) }
                        val meta = listOfNotNull(finishedText, duration).joinToString(" · ")
                        val badgeColor = when {
                            d.status == "failed" -> MaterialTheme.colorScheme.error
                            isActive -> colors.workingDot
                            else -> colors.inkMuted
                        }
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 9.dp),
                        ) {
                            BotAvatar(
                                look = look,
                                photo = entry?.avatar,
                                photoRef = entry?.avatarRef,
                                botId = d.botId,
                                api = api,
                                size = 26.dp,
                            )
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    nameOf(d.botId),
                                    style = MaterialTheme.typography.bodyMedium,
                                    fontWeight = FontWeight.Medium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                if (meta.isNotEmpty()) {
                                    Text(
                                        meta,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = colors.inkMuted,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                            Surface(
                                color = badgeColor.copy(alpha = 0.14f),
                                shape = RoundedCornerShape(9999.dp),
                            ) {
                                Text(
                                    statusLabel,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = badgeColor,
                                    fontWeight = FontWeight.Medium,
                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                                )
                            }
                        }
                    }
                    if (ordered.size > 3) {
                        HorizontalDivider(thickness = 0.5.dp, color = colors.hairline)
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { showAllDelegations = !showAllDelegations }
                                .padding(vertical = 10.dp),
                        ) {
                            Text(
                                if (showAllDelegations) {
                                    tr("收起", "Show less")
                                } else {
                                    tr("展开全部（${ordered.size}）", "Show all (${ordered.size})")
                                },
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.primary,
                            )
                        }
                    }
                }
            }
        }

        SectionTitle(tr("回复方式", "Replies"))
        val shown = GroupManage.shownMode(room, bots)
        for (m in GroupManage.MODES) {
            val allowed = !busy("mode") && m != shown && (m != "admin" || room.admin != null)
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().clickable(enabled = allowed) { act("mode", "update-room", R.mode(roomId, m)) }.padding(horizontal = 8.dp)) {
                RadioButton(selected = m == shown, enabled = allowed || m == shown, onClick = { if (allowed) act("mode", "update-room", R.mode(roomId, m)) })
                Column {
                    Text(GroupManage.modeLabel(m), style = MaterialTheme.typography.bodyLarge)
                    Text(
                        if (m == "admin" && room.admin == null) tr("先选管理员。", "Choose an admin first.") else GroupManage.modeHint(m),
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
        ChatBackgroundRow(state, botId = null, roomId = roomId, api = api)

        val roomReviewCount = if (work.keepwriting.core.ApprovalReview.isSupported(state)) {
            remember(state, roomId) {
                work.keepwriting.core.ApprovalReview.countFor(state, work.keepwriting.core.ApprovalReview.Filter.Room(roomId))
            }
        } else {
            0
        }
        if (permissions != null || roomReviewCount > 0) {
            SectionTitle(tr("权限", "Permissions"))
            if (permissions != null) {
                val selectedPerm = room.permission?.let { p -> permissions.options.firstOrNull { it.value == p } }
                ValueRow(
                    tr("统一权限预设", "Same permissions for all"),
                    selectedPerm?.displayName ?: room.permission ?: tr("各 Bot 用自己的", "Each Bot's own"),
                    hint = selectedPerm?.displayDescription ?: tr("设了统一预设时，所有成员在这个群里都用它。", "With a shared preset, every member uses it in this group."),
                    enabled = !busy("permission"),
                ) { picker = "permission" }
            }
            if (roomReviewCount > 0) {
                ValueRow(
                    tr("代审批记录", "Recent approval reviews"),
                    tr("$roomReviewCount 条 ›", "$roomReviewCount ›"),
                    onClick = onOpenApprovalReviews,
                )
            }
        }

        SectionTitle(tr("工作文件夹", "Working folder"))
        ValueRow(tr("文件夹", "Folder"), room.workDir ?: tr("各 Bot 用自己的文件夹", "Each Bot uses its own folder"), hint = tr("设了群文件夹时，所有成员在群里都在这个文件夹工作。", "With a group folder, every member works there in this group."), onClick = onPickFolder)

        if (work.keepwriting.core.MemoryPanel.enabled(state)) {
            SectionTitle(tr("记忆", "Memory"))
            ValueRow(tr("群记忆", "Group memory"), "›", onClick = onOpenMemory)
        }

        SectionTitle(tr("侧栏", "Sidebar"))
        SwitchRow(tr("置顶", "Pin"), tr("排在其他聊天之上。", "Kept above the other chats."), room.pinned, !busy("pinned")) { act("pinned", "set-flags", BotManage.Requests.setFlag(roomId, "pinned", it)) }
        SwitchRow(tr("从侧栏隐藏", "Hide from sidebar"), tr("搜索仍能找到。", "Search still finds it."), room.hidden, !busy("hidden")) { act("hidden", "set-flags", BotManage.Requests.setFlag(roomId, "hidden", it)) }

        SectionTitle(tr("管理", "Manage"))
        ValueRow(tr("删除群聊", "Delete group"), "›", hint = tr("成员仍留在团队里；群的记录会归档。", "Its members stay on the team; its history is archived."), enabled = !busy("delete")) { confirmDelete = true }
        Spacer(modifier = Modifier.padding(24.dp))
    }

    when (picker) {
        "avatar" -> PickerDialog(
            tr("群头像", "Group avatar"),
            listOf(
                Triple("pick", tr("从头像库选择照片", "Pick from the avatar library"), null),
                Triple("clear", tr("移除照片", "Remove the photo"), if (room.hasPhoto) null else tr("尚未设置照片", "No photo set")),
            ),
            null,
            disabled = { it == "clear" && !room.hasPhoto },
            onPick = { choice ->
                picker = null
                if (choice == "clear") act("avatar", "update-room", R.clearRoomAvatar(roomId))
                else onOpenAvatars()
            },
            onDismiss = { picker = null },
        )
        "members" -> MembersDialog(state, room, onDismiss = { picker = null }) { members ->
            picker = null
            act("members", "update-room", R.members(roomId, members))
        }
        "admin" -> PickerDialog(
            tr("管理员", "Admin"),
            listOf(Triple<String?, String, String?>(null, tr("无", "None"), null)) + room.members.map { Triple<String?, String, String?>(it, nameOf(it), null) },
            room.admin,
            onPick = { id -> picker = null; if (id != room.admin) act("admin", "update-room", R.admin(roomId, id)) },
            onDismiss = { picker = null },
        )
        "permission" -> permissions?.let { p ->
            PickerDialog(
                tr("统一权限预设", "Same permissions for all"),
                listOf(Triple<String?, String, String?>(null, tr("各 Bot 用自己的", "Each Bot's own"), null)) +
                    p.options.map { Triple<String?, String, String?>(it.value, it.displayName, it.displayDescription) },
                room.permission,
                onPick = { v -> picker = null; if (v != room.permission) act("permission", "update-room", R.permission(roomId, v)) },
                onDismiss = { picker = null },
            )
        }
    }
    if (confirmDelete) {
        ConfirmDialog(
            tr("请确认", "Please confirm"),
            tr("删除群聊「${room.name}」？成员仍留在团队里，群的记录会归档。", "Delete \"${room.name}\"? Its members stay on the team; its history is archived."),
            tr("删除", "Delete"),
            onConfirm = { act("delete", "delete-room", R.delete(roomId)) { onDeleted() } },
            onDismiss = { confirmDelete = false },
        )
    }
}

/** 成员管理：可搜索多选，一次以全量成员提交；人数与管理员在本地先校验。 */
@Composable
private fun MembersDialog(state: Json.Value.Object?, room: GroupManage.Room, onDismiss: () -> Unit, onSave: (List<String>) -> Unit) {
    val selected = remember(room.id) { mutableStateListOf<String>().apply { addAll(room.members) } }
    var tried by remember { mutableStateOf(false) }
    val problem = GroupManage.memberProblem(selected.toList(), null)
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(modifier = Modifier.fillMaxSize()) {
            Column {
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp)) {
                    TextButton(onClick = onDismiss) { Text(tr("返回", "Back")) }
                    Text(tr("成员（${selected.size}）", "Members (${selected.size})"), style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                    TextButton(onClick = {
                        tried = true
                        if (selected.toSet() == room.members.toSet()) onDismiss() else if (problem == null) onSave(selected.toList())
                    }) { Text(tr("保存", "Save")) }
                }
                if (tried && problem != null) Text(GroupManage.problemText(problem), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 16.dp))
                if (room.admin != null && room.admin !in selected) Text(tr("管理员离开后，这个群将没有管理员。", "Without its admin, the group will have no admin."), style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 16.dp))
                HorizontalDivider()
                MemberChecklist(state, selected, locked = null, onToggle = { id -> if (id in selected) selected.remove(id) else selected.add(id) })
            }
        }
    }
}

/** 新建群聊（dsbot-group-manage）：选管理员与其他成员、可选群名；与网页端一致由管理员打招呼。成功后进入新群聊。 */
@Composable
fun NewRoomPage(state: Json.Value.Object?, api: ManageApi, onCreated: (String) -> Unit) {
    val bots = GroupManage.candidates(state, "")
    var admin by remember { mutableStateOf<String?>(null) }
    val effectiveAdmin = admin ?: bots.firstOrNull { it.isMain }?.id ?: bots.firstOrNull()?.id
    val others = remember { mutableStateListOf<String>() }
    var name by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var tried by remember { mutableStateOf(false) }
    var pickAdmin by remember { mutableStateOf(false) }
    val members = listOfNotNull(effectiveAdmin) + others.filter { it != effectiveAdmin }
    val problem = GroupManage.memberProblem(members, effectiveAdmin)
    val busy = "new-room" in api.inFlight
    Column(modifier = Modifier.fillMaxSize()) {
        ErrorLine(error) { error = null }
        OutlinedTextField(value = name, onValueChange = { name = it.take(GroupManage.NAME_MAX) }, singleLine = true, label = { Text(tr("群名（可选）", "Name (optional)")) }, modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp))
        ValueRow(tr("管理员", "Admin"), effectiveAdmin?.let { id -> bots.firstOrNull { it.id == id }?.name } ?: tr("无", "None")) { pickAdmin = true }
        if (tried && problem != null) Text(GroupManage.problemText(problem), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 16.dp))
        Button(enabled = !busy, onClick = {
            tried = true
            val a = effectiveAdmin
            if (problem == null && a != null) {
                error = null
                api.action("new-room", "create-room", GroupManage.Requests.createRoom(a, others.toList(), name), { v -> GroupManage.createdId(v)?.let(onCreated) }) { error = it }
            }
        }, modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp)) { Text(if (busy) tr("创建中…", "Creating…") else tr("创建（${members.size} 个成员）", "Create (${members.size} members)")) }
        Text(tr("其他成员", "Other members"), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
        MemberChecklist(state, members, locked = effectiveAdmin, onToggle = { id -> if (id in others) others.remove(id) else others.add(id) }, modifier = Modifier.fillMaxSize())
    }
    if (pickAdmin) {
        PickerDialog(
            tr("管理员", "Admin"),
            bots.map { Triple(it.id, it.name + (if (it.isMain) " · Main" else ""), null as String?) },
            effectiveAdmin,
            onPick = { id -> pickAdmin = false; admin = id; others.remove(id) },
            onDismiss = { pickAdmin = false },
        )
    }
}
