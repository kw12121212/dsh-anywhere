package work.keepwriting.core

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * 模型代审批状态与审计（dsbot043-approval-review）：
 * 对应 DS-Bot 0.4.3 的 permissions.js（review 权限预设）、approvals.js（live work.approvals[].review、
 * state.approvalReviews[] 最多 100 条）、approval-review.js（REASON_COPY）、inbox.js（排除 reviewing）
 * 与 channel.js（state.approvalReviews 与 set-prefs {approvalModel}）。
 * 契约登记见 tech/dsbot-api 的 approval-review-endpoints-043。
 */
object ApprovalReview {
    /** 服务端 state.approvalReviews 最多保留的审计条数（approvals.js:337）。 */
    const val MAX_ENTRIES = 100

    /** 权限目录中模型代审批预设的值（permissions.js:24）。 */
    const val PERMISSION_VALUE = "review"

    /** 审批项的自动复核状态（approvals.js:379,432）。 */
    enum class Status { REVIEWING, MANUAL }

    /**
     * 审批项上的 review 子对象：
     * - REVIEWING：模型正在自动复核（不计入待处理角标，卡片无允许/拒绝按钮，显示「正在复核」）；
     * - MANUAL：模型退回用户决定（计入待处理，卡片显示宿主受控退回原因与允许/拒绝按钮）。
     */
    data class ReviewState(
        val status: Status,
        val reason: String? = null,
        val reasonCode: String? = null,
        val model: String? = null,
    ) {
        val isReviewing: Boolean get() = status == Status.REVIEWING
        val isManual: Boolean get() = status == Status.MANUAL

        /** 卡片上呈现的复核状态或退回原因（按当前界面语言）。 */
        fun displayText(): String = when (status) {
            Status.REVIEWING -> reviewingText()
            Status.MANUAL -> reason?.takeIf { it.isNotBlank() }
                ?: reasonCopy(reasonCode)
                ?: manualFallbackText()
        }

        /** 避免把原因正文打印进日志或堆栈。 */
        override fun toString(): String = "ReviewState(status=$status, reasonCode=$reasonCode)"
    }

    /** 代审批记录页的筛选范围：全队、单个 Bot（不含群内审批）或单个群聊。 */
    sealed interface Filter {
        data object All : Filter
        data class Bot(val botId: String) : Filter
        data class Room(val roomId: String) : Filter
    }

    /** state.approvalReviews[] 的单条审计记录（approvals.js:329-336）。 */
    data class AuditEntry(
        val id: String,
        val botId: String?,
        val roomId: String?,
        val tool: String,
        val at: Long,
        val outcome: String,
        val reason: String?,
        val reasonCode: String?,
        val riskLevel: String?,
        val authorization: String?,
        val model: String?,
    ) {
        /** 显示用原因：服务端宿主受控 reason 优先，缺失时按 reasonCode 本地化兜底。 */
        fun displayReason(): String? = reason?.takeIf { it.isNotBlank() } ?: reasonCopy(reasonCode)

        /** 避免把审计原因正文写入日志或诊断堆栈。 */
        override fun toString(): String = "AuditEntry(id=$id, tool=$tool, outcome=$outcome, at=$at)"
    }

    /**
     * 远端是否支持模型代审批设置与记录：DS-Bot 0.4.3 channel.js:388 始终下发 state.approvalReviews（空为 []），
     * 0.3.10 不含该键。按字段存在门控，不依赖 hello capabilities 或版本号。
     */
    fun isSupported(state: Json.Value.Object?): Boolean =
        state?.members?.containsKey("approvalReviews") == true

    /** 解码审批项（live.work.approvals[] 元素）上的 review 对象；缺失或未知状态返回 null。 */
    fun decodeReview(approvalObj: Json.Value.Object?): ReviewState? {
        val r = approvalObj?.members?.get("review") as? Json.Value.Object ?: return null
        val status = when (r.str("status")) {
            "reviewing" -> Status.REVIEWING
            "manual" -> Status.MANUAL
            else -> return null
        }
        return ReviewState(
            status = status,
            reason = r.str("reason")?.takeIf { it.isNotBlank() },
            reasonCode = r.str("reasonCode")?.takeIf { it.isNotBlank() },
            model = r.str("model")?.takeIf { it.isNotBlank() },
        )
    }

    /** 该审批项是否正处于模型自动复核中（团队页角标、预览与停靠区待处理计数均排除）。 */
    fun isReviewing(approvalObj: Json.Value.Object?): Boolean =
        decodeReview(approvalObj)?.isReviewing == true

    /**
     * 解码 state.approvalReviews[]，按新到旧返回最多 [MAX_ENTRIES] 条（服务端按时间追加，末尾最新）。
     * 畸形项跳过；authorization 兼容字符串与 {level} 对象两种形态。
     */
    fun decodeEntries(state: Json.Value.Object?): List<AuditEntry> {
        val arr = state?.members?.get("approvalReviews") as? Json.Value.Array ?: return emptyList()
        return arr.items.mapNotNull { item ->
            val o = item as? Json.Value.Object ?: return@mapNotNull null
            val id = o.str("id")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            val auth = o.str("authorization")
                ?: (o.members["authorization"] as? Json.Value.Object)?.str("level")
            AuditEntry(
                id = id,
                botId = o.str("botId")?.takeIf { it.isNotEmpty() },
                roomId = o.str("roomId")?.takeIf { it.isNotEmpty() },
                tool = o.str("tool").orEmpty(),
                at = o.long("at") ?: 0L,
                outcome = o.str("outcome").orEmpty(),
                reason = o.str("reason")?.takeIf { it.isNotBlank() },
                reasonCode = o.str("reasonCode")?.takeIf { it.isNotBlank() },
                riskLevel = o.str("riskLevel")?.takeIf { it.isNotBlank() },
                authorization = auth?.takeIf { it.isNotBlank() },
                model = o.str("model")?.takeIf { it.isNotBlank() },
            )
        }.takeLast(MAX_ENTRIES).asReversed().distinctBy { it.id }
    }

    /** 审核模型候选分组（channel.js:500 / client.js:72129）：排除本地 Agent 路由（含 0.4.3 配置档路由），保留自定义 local-* API 模型。 */
    fun approvalModelGroups(state: Json.Value.Object?): List<BotManage.ModelGroup> =
        BotManage.models(state).mapNotNull { g ->
            val kept = g.models.filter { !ModelProviders.isLocal(it.ref) }
            if (kept.isEmpty()) null else BotManage.ModelGroup(g.providerName, kept)
        }

    /** 按团队名册解析单条记录的触发 Bot 名称（用于群代审批记录页；缺名册降级「某个 Bot」）。 */
    fun botLabel(state: Json.Value.Object?, botId: String?): String =
        botId?.let { findName(state, "bots", it) } ?: I18n.tr("某个 Bot", "a Bot")

    /** 按筛选范围过滤（对齐 client.js approval-settings.js reviewsFor：Bot 筛选排除带 roomId 的群内审批）。 */
    fun filterEntries(entries: List<AuditEntry>, filter: Filter): List<AuditEntry> = when (filter) {
        Filter.All -> entries
        is Filter.Bot -> entries.filter { it.botId == filter.botId && it.roomId == null }
        is Filter.Room -> entries.filter { it.roomId == filter.roomId }
    }

    /** 判断某 Bot 或群是否有代审批记录（供详情页显隐直达入口）。 */
    fun countFor(state: Json.Value.Object?, filter: Filter): Int =
        filterEntries(decodeEntries(state), filter).size

    /**
     * 按团队名册解析记录归属名称（遵守 member-attribution-roster-first）：
     * 有 roomId 时显示「群名 · Bot 名」（缺失名册时降级「某个群聊」/「某个 Bot」），无 roomId 时显示 Bot 名。
     */
    fun ownerLabel(state: Json.Value.Object?, entry: AuditEntry): String {
        val botName = entry.botId?.let { id ->
            findName(state, "bots", id) ?: I18n.tr("某个 Bot", "a Bot")
        }
        val roomName = entry.roomId?.let { id ->
            findName(state, "rooms", id) ?: I18n.tr("某个群聊", "a group chat")
        }
        return when {
            roomName != null && botName != null -> "$roomName · $botName"
            roomName != null -> roomName
            botName != null -> botName
            else -> I18n.tr("某个 Bot", "a Bot")
        }
    }

    private fun findName(state: Json.Value.Object?, arrayKey: String, id: String): String? {
        val arr = state?.members?.get(arrayKey) as? Json.Value.Array ?: return null
        val obj = arr.items.firstOrNull { (it as? Json.Value.Object)?.str("id") == id } as? Json.Value.Object
            ?: return null
        return obj.str("name")?.takeIf { it.isNotBlank() }
    }

    // ---- 本地化文案 ----

    /** 复核中卡片状态文案。 */
    fun reviewingText(): String = I18n.tr("正在复核…", "Reviewing this action…")

    /** 停靠区仅有复核中审批时的头部状态文案。 */
    fun dockReviewingHeader(count: Int): String =
        if (count <= 1) I18n.tr("正在复核", "Reviewing")
        else I18n.tr("正在复核 $count 项", "Reviewing $count")

    /** 退回人工但服务端未附 reason 时的兜底说明。 */
    fun manualFallbackText(): String =
        I18n.tr("已退回由你决定。", "Returned to you for manual review.")

    /** 审计结果标签（对齐 client.js approval-settings.js LABELS，并补齐 approvals.js:455 的 superseded）。 */
    fun outcomeLabel(outcome: String?): String = when (outcome) {
        "allow" -> I18n.tr("已允许一次", "Approved once")
        "reject" -> I18n.tr("已拒绝", "Rejected")
        "manual" -> I18n.tr("人工审批", "Manual review")
        "cancelled" -> I18n.tr("已取消", "Cancelled")
        "superseded" -> I18n.tr("已撤回", "Withdrawn")
        else -> I18n.tr("人工审批", "Manual review")
    }

    /** 风险级别本地化标签（供记录页辅助展示）。 */
    fun riskLabel(riskLevel: String?): String? = when (riskLevel) {
        "low" -> I18n.tr("低风险", "Low risk")
        "medium" -> I18n.tr("中风险", "Medium risk")
        "high" -> I18n.tr("高风险", "High risk")
        "critical" -> I18n.tr("极高风险", "Critical risk")
        else -> null
    }

    /** 宿主 reasonCode 对应的中英文案（对齐 approval-review.js:29-49 REASON_COPY）。 */
    fun reasonCopy(code: String?): String? = when (code) {
        "policy-allowed" -> I18n.tr("风险复核已单次允许此操作。", "The risk review approved this action once.")
        "policy-denied" -> I18n.tr("审批策略拒绝了此操作。", "The approval policy denied this action.")
        "hard-denied" -> I18n.tr("强制安全规则拒绝了此操作。", "A hard safety rule denied this action.")
        "policy-manual" -> I18n.tr("此类请求始终由你决定。", "This kind of request is always yours to decide.")
        "authorization-insufficient" -> I18n.tr("这是高风险操作，缺少足够的可信用户授权。", "This is a high-risk action without enough trusted user authorization.")
        "scope-not-narrow" -> I18n.tr("此高风险操作范围过广，无法自动批准。", "This high-risk action is too broad for automatic approval.")
        "evidence-incomplete" -> I18n.tr("操作或其上下文不完整，需要你亲自复核。", "The action or its context is not completely known, so it needs your review.")
        "target-unknown" -> I18n.tr("无法确认操作目标或去向，需要你亲自复核。", "The target or destination of this action could not be confirmed, so it needs your review.")
        "protected-evidence" -> I18n.tr("证据包含受保护信息，不能发送给审核模型。", "The evidence contains protected information that cannot be sent to the review model.")
        "input-limit" -> I18n.tr("操作内容过大，无法自动复核。", "The action is too large for automatic review.")
        "model-unavailable" -> I18n.tr("未配置可用的审核模型。", "No usable approval model is configured.")
        "model-failed" -> I18n.tr("审核模型调用失败或未完成复核。", "The approval model failed or did not finish its review.")
        "invalid-response" -> I18n.tr("审核模型返回了无效结果。", "The approval model returned an invalid response.")
        "timeout" -> I18n.tr("自动复核超时，已退回给你。", "The automatic review timed out.")
        "stale-context" -> I18n.tr("复核期间对话已变化。", "The conversation changed during the review.")
        "stale-evidence" -> I18n.tr("复核期间操作证据已变化。", "The action evidence changed during the review.")
        "cancelled" -> I18n.tr("审批已取消。", "The approval was cancelled.")
        "superseded" -> I18n.tr("自动复核已撤回。", "The automatic review was withdrawn.")
        else -> null
    }

    /** 权限选项展示名：对 review 预设提供本地化标签（「替我审批」/ Review for me），其余保留服务端名称。 */
    fun permissionLabel(value: String, serverName: String): String =
        if (value == PERMISSION_VALUE) I18n.tr("替我审批", serverName.ifBlank { "Review for me" })
        else serverName.ifBlank { value }

    /** 权限选项说明：对 review 预设提供本地化说明，其余保留服务端 description。 */
    fun permissionDescription(value: String, serverDescription: String?): String? =
        if (value == PERMISSION_VALUE) {
            I18n.tr(
                "工作区内可修改，超出范围由模型先审；不确定时交回给你。",
                serverDescription?.takeIf { it.isNotBlank() }
                    ?: "Workspace sandbox with model review; uncertain decisions come back to you.",
            )
        } else {
            serverDescription?.takeIf { it.isNotBlank() }
        }

    /** 格式化审计时间戳（epoch 毫秒 → 本地时间字符串）；非正数返回 null。 */
    fun formatTime(atMs: Long, zone: ZoneId = ZoneId.systemDefault()): String? {
        if (atMs <= 0L) return null
        val fmt = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm", Locale.ROOT).withZone(zone)
        return fmt.format(Instant.ofEpochMilli(atMs))
    }

    private fun Json.Value.Object.str(key: String): String? =
        (members[key] as? Json.Value.StringValue)?.value

    private fun Json.Value.Object.long(key: String): Long? {
        val raw = (members[key] as? Json.Value.NumberValue)?.raw ?: return null
        return raw.toLongOrNull() ?: raw.toDoubleOrNull()?.takeIf { it.isFinite() }?.toLong()
    }
}
