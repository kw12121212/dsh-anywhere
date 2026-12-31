package work.keepwriting.core

import java.io.DataInputStream
import java.io.IOException
import java.net.ConnectException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.nio.file.Files
import java.security.cert.CertPathValidatorException
import java.security.cert.CertificateException
import java.util.concurrent.Callable
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.CyclicBarrier
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLException
import javax.net.ssl.SSLHandshakeException
import javax.net.ssl.SSLPeerUnverifiedException
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import work.keepwriting.core.TestNetwork.Companion.REFUSE

/** 路线失败诊断：真实 TLS 与真实选路，拨号由测试控制。 */
// [req:diagnostics-reporting#route-failure-diagnostics]
class RouteFailureDiagnosticsTest {
    private val lan = Route(RouteKind.LAN, "192.168.77.1", 13080)
    private val relay = Route(RouteKind.RELAY, "relay.example.net", 13080)
    private val tail = Route(RouteKind.TAILSCALE, TestPki.HOST, 13080)
    private val opened = CopyOnWriteArrayList<AutoCloseable>()
    private val seen = CopyOnWriteArrayList<RouteFailureInfo>()
    private val wifi = RouteFailureFacts("wifi", false, "CONNECTED")

    @AfterTest
    fun tearDown() = opened.forEach { runCatching { it.close() } }

    private fun home(leaf: java.security.KeyStore = TestPki.homeLeaf, delayMs: Long = 0) = TestHome(leaf, delayMs).also { opened += it }
    private fun to(server: TestHome) = Socket("127.0.0.1", server.port)

    private fun connector(routes: List<Route>, preference: RoutePreference = RoutePreference.AUTO, timings: RouteTimings = RouteTimings(), dial: (String) -> Socket) =
        HomeConnector(
            { _, _ -> HomeTarget(routes, false) }, TestPki.trust, { h, _, _ -> dial(h) }, { h, _, _ -> dial(h) }, timings,
            onRouteFailure = { host, port, info ->
                assertEquals(TestPki.HOST to 13080, host to port)
                seen += info
            },
        ).apply { setPreference(preference) }

    private fun HomeConnector.connect() = open(TestPki.HOST, 13080, true, 5_000).also { opened += it }

    /** 固定公网中转并让它失败一次，返回这次失败的诊断。 */
    private fun relayFailure(timings: RouteTimings = RouteTimings(), dial: () -> Socket): RouteFailureInfo {
        seen.clear()
        assertFailsWith<RouteException> { connector(listOf(lan, relay, tail), RoutePreference.RELAY, timings) { dial() }.connect() }
        return seen.single().also { assertEquals(RouteKind.RELAY to RoutePreference.RELAY, it.route to it.preference) }
    }

    /** 收下整个 ClientHello 之后直接断开，像被中间设备掐断的握手。 */
    private fun hangsUpAfterHello(delayMs: Long): ServerSocket {
        val server = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1")).also { opened += it }
        Thread {
            runCatching {
                server.accept().use { c ->
                    val input = DataInputStream(c.getInputStream())
                    input.skipBytes(3)
                    input.readFully(ByteArray(input.readUnsignedShort()))
                    Thread.sleep(delayMs)
                }
            }
        }.apply { isDaemon = true; start() }
        return server
    }

    private fun info(
        route: RouteKind = RouteKind.RELAY, stage: RouteFailureStage = RouteFailureStage.TLS, failure: RouteFailure = RouteFailure.OTHER,
        type: String = "SSLHandshakeException", elapsedMs: Long = 87, dialMs: Long = 40, tlsMs: Long = 47,
    ) = RouteFailureInfo(route, RoutePreference.RELAY, failure, stage, listOf(type, "EOFException"), "closed", elapsedMs, dialMs, tlsMs)

    @Test
    fun routeFailureRecordsTlsStageAndExceptionChain() {
        val server = hangsUpAfterHello(delayMs = 120)
        val i = relayFailure { Thread.sleep(80); Socket("127.0.0.1", server.localPort) }
        assertEquals(RouteFailureStage.TLS to RouteFailure.OTHER, i.stage to i.failure)
        assertEquals(listOf("SSLHandshakeException", "EOFException"), i.exceptionTypes)
        assertTrue("handshake" in i.message && " | " in i.message, i.message)
        assertTrue(i.dialMs >= 79 && i.tlsMs >= 119, "$i")
        assertTrue(i.elapsedMs >= i.dialMs + i.tlsMs && i.elapsedMs < 5_000, "$i")

        // 还在拨号就抛出 SSL 异常，或握手时抛出普通 IO 异常，都算 TLS
        for ((e, phase) in listOf(SSLException("x") to RoutePhase.DIAL, IOException("Connection reset") to RoutePhase.TLS))
            assertEquals(RouteFailureStage.TLS, RouteFailureText.stage(HomeConnector.classify(e), listOf(e), phase))
        // 异常链最多取 8 层
        val deep = (1..20).fold(IOException("0")) { cause, n -> IOException("$n", cause) }
        assertEquals(8, RouteFailureText.causes(deep).size)
        assertEquals("IOException", RouteFailureText.typeName(object : IOException() {}))
    }

    @Test
    fun routeFailureRecordsCertificateStage() {
        for (leaf in listOf(TestPki.publicLeaf, TestPki.wrongHostLeaf)) {
            val impostor = home(leaf)
            val i = relayFailure { to(impostor) }
            assertEquals(RouteFailureStage.CERTIFICATE to RouteFailure.UNTRUSTED, i.stage to i.failure)
            assertEquals("SSLHandshakeException", i.exceptionTypes.first())
            assertTrue(i.exceptionTypes.any { it.startsWith("Cert") || it == "ValidatorException" }, "$i")
            assertTrue(TestPki.HOST !in i.message && "other.test" !in i.message, i.message)
        }
        // 证书问题先于其他判断
        for (cause in listOf(CertificateException(), CertPathValidatorException(), SSLPeerUnverifiedException("x"))) {
            val e = SSLHandshakeException("x").apply { initCause(cause); cause.addSuppressed(SocketTimeoutException()) }
            assertEquals(RouteFailureStage.CERTIFICATE, RouteFailureText.stage(HomeConnector.classify(e), listOf(e, cause), RoutePhase.TLS))
        }
    }

    @Test
    fun routeFailureRecordsDnsStage() {
        val i = relayFailure { throw UnknownHostException("Unable to resolve host \"${relay.host}\": No address associated with hostname") }
        assertEquals(RouteFailureStage.DNS to RouteFailure.DNS, i.stage to i.failure)
        assertEquals(listOf("UnknownHostException"), i.exceptionTypes)
        assertEquals("Unable to resolve host \"[host]\": No address associated with hostname", i.message)
        assertEquals(0, i.tlsMs)
        // 解析失败先于超时与 SSL
        val e = SSLException("x", UnknownHostException())
        assertEquals(RouteFailureStage.DNS, RouteFailureText.stage(RouteFailure.TIMEOUT, listOf(e, e.cause!!), RoutePhase.TLS))
    }

    @Test
    fun routeFailureRecordsTcpStage() {
        for ((e, failure) in listOf(ConnectException("Connection refused") to RouteFailure.REFUSED, IOException("Network is unreachable") to RouteFailure.OTHER)) {
            val i = relayFailure { throw e }
            assertEquals(RouteFailureStage.TCP to failure, i.stage to i.failure)
            assertEquals(e.message, i.message)
            assertEquals(0, i.tlsMs)
        }
        assertEquals(RouteFailureStage.OTHER, RouteFailureText.stage(RouteFailure.OTHER, listOf(IOException()), null))
    }

    @Test
    fun routeFailureRecordsTimeoutWithCurrentPhase() {
        // 拨号自己超时
        val dial = relayFailure { throw SocketTimeoutException("failed to connect to /203.0.113.10 (port 13080)") }
        assertEquals(RouteFailureStage.TIMEOUT to "timeout: dial", dial.stage to dial.message)
        assertEquals(listOf("SocketTimeoutException"), dial.exceptionTypes)

        // 整轮时间用完，两条路线还在途：局域网拨不通，公网中转拨通了但对方不握手
        seen.clear()
        val release = CountDownLatch(1)
        opened += AutoCloseable { release.countDown() }
        val silent = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1")).also { opened += it }
        val c = connector(listOf(lan, relay), timings = RouteTimings(staggerMs = listOf(50), deadlineMs = 600)) {
            // 套接字自己的读超时晚于整轮时间，保证走整轮超时
            if (it == lan.host) { release.await(10, TimeUnit.SECONDS); throw IOException("放弃") }
            object : Socket("127.0.0.1", silent.localPort) { override fun setSoTimeout(timeout: Int) = super.setSoTimeout(10_000) }
        }
        val e = assertFailsWith<RouteException> { c.connect() }
        assertEquals(mapOf(RouteKind.LAN to RouteFailure.TIMEOUT, RouteKind.RELAY to RouteFailure.TIMEOUT), e.failures)
        val (first, second) = seen.sortedBy { it.route }.also { assertEquals(2, it.size, "$it") }
        assertEquals(listOf(RouteKind.LAN, RouteKind.RELAY), listOf(first.route, second.route))
        for (i in listOf(first, second)) {
            assertEquals(RouteFailureStage.TIMEOUT to RouteFailure.TIMEOUT, i.stage to i.failure)
            assertEquals(emptyList(), i.exceptionTypes)
        }
        assertEquals("timeout: dial", first.message)
        assertTrue(first.dialMs >= 500 && first.tlsMs == 0L, "$first")
        assertEquals("timeout: tls", second.message)
        assertTrue(second.tlsMs >= 100 && second.dialMs in 0..second.elapsedMs, "$second")
    }

    @Test
    fun routeFailureSkipsCancelledLosers() {
        // 局域网还在握手时公网中转胜出：局域网被取消，不算失败
        val slow = home(delayMs = 30_000)
        val good = home()
        val timings = RouteTimings(staggerMs = listOf(50, 60_000))
        connector(listOf(lan, relay, tail), timings = timings) { to(if (it == lan.host) slow else good) }.connect()
        assertEquals(emptyList(), seen.toList())

        // 公网中转上有人冒充：只报它；已经开始的 Tailscale 被放弃，之后出结果也不报，局域网接着胜出
        val finished = CountDownLatch(1)
        val lanDialing = CountDownLatch(1)
        val impostor = home(TestPki.publicLeaf)
        connector(listOf(tail, relay, lan), timings = RouteTimings(staggerMs = listOf(50, 50))) {
            when (it) {
                tail.host -> { finished.await(10, TimeUnit.SECONDS); throw ConnectException("refused") }
                relay.host -> { lanDialing.await(10, TimeUnit.SECONDS); to(impostor) }
                else -> {
                    lanDialing.countDown()
                    while (seen.isEmpty()) Thread.sleep(5) // 冒充的那条已经上报
                    finished.countDown()
                    Thread.sleep(200) // 让 Tailscale 的失败先到
                    to(good)
                }
            }
        }.connect()
        assertEquals(listOf(RouteKind.RELAY to RouteFailureStage.CERTIFICATE), seen.map { it.route to it.stage })
    }

    @Test
    fun routeFailureRecordsFixedAndAutoMode() {
        // 自动：前两条失败、第三条连上，失败的两条仍然上报，选路结果不变
        val good = home()
        val c = connector(listOf(lan, relay, tail)) { if (it == tail.host) to(good) else throw ConnectException("refused") }
        c.connect()
        assertEquals(RouteKind.TAILSCALE, c.status(TestPki.HOST, 13080).route)
        assertEquals(listOf(RouteKind.LAN, RouteKind.RELAY).map { it to RoutePreference.AUTO }, seen.map { it.route to it.preference })
        assertTrue("mode=auto" in RouteFailureText.breadcrumbs(seen[0], wifi) && "preference=auto" in RouteFailureText.breadcrumbs(seen[0], wifi))

        val fixed = RouteFailureText.breadcrumbs(relayFailure { throw ConnectException("refused") }, wifi)
        assertTrue("mode=fixed" in fixed && "preference=relay" in fixed, "$fixed")

        // 固定的路线没有地址：没有拨号也要上报
        seen.clear()
        val e = assertFailsWith<RouteException> { connector(listOf(lan), RoutePreference.RELAY) { error("不该拨号") }.connect() }
        assertEquals(mapOf(RouteKind.RELAY to RouteFailure.UNAVAILABLE), e.failures)
        assertEquals(RouteFailureInfo(RouteKind.RELAY, RoutePreference.RELAY, RouteFailure.UNAVAILABLE, RouteFailureStage.UNAVAILABLE, emptyList(), "", 0), seen.single())

        // 回调抛异常不影响选路：换下一条、失败原因与状态都照旧
        val broken = HomeConnector({ _, _ -> HomeTarget(listOf(lan, relay, tail), false) }, TestPki.trust, { _, _, _ -> throw ConnectException() }, { _, _, _ -> to(good) }, onRouteFailure = { _, _, _ -> error("坏了") })
        opened += broken.connect()
        assertEquals(RouteStatus(RouteStatus.Phase.CONNECTED, RouteKind.TAILSCALE), broken.status(TestPki.HOST, 13080))
        broken.setPreference(RoutePreference.RELAY)
        assertEquals(mapOf(RouteKind.RELAY to RouteFailure.REFUSED), assertFailsWith<RouteException> { broken.connect() }.failures)
    }

    @Test
    fun routeFailureMasksAddressesAndCredentials() {
        val pem = "-----BEGIN PRIVATE KEY-----\nUEVNQk9EWQ==\n-----END PRIVATE KEY-----"
        val secrets = mapOf(
            "请求主机" to "failed for HOME.test:13080 now", "路线主机" to "dial relaybox:13080 now", "路线域名" to "host relay.example.net now",
            "子域名" to "host a.home.test now", "别的域名" to "names [other.example.org] now",
            "IPv4" to "connect /203.0.113.10:13080 now", "IPv4 句尾" to "via 203.0.113.10. now",
            "Android 拨号失败" to "failed to connect to x.example.net/203.0.113.10 (port 13080) from /10.0.0.2 (port 41234) after 12000ms now",
            "IPv6 带端口" to "connect /[2001:db8::1]:13080 now", "IPv6" to "connect 2001:db8::1 now", "完整 IPv6" to "x/2001:db8:0:0:0:0:0:1:13080 now",
            "IPv6 带网卡" to "from fe80::1%wlan0 now", "映射地址" to "via ::ffff:203.0.113.10 now", "冒号之后的 IPv6" to "addr:2001:db8::1 now",
            "网址" to "GET https://home.test:13080/s/chat?token=TOKEN1 now", "ws 网址" to "open wss://user:PASS1@home.test/path now",
            "token" to "x token=TOKEN1 now", "登记码" to "x enroll=ENROLL1 now",
            "Cookie" to "Cookie: a=COOKIE1; b=COOKIE2\nnow", "Set-Cookie" to "set-cookie: x=COOKIE1; Path=/\nnow",
            "会话 Cookie" to "bad __Host-dsh_gw_session=COOKIE1; now", "带引号的会话" to "bad my_session=\"COOKIE1 COOKIE2\" now",
            "PEM" to "key $pem now", "Authorization" to "Authorization: Bearer TOKEN1 now",
        )
        val forbidden = Regex("(?i)home\\.test|relaybox|example|203\\.0|10\\.0\\.0|2001|db8|fe80|ffff|13080|41234|TOKEN1|PASS1|ENROLL1|COOKIE\\d|UEVN|PRIVATE KEY|://|wlan0|chat")
        for ((name, raw) in secrets) {
            val clean = RouteFailureText.sanitizeMessage(raw, TestPki.HOST, "relaybox")
            assertNull(forbidden.find(clean), "$name：$clean")
            assertTrue(clean.endsWith("now") && "\n" !in clean, "$name：后面的内容还在，而且只有一行：$clean")
        }
        assertEquals("[pem]", RouteFailureText.sanitizeMessage(pem.substringBefore("-----END"), TestPki.HOST, "relaybox"), "被截断的 PEM")
        // 有用的内容要留下
        for (useful in listOf(
            "java.security.cert.CertPathValidatorException: Trust anchor for certification path not found.", "isConnected failed: ECONNREFUSED (Connection refused)",
            "error:10000410:SSL routines:OPENSSL_internal:SSLV3_ALERT_HANDSHAKE_FAILURE", "at 12:34:56 TLSv1.3 failed",
        )) assertEquals(useful, RouteFailureText.sanitizeMessage(useful, TestPki.HOST, "relaybox"))

        // 从选路出来就已经脱敏；原因在内层异常里也要带上
        val i = relayFailure { throw IOException(null, ConnectException("${relay.host}/203.0.113.10:13080 via ${TestPki.HOST} Cookie: a=COOKIE1")) }
        assertEquals(listOf("IOException", "ConnectException"), i.exceptionTypes)
        assertEquals("[host]/[ip] via [host] Cookie: ***", i.message)
        val report = assertNotNull(RouteFailureDiagnostics().accept(i, wifi))
        assertNull(forbidden.find(report.toString()), "$report")
    }

    @Test
    fun routeFailureDiagnosticsDisabledDoesNothing() {
        var on = false
        val d = RouteFailureDiagnostics(enabled = { on }, cap = 2)
        repeat(5) { assertNull(d.accept(info(type = "E$it"), wifi)) }
        on = true
        // 没启用时的失败既不占名额，也不算已经报过
        assertNotNull(d.accept(info(type = "E0"), wifi))
        assertNotNull(d.accept(info(type = "E1"), wifi))
        on = false
        assertNull(d.accept(info(type = "E2"), wifi))
    }

    @Test
    fun routeFailureReportStableTitleBreadcrumbsCapAndDedup() {
        val d = RouteFailureDiagnostics()
        val r = assertNotNull(d.accept(info(), RouteFailureFacts("cellular", true, "NEEDS_KEY")))
        assertEquals("路线连接失败（relay，tls）", r.message)
        assertEquals(
            listOf(
                "route=relay", "mode=fixed", "preference=relay", "failure=other", "stage=tls", "exception_chain=SSLHandshakeException > EOFException", "error=closed",
                "elapsed_ms=87", "dial_ms=40", "tls_ms=47", "network=cellular", "system_vpn=true", "tailnet=NEEDS_KEY",
            ),
            r.breadcrumbs,
        )
        // 标题不随耗时与异常变化；同一类只报一次
        assertNull(d.accept(info(elapsedMs = 912), RouteFailureFacts("cellular", false, "CONNECTED")))
        d.reset()
        val later = assertNotNull(d.accept(info(elapsedMs = 912, dialMs = -5), wifi))
        assertEquals(r.message, later.message)
        assertTrue("dial_ms=0" in later.breadcrumbs, "$later")
        for (route in RouteKind.entries) for (stage in RouteFailureStage.entries)
            assertTrue(RouteFailureText.title(info(route, stage)).none { it.isDigit() })

        // 五项里任一项不同就算另一类
        d.reset()
        val kinds = listOf(info() to wifi, info(route = RouteKind.LAN) to wifi, info(stage = RouteFailureStage.TCP) to wifi, info(failure = RouteFailure.REFUSED) to wifi, info(type = "SSLException") to wifi, info() to wifi.copy(networkType = "none"))
        assertEquals(6, kinds.count { (i, f) -> d.accept(i, f) != null })
        assertEquals(0, kinds.count { (i, f) -> d.accept(i, f) != null })
        // 总数到 16 为止，重置后重新计
        assertEquals(10, (1..40).count { d.accept(info(type = "E$it"), wifi) != null })
        d.reset()
        assertEquals(16, (1..40).count { d.accept(info(type = "E$it"), wifi) != null })

        val long = RouteFailureText.breadcrumbs(info().copy(message = "x".repeat(5_000)), wifi)
        assertTrue(long.all { it.toByteArray().size <= DiagLimits.MAX_BREADCRUMB_BYTES })
    }

    @Test
    fun routeFailureReportsOnlyDshPort() {
        val keys = SoftKeys()
        val gateway = FakeGateway(keys).also { opened += it }
        val dir = Files.createTempDirectory("route-failure")
        try {
            val identity = DeviceIdentity(dir, keys, SoftVault())
            val reachable = java.util.concurrent.atomic.AtomicBoolean(true)
            val dialed = CopyOnWriteArrayList<Int>()
            val dial = { _: String, port: Int, _: Int ->
                dialed += port
                if (reachable.get()) Socket("127.0.0.1", gateway.server.port) else throw ConnectException("refused")
            }
            val diagnostics = RouteFailureDiagnostics()
            val reports = CopyOnWriteArrayList<RouteFailureReport>()
            var now = 1_800_000_000_000L
            gateway.now = { now }
            val access = HomeAccess(
                dir, identity, TlsTrust(listOf(TestPki.homeRoot), identity::keyManager, TestPki.systemFactory), dial, dial, clock = { now }, sleep = { now += it },
                onRouteFailure = { _, port, info -> assertEquals(13080, port); diagnostics.accept(info, wifi)?.let { reports += it } },
            )
            access.bind("dsh1;origin=https://${TestPki.HOST}:18791;lan=${lan.host}:18791;relay=203.0.113.10:18791;enroll=${gateway.token}").run { request {}; finish() }
            reachable.set(false)
            dialed.clear()
            val connector = access.connector(DirectConnector({ _, _ -> error("不该走这里") }))
            // 发现、更新与诊断上报都走 18791
            repeat(2) { assertFailsWith<RouteException> { connector.open(TestPki.HOST, 18791, true, 1_000) } }
            assertEquals(setOf(18791), dialed.toSet())
            assertEquals(emptyList(), reports.toList())
            // 之后 dsh 的同类失败照常各报一次
            val e = assertFailsWith<RouteException> { connector.open(TestPki.HOST, 13080, true, 1_000) }
            assertTrue(e.failures.size >= 2, "${e.failures}")
            assertEquals(e.failures.keys.map { "路线连接失败（${it.name.lowercase()}，tcp）" }.toSet(), reports.map { it.message }.toSet())
            assertEquals(e.failures.size, reports.size)
            repeat(2) { assertFailsWith<RouteException> { connector.open(TestPki.HOST, 13080, true, 1_000) } }
            assertEquals(e.failures.size, reports.size)
        } finally {
            dir.toFile().deleteRecursively()
        }
    }

    @Test
    fun routeFailureDiagnosticsIsThreadSafe() {
        val d = RouteFailureDiagnostics()
        val workers = 8
        val pool = Executors.newFixedThreadPool(workers)
        val barrier = CyclicBarrier(workers)
        try {
            repeat(500) { round ->
                d.reset()
                // 前 12 类大家都报，后面每个线程各报各的
                val accepted = pool.invokeAll(List(workers) { w ->
                    Callable {
                        barrier.await(10, TimeUnit.SECONDS)
                        (0 until 24).mapNotNull { n -> (if (n < 12) "E$n" else "E$w-$n").takeIf { d.accept(info(type = it), wifi) != null } }
                    }
                }).flatMap { it.get() }
                assertEquals(accepted.distinct(), accepted, "第 $round 轮有重复上报")
                assertEquals(16, accepted.size, "第 $round 轮")
            }
        } finally {
            pool.shutdownNow()
        }

        // 多条连接同时失败
        val reports = CopyOnWriteArrayList<RouteFailureReport>()
        d.reset()
        val c = HomeConnector({ _, _ -> HomeTarget(listOf(relay), false) }, TestPki.trust, { _, _, _ -> throw ConnectException("refused") }, { _, _, _ -> error("") },
            onRouteFailure = { _, _, i -> d.accept(i, wifi)?.let { reports += it } })
        val callers = Executors.newFixedThreadPool(workers)
        callers.invokeAll(List(40) { Callable { assertFailsWith<RouteException> { c.connect() } } }).forEach { it.get() }
        callers.shutdown()
        assertEquals(1, reports.size)
    }
}
