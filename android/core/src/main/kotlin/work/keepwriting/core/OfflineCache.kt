package work.keepwriting.core

/**
 * 离线查看的纯策略（offline-viewing）：哪些读取可以缓存、缓存键怎么组成、什么时候回退到
 * 缓存、超限时淘汰谁。存储、线程与 SQLite 都不在 core——[Store] 由 :app 实现，JUnit 用内存实现。
 *
 *  - 可缓存的读取分两类（offline-media-cache）：页面（chat / agent-chat / room-chat / earlier）与
 *    媒体（image / file-download / file-text / markdown-image，含预览与原图、文件分块与全文），
 *    各有条数与字节上限、分别淘汰；团队列表（state 应答）单独整份保存；send 等写操作的应答一律不进缓存。
 *  - 回退只在网络失败时发生：拿不到 HTTP 状态（主机不可达、超时、安全连接失败）才用缓存；
 *    BotError、会话失效（401）与 Host 未受信任（403）照常交给调用方。
 *  - 缓存按 harness 源（scheme://host:port，不含 token）隔离；读应答按类别有条数与字节上限，
 *    超出后从该类别最旧的淘汰（页面类每个会话的最近一页置顶保留，更早分页先走），刚写入的那条总是保留；
 *  - 单个媒体应答超过大小上限的不保存。
 *  - 存储的任何异常都吞掉：缓存只是锦上添花，不能反过来弄坏在线读取。
 *
 * 本类不持有可变状态，同一个实例可以在线程间共用（[Store] 的实现自行保证线程安全）。
 */
class OfflineCache(
    private val store: Store,
    private val limits: Limits = Limits(),
    private val nowMs: () -> Long = System::currentTimeMillis,
) {
    /** 读应答与团队列表的持久化接口（实现需保证多线程调用安全）。 */
    interface Store {
        /** 写入或替换一条读应答（应答原文，即 {"ok":true,"value":…} 的 HTTP 响应体）。 */
        fun putResponse(key: String, origin: String, endpoint: String, bodyText: String, timeMs: Long)

        fun getResponse(key: String): String?

        /** 该源的全部读应答，按写入时间从旧到新（同一时刻保持写入先后）。 */
        fun entries(origin: String): List<Entry>

        fun deleteResponses(keys: List<String>)

        /** 整份替换该源的团队列表（state 应答原文）。 */
        fun putState(origin: String, stateJson: String, timeMs: Long)

        fun getState(origin: String): String?

        /** 删除 [keep] 以外所有源的缓存（读应答、团队列表与消息索引）。 */
        fun purgeOtherOrigins(keep: String)

        /** 批量写入消息索引行（主键重复即覆盖；实现自行按源做行数上限淘汰）。 */
        fun putMessages(rows: List<MessageIndex.Row>)

        /**
         * 按 LIKE 模式查某源的消息索引，按 time 从新到旧至多 [limit] 条。模式由 [MessageIndex.likePattern]
         * 对**折叠后的查询词**（[MessageIndex.fold]）产出、以 ESCAPE 反斜杠执行，须匹配**折叠列**
         * （[MessageIndex.Row.textFolded]）；返回的行仍携带原大小写的 text（片段保持原样）。
         */
        fun searchMessages(origin: String, pattern: String, limit: Int): List<MessageIndex.Row>

        /** 清空全部源的读应答、团队列表与消息索引（实现负责回收磁盘空间）；发送队列等用户内容不在本库。 */
        fun clearAll()

        /** 本库占用：库文件（含 -wal / -shm）的大小合计（字节）。 */
        fun usageBytes(): Long
    }

    data class Entry(val key: String, val endpoint: String, val timeMs: Long, val bytes: Int)

    /**
     * 读应答上限，按类别分开计算与淘汰（媒体不会挤掉聊天页）：页面类一页聊天应答常见几十 KB，
     * 媒体应答大一两个数量级，两类各按字节配额（all-chat-offline-cache-and-prefetch，老板 12-21 20:10 定：
     * 页面 128 MiB、媒体 256 MiB）、条数上限只作兜底。单个媒体应答超过 [mediaMaxItemBytes]（16 MiB）的不保存，
     * 避免一个超大文件占满预算。超出后从该类别最旧的淘汰，页面类每个会话的最近一页置顶保留，离线内容
     * 本来就是「上次看到的」，损失最小。
     */
    data class Limits(
        val pageMaxEntries: Int = 4000,
        val pageMaxBytes: Long = 128L * 1024 * 1024,
        val mediaMaxEntries: Int = 1000,
        val mediaMaxBytes: Long = 256L * 1024 * 1024,
        val mediaMaxItemBytes: Long = 16L * 1024 * 1024,
    ) {
        init {
            require(pageMaxEntries >= 1) { "pageMaxEntries must be at least 1" }
            require(pageMaxBytes >= 1) { "pageMaxBytes must be at least 1" }
            require(mediaMaxEntries >= 1) { "mediaMaxEntries must be at least 1" }
            require(mediaMaxBytes >= 1) { "mediaMaxBytes must be at least 1" }
            require(mediaMaxItemBytes >= 1) { "mediaMaxItemBytes must be at least 1" }
        }
    }

    /** harness 源：scheme://host:port，不含路径、查询与 token；无法解析返回 null（不缓存）。 */
    fun originOf(cleanUrl: String?): String? = ReadState.hostKey(cleanUrl)

    /** 缓存键：源|端点|请求体（请求体原样参与，同一次读取得到同一个键）。 */
    fun cacheKey(origin: String, endpoint: String, payloadJson: String): String =
        "$origin|$endpoint|$payloadJson"

    /** 端点类别：页面（聊天读取）或媒体（图片 / 文件分块 / 文件全文 / markdown 图片）；不可缓存返回 null。 */
    fun categoryOf(endpoint: String): Category? = when (endpoint) {
        in PAGE_ENDPOINTS -> Category.PAGE
        in MEDIA_ENDPOINTS -> Category.MEDIA
        else -> null
    }

    fun isCacheable(endpoint: String): Boolean = categoryOf(endpoint) != null

    /** 是否页面类端点（保存应答时顺带抽取消息索引的范围）。 */
    fun isPageEndpoint(endpoint: String): Boolean = endpoint in PAGE_ENDPOINTS

    /**
     * 是否更早分页的请求：`earlier` 端点，或首页端点带了游标（Bot 的更早记录走 chat{botId, cursor}、
     * Agent 走 agent-chat{agentId, cursor}、群聊走 room-chat{roomId, cursor}）。
     */
    fun isEarlierPage(endpoint: String, payloadJson: String): Boolean {
        if (endpoint == "earlier") return true
        if (endpoint !in LATEST_PAGE_ENDPOINTS) return false
        val payload = runCatching { Json.parse(payloadJson) as? Json.Value.Object }.getOrNull() ?: return false
        return payload.members.containsKey("cursor")
    }

    /**
     * 页面类请求所属的会话（置顶保留的最小单位）：chat 取请求体 botId、room-chat 取 roomId、agent-chat 取 agentId；
     * `earlier` 与解析不出会话引用的请求返回 null（不置顶，按最旧先淘汰）。
     */
    fun conversationKey(endpoint: String, payloadJson: String): String? {
        val field = when (endpoint) {
            "chat" -> "botId"
            "room-chat" -> "roomId"
            "agent-chat" -> "agentId"
            else -> return null
        }
        val payload = runCatching { Json.parse(payloadJson) as? Json.Value.Object }.getOrNull() ?: return null
        val ref = (payload.members[field] as? Json.Value.StringValue)?.value?.takeIf { it.isNotEmpty() } ?: return null
        return "$endpoint:$ref"
    }

    /** 是否网络失败：没有 HTTP 状态的失败（传输层异常），区别于有状态码的失败与业务错误。 */
    fun isNetworkFailure(result: DsbotApi.Result): Boolean =
        result is DsbotApi.Result.Failure && result.status == null && result.reason == DsbotApi.Reason.NETWORK

    /**
     * 读取成功（200 且合法信封）时把应答原文写入缓存并做上限淘汰。不可缓存的端点、失败的结果
     * 与解析不了的信封都不写。
     */
    fun recordResponse(origin: String?, endpoint: String, payloadJson: String, result: DsbotApi.Result, rawBody: String?) {
        if (origin == null || rawBody == null || result !is DsbotApi.Result.Ok) return
        val category = categoryOf(endpoint) ?: return
        // 单个媒体应答超过大小上限的不保存，也不影响其它应答的保存
        if (category == Category.MEDIA && rawBody.toByteArray(Charsets.UTF_8).size > limits.mediaMaxItemBytes) return
        runCatching {
            val key = cacheKey(origin, endpoint, payloadJson)
            store.putResponse(key, origin, endpoint, rawBody, nowMs())
            evictOverLimit(origin, category, key)
        }
    }

    /**
     * 读取成功后的完整写缓存（写线程调用）：存应答并按类别淘汰；页面类应答顺带从应答里抽取
     * 用户与机器人消息写进消息索引（主键重复即覆盖，offline-search）。
     */
    fun recordReadResponse(origin: String?, endpoint: String, payloadJson: String, result: DsbotApi.Result, rawBody: String?) {
        recordResponse(origin, endpoint, payloadJson, result, rawBody)
        if (origin == null || rawBody == null || result !is DsbotApi.Result.Ok || !isPageEndpoint(endpoint)) return
        val rows = MessageIndex.extract(origin, endpoint, payloadJson, rawBody, nowMs())
        if (rows.isNotEmpty()) runCatching { store.putMessages(rows) }
    }

    /**
     * 网络失败时回退：该读取可缓存、结果是没有 HTTP 状态的失败、且库里有同一键的应答时，用缓存
     * 应答解析出的成功结果代替；其余一律返回原结果。缓存的应答坏了（解析不出成功信封）也返回原结果。
     */
    fun fallback(origin: String?, endpoint: String, payloadJson: String, result: DsbotApi.Result): DsbotApi.Result {
        if (origin == null || !isCacheable(endpoint) || !isNetworkFailure(result)) return result
        val cached = runCatching { store.getResponse(cacheKey(origin, endpoint, payloadJson)) }.getOrNull() ?: return result
        return (DsbotApi.parseResponse(200, cached) as? DsbotApi.Result.Ok)?.copy(fromCache = true) ?: result
    }

    /**
     * 读本地库里这条读取上次的成功应答（offline-first-chat-display 的两阶段读：先显示缓存、再后台刷新）。
     * 命中且应答仍是合法的成功信封时返回 [DsbotApi.Result.Ok]，缺失、不可缓存、应答损坏或读库异常一律返回 null；
     * 本方法不发网络。
     */
    fun cached(origin: String?, endpoint: String, payloadJson: String): DsbotApi.Result? {
        if (origin == null || !isCacheable(endpoint)) return null
        val stored = runCatching { store.getResponse(cacheKey(origin, endpoint, payloadJson)) }.getOrNull() ?: return null
        return (DsbotApi.parseResponse(200, stored) as? DsbotApi.Result.Ok)?.copy(fromCache = true)
    }

    /** 团队列表（state 应答原文）整份保存；没有源或不合法的信封不写。 */
    fun saveState(origin: String?, stateJson: String?) {
        if (origin == null || stateJson.isNullOrBlank()) return
        if (DsbotApi.parseResponse(200, stateJson) !is DsbotApi.Result.Ok) return
        runCatching { store.putState(origin, stateJson, nowMs()) }
    }

    /** 该源上次保存的团队列表原文；没有或读失败返回 null。 */
    fun loadState(origin: String?): String? {
        if (origin == null) return null
        return runCatching { store.getState(origin) }.getOrNull()
    }

    /** 换到另一个源：其它源的缓存不再需要，立即清除（换地址后不得看到上一个源的聊天）。 */
    fun purgeOtherOrigins(origin: String?) {
        if (origin == null) return
        runCatching { store.purgeOtherOrigins(origin) }
    }

    /**
     * 本地消息搜索（offline-search）：只查本地索引、不发网络请求，在线与离线一致、不区分大小写
     * （按 Unicode 折叠，见 [MessageIndex.fold]）；按 time 从新到旧至多 [MessageIndex.SEARCH_LIMIT]
     * 条。查询为空白或没有源时不查库。模式在这里统一对折叠后的查询词构建，调用方无法漏掉折叠。
     */
    fun searchMessages(origin: String?, query: String): List<MessageIndex.Row> {
        if (origin == null) return emptyList()
        val pattern = MessageIndex.likePattern(MessageIndex.fold(query))
        if (pattern.isEmpty()) return emptyList()
        return runCatching { store.searchMessages(origin, pattern, MessageIndex.SEARCH_LIMIT) }.getOrDefault(emptyList())
    }

    /** 清除全部离线内容（读应答、团队列表与消息索引，含其它源的；存储实现负责回收空间）。发送队列、地址、偏好与诊断不在本库。 */
    fun clearAll() {
        runCatching { store.clearAll() }
    }

    /** 本库占用（字节）：库文件及 -wal / -shm 的大小合计；读失败当作 0。 */
    fun usageBytes(): Long = runCatching { store.usageBytes() }.getOrDefault(0L)

    /**
     * 上限淘汰（按类别分别计算，媒体不挤页面）：该类别的条数或总字节数超出 [Limits] 时从该类别
     * 最旧的删起；刚写入的 [justWritten] 总是保留（即使它自己就超过上限，最新读到的内容也比留空有用），
     * 比它晚写入的也不动。页面类按 [evictionLayers] 分层：更早分页先走，每个会话的最近一页最后才动。
     */
    private fun evictOverLimit(origin: String, category: Category, justWritten: String) {
        val maxEntries = if (category == Category.PAGE) limits.pageMaxEntries else limits.mediaMaxEntries
        val maxBytes = if (category == Category.PAGE) limits.pageMaxBytes else limits.mediaMaxBytes
        val entries = store.entries(origin).filter { categoryOf(it.endpoint) == category }
        if (entries.size <= 1) return
        var count = entries.size
        var bytes = entries.sumOf { it.bytes.toLong() }
        if (count <= maxEntries && bytes <= maxBytes) return
        val cut = entries.indexOfFirst { it.key == justWritten }
        val candidates = if (cut >= 0) entries.take(cut) else entries
        val layers = evictionLayers(entries)
        val doomed = mutableListOf<String>()
        // 稳定排序：同层保持从旧到新
        for (entry in candidates.sortedBy { layers[it.key] ?: 0 }) {
            if (count <= maxEntries && bytes <= maxBytes) break
            doomed += entry.key
            count -= 1
            bytes -= entry.bytes
        }
        if (doomed.isNotEmpty()) store.deleteResponses(doomed)
    }

    /**
     * 页面类条目的淘汰层次（数字小的先淘汰）：0 更早分页、1 同一会话较旧的首页、2 每个会话的最近一页（置顶）。
     * 媒体类恒为 0。置顶只在配额内有效——全部最近一页本身就超限时，第 2 层里仍是按最旧先淘汰，保留最近活跃的。
     */
    private fun evictionLayers(entries: List<Entry>): Map<String, Int> {
        // 旧 → 新遍历，同一会话键最后留下的就是它的最近一页
        val latestOf = LinkedHashMap<String, String>()
        for (entry in entries) {
            if (categoryOf(entry.endpoint) != Category.PAGE) continue
            val payload = payloadOf(entry.key)
            if (isEarlierPage(entry.endpoint, payload)) continue
            conversationKey(entry.endpoint, payload)?.let { latestOf[it] = entry.key }
        }
        val pinned = latestOf.values.toSet()
        return entries.associate { entry ->
            val payload = payloadOf(entry.key)
            val layer = when {
                categoryOf(entry.endpoint) != Category.PAGE -> 0
                isEarlierPage(entry.endpoint, payload) -> 0
                entry.key in pinned -> 2
                else -> 1
            }
            entry.key to layer
        }
    }

    /** 缓存键里的请求体部分（键 = 源|端点|请求体；请求体自身可能含竖线，只按前两个分隔符切）。 */
    private fun payloadOf(key: String): String = key.split('|', limit = 3).getOrNull(2) ?: ""

    /** 可缓存端点的类别：页面（聊天读取）与媒体（图片 / 文件分块 / 文件全文 / markdown 图片）。 */
    enum class Category { PAGE, MEDIA }

    companion object {
        /** 页面类可缓存端点：私聊页、Agent 会话页、群聊页与更早分页（也是消息索引的抽取范围）。 */
        val PAGE_ENDPOINTS = setOf("chat", "agent-chat", "room-chat", "earlier")

        /** 媒体类可缓存端点：图片（预览与原图）、文件分块、文件全文与 markdown 图片。 */
        val MEDIA_ENDPOINTS = setOf("image", "file-download", "file-text", "markdown-image")

        /** 全部可缓存端点（页面 + 媒体）。 */
        val CACHEABLE_ENDPOINTS = PAGE_ENDPOINTS + MEDIA_ENDPOINTS

        /** 会话首页端点（每个会话的最近一页从这里来）；`earlier` 与带游标的翻页请求不算首页。 */
        val LATEST_PAGE_ENDPOINTS = setOf("chat", "agent-chat", "room-chat")
    }
}
