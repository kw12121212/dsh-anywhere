package work.keepwriting.core

/**
 * 统一收件箱（dsbot043-inbox）：解码 DS-Bot 0.4.3 state 与 live 增量顶层的 `inbox` 对象
 * `{count, counts: {decide, fix, suggest}, items: [...]}`，负责分组归属、去重排序、
 * 14 种内置 kind 及外部 alert 的中英双语摘要、相对等待时长与导航目标解析。
 *
 * 门控原则（tech/dsbot-api inbox-and-notices-043）：0.4.3 hello capabilities 不含 inbox
 * 能力名，统一以 state 顶层 `inbox` 对象存在判定；0.3.10 与 0.3.6 远端无此字段，[has] 返回 false。
 * 隐私边界：收件箱条目文本与摘要只用于界面渲染，不写入日志与诊断上报。
 */
object TeamInbox {
    enum class Group(val key: String) {
        DECIDE("decide"),
        FIX("fix"),
        SUGGEST("suggest"),
        ;

        fun label(): String = when (this) {
            DECIDE -> I18n.tr("等你决定", "Your call")
            FIX -> I18n.tr("需要修复", "Needs a fix")
            SUGGEST -> I18n.tr("Bot 的建议", "Suggestions")
        }

        companion object {
            private val DECIDE_KINDS = setOf(
                "approval", "question", "view", "secret", "connector",
                "mail", "computer", "handoff", "goal",
            )

            fun fromKey(raw: String?, kind: String): Group = when (raw) {
                DECIDE.key -> DECIDE
                FIX.key -> FIX
                SUGGEST.key -> SUGGEST
                else -> when {
                    kind in DECIDE_KINDS -> DECIDE
                    kind == "learning" -> SUGGEST
                    else -> FIX
                }
            }
        }
    }

    /** 收件箱条目的站内跳转目标。 */
    sealed interface Target {
        /** 私聊（botId）或群聊（roomId）。 */
        data class Chat(val targetId: String) : Target
        /** 后台任务详情页（approval 带 taskId）。 */
        data class BotTask(val botId: String, val taskId: String) : Target
        /** Bot 浏览器页（handoff surface=browser）。 */
        data class BotBrowser(val botId: String) : Target
        /** Bot 详情页（model 未选模型）。 */
        data class BotDetails(val botId: String) : Target
        /** 指定连接器详情页（connector 请求快捷跳转）。 */
        data class Connector(val connectorId: String) : Target
        /** 邮箱页（mail 请求快捷跳转）。 */
        data object Mailbox : Target
        /** 密钥设置页（secret 请求快捷跳转）。 */
        data object Secrets : Target
        /** 电脑操控设置页（computer 请求快捷跳转）。 */
        data object ComputerSettings : Target
    }

    data class Counts(val decide: Int, val fix: Int, val suggest: Int) {
        operator fun get(group: Group): Int = when (group) {
            Group.DECIDE -> decide
            Group.FIX -> fix
            Group.SUGGEST -> suggest
        }
    }

    data class Item(
        val id: String,
        val kind: String,
        val group: Group,
        val ref: String,
        val at: Long,
        val botId: String?,
        val roomId: String?,
        val sessionId: String?,
        val taskId: String?,
        val text: String?,
        val botName: String?,
        val roomName: String?,
        val tool: String? = null,
        val note: String? = null,
        val taskTitle: String? = null,
        val need: String? = null,
        val connectorId: String? = null,
        val to: String? = null,
        val surface: String? = null,
        val reason: String? = null,
        val status: Long? = null,
        val provider: String? = null,
        val limit: Long? = null,
        val count: Long? = null,
        val proposal: String? = null,
    )

    data class Inbox(
        val count: Int,
        val counts: Counts,
        val items: List<Item>,
    ) {
        val isEmpty: Boolean get() = items.isEmpty()
        fun itemsIn(group: Group): List<Item> = items.filter { it.group == group }
    }

    const val SUMMARY_MAX = 140

    /** 暂停工作变更（dsbot043-paused-work）落地前在收件箱内只读展示的修复类 kind。 */
    val READ_ONLY_KINDS = setOf("paused", "room-paused", "blocked", "model")

    /** 远端 state 是否支持 0.4.3 统一收件箱（同时作为 16 种提醒横幅白名单的门控条件）。 */
    fun has(state: Json.Value.Object?): Boolean = state?.members?.get("inbox") is Json.Value.Object

    /** 角标文本：0 或负数不显示，超过 99 显示 99+。 */
    fun badgeText(count: Int): String? = when {
        count <= 0 -> null
        count > 99 -> "99+"
        else -> count.toString()
    }

    /** 团队页快速取角标计数；不支持时返回 0。 */
    fun countOf(state: Json.Value.Object?): Int = decode(state)?.count ?: 0

    /** 从完整/合并 state 解码收件箱；远端无 state.inbox 时返回 null。 */
    fun decode(state: Json.Value.Object?): Inbox? {
        val raw = state?.members?.get("inbox") as? Json.Value.Object ?: return null
        val botNames = nameMap(state.members["bots"] as? Json.Value.Array)
        val roomNames = nameMap(state.members["rooms"] as? Json.Value.Array)
        return decodeInboxObject(raw, botNames, roomNames)
    }

    /** 直接解码独立的 inbox JSON 对象（如实测脱敏夹具 live-inbox-043.json）。 */
    fun decodeInboxObject(
        raw: Json.Value.Object?,
        botNames: Map<String, String> = emptyMap(),
        roomNames: Map<String, String> = emptyMap(),
    ): Inbox? {
        if (raw == null) return null
        val seen = LinkedHashSet<String>()
        val decoded = ArrayList<Item>()
        val rawItems = (raw.members["items"] as? Json.Value.Array)?.items.orEmpty()
        for (entry in rawItems) {
            val item = decodeItem(entry as? Json.Value.Object ?: continue, botNames, roomNames) ?: continue
            if (seen.add(item.id)) decoded.add(item)
        }
        // 与上游 src/host/inbox.js 一致：先按组序 decide→fix→suggest，再按等待时间 at 升序（等最久在前），最后 id 字典序
        decoded.sortWith(compareBy<Item>({ it.group.ordinal }, { it.at }, { it.id }))
        var decide = 0
        var fix = 0
        var suggest = 0
        for (item in decoded) when (item.group) {
            Group.DECIDE -> decide++
            Group.FIX -> fix++
            Group.SUGGEST -> suggest++
        }
        return Inbox(
            count = decoded.size,
            counts = Counts(decide, fix, suggest),
            items = decoded,
        )
    }

    private fun decodeItem(
        o: Json.Value.Object,
        botNames: Map<String, String>,
        roomNames: Map<String, String>,
    ): Item? {
        val kind = o.str("kind")?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val ref = o.str("ref")?.trim().orEmpty()
        val id = o.str("id")?.trim()?.takeIf { it.isNotEmpty() }
            ?: ref.takeIf { it.isNotEmpty() }?.let { "$kind:$it" }
            ?: return null
        val group = Group.fromKey(o.str("group")?.trim(), kind)
        val at = o.long("at") ?: 0L
        val botId = o.str("botId")?.trim()?.takeIf { it.isNotEmpty() }
        val roomId = o.str("roomId")?.trim()?.takeIf { it.isNotEmpty() }
        val botName = botId?.let { botNames[it] }
        val roomName = roomId?.let { roomNames[it] }
        return Item(
            id = id,
            kind = kind,
            group = group,
            ref = ref,
            at = at,
            botId = botId,
            roomId = roomId,
            sessionId = o.str("sessionId")?.trim()?.takeIf { it.isNotEmpty() },
            taskId = o.str("taskId")?.trim()?.takeIf { it.isNotEmpty() },
            text = o.str("text"),
            botName = botName,
            roomName = roomName,
            tool = o.str("tool")?.trim()?.takeIf { it.isNotEmpty() },
            note = o.str("note")?.trim()?.takeIf { it.isNotEmpty() },
            taskTitle = o.str("taskTitle")?.trim()?.takeIf { it.isNotEmpty() },
            need = o.str("need")?.trim()?.takeIf { it.isNotEmpty() },
            connectorId = o.str("connectorId")?.trim()?.takeIf { it.isNotEmpty() },
            to = o.str("to")?.trim()?.takeIf { it.isNotEmpty() },
            surface = o.str("surface")?.trim()?.takeIf { it.isNotEmpty() },
            reason = o.str("reason")?.trim()?.takeIf { it.isNotEmpty() },
            status = o.long("status"),
            provider = o.str("provider")?.trim()?.takeIf { it.isNotEmpty() },
            limit = o.long("limit"),
            count = o.long("count"),
            proposal = o.str("proposal")?.trim()?.takeIf { it.isNotEmpty() },
        )
    }

    /** 条目来源名称（群名 · Bot 名 / Bot 名 / 群名 / 团队兜底）。 */
    fun sourceLabel(item: Item): String {
        val room = item.roomName?.takeIf { it.isNotEmpty() }
        val bot = item.botName?.takeIf { it.isNotEmpty() }
        return when {
            room != null && bot != null -> "${ChatBars.clip(room, 24)} · $bot"
            bot != null -> bot
            room != null -> ChatBars.clip(room, 24)
            !item.roomId.isNullOrEmpty() -> I18n.tr("群聊", "Group")
            !item.botId.isNullOrEmpty() -> "Bot"
            else -> I18n.tr("团队", "Team")
        }
    }

    /** 与 DS-Bot 0.4.3 网页端对齐的类型徽标（client.js:2805-2820）。 */
    fun kindTag(kind: String): String = when (kind) {
        "approval" -> I18n.tr("审批", "Approval")
        "question" -> I18n.tr("提问", "Question")
        "view" -> I18n.tr("表单", "Form")
        "secret" -> I18n.tr("密钥", "Secret")
        "connector" -> I18n.tr("连接器", "Connector")
        "mail" -> I18n.tr("邮件", "Email")
        "computer" -> I18n.tr("电脑操控", "Computer")
        "handoff" -> I18n.tr("交接", "Hand-off")
        "goal" -> I18n.tr("目标", "Goal")
        "blocked" -> I18n.tr("已停止", "Stopped")
        "model" -> I18n.tr("未选模型", "No model")
        "paused", "room-paused" -> I18n.tr("已暂停", "Paused")
        "learning" -> I18n.tr("提议", "Proposal")
        else -> I18n.tr("提醒", "Alert")
    }

    /** 收件箱空态文案（client.js:2802）。 */
    fun emptyText(): String = I18n.tr("没有等你处理的事", "Nothing waits for you")

    /** 是否属于 paused/room-paused/blocked/model 只读展示类。 */
    fun isReadOnlyItem(item: Item): Boolean = item.kind in READ_ONLY_KINDS

    /** 按 kind 生成简洁可读的双语摘要（单行规整并截断）。 */
    fun summary(item: Item): String {
        val raw = when (item.kind) {
            "approval" -> {
                val tool = item.tool ?: clean(item.text)
                when {
                    item.taskTitle != null && tool != null ->
                        I18n.tr("后台任务「${item.taskTitle}」请求执行 $tool", "Background task \"${item.taskTitle}\" wants to run $tool")
                    item.taskTitle != null ->
                        I18n.tr("后台任务「${item.taskTitle}」等你审批", "Background task \"${item.taskTitle}\" needs approval")
                    tool != null && item.note != null -> "$tool · ${item.note}"
                    tool != null -> I18n.tr("请求执行 $tool", "Wants to run $tool")
                    item.note != null -> item.note
                    else -> I18n.tr("等待你审批", "Waiting for approval")
                }
            }
            "question" -> clean(item.text) ?: I18n.tr("有一个问题等你回答", "Waiting for your answer")
            "view" -> clean(item.text) ?: I18n.tr("有一个表单等你填写", "Waiting for your input")
            "secret" -> {
                val name = clean(item.text) ?: I18n.tr("密钥", "secret")
                if (item.need == "allow") {
                    I18n.tr("请求使用密钥：$name", "Wants to use secret: $name")
                } else {
                    I18n.tr("请填写密钥：$name", "Needs secret value: $name")
                }
            }
            "connector" -> {
                val name = clean(item.text) ?: item.connectorId ?: I18n.tr("连接器", "connector")
                I18n.tr("请求连接：$name", "Wants to connect: $name")
            }
            "mail" -> {
                val subj = clean(item.text)
                val to = item.to
                when {
                    to != null && subj != null -> I18n.tr("发往 $to：$subj", "To $to: $subj")
                    subj != null -> I18n.tr("待发邮件：$subj", "Email to send: $subj")
                    to != null -> I18n.tr("发往 $to", "To $to")
                    else -> I18n.tr("有一封邮件等你确认", "Email waiting for confirmation")
                }
            }
            "computer" -> {
                val app = clean(item.text)
                if (app != null) I18n.tr("请求操控应用：$app", "Wants to control app: $app")
                else I18n.tr("请求电脑操控授权", "Wants computer control permission")
            }
            "handoff" -> {
                val surface = if (item.surface == "browser") I18n.tr("浏览器", "browser") else I18n.tr("电脑", "computer")
                val detail = item.reason ?: clean(item.text)
                if (detail != null) I18n.tr("等待你接管$surface：$detail", "Hand-off ($surface): $detail")
                else I18n.tr("等待你接管$surface", "Waiting for your $surface hand-off")
            }
            "goal" -> clean(item.text) ?: I18n.tr("群目标等你确认", "Group goal waiting for your call")
            "blocked" -> {
                val code = clean(item.text)
                val prov = item.provider
                when {
                    prov != null && code != null -> I18n.tr("模型调用已停止（$prov · $code）", "Stopped ($prov · $code)")
                    code != null -> I18n.tr("模型调用已停止（$code）", "Stopped ($code)")
                    else -> I18n.tr("已停止，需要处理后继续", "Stopped; needs a fix to continue")
                }
            }
            "model" -> I18n.tr("尚未选择可用模型", "No model selected")
            "paused" -> {
                val detail = item.reason ?: clean(item.text)
                if (detail != null) I18n.tr("工作已暂停：$detail", "Work paused: $detail")
                else I18n.tr("工作已暂停", "Work paused")
            }
            "room-paused" -> {
                val limit = item.limit
                if (limit != null && limit > 0) {
                    val count = item.count ?: limit
                    I18n.tr("群讨论已达轮次上限（$count/$limit）并暂停", "Group paused at turn limit ($count/$limit)")
                } else {
                    I18n.tr("群讨论已暂停", "Group discussion paused")
                }
            }
            "learning" -> {
                val prop = if (item.proposal == "skill") I18n.tr("技能提议", "Skill proposal") else I18n.tr("工作规则提议", "Agent proposal")
                val path = clean(item.text)
                if (path != null) "$prop · $path" else prop
            }
            else -> clean(item.text) ?: I18n.tr("等待你处理", "Waiting for your attention")
        }
        return ChatBars.clip(raw.replace(Regex("\\s+"), " ").trim(), SUMMARY_MAX)
    }

    /** 点按条目的主跳转目标：优先专门处理页（任务详情/浏览器交接/未选模型详情），再群聊/私聊，再兜底设置页。 */
    fun primaryTarget(item: Item): Target? = when {
        item.kind == "approval" && item.taskId != null && item.botId != null -> Target.BotTask(item.botId, item.taskId)
        item.kind == "handoff" && item.surface == "browser" && item.botId != null -> Target.BotBrowser(item.botId)
        item.kind == "model" && item.botId != null -> Target.BotDetails(item.botId)
        item.roomId != null -> Target.Chat(item.roomId)
        item.botId != null -> Target.Chat(item.botId)
        item.kind == "secret" -> Target.Secrets
        item.kind == "connector" && item.connectorId != null -> Target.Connector(item.connectorId)
        item.kind == "mail" -> Target.Mailbox
        item.kind == "computer" -> Target.ComputerSettings
        else -> null
    }

    /**
     * 快捷跳转按钮：
     *  - 后台任务审批（主目标进任务详情页，不含停靠区审批卡）→ 「进入对话」直达审批卡；
     *  - secret → 密钥设置、connector → 指定连接器、mail → 邮箱、computer → 电脑操控（受 state 能力门控）。
     */
    fun secondaryTarget(item: Item, state: Json.Value.Object?): Pair<String, Target>? {
        val primary = primaryTarget(item)
        val candidate: Pair<String, Target>? = when (item.kind) {
            "approval" -> if (item.taskId != null) {
                val chatId = item.roomId ?: item.botId
                if (chatId != null) I18n.tr("进入对话", "Open chat") to Target.Chat(chatId) else null
            } else null
            "secret" -> if (SecretsSettings.hasSecrets(state)) I18n.tr("密钥设置", "Secrets") to Target.Secrets else null
            "connector" -> if (ConnectorSettings.has(state) && item.connectorId != null) {
                I18n.tr("连接器", "Connector") to Target.Connector(item.connectorId)
            } else null
            "mail" -> if (ConnectorSettings.has(state)) I18n.tr("邮箱", "Mailbox") to Target.Mailbox else null
            "computer" -> if (ComputerSettings.has(state)) I18n.tr("电脑操控", "Computer") to Target.ComputerSettings else null
            else -> null
        }
        return candidate?.takeIf { it.second != primary }
    }

    /** 相对等待时长；atMs <= 0 返回空串。 */
    fun waitLabel(atMs: Long, nowMs: Long): String {
        if (atMs <= 0L) return ""
        val diffSec = ((nowMs - atMs).coerceAtLeast(0L)) / 1000L
        return when {
            diffSec < 60L -> I18n.tr("刚刚", "Just now")
            diffSec < 3600L -> {
                val m = diffSec / 60L
                I18n.tr("${m} 分钟前", "${m}m ago")
            }
            diffSec < 86_400L -> {
                val h = diffSec / 3600L
                I18n.tr("${h} 小时前", "${h}h ago")
            }
            else -> {
                val d = diffSec / 86_400L
                I18n.tr("${d} 天前", "${d}d ago")
            }
        }
    }

    private fun clean(s: String?): String? = s?.replace(Regex("\\s+"), " ")?.trim()?.takeIf { it.isNotEmpty() }

    private fun nameMap(arr: Json.Value.Array?): Map<String, String> {
        if (arr == null) return emptyMap()
        val out = LinkedHashMap<String, String>()
        for (item in arr.items) {
            val o = item as? Json.Value.Object ?: continue
            val id = o.str("id")?.trim()?.takeIf { it.isNotEmpty() } ?: continue
            val name = o.str("name")?.trim()?.takeIf { it.isNotEmpty() } ?: continue
            out[id] = name
        }
        return out
    }

    private fun Json.Value.Object.str(key: String): String? = (members[key] as? Json.Value.StringValue)?.value
    private fun Json.Value.Object.long(key: String): Long? =
        (members[key] as? Json.Value.NumberValue)?.raw?.let { it.toLongOrNull() ?: it.toDoubleOrNull()?.toLong() }
}
