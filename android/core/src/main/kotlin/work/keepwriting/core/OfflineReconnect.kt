package work.keepwriting.core

/**
 * 不可达后自动重连的节奏（offline-auto-reconnect）。harness 不可达时连接状态机
 * （[DsbotConnection.onUnreachable]）停在 OFFLINE 且不再自己重试；本类只回答「什么时候再试一次」。
 *
 *  - 退避沿用 [FeedSync.defaultBackoffMs]：1 秒起步、逐次翻倍、封顶 60 秒；恢复在线、会话失效、
 *    Host 被拒或换了地址即归零（[reset]）。
 *  - 只有前台才重连：后台不发请求，回到前台立即试一次并从退避起点重新计数。
 *  - 手动重试（重试按钮、下拉刷新）同样从起点重新计数。
 *
 * 纯逻辑、不持有定时器：App 按 [onUnreachable] 返回的延迟自行排定，到点后是否还需要连接由 App 的代际判断
 * （退到后台、恢复在线后排定的定时要作废）。只在连接线程上调用，不跨线程读。
 */
class OfflineReconnect(
    private val backoff: (Int) -> Long = FeedSync::defaultBackoffMs,
) {
    /** 是否处在不可达周期内：首次判定不可达起，到恢复在线或被会话失效 / Host 被拒打断。 */
    var active: Boolean = false
        private set

    private var attempt = 0
    private var inForeground = true

    /**
     * 判定不可达（首次或重试又失败）：进入或保持周期，返回下一次自动重连的延迟；
     * 后台返回 null（不发请求，回前台再连）。
     */
    fun onUnreachable(foreground: Boolean = inForeground): Long? {
        active = true
        inForeground = foreground
        val delay = backoff(attempt)
        attempt += 1
        return if (inForeground) delay else null
    }

    /** 退到后台：未到点的定时由调用方撤销；周期与退避计数不变。 */
    fun onBackground() {
        inForeground = false
    }

    /** 回到前台：仍在不可达周期内则应立即连一次，并从退避起点重新计数。 */
    fun onForeground(): Boolean {
        inForeground = true
        if (!active) return false
        attempt = 0
        return true
    }

    /** 手动重试：连接由调用方发起，之后的自动重连从 1 秒重新起步。 */
    fun onManualRetry() {
        attempt = 0
    }

    /** 恢复在线、会话失效、Host 被拒或换了地址：结束周期并归零。 */
    fun reset() {
        active = false
        attempt = 0
    }
}
