package work.keepwriting.core

import java.util.UUID

/**
 * DS-Bot 0.4.3 忙碌时排队与插话、转后台（dsbot043-queue-steer，FINDINGS 第 53 节）：
 * - state/live 顶层 `sessionQueues`：`{ [sessionId]: [{ id, content: [{type:"text",text}|{type:"image"|"file",attachment}], source }] }`
 * - state/live `work.canBackground`：`{ [sessionId]: { botId, turn?: number|null } }`
 * - 写端点：`send {sessionId, text, images?, files?, requestId?, mode: "steer"|"queue"}`、
 *   `bot-steer-queue {sessionId, ids?}`、`session-queue-update {sessionId, itemId?, action, itemIds?}`、
 *   `bot-move-to-background {botId, sessionId?, expectedTurn?, operationId}`。
 * - 含非文本块（图片/文件等）的排队项禁止编辑（对齐上游 session-controls.js:1049）；
 * - 队列正文与编辑内容不得写入日志（[QueueItem.toString] 不输出正文）。
 */
object QueueSteer {
    const val MODE_STEER = "steer"
    const val MODE_QUEUE = "queue"

    const val ENDPOINT_STEER_QUEUE = "bot-steer-queue"
    const val ENDPOINT_QUEUE_UPDATE = "session-queue-update"
    const val ENDPOINT_MOVE_TO_BACKGROUND = "bot-move-to-background"

    data class QueueItem(
        val id: String,
        val text: String,
        val imageCount: Int,
        val fileCount: Int,
        val hasNonText: Boolean,
        val sourceKind: String? = null,
    ) {
        /** 仅纯文本排队项允许编辑；含图片/文件或其他非文本块时服务端会拒绝编辑。 */
        val canEdit: Boolean get() = !hasNonText

        /** 不含队列正文，避免诊断/日志意外泄露用户消息。 */
        override fun toString(): String =
            "QueueItem(id=$id, textLen=${text.length}, images=$imageCount, files=$fileCount, nonText=$hasNonText, source=$sourceKind)"
    }

    data class BackgroundTarget(
        val sessionId: String,
        val botId: String,
        val turn: Long?,
    )

    /** 0.4.3 门控：state 顶层携带 sessionQueues 对象即视为远端支持忙碌插话/排队。 */
    fun supportsQueue(state: Json.Value.Object?): Boolean =
        state?.members?.get("sessionQueues") is Json.Value.Object

    /** 解码指定 sessionId 的排队列表；字段缺失、非数组或畸形条目静默跳过。 */
    fun queueFor(state: Json.Value.Object?, sessionId: String?): List<QueueItem> {
        if (sessionId.isNullOrBlank()) return emptyList()
        val queues = state?.members?.get("sessionQueues") as? Json.Value.Object ?: return emptyList()
        val arr = queues.members[sessionId] as? Json.Value.Array ?: return emptyList()
        return arr.items.mapNotNull(::decodeQueueItem)
    }

    private fun decodeQueueItem(v: Json.Value): QueueItem? {
        val obj = v as? Json.Value.Object ?: return null
        val id = (obj.members["id"] as? Json.Value.StringValue)?.value?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val content = (obj.members["content"] as? Json.Value.Array)?.items.orEmpty()
        val texts = mutableListOf<String>()
        var imageCount = 0
        var fileCount = 0
        var hasNonText = false
        for (block in content) {
            val b = block as? Json.Value.Object ?: run {
                hasNonText = true
                continue
            }
            when ((b.members["type"] as? Json.Value.StringValue)?.value) {
                "text" -> (b.members["text"] as? Json.Value.StringValue)?.value?.let(texts::add)
                "image" -> {
                    imageCount++
                    hasNonText = true
                }
                "file" -> {
                    fileCount++
                    hasNonText = true
                }
                else -> hasNonText = true
            }
        }
        val sourceKind = ((obj.members["source"] as? Json.Value.Object)?.members?.get("kind") as? Json.Value.StringValue)
            ?.value?.takeIf { it.isNotBlank() }
        return QueueItem(
            id = id,
            text = texts.joinToString("\n"),
            imageCount = imageCount,
            fileCount = fileCount,
            hasNonText = hasNonText,
            sourceKind = sourceKind,
        )
    }

    /** 排队项展示摘要：正文 + 可选附件提示；纯附件项显示附件摘要，避免空白行。 */
    fun summaryText(item: QueueItem): String {
        val attachParts = mutableListOf<String>()
        if (item.imageCount > 0) {
            attachParts += if (item.imageCount == 1) I18n.tr("[图片]", "[Image]")
            else I18n.tr("[图片 ×${item.imageCount}]", "[Images ×${item.imageCount}]")
        }
        if (item.fileCount > 0) {
            attachParts += if (item.fileCount == 1) I18n.tr("[文件]", "[File]")
            else I18n.tr("[文件 ×${item.fileCount}]", "[Files ×${item.fileCount}]")
        }
        if (attachParts.isEmpty() && item.hasNonText) {
            attachParts += I18n.tr("[附件]", "[Attachment]")
        }
        val trimmed = item.text.trim()
        val attach = attachParts.joinToString(" ")
        return when {
            trimmed.isNotEmpty() && attach.isNotEmpty() -> "$trimmed  $attach"
            trimmed.isNotEmpty() -> trimmed
            attach.isNotEmpty() -> attach
            else -> I18n.tr("（空消息）", "(empty)")
        }
    }

    /** 解码指定 sessionId 的可转后台信息（live.work.canBackground[sessionId]）。 */
    fun canBackgroundFor(state: Json.Value.Object?, sessionId: String?): BackgroundTarget? {
        if (sessionId.isNullOrBlank()) return null
        val work = state?.members?.get("work") as? Json.Value.Object ?: return null
        val canBg = work.members["canBackground"] as? Json.Value.Object ?: return null
        val entry = canBg.members[sessionId] as? Json.Value.Object ?: return null
        val botId = (entry.members["botId"] as? Json.Value.StringValue)?.value?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val turn = (entry.members["turn"] as? Json.Value.NumberValue)?.raw?.let { raw ->
            raw.toLongOrNull() ?: raw.toDoubleOrNull()?.takeIf { it.isFinite() }?.toLong()
        }
        return BackgroundTarget(sessionId = sessionId, botId = botId, turn = turn)
    }

    /** 单次转后台操作的稳定 operationId（点按时生成一次，不自动重试）。 */
    fun newOperationId(): String = UUID.randomUUID().toString()

    /** POST /api/bot bot-steer-queue {sessionId, ids?}（全量插话时省略 ids）。 */
    fun steerQueueRequest(sessionId: String, ids: List<String>? = null): String = buildString {
        append("{\"sessionId\":").append(JsonString.of(sessionId))
        val cleanIds = ids?.mapNotNull { it.trim().takeIf(String::isNotEmpty) }.orEmpty()
        if (cleanIds.isNotEmpty()) {
            append(",\"ids\":[")
            cleanIds.forEachIndexed { idx, id ->
                if (idx > 0) append(',')
                append(JsonString.of(id))
            }
            append(']')
        }
        append('}')
    }

    /** POST /api/bot session-queue-update：逐条插话。 */
    fun queueUpdateSteerRequest(sessionId: String, itemId: String): String =
        "{\"sessionId\":${JsonString.of(sessionId)},\"itemId\":${JsonString.of(itemId)},\"action\":{\"kind\":\"steer\"}}"

    /** POST /api/bot session-queue-update：删除排队项。 */
    fun queueUpdateRemoveRequest(sessionId: String, itemId: String): String =
        "{\"sessionId\":${JsonString.of(sessionId)},\"itemId\":${JsonString.of(itemId)},\"action\":{\"kind\":\"remove\"}}"

    /** POST /api/bot session-queue-update：编辑纯文本排队项。 */
    fun queueUpdateEditRequest(sessionId: String, itemId: String, text: String): String =
        "{\"sessionId\":${JsonString.of(sessionId)},\"itemId\":${JsonString.of(itemId)},\"action\":{\"kind\":\"edit\",\"text\":${JsonString.of(text)}}}"

    /** POST /api/bot session-queue-update：全部插话。 */
    fun queueUpdateSteerAllRequest(sessionId: String, itemIds: List<String>? = null): String = buildString {
        append("{\"sessionId\":").append(JsonString.of(sessionId))
        append(",\"action\":{\"kind\":\"steer-all\"}")
        val cleanIds = itemIds?.mapNotNull { it.trim().takeIf(String::isNotEmpty) }.orEmpty()
        if (cleanIds.isNotEmpty()) {
            append(",\"itemIds\":[")
            cleanIds.forEachIndexed { idx, id ->
                if (idx > 0) append(',')
                append(JsonString.of(id))
            }
            append(']')
        }
        append('}')
    }

    /** POST /api/bot bot-move-to-background {botId, sessionId, expectedTurn?, operationId}。 */
    fun moveToBackgroundRequest(target: BackgroundTarget, operationId: String): String = buildString {
        append("{\"botId\":").append(JsonString.of(target.botId))
        append(",\"sessionId\":").append(JsonString.of(target.sessionId))
        if (target.turn != null) append(",\"expectedTurn\":").append(target.turn)
        append(",\"operationId\":").append(JsonString.of(operationId))
        append('}')
    }

    /** 判断 session-queue-update 是否因端点缺失/被禁而不可用（命中则客户端降级为仅经 bot-steer-queue 插话）。 */
    fun isQueueUpdateUnavailable(code: String?, message: String?): Boolean {
        if (code == "bot/forbidden") return true
        if (code == "bot/not-found" && message?.contains("Unknown endpoint", ignoreCase = true) == true) return true
        if (code == "bot/unavailable" && message?.contains("Queue actions", ignoreCase = true) == true) return true
        return false
    }

    /** 队列/转后台写操作的可读错误提示（不含用户输入原文；bot/internal 不透传远端内部异常原文）。 */
    fun errorMessage(endpoint: String, code: String?, message: String?): String {
        if (code == null) return I18n.tr("操作失败（网络）", "Action failed (network)")
        if (endpoint == ENDPOINT_QUEUE_UPDATE && isQueueUpdateUnavailable(code, message)) {
            return I18n.tr("当前远端仅支持插话，不支持编辑或删除排队消息", "This remote only supports steering queued messages")
        }
        if (code == "bot/not-found" && message?.contains("Unknown endpoint", ignoreCase = true) == true) {
            return I18n.tr("当前远端版本不支持此操作", "This remote version does not support this action")
        }
        return when (code) {
            "bot/internal" -> I18n.tr("操作失败（服务内部错误）", "Action failed (server error)")
            "bot/read-only" -> I18n.tr("当前处于只读模式，无法执行此操作", "Read-only mode: this action is unavailable")
            "bot/stale" -> when (endpoint) {
                ENDPOINT_MOVE_TO_BACKGROUND -> I18n.tr("当前回合已变化或结束，已刷新", "Turn changed or finished, refreshed")
                else -> I18n.tr("排队消息已变化，已刷新", "Queued item already changed, refreshed")
            }
            "bot/not-found" -> when (endpoint) {
                ENDPOINT_MOVE_TO_BACKGROUND -> I18n.tr("找不到可转到后台的工作", "No foreground turn to move to background")
                else -> I18n.tr("排队消息已不存在", "Queued item no longer exists")
            }
            "bot/invalid" -> if (!message.isNullOrBlank()) message else I18n.tr("该排队项不支持此操作", "This action is not valid for the queued item")
            "bot/refused", "bot/unavailable", "bot/forbidden" ->
                if (!message.isNullOrBlank()) message else I18n.tr("当前无法执行该操作", "Cannot perform this action right now")
            else -> if (!message.isNullOrBlank()) message else I18n.tr("操作失败：$code", "Action failed: $code")
        }
    }
}
