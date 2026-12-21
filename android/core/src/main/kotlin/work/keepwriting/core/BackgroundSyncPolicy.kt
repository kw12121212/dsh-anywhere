package work.keepwriting.core

/**
 * 后台同步的可判定规则（background-sync）：Worker 返回值分类、何时跳过、何时算同步完成。
 * 纯逻辑，不依赖 android.*；线程、连接与超时收尾都在 :app 的外壳。
 */
object BackgroundSyncPolicy {
    /** 同一次后台同步最多尝试的次数（首次 + 重试）；超过后网络类失败也按成功收尾，等下一个周期或下一次触发。 */
    const val MAX_ATTEMPTS = 3

    /** 一次后台同步的结果。 */
    enum class SyncResult {
        /** 同步完成，或本轮无需同步（前台活跃、地址未配置、隧道未配置等）。 */
        OK,
        /** 被取消：用户回到前台，由前台流程接管。 */
        CANCELLED,
        /** 会话失效（401）。 */
        AUTH_REQUIRED,
        /** Host 未受信任或被拒绝（403）。 */
        FORBIDDEN,
        /** 网络不可达、隧道拉起失败或同步中途断线。 */
        UNREACHABLE,
        /** 超过时限仍未静止。 */
        TIMEOUT,
    }

    /** Worker 的返回值：成功收尾，或让 WorkManager 按退避重试。 */
    enum class SyncOutcome { SUCCESS, RETRY }

    /**
     * 把同步结果换成 Worker 的返回值：完成、取消、会话失效与被拒绝都不重试；只有网络类失败（不可达、超时）在尝试次数
     * [attempt] 还没到 [maxAttempts] 时重试，否则也按成功收尾（等下一个周期或下一次触发）。
     */
    fun workerOutcome(result: SyncResult, attempt: Int, maxAttempts: Int = MAX_ATTEMPTS): SyncOutcome =
        when (result) {
            SyncResult.OK, SyncResult.CANCELLED, SyncResult.AUTH_REQUIRED, SyncResult.FORBIDDEN -> SyncOutcome.SUCCESS
            SyncResult.UNREACHABLE, SyncResult.TIMEOUT ->
                if (attempt < maxAttempts) SyncOutcome.RETRY else SyncOutcome.SUCCESS
        }

    /** 前台活跃（由前台连接负责同步）或地址未配置时，后台任务直接跳过。 */
    fun shouldSkip(foregroundActive: Boolean, configReady: Boolean): Boolean = foregroundActive || !configReady

    /**
     * 一次同步的完成判据：团队 state 已应用、预取队列空闲（无待执行且不在途）、不在补发（[flushing] 为真表示补发循环在跑，
     * 调用方传原值）且没有发送中的队列行。四个条件都满足才算完成。
     */
    fun quiescent(stateApplied: Boolean, prefetchIdle: Boolean, flushing: Boolean, sendingRows: Int): Boolean =
        stateApplied && prefetchIdle && !flushing && sendingRows == 0
}
