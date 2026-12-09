package work.keepwriting.core

/**
 * 团队页组装器（dsbot-team-home）：state 全量视图到团队页渲染树的纯函数组装。
 * 字段缺失一律降级（未知/不显示），网页端 0.3.2 是对等基准。
 */
object TeamHome {
    data class Entry(
        val id: String,
        val kind: Kind,
        val name: String,
        val color: String?,
        val avatar: String?,
        /** 头像引用形态（0.4.3 手机 state 的 avatar.imageRef；内嵌 image 时为 null），经 avatar 端点解析。 */
        val avatarRef: String? = null,
        val role: String?,
        val isMain: Boolean,
        val isPrivate: Boolean,
        val working: Boolean,
        /** 清洗后的末条摘要（TeamPreview.clean；搜索用）。 */
        val lastSummary: String?,
        val pinned: Boolean,
        val sessionId: String?,
        /** 最近活动时间（state 的 lastAt，epoch 毫秒；0.3.6 起提供，缺失为 null）。 */
        val lastAt: Long? = null,
        /** 该对话待你处理的事项类型（审批/提问/卡片；按 botId 与 sessionId 双路归属），
         *  空列表 = 无待办。行内提示替代原「需要你」汇总页。 */
        val pendingKinds: List<PendingItem.Kind> = emptyList(),
        /** Bot 的分段 id 列表（旧分段切换入口用）；房间为空。 */
        val parts: List<String> = emptyList(),
        /** 所在分组 id（state 的 sectionId；组装后只保留存在的分组，Main Bot 恒为 null）。 */
        val sectionId: String? = null,
        /** 房间成员 Bot id 列表（群聊提及/停止成员名册）；Bot 条目为空。 */
        val members: List<String> = emptyList(),
        /** 团队页第二行的预览（按优先级；dsbot-read-state），无可显示内容为 null。 */
        val preview: TeamPreview.Preview? = null,
        /** Bot 的形象外观（形象与颜色已按网页端规则解析；群聊为 null，头像取成员堆叠）。 */
        val look: AvatarShapes.Look? = null,
    ) {
        enum class Kind { BOT, ROOM }
    }

    /** 分组：id 为 null 是「未分组」；collapsed 为服务端折叠状态（dsbot-sidebar-sections）。 */
    data class Section(val id: String?, val name: String, val entries: List<Entry>, val collapsed: Boolean = false)

    data class PendingItem(
        val kind: Kind,
        val sessionId: String?,
        val botId: String?,
        val summary: String?,
    ) {
        enum class Kind { APPROVAL, QUESTION, VIEW }
    }

    data class Team(
        val sections: List<Section>,
        val isEmpty: Boolean,
    )

    fun assemble(state: DsbotModels.State): Team {
        val workingBots = workingBotIds(state)
        val botEntries = state.bots.map { bot -> botEntry(bot, state, workingBots) }
        val roomEntries = state.rooms.map { room -> roomEntry(room, state, workingBots) }
        val allEntries = applyPending(botEntries + roomEntries, pendingOf(state))
        // 分组（dsbot-sidebar-sections）：归属以条目的 sectionId 为准（0.3.10），缺失时回退旧的 sections[].itemIds；
        // 指向不存在分组的条目与 Main Bot 一律归未分组。顺序同网页端侧栏：未分组在前，命名分组按 state.sections 顺序在后
        val defined = TeamSections.decode(state.raw)
        val definedIds = defined.map { it.id }.toSet()
        val legacy = legacySectionMap(state.raw.members["sections"] as? Json.Value.Array)
        // Main Bot 最前 → 置顶 → 最近活动（lastAt）降序（最近有对话的排前面，缺失 lastAt 的排最后）
        // → 名称稳定兜底（dsbot-read-state 改写 team-page-list）。
        val sorted = allEntries.sortedWith(
            compareBy<Entry> { !it.isMain }
                .thenBy { !it.pinned }
                .thenByDescending { it.lastAt ?: Long.MIN_VALUE }
                .thenBy { it.name },
        )
        val grouped = LinkedHashMap<String?, MutableList<Entry>>()
        for (e in sorted) {
            val sec = if (e.isMain) null else (e.sectionId ?: legacy[e.id])?.takeIf { it in definedIds }
            grouped.getOrPut(sec) { mutableListOf() }.add(e.copy(sectionId = sec))
        }
        val ungrouped = grouped[null]?.let { listOf(Section(null, defaultSectionName(null), it)) } ?: emptyList()
        val named = defined.map { Section(it.id, it.name, grouped[it.id] ?: emptyList(), it.collapsed) }
        return Team(ungrouped + named, allEntries.isEmpty())
    }

    fun search(team: Team, query: String): Team {
        val q = query.trim()
        if (q.isEmpty()) return team
        val sections = team.sections.mapNotNull { sec ->
            val kept = sec.entries.filter { e ->
                e.name.contains(q, true) ||
                    (e.lastSummary?.contains(q, true) == true) ||
                    (e.role?.contains(q, true) == true)
            }
            if (kept.isEmpty()) null else sec.copy(entries = kept)
        }
        return team.copy(sections = sections)
    }

    private fun botEntry(bot: DsbotModels.Bot, state: DsbotModels.State, working: Set<String>): Entry {
        val private = (bot.raw.members["private"] as? Json.Value.BoolValue)?.value ?: false
        val look = AvatarShapes.lookOf(bot.raw)
        return Entry(
            id = bot.id,
            kind = Entry.Kind.BOT,
            name = str(bot.raw, "name") ?: bot.id,
            color = str(bot.raw, "color"),
            avatar = avatarOf(bot.raw) ?: look.image,
            avatarRef = avatarRefOf(bot.raw) ?: look.imageRef,
            role = str(bot.raw, "role"),
            isMain = state.mainBotIds.contains(bot.id),
            isPrivate = private,
            working = working.contains(bot.id),
            lastSummary = TeamPreview.clean(LiveSync.effectivePreview(bot.raw, state.raw, bot.id)),
            pinned = bool(bot.raw, "pinned"),
            sessionId = bot.sessionId,
            lastAt = LiveSync.effectiveLastAt(bot.raw, state.raw, bot.id),
            parts = bot.parts,
            preview = TeamPreview.ofBot(bot, state),
            sectionId = str(bot.raw, "sectionId"),
            look = look,
        )
    }

    private fun roomEntry(room: DsbotModels.Room, state: DsbotModels.State, working: Set<String>): Entry = Entry(
        id = room.id,
        kind = Entry.Kind.ROOM,
        name = str(room.raw, "name") ?: room.id,
        color = str(room.raw, "color"),
        avatar = roomAvatarOf(room.raw, "image"),
        avatarRef = roomAvatarOf(room.raw, "imageRef"),
        role = null,
        isMain = false,
        isPrivate = false,
        working = LiveSync.isRoomWorking(room.id, room.members, state.raw, working),
        members = room.members,
        lastSummary = TeamPreview.clean(str(room.raw, "preview")),
        pinned = bool(room.raw, "pinned"),
        sessionId = room.sessionId,
        lastAt = long(room.raw, "lastAt"),
        preview = TeamPreview.ofRoom(room, state),
        sectionId = str(room.raw, "sectionId"),
    )

    /** 旧形态 sections[].itemIds 的归属（0.3.10 之前的兼容回退）。 */
    private fun legacySectionMap(sections: Json.Value.Array?): Map<String, String> {
        val map = LinkedHashMap<String, String>()
        sections?.items?.forEach { sec ->
            val obj = sec as? Json.Value.Object ?: return@forEach
            val id = str(obj, "id") ?: return@forEach
            val items = obj.members["itemIds"] as? Json.Value.Array ?: return@forEach
            items.items.forEach { item ->
                val itemId = (item as? Json.Value.StringValue)?.value ?: return@forEach
                map[itemId] = id
            }
        }
        return map
    }

    private fun defaultSectionName(id: String?): String = if (id == null) I18n.tr("未分组", "Ungrouped") else I18n.tr("未命名分组", "Untitled section")

    private fun workingBotIds(state: DsbotModels.State): Set<String> {
        val work = state.raw.members["work"] as? Json.Value.Object ?: return emptySet()
        val bots = work.members["bots"] as? Json.Value.Object ?: return emptySet()
        return bots.members.keys.toSet()
    }

    /** 待办归属到对话行：botId 命中 Bot 条目，sessionId 命中持有该会话的条目
     *  （Bot 的 sessionId 或房间——room.id 与 sessionId 同值，群会话的提问/卡片
     *  由此落到群聊行）。同条目多类待办按 审批>提问>卡片 稳定排序。 */
    private fun applyPending(entries: List<Entry>, pending: List<PendingItem>): List<Entry> {
        if (pending.isEmpty()) return entries
        val byBotId = HashMap<String, MutableSet<PendingItem.Kind>>()
        val bySessionId = HashMap<String, MutableSet<PendingItem.Kind>>()
        for (p in pending) {
            p.botId?.let { byBotId.getOrPut(it) { LinkedHashSet() }.add(p.kind) }
            p.sessionId?.let { bySessionId.getOrPut(it) { LinkedHashSet() }.add(p.kind) }
        }
        fun kindsOf(e: Entry): List<PendingItem.Kind> {
            val kinds = LinkedHashSet<PendingItem.Kind>()
            byBotId[e.id]?.let(kinds::addAll)
            e.sessionId?.let { bySessionId[it] }?.let(kinds::addAll)
            return if (kinds.isEmpty()) emptyList() else PendingItem.Kind.entries.filter(kinds::contains)
        }
        return entries.map { e -> kindsOf(e).let { if (it.isEmpty()) e else e.copy(pendingKinds = it) } }
    }

    private fun avatarOf(raw: Json.Value.Object): String? {
        val avatar = (raw.members["avatar"] as? Json.Value.Object) ?: (raw.members["look"] as? Json.Value.Object) ?: return null
        return str(avatar, "image")
    }

    private fun avatarRefOf(raw: Json.Value.Object): String? {
        val avatar = (raw.members["avatar"] as? Json.Value.Object) ?: (raw.members["look"] as? Json.Value.Object) ?: return null
        return str(avatar, "imageRef")
    }

    /** 群头像键（0.4.3 room-avatars）：state 内嵌 avatar.image 或手机形态 avatar.imageRef。 */
    private fun roomAvatarOf(raw: Json.Value.Object, key: String): String? {
        val avatar = raw.members["avatar"] as? Json.Value.Object ?: return null
        return str(avatar, key)
    }

    private fun pendingOf(state: DsbotModels.State): List<PendingItem> {
        val out = mutableListOf<PendingItem>()
        val work = state.raw.members["work"] as? Json.Value.Object
        val approvals = work?.members?.get("approvals") as? Json.Value.Array
        approvals?.items?.forEach { a ->
            val obj = a as? Json.Value.Object ?: return@forEach
            // 排除不可作答或模型正在自动复核中（review.status=reviewing）的审批（对齐 0.4.3 inbox.js:76）
            if ((obj.members["answerable"] as? Json.Value.BoolValue)?.value == false) return@forEach
            if (ApprovalReview.isReviewing(obj)) return@forEach
            val roomId = str(obj, "roomId")
            out.add(
                PendingItem(
                    kind = PendingItem.Kind.APPROVAL,
                    sessionId = roomId ?: str(obj, "sessionId"),
                    botId = if (roomId != null) null else str(obj, "botId"),
                    summary = str(obj, "title") ?: str(obj, "text") ?: I18n.tr("待审批", "Awaiting approval"),
                ),
            )
        }
        val questions = state.raw.members["questions"] as? Json.Value.Object
        questions?.members?.forEach { (sessionId, q) ->
            val obj = q as? Json.Value.Object ?: return@forEach
            out.add(
                PendingItem(
                    kind = PendingItem.Kind.QUESTION,
                    sessionId = sessionId,
                    botId = str(obj, "botId"),
                    summary = str(obj, "question") ?: I18n.tr("待回答", "Awaiting answer"),
                ),
            )
        }
        val views = state.raw.members["views"] as? Json.Value.Object
        views?.members?.forEach { (sessionId, v) ->
            val obj = v as? Json.Value.Object ?: return@forEach
            out.add(
                PendingItem(
                    kind = PendingItem.Kind.VIEW,
                    sessionId = sessionId,
                    botId = str(obj, "botId"),
                    summary = str(obj, "title") ?: I18n.tr("待处理卡片", "Pending card"),
                ),
            )
        }
        return out
    }

    private fun str(obj: Json.Value.Object, key: String): String? =
        (obj.members[key] as? Json.Value.StringValue)?.value?.takeIf { it.isNotEmpty() }

    private fun long(obj: Json.Value.Object, key: String): Long? =
        (obj.members[key] as? Json.Value.NumberValue)?.raw?.toLongOrNull()

    private fun bool(obj: Json.Value.Object, key: String): Boolean =
        (obj.members[key] as? Json.Value.BoolValue)?.value ?: false
}
