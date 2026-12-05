package work.keepwriting.core

/**
 * 0.4.3 增量同步纯逻辑（dsbot043-live-sync）：
 *  1) `live.botTails`（channel.js:299-310, 446-456）：在不推进 `state.revision` 时叠加 Bot 的
 *     `lastAt`、`preview`、`lastBotAt` 与 `latestTurn`；
 *  2) `live.work.activeRooms[]`（channel.js:411，client.js:30030-30034）：存在时以
 *     `activeRooms.contains(roomId) || work.rooms[roomId].isNotEmpty()` 判定群聊工作中状态，
 *     缺失时兼容 0.3.10 成员聚合；
 *  3) `room-chat {roomId, after: tip}` 增量快路径与 fail-closed 整页退回（mobile.js:395-560）：
 *     解码/序列化 `tip`、解码 `event: room`、容错读取群消息扩展元数据（messageId/turn/claims/changes）、
 *     并以与 [ChatRefresh.merge] 同源的合并器实现增量与整页结果等价。
 *
 * 隐私边界：预览文本、群消息条目与 tip 均只在内存流转，不落盘、不写日志与诊断上报。
 */
object LiveSync {
    /** `state.botTails[botId]` 解码形态。 */
    data class BotTail(
        val lastAt: Long?,
        val lastBotAt: Long?,
        val latestTurn: Long?,
        val preview: String?,
        val hasPreview: Boolean,
    )

    /** `room-chat` 返回的增量游标（mobile.js makeTip）。 */
    data class RoomTip(
        val boot: String,
        val sessionId: String,
        val part: Int,
        val seq: Long,
        val roomSeq: Long,
        val openCounts: Map<String, Int>,
        val raw: Json.Value.Object,
    )

    /** 0.4.3 群聊条目扩展元数据（mobile.js:129-215）。 */
    data class RoomItemMeta(
        val id: String?,
        val messageId: String?,
        val turn: Long?,
        val hasClaims: Boolean,
        val hasChanges: Boolean,
    )

    /** [mergeRoomPage] 的合并结果。 */
    data class MergeOutcome(
        val items: List<ChatRender.Item>,
        val keepCursor: Boolean,
        val changed: Boolean,
        val nextTip: RoomTip?,
        val incrementalApplied: Boolean,
    )

    // ---- 1. live.botTails ----

    fun hasBotTails(stateRaw: Json.Value.Object?): Boolean =
        stateRaw?.members?.get("botTails") is Json.Value.Object

    fun botTail(stateRaw: Json.Value.Object?, botId: String): BotTail? {
        val tails = stateRaw?.members?.get("botTails") as? Json.Value.Object ?: return null
        val o = tails.members[botId] as? Json.Value.Object ?: return null
        val hasPreview = o.members["preview"] is Json.Value.StringValue
        return BotTail(
            lastAt = o.long("lastAt"),
            lastBotAt = o.long("lastBotAt"),
            latestTurn = o.long("latestTurn"),
            preview = o.str("preview"),
            hasPreview = hasPreview,
        )
    }

    fun botTails(stateRaw: Json.Value.Object?): Map<String, BotTail> {
        val tails = stateRaw?.members?.get("botTails") as? Json.Value.Object ?: return emptyMap()
        val out = LinkedHashMap<String, BotTail>()
        for (botId in tails.members.keys) {
            botTail(stateRaw, botId)?.let { out[botId] = it }
        }
        return out
    }

    /**
     * Bot 有效最近活动时间：0.4.3 实测存在仅带 `latestTurn` 的冷会话条目（`lastAt: 0, preview: ""`），
     * 故仅以正值 `tail.lastAt` 覆盖 `bot.lastAt`，避免把全量已有时间冲成 0。
     */
    fun effectiveLastAt(botRaw: Json.Value.Object, stateRaw: Json.Value.Object?, botId: String): Long? {
        val base = botRaw.long("lastAt")?.takeIf { it > 0L }
        val tail = botTail(stateRaw, botId)?.lastAt?.takeIf { it > 0L }
        return tail ?: base
    }

    /**
     * Bot 有效预览原文：若 `botTails[botId]` 含非空 preview 直接采用；
     * 若 `tail.preview` 为空串，仅当 `tail.lastAt` 严格晚于全量 `bot.lastAt` 才清空，
     * 避免冷会话 `{"lastAt":0,"preview":"","latestTurn":11}` 误擦除既有预览。
     */
    fun effectivePreview(botRaw: Json.Value.Object, stateRaw: Json.Value.Object?, botId: String): String? {
        val base = botRaw.str("preview")?.takeIf { it.isNotBlank() }
        val tail = botTail(stateRaw, botId) ?: return base
        if (!tail.hasPreview) return base
        val tailText = tail.preview?.takeIf { it.isNotBlank() }
        if (tailText != null) return tailText
        val baseAt = botRaw.long("lastAt") ?: 0L
        val tailAt = tail.lastAt ?: 0L
        return if (tailAt > baseAt) null else base
    }

    /** Bot 有效最新回合号（溢出失败结算用）：取全量与 live.botTails 的较大值。 */
    fun effectiveLatestTurn(botRaw: Json.Value.Object, stateRaw: Json.Value.Object?, botId: String): Long? {
        val base = botRaw.long("latestTurn")
        val tail = botTail(stateRaw, botId)?.latestTurn
        return when {
            base != null && tail != null -> maxOf(base, tail)
            else -> tail ?: base
        }
    }

    // ---- 2. live.work.activeRooms ----

    fun hasActiveRooms(stateRaw: Json.Value.Object?): Boolean =
        ((stateRaw?.members?.get("work") as? Json.Value.Object)?.members?.get("activeRooms")) is Json.Value.Array

    fun activeRooms(stateRaw: Json.Value.Object?): Set<String> {
        val work = stateRaw?.members?.get("work") as? Json.Value.Object ?: return emptySet()
        val arr = work.members["activeRooms"] as? Json.Value.Array ?: return emptySet()
        return arr.items.mapNotNull { (it as? Json.Value.StringValue)?.value?.takeIf(String::isNotEmpty) }.toSet()
    }

    /**
     * 群聊工作中判定：
     *  - 0.4.3（state.work 含 activeRooms）：对齐 client.js:30033，roomId in activeRooms || work.rooms[roomId] 非空；
     *  - 0.3.10 / 0.3.6（无 activeRooms）：维持 work.rooms[roomId] 非空 || 任一成员在 work.bots 中。
     */
    fun isRoomWorking(
        roomId: String,
        members: List<String>,
        stateRaw: Json.Value.Object?,
        workingBots: Set<String>,
    ): Boolean {
        val work = stateRaw?.members?.get("work") as? Json.Value.Object
        val roomEntries = ((work?.members?.get("rooms") as? Json.Value.Object)?.members?.get(roomId) as? Json.Value.Array)?.items
        val hasRoomEntries = !roomEntries.isNullOrEmpty()
        return if (hasActiveRooms(stateRaw)) {
            roomId in activeRooms(stateRaw) || hasRoomEntries
        } else {
            hasRoomEntries || members.any { it in workingBots }
        }
    }

    /** 群聊处于 activeRooms 但尚无具体成员工作短语时的双语预览。 */
    fun activeRoomPhrase(): String = I18n.tr("讨论进行中…", "Discussion in progress…")

    // ---- 3. room-chat tip、feed room 事件、群消息元数据与增量合并 ----

    /** 解码 room-chat 返回的 tip；任一关键字段缺失或非法返回 null（调用方自然回退整页）。 */
    fun decodeTip(value: Json.Value?): RoomTip? {
        val o = value as? Json.Value.Object ?: return null
        val boot = o.str("boot")?.takeIf { it.isNotEmpty() } ?: return null
        val sessionId = o.str("sessionId")?.takeIf { it.isNotEmpty() } ?: return null
        val part = o.long("part")?.toInt()?.takeIf { it >= 0 } ?: return null
        val seq = o.long("seq")?.takeIf { it >= -1L } ?: return null
        val roomSeq = o.long("roomSeq")?.takeIf { it >= 0L } ?: return null
        val openCountsObj = o.members["openCounts"] as? Json.Value.Object
        val openCounts = LinkedHashMap<String, Int>()
        openCountsObj?.members?.forEach { (k, v) ->
            val n = (v as? Json.Value.NumberValue)?.raw?.toIntOrNull()
            if (k.isNotEmpty() && n != null && n >= 0) openCounts[k] = n
        }
        return RoomTip(boot, sessionId, part, seq, roomSeq, openCounts, o)
    }

    /** 序列化 tip 作为 room-chat {after} 参数（原样保留服务端字段）。 */
    fun tipJson(tip: RoomTip): String = Json.encode(tip.raw)

    /** 解码 SSE `event: room` 载荷 `{"roomId":"..."}`。 */
    fun decodeRoomFeedEvent(dataJson: String): String? {
        val o = Json.parse(dataJson) as? Json.Value.Object ?: return null
        return o.str("roomId")?.trim()?.takeIf { it.isNotEmpty() }
    }

    /** 容错解码 0.4.3 群消息条目扩展元数据（messageId/turn/claims/changes）。 */
    fun itemMeta(item: DsbotModels.ChatItem): RoomItemMeta {
        val o = item.raw as? Json.Value.Object
        return RoomItemMeta(
            id = o?.str("id")?.takeIf { it.isNotEmpty() },
            messageId = o?.str("messageId")?.takeIf { it.isNotEmpty() },
            turn = item.turn ?: o?.long("turn"),
            hasClaims = hasNonEmptyValue(o?.members?.get("claims")),
            hasChanges = hasNonEmptyValue(o?.members?.get("changes")),
        )
    }

    /**
     * 群聊页合并（增量与整页统一入口）：
     *  - `page.incremental == true && !forceReset`：
     *    - 空增量零变动，保留既有历史与 cursor；
     *    - [committedCount] 标示 `current` 中上次服务端 `room-chat` 已落定的前缀长度（`mobile.js:495` 保证
     *      `incremental: true` 只返回严格晚于 `after.seq` 的新事件），只对 `current[committedCount..]` 的
     *      SSE 实时尾部做后缀-前缀去重升级，绝不误删跨回合的真实连续同文消息；保留既有历史与 cursor。
     *  - 非增量（整页、fail-closed 退回、0.3.10 旧远端）：
     *    - 群聊的未确认本地消息位于 Outbox 而非 rows，且真实 0.4.3 群消息不带 `seq`；因此委托
     *      [ChatRefresh.merge] 时传 `isLocal = { false }`，避免切分段/无重叠退回时误把旧分段全部消息
     *      重新追加到新页末尾。
     */
    fun mergeRoomPage(
        current: List<ChatRender.Item>,
        page: RoomChat.RoomPage,
        rendered: List<ChatRender.Item>,
        forceReset: Boolean = false,
        committedCount: Int = current.size,
    ): MergeOutcome {
        if (page.incremental && !forceReset) {
            if (rendered.isEmpty()) {
                return MergeOutcome(
                    items = current,
                    keepCursor = true,
                    changed = false,
                    nextTip = page.tip,
                    incrementalApplied = true,
                )
            }
            if (current.isEmpty()) {
                return MergeOutcome(
                    items = rendered,
                    keepCursor = true,
                    changed = true,
                    nextTip = page.tip,
                    incrementalApplied = true,
                )
            }
            val safeCommitted = committedCount.coerceIn(0, current.size)
            val committed = current.subList(0, safeCommitted)
            val liveTail = current.subList(safeCommitted, current.size)
            val overlap = if (liveTail.isEmpty()) 0 else suffixPrefixOverlap(liveTail, rendered)
            val prefix = committed + liveTail.subList(0, liveTail.size - overlap)
            // 交界时间分隔（android-chat-polish 评审修复）：缓存恢复后的增量拼接与实时追加/更早翻页同源判定；
            // 重复同步时已插的分隔位于 liveTail 内、随 overlap 吸收，不会重复
            val merged = prefix +
                (ChatRender.junctionSeparator(prefix, rendered)?.let { listOf(it) } ?: emptyList()) +
                rendered
            return MergeOutcome(
                items = merged,
                keepCursor = true,
                changed = merged != current,
                nextTip = page.tip,
                incrementalApplied = true,
            )
        }

        val full = ChatRefresh.merge(
            current = current,
            fresh = rendered,
            forceReset = forceReset,
            isLocal = { false },
        )
        return MergeOutcome(
            items = full.items,
            keepCursor = full.keepCursor,
            changed = full.changed,
            nextTip = page.tip,
            incrementalApplied = false,
        )
    }

    /** 仅对 liveTail（上次 tip 之后经 SSE 追加的尾部）与增量 incoming 前缀做最长重叠对齐。 */
    private fun suffixPrefixOverlap(liveTail: List<ChatRender.Item>, incoming: List<ChatRender.Item>): Int {
        val maxK = minOf(liveTail.size, incoming.size)
        for (k in maxK downTo 1) {
            var allMatch = true
            for (i in 0 until k) {
                if (!sameOrEcho(liveTail[liveTail.size - k + i], incoming[i])) {
                    allMatch = false
                    break
                }
            }
            if (allMatch) return k
        }
        return 0
    }

    private fun sameOrEcho(existing: ChatRender.Item, incoming: ChatRender.Item): Boolean {
        if (existing == incoming) return true
        if (existing is ChatRender.Item.Message && incoming is ChatRender.Item.Message) {
            val turnCompatible = existing.turn == null || incoming.turn == null || existing.turn == incoming.turn
            if (turnCompatible &&
                existing.fromUser == incoming.fromUser &&
                existing.markdown == incoming.markdown &&
                existing.speakerName == incoming.speakerName
            ) {
                return true
            }
        }
        return false
    }

    private fun hasNonEmptyValue(v: Json.Value?): Boolean = when (v) {
        is Json.Value.Array -> v.items.isNotEmpty()
        is Json.Value.Object -> v.members.isNotEmpty()
        is Json.Value.StringValue -> v.value.isNotEmpty()
        is Json.Value.BoolValue -> v.value
        else -> false
    }

    private fun Json.Value.Object.str(key: String): String? = (members[key] as? Json.Value.StringValue)?.value
    private fun Json.Value.Object.long(key: String): Long? =
        (members[key] as? Json.Value.NumberValue)?.raw?.let { it.toLongOrNull() ?: it.toDoubleOrNull()?.toLong() }
}
