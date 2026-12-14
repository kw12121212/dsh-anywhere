package work.keepwriting.core

/**
 * DS-Bot 0.4.7 私聊分段链与 chat 请求体（parts.js partsOf / chatPage，tech dsbot-api bot-chat-history-047）：
 *  - state.bots[].parts 只列旧分段，链 = 旧分段（去掉当前会话）+ 当前会话，下标即 chat cursor.part；
 *  - 私聊分页与查看旧分段都走 chat {botId, cursor}——earlier 只读给定会话之前的分段，接不住当前段游标；
 *  - 0.4.7 没有 bot-open-part，查看旧分段是只读的，不改变服务端当前段。
 */
object BotParts {
    fun partChain(parts: List<String>, current: String?): List<String> {
        val chain = parts.filter { it.isNotEmpty() && it != current }.toMutableList()
        if (!current.isNullOrEmpty()) chain.add(current)
        return chain
    }

    /** 定位到第 [part] 段末尾的 chat 游标 {"part": part}。 */
    fun partCursor(part: Int): Json.Value = Json.Value.Object(mapOf("part" to Json.Value.NumberValue(part.toString())))

    /** chat {botId, cursor?}：cursor 原样回传服务端下发的游标（或 [partCursor]）。 */
    fun chatRequest(botId: String, cursor: Json.Value? = null): String =
        if (cursor == null) "{\"botId\":${JsonString.of(botId)}}"
        else "{\"botId\":${JsonString.of(botId)},\"cursor\":${Json.encode(cursor)}}"
}
