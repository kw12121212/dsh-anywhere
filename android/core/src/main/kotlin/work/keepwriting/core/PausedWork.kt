package work.keepwriting.core

/**
 * 0.4.3 暂停工作与群接力暂停纯逻辑（dsbot043-paused-work）：
 *  - 解码 `state.work.paused[]`（channel.js:411，handoffs.js:1124-1150）与 `state.rooms[].idlePaused`；
 *  - 生成对齐 DS-Bot 0.4.3 `client.js`（work-pause-card.js:54820-54920、RoomPauseEvent:52817-52866）的中英双语文案；
 *  - 构造 `resume-work`、`cancel-work`、`resume-room-pause` 请求体并映射 `bot/stale`/`bot/read-only`/`bot/internal` 错误文案。
 *
 * 门控：字段存在（0.3.10 无 `work.paused` 与 `idlePaused` 时返回空/null）。
 * 隐私边界：目标、追问与取消原因仅用于界面与请求体，绝不写入日志与诊断上报。
 */
object PausedWork {
    /** `state.work.paused[]` 的一条暂停工作（交接/返工/追问/中断工具）。 */
    data class Item(
        val id: String,
        val ref: String?,
        val from: String?,
        val fromName: String?,
        val to: String?,
        val toName: String?,
        val reason: String,
        val kind: String,
        val goal: String?,
        val question: String?,
        val bounces: Long?,
        val rounds: Long?,
        val roomId: String?,
        val at: Long?,
    )

    /** `state.rooms[].idlePaused` 的群接力上限暂停状态。 */
    data class RoomIdlePause(
        val roomId: String,
        val at: Long?,
        val limit: Long?,
        val count: Long?,
    )

    fun hasPausedField(state: Json.Value.Object?): Boolean =
        ((state?.members?.get("work") as? Json.Value.Object)?.members?.get("paused")) is Json.Value.Array

    /** 解码全队 `state.work.paused[]`；按时间升序稳定排序并按 id 去重。 */
    fun decodeAll(state: Json.Value.Object?): List<Item> {
        val arr = ((state?.members?.get("work") as? Json.Value.Object)?.members?.get("paused") as? Json.Value.Array)
            ?: return emptyList()
        val seen = LinkedHashSet<String>()
        val out = ArrayList<Item>()
        for (el in arr.items) {
            val o = el as? Json.Value.Object ?: continue
            val id = o.str("id")?.trim()?.takeIf { it.isNotEmpty() } ?: continue
            if (!seen.add(id)) continue
            out.add(
                Item(
                    id = id,
                    ref = o.str("ref")?.trim()?.takeIf { it.isNotEmpty() },
                    from = o.str("from")?.trim()?.takeIf { it.isNotEmpty() },
                    fromName = o.str("fromName")?.trim()?.takeIf { it.isNotEmpty() },
                    to = o.str("to")?.trim()?.takeIf { it.isNotEmpty() },
                    toName = o.str("toName")?.trim()?.takeIf { it.isNotEmpty() },
                    reason = o.str("reason")?.trim()?.takeIf { it.isNotEmpty() } ?: "paused",
                    kind = o.str("kind")?.trim()?.takeIf { it.isNotEmpty() } ?: "no_progress",
                    goal = o.str("goal")?.trim()?.takeIf { it.isNotEmpty() },
                    question = o.str("question")?.trim()?.takeIf { it.isNotEmpty() },
                    bounces = o.long("bounces"),
                    rounds = o.long("rounds"),
                    roomId = o.str("roomId")?.trim()?.takeIf { it.isNotEmpty() },
                    at = o.long("at"),
                ),
            )
        }
        out.sortBy { it.at ?: Long.MAX_VALUE }
        return out
    }

    /** 过滤归属于指定 Bot 私聊的暂停项（from == botId || to == botId，对齐 client.js WorkPauseDock）。 */
    fun forBot(state: Json.Value.Object?, botId: String): List<Item> =
        decodeAll(state).filter { it.from == botId || it.to == botId }

    /** 过滤归属于指定群聊的暂停项（roomId == roomId）。 */
    fun forRoom(state: Json.Value.Object?, roomId: String): List<Item> =
        decodeAll(state).filter { it.roomId == roomId }

    /** 解码指定群的 `rooms[].idlePaused`；未暂停或旧远端返回 null。 */
    fun roomIdlePause(state: Json.Value.Object?, roomId: String): RoomIdlePause? {
        val rooms = (state?.members?.get("rooms") as? Json.Value.Array)?.items ?: return null
        val room = rooms.firstNotNullOfOrNull { el ->
            val o = el as? Json.Value.Object ?: return@firstNotNullOfOrNull null
            if (o.str("id") == roomId) o else null
        } ?: return null
        val ip = room.members["idlePaused"] as? Json.Value.Object ?: return null
        return RoomIdlePause(
            roomId = roomId,
            at = ip.long("at"),
            limit = ip.long("limit"),
            count = ip.long("count"),
        )
    }

    /** 成员名称解析：优先团队当前 state.bots 名册，回落条目自带名，兜底「某个 Bot」。 */
    fun resolveName(state: Json.Value.Object?, id: String?, fallback: String?): String {
        if (!id.isNullOrEmpty()) {
            val bots = (state?.members?.get("bots") as? Json.Value.Array)?.items.orEmpty()
            for (el in bots) {
                val o = el as? Json.Value.Object ?: continue
                if (o.str("id") == id) {
                    o.str("name")?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
                }
            }
        }
        return fallback?.takeIf { it.isNotEmpty() } ?: I18n.tr("某个 Bot", "a Bot")
    }

    /** 暂停条标题（对齐 client.js:54842 titleFor）。 */
    fun title(item: Item, state: Json.Value.Object?): String {
        val fromName = resolveName(state, item.from, item.fromName)
        val toName = resolveName(state, item.to, item.toName)
        return if (item.kind == "ask_back") {
            I18n.tr("暂停的追问：$toName → $fromName", "Paused question from $toName to $fromName")
        } else {
            I18n.tr("暂停的交接：$fromName → $toName", "Paused delegation from $fromName to $toName")
        }
    }

    /** 暂停原因说明（对齐 client.js:54848 reasonFor + handoffs.js interrupted_tools）。 */
    fun reasonText(item: Item): String = when (item.reason) {
        "idle_loop" -> I18n.tr("来回往复未调用工作工具", "Went back and forth without running work tools")
        "ask_back_limit" -> {
            val n = item.rounds ?: 2L
            I18n.tr("追问 $n 次仍未解决", "Asked back $n times without resolving")
        }
        "rework_limit" -> {
            val n = item.bounces ?: 4L
            I18n.tr("自你上次发言后已连续返工 $n 次", "Repeated $n consecutive hand-offs since your last message")
        }
        "interrupted_tools" -> I18n.tr("工具调用被中断，需确认后继续", "Interrupted tools need confirmation to continue")
        else -> I18n.tr("已暂停，等待你决定", "Paused for your decision")
    }

    /** 详情文案：ask_back 优先显示 question，否则显示 goal。 */
    fun detailText(item: Item): String? =
        if (item.kind == "ask_back") item.question ?: item.goal else item.goal

    /** 群接力暂停条文案。 */
    fun roomPauseText(pause: RoomIdlePause): String {
        val limit = pause.limit
        return if (limit != null && limit > 0L) {
            val count = pause.count ?: limit
            I18n.tr("群讨论因达到接力上限（$count/$limit）已暂停", "Group paused after reaching relay limit ($count/$limit)")
        } else {
            I18n.tr("群讨论因接力上限已暂停", "Group discussion paused at relay limit")
        }
    }

    // ---- 请求体构造 ----

    fun resumeWorkRequest(id: String): String = """{"id":${JsonString.of(id.trim())}}"""

    fun cancelWorkRequest(id: String, reason: String? = null): String {
        val trimmedReason = reason?.trim()?.takeIf { it.isNotEmpty() }
        return if (trimmedReason == null) {
            """{"id":${JsonString.of(id.trim())}}"""
        } else {
            """{"id":${JsonString.of(id.trim())},"reason":${JsonString.of(trimmedReason)}}"""
        }
    }

    fun resumeRoomPauseRequest(roomId: String): String = """{"roomId":${JsonString.of(roomId.trim())}}"""

    // ---- 错误文案（bot/stale 归类刷新，bot/internal 不泄露异常原文）----

    fun isStale(code: String?): Boolean = code == "bot/stale"

    fun errorMessage(code: String?, message: String?): String = when (code) {
        "bot/stale" -> I18n.tr("该暂停项已变化，正在刷新状态", "This paused item is no longer open; refreshing")
        "bot/read-only" -> I18n.tr("当前宿主为只读模式，无法操作", "Host is read-only; action unavailable")
        "bot/not-found" -> if (message?.contains("Unknown endpoint", ignoreCase = true) == true) {
            I18n.tr("当前服务端版本不支持此操作", "This server version does not support this action")
        } else {
            I18n.tr("找不到对应对象", "Target not found")
        }
        "bot/internal" -> I18n.tr("服务端处理失败，请稍后重试", "Server error; please try again later")
        null -> I18n.tr("网络错误，请稍后重试", "Network error; please try again")
        else -> message?.trim()?.takeIf { it.isNotEmpty() }
            ?: I18n.tr("操作失败（$code）", "Action failed ($code)")
    }

    private fun Json.Value.Object.str(key: String): String? = (members[key] as? Json.Value.StringValue)?.value
    private fun Json.Value.Object.long(key: String): Long? =
        (members[key] as? Json.Value.NumberValue)?.raw?.let { it.toLongOrNull() ?: it.toDoubleOrNull()?.toLong() }
}
