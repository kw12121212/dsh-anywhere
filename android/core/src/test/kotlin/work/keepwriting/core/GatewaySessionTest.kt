package work.keepwriting.core

import java.util.concurrent.Callable
import java.util.concurrent.Executors
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** 登录、会话与换证（device-sign-in 的其余各条）：真实 TLS，假网关按 tools/dsh-authgw 的规则应答。 */
class GatewaySessionTest {
    private val keys = SoftKeys()
    private val gateway = FakeGateway(keys)
    private val phone = Phone(gateway, keys).enrolledAndRestarted().also { gateway.server.requests.clear() }
    private val vault get() = phone.vault
    private val url = "https://${TestPki.HOST}:13080/api/bot/state"

    init { vault.prompts.set(0) }

    @AfterTest
    fun tearDown() {
        gateway.close()
        phone.dispose()
    }

    private fun logins() = gateway.codes.size
    private fun response(status: Int, body: String) = HttpSocket.Response(status, emptyList(), body.toByteArray())
    private val expired = response(401, """{"ok":false,"code":"login_required","error":"需要重新验证"}""")
    private fun code(e: GatewayException) = e.error.code

    @Test
    fun oneConfirmationLogsInAndSurvivesRestart() {
        phone.session.login()
        assertEquals(1, vault.prompts.get())
        val cookie = assertNotNull(phone.session.cookieFor(url))
        assertTrue(cookie.startsWith("__Host-dsh_gw_session=session-value-"))
        assertEquals("CN=${keys.created.single()}", gateway.server.clientCertificates.last(), "登录连接要出示设备证书")
        assertEquals(cookie, phone.restart().session.cookieFor(url))
        phone.session.login()
        assertEquals(1, vault.prompts.get(), "已有会话时不再确认")
        assertEquals(1, logins())
        assertTrue(phone.session.status().authenticated)
    }

    @Test
    fun firstLoginAfterEnrollmentNeedsNoSecondConfirmation() {
        val fresh = Phone(gateway, keys)
        try {
            val e = fresh.enrollment()
            val grant = e.request {}
            assertFailsWith<IllegalStateException> { fresh.session.login(grant) }
            e.finish(grant)
            fresh.session.login(grant)
            assertEquals(1, fresh.vault.prompts.get())
            assertNotNull(fresh.session.cookieFor(url))
            assertFailsWith<IllegalStateException>("用过即清除") { fresh.session.login(grant) }
        } finally {
            fresh.dispose()
        }
    }

    @Test
    fun cookieOnlyGoesToTheDshAddress() {
        phone.session.login()
        for (other in listOf("https://${TestPki.HOST}:18791/x", "http://${TestPki.HOST}:13080/", "https://evil.test:13080/", "https://${TestPki.HOST}/", "不是地址")) assertNull(phone.session.cookieFor(other), other)
        assertNotNull(phone.session.cookieFor("https://${TestPki.HOST.uppercase()}:13080/a?b=c"))
    }

    @Test
    fun badCookiesAreRefused() {
        for (c in listOf<(String) -> String>(
            { "other=$it; Path=/; Secure" }, { "__Host-dsh_gw_session=$it; Path=/" }, { "__Host-dsh_gw_session=$it; Secure; Path=/x" },
            { "__Host-dsh_gw_session=$it; Secure; Path=/; Domain=home.test" }, { "__Host-dsh_gw_session=a b$it; Secure; Path=/" }, { "__Host-dsh_gw_session=; Secure; Path=/" },
        )) {
            gateway.setCookie = c
            assertFailsWith<HttpException>(c("v")) { phone.session.login() }
            assertNull(phone.session.cookieFor(url), c("v"))
        }
    }

    @Test
    fun cancelledConfirmationSendsNothing() {
        for (reason in VaultException.Reason.entries) {
            vault.outcomes += reason
            assertEquals(reason, assertFailsWith<VaultException> { phone.session.login() }.reason)
        }
        assertEquals(0, logins())
        assertEquals(VaultException.Reason.entries.size, vault.prompts.get(), "不自动重试")
    }

    @Test
    fun burstOfExpiredRequestsConfirmsOnce() {
        phone.session.login()
        val old = phone.session.cookieFor(url)
        gateway.sessions.clear()
        phone.now += 60_000
        val pool = Executors.newFixedThreadPool(5)
        pool.invokeAll(List(5) { Callable { phone.session.inspect(expired, old); phone.session.login() } }).forEach { it.get() }
        pool.shutdown()
        assertEquals(2, vault.prompts.get())
        assertEquals(2, logins())
        // 用旧会话发出的请求这时才返回
        val current = phone.session.cookieFor(url)
        assertNotEquals(old, current)
        assertEquals(GatewayError.Code.LOGIN_REQUIRED, phone.session.inspect(expired, old)?.code)
        assertEquals(current, phone.session.cookieFor(url))
    }

    @Test
    fun codeOfOneStepIsNeverSentTwice() {
        phone.session.login()
        phone.session.logout()
        // 重启后仍记得刚用过的时间步
        val again = phone.restart()
        again.session.login()
        assertEquals(1, again.slept.size)
        assertTrue(again.slept.single() in 1..30_000, "${again.slept}")
        assertEquals(2, gateway.codes.toSet().size)
        // 手机时间被调回很久以前：不能一直等下去
        again.session.logout()
        again.now -= 3_600_000
        gateway.loginReply = TestHome.response(401, """{"ok":false,"code":"invalid_code","error":"x"}""")
        assertFailsWith<GatewayException> { again.session.login() }
        assertEquals(1, again.slept.size)
    }

    @Test
    fun lostReplyRetriesOnceInNextStep() {
        gateway.dropLoginReplies = 1
        phone.session.login()
        assertEquals(1, vault.prompts.get(), "不再要求确认")
        assertEquals(2, gateway.codes.toSet().size)
        assertEquals(1, phone.slept.size)
        assertNotNull(phone.session.cookieFor(url))

        phone.session.logout()
        gateway.dropLoginReplies = 5
        assertFailsWith<Exception> { phone.session.login() }
        assertEquals(4, logins(), "只自动再试一次")
    }

    @Test
    fun unreachableHomeNeitherPromptsNorUsesUpTheCode() {
        phone.online = false
        assertFailsWith<RouteException> { phone.session.login() }
        assertEquals(0, vault.prompts.get(), "连不上就不该让人按指纹")
        phone.online = true
        // 确认之后才断线：这个时间步没有用掉
        vault.outcomes += listOf<VaultException.Reason?>(null)
        val flaky = object : SecretVault by vault {
            override fun open(sealed: Sealed, context: ByteArray) = vault.open(sealed, context).also { phone.online = false }
        }
        val s = GatewaySession(DeviceIdentity(phone.dir, keys, flaky), phone.dir, phone.connector, { "https://${TestPki.HOST}:13080" }, { phone.now }, { phone.slept += it })
        assertFailsWith<RouteException> { s.login() }
        phone.online = true
        phone.restart().let { it.session.login(); assertEquals(0, it.slept.size) }
    }

    @Test
    fun wrongCodeAndThrottleAreNotRetried() {
        gateway.loginReply = TestHome.response(401, """{"ok":false,"code":"invalid_code","error":"验证码无效或已过期"}""")
        assertEquals(GatewayError.Code.INVALID_CODE, code(assertFailsWith { phone.session.login() }))
        assertEquals(1, logins())
        gateway.loginReply = TestHome.response(429, """{"ok":false,"code":"too_many_attempts","error":"x"}""", "Retry-After: 61\r\n")
        phone.now += 60_000
        val e = assertFailsWith<GatewayException> { phone.session.login() }
        assertEquals(GatewayError.Code.THROTTLED to 61, e.error.code to e.error.retryAfterSeconds)
        assertEquals(2, logins())
        gateway.loginReply = TestHome.response(500, "boom")
        phone.now += 60_000
        assertFailsWith<HttpException> { phone.session.login() }
        assertEquals(3, logins())
    }

    @Test
    fun revokedDeviceIsToldWithoutConfirmation() {
        for ((wire, want) in mapOf("device_revoked" to GatewayError.Code.DEVICE_REVOKED, "device_expired" to GatewayError.Code.DEVICE_EXPIRED, "device_unknown" to GatewayError.Code.DEVICE_UNKNOWN)) {
            gateway.deviceError = wire
            val e = assertFailsWith<GatewayException> { phone.session.login() }
            assertEquals(want, e.error.code)
            assertTrue(e.error.needsRebinding)
        }
        assertEquals(0, vault.prompts.get())
    }

    @Test
    fun rejectedDeviceLosesItsSession() {
        fun refused(code: String) = TestHome.response(403, """{"ok":false,"code":"$code","error":"x"}""")
        fun expectEnded(name: String, run: () -> Unit) {
            assertTrue(assertFailsWith<GatewayException>(name) { run() }.error.needsRebinding, name)
            assertNull(phone.session.cookieFor(url), name)
            assertTrue("session-value" !in phone.dir.resolve(GatewaySession.FILE_NAME).toFile().readText(), name)
        }
        for (code in listOf("device_revoked", "device_expired", "device_unknown")) for ((name, run) in mapOf("status" to { phone.session.status(); Unit }, "renew" to { phone.session.renewIfDue(); Unit })) {
            phone.now += 60_000
            phone.session.login()
            gateway.deviceError = code
            expectEnded("$name $code", run)
            assertFailsWith<GatewayException> { phone.session.login() }
            gateway.deviceError = null
        }
        // 查状态时还好好的，换证那一步才被拒绝
        phone.now += 60_000
        phone.session.login()
        gateway.renewDue = true
        gateway.renewReply = refused("device_revoked")
        expectEnded("换证答复") { phone.session.renewIfDue() }
        assertEquals(7, vault.prompts.get())
    }

    @Test
    fun requestSentBeforeRenewalDoesNotEndTheSession() {
        phone.session.login()
        val cookie = phone.session.cookieFor(url)
        val next = TestPki.reissue(keys.issued.values.single())
        gateway.nextStatus = {
            phone.identity.replace(phone.identity.registered(TestPki.HOST)!!.copy(chain = next.chain))
            TestHome.response(403, """{"ok":false,"code":"device_unknown","error":"x"}""")
        }
        assertTrue(phone.session.status().authenticated)
        assertEquals(cookie, phone.session.cookieFor(url))
        assertEquals(next.chain[0], gateway.server.clientLeaves.last())
    }

    @Test
    fun waitingLoginsShareOneCancellation() {
        vault.answerAfterMs = 700
        vault.outcomes += VaultException.Reason.CANCELLED
        val pool = Executors.newFixedThreadPool(5)
        val results = pool.invokeAll(List(5) { Callable { runCatching { phone.session.login() }.exceptionOrNull() } }).map { it.get() }
        pool.shutdown()
        assertEquals(List(5) { VaultException.Reason.CANCELLED }, results.map { (it as? VaultException)?.reason })
        assertEquals(1, vault.prompts.get(), "用户只该被问一次")
        assertEquals(0, logins())
        // 之后重新发起时照常询问
        phone.session.login()
        assertEquals(2, vault.prompts.get())
    }

    @Test
    fun unreadableStatusKeepsTheSession() {
        phone.session.login()
        for (body in listOf("{}", """{"authenticated":"no"}""", "<html>")) {
            gateway.nextStatus = { TestHome.ok(body) }
            assertFailsWith<HttpException>(body) { phone.session.status() }
            assertNotNull(phone.session.cookieFor(url), body)
        }
    }

    @Test
    fun unregisteredPhoneDoesNotConnect() {
        val stranger = Phone(gateway, SoftKeys())
        try {
            for (run in listOf<() -> Unit>({ stranger.session.login() }, { stranger.session.status() }, { stranger.session.renewIfDue() })) {
                assertTrue(assertFailsWith<GatewayException> { run() }.error.needsRebinding)
            }
            assertEquals(0, stranger.dials.size)
            assertEquals(0, stranger.vault.prompts.get())
        } finally {
            stranger.dispose()
        }
    }

    @Test
    fun onlyGatewayCodeExpiresTheSession() {
        phone.session.login()
        val cookie = phone.session.cookieFor(url)
        for (business in listOf(response(401, "unauthorized"), response(401, """{"ok":false,"code":"bot_auth","error":"x"}"""), response(401, ""), response(403, """{"ok":false}"""), response(200, "{}"))) {
            assertNull(phone.session.inspect(business, cookie))
        }
        assertEquals(cookie, phone.session.cookieFor(url))
        phone.session.inspect(expired, cookie)
        assertNull(phone.session.cookieFor(url))
        assertNull(phone.restart().session.cookieFor(url))
    }

    @Test
    fun statusNoticesExpiry() {
        phone.session.login()
        gateway.sessions.clear()
        assertFalse(phone.session.status().authenticated)
        assertNull(phone.session.cookieFor(url))
    }

    @Test
    fun logoutClearsLocallyAndTellsWhetherHomeConfirmed() {
        phone.session.login()
        assertTrue(phone.session.logout())
        assertEquals(0, gateway.sessions.size)
        assertNull(phone.session.cookieFor(url))
        assertTrue(phone.session.logout(), "本来就没有会话")
        phone.session.login()
        phone.online = false
        assertFalse(phone.session.logout())
        assertNull(phone.restart().session.cookieFor(url))
    }

    @Test
    fun renewalSwitchesCertificateOnNewConnections() {
        phone.session.login()
        assertFalse(phone.session.renewIfDue())
        assertTrue(gateway.paths().none { it.endsWith("/renew") }, "没到时间不请求换证")
        val old = phone.identity.registered(TestPki.HOST)!!.chain[0]
        val next = TestPki.reissue(keys.issued.values.single())
        assertNotEquals(old, next.chain[0])
        gateway.renewDue = true
        gateway.renewReply = gateway.renewed(next.chain)
        assertTrue(phone.session.renewIfDue())
        assertEquals(next.chain[0], gateway.server.clientLeaves.last(), "换证后立即改用新证书，不恢复旧的 TLS 会话")
        assertEquals(old, gateway.server.clientLeaves[gateway.server.clientLeaves.size - 2])
        assertNotNull(phone.session.cookieFor(url), "会话保持")
        assertEquals(next.chain[0], phone.restart().identity.registered(TestPki.HOST)!!.chain[0])
        assertEquals(1, vault.prompts.get())
    }

    @Test
    fun badRenewalKeepsOldCertificate() {
        phone.session.login()
        val old = phone.identity.registered(TestPki.HOST)
        gateway.renewDue = true
        for (reply in listOf(gateway.renewed(TestPki.newDevice().chain), TestHome.ok("""{"ok":true}"""), TestHome.response(500, """{"ok":false,"code":"internal","error":"x"}"""))) {
            gateway.renewReply = reply
            assertFailsWith<HttpException> { phone.session.renewIfDue() }
            assertEquals(old, phone.identity.registered(TestPki.HOST))
        }
        gateway.renewReply = TestHome.response(409, """{"ok":false,"code":"not_due","error":"x"}""")
        assertFalse(phone.session.renewIfDue())
        assertTrue(phone.session.status().authenticated)
    }

    @Test
    fun rejectionOfOldCertificateIsDoubleChecked() {
        phone.session.login()
        val refused = response(403, """{"ok":false,"code":"device_unknown","error":"x"}""")
        assertNull(phone.session.inspect(refused, null), "当前证书仍然有效，不当作吊销")
        gateway.deviceError = "device_revoked"
        phone.online = false
        assertEquals(GatewayError.Code.DEVICE_UNKNOWN, phone.session.inspect(refused, null)?.code, "核实不了就按收到的原因报告")
        assertNotNull(phone.session.cookieFor(url))
        phone.online = true
        assertEquals(GatewayError.Code.DEVICE_REVOKED, phone.session.inspect(refused, null)?.code)
        // 确认被吊销后，旧会话不再让登录误报成功
        assertNull(phone.session.cookieFor(url))
        assertEquals(GatewayError.Code.DEVICE_REVOKED, assertFailsWith<GatewayException> { phone.session.login() }.error.code)
        assertEquals(1, vault.prompts.get())
    }

    @Test
    fun secretsStayOutOfErrorsAndText() {
        phone.session.login()
        val cookie = phone.session.cookieFor(url)!!.substringAfter('=')
        gateway.sessions.clear()
        phone.session.status()
        gateway.loginReply = TestHome.response(500, "$cookie ${gateway.secretText()}")
        phone.now += 60_000
        val error = java.io.StringWriter().also { assertFailsWith<HttpException> { phone.session.login() }.printStackTrace(java.io.PrintWriter(it)) }.toString()
        for (s in listOf(cookie, gateway.secretText()) + gateway.codes) for (text in listOf(error, phone.session.toString())) assertTrue(s !in text, text)
    }
}
