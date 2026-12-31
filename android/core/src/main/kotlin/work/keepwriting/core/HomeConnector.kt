package work.keepwriting.core

import java.io.IOException
import java.io.InterruptedIOException
import java.net.ConnectException
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.security.cert.CertPathBuilderException
import java.security.cert.CertPathValidatorException
import java.security.cert.CertificateException
import java.util.concurrent.Executor
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLException
import javax.net.ssl.SSLPeerUnverifiedException

enum class RouteKind { LAN, RELAY, TAILSCALE }

/** 用户选的路线偏好（manual-route-choice）。[kind] 为 null 表示自动选路，否则只走这一条。 */
enum class RoutePreference(val kind: RouteKind?) { AUTO(null), LAN(RouteKind.LAN), RELAY(RouteKind.RELAY), TAILSCALE(RouteKind.TAILSCALE) }

data class Route(val kind: RouteKind, val host: String, val port: Int)

/** 一个目标可走的路线（按优先顺序）。[systemTrustOnTailscale] 只对发现、更新、诊断为真。 */
class HomeTarget(val routes: List<Route>, val systemTrustOnTailscale: Boolean)

/** 错开时间。[staggerMs] 是相邻两条路线的启动间隔，[stickyGraceMs] 是已选路线独占的时间。 */
class RouteTimings(
    val staggerMs: List<Long> = listOf(800, 1_200),
    val stickyGraceMs: Long = 3_000,
    val deadlineMs: Long = 12_000,
)

/** [UNAVAILABLE] 表示用户固定的路线在这个目标上没有地址，没有拨号。 */
enum class RouteFailure { TIMEOUT, REFUSED, DNS, UNTRUSTED, OTHER, UNAVAILABLE }

/** 没有一条路线可用。[untrusted] 非空表示这条公网路线或用户固定的路线上有人冒充家里。信息里不含任何地址。 */
class RouteException(val failures: Map<RouteKind, RouteFailure>, val untrusted: RouteKind? = null) :
    IOException(if (untrusted != null) "路线 $untrusted 的证书不受信任" else "没有可用路线 $failures")

/**
 * [route] 是当前的路线；切换途中仍保留原来那条，直到选出新的。固定路线失败时是用户选的那条。
 * [failures] 是最近一次没连上时各条路线的原因，只在 OFFLINE 与 UNTRUSTED 时有。
 */
data class RouteStatus(
    val phase: Phase,
    val route: RouteKind? = null,
    val preference: RoutePreference = RoutePreference.AUTO,
    val failures: Map<RouteKind, RouteFailure> = emptyMap(),
) {
    enum class Phase { IDLE, SWITCHING, CONNECTED, OFFLINE, UNTRUSTED }
}

/**
 * 在三条路线间选路（home-route-selection）：错开启动，先完成 TLS 身份核对的胜出，之后一直用它，
 * 直到它失败或收到 [networkChanged]。用户用 [setPreference] 固定了路线时只走那一条，失败也不换路（manual-route-choice）。
 * 拿到连接之后的事（包括 401、403）与选路无关。
 *
 * [target] 决定某个主机:端口能走哪些路线，返回 null 表示不归这里管。[dialDirect] 用于局域网与公网中转，
 * [dialTailnet] 用于 Tailscale；第三个参数是建连超时毫秒数。[onStatus] 按状态变化的先后逐个调用，
 * 调用时不持锁，可能在任一连接线程上，不应抛异常。
 *
 * [onRouteFailure] 收到每条路线的失败（只含计入 [RouteException.failures] 的，被取消或落败的不算），供诊断用，
 * 内容已脱敏。在发起连接的线程上调用，必须立即返回；它抛异常不影响选路。
 */
class HomeConnector(
    private val target: (host: String, port: Int) -> HomeTarget?,
    private val trust: TlsTrust,
    private val dialDirect: (String, Int, Int) -> Socket,
    private val dialTailnet: (String, Int, Int) -> Socket,
    private val timings: RouteTimings = RouteTimings(),
    private val threads: Executor = THREADS,
    private val onRouteFailure: (host: String, port: Int, RouteFailureInfo) -> Unit = { _, _, _ -> },
    private val onStatus: (host: String, port: Int, RouteStatus) -> Unit = { _, _, _ -> },
) : Connector {
    private val lock = Any()
    private var generation = 0
    private var preference = RoutePreference.AUTO

    /** 之后的连接先单独使用的路线，见 [RouteTimings.stickyGraceMs]。 */
    private val remembered = mutableMapOf<Pair<String, Int>, RouteKind>()
    private val statuses = mutableMapOf<Pair<String, Int>, RouteStatus>()
    private val notices = ArrayDeque<Pair<Pair<String, Int>, RouteStatus>>()
    private var notifying = false

    fun status(host: String, port: Int): RouteStatus =
        synchronized(lock) { statuses[host.lowercase() to port] ?: RouteStatus(RouteStatus.Phase.IDLE, preference = preference) }

    /** 网络变化或回到前台时调用：忘掉已选路线，下一次连接重新从局域网比起；用户固定的路线不变。 */
    fun networkChanged() {
        synchronized(lock) {
            restart()
            statuses.keys.toList().forEach { record(it, RouteStatus(RouteStatus.Phase.SWITCHING, preference = preference)) }
        }
        notifyInOrder()
    }

    /**
     * 换路线偏好，对下一次连接生效；之前开始的连接不得改写之后的选择。已经建立的连接不断开，
     * 所以已连上时仍显示它走的路线。
     */
    fun setPreference(preference: RoutePreference) {
        synchronized(lock) {
            if (this.preference == preference) return
            this.preference = preference
            restart()
            statuses.toMap().forEach { (key, old) ->
                val connected = old.phase == RouteStatus.Phase.CONNECTED
                record(key, if (connected) old.copy(preference = preference) else RouteStatus(RouteStatus.Phase.SWITCHING, preference = preference))
            }
        }
        notifyInOrder()
    }

    /** 持锁调用：在途的选路作废，之后重新选。 */
    private fun restart() {
        generation++
        remembered.clear()
    }

    /** 持锁调用：状态与待通知的顺序一起定下来。 */
    private fun record(key: Pair<String, Int>, status: RouteStatus) {
        statuses[key] = status
        notices += key to status
    }

    /** 同一时刻只有一个线程在通知，其他线程把自己的变化留给它，不等待。 */
    private fun notifyInOrder() {
        while (true) {
            val (key, status) = synchronized(lock) {
                if (notifying || notices.isEmpty()) return
                notifying = true
                notices.removeFirst()
            }
            try {
                onStatus(key.first, key.second, status)
            } finally {
                synchronized(lock) { notifying = false }
            }
        }
    }

    /** 通知之前开始的连接（[startedIn] 较旧）不得改写通知之后的选择。 */
    private fun update(key: Pair<String, Int>, startedIn: Int, status: RouteStatus) {
        synchronized(lock) {
            if (generation != startedIn) return
            when (status.phase) {
                RouteStatus.Phase.CONNECTED -> remembered[key] = status.route!!
                RouteStatus.Phase.OFFLINE, RouteStatus.Phase.UNTRUSTED -> remembered.remove(key)
                else -> Unit
            }
            if (statuses[key] == status) return
            record(key, status)
        }
        notifyInOrder()
    }

    override fun open(host: String, port: Int, secure: Boolean, readTimeoutMs: Int): Socket {
        val key = host.lowercase() to port
        val t = if (secure) target(key.first, port) else null
        if (t == null || t.routes.isEmpty()) throw RouteException(emptyMap())
        val (startedIn, sticky, preference) = synchronized(lock) { Triple(generation, remembered[key], preference) }
        val fixed = preference.kind
        val routes = if (fixed == null) t.routes else t.routes.filter { it.kind == fixed }
        if (fixed != null && routes.isEmpty()) {
            val failures = mapOf(fixed to RouteFailure.UNAVAILABLE)
            update(key, startedIn, RouteStatus(RouteStatus.Phase.OFFLINE, fixed, preference, failures))
            reportFailure(key.first, port) { RouteFailureInfo(fixed, preference, RouteFailure.UNAVAILABLE, RouteFailureStage.UNAVAILABLE, emptyList(), "", 0) }
            throw RouteException(failures)
        }
        val chosen = routes.firstOrNull { it.kind == sticky }
        val order = listOfNotNull(chosen) + routes.filter { it != chosen }
        val gaps = if (chosen != null) listOf(timings.stickyGraceMs) + timings.staggerMs else timings.staggerMs
        if (chosen == null) update(key, startedIn, RouteStatus(RouteStatus.Phase.SWITCHING, preference = preference))
        try {
            val (route, socket) = Race(key.first, port, t.systemTrustOnTailscale, preference).run(order, gaps) {
                update(key, startedIn, RouteStatus(RouteStatus.Phase.SWITCHING, chosen?.kind, preference))
            }
            socket.soTimeout = readTimeoutMs
            update(key, startedIn, RouteStatus(RouteStatus.Phase.CONNECTED, route.kind, preference))
            return socket
        } catch (e: RouteException) {
            update(key, startedIn, RouteStatus(if (e.untrusted != null) RouteStatus.Phase.UNTRUSTED else RouteStatus.Phase.OFFLINE, fixed, preference, e.failures))
            throw e
        }
    }

    private fun reportFailure(host: String, port: Int, info: () -> RouteFailureInfo) {
        try { onRouteFailure(host, port, info()) } catch (_: Exception) {}
    }

    /** 一次选路。除 [Attempt.run] 外都在调用方线程执行。 */
    private inner class Race(private val host: String, private val port: Int, private val systemTrustOnTailscale: Boolean, private val preference: RoutePreference) {
        private val fixed = preference.kind != null
        private val results = LinkedBlockingQueue<Attempt>()
        private val startedAt = System.nanoTime()

        inner class Attempt(val route: Route) : Runnable {
            private var raw: Socket? = null
            private var cancelled = false
            var socket: Socket? = null
            var error: Exception? = null
            private val begunAt = System.nanoTime()

            /** 拨通的时刻，null 表示还在拨号。整轮超时时由调用方线程读取，只读一次，阶段与耗时才一致。 */
            @Volatile private var dialedAt: Long? = null
            private var endedAt = 0L

            override fun run() {
                if (synchronized(this) { cancelled }) return
                try {
                    val tailscale = route.kind == RouteKind.TAILSCALE
                    val s = (if (tailscale) dialTailnet else dialDirect)(route.host, route.port, remainingMs().toInt())
                    dialedAt = System.nanoTime()
                    synchronized(this) { raw = s; if (cancelled) throw IOException("已放弃") }
                    s.soTimeout = remainingMs().toInt()
                    s.tcpNoDelay = true
                    val tls = if (route.kind == RouteKind.RELAY) layerRelayTls(s, host, port, trust)
                    else layerTls(s, host, port, if (tailscale && systemTrustOnTailscale) trust.system else trust.home)
                    synchronized(this) { if (cancelled) throw IOException("已放弃") else socket = tls }
                } catch (e: Exception) {
                    error = e
                    endedAt = System.nanoTime()
                    synchronized(this) { try { raw?.close() } catch (_: Exception) {} }
                }
                results.put(this)
            }

            /** 这次失败的诊断内容；[error] 为 null 表示整轮超时时它还没有结果。 */
            fun describe(failure: RouteFailure, error: Exception?): RouteFailureInfo {
                val end = if (error != null) endedAt else System.nanoTime()
                val dialed = dialedAt
                val phase = if (dialed == null) RoutePhase.DIAL else RoutePhase.TLS
                val causes = error?.let(RouteFailureText::causes).orEmpty()
                val stage = RouteFailureText.stage(failure, causes, phase)
                fun ms(from: Long, to: Long) = ((to - from) / 1_000_000).coerceAtLeast(0)
                return RouteFailureInfo(
                    route.kind, preference, failure, stage, causes.map(RouteFailureText::typeName),
                    if (stage == RouteFailureStage.TIMEOUT) "timeout: ${phase.name.lowercase()}"
                    else RouteFailureText.sanitizeMessage(RouteFailureText.rawMessage(causes), host, route.host),
                    ms(begunAt, end), ms(begunAt, dialed ?: end), if (dialed == null) 0 else ms(dialed, end),
                )
            }

            /** 关闭底层套接字，让正在进行的握手立刻结束；还没拨通的，拨通后自行关闭。 */
            fun cancel() = synchronized(this) {
                cancelled = true
                try { raw?.close() } catch (_: Exception) {}
            }
        }

        private fun elapsedMs() = (System.nanoTime() - startedAt) / 1_000_000
        private fun remainingMs() = (timings.deadlineMs - elapsedMs()).coerceAtLeast(1)

        /** [onSecond]：第一条没能及时连上，开始试第二条。 */
        fun run(order: List<Route>, gaps: List<Long>, onSecond: () -> Unit): Pair<Route, Socket> {
            val running = mutableListOf<Attempt>()
            val failures = mutableMapOf<RouteKind, RouteFailure>()
            var untrusted: RouteKind? = null
            var next = 0
            var nextAt = 0L
            try {
                while (true) {
                    while (untrusted == null && next < order.size && (elapsedMs() >= nextAt || running.isEmpty())) {
                        running += Attempt(order[next]).also(threads::execute)
                        nextAt = elapsedMs() + (gaps.getOrNull(next) ?: 0)
                        if (++next == 2) onSecond()
                    }
                    if (running.isEmpty()) throw RouteException(failures, untrusted)
                    val pending = untrusted == null && next < order.size
                    val wait = if (pending) minOf(nextAt - elapsedMs(), remainingMs()) else remainingMs()
                    val done = results.poll(wait.coerceAtLeast(1), TimeUnit.MILLISECONDS)
                    if (done == null) {
                        if (elapsedMs() < timings.deadlineMs) continue
                        running.forEach { failures[it.route.kind] = RouteFailure.TIMEOUT }
                        running.forEach { a -> reportFailure(host, port) { a.describe(RouteFailure.TIMEOUT, null) } }
                        throw RouteException(failures, untrusted)
                    }
                    if (!running.remove(done)) continue // 已经放弃的路线
                    done.socket?.let { return done.route to it }
                    val failure = classify(done.error!!)
                    failures[done.route.kind] = failure
                    reportFailure(host, port) { done.describe(failure, done.error) }
                    nextAt = 0 // 提前失败：立即启动下一条
                    // 自动选路时，局域网上证书不对是「不在家」；公网路线或用户固定的路线上则是有人冒充，只再等已经开始的局域网尝试。
                    if (failure == RouteFailure.UNTRUSTED && (fixed || done.route.kind != RouteKind.LAN)) {
                        untrusted = done.route.kind
                        running.removeAll { a -> (a.route.kind != RouteKind.LAN).also { if (it) a.cancel() } }
                    }
                }
            } catch (e: InterruptedException) {
                Thread.currentThread().interrupt()
                throw InterruptedIOException("选路被中断")
            } finally {
                running.forEach { it.cancel() }
            }
        }
    }

    companion object {
        private val THREADS: ExecutorService = Executors.newCachedThreadPool { r -> Thread(r, "home-route").apply { isDaemon = true } }

        internal fun classify(e: Throwable): RouteFailure {
            val chain = RouteFailureText.causes(e)
            return when {
                chain.any { it is CertificateException || it is CertPathValidatorException || it is CertPathBuilderException || it is SSLPeerUnverifiedException } -> RouteFailure.UNTRUSTED
                chain.any { it is SocketTimeoutException } -> RouteFailure.TIMEOUT
                chain.any { it is SSLException } -> RouteFailure.OTHER
                chain.any { it is UnknownHostException } -> RouteFailure.DNS
                chain.any { it is ConnectException } -> RouteFailure.REFUSED
                else -> RouteFailure.OTHER
            }
        }
    }
}
