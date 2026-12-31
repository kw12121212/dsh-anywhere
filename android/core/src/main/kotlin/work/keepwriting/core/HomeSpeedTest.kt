package work.keepwriting.core

import java.io.IOException
import java.io.InputStream
import java.net.Socket
import java.net.SocketTimeoutException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

const val SPEED_TEST_PAGE_PATH = "/__gw/login?next=/"
const val SPEED_TEST_K = 12
const val SPEED_TEST_PER_ROUTE_TIMEOUT_MS = 10_000L
const val SPEED_TEST_TOTAL_TIMEOUT_MS = 30_000L
const val SPEED_TEST_COOLDOWN_MS = 30_000L
const val SPEED_TEST_MAX_BODY_BYTES = 64 * 1024

/** 一条路线的测速结果。 */
sealed interface SpeedTestResult {
    val route: RouteKind

    /** [connectMs] 是从拨号到核对完证书，[ttfbMs] 是各次首字节耗时的中位数。 */
    data class Success(
        override val route: RouteKind,
        val connectMs: Long,
        val ttfbMs: Long,
        val requests: Int,
        val bytesPerResponse: Int,
        val bytesPerSec: Long,
    ) : SpeedTestResult

    data class Failed(override val route: RouteKind, val reason: RouteFailure) : SpeedTestResult
}

/** [results] 里成功的在前、按平均速度从快到慢，失败的按路线顺序在后。[cooldownMs] 大于 0 时还不能再测。 */
data class SpeedTestState(
    val phase: Phase = Phase.IDLE,
    val results: List<SpeedTestResult> = emptyList(),
    val fastest: RouteKind? = null,
    val fastestTtfb: RouteKind? = null,
    val cooldownMs: Long = 0,
) {
    enum class Phase { IDLE, RUNNING, DONE, CANCELLED }
}

/** 要测的 dsh 路线；[host] 是家里的规范主机名。 */
class SpeedTestTarget(val host: String, val port: Int, val routes: List<Route>)

/**
 * 连接路线测速（home-route-selection/route-speed-test）：每条路线各建一条独立连接，重复读取网关的固定登录页。
 * 只读：不经过 [HomeConnector]，不碰当前连接、路线偏好与会话；结果只在内存里。口径与桌面端的 speed-test.ts 一致。
 *
 * [target] 在没有绑定或没有登记时返回 null。[registered] 在每次拨号前再查一遍：没有设备证书时 [TlsTrust.home] 会照样握手。
 * [dial] 的第二个参数是建连超时毫秒数。[onChange] 可能在任一线程上，调用时不持锁，不应抛异常。
 * [clock] 是单调时钟，纳秒；[schedule] 返回取消函数。
 */
class HomeSpeedTest(
    private val target: () -> SpeedTestTarget?,
    private val registered: () -> Boolean,
    private val trust: TlsTrust,
    private val dial: (Route, Int) -> Socket,
    private val onChange: () -> Unit = {},
    private val clock: () -> Long = System::nanoTime,
    private val schedule: (delayMs: Long, task: () -> Unit) -> () -> Unit = ::later,
    private val threads: Executor = THREADS,
) {
    private class Run(val target: SpeedTestTarget, val begunAt: Long) {
        /** 正在测的那条路线。 */
        var attempt: Attempt? = null
    }

    private val lock = Any()
    private var run: Run? = null
    private var phase = SpeedTestState.Phase.IDLE
    private var results = emptyList<SpeedTestResult>()
    private var cooldownUntil: Long? = null
    private var stopCooldown: () -> Unit = {}

    fun state(): SpeedTestState = synchronized(lock) {
        val good = results.filterIsInstance<SpeedTestResult.Success>()
        SpeedTestState(phase, results, good.firstOrNull()?.route, good.minWithOrNull(compareBy({ it.ttfbMs }, { it.route }))?.route, cooldownMs())
    }

    private fun cooldownMs() = cooldownUntil?.let { ((it - clock() + NANOS_PER_MS - 1) / NANOS_PER_MS).coerceAtLeast(0) } ?: 0

    /** 开始一轮；正在测、还在冷却、没有绑定或没有设备证书时返回 false，不拨号。 */
    fun start(): Boolean {
        val r = synchronized(lock) {
            if (run != null || cooldownMs() > 0) return false
            val t = target()
            if (t == null || t.routes.isEmpty() || !registered()) return false
            stopCooldown()
            cooldownUntil = null
            phase = SpeedTestState.Phase.RUNNING
            results = emptyList()
            Run(t, clock()).also { run = it }
        }
        onChange()
        threads.execute {
            val measured = measureAll(r)
            if (finish(r, SpeedTestState.Phase.DONE, measured)) onChange()
        }
        return true
    }

    /** 立即断开，已经测到的也不保留；没有在测时什么都不做。 */
    fun cancel() {
        val r = synchronized(lock) { run } ?: return
        if (!finish(r, SpeedTestState.Phase.CANCELLED, emptyList())) return
        r.attempt?.stop(RouteFailure.OTHER)
        onChange()
    }

    /** 绑定变化时回到最初，不通知。 */
    fun reset() {
        val r = synchronized(lock) {
            stopCooldown()
            cooldownUntil = null
            phase = SpeedTestState.Phase.IDLE
            results = emptyList()
            run.also { run = null }
        }
        r?.attempt?.stop(RouteFailure.OTHER)
    }

    /** [r] 已经被取消或清空时返回 false，什么都不改。 */
    private fun finish(r: Run, phase: SpeedTestState.Phase, results: List<SpeedTestResult>): Boolean = synchronized(lock) {
        if (run !== r) return false
        run = null
        this.phase = phase
        this.results = results
        val until = clock() + SPEED_TEST_COOLDOWN_MS * NANOS_PER_MS
        cooldownUntil = until
        // 只靠通知更新的界面要知道什么时候可以再测
        stopCooldown = schedule(SPEED_TEST_COOLDOWN_MS) {
            val ended = synchronized(lock) { (cooldownUntil == until).also { if (it) cooldownUntil = null } }
            if (ended) onChange()
        }
        return true
    }

    /** 逐条测，不让路线之间争抢带宽；整轮时间用完后，剩下的都记超时。 */
    private fun measureAll(r: Run): List<SpeedTestResult> {
        val all = r.target.routes.sortedBy { it.kind }.map { route ->
            val leftMs = SPEED_TEST_TOTAL_TIMEOUT_MS - (clock() - r.begunAt) / NANOS_PER_MS
            if (leftMs > 0) measure(r, route, minOf(leftMs, SPEED_TEST_PER_ROUTE_TIMEOUT_MS)) else SpeedTestResult.Failed(route.kind, RouteFailure.TIMEOUT)
        }
        // 排序是稳定的：速度相同时保持路线顺序
        return all.filterIsInstance<SpeedTestResult.Success>().sortedByDescending { it.bytesPerSec } + all.filterIsInstance<SpeedTestResult.Failed>()
    }

    private fun measure(r: Run, route: Route, limitMs: Long): SpeedTestResult {
        val attempt = Attempt(r.target, route, limitMs)
        synchronized(lock) {
            if (run !== r || !registered()) return SpeedTestResult.Failed(route.kind, RouteFailure.OTHER)
            r.attempt = attempt
        }
        val stopTimer = schedule(limitMs) { attempt.stop(RouteFailure.TIMEOUT) }
        // 另用一个线程：拨号不能中断，到时间了不等它
        threads.execute(attempt)
        return attempt.result.get().also { stopTimer() }
    }

    private inner class Attempt(private val target: SpeedTestTarget, private val route: Route, private val limitMs: Long) : Runnable {
        val result = CompletableFuture<SpeedTestResult>()
        private var raw: Socket? = null
        private var stopped = false

        /** 关闭底层套接字，让正在进行的握手与读取立刻结束；还没拨通的，拨通后自行关闭。 */
        fun stop(reason: RouteFailure) {
            result.complete(SpeedTestResult.Failed(route.kind, reason))
            close()
        }

        private fun close() = synchronized(this) {
            stopped = true
            try { raw?.close() } catch (_: Exception) {}
        }

        override fun run() {
            if (synchronized(this) { stopped }) return
            var secured = false
            val measured = try {
                val begun = clock()
                val s = openProbeSocket(target.host, target.port, trust, limitMs.toInt(), relay = route.kind == RouteKind.RELAY, dial = { dial(route, limitMs.toInt()) }) { dialed ->
                    synchronized(this) { raw = dialed; if (stopped) throw IOException("已放弃") }
                }
                secured = true
                download(s, connectMs = toMs(clock() - begun))
            } catch (e: Exception) {
                val reason = if (secured && e !is SocketTimeoutException) RouteFailure.OTHER else HomeConnector.classify(e)
                SpeedTestResult.Failed(route.kind, reason)
            }
            close()
            result.complete(measured)
        }

        /** 在同一条连接上依次读取固定页，读完一次再发下一次。 */
        private fun download(s: Socket, connectMs: Long): SpeedTestResult {
            val input = s.getInputStream().buffered()
            val host = target.host + if (target.port == 443) "" else ":${target.port}"
            val request = "GET $SPEED_TEST_PAGE_PATH HTTP/1.1\r\nHost: $host\r\nConnection: keep-alive\r\n\r\n".toByteArray(Charsets.ISO_8859_1)
            val ttfbs = mutableListOf<Long>()
            var size = 0
            val begun = clock()
            repeat(SPEED_TEST_K) { i ->
                val sent = clock()
                s.getOutputStream().apply { write(request); flush() }
                val first = input.read()
                ttfbs += clock() - sent
                val bytes = readPage(first, input)
                if (i > 0 && bytes != size) throw IOException("各次读到的长度不同")
                size = bytes
            }
            // 总耗时有下限，避免除以零
            val elapsed = (clock() - begun).coerceAtLeast(NANOS_PER_MS)
            val total = size.toDouble() * SPEED_TEST_K
            // 次数是偶数，中位数取中间两个的平均
            val median = ttfbs.sorted().let { (it[SPEED_TEST_K / 2 - 1] + it[SPEED_TEST_K / 2]) / 2 }
            return SpeedTestResult.Success(route.kind, connectMs, toMs(median), SPEED_TEST_K, size, Math.round(total * NANOS_PER_SECOND / elapsed))
        }
    }

    companion object {
        private const val NANOS_PER_MS = 1_000_000L
        private const val NANOS_PER_SECOND = 1_000_000_000L
        private const val MAX_HEAD_BYTES = 16 * 1024

        /** 网关登录页（tools/dsh-authgw/page.go）里固定的两处，用来确认读到的就是它。 */
        private val PAGE_MARKS = listOf("<form method=\"post\" action=\"/__gw/login\">", "id=\"code\" name=\"code\"")
        private val HTML = Regex("^text/html\\b", RegexOption.IGNORE_CASE)

        private val THREADS: Executor = Executors.newCachedThreadPool { r -> Thread(r, "home-speed-test").apply { isDaemon = true } }
        private val TIMER = ScheduledThreadPoolExecutor(1) { r -> Thread(r, "home-speed-timer").apply { isDaemon = true } }.apply { removeOnCancelPolicy = true }

        private fun later(delayMs: Long, task: () -> Unit): () -> Unit {
            val future = TIMER.schedule(task, delayMs, TimeUnit.MILLISECONDS)
            return { future.cancel(false) }
        }

        private fun toMs(nanos: Long) = Math.round(nanos.toDouble() / NANOS_PER_MS)

        /** 读完一次答复，返回正文字节数；不是完整的固定登录页时抛 [IOException]。[first] 是已经读出的第一个字节。 */
        private fun readPage(first: Int, input: InputStream): Int {
            val head = StringBuilder()
            var b = first
            while (true) {
                if (b < 0) throw IOException("家里提前断开了连接")
                head.append(b.toChar())
                if (head.endsWith("\r\n\r\n")) break
                if (head.length >= MAX_HEAD_BYTES) throw IOException("答复头太长")
                b = input.read()
            }
            val lines = head.trimEnd().split("\r\n")
            val headers = lines.drop(1).associate { it.substringBefore(':').trim().lowercase() to it.substringAfter(':', "").trim() }
            if (!lines[0].startsWith("HTTP/1.1 200 ") || !HTML.containsMatchIn(headers["content-type"].orEmpty())) throw IOException("不是家里的登录页")
            val body = if (headers["transfer-encoding"].equals("chunked", ignoreCase = true)) readChunks(input)
            else readExactly(input, headers["content-length"]?.toIntOrNull() ?: throw IOException("没有给出长度"))
            val page = String(body, Charsets.UTF_8)
            if (PAGE_MARKS.any { it !in page }) throw IOException("不是家里的登录页")
            return body.size
        }

        private fun readChunks(input: InputStream): ByteArray {
            var body = ByteArray(0)
            while (true) {
                val size = readLine(input).substringBefore(';').trim().toIntOrNull(16) ?: throw IOException("分块长度不对")
                if (size == 0) {
                    while (readLine(input).isNotEmpty()) Unit // 尾部字段
                    return body
                }
                body += readExactly(input, size, body.size)
                if (readLine(input).isNotEmpty()) throw IOException("分块没有结束")
            }
        }

        private fun readExactly(input: InputStream, size: Int, already: Int = 0): ByteArray {
            if (size < 0 || size > SPEED_TEST_MAX_BODY_BYTES - already) throw IOException("页面太长")
            val bytes = ByteArray(size)
            var read = 0
            while (read < size) {
                val n = input.read(bytes, read, size - read)
                if (n < 0) throw IOException("家里提前断开了连接")
                read += n
            }
            return bytes
        }

        private fun readLine(input: InputStream): String {
            val line = StringBuilder()
            while (!line.endsWith("\r\n")) {
                val b = input.read()
                if (b < 0) throw IOException("家里提前断开了连接")
                line.append(b.toChar())
                if (line.length > MAX_HEAD_BYTES) throw IOException("行太长")
            }
            return line.dropLast(2).toString()
        }
    }
}
