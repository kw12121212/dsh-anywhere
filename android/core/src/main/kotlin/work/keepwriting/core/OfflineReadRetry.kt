package work.keepwriting.core

/**
 * 弱网下幂等只读请求的小退避重试（weak-network-chat-resilience）。纯策略、零 I/O：是否重试、
 * 重试前等多久、额外重试的总预算何时用完；等待与真正发请求由 :app 的读取线程执行。
 *
 *  - 只重试可缓存的只读端点（[OfflineCache.CACHEABLE_ENDPOINTS]）与团队列表 `state`：这些应答
 *    本来就会进离线缓存，重试成功还能顺手刷新缓存。写请求（send 等）不在清单里，永不自动重试。
 *  - 只对网络层失败（没有 HTTP 状态：主机不可达、超时、安全连接失败）与 408 / 429 / 5xx 重试；
 *    其余 4xx、401 / 403 与 Bot 业务错误重试也不会变好，直接交回既有路径。
 *  - 慢端点（slow=true / 长读超时）单次就可能读到几十秒，再重试只会把等待放大，不自动重试。
 *
 * 端点清单直接取 [OfflineCache.CACHEABLE_ENDPOINTS] 加 `state`，不在这里重复维护一份。
 */
object OfflineReadRetry {
    /** 首次尝试之外最多再试的次数。 */
    const val MAX_RETRIES = 2

    /** 额外重试的总预算（毫秒）：退避等待加上各次重试尝试的耗时，累计到这个数就不再重试。 */
    const val RETRY_BUDGET_MS = 15_000L

    /** 会自动重试的端点：全部可缓存只读端点，再加团队列表（state 单独整份保存，不在应答缓存里）。 */
    val READ_RETRY_ENDPOINTS: Set<String> = OfflineCache.CACHEABLE_ENDPOINTS + "state"

    /**
     * 这次失败之后要不要自动重试。[status] 为 null 表示网络层失败；[botError] 为 true 表示 Bot 业务错误；
     * [slow] 为 true 表示慢端点。
     */
    fun shouldRetry(endpoint: String, status: Int?, botError: Boolean, slow: Boolean = false): Boolean {
        if (endpoint !in READ_RETRY_ENDPOINTS || slow || botError) return false
        return status == null || status == 408 || status == 429 || status in 500..599
    }

    /** 第 [attempt] 次重试（从 1 起）之前等待的毫秒：第 1 次 300ms、第 2 次 1000ms；超出次数上限的按最后一次算。 */
    fun delayMs(attempt: Int): Long = when (attempt.coerceIn(1, MAX_RETRIES)) {
        1 -> 300L
        else -> 1_000L
    }

    /** 首次失败之后累计已用掉 [elapsedMs]：达到或超过 [RETRY_BUDGET_MS] 就不再重试。 */
    fun budgetExceeded(elapsedMs: Long): Boolean = elapsedMs >= RETRY_BUDGET_MS
}
