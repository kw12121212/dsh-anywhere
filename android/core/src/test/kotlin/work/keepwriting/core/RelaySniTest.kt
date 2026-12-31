package work.keepwriting.core

import java.net.Socket
import java.nio.file.Files
import java.security.KeyStore
import java.security.Security
import java.util.concurrent.CopyOnWriteArrayList
import javax.net.ssl.SSLSocket
import javax.net.ssl.X509KeyManager
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotSame
import kotlin.test.assertSame
import kotlin.test.assertTrue
import org.conscrypt.Conscrypt

/**
 * 公网中转不发 SNI，主机名与证书照样核对。每条都用两种客户端 TLS 库各跑一遍：JDK 自带的，以及 Android 用的 Conscrypt——
 * 后者忽略空的 serverNames，只在 JDK 上测会假绿。与桌面端的 relay-sni.test.ts 对应。
 */
// [req:home-route-selection#relay-omits-sni]
class RelaySniTest {
    private enum class Library { JDK, CONSCRYPT }

    private val lan = Route(RouteKind.LAN, "192.168.77.1", 13080)
    private val relay = Route(RouteKind.RELAY, "203.0.113.10", 13080)
    private val tail = Route(RouteKind.TAILSCALE, TestPki.HOST, 13080)
    private val opened = CopyOnWriteArrayList<AutoCloseable>()

    /** 其他测试也用的证书与密钥先用 JDK 建好，不让它们在换库期间生成。 */
    @BeforeTest
    fun prepare() { TestPki.trust.home; TestPki.trust.system; TestPki.newDevice() }

    @AfterTest
    fun tearDown() = opened.forEach { runCatching { it.close() } }

    private fun <T : AutoCloseable> T.tracked() = also { opened += it }

    /** 服务端必须在 [prepare] 里建：换库之后再建，它也会变成 Conscrypt，读不出客户端发来的 SNI。[TlsTrust] 反过来，要在 [check] 里新建。 */
    private fun <S> onEachLibrary(prepare: () -> S, check: (Library, S) -> Unit) {
        for (library in Library.entries) {
            val servers = prepare()
            if (library == Library.JDK) { check(library, servers); continue }
            val provider = Conscrypt.newProvider()
            check(Security.insertProviderAt(provider, 1) == 1)
            try { check(library, servers) } finally { Security.removeProvider(provider.name) }
        }
    }

    private fun trust() = TlsTrust(listOf(TestPki.homeRoot, TestPki.backupRoot), TestPki.deviceKey, TestPki.newSystemFactory())

    private fun connector(route: Route, home: TestHome, system: Boolean = false, trust: TlsTrust = trust()): HomeConnector {
        val dial = { _: String, _: Int, _: Int -> Socket("127.0.0.1", home.port) }
        return HomeConnector({ _, _ -> HomeTarget(listOf(route), system) }, trust, dial, dial)
    }

    private fun Connector.connect(library: Library): Socket = open(TestPki.HOST, 13080, true, 5_000).tracked().also {
        assertEquals(library == Library.CONSCRYPT, Conscrypt.isConscrypt(it as SSLSocket), "客户端没有用 $library")
    }

    /** 服务端比客户端晚一点完成握手，等它记下来。 */
    private fun TestHome.handshakes(count: Int): List<List<String>> {
        val deadline = System.nanoTime() + 5_000_000_000
        while (sni.size < count && System.nanoTime() < deadline) Thread.sleep(2)
        return sni.toList()
    }

    private val none = emptyList<String>()
    private val canonical = listOf(TestPki.HOST)

    @Test
    fun `relay route omits sni and still verifies home hostname and device certificate`() =
        onEachLibrary({ listOf(TestPki.homeLeaf, TestPki.backupLeaf).map { TestHome(it).tracked() } }) { library, homes ->
            for (home in homes) {
                val c = connector(relay, home)
                // 第二次可能恢复 TLS 会话
                repeat(2) {
                    c.connect(library)
                    assertEquals("hi", HttpSocket(c).request("GET", "https://${TestPki.HOST}:13080/").bodyText())
                }
                assertEquals(List(4) { none }, home.handshakes(4), "$library：握手四次，都没有 SNI")
                assertEquals(setOf("CN=device"), home.clientCertificates.toSet(), "$library")
                assertEquals(RouteKind.RELAY, c.status(TestPki.HOST, 13080).route)
            }
        }

    @Test
    fun `relay route rejects wrong hostname and wrong ca without sni`() =
        onEachLibrary({ mapOf("主机名不对" to TestPki.wrongHostLeaf, "签发者不对" to TestPki.publicLeaf).mapValues { TestHome(it.value).tracked() } }) { library, homes ->
            for ((name, home) in homes) {
                var info: RouteFailureInfo? = null
                val dial = { _: String, _: Int, _: Int -> Socket("127.0.0.1", home.port) }
                val c = HomeConnector({ _, _ -> HomeTarget(listOf(relay), false) }, trust(), dial, dial, onRouteFailure = { _, _, i -> info = i })
                val e = assertFailsWith<RouteException>("$library：$name") { HttpSocket(c).request("GET", "https://${TestPki.HOST}:13080/") }
                assertEquals(RouteKind.RELAY to mapOf(RouteKind.RELAY to RouteFailure.UNTRUSTED), e.untrusted to e.failures, "$library：$name")
                assertEquals(RouteFailureStage.CERTIFICATE, info?.stage)
                assertEquals(1, home.accepted, "确实连到了服务端")
                assertEquals(0, home.requests.size, "$library：$name，不应发送请求")
            }
        }

    @Test
    fun `relay route succeeds when server rejects sni`() =
        onEachLibrary({ TestHome(rejectSni = true).tracked() }) { library, home ->
            assertEquals("hi", HttpSocket(connector(relay, home)).request("GET", "https://${TestPki.HOST}:13080/").bodyText())
            assertEquals(listOf(none), home.handshakes(1), "$library")
            // 带 SNI 的路线在这台服务端上连不上，说明它真的在拒绝
            assertEquals(mapOf(RouteKind.LAN to RouteFailure.OTHER), assertFailsWith<RouteException> { connector(lan, home).connect(library) }.failures)
        }

    @Test
    fun `lan and tailscale routes still send canonical sni`() =
        onEachLibrary({ List(2) { TestHome().tracked() } + TestHome(TestPki.publicLeaf).tracked() }) { library, (atLan, atTail, atPublic) ->
            connector(lan, atLan).connect(library)
            connector(tail, atTail).connect(library)
            connector(tail, atPublic, system = true).connect(library)
            for (home in listOf(atLan, atTail, atPublic)) assertEquals(listOf(canonical), home.handshakes(1), "$library")
            assertEquals(listOf("CN=device", "CN=device", ""), listOf(atLan, atTail, atPublic).flatMap { it.clientCertificates })
        }

    private fun measure(home: TestHome, route: Route): SpeedTestResult {
        val t = HomeSpeedTest({ SpeedTestTarget(TestPki.HOST, 13080, listOf(route)) }, { true }, trust(), { _, _ -> Socket("127.0.0.1", home.port) })
        assertTrue(t.start())
        val deadline = System.nanoTime() + 15_000_000_000
        while (t.state().phase != SpeedTestState.Phase.DONE) { check(System.nanoTime() < deadline) { "测速没有结束" }; Thread.sleep(2) }
        return t.state().results.single().also { t.reset() }
    }

    @Test
    fun `relay speed test probe omits sni and verifies home hostname`() {
        val page = "<form method=\"post\" action=\"/__gw/login\"><input id=\"code\" name=\"code\"></form>"
        val answer = "HTTP/1.1 200 X\r\nContent-Type: text/html\r\nContent-Length: ${page.length}\r\n\r\n$page"
        fun home(leaf: KeyStore) = TestHome(leaf, persistent = true) { answer }.tracked()
        onEachLibrary({ listOf(TestPki.homeLeaf, TestPki.homeLeaf, TestPki.homeLeaf, TestPki.wrongHostLeaf).map(::home) }) { library, (atRelay, atLan, atTail, impostor) ->
            for ((home, route, want) in listOf(Triple(atRelay, relay, none), Triple(atLan, lan, canonical), Triple(atTail, tail, canonical))) {
                val r = measure(home, route)
                assertTrue(r is SpeedTestResult.Success, "$library：$r")
                assertEquals(listOf(want), home.handshakes(1), "$library：${route.kind}")
                assertEquals(listOf("CN=device"), home.clientCertificates.toList())
            }
            assertEquals(SpeedTestResult.Failed(RouteKind.RELAY, RouteFailure.UNTRUSTED), measure(impostor, relay), "$library")
            assertEquals(1 to 0, impostor.accepted to impostor.requests.size)
        }
    }

    @Test
    fun `relay discovery target omits sni too`() {
        val config = ServiceConfig.parse("dsh1;origin=https://${TestPki.HOST}:18791;lan=${lan.host}:18791;relay=${relay.host}:18791").config
        fun service(port: Int) = """{"url":"https://${TestPki.HOST}:$port","routes":[{"kind":"relay","dial":"${relay.host}:$port"}]}"""
        val document = """{"schema":"dsh-discovery/1","services":{"dsh":${service(13080)},"updates":${service(18791)},"diagnostics":${service(18791)}}}"""
        onEachLibrary({ TestHome { TestHome.ok(document) }.tracked() }) { library, home ->
            val dir = Files.createTempDirectory("relay-sni")
            try {
                val net = TestNetwork().apply { behaviour = { if (it == relay.host) home else TestNetwork.REFUSE } }
                val directory = HomeDirectory(config, dir, trust(), net.dial, net.dial)
                assertEquals(DiscoveryResult.Source.FETCHED, directory.discover().source)
                // 更新与诊断走同一个入口
                directory.connector.open(TestPki.HOST, 18791, true, 5_000).tracked()
                assertEquals(RouteKind.RELAY, directory.connector.status(TestPki.HOST, 18791).route)
                assertEquals(listOf(none, none), home.handshakes(2), "$library")
            } finally {
                dir.toFile().deleteRecursively()
            }
        }
    }

    /** 登记没有中转这条路：本机登记走局域网，远程登记走 tailnet。 */
    @Test
    fun `enrollment still sends canonical sni`() =
        onEachLibrary({ SoftKeys().let { Phone(FakeGateway(it).tracked(), it) } }) { library, phone ->
            try {
                val trust = TlsTrust(listOf(TestPki.homeRoot), phone.identity::keyManager)
                phone.enrollment(t = trust).request {}
                phone.enrollment(phone.remoteConfig, trust).request {}
                // 本机一次；远程预检、提交各一次
                assertEquals(List(3) { canonical }, phone.gateway.server.handshakes(3), "$library")
                assertEquals(listOf("192.168.77.1" to 13082) to setOf(TestPki.HOST to 13083), phone.dials.toList() to phone.tailnetDials.toSet())
            } finally {
                phone.dispose()
            }
        }

    @Test
    fun `bound factory is kept per hostname and device certificate`() {
        var key: X509KeyManager? = null
        val t = TlsTrust(listOf(TestPki.homeRoot), { key })
        val first = t.boundHome(TestPki.HOST)
        assertSame(first, t.boundHome("HOME.test"))
        assertNotSame(first, t.home)
        assertNotSame(first, t.boundHome("other.test"))
        assertSame(first, t.boundHome(TestPki.HOST))
        key = TestPki.deviceKey
        val second = t.boundHome(TestPki.HOST)
        assertNotSame(first, second)
        assertSame(second, t.boundHome(TestPki.HOST))
    }
}
