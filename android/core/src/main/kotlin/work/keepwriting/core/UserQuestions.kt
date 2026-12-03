package work.keepwriting.core

/**
 * DS-Bot 0.4.3 DSH 提问与计划审阅（dsbot043-user-questions，FINDINGS 第 54 节）：
 * - state/live 顶层 `userQuestions[]`：
 *   `{ id, sessionId, callId?, kind: "question"|"plan-review", mode: "blocking"|"continued",
 *      timed?, deadlineAt?, questions: [{ id, question, header?, detail?, options?: [{label, description?}], multiSelect?, intent? }], at }`
 * - 写端点：`POST /api/bot session-question-answer { sessionId, requestId, answers: [{ id, selected[], custom? }] }`、
 *   `POST /api/bot session-question-dismiss { sessionId, requestId }`（仅 mode=blocking 有效）。
 * - 答案正文与计划修改意见不得写入日志（所有数据类 toString 均不输出正文/自定义文本）。
 */
object UserQuestions {
    const val ENDPOINT_ANSWER = "session-question-answer"
    const val ENDPOINT_DISMISS = "session-question-dismiss"

    enum class Kind { QUESTION, PLAN_REVIEW }
    enum class Mode { BLOCKING, CONTINUED }

    data class Option(
        val label: String,
        val description: String? = null,
    ) {
        override fun toString(): String = "Option(labelLen=${label.length})"
    }

    data class QuestionItem(
        val id: String,
        val question: String,
        val header: String? = null,
        val detail: String? = null,
        val options: List<Option> = emptyList(),
        val multiSelect: Boolean = false,
        val intentKind: String? = null,
        val approveOption: String? = null,
        val reviseOption: String? = null,
    ) {
        override fun toString(): String =
            "QuestionItem(id=$id, options=${options.size}, multiSelect=$multiSelect, intentKind=$intentKind)"
    }

    data class Request(
        val id: String,
        val sessionId: String,
        val callId: String? = null,
        val kind: Kind = Kind.QUESTION,
        val mode: Mode = Mode.BLOCKING,
        val timed: Boolean = false,
        val deadlineAt: Long? = null,
        val questions: List<QuestionItem>,
        val at: Long = 0L,
    ) {
        /** 仅 blocking 挂起项允许关闭；continued 持久化项在服务端 dismiss 会回 bot/stale。 */
        val canDismiss: Boolean get() = mode == Mode.BLOCKING

        /** 是否为计划审阅卡。 */
        val isPlanReview: Boolean get() = kind == Kind.PLAN_REVIEW

        /** 停靠区列表项标题。 */
        fun title(): String {
            val first = questions.firstOrNull()
            return when {
                isPlanReview -> first?.header?.takeIf { it.isNotBlank() }
                    ?: first?.question?.takeIf { it.isNotBlank() }?.let { ChatBars.clip(it, ChatBars.TITLE_MAX) }
                    ?: I18n.tr("计划审阅", "Plan review")
                questions.size > 1 -> {
                    val head = first?.header?.takeIf { it.isNotBlank() } ?: first?.question.orEmpty()
                    val clipped = ChatBars.clip(head, ChatBars.TITLE_MAX)
                    if (clipped.isNotEmpty()) I18n.tr("$clipped（共 ${questions.size} 题）", "$clipped (${questions.size} questions)")
                    else I18n.tr("共 ${questions.size} 个提问", "${questions.size} questions")
                }
                else -> first?.header?.takeIf { it.isNotBlank() }
                    ?: first?.question?.takeIf { it.isNotBlank() }?.let { ChatBars.clip(it, ChatBars.TITLE_MAX) }
                    ?: I18n.tr("提问", "Question")
            }
        }

        override fun toString(): String =
            "Request(id=$id, sessionId=$sessionId, kind=$kind, mode=$mode, timed=$timed, deadlineAt=$deadlineAt, questions=${questions.size})"
    }

    data class AnswerDraft(
        val selected: List<String> = emptyList(),
        val custom: String = "",
    ) {
        fun isAnswered(): Boolean = selected.isNotEmpty() || custom.trim().isNotEmpty()

        override fun toString(): String = "AnswerDraft(selected=${selected.size}, customLen=${custom.length})"
    }

    /** state 是否包含 0.4.3 userQuestions 字段。 */
    fun hasField(state: Json.Value.Object?): Boolean =
        state?.members?.get("userQuestions") is Json.Value.Array

    /** 解码匹配 [sessionIds] 的全部结构化提问与计划审阅；缺失或畸形条目静默跳过。 */
    fun forSessions(state: Json.Value.Object?, sessionIds: Set<String>): List<Request> {
        if (state == null || sessionIds.isEmpty()) return emptyList()
        val arr = state.members["userQuestions"] as? Json.Value.Array ?: return emptyList()
        return arr.items.mapNotNull(::decodeRequest)
            .filter { it.sessionId in sessionIds }
            .sortedWith(compareBy<Request> { it.at }.thenBy { it.id })
            .take(ChatBars.LIST_MAX)
    }

    fun decodeRequest(v: Json.Value): Request? {
        val o = v as? Json.Value.Object ?: return null
        val id = o.str("id")?.takeIf { it.isNotEmpty() } ?: return null
        val sessionId = o.str("sessionId")?.takeIf { it.isNotEmpty() } ?: return null
        val rawQuestions = (o.members["questions"] as? Json.Value.Array)?.items.orEmpty()
        val questions = rawQuestions.mapNotNull(::decodeQuestion).take(ChatBars.LIST_MAX)
        if (questions.isEmpty()) return null
        val kindRaw = o.str("kind")
        // 上游 session-controls.js:241 仅单题才构成 plan-review；多题若标记 plan-review 降级为普通多题提问以保证 1:1 完整作答
        val kind = if (questions.size == 1 && (kindRaw == "plan-review" || questions[0].intentKind == "plan-review")) {
            Kind.PLAN_REVIEW
        } else {
            Kind.QUESTION
        }
        val mode = if (o.str("mode") == "continued" || id.startsWith("continued:")) Mode.CONTINUED else Mode.BLOCKING
        val timed = (o.members["timed"] as? Json.Value.BoolValue)?.value == true
        val deadlineAt = o.longNum("deadlineAt")?.takeIf { it > 0L }
        val at = o.longNum("at") ?: 0L
        return Request(
            id = id,
            sessionId = sessionId,
            callId = o.str("callId")?.takeIf { it.isNotEmpty() },
            kind = kind,
            mode = mode,
            timed = timed || deadlineAt != null,
            deadlineAt = deadlineAt,
            questions = questions,
            at = at,
        )
    }

    private fun decodeQuestion(v: Json.Value): QuestionItem? {
        val o = v as? Json.Value.Object ?: return null
        val id = o.str("id")?.takeIf { it.isNotEmpty() } ?: return null
        val question = o.str("question")?.takeIf { it.isNotEmpty() } ?: return null
        val options = (o.members["options"] as? Json.Value.Array)?.items.orEmpty().mapNotNull { opt ->
            val oo = opt as? Json.Value.Object ?: return@mapNotNull null
            val label = oo.str("label")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            Option(label = label, description = oo.str("description")?.takeIf { it.isNotBlank() })
        }.take(ChatBars.LIST_MAX)
        val intent = o.members["intent"] as? Json.Value.Object
        return QuestionItem(
            id = id,
            question = question,
            header = o.str("header")?.takeIf { it.isNotBlank() },
            detail = o.str("detail")?.takeIf { it.isNotBlank() },
            options = options,
            multiSelect = (o.members["multiSelect"] as? Json.Value.BoolValue)?.value == true,
            intentKind = intent?.str("kind")?.takeIf { it.isNotBlank() },
            approveOption = (intent?.str("approveOption") ?: intent?.str("approveLabel"))?.takeIf { it.isNotBlank() },
            reviseOption = (intent?.str("reviseOption") ?: intent?.str("reviseLabel"))?.takeIf { it.isNotBlank() },
        )
    }

    /** 剩余毫秒数（无限时返回 null；已超时返回 0）。 */
    fun remainingMs(request: Request, nowMs: Long): Long? {
        val dl = request.deadlineAt ?: return null
        return (dl - nowMs).coerceAtLeast(0L)
    }

    /** 是否已到达或超过截止时间（超时后卡片应只读）。 */
    fun isExpired(request: Request, nowMs: Long): Boolean {
        val dl = request.deadlineAt ?: return false
        return nowMs >= dl
    }

    /** 截止倒计时可读文案（无限时返回 null）。 */
    fun countdownText(request: Request, nowMs: Long): String? {
        val rem = remainingMs(request, nowMs) ?: return null
        if (rem <= 0L) return I18n.tr("已超时（只读）", "Timed out (read-only)")
        val totalSec = ((rem + 999L) / 1000L).coerceAtLeast(1L)
        val min = totalSec / 60L
        val sec = totalSec % 60L
        return if (min > 0L) {
            I18n.tr("剩余 ${min}分${sec}秒", "${min}m ${sec}s left")
        } else {
            I18n.tr("剩余 ${sec}秒", "${sec}s left")
        }
    }

    /** 是否所有题目均已作答（且未超时），满足提交前提。 */
    fun canSubmit(request: Request, drafts: Map<String, AnswerDraft>, nowMs: Long): Boolean {
        if (isExpired(request, nowMs)) return false
        return request.questions.all { q -> drafts[q.id]?.isAnswered() == true }
    }

    /** 计划审阅的批准选项标签（优先 intent 指定，其次首个选项；均无时返回 null，不捏造英文字面量）。 */
    fun planApproveLabel(question: QuestionItem): String? =
        question.approveOption ?: question.options.firstOrNull()?.label

    /** 计划审阅的修改意见选项标签（优先 intent 指定，其次第二个选项；无则空列表配 custom 文本）。 */
    fun planReviseLabel(question: QuestionItem): String? =
        question.reviseOption ?: question.options.getOrNull(1)?.label

    /** 构造 POST /api/bot session-question-answer payload（按 request.questions 顺序覆盖全部 question.id）。 */
    fun answerRequest(request: Request, drafts: Map<String, AnswerDraft>): String = buildString {
        append("{\"sessionId\":").append(JsonString.of(request.sessionId))
        append(",\"requestId\":").append(JsonString.of(request.id))
        append(",\"answers\":[")
        request.questions.forEachIndexed { idx, q ->
            if (idx > 0) append(',')
            val draft = drafts[q.id] ?: AnswerDraft()
            append("{\"id\":").append(JsonString.of(q.id))
            append(",\"selected\":[")
            draft.selected.forEachIndexed { sIdx, sel ->
                if (sIdx > 0) append(',')
                append(JsonString.of(sel))
            }
            append(']')
            val custom = draft.custom.trim()
            if (custom.isNotEmpty()) append(",\"custom\":").append(JsonString.of(custom))
            append('}')
        }
        append("]}")
    }

    /** 构造计划审阅「批准」请求体（仅在存在可派生批准选项时返回非空，否则返回 null）。 */
    fun planApproveRequest(request: Request): String? {
        val q = request.questions.firstOrNull() ?: return null
        val label = planApproveLabel(q) ?: return null
        return answerRequest(request, mapOf(q.id to AnswerDraft(selected = listOf(label))))
    }

    /** 构造计划审阅「提交修改意见」请求体。 */
    fun planReviseRequest(request: Request, feedback: String): String {
        val q = request.questions.first()
        val reviseSel = planReviseLabel(q)?.let(::listOf) ?: emptyList()
        return answerRequest(request, mapOf(q.id to AnswerDraft(selected = reviseSel, custom = feedback.trim())))
    }

    /** 构造 POST /api/bot session-question-dismiss payload。 */
    fun dismissRequest(request: Request): String =
        "{\"sessionId\":${JsonString.of(request.sessionId)},\"requestId\":${JsonString.of(request.id)}}"

    /** 是否为 session-question-* 写端点。 */
    fun isEndpoint(endpoint: String): Boolean = endpoint == ENDPOINT_ANSWER || endpoint == ENDPOINT_DISMISS

    /** 作答/关闭失败的可读错误提示（仅 bot/invalid 透传服务端校验说明，bot/internal 及未知码均不透传远端异常原文）。 */
    fun errorMessage(code: String?, message: String?): String {
        if (code == null) return I18n.tr("提交失败（网络）", "Submit failed (network)")
        if (code == "bot/not-found" && message?.contains("Unknown endpoint", ignoreCase = true) == true) {
            return I18n.tr("当前远端版本不支持此操作", "This remote version does not support this action")
        }
        return when (code) {
            "bot/internal" -> I18n.tr("提交失败（服务内部错误）", "Submit failed (server error)")
            "bot/read-only" -> I18n.tr("当前处于只读模式，无法提交", "Read-only mode: cannot submit")
            "bot/stale" -> I18n.tr("该提问已关闭或超时", "This question is no longer open")
            "bot/not-found" -> I18n.tr("找不到对应会话", "Session not found")
            "bot/invalid" -> if (!message.isNullOrBlank()) message else I18n.tr("作答内容不完整或格式有误", "Answer is incomplete or invalid")
            else -> I18n.tr("提交失败：$code", "Submit failed: $code")
        }
    }

    private fun Json.Value.Object.str(key: String): String? =
        (members[key] as? Json.Value.StringValue)?.value?.trim()

    private fun Json.Value.Object.longNum(key: String): Long? =
        (members[key] as? Json.Value.NumberValue)?.raw?.let { raw ->
            raw.toLongOrNull() ?: raw.toDoubleOrNull()?.takeIf { it.isFinite() }?.toLong()
        }
}
