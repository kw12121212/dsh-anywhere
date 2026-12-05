package work.keepwriting.core

/**
 * DS-Bot 0.4.3 聊天恢复纯逻辑（dsbot043-chat-recovery）：
 *  - 上下文溢出（CONTEXT_WINDOW_EXCEEDED）：对照 turns.js:20,849-861、channel.js:320,870-875、
 *    parts.js:5155-5184 与 client.js:1860-1862,31881,77100-77315；
 *  - 丢失会话找回（recover-session & state.bots[].sessionMissing）：对照 channel.js:877-881、
 *    parts.js:5191-5295、roster.js:551-575 与 client.js:32188-32206,81401-81440。
 * 契约登记见 tech/dsbot-api 的 chat-recovery-043。
 */
object ChatRecovery {
    /** 上下文溢出失败码（turns.js:1604 / parts.js:385 OVERFLOW）。 */
    const val OVERFLOW_CODE = "CONTEXT_WINDOW_EXCEEDED"

    /** 未结算的上下文溢出失败摘要（用于驱动修复卡「开新段继续」与「换模型」）。 */
    data class OverflowFailure(
        val botId: String,
        val sessionId: String?,
        val provider: String?,
        val status: Long?,
        val turn: Long?,
    )

    /** recover-session 应答：{sessionId, recovered}（parts.js:5213, 5292）。 */
    data class RecoverResult(
        val sessionId: String?,
        val recovered: Boolean,
    )

    fun isOverflowCode(code: String?): Boolean = code == OVERFLOW_CODE

    /** 旧远端（0.3.10 / 0.3.6）缺少新端点时 channel.js:1665 返回 bot/not-found + "Unknown endpoint <name>"。 */
    fun isUnknownEndpoint(code: String?, message: String?): Boolean =
        code == "bot/not-found" && message?.contains("Unknown endpoint", ignoreCase = true) == true

    /** Bot 本身不存在（已删除）：此时不应展示「找回会话」，也不应把未知 Bot 误判为旧远端端点缺失。 */
    fun isUnknownBot(code: String?, message: String?): Boolean =
        code == "bot/not-found" && message?.contains("Unknown Bot", ignoreCase = true) == true

    /** 0.4.3 new-part 仅在远端返回 Unknown endpoint 时回退旧版 bot-new-part；非溢出等业务拒绝不回退。 */
    fun shouldFallbackNewPart(code: String?, message: String?): Boolean = isUnknownEndpoint(code, message)

    /**
     * 识别 Bot 当前分段是否存在未结算的上下文溢出（CONTEXT_WINDOW_EXCEEDED）：
     * - 查看旧分段（sessionId != bot.sessionId）时不返回修复卡，避免对已归档旧分段误发 new-part；
     * - 优先检查 state.bots[].failures[targetSid]（0.4.3 真实落点），若 bot.latestTurn > failure.turn 视为已结算；
     * - 同时兼容 bot.blocked.code == CONTEXT_WINDOW_EXCEEDED。
     */
    fun overflowFailure(
        state: Json.Value.Object?,
        botId: String,
        sessionId: String? = null,
    ): OverflowFailure? {
        val bot = botOf(state, botId) ?: return null
        val currentPartId = bot.str("sessionId")?.takeIf { it.isNotEmpty() }
        val viewedPart = sessionId?.takeIf { it.isNotEmpty() }
        if (viewedPart != null && currentPartId != null && viewedPart != currentPartId) return null
        val targetSid = viewedPart ?: currentPartId
        val latestTurn = LiveSync.effectiveLatestTurn(bot, state, botId)

        if (targetSid != null) {
            val fail = bot.obj("failures")?.obj(targetSid)
            if (fail != null && fail.str("code") == OVERFLOW_CODE) {
                val failTurn = fail.num("turn")
                if (failTurn != null && latestTurn != null && latestTurn > failTurn) return null
                return OverflowFailure(
                    botId = botId,
                    sessionId = targetSid,
                    provider = fail.str("provider"),
                    status = fail.num("status"),
                    turn = failTurn,
                )
            }
        }
        val blocked = bot.obj("blocked")
        if (blocked != null && blocked.str("code") == OVERFLOW_CODE) {
            return OverflowFailure(
                botId = botId,
                sessionId = targetSid,
                provider = blocked.str("provider"),
                status = blocked.num("status"),
                turn = null,
            )
        }
        return null
    }

    /** state.bots[].sessionMissing 是否命中该 Bot 的当前前台会话（roster.js:551 / client.js:83364）。 */
    fun isSessionMissing(state: Json.Value.Object?, botId: String): Boolean {
        val bot = botOf(state, botId) ?: return false
        val missing = bot.str("sessionMissing")?.takeIf { it.isNotEmpty() } ?: return false
        val current = bot.str("sessionId")?.takeIf { it.isNotEmpty() }
        return current == null || missing == current
    }

    /** 团队状态已加载时确认该 Bot 仍在名册中；状态未加载时保守返回 true，不误隐藏入口。 */
    fun botExists(state: Json.Value.Object?, botId: String): Boolean {
        val bots = state?.arr("bots") ?: return true
        return bots.any { (it as? Json.Value.Object)?.str("id") == botId }
    }

    /**
     * 是否在私聊页提供「找回会话」（recover-session）：
     * - Agent 模式与已删除 Bot 从不提供；
     * - state.bots[].sessionMissing 命中当前会话时始终提供（即便页面上有旧缓存行）；
     * - 私聊列表为空且打开 chat 返回服务端错误（非 network、非 Unknown Bot）时提供。
     */
    fun shouldOfferSessionRecovery(
        botExists: Boolean,
        agentMode: Boolean,
        sessionMissing: Boolean,
        loadErrorCode: String?,
        loadErrorMessage: String?,
        hasRows: Boolean,
    ): Boolean {
        if (agentMode || !botExists) return false
        if (isUnknownBot(loadErrorCode, loadErrorMessage)) return false
        if (sessionMissing) return true
        return !hasRows && loadErrorCode != null && loadErrorCode != "network"
    }

    /**
     * 构造 POST /api/bot new-part 请求体：{botId, sessionId?}；0.4.7 起可带
     * manual/clean（/new-part 命令：手动开段与干净新段，parts.js recoverNewPart 校验
     * manual 仅私聊当前段、clean 产生 manualClean 分段）。false 的键不携带，保持既有请求体形态；
     * clean=true 自动携带 manual（clean 无 manual 会被服务端按无恢复理由拒绝）。
     */
    fun newPartRequest(botId: String, sessionId: String? = null, manual: Boolean = false, clean: Boolean = false): String = buildString {
        append("{\"botId\":").append(JsonString.of(botId))
        val sid = sessionId?.trim()?.takeIf { it.isNotEmpty() }
        if (sid != null) append(",\"sessionId\":").append(JsonString.of(sid))
        if (manual || clean) append(",\"manual\":true")
        if (clean) append(",\"clean\":true")
        append('}')
    }

    /** 旧远端降级请求体：bot-new-part {botId}。 */
    fun legacyNewPartRequest(botId: String): String = """{"botId":${JsonString.of(botId)}}"""

    /** 解码 new-part 应答 value：{sessionId}（parts.js:5183）。 */
    fun decodeNewPartResult(value: Json.Value?): String? {
        val obj = value as? Json.Value.Object ?: return null
        return obj.str("sessionId")?.takeIf { it.isNotBlank() }
    }

    /** 构造 POST /api/bot recover-session 请求体：{botId}（channel.js:877-881）。 */
    fun recoverSessionRequest(botId: String): String = """{"botId":${JsonString.of(botId)}}"""

    /** 解码 recover-session 应答 value：{sessionId, recovered}（parts.js:5213, 5292）。 */
    fun decodeRecoverResult(value: Json.Value?): RecoverResult? {
        val obj = value as? Json.Value.Object ?: return null
        val sid = obj.str("sessionId")?.takeIf { it.isNotBlank() }
        val rec = (obj.members["recovered"] as? Json.Value.BoolValue)?.value ?: return null
        return RecoverResult(sessionId = sid, recovered = rec)
    }

    /** new-part 失败的可读文案（中英双语；不泄露 bot/internal 内部异常原文）。 */
    fun newPartErrorMessage(code: String?, message: String?, lang: ChatBars.Lang = I18n.lang): String {
        val zh = lang == ChatBars.Lang.ZH
        val msg = message?.trim().orEmpty()
        return when {
            code == null || code == "network" ->
                if (zh) "开新段失败（网络）" else "Could not start a new part (network)"
            code == "bot/internal" ->
                if (zh) "服务器开新段失败，请稍后重试" else "Server error while starting a new part"
            code == "bot/read-only" || msg.contains("read-only", ignoreCase = true) ->
                if (zh) "远端当前只读，无法开新段" else "Remote host is read-only; cannot start a new part"
            isUnknownEndpoint(code, msg) ->
                if (zh) "此远端版本不支持开新段继续" else "This remote version does not support starting a new part"
            msg.contains("does not need an overflow recovery switch", ignoreCase = true) ||
                msg.contains("does not need a recovery switch", ignoreCase = true) ->
                if (zh) "当前对话未超出上下文窗口，无需恢复开新段"
                else "This conversation does not need a recovery switch"
            msg.contains("Wait for the current turn to finish", ignoreCase = true) ->
                if (zh) "请等待当前回复完成后再开新段"
                else "Wait for the current turn to finish before starting a new part"
            msg.contains("already moving to a new part", ignoreCase = true) ->
                if (zh) "当前对话正在切换到新分段，请稍候"
                else "This conversation is already moving to a new part"
            msg.contains("Unknown Bot", ignoreCase = true) ->
                if (zh) "找不到该 Bot，可能已被删除" else "Bot not found; it may have been deleted"
            msg.contains("Unknown conversation part", ignoreCase = true) ->
                if (zh) "该对话分段已不存在，请刷新后再试" else "Conversation part no longer exists. Refresh and try again"
            else -> ChatBars.actionError(code, lang)
        }
    }

    /** recover-session 失败的可读文案（中英双语；不泄露 bot/internal 内部异常原文）。 */
    fun recoverSessionErrorMessage(code: String?, message: String?, lang: ChatBars.Lang = I18n.lang): String {
        val zh = lang == ChatBars.Lang.ZH
        val msg = message?.trim().orEmpty()
        return when {
            code == null || code == "network" ->
                if (zh) "找回会话失败（网络）" else "Could not recover session (network)"
            code == "bot/internal" ->
                if (zh) "服务器找回会话失败，请稍后重试" else "Server error while recovering session"
            isUnknownEndpoint(code, msg) ->
                if (zh) "此远端版本不支持找回会话" else "This remote version does not support recovering sessions"
            code == "bot/read-only" || msg.contains("read-only", ignoreCase = true) ->
                if (zh) "远端当前只读，无法找回会话" else "Remote host is read-only; cannot recover the session"
            code == "bot/busy" || msg.contains("already moving to a new part", ignoreCase = true) ->
                if (zh) "当前对话正在切换分段，请稍候再试" else "This conversation is already moving to a new part"
            isUnknownBot(code, msg) ->
                if (zh) "找不到该 Bot，可能已被删除" else "Bot not found; it may have been deleted"
            else -> ChatBars.actionError(code, lang)
        }
    }

    /** recover-session 成功后的可读提示文案（区分重建新会话与原会话恢复可用）。 */
    fun recoverSuccessMessage(result: RecoverResult?, lang: ChatBars.Lang = I18n.lang): String {
        val zh = lang == ChatBars.Lang.ZH
        return if (result?.recovered == true) {
            if (zh) "已找回并开启新会话" else "Recovered and started a new session"
        } else {
            if (zh) "原会话已恢复可用" else "The session is available again"
        }
    }

    private fun botOf(state: Json.Value.Object?, botId: String): Json.Value.Object? =
        state?.arr("bots")?.firstOrNull { (it as? Json.Value.Object)?.str("id") == botId } as? Json.Value.Object

    private fun Json.Value.Object.str(key: String): String? = (members[key] as? Json.Value.StringValue)?.value
    private fun Json.Value.Object.obj(key: String): Json.Value.Object? = members[key] as? Json.Value.Object
    private fun Json.Value.Object.arr(key: String): List<Json.Value>? = (members[key] as? Json.Value.Array)?.items
    private fun Json.Value.Object.num(key: String): Long? =
        (members[key] as? Json.Value.NumberValue)?.raw?.let { it.toLongOrNull() ?: it.toDoubleOrNull()?.toLong() }
}
