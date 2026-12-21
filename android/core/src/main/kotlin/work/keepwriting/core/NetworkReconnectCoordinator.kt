package work.keepwriting.core

import kotlin.random.Random

/**
 * Android 断线重连编排器（纯 JVM，零 android.* 依赖，android-network-reconnect）。
 *
 * 职责：
 * - 接收网络状态变化（onAvailable / onLost / onLinkPropertiesChanged）与前后台切换；
 * - 切网或回前台时取消旧退避、刷新网卡快照（仅 tailnet 目标且隧道已配置）并快速探活（2s 超时）；
 * - 区分两类僵死触发：
 *   (a) 立即触发：CONNECTED 但 socksEndpoint == null，或回环代理 ConnectException/EOF；
 *   (b) 两连败触发：刷新网卡后连续 2 次网络层探测超时/不可达（排除远端 TLS 错与 HTTP 响应）；
 * - 满足 10s 冷却时触发单 worker 线程受控重建（rebuildIfStale），未配置/NEEDS_KEY 零触碰；
 * - 退避：1s 起步、指数翻倍、±25% 抖动后硬截断 [750ms, 30_000ms]；后台零探测、零重建。
 *
 * 重连活性（android-reconnect-deadends）：
 * - 网络可用性按活跃网络表判定（onAvailable 加入、onLost 移除），与回调到达次序无关：
 *   旧网络 id 的 onLost 晚到不会把仍有活跃网络的连接标成无网络，也不会把空网卡名刷进隧道；
 * - 前台的定时重试、回前台与手动重试不看缓存的无网络标记，一律实际探活（探测才是可达性的真相）；
 * - [applyNetworkState] 只应用状态、不做 I/O，供外壳在回调线程按序调用，探测另行合并执行。
 */
class NetworkReconnectCoordinator(
    private val tunnel: TunnelController,
    private val probeDialer: ProbeDialer,
    private val clock: Clock = SystemClock,
    private val jitter: Jitter = RandomJitter,
    private val isTailnetTarget: () -> Boolean = { true },
    val fastProbeTimeoutMs: Int = DEFAULT_FAST_PROBE_TIMEOUT_MS,
    val rebuildCooldownMs: Long = DEFAULT_REBUILD_COOLDOWN_MS,
) {
    enum class TunnelPhase { NOT_CONFIGURED, NEEDS_KEY, CONNECTING, CONNECTED, FAILED }

    data class TunnelSnapshot(
        val phase: TunnelPhase,
        val socksEndpoint: String?,
    )

    data class NetworkState(
        val available: Boolean,
        val networkId: String,
        val ifname: String,
        val addresses: String = "",
    )

    sealed class ProbeOutcome {
        data object Success : ProbeOutcome()
        data class HttpResponse(val status: Int) : ProbeOutcome()
        data object TlsError : ProbeOutcome()
        data object LoopbackProxyFailure : ProbeOutcome()
        data object NetworkFailure : ProbeOutcome()
    }

    interface TunnelController {
        fun snapshot(): TunnelSnapshot
        fun refreshNetworkFacts(state: NetworkState)
        /** 单 worker 线程串行 close→new 重建；返回 true 表示重建成功，false 或抛异常表示失败。 */
        fun rebuildIfStale(): Boolean
    }

    fun interface ProbeDialer {
        fun probe(timeoutMs: Int): ProbeOutcome
    }

    fun interface Clock {
        fun nowMs(): Long
    }

    /** 返回 [-1.0, 1.0] 之间的抖动因子，对应 ±25%。 */
    fun interface Jitter {
        fun factor(): Double
    }

    sealed class StepResult {
        data object Connected : StepResult()
        /** 远端已穿透隧道返回 TLS 错或 HTTP 状态，隧道本身健康，不做僵死重建。 */
        data class ReachableWithAppError(val outcome: ProbeOutcome) : StepResult()
        /**
         * 退避重试已排。[consecutiveFailures] 是排它时累计的连续网络层失败次数（与
         * [consecutiveNetworkFailures] 一致）：外壳据此区分「首败，保持重连中并保留内容」与
         * 「连续至少 2 次失败，进入离线查看」（weak-network-chat-resilience）。HTTP 应答、TLS 错
         * 与隧道重建成功后的复探不计入。
         */
        data class RetryScheduled(val delayMs: Long, val rebuilt: Boolean, val consecutiveFailures: Int) : StepResult()
        data object WaitingNetwork : StepResult()
        data object DeferredInBackground : StepResult()
    }

    private object SystemClock : Clock {
        override fun nowMs(): Long = System.currentTimeMillis()
    }

    private object RandomJitter : Jitter {
        override fun factor(): Double = Random.nextDouble(-1.0, 1.0)
    }

    /** 仅保护内存状态读写（微秒级，绝不跨 tunnel.* / probeDialer.probe 持有）。 */
    private val stateLock = Any()
    /** 仅串行化阻塞 I/O 流程（锁序严格 ioLock -> stateLock，杜绝死锁）。 */
    private val ioLock = Any()

    @Volatile
    var inForeground: Boolean = true
        private set
    @Volatile
    var networkAvailable: Boolean = true
        private set
    @Volatile
    var consecutiveNetworkFailures: Int = 0
        private set
    @Volatile
    var attempt: Int = 0
        private set
    @Volatile
    var lastRebuildAtMs: Long? = null
        private set

    private var lastNetwork: NetworkState? = null
    /** 活跃网络表（networkId -> 最近一次可用状态），最近报告可用的网络排在最后；仅在 stateLock 内读写。 */
    private val activeNetworks = LinkedHashMap<String, NetworkState>()
    private var refreshedSinceLastFailure: Boolean = false

    fun computeBackoffMs(attemptIndex: Int = synchronized(stateLock) { attempt }): Long {
        val shift = attemptIndex.coerceIn(0, 10)
        val base = (BACKOFF_BASE_MS shl shift).coerceAtMost(BACKOFF_MAX_MS)
        val f = jitter.factor().coerceIn(-1.0, 1.0)
        val jittered = (base * (1.0 + JITTER_RATIO * f)).toLong()
        return jittered.coerceIn(BACKOFF_MIN_JITTERED_MS, BACKOFF_MAX_MS)
    }

    /** 推进一次退避计数并返回带抖动延迟（仅持 stateLock，微秒返回不阻塞调用线程）。 */
    fun nextBackoffDelayMs(): Long = synchronized(stateLock) {
        val delay = computeBackoffMs(attempt)
        attempt += 1
        delay
    }

    /**
     * 同步更新前台标志（生命周期状态，不是探测结果）：只在 stateLock 内改内存，不做任何 I/O、
     * 不探活、不刷新网卡，主线程可在生命周期回调里直接调用；置 true 时从退避起点重新计数。
     */
    fun setForeground(foreground: Boolean) {
        synchronized(stateLock) {
            inForeground = foreground
            if (foreground) attempt = 0
        }
    }

    fun onBackground() {
        setForeground(false)
    }

    /**
     * 回到前台/亮屏：无论进后台前是 ONLINE 还是 OFFLINE，均重置退避、
     * 刷新网卡快照（若适用）并立即触发一次快速探活。
     */
    /**
     * 回到前台/亮屏：无论进后台前是 ONLINE 还是 OFFLINE，均重置退避、
     * 刷新网卡快照（若适用）并立即触发一次快速探活；不因缓存的无网络标记早退。
     */
    fun onForeground(): StepResult = synchronized(ioLock) {
        setForeground(true)
        val netToRefresh = synchronized(stateLock) { currentNetworkLocked() }
        maybeRefreshFacts(netToRefresh)
        probeAndHandle()
    }

    /**
     * 只应用一次网络状态更新（活跃网络表、lastNetwork、networkAvailable，并把退避与连败计数归零），
     * 不做任何 I/O、不探活；外壳在回调线程按序调用，保证状态事件一个都不丢。
     */
    fun applyNetworkState(state: NetworkState) {
        synchronized(stateLock) { applyNetworkStateLocked(state) }
    }

    /**
     * 网络状态变化：先按活跃网络表更新状态；表为空时刷新空网卡快照并返回 WaitingNetwork，
     * 否则用活跃网络刷新快照并在前台立即探活（后台返回 DeferredInBackground）。
     */
    fun onNetworkChanged(state: NetworkState): StepResult = synchronized(ioLock) {
        val (available, foreground, net) = synchronized(stateLock) {
            applyNetworkStateLocked(state)
            Triple(networkAvailable, inForeground, currentNetworkLocked())
        }
        maybeRefreshFacts(net)
        if (!available) return StepResult.WaitingNetwork
        if (!foreground) return StepResult.DeferredInBackground
        probeAndHandle()
    }

    /**
     * 前台定时重试（含外壳合并后的网络事件探测）：先按活跃网络刷新网卡快照（若适用），再实际探活，
     * 不看缓存的无网络标记；后台返回 DeferredInBackground。
     */
    fun onRetryTick(): StepResult = synchronized(ioLock) {
        val (foreground, net) = synchronized(stateLock) { inForeground to currentNetworkLocked() }
        if (!foreground) return StepResult.DeferredInBackground
        maybeRefreshFacts(net)
        probeAndHandle()
    }

    /** 手动重试（含发送触发的探活）：重置退避、刷新网卡快照（若适用）并立即探活。 */
    fun onManualRetry(): StepResult = synchronized(ioLock) {
        val netToRefresh = synchronized(stateLock) {
            attempt = 0
            currentNetworkLocked()
        }
        maybeRefreshFacts(netToRefresh)
        probeAndHandle()
    }

    /** 调用方须持有 stateLock。 */
    private fun applyNetworkStateLocked(state: NetworkState) {
        if (state.available) {
            // 先移除再放入：最近报告可用的网络排在最后，作为当前网络
            activeNetworks.remove(state.networkId)
            activeNetworks[state.networkId] = state
        } else {
            activeNetworks.remove(state.networkId)
        }
        networkAvailable = activeNetworks.isNotEmpty()
        lastNetwork = activeNetworks.values.lastOrNull() ?: state.copy(available = false, ifname = "")
        attempt = 0
        consecutiveNetworkFailures = 0
    }

    /** 调用方须持有 stateLock。尚未收到任何网络事件时按「当前网络可用、网卡未知」处理。 */
    private fun currentNetworkLocked(): NetworkState =
        lastNetwork ?: NetworkState(available = true, networkId = "current", ifname = "")

    fun reset() {
        synchronized(stateLock) {
            attempt = 0
            consecutiveNetworkFailures = 0
        }
    }

    private fun canManageTunnel(): Boolean {
        if (!isTailnetTarget()) return false
        val phase = tunnel.snapshot().phase
        return phase != TunnelPhase.NOT_CONFIGURED && phase != TunnelPhase.NEEDS_KEY
    }

    private fun maybeRefreshFacts(state: NetworkState) {
        if (!canManageTunnel()) return
        tunnel.refreshNetworkFacts(state)
        synchronized(stateLock) {
            refreshedSinceLastFailure = true
        }
    }

    private fun canRebuildNow(): Boolean {
        if (!canManageTunnel()) return false
        val last = synchronized(stateLock) { lastRebuildAtMs } ?: return true
        return clock.nowMs() - last >= rebuildCooldownMs
    }

    private fun probeAndHandle(): StepResult {
        // 立即触发条件 1：已配置 tailnet 隧道处于 CONNECTED 但 socksEndpoint 为空
        if (canManageTunnel()) {
            val snap = tunnel.snapshot()
            if (snap.phase == TunnelPhase.CONNECTED && snap.socksEndpoint == null) {
                return tryRebuildAndReprobe()
            }
        }

        return when (val outcome = probeDialer.probe(fastProbeTimeoutMs)) {
            is ProbeOutcome.Success -> {
                synchronized(stateLock) {
                    attempt = 0
                    consecutiveNetworkFailures = 0
                }
                StepResult.Connected
            }
            is ProbeOutcome.HttpResponse, is ProbeOutcome.TlsError -> {
                // 远端 HTTP 401/403/5xx 或 TLS 错说明隧道已通，绝不计入僵死也不重建
                synchronized(stateLock) {
                    attempt = 0
                    consecutiveNetworkFailures = 0
                }
                StepResult.ReachableWithAppError(outcome)
            }
            is ProbeOutcome.LoopbackProxyFailure -> {
                // 立即触发条件 2：回环 SOCKS5 代理本身 ConnectException/EOF
                if (canManageTunnel()) {
                    tryRebuildAndReprobe()
                } else {
                    scheduleNextRetry(rebuilt = false)
                }
            }
            is ProbeOutcome.NetworkFailure -> {
                val (failures, needRefresh, netSnapshot) = synchronized(stateLock) {
                    consecutiveNetworkFailures += 1
                    Triple(
                        consecutiveNetworkFailures,
                        !refreshedSinceLastFailure,
                        lastNetwork ?: NetworkState(available = true, networkId = "current", ifname = ""),
                    )
                }
                if (canManageTunnel() && needRefresh) {
                    maybeRefreshFacts(netSnapshot)
                }
                val refreshed = synchronized(stateLock) { refreshedSinceLastFailure }
                if (canManageTunnel() && refreshed && failures >= 2) {
                    tryRebuildAndReprobe()
                } else {
                    scheduleNextRetry(rebuilt = false)
                }
            }
        }
    }

    private fun tryRebuildAndReprobe(): StepResult {
        if (!canRebuildNow()) {
            return scheduleNextRetry(rebuilt = false)
        }
        synchronized(stateLock) {
            lastRebuildAtMs = clock.nowMs()
        }
        val rebuiltOk = runCatching { tunnel.rebuildIfStale() }.getOrDefault(false)
        if (!rebuiltOk) {
            return scheduleNextRetry(rebuilt = true)
        }
        synchronized(stateLock) {
            consecutiveNetworkFailures = 0
        }
        return when (val after = probeDialer.probe(fastProbeTimeoutMs)) {
            is ProbeOutcome.Success -> {
                synchronized(stateLock) { attempt = 0 }
                StepResult.Connected
            }
            is ProbeOutcome.HttpResponse, is ProbeOutcome.TlsError -> {
                synchronized(stateLock) { attempt = 0 }
                StepResult.ReachableWithAppError(after)
            }
            else -> scheduleNextRetry(rebuilt = true)
        }
    }

    private fun scheduleNextRetry(rebuilt: Boolean): StepResult {
        val (delay, failures) = synchronized(stateLock) {
            val d = computeBackoffMs(attempt)
            attempt += 1
            d to consecutiveNetworkFailures
        }
        return StepResult.RetryScheduled(delayMs = delay, rebuilt = rebuilt, consecutiveFailures = failures)
    }

    companion object {
        const val DEFAULT_FAST_PROBE_TIMEOUT_MS = 2_000
        const val DEFAULT_REBUILD_COOLDOWN_MS = 10_000L
        const val BACKOFF_BASE_MS = 1_000L
        const val BACKOFF_MAX_MS = 30_000L
        const val BACKOFF_MIN_JITTERED_MS = 750L
        const val JITTER_RATIO = 0.25
    }
}
