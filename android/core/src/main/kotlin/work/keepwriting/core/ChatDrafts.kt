package work.keepwriting.core

/**
 * 输入框草稿的纯逻辑（chat-draft-persistence）：草稿键、离线队列发送通道到草稿种类的映射、发送失败文字回退到既有草稿的
 * 合并规则、待复用 requestId 的保留规则。只算不存：存储在 Android 的 PhonePrefsStore（独立文件 chat_drafts）与 Electron 像素版的
 * localStorage（src/renderer/pixel/chat-drafts.ts），两端用同一套规则。
 */
object ChatDrafts {
    /** 草稿种类：私聊按 botId、Agent 会话按 agentId、群聊按 roomId。 */
    const val KIND_BOT = "bot"
    const val KIND_AGENT = "agent"
    const val KIND_ROOM = "room"

    /** 草稿键 = 宿主 + 种类 + 目标 id，复用 [ChatCache.key]：不同 harness 主机的同名 id 互不串用。 */
    fun key(host: String?, kind: String, id: String): String = ChatCache.key(host, kind, id)

    /** 离线队列行的发送通道 → 草稿种类：PROMPT（群聊）→ room、BOT_SEND → bot、AGENT_SEND → agent。 */
    fun kindOfVia(via: SendQueue.Via): String = when (via) {
        SendQueue.Via.PROMPT -> KIND_ROOM
        SendQueue.Via.BOT_SEND -> KIND_BOT
        SendQueue.Via.AGENT_SEND -> KIND_AGENT
    }

    /**
     * 发送失败的文字 [failed] 回退到该会话当前草稿 [current]：失败文字为空 → 保留当前草稿；当前草稿为空 → 取失败文字；
     * 两者都有 → 失败文字在前、换行、既有草稿在后（用户正在写的内容不被盖掉，也不丢失败的那条）。
     */
    fun mergeDraft(current: String, failed: String): String = when {
        failed.isEmpty() -> current
        current.isEmpty() -> failed
        else -> failed + "\n" + current
    }

    /** 只有当前草稿为空（用户没有另写内容）时才保留失败前那条的 requestId：未编辑文字重发复用原值，避免重复投递。 */
    fun keepRequestId(current: String): Boolean = current.isEmpty()
}
