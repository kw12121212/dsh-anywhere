package work.keepwriting.core

import java.net.Socket
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** 绑定家里电脑后的使用（phone-home-access）：真实 TLS，假网关按 tools/dsh-authgw 的规则应答。 */
class HomeAccessTest {
    private val keys = SoftKeys()
    private val gateway = FakeGateway(keys).also { it.discovery = { document() } }
    private val vault = SoftVault()
    private val dir = Files.createTempDirectory("home-access")
    private var now = 1_800_000_000_000L
    /** 拨往各主机的结果：true 接到家里。 */
    @Volatile private var reachable: (String) -> Boolean = { true }
    private val dials = CopyOnWriteArrayList<String>()
    private val routes = CopyOnWriteArrayList<RouteStatus>()
    private val lan = "192.168.0.122"
    private val relay = "203.0.113.10"
    private val line = "dsh1;origin=https://${TestPki.HOST}:18791;lan=$lan:18791;relay=$relay:18791"
    private val code = "$line;enroll=${gateway.token}"
    private val url = "https://${TestPki.HOST}:13080/api/bot"

    init { gateway.now = { now } }

    @AfterTest
    fun tearDown() = gateway.close()

    private fun service(path: String, port: Int) =
        """{"url":"https://${TestPki.HOST}:$port$path","routes":[{"kind":"lan","dial":"$lan:$port"},{"kind":"relay","dial":"$relay:$port"},{"kind":"tailscale","dial":"${TestPki.HOST}:$port"}]}"""

    private fun document(dshPort: Int = 13080) = TestHome.ok(
        """{"schema":"dsh-discovery/1","services":{"dsh":${service("", dshPort)},"updates":${service("/dsh-updates/", 18791)},"diagnostics":${service("/api/diagnostics/reports", 18791)}}}""",
    )

    private fun dial(host: String, port: Int, @Suppress("UNUSED_PARAMETER") timeoutMs: Int): Socket {
        dials += "$host:$port"
        if (!reachable(host)) throw java.net.ConnectException("refused")
        return Socket("127.0.0.1", gateway.server.port)
    }

    private fun phone(roots: Boolean = true): HomeAccess {
        val identity = DeviceIdentity(dir, keys, vault)
        val trust = if (roots) TlsTrust(listOf(TestPki.homeRoot), identity::keyManager, TestPki.systemFactory) else null
        return HomeAccess(dir, identity, trust, ::dial, ::dial, onRoute = { routes += it }, clock = { now }, sleep = { now += it })
    }

    private fun HomeAccess.bound(text: String = code) = also { bind(text).run { request {}; finish() } }
    private fun files() = dir.toFile().walk().filter { it.isFile }.joinToString("\n") { it.readText() }
    private fun expireSession() { gateway.sessions.clear(); now += 60_000 }
    private fun get(home: HomeAccess, other: Connector = Connector { _, _, _, _ -> error("不该走这里") }): HttpSocket.Response =
        HttpSocket(home.connector(other)).request("GET", url, listOfNotNull(home.cookieFor(url)?.let { "Cookie" to it }))

    private fun Connector(open: (String, Int, Boolean, Int) -> Socket) = object : Connector {
        override fun open(host: String, port: Int, secure: Boolean, readTimeoutMs: Int) = open(host, port, secure, readTimeoutMs)
    }

    // ---- 绑定 ----

    @Test
    fun bindingLeadsStraightToAnAuthenticatedConnection() {
        val home = phone()
        assertFalse(home.bound)
        assertNull(home.dshUrl)
        val b = home.bind(code)
        var shown = ""
        b.request { shown = it }
        assertEquals(DeviceEnrollment.fingerprint(keys.issued.values.single().chain[0].publicKey.encoded), shown)
        assertFalse(home.bound, "用户确认之前不算绑定")
        b.finish()
        assertTrue(home.bound)
        assertEquals("https://${TestPki.HOST}:13080", home.dshUrl)
        assertEquals("https://${TestPki.HOST}:18791/dsh-updates/", home.updatesUrl)
        assertEquals("https://${TestPki.HOST}:18791/api/diagnostics/reports", home.diagnosticsUrl)
        assertEquals(1, vault.prompts.get(), "整个绑定只确认一次")
        assertIs<HomeAccess.CheckIn.Ready>(home.checkIn(foreground = true))
        assertEquals(200, get(home).status)
        assertEquals(1, vault.prompts.get())
        assertTrue(gateway.token !in files(), "注册码不落盘")

        val again = phone()
        assertTrue(again.bound, "重启后仍是绑定状态")
        assertEquals("https://${TestPki.HOST}:13080", again.dshUrl)
        assertIs<HomeAccess.CheckIn.Ready>(again.checkIn(foreground = true))
        assertEquals(1, vault.prompts.get())
    }

    @Test
    fun failedBindingChangesNothing() {
        val home = phone().bound()
        val before = files()
        gateway.enrollReply = { TestHome.response(403, """{"ok":false,"code":"declined","error":"x"}""") }
        assertEquals(EnrollException.Reason.DECLINED, assertFailsWith<EnrollException> { home.bind(code).request {} }.reason)
        gateway.enrollReply = null
        // 家里同意了，但用户放弃确认
        val b = home.bind(code)
        b.request {}
        vault.outcomes += VaultException.Reason.CANCELLED
        assertFailsWith<VaultException> { b.finish() }
        b.abandon()
        assertEquals(before, files())
        assertEquals(1, keys.issued.size)
        assertIs<HomeAccess.CheckIn.Ready>(home.checkIn(foreground = true))
    }

    @Test
    fun givingUpTheFirstBindingLeavesNothing() {
        val home = phone()
        val b = home.bind(code)
        b.request {}
        vault.outcomes += VaultException.Reason.CANCELLED
        assertFailsWith<VaultException> { b.finish() }
        assertFalse(home.bound)
        b.abandon()
        assertEquals("", files())
        assertEquals(0, keys.issued.size)
        assertFalse(phone().bound)
    }

    @Test
    fun cancelledConfirmationCanBeRepeated() {
        val home = phone()
        val b = home.bind(code)
        b.request {}
        vault.outcomes += VaultException.Reason.CANCELLED
        assertFailsWith<VaultException> { b.finish() }
        b.finish()
        assertTrue(home.bound)
        assertEquals(1, gateway.server.requests.count { it.startsWith("POST /enroll") })
    }

    @Test
    fun unusableTextIsRejectedBeforeAnyConnection() {
        val home = phone()
        assertEquals(ServiceConfig.ErrorCategory.NOT_DSH1, assertFailsWith<ServiceConfig.InvalidException> { home.bind("https://example.test/?token=1") }.category)
        assertEquals(HomeAccess.BindException.Reason.NO_CODE, assertFailsWith<HomeAccess.BindException> { home.bind(line) }.reason)
        assertEquals(HomeAccess.BindException.Reason.NO_ROOTS, assertFailsWith<HomeAccess.BindException> { phone(roots = false).bind(code) }.reason)
        assertEquals(0, dials.size)
        assertFalse(phone(roots = false).available)
    }

    @Test
    fun missingRootsLeaveOldWayUsable() {
        phone().bound()
        val home = phone(roots = false)
        assertFalse(home.bound)
        var used = 0
        runCatching { home.connector(Connector { _, _, _, _ -> used++; throw java.net.ConnectException() }).open(TestPki.HOST, 13080, true, 1000) }
        assertEquals(1, used)
    }

    @Test
    fun configOnlyLineUpdatesAddressesOfTheSameHome() {
        val home = phone().bound()
        val device = keys.issued.keys.toSet()
        val moved = line.replace("relay=$relay", "relay=203.0.113.99")
        home.updateAddresses(moved)
        assertEquals(moved, assertNotNull(home.config).line)
        assertEquals(device, keys.issued.keys.toSet(), "不重新登记")
        assertIs<HomeAccess.CheckIn.Ready>(home.checkIn(foreground = true))
        assertEquals(1, vault.prompts.get())
        assertEquals(HomeAccess.BindException.Reason.NO_CODE, assertFailsWith<HomeAccess.BindException> { home.updateAddresses(line.replace(TestPki.HOST, "other.test")) }.reason)
        assertEquals(moved, home.config!!.line)
    }

    // ---- 连接前检查 ----

    @Test
    fun usesLastAddressesWhenDiscoveryIsDown() {
        val home = phone().bound()
        now += 400_000
        gateway.discovery = { TestHome.response(500, "x") }
        assertIs<HomeAccess.CheckIn.Ready>(home.checkIn(foreground = true))
        assertTrue(assertNotNull(home.discovery()).source == DiscoveryResult.Source.STALE_CACHE)
        // 缓存也没了：按约定端口访问
        dir.resolve(HomeDirectory.CACHE_FILE).toFile().delete()
        val again = phone()
        assertEquals("https://${TestPki.HOST}:13080", again.dshUrl)
        assertNull(again.discovery())
        assertIs<HomeAccess.CheckIn.Ready>(again.checkIn(foreground = true))
        assertTrue("$lan:13080" in dials)
        gateway.discovery = { document(dshPort = 13443) }
        assertIs<HomeAccess.CheckIn.Ready>(again.checkIn(foreground = true))
        assertEquals("https://${TestPki.HOST}:13443", again.dshUrl, "取到发现内容后以它为准")
    }

    @Test
    fun awayUsesRelayWithoutTailscale() {
        val home = phone().bound()
        reachable = { it == relay }
        home.networkChanged()
        assertIs<HomeAccess.CheckIn.Ready>(home.checkIn(foreground = true))
        assertEquals(RouteKind.RELAY, home.route().route)
        assertEquals(RouteKind.RELAY, routes.last().route)
        reachable = { true }
        home.networkChanged()
        assertIs<HomeAccess.CheckIn.Ready>(home.checkIn(foreground = true))
        assertEquals(RouteKind.LAN, home.route().route)
    }

    @Test
    fun expiredSessionAsksOnceAndStaysQuietAfterCancel() {
        val home = phone().bound()
        expireSession()
        vault.outcomes += VaultException.Reason.CANCELLED
        assertEquals(HomeAccess.CheckIn.Confirm(HomeAccess.Why.CANCELLED), home.checkIn(foreground = true))
        assertEquals(2, vault.prompts.get())
        repeat(3) { assertEquals(HomeAccess.CheckIn.Confirm(HomeAccess.Why.CANCELLED), home.checkIn(foreground = true)) }
        assertEquals(2, vault.prompts.get(), "取消后不再自动弹出")
        home.askAgain()
        assertIs<HomeAccess.CheckIn.Ready>(home.checkIn(foreground = true))
        assertEquals(3, vault.prompts.get())
        // 下一次到期照常自动询问
        expireSession()
        assertIs<HomeAccess.CheckIn.Ready>(home.checkIn(foreground = true))
        assertEquals(4, vault.prompts.get())
    }

    @Test
    fun backgroundNeverAsks() {
        val home = phone().bound()
        expireSession()
        assertEquals(HomeAccess.CheckIn.Confirm(HomeAccess.Why.EXPIRED), home.checkIn(foreground = false))
        assertEquals(1, vault.prompts.get())
        assertIs<HomeAccess.CheckIn.Ready>(home.checkIn(foreground = true), "后台没问过，回到前台仍会自动询问")
    }

    @Test
    fun problemsAreNamed() {
        val home = phone().bound()
        expireSession()
        gateway.loginReply = TestHome.response(401, """{"ok":false,"code":"invalid_code","error":"x"}""")
        assertEquals(HomeAccess.CheckIn.Confirm(HomeAccess.Why.CODE_REJECTED), home.checkIn(foreground = true))
        gateway.loginReply = TestHome.response(429, """{"ok":false,"code":"too_many_attempts","error":"x"}""", "Retry-After: 61\r\n")
        now += 60_000
        home.askAgain()
        assertEquals(HomeAccess.CheckIn.Confirm(HomeAccess.Why.THROTTLED, 61), home.checkIn(foreground = true))
        gateway.loginReply = null
        for ((wire, want) in mapOf("device_revoked" to HomeAccess.Why.REVOKED, "device_expired" to HomeAccess.Why.CERTIFICATE_EXPIRED, "device_unknown" to HomeAccess.Why.UNKNOWN_DEVICE)) {
            gateway.deviceError = wire
            home.askAgain()
            assertEquals(HomeAccess.CheckIn.Rebind(want), home.checkIn(foreground = true))
        }
        gateway.deviceError = null
        vault.outcomes += VaultException.Reason.KEY_LOST
        home.askAgain()
        now += 60_000
        assertEquals(HomeAccess.CheckIn.Rebind(HomeAccess.Why.KEY_LOST), home.checkIn(foreground = true))
        reachable = { false }
        assertEquals(HomeAccess.CheckIn.Unreachable(ProbeFailure.Reason.REFUSED), home.checkIn(foreground = true))
        keys.issued.clear()
        now += 400_000 // 发现缓存已过期，正常会去刷新
        dials.clear()
        assertEquals(HomeAccess.CheckIn.Rebind(HomeAccess.Why.UNKNOWN_DEVICE), phone().checkIn(foreground = true))
        assertEquals(0, dials.size, "没有登记就不发起注定失败的连接")
    }

    @Test
    fun impostorIsNamedAndGetsNothing() {
        val home = phone().bound()
        TestHome(TestPki.publicLeaf).use { impostor ->
            val identity = DeviceIdentity(dir, keys, vault)
            val fooled = HomeAccess(dir, identity, TlsTrust(listOf(TestPki.homeRoot), identity::keyManager, TestPki.systemFactory), { h, _, _ ->
                if (h == lan) throw java.net.ConnectException() else Socket("127.0.0.1", impostor.port)
            }, { _, _, _ -> throw java.net.ConnectException() }, clock = { now })
            now += 400_000
            assertEquals(HomeAccess.CheckIn.Impostor(RouteKind.RELAY), fooled.checkIn(foreground = true))
            assertEquals(0, impostor.requests.size)
        }
        assertTrue(home.bound)
    }

    @Test
    fun certificateIsRenewedOnTheWay() {
        val home = phone().bound()
        val next = TestPki.reissue(keys.issued.values.single())
        gateway.renewDue = true
        gateway.renewReply = TestHome.response(500, """{"ok":false,"code":"internal","error":"x"}""")
        assertIs<HomeAccess.CheckIn.Ready>(home.checkIn(foreground = true), "换新失败不影响使用")
        gateway.renewReply = gateway.renewed(next.chain)
        assertIs<HomeAccess.CheckIn.Ready>(home.checkIn(foreground = true))
        assertEquals(next.chain[0], gateway.server.clientLeaves.last())
    }

    // ---- 使用中 ----

    @Test
    fun onlyHomeTrafficGoesHome() {
        val home = phone().bound()
        val elsewhere = CopyOnWriteArrayList<String>()
        val connector = home.connector(Connector { h, p, _, _ -> elsewhere += "$h:$p"; throw java.net.ConnectException() })
        dials.clear()
        assertFailsWith<Exception> { connector.open("example.test", 443, true, 1000) }
        assertEquals(listOf("example.test:443"), elsewhere.toList())
        assertEquals(0, dials.size)
        connector.open(TestPki.HOST.uppercase(), 13080, true, 1000).close()
        assertEquals(listOf("$lan:13080"), dials.toList())
        assertNull(home.cookieFor("https://example.test:13080/"))
        assertTrue(home.handles(url))
        assertFalse(home.handles("https://example.test:13080/"))
        assertFalse(home.handles("不是地址"))
    }

    @Test
    fun rejectionInUseIsReported() {
        val home = phone().bound()
        val cookie = home.cookieFor(url)
        fun seen(status: Int, body: String) = home.inspect(HttpSocket.Response(status, emptyList(), body.toByteArray()), cookie)
        assertFalse(seen(200, "{}"))
        assertFalse(seen(401, "unauthorized"), "dsh 自己的 401 不算")
        assertFalse(seen(503, """{"ok":false,"code":"state_unavailable","error":"x"}"""), "暂时不可用不用重新检查")
        gateway.sessions.clear()
        assertTrue(seen(401, """{"ok":false,"code":"login_required","error":"x"}"""))
        gateway.deviceError = "device_revoked"
        assertTrue(seen(403, """{"ok":false,"code":"device_revoked","error":"x"}"""))
        assertEquals(HomeAccess.CheckIn.Rebind(HomeAccess.Why.REVOKED), home.checkIn(foreground = true))
        assertEquals(1, vault.prompts.get())
    }

    // ---- 解除绑定 ----

    @Test
    fun unbindLeavesNothingBehind() {
        val home = phone().bound()
        assertTrue(home.unbind())
        assertEquals(0, gateway.sessions.size)
        assertFalse(home.bound)
        assertNull(home.dshUrl)
        assertEquals("", files())
        assertEquals(0, keys.issued.size)
        assertNull(home.cookieFor(url))
        assertFalse(phone().bound)
        // 连不上家里也能解除
        now += 60_000 // 假网关不接受上一台设备用过的时间步
        val offline = phone().bound()
        reachable = { false }
        assertFalse(offline.unbind())
        assertEquals("", files())
        assertFalse(offline.bound)
    }

    @Test
    fun unbindWaitsForSignInInProgress() {
        val home = phone().bound()
        expireSession()
        vault.answerAfterMs = 600
        val pool = Executors.newSingleThreadExecutor()
        val started = CountDownLatch(1)
        val signIn = pool.submit<HomeAccess.CheckIn> { started.countDown(); home.checkIn(foreground = true) }
        assertTrue(started.await(2, TimeUnit.SECONDS))
        while (vault.prompts.get() < 2) Thread.sleep(10)
        home.unbind()
        assertIs<HomeAccess.CheckIn.Ready>(signIn.get(5, TimeUnit.SECONDS))
        pool.shutdown()
        assertEquals("", files(), "登录与解除不重叠，不会留下解除之后才写入的会话")
        assertEquals(0, gateway.sessions.size)
    }

    @Test
    fun nothingSecretInFailures() {
        val home = phone()
        val texts = listOf<() -> Unit>(
            { home.bind(code.replace("lan=$lan:18791", "lan=")).request {} },
            { home.bind("$code;enroll=${gateway.token}") },
            { gateway.enrollReply = { TestHome.response(403, """{"ok":false,"code":"bad_token","error":"${gateway.token}"}""") }; home.bind(code).request {} },
        ).map { run -> java.io.StringWriter().also { assertFailsWith<Exception> { run() }.printStackTrace(java.io.PrintWriter(it)) }.toString() }
        for (t in texts + home.toString()) assertTrue(gateway.token !in t, t)
    }
}
