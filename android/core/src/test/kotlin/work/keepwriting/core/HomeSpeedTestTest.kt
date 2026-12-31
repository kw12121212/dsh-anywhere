package work.keepwriting.core

import java.io.IOException
import java.net.ConnectException
import java.net.InetAddress
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.nio.file.Files
import java.security.KeyStore
import java.security.cert.X509Certificate
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import javax.net.ssl.SSLServerSocket
import javax.net.ssl.SSLSocket
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import work.keepwriting.core.RouteKind.LAN
import work.keepwriting.core.RouteKind.RELAY
import work.keepwriting.core.RouteKind.TAILSCALE

/** 连接路线测速：真实 TLS，时钟与定时器由测试推进。与桌面端的 speed-test.test.ts 对应。 */
// [req:home-route-selection#route-speed-test]
class HomeSpeedTestTest {
    /** 一条路线那头的网关：同一条连接上可以连续请求登录页。 */
    private inner class Gateway(leaf: KeyStore = TestPki.homeLeaf) {
        val requests = CopyOnWriteArrayList<String>()
        val devices = CopyOnWriteArrayList<String>()
        val connections = AtomicInteger()
        val open = AtomicInteger()

        /** 第 n 次请求的答复；null 表示不答复。 */
        @Volatile var reply: (n: Int) -> String? = { page() }
        private val server = (TestPki.serverContext(leaf).serverSocketFactory.createServerSocket(0, 50, InetAddress.getByName("127.0.0.1")) as SSLServerSocket)
            .apply { wantClientAuth = true }

        init {
            gateways += this
            daemon { while (true) (server.accept() as SSLSocket).let { c -> daemon { serve(c) } } }
        }

        private fun serve(c: SSLSocket) {
            connections.incrementAndGet()
            open.incrementAndGet()
            try {
                c.startHandshake()
                devices += runCatching { (c.session.peerCertificates[0] as X509Certificate).subjectX500Principal.name }.getOrDefault("")
                val input = c.inputStream
                while (true) {
                    val head = StringBuilder()
                    while (!head.endsWith("\r\n\r\n")) input.read().let { if (it < 0) return else head.append(it.toChar()) }
                    requests += head.toString()
                    val answer = reply(requests.size) ?: continue
                    if (answer.isEmpty()) return
                    c.outputStream.apply { write(answer.toByteArray()); flush() }
                }
            } finally {
                runCatching { c.close() }
                open.decrementAndGet()
            }
        }

        /** 让第 n 次答复用去 times[n-1] 毫秒。 */
        fun takes(times: List<Long>, size: Int = 900) = also { reply = { n -> now.addAndGet(times[n - 1] * MS); page(size) } }
        fun dial() = Socket("127.0.0.1", server.localPort)
        fun close() = server.close()
    }

    private class Timer(val at: Long, val task: () -> Unit)

    private val gateways = CopyOnWriteArrayList<Gateway>()
    private val now = AtomicLong(-7_000_000_250) // nanoTime 可以是负数
    private val timers = CopyOnWriteArrayList<Timer>()
    private val dials = CopyOnWriteArrayList<RouteKind>()
    private val states = CopyOnWriteArrayList<SpeedTestState>()
    @Volatile private var registered = true

    @AfterTest
    fun tearDown() = gateways.forEach { it.close() }

    private fun daemon(run: () -> Unit) { Thread { runCatching(run) }.apply { isDaemon = true; start() } }

    private fun advance(ms: Long) {
        now.addAndGet(ms * MS)
        for (t in timers) if (t.at <= now.get() && timers.remove(t)) t.task()
    }

    /** 只有给出拨号方式的路线才算配置了。 */
    private fun tester(vararg by: Pair<RouteKind, () -> Socket>): HomeSpeedTest {
        lateinit var t: HomeSpeedTest
        val routes = by.map { Route(it.first, "${it.first}.test", 13080) }.reversed() // 顺序故意打乱
        t = HomeSpeedTest(
            target = { SpeedTestTarget(TestPki.HOST, 13080, routes) },
            registered = { registered },
            trust = TestPki.trust,
            dial = { r, _ -> dials += r.kind; by.first { it.first == r.kind }.second() },
            onChange = { states += t.state() },
            clock = now::get,
            schedule = { ms, task -> Timer(now.get() + ms * MS, task).let { timers += it; { timers -= it } } },
        )
        return t
    }

    private fun until(what: String, condition: () -> Boolean) {
        val deadline = System.nanoTime() + 10_000 * MS
        while (!condition()) { check(System.nanoTime() < deadline) { "没有等到：$what" }; Thread.sleep(2) }
    }

    private fun HomeSpeedTest.finished(): SpeedTestState {
        // 等到通知发出，后面才好数通知
        until("测完") { state().phase == SpeedTestState.Phase.DONE && states.lastOrNull()?.phase == SpeedTestState.Phase.DONE }
        return state()
    }

    private fun HomeSpeedTest.measured(): SpeedTestState { assertTrue(start()); return finished() }
    private fun summary(s: SpeedTestState) = s.results.map { r -> r.route to ((r as? SpeedTestResult.Failed)?.reason) }
    private fun reasonOf(dial: () -> Socket) = summary(tester(RELAY to dial).measured()).single().second

    @Test
    fun speedTestMeasuresAndRanksConfiguredRoutes() {
        // 局域网：首字节快，总下载慢；中转相反；两条同速的按路线顺序
        val lan = Gateway().takes(listOf(1, 2, 3, 4, 5, 6, 9, 200, 200, 200, 200, 200))
        val relay = Gateway().takes(List(12) { 20 }, size = 1200)
        val t = tester(LAN to { now.addAndGet(3_499_999); lan.dial() }, RELAY to { now.addAndGet(40 * MS + 500_000); relay.dial() }, TAILSCALE to { throw ConnectException("x") })
        val s = t.measured()
        assertEquals(
            listOf(
                SpeedTestResult.Success(RELAY, connectMs = 41, ttfbMs = 20, requests = 12, bytesPerResponse = 1200, bytesPerSec = 60_000),
                // 中位数取第 6、7 个的平均：(6+9)/2 = 7.5，四舍五入；总耗时 1030 毫秒
                SpeedTestResult.Success(LAN, connectMs = 3, ttfbMs = 8, requests = 12, bytesPerResponse = 900, bytesPerSec = 10_485),
                SpeedTestResult.Failed(TAILSCALE, RouteFailure.REFUSED),
            ),
            s.results,
        )
        assertEquals(listOf<RouteKind?>(RELAY, LAN), listOf(s.fastest, s.fastestTtfb))
        assertEquals(listOf(LAN, RELAY, TAILSCALE), dials.toList(), "按路线顺序，逐条测")
        for (g in listOf(lan, relay)) {
            assertEquals(1, g.connections.get(), "同一条连接")
            // 没有 Cookie，也没有别的头
            assertEquals(List(12) { "GET /__gw/login?next=/ HTTP/1.1\r\nHost: ${TestPki.HOST}:13080\r\nConnection: keep-alive\r\n\r\n" }, g.requests.toList())
            until("测完就断开") { g.open.get() == 0 }
        }
        advance(SPEED_TEST_COOLDOWN_MS)

        // 快到测不出耗时：仍是有限的整数；完全相同时按路线顺序
        val instant = Gateway()
        val same = tester(RELAY to instant::dial, LAN to instant::dial).measured()
        assertEquals(listOf(LAN, RELAY).map { SpeedTestResult.Success(it, 0, 0, 12, 900, 10_800_000) }, same.results)
        assertEquals(listOf<RouteKind?>(LAN, LAN), listOf(same.fastest, same.fastestTtfb))

        // 正文变长后网关会改用分块传输；长度按正文算
        val chunked = Gateway().apply { reply = { chunks(PAGE.padEnd(5000), 2048) } }
        assertEquals(5000, (tester(LAN to chunked::dial).measured().results.single() as SpeedTestResult.Success).bytesPerResponse)
    }

    @Test
    fun speedTestUsesHomeTrustAndDeviceCertOnEveryRoute() {
        val home = Gateway()
        assertEquals(listOf(LAN to null, RELAY to null, TAILSCALE to null), summary(tester(LAN to home::dial, RELAY to home::dial, TAILSCALE to home::dial).measured()).sortedBy { it.first })
        assertEquals(List(3) { "CN=device" }, home.devices.toList(), "每条路线都出示设备证书")
        assertEquals(null, reasonOf(Gateway(TestPki.backupLeaf)::dial), "备用根同样受信任")

        // 系统信任的证书、别的主机名：经 Tailscale 也不接受，而且一个请求都不发
        for (leaf in listOf(TestPki.publicLeaf, TestPki.wrongHostLeaf)) {
            val impostor = Gateway(leaf)
            val s = tester(LAN to impostor::dial, RELAY to impostor::dial, TAILSCALE to impostor::dial).measured()
            assertEquals(RouteKind.entries.map { it to RouteFailure.UNTRUSTED }, summary(s))
            assertEquals(listOf(null, null), listOf(s.fastest, s.fastestTtfb))
            assertEquals(0, impostor.requests.size)
        }

        // 没有设备证书时不拨号；测到一半没有了，后面的路线也不拨号
        dials.clear()
        states.clear()
        registered = false
        val t = tester(LAN to home::dial, RELAY to home::dial)
        assertFalse(t.start())
        assertEquals(SpeedTestState(), t.state())
        registered = true
        val before = home.requests.size
        home.reply = { n -> if (n == before + 12) registered = false; page() }
        assertEquals(listOf(LAN to null, RELAY to RouteFailure.OTHER), summary(t.measured()))
        assertEquals(listOf(LAN), dials.toList())
    }

    @Test
    fun speedTestExcludesFailedRoutesWithReasons() {
        assertEquals(RouteFailure.REFUSED, reasonOf { throw ConnectException("x") })
        assertEquals(RouteFailure.DNS, reasonOf { throw UnknownHostException("x") })
        assertEquals(RouteFailure.TIMEOUT, reasonOf { throw SocketTimeoutException("x") })
        assertEquals(RouteFailure.OTHER, reasonOf { throw IOException("x") })

        // 连上了，但不是完整的固定登录页
        for ((name, bad) in mapOf(
            "状态" to response(PAGE, status = 401),
            "类型" to response(PAGE, type = "application/json"),
            "没有表单" to response("<!doctype html>"),
            "只有一处标记" to response(PAGE.substringBefore("<input")),
            "太长" to page(SPEED_TEST_MAX_BODY_BYTES + 1),
            "分块太长" to chunks(PAGE.padEnd(SPEED_TEST_MAX_BODY_BYTES + 1), 8192),
            "分块不对" to chunks(PAGE, 50).replace("\r\n0\r\n", "\r\nzz\r\n"),
            "长度变了" to page(901),
            "没有长度" to page().replace("Content-Length", "X-Length"),
            "提前断开" to "",
            "不是 HTTP" to "hello\r\n\r\n",
        )) {
            val g = Gateway().apply { reply = { n -> if (n == 7) bad else page() } }
            assertEquals(RouteFailure.OTHER, reasonOf(g::dial), name)
            assertEquals(listOf(1, 7), listOf(g.connections.get(), g.requests.size), "$name：不另起连接，不再请求")
        }
        assertEquals(null, reasonOf(Gateway().apply { reply = { page(SPEED_TEST_MAX_BODY_BYTES) } }::dial), "正好 64 KiB 可以")

        // 单条路线最多 10 秒：拨号、握手、读取都算；整轮最多 30 秒，没轮到的记超时、不拨号，测完的保留
        dials.clear()
        val good = Gateway().takes(List(12) { 1_000 })
        val stuck = Gateway().apply { reply = { n -> if (n < 3) page() else null } }
        val release = CountDownLatch(1)
        val t = tester(LAN to { release.await(); stuck.dial() }, RELAY to stuck::dial)
        assertTrue(t.start())
        until("开始拨号") { dials.toList() == listOf(LAN) }
        advance(SPEED_TEST_PER_ROUTE_TIMEOUT_MS - 1)
        assertEquals(listOf(LAN), dials.toList())
        advance(1) // 拨号还没返回也不等它
        until("第二条停在第 3 次") { stuck.requests.size == 3 }
        advance(SPEED_TEST_PER_ROUTE_TIMEOUT_MS)
        assertEquals(listOf(LAN to RouteFailure.TIMEOUT, RELAY to RouteFailure.TIMEOUT), summary(t.finished()))
        release.countDown()
        until("迟到的连接也断开") { stuck.connections.get() == 2 && stuck.open.get() == 0 }
        assertEquals(3, stuck.requests.size)

        dials.clear()
        val slow = tester(LAN to { now.addAndGet(20_000 * MS); good.dial() }, RELAY to good::dial, TAILSCALE to good::dial).measured()
        assertEquals(listOf(LAN to null, RELAY to RouteFailure.TIMEOUT, TAILSCALE to RouteFailure.TIMEOUT), summary(slow))
        assertEquals(listOf(LAN), dials.toList())
        assertEquals(LAN, slow.fastest)
    }

    @Test
    fun speedTestSingleFlightCancelAndCooldown() {
        val good = Gateway()
        val t = tester(LAN to good::dial)
        assertTrue(t.start())
        assertFalse(t.start())
        t.finished()
        assertEquals(listOf(LAN), dials.toList())
        assertEquals(SPEED_TEST_COOLDOWN_MS, t.state().cooldownMs)
        assertFalse(t.start())
        now.addAndGet(12_345_500_000) // 读取时计算，不等通知
        assertEquals(17_655, t.state().cooldownMs)
        now.addAndGet(17_654_000_000)
        assertEquals(1, t.state().cooldownMs)
        assertFalse(t.start())
        now.addAndGet(500_000)
        assertEquals(0, t.state().cooldownMs)
        t.measured()

        // 取消：立即断开，后面的路线不测，已经测到的也不要
        dials.clear()
        states.clear()
        val stuck = Gateway().apply { reply = { n -> if (n < 4) page() else null } }
        val c = tester(LAN to good::dial, RELAY to stuck::dial, TAILSCALE to good::dial)
        c.cancel()
        assertEquals(emptyList(), states.toList(), "没有在测时什么都不做")
        assertTrue(c.start())
        until("第二条停在第 4 次") { stuck.requests.size == 4 }
        c.cancel()
        val cancelled = SpeedTestState(SpeedTestState.Phase.CANCELLED, cooldownMs = SPEED_TEST_COOLDOWN_MS)
        assertEquals(cancelled, c.state())
        until("断开") { stuck.open.get() == 0 }
        assertFalse(c.start(), "取消后同样要等")
        Thread.sleep(100)
        assertEquals(cancelled, c.state())
        assertEquals(listOf(LAN, RELAY), dials.toList())
        assertEquals(listOf(SpeedTestState(SpeedTestState.Phase.RUNNING), cancelled), states.toList())

        // 还在拨号时取消：拨通后自行断开，不发请求
        val release = CountDownLatch(1)
        val late = Gateway()
        val d = tester(LAN to { release.await(); late.dial() })
        d.start()
        until("开始拨号") { dials.size == 3 }
        d.cancel()
        release.countDown()
        until("断开") { late.connections.get() == 1 && late.open.get() == 0 }
        assertEquals(0, late.requests.size)
    }

    @Test
    fun speedTestNotifiesWhenCooldownExpires() {
        fun seen(from: Int) = states.drop(from).map { it.phase to it.cooldownMs }
        val good = Gateway()
        val t = tester(LAN to good::dial)
        t.measured()
        assertEquals(listOf(SpeedTestState.Phase.RUNNING to 0L, SpeedTestState.Phase.DONE to SPEED_TEST_COOLDOWN_MS), seen(0))
        advance(SPEED_TEST_COOLDOWN_MS - 1)
        assertEquals(2, states.size)
        advance(1)
        assertEquals(listOf(SpeedTestState.Phase.DONE to 0L), seen(2))
        assertEquals(1, states.last().results.size, "结果仍在")
        assertTrue(t.start(), "可以再测")

        // 取消之后同样会通知；定时器比时钟略早触发时，也不能停在不可用
        t.cancel()
        now.addAndGet(SPEED_TEST_COOLDOWN_MS * MS - 400_000)
        timers.single().also { timers.clear() }.task()
        assertEquals(listOf(SpeedTestState.Phase.RUNNING to 0L, SpeedTestState.Phase.CANCELLED to SPEED_TEST_COOLDOWN_MS, SpeedTestState.Phase.CANCELLED to 0L), seen(3))

        // 解除绑定时一并取消，不再通知
        t.start()
        t.cancel()
        val stale = timers.single()
        val before = states.size
        t.reset()
        assertEquals(0, timers.size)
        assertEquals(SpeedTestState(), t.state())
        stale.task() // 正好同时触发的也不算
        assertEquals(before, states.size)

        // 正在测时清空：断开，不通知，马上可以再测
        val stuck = Gateway().apply { reply = { null } }
        val u = tester(LAN to stuck::dial)
        u.start()
        until("请求") { stuck.requests.size == 1 }
        u.reset()
        until("断开") { stuck.open.get() == 0 }
        assertEquals(before + 1, states.size)
        assertEquals(SpeedTestState(), u.state())
        assertEquals(0, timers.size)
        assertTrue(u.start())
        u.reset()
    }

    @Test
    fun speedTestRunsOnTheRealTimer() {
        val fired = CountDownLatch(1)
        val t = HomeSpeedTest({ SpeedTestTarget(TestPki.HOST, 443, listOf(Route(LAN, "lan.test", 443))) }, { true }, TestPki.trust, { _, _ -> throw ConnectException("x") }, { fired.countDown() })
        assertTrue(t.start())
        assertTrue(fired.await(5, TimeUnit.SECONDS))
        until("测完") { t.state().phase == SpeedTestState.Phase.DONE }
        assertTrue(t.state().cooldownMs in 1..SPEED_TEST_COOLDOWN_MS)
        t.reset()
    }

    // [req:phone-home-access#route-visible]（speed-test-shown、speed-test-disabled）
    @Test
    fun speedTestDoesNotChangePreferenceOrCurrentRouteAndClearsOnUnbind() {
        val keys = SoftKeys()
        val lan = "192.168.77.1"
        val relay = "203.0.113.10"
        val line = "dsh1;origin=https://${TestPki.HOST}:18791;lan=$lan:18791;relay=$relay:18791"
        var wall = 1_800_000_000_000L
        FakeGateway(keys).use { gateway ->
            gateway.now = { wall }
            fun service(port: Int) = """{"url":"https://${TestPki.HOST}:$port","routes":[{"kind":"lan","dial":"$lan:$port"},{"kind":"relay","dial":"$relay:$port"},{"kind":"tailscale","dial":"${TestPki.HOST}:$port"}]}"""
            gateway.discovery = { TestHome.ok("""{"schema":"dsh-discovery/1","services":{"dsh":${service(13443)},"updates":${service(18791)},"diagnostics":${service(18791)}}}""") }
            val dir = Files.createTempDirectory("home-speed-test")
            try {
                val dialed = CopyOnWriteArrayList<String>()
                val routes = CopyOnWriteArrayList<RouteStatus>()
                val seen = CopyOnWriteArrayList<SpeedTestState>()
                var probe: Gateway? = null // 测速时才接到登录页
                fun dialer(name: String) = { h: String, p: Int, timeout: Int ->
                    dialed += "$name $h:$p"
                    assertTrue(timeout in 1..12_000)
                    probe?.dial() ?: Socket("127.0.0.1", gateway.server.port)
                }
                val identity = DeviceIdentity(dir, keys, SoftVault())
                val home = HomeAccess(
                    dir, identity, TlsTrust(listOf(TestPki.homeRoot), identity::keyManager, TestPki.systemFactory), dialer("直连"), dialer("tailnet"),
                    onRoute = { routes += it }, clock = { wall }, sleep = { wall += it }, onSpeedTest = { seen += it },
                )
                fun bind() = home.bind("$line;enroll=${gateway.token}").run { request {}; finish() }
                fun files() = dir.toFile().walk().filter { it.isFile }.associate { it.name to it.readText() }

                assertFalse(home.registered)
                assertFalse(home.startSpeedTest(), "没有绑定")
                assertEquals(0, dialed.size)

                bind()
                assertTrue(home.registered)
                home.setRoutePreference(RoutePreference.LAN)
                assertEquals(HomeAccess.CheckIn.Ready, home.checkIn(foreground = true))
                val files = files()
                val status = home.route()
                val notices = routes.size
                assertEquals(RouteKind.LAN, status.route)
                dialed.clear()

                // 固定了局域网也照样测全部路线，端口以发现内容为准
                probe = Gateway()
                assertTrue(home.startSpeedTest())
                until("测完") { seen.lastOrNull()?.phase == SpeedTestState.Phase.DONE }
                assertEquals(RouteKind.entries.toSet(), home.speedTestState().results.filterIsInstance<SpeedTestResult.Success>().map { it.route }.toSet())
                assertEquals(listOf("直连 $lan:13443", "直连 $relay:13443", "tailnet ${TestPki.HOST}:13443"), dialed.toList())
                assertTrue(probe!!.requests.all { "Host: ${TestPki.HOST}:13443\r\n" in it && !it.contains("cookie", ignoreCase = true) })
                assertEquals(files, files(), "不写任何文件")
                assertEquals(RoutePreference.LAN, home.routePreference())
                assertEquals(status, home.route())
                assertEquals(notices, routes.size, "没有路线变化的通知")
                assertTrue(listOf(TestPki.HOST, lan, relay, "13443").none { it in home.speedTestState().toString() })
                assertFalse(home.startSpeedTest(), "冷却")

                // 换地址、解除绑定、重新绑定都清空；正在测的立即断开
                fun inFlight(): Gateway {
                    val stuck = Gateway().apply { reply = { null } }
                    probe = stuck
                    assertTrue(home.startSpeedTest(), "清空后不必等冷却")
                    until("请求") { stuck.requests.size == 1 }
                    probe = null
                    return stuck
                }
                fun cleared(stuck: Gateway) {
                    assertEquals(SpeedTestState(), home.speedTestState())
                    until("断开") { stuck.open.get() == 0 }
                }
                home.updateAddresses(line)
                assertEquals(SpeedTestState(), home.speedTestState())
                inFlight().let { home.updateAddresses(line); cleared(it) }
                wall += 60_000 // 假网关不接受上一台设备用过的时间步
                inFlight().let { bind(); cleared(it) }
                inFlight().let { home.cancelSpeedTest(); until("断开") { it.open.get() == 0 } }
                assertEquals(SpeedTestState.Phase.CANCELLED, home.speedTestState().phase)
                home.updateAddresses(line)
                inFlight().let { home.unbind(); cleared(it) }
                assertFalse(home.registered)
                assertFalse(home.startSpeedTest())

                // 有绑定但设备私钥没了：不拨号
                wall += 60_000
                bind()
                keys.issued.clear()
                val broken = HomeAccess(dir, DeviceIdentity(dir, keys, SoftVault()), TestPki.trust, dialer("直连"), dialer("tailnet"))
                dialed.clear()
                assertTrue(broken.bound)
                assertFalse(broken.registered)
                assertFalse(broken.startSpeedTest())
                assertEquals(0, dialed.size)
            } finally {
                dir.toFile().deleteRecursively()
            }
        }
        // 安装包没有内置根证书
        val homeDir = Files.createTempDirectory("no-roots")
        val idDir = Files.createTempDirectory("no-roots")
        try {
            val none = HomeAccess(homeDir, DeviceIdentity(idDir, keys, SoftVault()), null, { _, _, _ -> error("不该拨号") }, { _, _, _ -> error("不该拨号") })
            assertFalse(none.startSpeedTest())
            none.cancelSpeedTest()
            assertEquals(SpeedTestState(), none.speedTestState())
        } finally {
            homeDir.toFile().deleteRecursively()
            idDir.toFile().deleteRecursively()
        }
    }

    private companion object {
        const val MS = 1_000_000L
        const val PAGE = "<!doctype html><form method=\"post\" action=\"/__gw/login\"><input id=\"code\" name=\"code\"></form>"

        fun page(size: Int = 900) = response(PAGE.padEnd(size))
        fun response(body: String, status: Int = 200, type: String = "text/html; charset=utf-8") =
            "HTTP/1.1 $status X\r\nContent-Type: $type\r\nContent-Length: ${body.length}\r\n\r\n$body"
        fun chunks(body: String, size: Int) = "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nTransfer-Encoding: chunked\r\n\r\n" +
            body.chunked(size).joinToString("") { "${it.length.toString(16)}\r\n$it\r\n" } + "0\r\n\r\n"
    }
}
