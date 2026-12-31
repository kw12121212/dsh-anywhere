package work.keepwriting.core

import java.nio.file.Files
import java.nio.file.Path
import kotlin.io.path.readText
import kotlin.io.path.writeText
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import work.keepwriting.core.TestNetwork.Companion.REFUSE

/** 发现内容、缓存与网关答复（home-route-selection 的 discovery-cache、answers-end-routing）。 */
class HomeDirectoryTest {
    private val config = ServiceConfig.parse("dsh1;origin=https://${TestPki.HOST}:18791;lan=192.168.77.1:18791;relay=203.0.113.10:18791").config
    private val dir: Path = Files.createTempDirectory("discovery")
    private val servers = mutableListOf<TestHome>()
    private var now = 1_000_000L
    private val net = TestNetwork()

    @AfterTest
    fun tearDown() {
        servers.forEach { it.close() }
        dir.toFile().deleteRecursively()
    }

    private fun service(url: String, port: Int, lan: String = "192.168.77.1") =
        """{"url":"$url","auth":"mtls","routes":[{"kind":"lan","dial":"$lan:$port"},{"kind":"relay","dial":"203.0.113.10:$port"},{"kind":"carrier-pigeon","dial":"x"},{"kind":"tailscale","dial":"${TestPki.HOST}:$port"}]}"""

    private fun document(
        schema: String = "dsh-discovery/1",
        dsh: String = service("https://${TestPki.HOST}:13080", 13080),
        updates: String = service("https://${TestPki.HOST}:18791/dsh-updates/", 18791),
        diagnostics: String = service("https://${TestPki.HOST}:18791/api/diagnostics/reports", 18791),
    ) = """{"schema":"$schema","generated_at":"2026-12-22T00:00:00Z","cache_ttl_seconds":300,"future":1,"services":{"dsh":$dsh,"updates":$updates,"diagnostics":$diagnostics}}"""

    private fun server(respond: (String) -> String) = TestHome(respond = respond).also { servers += it }
    private fun directory(c: ServiceConfig = config) = HomeDirectory(c, dir, TestPki.trust, net.dial, net.dial, RouteTimings(deadlineMs = 2_000)) { now }

    @Test
    fun parsesAndIgnoresUnknownRouteKinds() {
        val d = assertNotNull(Discovery.parse(document(), config))
        assertEquals("https://home.test:13080", d.dsh.url)
        assertEquals(listOf(Route(RouteKind.LAN, "192.168.77.1", 13080), Route(RouteKind.RELAY, "203.0.113.10", 13080), Route(RouteKind.TAILSCALE, TestPki.HOST, 13080)), d.dsh.routes)
        assertEquals("https://home.test:18791/dsh-updates/", d.updates.url)
    }

    @Test
    fun rejectsWholeDocument() {
        for ((name, text) in mapOf(
            "不是 JSON" to "<html>", "版本不符" to document(schema = "dsh-discovery/2"), "缺服务" to document().replace("\"updates\"", "\"other\""),
            "别的主机名" to document(dsh = service("https://evil.test:13080", 13080)), "更新指向别处" to document(updates = service("https://evil.test:18791/dsh-updates/", 18791)),
            "http 地址" to document(dsh = service("http://${TestPki.HOST}:13080", 13080)), "带账号" to document(dsh = service("https://u@${TestPki.HOST}:13080", 13080)),
            "带查询" to document(dsh = service("https://${TestPki.HOST}:13080/?token=1", 13080)), "路线地址不合法" to document(dsh = service("https://${TestPki.HOST}:13080", 99999)),
            "路线是回环" to document(dsh = service("https://${TestPki.HOST}:13080", 13080, lan = "127.0.0.1")),
            "没有路线" to document(dsh = """{"url":"https://${TestPki.HOST}:13080","auth":"x","routes":[]}"""),
            "更新与诊断同端口但路线不同" to document(diagnostics = service("https://${TestPki.HOST}:18791/api/diagnostics/reports", 18791, lan = "192.168.0.9")),
            "dsh 与发现共用端口" to document(dsh = service("https://${TestPki.HOST}:18791", 18791)),
        )) assertNull(Discovery.parse(text, config), name)
    }

    @Test
    fun cacheLifecycle() {
        val seen = mutableListOf<String>()
        var reply = TestHome.ok(document(), "ETag: W/\"v1\"\r\n")
        val home = server { seen += it; reply }
        net.behaviour = { home }
        val d = directory()
        assertNull(d.cached())
        val first = d.discover()
        assertEquals(DiscoveryResult.Source.FETCHED, first.source)
        assertTrue(seen.single().startsWith("GET /api/discovery/v1 HTTP/1.1\r\nHost: home.test:18791\r\n"), seen.single())

        now += 299_000
        assertEquals(DiscoveryResult.Source.CACHE, d.discover().source)
        assertEquals(1, seen.size, "300 秒内不应再请求")

        now += 2_000
        reply = TestHome.response(304, "")
        val renewed = d.discover()
        assertEquals(DiscoveryResult.Source.FETCHED, renewed.source)
        assertEquals(now, renewed.fetchedAtMs)
        assertTrue("If-None-Match: W/\"v1\"" in seen.last())
        assertEquals(DiscoveryResult.Source.CACHE, d.discover().source)

        // 过期且连不上：继续用旧内容，并说明是缓存
        now += 301_000
        net.behaviour = { REFUSE }
        val stale = d.discover()
        assertEquals(DiscoveryResult.Source.STALE_CACHE, stale.source)
        assertEquals(renewed.fetchedAtMs, stale.fetchedAtMs)
        assertNotNull(stale.failure)
        assertEquals(first.discovery, stale.discovery)

        // 重启后缓存仍在；换配置即作废；损坏按没有处理
        assertEquals(first.discovery, assertNotNull(directory().cached()).discovery)
        assertNull(directory(ServiceConfig.parse("dsh1;origin=https://${TestPki.HOST}:18791").config).cached())
        dir.resolve(HomeDirectory.CACHE_FILE).let { it.writeText(it.readText().dropLast(20)) }
        assertNull(directory().cached())
        assertFailsWith<RouteException> { directory().discover() }
    }

    @Test
    fun badDocumentKeepsCache() {
        var reply = TestHome.ok(document())
        val home = server { reply }
        net.behaviour = { home }
        val d = directory()
        d.discover()
        for (bad in listOf(TestHome.ok(document(dsh = service("https://evil.test:13080", 13080))), TestHome.response(500, "x"), TestHome.ok(document() + " ".repeat(70_000)), TestHome.response(302, "", "Location: https://evil.test/\r\n"))) {
            now += 301_000
            reply = bad
            val r = d.discover()
            assertEquals(DiscoveryResult.Source.STALE_CACHE, r.source)
            assertEquals("https://home.test:13080", r.discovery.dsh.url)
        }
        assertEquals("https://home.test:13080", assertNotNull(directory().cached()).discovery.dsh.url)
    }

    @Test
    fun forceRefreshIgnoresFreshness() {
        var n = 0
        val home = server { n++; TestHome.ok(document()) }
        net.behaviour = { home }
        val d = directory()
        d.discover()
        d.discover(force = true)
        assertEquals(2, n)
    }

    @Test
    fun revokedDeviceStopsAndIsNamed() {
        val home = server { TestHome.response(403, """{"ok":false,"code":"device_revoked","error":"回家重新绑定"}""") }
        net.behaviour = { if (it == "192.168.77.1") REFUSE else home }
        val e = assertFailsWith<GatewayException> { directory().discover() }
        assertEquals(GatewayError.Code.DEVICE_REVOKED, e.error.code)
        assertTrue(e.error.needsRebinding)
        assertEquals(1, home.requests.size, "收到答复后不应换路重发")
        assertEquals(0, net.dialed(TestPki.HOST))
    }

    @Test
    fun servicesUseTheirOwnTrustAndRoutes() {
        // 发现、更新经 Tailscale 认系统证书；dsh 经 Tailscale 仍只认家里根证书
        val public = TestHome(TestPki.publicLeaf) { TestHome.ok(document()) }.also { servers += it }
        net.behaviour = { if (it == TestPki.HOST) public else REFUSE }
        val d = directory()
        assertFailsWith<RouteException> { HttpSocket(d.connector).request("GET", "https://${TestPki.HOST}:13080/") }
        d.discover()
        assertEquals("", public.clientCertificates.single(), "系统信任的连接不应出示设备证书")
        assertEquals(200, HttpSocket(d.connector).request("GET", "https://${TestPki.HOST}:18791/dsh-updates/latest.json").status)
        val e = assertFailsWith<RouteException> { HttpSocket(d.connector).request("GET", "https://${TestPki.HOST}:13080/") }
        assertEquals(RouteKind.TAILSCALE, e.untrusted)
        assertFailsWith<RouteException> { HttpSocket(d.connector).request("GET", "https://evil.test:13080/") }
    }

    @Test
    fun configAddressWinsAndDiscoveryFillsGaps() {
        val partial = ServiceConfig.parse("dsh1;origin=https://${TestPki.HOST}:18791;lan=192.168.0.9:18791").config
        val home = server { TestHome.ok(document()) }
        net.behaviour = { if (it == "192.168.0.9") home else REFUSE }
        val d = directory(partial)
        d.discover()
        net.behaviour = { if (it == "203.0.113.10") home else REFUSE }
        d.connector.networkChanged()
        d.discover(force = true)
        assertEquals(0, net.dialed("192.168.77.1"), "发现端口的局域网地址以配置为准")
        assertTrue(net.dialed("203.0.113.10") > 0, "配置没写公网中转时，用发现内容补上")
    }

    @Test
    fun gatewayErrors() {
        fun of(status: Int, body: String, vararg h: Pair<String, String>) = GatewayError.of(HttpSocket.Response(status, h.toList(), body.toByteArray()))
        fun json(code: String) = """{"ok":false,"code":"$code","error":"说明"}"""
        for ((code, want) in mapOf(
            "login_required" to GatewayError.Code.LOGIN_REQUIRED, "invalid_code" to GatewayError.Code.INVALID_CODE, "device_revoked" to GatewayError.Code.DEVICE_REVOKED,
            "device_expired" to GatewayError.Code.DEVICE_EXPIRED, "device_unknown" to GatewayError.Code.DEVICE_UNKNOWN, "device_certificate_required" to GatewayError.Code.DEVICE_CERTIFICATE_REQUIRED,
            "too_many_attempts" to GatewayError.Code.THROTTLED, "too_many_requests" to GatewayError.Code.THROTTLED,
            "upstream_unavailable" to GatewayError.Code.UNAVAILABLE, "state_unavailable" to GatewayError.Code.UNAVAILABLE, "device_list_unavailable" to GatewayError.Code.UNAVAILABLE,
        )) assertEquals(want, of(403, json(code))?.code, code)
        assertEquals(42, of(429, json("too_many_attempts"), "retry-after" to "42")?.retryAfterSeconds)
        assertNull(of(429, json("too_many_attempts"), "Retry-After" to "soon")?.retryAfterSeconds)
        assertEquals(setOf(GatewayError.Code.DEVICE_REVOKED, GatewayError.Code.DEVICE_EXPIRED, GatewayError.Code.DEVICE_UNKNOWN, GatewayError.Code.DEVICE_CERTIFICATE_REQUIRED), GatewayError.Code.entries.filter { GatewayError(it, null).needsRebinding }.toSet())
        for (x in listOf(of(200, json("login_required")), of(401, json("something_new")), of(401, "unauthorized"), of(401, """{"code":"login_required"}"""), of(401, """{"ok":true,"code":"login_required"}"""), of(401, ""))) assertNull(x)
    }
}
