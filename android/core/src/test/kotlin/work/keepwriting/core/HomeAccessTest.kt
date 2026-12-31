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
import kotlin.test.assertFails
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
    private val lan = "192.168.77.1"
    private val relay = "203.0.113.10"
    private val line = "dsh1;origin=https://${TestPki.HOST}:18791;lan=$lan:18791;relay=$relay:18791"
    private val code = "$line;enroll=${gateway.token}"
    private val url = "https://${TestPki.HOST}:13080/api/bot"

    init { gateway.now = { now } }

    @AfterTest
    fun tearDown() {
        gateway.close()
        dir.toFile().deleteRecursively()
    }

    private fun service(path: String, port: Int) =
        """{"url":"https://${TestPki.HOST}:$port$path","routes":[{"kind":"lan","dial":"$lan:$port"},{"kind":"relay","dial":"$relay:$port"},{"kind":"tailscale","dial":"${TestPki.HOST}:$port"}]}"""

    private fun document(dshPort: Int = 13080) = TestHome.ok(
        """{"schema":"dsh-discovery/1","services":{"dsh":${service("", dshPort)},"updates":${service("/dsh-updates/", 18791)},"diagnostics":${service("/api/diagnostics/reports", 18791)}}}""",
    )

    private fun dial(host: String, port: Int, @Suppress("UNUSED_PARAMETER") timeoutMs: Int): Socket {
        dials += "$host:$port"
        if (!reachable(host)) throw java.net.ConnectException("refused")
        return object : Socket("127.0.0.1", gateway.server.port) {
            override fun close() { super.close(); onClose() }
        }
    }

    /** 连接关闭时（答复已经收完）执行。 */
    @Volatile private var onClose: () -> Unit = {}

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

    // [req:phone-home-access#bind-by-scan]（remote-bind-by-code）
    @Test
    fun remoteCodeBindsThroughTailnet() {
        val tailnet = CopyOnWriteArrayList<String>()
        var ready = false
        val identity = DeviceIdentity(dir, keys, vault)
        val home = HomeAccess(
            dir, identity, TlsTrust(listOf(TestPki.homeRoot), identity::keyManager, TestPki.systemFactory), ::dial,
            { h, p, _ -> tailnet += "$h:$p"; Socket("127.0.0.1", gateway.server.port) },
            onRoute = { routes += it }, tailnetReady = { ready }, clock = { now }, sleep = { now += it },
        )
        val remote = "$code;enrollhost=${TestPki.HOST}:13083"
        assertEquals(EnrollException.Reason.UNREACHABLE, assertFailsWith<EnrollException> { home.bind(remote).request {} }.reason)
        assertFalse(home.bound)
        assertEquals(0, gateway.server.requests.size, "没有就绪时不提交注册码")
        ready = true
        val b = home.bind(remote)
        assertTrue(b.remote)
        var shown = ""
        var pairing: DeviceEnrollment.Pairing? = null
        b.request(onPairing = { pairing = it }) { shown = it }
        assertEquals(List(2) { "${TestPki.HOST}:13083" }, tailnet.toList())
        assertEquals("老板的手机", pairing?.label)
        assertEquals(DeviceEnrollment.pairCommit(gateway.token, pairing!!.code), gateway.pairs.single())
        assertEquals(emptyList(), dials.toList(), "不直连局域网")
        assertEquals(DeviceEnrollment.fingerprint(keys.issued.values.single().chain[0].publicKey.encoded), shown)
        b.finish()
        assertTrue(home.bound)
        assertEquals(line, home.config?.line)
        for (secret in listOf(gateway.token, "enrollhost", gateway.pairs.single()!!)) assertTrue(secret !in files())
        assertFalse(home.bind(code).remote)
    }

    /** 内嵌 Tailscale 就绪的手机；远程登记口也由假网关扮演。 */
    private fun remotePhone(): HomeAccess {
        val identity = DeviceIdentity(dir, keys, vault)
        return HomeAccess(
            dir, identity, TlsTrust(listOf(TestPki.homeRoot), identity::keyManager, TestPki.systemFactory), ::dial, ::dial,
            onRoute = { routes += it }, tailnetReady = { true }, clock = { now }, sleep = { now += it },
        )
    }

    private val movedLine = line.replace("relay=$relay", "relay=203.0.113.99")
    private val remoteCode = "$movedLine;enroll=${gateway.token};enrollhost=${TestPki.HOST}:13083"
    private fun snapshot() = dir.toFile().walk().filter { it.isFile }.associate { it.name to it.readText() }
    private fun count(path: String) = gateway.paths().count { it == "POST $path" }

    /** 这次绑定手里的登记；放弃或失败后密钥应已清除。 */
    private fun HomeAccess.Binding.held() = javaClass.getDeclaredField("grant").run { isAccessible = true; get(this@held) as DeviceEnrollment.Grant? }

    // [req:phone-home-access#bind-by-scan]（remote-confirm-failure-keeps-old）[req:device-sign-in#phone-enrollment]（remote-ack-failed-rolls-back）
    @Test
    fun remoteConfirmFailureRestoresPreviousBinding() {
        val home = remotePhone().bound()
        val before = snapshot()
        val old = keys.issued.keys.toSet()
        assertTrue(GatewaySession.FILE_NAME in before && DeviceIdentity.FILE_NAME in before)
        gateway.deviceId = "bbbbbbbbbbbbbbbb"
        for ((name, reply) in mapOf<String, (String) -> String>(
            "已经关闭" to { TestHome.response(410, """{"ok":false,"code":"closed","error":"x"}""") },
            "一直没有答复" to { "" },
            "没有说已激活" to { TestHome.ok("""{"ok":true}""") },
        )) {
            val b = home.bind(remoteCode)
            b.request {}
            val grant = assertNotNull(b.held())
            var during = emptyMap<String, String>()
            var keysDuring = emptySet<String>()
            var gaveUp: Boolean? = null
            gateway.ackReply = {
                during = snapshot()
                keysDuring = keys.issued.keys.toSet()
                gaveUp = b.abandon()
                reply(it)
            }
            val prompts = vault.prompts.get()
            assertEquals(EnrollException.Reason.NOT_CONFIRMED, assertFailsWith<EnrollException>(name) { b.finish() }.reason, name)
            assertTrue("bbbbbbbbbbbbbbbb" in during.getValue(DeviceIdentity.FILE_NAME), "$name：保存之后才回执")
            assertEquals(before[GatewaySession.FILE_NAME], during[GatewaySession.FILE_NAME], "$name：激活之前不动旧会话")
            assertTrue(keysDuring.containsAll(old), "$name：激活之前不删旧密钥")
            assertEquals(false, gaveUp, "$name：已经开始保存，不再受理放弃")

            assertEquals(before, snapshot(), name)
            assertEquals(old, keys.issued.keys.toSet(), "$name：只留下旧密钥")
            assertEquals(line, home.config?.line, name)
            assertNull(grant.secret, "$name：内存里的密钥应清除")
            assertNull(b.held(), name)
            assertFailsWith<IllegalStateException>("$name：这次登记已经作废") { b.finish() }
            assertIs<HomeAccess.CheckIn.Ready>(home.checkIn(foreground = true), name)
            assertIs<HomeAccess.CheckIn.Ready>(remotePhone().checkIn(foreground = true), "$name：重启后仍可用")
            assertEquals(prompts + 1, vault.prompts.get(), "$name：旧会话仍有效，不用再确认身份")
        }
        assertEquals(0, count("/enroll/receipt"), "没有激活就不签收")
    }

    // [req:device-sign-in#phone-enrollment]（remote-ack-failed-rolls-back）
    @Test
    fun remoteConfirmFailureWithoutPreviousBindingClearsLocal() {
        val home = remotePhone()
        val b = home.bind(remoteCode)
        b.request {}
        gateway.ackReply = { TestHome.response(410, """{"ok":false,"code":"closed","error":"x"}""") }
        assertEquals(EnrollException.Reason.NOT_CONFIRMED, assertFailsWith<EnrollException> { b.finish() }.reason)
        assertFalse(home.bound)
        assertEquals(emptyMap(), snapshot())
        assertEquals(0, keys.issued.size)
        assertFalse(remotePhone().bound)
        // 重新登记可以成功
        gateway.ackReply = null
        home.bound(remoteCode)
        assertIs<HomeAccess.CheckIn.Ready>(home.checkIn(foreground = true))
    }

    // [req:phone-home-access#bind-by-scan]（remote-bind-by-code）[req:device-sign-in#phone-enrollment]（remote-confirm-saved-then-success）
    @Test
    fun remoteConfirmSuccessCommitsNewBinding() {
        val home = remotePhone().bound()
        assertEquals(listOf(0, 0), listOf(count("/enroll/ack"), count("/enroll/receipt")), "本机登记没有这两步")
        val old = keys.issued.keys.single()
        val oldSession = snapshot().getValue(GatewaySession.FILE_NAME)
        gateway.deviceId = "bbbbbbbbbbbbbbbb"
        val b = home.bind(remoteCode)
        b.request {}
        vault.outcomes += VaultException.Reason.CANCELLED
        assertFailsWith<VaultException> { b.finish() }
        assertEquals(0, count("/enroll/ack"), "用户没有确认就不回执，可以再确认一次")

        var lineAtAck: String? = null
        var keysAtReceipt = emptySet<String>()
        var receiptsAtDiscovery = -1
        gateway.ackReply = { lineAtAck = home.config?.line; it }
        gateway.receiptReply = { keysAtReceipt = keys.issued.keys.toSet(); it }
        gateway.discovery = { if (receiptsAtDiscovery < 0) receiptsAtDiscovery = count("/enroll/receipt"); "" } // 发现失败
        gateway.loginReply = TestHome.response(401, """{"ok":false,"code":"invalid_code","error":"x"}""") // 登录也失败
        val from = gateway.paths().size
        b.finish()
        assertEquals(line, lineAtAck, "激活之前仍用原有绑定")
        assertEquals(setOf(keys.created.last()), keysAtReceipt, "激活之后才删旧密钥，然后签收")
        assertEquals(1, receiptsAtDiscovery, "签收先于发现与登录")
        assertEquals(listOf("POST /enroll/ack", "POST /enroll/receipt"), gateway.paths().drop(from).take(2))
        assertTrue("POST /__gw/api/login" in gateway.paths().drop(from))
        assertTrue(old !in keys.issued.keys)
        assertEquals(movedLine, home.config?.line)
        assertTrue(oldSession !in files(), "旧会话应清除")
        assertEquals("bbbbbbbbbbbbbbbb", DeviceIdentity(dir, keys, vault).registered(TestPki.HOST)?.deviceId)

        // 签收没有送达也算绑定成功
        gateway.discovery = { document() }
        gateway.loginReply = null
        gateway.deviceId = "cccccccccccccccc"
        gateway.receiptReply = { "" }
        now += 60_000
        val receipts = count("/enroll/receipt")
        home.bound(remoteCode)
        assertEquals(3, count("/enroll/receipt") - receipts)
        assertIs<HomeAccess.CheckIn.Ready>(home.checkIn(foreground = true))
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

    // ---- 取消与保存同时发生 ----

    /** 重新绑定：在另一线程执行 [finish]，[during] 在它进行到一半时执行；返回 finish 的结果。 */
    private fun racing(finish: () -> Unit, during: () -> Unit): Result<Unit> {
        val pool = Executors.newSingleThreadExecutor()
        try {
            val running = pool.submit<Result<Unit>> { runCatching(finish) }
            during()
            return running.get(10, TimeUnit.SECONDS)
        } finally {
            pool.shutdown()
        }
    }

    @Test
    fun givingUpDuringConfirmationWins() {
        val home = phone().bound()
        val before = files()
        val old = keys.issued.keys.toSet()
        val b = home.bind(code)
        b.request {}
        vault.answerAfterMs = 500
        val finished = CountDownLatch(1)
        val once = java.util.concurrent.atomic.AtomicBoolean()
        val result = racing({ try { b.finish() } finally { finished.countDown() } }) {
            while (vault.prompts.get() < 2) Thread.sleep(5)
            // 放弃已经受理、密钥还没删时，用户的确认先到
            onClose = { if (once.compareAndSet(false, true)) finished.await(5, TimeUnit.SECONDS) }
            assertTrue(b.abandon())
            assertEquals(0, finished.count)
        }
        assertTrue(result.isFailure, "用户确认了，但绑定已经放弃")
        assertEquals(before, files())
        assertEquals(old, keys.issued.keys.toSet())
        assertFails { b.finish() }
        assertEquals(2, vault.prompts.get(), "放弃之后不再请用户确认")
        assertIs<HomeAccess.CheckIn.Ready>(home.checkIn(foreground = true))
    }

    @Test
    fun givingUpAsTheAnswerArrivesWins() {
        val home = phone()
        val b = home.bind(code)
        val once = java.util.concurrent.atomic.AtomicBoolean()
        onClose = { if (once.compareAndSet(false, true)) b.abandon() }
        assertEquals(EnrollException.Reason.INTERRUPTED, assertFailsWith<EnrollException> { b.request {} }.reason)
        assertFails { b.finish() }
        assertEquals(0, vault.prompts.get())
        assertFalse(home.bound)
        assertEquals("", files())
        assertEquals(0, keys.issued.size)
    }

    @Test
    fun givingUpEndsTheWait() {
        val home = phone()
        val b = home.bind(code)
        val asked = CountDownLatch(1)
        val answer = CountDownLatch(1)
        gateway.onEnroll = { asked.countDown(); answer.await(10, TimeUnit.SECONDS) }
        val pool = Executors.newSingleThreadExecutor()
        val waiting = pool.submit<Result<Unit>> { runCatching { b.request {} } }
        try {
            assertTrue(asked.await(5, TimeUnit.SECONDS))
            assertTrue(b.abandon())
            val failure = waiting.get(3, TimeUnit.SECONDS).exceptionOrNull() // 家里还没有作答
            assertEquals(EnrollException.Reason.INTERRUPTED, assertIs<EnrollException>(failure).reason)
        } finally {
            answer.countDown()
            pool.shutdown()
        }
        assertEquals(0, keys.issued.size)
    }

    @Test
    fun givingUpIsTooLateOnceSaving() {
        val home = phone()
        val b = home.bind(code)
        b.request {}
        val saving = CountDownLatch(1)
        val go = CountDownLatch(1)
        keys.onFind = { saving.countDown(); go.await(5, TimeUnit.SECONDS) }
        val result = racing({ b.finish() }) {
            assertTrue(saving.await(5, TimeUnit.SECONDS))
            try { assertFalse(b.abandon()) } finally { go.countDown() }
        }
        result.getOrThrow()
        assertTrue(home.bound)
        assertEquals(1, keys.issued.size, "已保存的登记，私钥还在")
        assertFalse(b.abandon())
        assertIs<HomeAccess.CheckIn.Ready>(phone().checkIn(foreground = true))
    }

    @Test
    fun failedSaveChangesNothingAndCanBeRepeated() {
        val home = phone().bound()
        val before = files()
        val moved = code.replace("relay=$relay", "relay=203.0.113.99")
        now += 60_000 // 假网关不接受上一台设备用过的时间步
        val b = home.bind(moved)
        b.request {}
        keys.onFind = { throw java.security.ProviderException("keystore") }
        assertFails { b.finish() }
        keys.onFind = {}
        assertEquals(before, files(), "登记没存成时，一行配置也不变")
        assertIs<HomeAccess.CheckIn.Ready>(home.checkIn(foreground = true))
        b.finish()
        assertEquals(moved.substringBefore(";enroll="), assertNotNull(home.config).line)
        assertEquals(1, keys.issued.size)

        // 一行配置存不进去时，登记也不变
        home.unbind()
        val file = dir.resolve(ServiceConfigStore.FILE_NAME)
        Files.createDirectories(file.resolve("占位"))
        val first = home.bind(code)
        first.request {}
        assertFails { first.finish() }
        assertFalse(home.bound)
        assertFalse(dir.resolve(DeviceIdentity.FILE_NAME).toFile().exists())
        assertTrue(first.abandon())
        assertEquals(0, keys.issued.size)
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
        assertEquals(HomeAccess.BindException.Reason.OTHER_HOME, assertFailsWith<HomeAccess.BindException> { home.updateAddresses(line.replace(TestPki.HOST, "other.test")) }.reason)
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
        gateway.renewReply = TestHome.response(403, """{"ok":false,"code":"device_revoked","error":"x"}""")
        assertEquals(HomeAccess.CheckIn.Rebind(HomeAccess.Why.REVOKED), home.checkIn(foreground = true), "换新时才得知已被吊销")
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

    @Test
    fun rejectedFeedIsReported() {
        val home = phone().bound()
        val http = HttpSocket(home.connector(Connector { _, _, _, _ -> error("不该走这里") }))
        fun feed(): Pair<FeedHttpException, String?> {
            val cookie = home.cookieFor(url)
            return assertFailsWith<FeedHttpException> { http.feed(url, listOfNotNull(cookie?.let { "Cookie" to it }), { false }) { _, _ -> } } to cookie
        }
        gateway.deviceError = "device_revoked"
        val (revoked, cookie) = feed()
        assertEquals(403, revoked.status)
        assertTrue(home.inspect(assertNotNull(revoked.response), cookie))
        assertEquals(HomeAccess.CheckIn.Rebind(HomeAccess.Why.REVOKED), home.checkIn(foreground = true))
        gateway.deviceError = null
        val (signedOut, sent) = feed()
        assertEquals(401, signedOut.status)
        assertTrue(home.inspect(assertNotNull(signedOut.response), sent))
    }

    // ---- 路线偏好 ----

    // [req:home-route-selection#manual-route-choice]（default-auto、fixed-persists）[req:phone-home-access#route-visible]
    @Test
    fun routePreferenceDefaultsToAutoAndPersists() {
        val file = dir.resolve("route-preference")
        assertFailsWith<IllegalStateException>("没有绑定时不能选") { phone().setRoutePreference(RoutePreference.LAN) }
        assertFalse(Files.exists(file))
        val home = phone().bound()
        assertEquals(RoutePreference.AUTO, home.routePreference())
        assertEquals(RoutePreference.AUTO, home.route().preference)

        for (choice in RoutePreference.entries.reversed()) { // 自动排在最后
            home.setRoutePreference(choice)
            assertEquals(choice, home.routePreference())
            assertEquals(choice.name.lowercase(), Files.readString(file))
            assertEquals("rw-------", java.nio.file.attribute.PosixFilePermissions.toString(Files.getPosixFilePermissions(file)))
            assertEquals(choice, phone().routePreference(), "重启后保留")
        }

        // 重启后连同发现在内都只走固定的路线；地址更新后也一样
        home.setRoutePreference(RoutePreference.RELAY)
        val again = phone()
        now += 400_000
        dials.clear()
        assertIs<HomeAccess.CheckIn.Ready>(again.checkIn(foreground = true))
        assertEquals(setOf("$relay:18791", "$relay:13080"), dials.toSet())
        assertEquals(RouteStatus(RouteStatus.Phase.CONNECTED, RouteKind.RELAY, RoutePreference.RELAY), again.route())
        again.updateAddresses(line)
        dials.clear()
        again.networkChanged()
        assertIs<HomeAccess.CheckIn.Ready>(again.checkIn(foreground = true))
        assertEquals(setOf(relay), dials.map { it.substringBefore(':') }.toSet())
        reachable = { it != relay }
        assertEquals(HomeAccess.CheckIn.Unreachable(ProbeFailure.Reason.REFUSED), again.checkIn(foreground = true))
        assertEquals(mapOf(RouteKind.RELAY to RouteFailure.REFUSED), again.route().failures)
        reachable = { true }

        // 存不下：抛错，原来的选择照旧，重启后也是
        Files.delete(file)
        Files.createDirectories(file.resolve("占位"))
        assertFailsWith<java.io.IOException> { again.setRoutePreference(RoutePreference.LAN) }
        assertEquals(RoutePreference.RELAY, again.routePreference())
        assertEquals(RoutePreference.RELAY, again.route().preference)
        assertEquals(RoutePreference.AUTO, phone().routePreference(), "读不出时按自动")
        Files.delete(file.resolve("占位"))
        Files.delete(file)

        for (bad in listOf("", "LAN", "vpn", "lan relay")) {
            Files.writeString(file, bad)
            assertEquals(RoutePreference.AUTO, phone().routePreference(), "「$bad」按自动")
        }

        home.setRoutePreference(RoutePreference.LAN)
        home.unbind()
        assertFalse(Files.exists(file))
        assertEquals(RoutePreference.AUTO, home.routePreference())
        now += 60_000 // 假网关不接受上一台设备用过的时间步
        home.bound()
        assertEquals(RoutePreference.AUTO, home.routePreference(), "重新绑定后从自动开始")
        assertEquals(RoutePreference.AUTO, home.route().preference)
    }

    // [req:home-route-selection#manual-route-choice] 正在联网或等用户时也能换路线
    @Test
    fun routePreferenceDoesNotWaitForSignIn() {
        val home = phone().bound()
        expireSession()
        vault.answerAfterMs = 1_500
        val pool = Executors.newSingleThreadExecutor()
        val signIn = pool.submit<HomeAccess.CheckIn> { home.checkIn(foreground = true) }
        while (vault.prompts.get() < 2) Thread.sleep(5)
        home.setRoutePreference(RoutePreference.TAILSCALE)
        assertFalse(signIn.isDone, "不等确认结束")
        assertIs<HomeAccess.CheckIn.Ready>(signIn.get(10, TimeUnit.SECONDS))
        pool.shutdown()
        assertEquals(RouteStatus(RouteStatus.Phase.CONNECTED, RouteKind.TAILSCALE, RoutePreference.TAILSCALE), home.route())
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
