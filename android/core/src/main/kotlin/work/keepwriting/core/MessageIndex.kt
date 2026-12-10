package work.keepwriting.core

/**
 * 消息索引的纯逻辑（offline-search）：从页面类端点（chat / agent-chat / room-chat / earlier）的
 * 成功应答里抽取用户与机器人文本消息的索引行、LIKE 模式转义、把命中归并到团队列表条目并生成匹配
 * 片段。行的持久化（SQLite messages 表）与查询在 :app 的存储实现里，这里只有不碰网络的纯函数。
 *
 * 索引只是缓存而不是聊天记录的权威副本：被淘汰的聊天页对应的行不单独删除，服务器已删除的消息会
 * 留在索引里直到被上限淘汰或清除缓存；打开聊天仍按离线查看规则。
 */
object MessageIndex {
    /** text 只存前 4000 字。 */
    const val TEXT_LIMIT = 4000

    /** 每个源最多保留的索引行数（按写入时间淘汰最旧，存储实现执行）。 */
    const val MAX_ROWS_PER_ORIGIN = 20_000

    /** 搜索结果条数上限（按 time 从新到旧）。 */
    const val SEARCH_LIMIT = 30

    private const val SNIPPET_BEFORE = 24
    private const val SNIPPET_AFTER = 56
    private val whitespaceRegex = Regex("\\s+")

    /** 索引行：主键是 (origin, chatKind, chatRef, itemKey)，重读同一页即覆盖。 */
    data class Row(
        val origin: String,
        /** 聊天引用的类别：bot / room / agent / session。 */
        val chatKind: String,
        /** 聊天引用：bot 的 botId、room 的 roomId、agent / session 的 sessionId。 */
        val chatRef: String,
        /** 消息标识：有 seq 用 s<seq>，否则 t<time>-<条目序号>。 */
        val itemKey: String,
        /** user 或 bot。 */
        val role: String,
        val text: String,
        /** [text] 的小写折叠副本（大小写不敏感搜索的匹配列，存储端对它执行 LIKE）。 */
        val textFolded: String,
        /** 消息时间（epoch 毫秒；缺失为 null）。 */
        val time: Long?,
        val writtenAt: Long,
    )

    /** 搜索结果条目：已归并到团队条目或 DSH Agent；[agent] 为 true 时 [targetId] 是 Agent id。 */
    data class Hit(
        val targetId: String,
        val agent: Boolean,
        val chatName: String,
        val snippet: String,
    )

    /**
     * 从页面类应答里抽取索引行：kind 为 user / bot 且 text 非空的条目。聊天引用——chat 端点取请求体
     * botId、room-chat 取请求体 roomId、agent-chat 与 earlier 取应答的 sessionId（缺失时 earlier 回退
     * 请求体的 sessionId）。应答解析不出成功信封、引用缺失或没有可抽取的条目时返回空。
     */
    fun extract(origin: String?, endpoint: String, payloadJson: String?, rawBody: String?, nowMs: Long): List<Row> {
        if (origin == null || rawBody == null) return emptyList()
        if (endpoint !in OfflineCache.PAGE_ENDPOINTS) return emptyList()
        val value = (DsbotApi.parseResponse(200, rawBody) as? DsbotApi.Result.Ok)?.value ?: return emptyList()
        val page = DsbotModels.decodeChatPage(value)
        val payload = payloadJson?.let { Json.parse(it) as? Json.Value.Object }
        fun payloadStr(key: String): String? =
            (payload?.members?.get(key) as? Json.Value.StringValue)?.value?.takeIf { it.isNotEmpty() }
        val chatKind: String
        val chatRef: String?
        when (endpoint) {
            "chat" -> {
                chatKind = "bot"
                chatRef = payloadStr("botId")
            }
            "room-chat" -> {
                chatKind = "room"
                chatRef = payloadStr("roomId")
            }
            "agent-chat" -> {
                chatKind = "agent"
                chatRef = page.sessionId
            }
            else -> {
                chatKind = "session"
                chatRef = page.sessionId ?: payloadStr("sessionId")
            }
        }
        if (chatRef.isNullOrEmpty()) return emptyList()
        val out = mutableListOf<Row>()
        page.items.forEachIndexed { index, item ->
            val role = item.kind ?: return@forEachIndexed
            if (role != "user" && role != "bot") return@forEachIndexed
            val text = item.text?.trim().orEmpty()
            if (text.isEmpty()) return@forEachIndexed
            val itemKey = item.seq?.let { "s$it" } ?: "t${item.time ?: 0}-$index"
            // 先按 TEXT_LIMIT 截断再折叠，两列内容保持对应
            val capped = text.take(TEXT_LIMIT)
            out += Row(origin, chatKind, chatRef, itemKey, role, capped, fold(capped), item.time, nowMs)
        }
        return out
    }

    /**
     * 大小写折叠（locale 无关的 Unicode 小写）：SQLite 自带的 LIKE 只折 ASCII，非 ASCII 字母
     * （Ä/ä、É/é、西里尔、希腊等）不折叠——存取两端都用折叠副本，搜索才真正不区分大小写。
     */
    fun fold(text: String): String = text.lowercase()

    /** LIKE 模式：%词%；% _ \ 三者转义后交存储以 ESCAPE 反斜杠执行。空白查询返回空串（调用方跳过查询）。 */
    fun likePattern(query: String): String {
        val q = query.trim()
        if (q.isEmpty()) return ""
        val escaped = buildString {
            for (c in q) when (c) {
                '\\' -> append("\\\\")
                '%' -> append("\\%")
                '_' -> append("\\_")
                else -> append(c)
            }
        }
        return "%$escaped%"
    }

    /**
     * 把索引命中归并到团队列表条目并生成片段：bot / room 直接对条目 id，session 对条目的 sessionId
     * 或 parts，agent 对 DSH Agent 的会话列表；找不到对应条目的命中丢掉（不打断其余结果）。
     * [rows] 应已按 time 从新到旧排好（存储查询负责），本函数保持其顺序。
     */
    fun hits(rows: List<Row>, query: String, team: TeamHome.Team, agents: List<DshAgents.Agent> = emptyList()): List<Hit> {
        val entries = team.sections.flatMap { it.entries }
        val q = query.trim()
        return rows.mapNotNull { row ->
            when (row.chatKind) {
                "bot", "room" -> entries.firstOrNull { it.id == row.chatRef }
                    ?.let { Hit(it.id, agent = false, it.name, snippet(row.text, q)) }
                "session" -> entries.firstOrNull { it.sessionId == row.chatRef || row.chatRef in it.parts }
                    ?.let { Hit(it.id, agent = false, it.name, snippet(row.text, q)) }
                "agent" -> agents.firstOrNull { row.chatRef in it.sessions }
                    ?.let { Hit(it.id, agent = true, it.name, snippet(row.text, q)) }
                else -> null
            }
        }
    }

    /** 匹配处前后的单行片段：折叠空白，匹配点前 [SNIPPET_BEFORE] 与后 [SNIPPET_AFTER] 个字，截断处加省略号。 */
    fun snippet(text: String, query: String): String {
        val flat = text.replace(whitespaceRegex, " ")
        val q = query.trim()
        val at = if (q.isEmpty()) -1 else flat.indexOf(q, ignoreCase = true)
        if (at < 0) {
            val head = flat.take(SNIPPET_BEFORE + SNIPPET_AFTER)
            return if (flat.length > head.length) head + "…" else head
        }
        val start = (at - SNIPPET_BEFORE).coerceAtLeast(0)
        val end = (at + q.length + SNIPPET_AFTER).coerceAtMost(flat.length)
        val prefix = if (start > 0) "…" else ""
        val suffix = if (end < flat.length) "…" else ""
        return prefix + flat.substring(start, end) + suffix
    }
}
