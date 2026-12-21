package work.keepwriting.core

/**
 * 离线判定的两连败闸（weak-network-chat-resilience）。慢速移动网络与行车切换下，单次探活超时或瞬时读失败
 * 不该把界面切到离线查看：三条离线入口——启动/重连探测的重试步、探活与建会话、feed 断流后的不可达确认——
 * 共用同一个闸，第一次网络层失败只记一笔（外壳保持「重连中」并保留已显示内容），连续第 [threshold] 次才确认离线。
 *
 *  - 只记网络层失败；HTTP 应答、TLS 错与业务错误不入闸（它们说明链路是通的）。
 *  - 成功信号（探测成功、回到在线、手动重试）归零；退到后台再回来、网络切换本身不清零——
 *    失败是否「连续」只取决于中间有没有成功过。
 *
 * 纯逻辑、无 I/O；方法同步，可从任意线程调用（外壳的三条入口都在状态 executor 上）。
 */
class OfflineFailureGate(private val threshold: Int = DEFAULT_THRESHOLD) {
    init {
        require(threshold >= 2) { "threshold must be at least 2: a single network failure must not confirm offline" }
    }

    /** 当前连续网络层失败次数。 */
    @get:Synchronized
    var consecutiveFailures: Int = 0
        private set

    /** 记一次网络层失败；返回是否已确认离线（累计达到 [threshold] 起）。 */
    @Synchronized
    fun onNetworkFailure(): Boolean {
        consecutiveFailures += 1
        return consecutiveFailures >= threshold
    }

    /** 成功信号：连续失败计数归零。 */
    @Synchronized
    fun reset() {
        consecutiveFailures = 0
    }

    companion object {
        const val DEFAULT_THRESHOLD = 2
    }
}
