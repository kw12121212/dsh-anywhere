package work.keepwriting.core

import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue
import work.keepwriting.core.TestNetwork.Companion.HANG
import work.keepwriting.core.TestNetwork.Companion.REFUSE

/** 选路（home-route-selection 的 staggered-routes、sticky-route、verified-routes）：真实 TLS，可控拨号。 */
class HomeConnectorTest {
    private val lan = Route(RouteKind.LAN, "192.168.0.122", 13080)
    private val relay = Route(RouteKind.RELAY, "203.0.113.10", 13080)
    private val tail = Route(RouteKind.TAILSCALE, TestPki.HOST, 13080)
    private val opened = CopyOnWriteArrayList<AutoCloseable>()

    @AfterTest
    fun tearDown() = opened.forEach { runCatching { it.close() } }

    private fun home(leaf: java.security.KeyStore = TestPki.homeLeaf, delayMs: Long = 0) = TestHome(leaf, delayMs).also { opened += it }

    private val seen = CopyOnWriteArrayList<RouteStatus>()

    private fun connector(net: TestNetwork, system: Boolean = false, routes: List<Route> = listOf(lan, relay, tail), timings: RouteTimings = RouteTimings()) =
        HomeConnector({ host, port -> if (host == TestPki.HOST && port == 13080) HomeTarget(routes, system) else null }, TestPki.trust, net.dial, net.dial, timings) { host, port, s ->
            assertEquals(TestPki.HOST to 13080, host to port)
            seen += s
        }

    private fun TestNetwork.on(lan: Any = REFUSE, relay: Any = REFUSE, tail: Any = REFUSE) = apply {
        behaviour = { mapOf("192.168.0.122" to lan, "203.0.113.10" to relay, TestPki.HOST to tail).getValue(it) }
    }

    private fun HomeConnector.connect() = open(TestPki.HOST, 13080, true, 5_000).also { opened += it }
    private fun HomeConnector.now() = status(TestPki.HOST, 13080)

    private fun <T> timed(run: () -> T): Pair<T, Long> {
        val t = System.nanoTime()
        return run() to (System.nanoTime() - t) / 1_000_000
    }

    @Test
    fun atHomeOnlyLanIsUsed() {
        val net = TestNetwork().on(lan = home(), relay = home(), tail = home())
        val c = connector(net)
        repeat(5) { c.connect() }
        assertEquals(listOf(lan.host), net.dials.map { it.first }.distinct())
        assertEquals(RouteStatus(RouteStatus.Phase.CONNECTED, RouteKind.LAN), c.now())
    }

    @Test
    fun awayUsesRelayWithinOneAndAHalfSeconds() {
        val net = TestNetwork().on(lan = HANG, relay = home(), tail = home())
        val c = connector(net)
        val (_, ms) = timed { c.connect() }
        assertTrue(ms in 700..1500, "用时 $ms")
        assertEquals(0, net.dialed(tail.host))
        assertEquals(RouteKind.RELAY, c.now().route)
    }

    @Test
    fun tailscaleStartsAboutTwoSecondsIn() {
        val net = TestNetwork().on(lan = HANG, relay = HANG, tail = home())
        val (_, ms) = timed { connector(net).connect() }
        assertTrue(ms in 1900..2900, "用时 $ms")
        assertTrue(net.dials.first { it.first == relay.host }.second in 700..1200)
    }

    @Test
    fun earlyFailureStartsNextImmediately() {
        val net = TestNetwork().on(lan = REFUSE, relay = REFUSE, tail = home())
        val (_, ms) = timed { connector(net).connect() }
        assertTrue(ms < 600, "用时 $ms")
        val hanging = TestNetwork().on(lan = HANG, relay = REFUSE, tail = home())
        val (_, ms2) = timed { connector(hanging).connect() }
        assertTrue(ms2 in 700..1500, "公网中转被拒后应立即试 Tailscale，用时 $ms2")
    }

    @Test
    fun allFailedReportsEachRouteWithinDeadline() {
        val c = connector(TestNetwork().on(lan = HANG, relay = REFUSE, tail = HANG), timings = RouteTimings(deadlineMs = 2_500))
        val (e, ms) = timed { assertFailsWith<RouteException> { c.connect() } }
        assertTrue(ms in 2300..3300, "用时 $ms")
        assertEquals(mapOf(RouteKind.LAN to RouteFailure.TIMEOUT, RouteKind.RELAY to RouteFailure.REFUSED, RouteKind.TAILSCALE to RouteFailure.TIMEOUT), e.failures)
        assertNull(e.untrusted)
        assertEquals(RouteStatus.Phase.OFFLINE, c.now().phase)
        assertEquals(ProbeFailure.Reason.TIMEOUT, ProbeFailure.classify(e))
        for (secret in listOf("192.168", "203.0.113", TestPki.HOST)) assertTrue(secret !in e.toString(), e.toString())
        assertEquals(12_000, RouteTimings().deadlineMs)
    }

    @Test
    fun acceptedButSilentPeerDoesNotBlock() {
        // TCP 能连上但对方不说 TLS：不能当作已连上
        val silent = java.net.ServerSocket(0).also { opened += it }
        val net = TestNetwork()
        val good = home()
        val dial = { h: String, p: Int, t: Int -> if (h == lan.host) Socket("127.0.0.1", silent.localPort) else { net.behaviour = { good }; net.dial(h, p, t) } }
        val c = HomeConnector({ _, _ -> HomeTarget(listOf(lan, relay, tail), false) }, TestPki.trust, dial, dial)
        val (_, ms) = timed { c.connect() }
        assertTrue(ms in 700..1500, "用时 $ms")
        silent.soTimeout = 1000
        val peer = silent.accept()
        peer.soTimeout = 2000
        while (peer.getInputStream().read() >= 0) Unit // 落败的连接必须被关闭，否则这里会读超时
    }

    @Test
    fun routeAbandonedBeforeItStartsNeverDials() {
        val net = TestNetwork().on(lan = home(), relay = home(), tail = home())
        val held = CopyOnWriteArrayList<Runnable>()
        // 第一条（局域网）迟迟分不到线程，公网中转已经胜出
        val c = HomeConnector({ _, _ -> HomeTarget(listOf(lan, relay, tail), false) }, TestPki.trust, net.dial, net.dial, threads = { r -> if (held.isEmpty()) held += r else Thread(r).start() })
        c.connect()
        assertEquals(RouteKind.RELAY, c.now().route)
        held.single().run()
        assertEquals(0, net.dialed(lan.host), "已放弃的路线不应再拨号")
    }

    @Test
    fun statusIsReportedInOrder() {
        val net = TestNetwork().on(lan = home())
        val reached = CountDownLatch(1)
        val release = CountDownLatch(1)
        val order = CopyOnWriteArrayList<RouteStatus>()
        val c = HomeConnector({ _, _ -> HomeTarget(listOf(lan), false) }, TestPki.trust, net.dial, net.dial) { _, _, s ->
            if (s.phase == RouteStatus.Phase.CONNECTED) { reached.countDown(); release.await(5, TimeUnit.SECONDS) }
            order += s
        }
        val pool = Executors.newFixedThreadPool(2)
        val connecting = pool.submit { c.connect() }
        assertTrue(reached.await(5, TimeUnit.SECONDS))
        // 界面还在处理「已连上」时网络变了：不能卡住通知方，也不能让旧状态最后到达
        pool.submit { c.networkChanged() }.get(2, TimeUnit.SECONDS)
        release.countDown()
        connecting.get(5, TimeUnit.SECONDS)
        pool.shutdown()
        assertEquals(listOf(RouteStatus(RouteStatus.Phase.SWITCHING), RouteStatus(RouteStatus.Phase.CONNECTED, RouteKind.LAN), RouteStatus(RouteStatus.Phase.SWITCHING)), order.toList())
        assertEquals(c.now(), order.last())
    }

    @Test
    fun stickyRouteIsNotRacedWhileSlow() {
        val slow = home(delayMs = 1_000)
        val net = TestNetwork().on(lan = HANG, relay = slow, tail = home())
        val c = connector(net, routes = listOf(lan, relay))
        c.connect()
        val before = net.dials.size
        repeat(3) { c.connect() }
        assertEquals(List(3) { relay.host }, net.dials.drop(before).map { it.first })
    }

    @Test
    fun stickyRouteFailureFallsBackQuicklyAndHangFallsBackAfterGrace() {
        val net = TestNetwork().on(lan = REFUSE, relay = home(), tail = home())
        val c = connector(net)
        c.connect()
        net.on(lan = REFUSE, relay = REFUSE, tail = home())
        val (_, ms) = timed { c.connect() }
        assertTrue(ms < 800, "用时 $ms")
        assertEquals(RouteKind.TAILSCALE, c.now().route)
        net.on(lan = home(), relay = home(), tail = HANG)
        val (_, ms2) = timed { c.connect() }
        assertTrue(ms2 in 2900..3700, "用时 $ms2")
        assertEquals(RouteKind.LAN, c.now().route)
        fun s(p: RouteStatus.Phase, r: RouteKind? = null) = RouteStatus(p, r)
        assertEquals(
            listOf(
                s(RouteStatus.Phase.SWITCHING), s(RouteStatus.Phase.CONNECTED, RouteKind.RELAY),
                s(RouteStatus.Phase.SWITCHING, RouteKind.RELAY), s(RouteStatus.Phase.CONNECTED, RouteKind.TAILSCALE),
                s(RouteStatus.Phase.SWITCHING, RouteKind.TAILSCALE), s(RouteStatus.Phase.CONNECTED, RouteKind.LAN),
            ),
            seen.toList(),
        )
    }

    @Test
    fun networkChangeReturnsToLan() {
        val net = TestNetwork().on(lan = REFUSE, relay = home(), tail = home())
        val c = connector(net)
        c.connect()
        net.on(lan = home(), relay = home(), tail = home())
        c.connect()
        assertEquals(RouteKind.RELAY, c.now().route, "没有通知时不应跳线")
        c.networkChanged()
        assertEquals(RouteStatus.Phase.SWITCHING, c.now().phase)
        c.connect()
        assertEquals(RouteKind.LAN, c.now().route)
    }

    @Test
    fun connectionStartedBeforeChangeCannotOverwriteChoice() {
        val net = TestNetwork().on(lan = REFUSE, relay = home(delayMs = 800), tail = REFUSE)
        val c = connector(net)
        val pool = Executors.newSingleThreadExecutor()
        val old = pool.submit { c.connect() }
        Thread.sleep(300)
        net.on(lan = home(), relay = home(), tail = REFUSE)
        c.networkChanged()
        c.connect()
        old.get(5, TimeUnit.SECONDS)
        assertEquals(RouteKind.LAN, c.now().route)
        pool.shutdown()
    }

    @Test
    fun wrongCertificateOnLanMeansNotHome() {
        for (leaf in listOf(TestPki.publicLeaf, TestPki.wrongHostLeaf)) {
            val stranger = home(leaf)
            val net = TestNetwork().on(lan = stranger, relay = home(), tail = home())
            val c = connector(net)
            val (_, ms) = timed { c.connect() }
            assertTrue(ms < 1_000, "用时 $ms")
            assertEquals(RouteKind.RELAY, c.now().route)
            assertEquals(0, stranger.requests.size)
        }
    }

    @Test
    fun impostorOnPublicRouteStopsRouting() {
        for (leaf in listOf(TestPki.publicLeaf, TestPki.wrongHostLeaf)) {
            val impostor = home(leaf)
            val net = TestNetwork().on(lan = REFUSE, relay = impostor, tail = home(TestPki.publicLeaf))
            val c = connector(net, system = true)
            val e = assertFailsWith<RouteException> { c.connect() }
            assertEquals(RouteKind.RELAY, e.untrusted)
            assertEquals(0, net.dialed(tail.host), "不得改用 Tailscale")
            assertEquals(0, impostor.requests.size)
            assertEquals(RouteStatus.Phase.UNTRUSTED, c.now().phase)
            assertEquals(ProbeFailure.Reason.TLS, ProbeFailure.classify(e))
        }
    }

    @Test
    fun lanAlreadyInFlightMayStillWinAfterImpostor() {
        val net = TestNetwork().on(lan = home(delayMs = 1_500), relay = home(TestPki.publicLeaf), tail = home())
        val c = connector(net)
        c.connect()
        assertEquals(RouteKind.LAN, c.now().route)
        assertEquals(0, net.dialed(tail.host))
    }

    /** 服务 × 路线 × 对方证书 的信任矩阵，同时检查设备证书只交给家里。 */
    @Test
    fun trustMatrix() {
        for ((system, kind, leaf, trusted) in listOf(
            Case(false, lan, TestPki.homeLeaf, true), Case(false, relay, TestPki.homeLeaf, true), Case(false, tail, TestPki.homeLeaf, true),
            Case(false, relay, TestPki.backupLeaf, true), Case(true, relay, TestPki.backupLeaf, true),
            Case(false, lan, TestPki.publicLeaf, false), Case(false, relay, TestPki.publicLeaf, false), Case(false, tail, TestPki.publicLeaf, false),
            Case(true, lan, TestPki.publicLeaf, false), Case(true, relay, TestPki.publicLeaf, false),
            Case(true, tail, TestPki.publicLeaf, true), Case(true, tail, TestPki.homeLeaf, false),
            Case(true, tail, TestPki.backupLeaf, false), Case(true, tail, TestPki.wrongHostLeaf, false),
            Case(false, relay, TestPki.wrongHostLeaf, false), Case(false, tail, TestPki.wrongHostLeaf, false),
        )) {
            val name = "system=$system ${kind.kind} ${leaf.getCertificate("k").hashCode()}"
            val server = home(leaf)
            val net = TestNetwork().on(lan = server, relay = server, tail = server)
            val c = connector(net, system, routes = listOf(kind))
            if (!trusted) {
                assertEquals(RouteFailure.UNTRUSTED, assertFailsWith<RouteException>(name) { c.connect() }.failures[kind.kind], name)
                assertEquals(0, server.requests.size, name)
                continue
            }
            val http = HttpSocket(c)
            assertEquals("hi", http.request("GET", "https://${TestPki.HOST}:13080/x").bodyText(), name)
            assertEquals(if (system) if (kind == tail) "" else "CN=device" else "CN=device", server.clientCertificates.single(), name)
        }
    }

    private data class Case(val system: Boolean, val route: Route, val leaf: java.security.KeyStore, val trusted: Boolean)

    @Test
    fun onlyKnownTargetsAndOnlyTls() {
        val net = TestNetwork().on(lan = home())
        val c = connector(net)
        assertFailsWith<RouteException> { c.open("other.test", 13080, true, 1000) }
        assertFailsWith<RouteException> { c.open(TestPki.HOST, 80, true, 1000) }
        assertFailsWith<RouteException> { c.open(TestPki.HOST, 13080, false, 1000) }
        assertEquals(0, net.dials.size)
    }

    @Test
    fun tailscaleUsesTunnelDialAndOthersGoDirect() {
        val h = home()
        val direct = CopyOnWriteArrayList<String>()
        val tunnel = CopyOnWriteArrayList<String>()
        val c = HomeConnector(
            { _, _ -> HomeTarget(listOf(lan, relay, tail), false) }, TestPki.trust,
            { host, _, _ -> direct += host; throw java.net.ConnectException() }, { host, _, _ -> tunnel += host; Socket("127.0.0.1", h.port) },
        )
        c.connect()
        assertEquals(listOf(lan.host, relay.host), direct.toList())
        assertEquals(listOf(tail.host), tunnel.toList())
    }

    @Test
    fun readTimeoutAppliesAfterConnecting() {
        val net = TestNetwork().on(lan = home())
        assertEquals(5_000, connector(net).connect().soTimeout)
    }

    @Test
    fun manyParallelConnectionsAgree() {
        val net = TestNetwork().on(lan = HANG, relay = home(), tail = home())
        val c = connector(net)
        val pool = Executors.newFixedThreadPool(8)
        pool.invokeAll(List(24) { java.util.concurrent.Callable { c.connect() } }).forEach { it.get() }
        pool.shutdown()
        assertEquals(RouteKind.RELAY, c.now().route)
        assertEquals(0, net.dialed(tail.host))
    }
}
