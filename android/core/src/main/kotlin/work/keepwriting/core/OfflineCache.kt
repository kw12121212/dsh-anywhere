package work.keepwriting.core

/**
 * 离线查看的纯策略（offline-viewing）：哪些读取可以缓存、缓存键怎么组成、什么时候回退到
 * 缓存、超限时淘汰谁。存储、线程与 SQLite 都不在 core——[Store] 由 :app 实现，JUnit 用内存实现。
 *
 *  - 可缓存的只有聊天读取（chat / agent-chat / room-chat / earlier）；团队列表（state 应答）
 *    单独整份保存；send 等写操作的应答一律不进缓存。
 *  - 回退只在网络失败时发生：拿不到 HTTP 状态（主机不可达、超时、安全连接失败）才用缓存；
 *    BotError、会话失效（401）与 Host 未受信任（403）照常交给调用方。
 *  - 缓存按 harness 源（scheme://host:port，不含 token）隔离；读应答有条数与字节上限，
 *    超出后从最旧的淘汰，刚写入的那条总是保留。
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

        /** 删除 [keep] 以外所有源的缓存（读应答与团队列表）。 */
        fun purgeOtherOrigins(keep: String)
    }

    data class Entry(val key: String, val timeMs: Long, val bytes: Int)

    /**
     * 读应答上限：条数与总字节数。一页聊天应答常见几十 KB，400 条 / 8 MB 足够放下常用规模；
     * 超出后淘汰最旧的，离线内容本来就是「上次看到的」，损失最小。
     */
    data class Limits(val maxEntries: Int = 400, val maxBytes: Long = 8L * 1024 * 1024) {
        init {
            require(maxEntries >= 1) { "maxEntries must be at least 1" }
            require(maxBytes >= 1) { "maxBytes must be at least 1" }
        }
    }

    /** harness 源：scheme://host:port，不含路径、查询与 token；无法解析返回 null（不缓存）。 */
    fun originOf(cleanUrl: String?): String? = ReadState.hostKey(cleanUrl)

    /** 缓存键：源|端点|请求体（请求体原样参与，同一次读取得到同一个键）。 */
    fun cacheKey(origin: String, endpoint: String, payloadJson: String): String =
        "$origin|$endpoint|$payloadJson"

    fun isCacheable(endpoint: String): Boolean = endpoint in CACHEABLE_ENDPOINTS

    /** 是否网络失败：没有 HTTP 状态的失败（传输层异常），区别于有状态码的失败与业务错误。 */
    fun isNetworkFailure(result: DsbotApi.Result): Boolean =
        result is DsbotApi.Result.Failure && result.status == null && result.reason == DsbotApi.Reason.NETWORK

    /**
     * 读取成功（200 且合法信封）时把应答原文写入缓存并做上限淘汰。不可缓存的端点、失败的结果
     * 与解析不了的信封都不写。
     */
    fun recordResponse(origin: String?, endpoint: String, payloadJson: String, result: DsbotApi.Result, rawBody: String?) {
        if (origin == null || rawBody == null || result !is DsbotApi.Result.Ok || !isCacheable(endpoint)) return
        runCatching {
            val key = cacheKey(origin, endpoint, payloadJson)
            store.putResponse(key, origin, endpoint, rawBody, nowMs())
            evictOverLimit(origin, key)
        }
    }

    /**
     * 网络失败时回退：该读取可缓存、结果是没有 HTTP 状态的失败、且库里有同一键的应答时，用缓存
     * 应答解析出的成功结果代替；其余一律返回原结果。缓存的应答坏了（解析不出成功信封）也返回原结果。
     */
    fun fallback(origin: String?, endpoint: String, payloadJson: String, result: DsbotApi.Result): DsbotApi.Result {
        if (origin == null || !isCacheable(endpoint) || !isNetworkFailure(result)) return result
        val cached = runCatching { store.getResponse(cacheKey(origin, endpoint, payloadJson)) }.getOrNull() ?: return result
        return DsbotApi.parseResponse(200, cached) as? DsbotApi.Result.Ok ?: result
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
     * 上限淘汰：条数或总字节数超出 [Limits] 时从最旧的删起；刚写入的 [justWritten] 总是保留
     * （即使它自己就超过上限，最新读到的内容也比留空有用）。
     */
    private fun evictOverLimit(origin: String, justWritten: String) {
        val entries = store.entries(origin)
        if (entries.size <= 1) return
        var count = entries.size
        var bytes = entries.sumOf { it.bytes.toLong() }
        if (count <= limits.maxEntries && bytes <= limits.maxBytes) return
        val doomed = mutableListOf<String>()
        for (entry in entries) {
            if (count <= limits.maxEntries && bytes <= limits.maxBytes) break
            if (entry.key == justWritten) break
            doomed += entry.key
            count -= 1
            bytes -= entry.bytes
        }
        if (doomed.isNotEmpty()) store.deleteResponses(doomed)
    }

    companion object {
        /** 可缓存的读取端点：私聊页、Agent 会话页、群聊页与更早分页。 */
        val CACHEABLE_ENDPOINTS = setOf("chat", "agent-chat", "room-chat", "earlier")
    }
}
