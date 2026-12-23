package work.keepwriting.core

import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import work.keepwriting.core.EnrollException.Reason

/** 手机登记（device-sign-in 的 phone-enrollment、device-key-stays）：真实 TLS，软件密钥。 */
class DeviceEnrollmentTest {
    private val keys = SoftKeys()
    private val gateway = FakeGateway(keys)
    private val phone = Phone(gateway, keys)

    @AfterTest
    fun tearDown() = gateway.close()

    private fun fails(e: DeviceEnrollment = phone.enrollment()) = assertFailsWith<EnrollException> { e.request {} }
    private fun files() = phone.dir.toFile().walk().filter(File::isFile).joinToString("\n") { it.readText() }

    @Test
    fun approvedEnrollmentIsStoredSealed() {
        var shown = ""
        val e = phone.enrollment()
        val grant = e.request { shown = it }
        assertEquals(listOf("192.168.0.122" to 13082), phone.dials.toList(), "只连局域网注册口")
        assertEquals(0, phone.tailnetDials.size + phone.tailnetWaits.get(), "本机登记不等也不用 Tailscale")
        assertEquals(DeviceEnrollment.fingerprint(keys.issued.values.single().chain[0].publicKey.encoded), shown)
        assertEquals(0, phone.vault.prompts.get(), "家里同意之前不打扰用户")
        assertNull(phone.identity.registered(TestPki.HOST))
        e.finish(grant)
        assertEquals(1, phone.vault.prompts.get())
        val r = assertNotNull(phone.restart().identity.registered(TestPki.HOST))
        assertEquals("00112233445566aa", r.deviceId)
        assertNull(phone.identity.registered("other.test"), "登记只对这个家有效")
        for (secret in listOf(gateway.secretText(), java.util.Base64.getEncoder().encodeToString(gateway.secret), gateway.token)) assertTrue(secret !in files(), "文件里有明文")
    }

    // [req:device-sign-in#phone-enrollment]（remote-via-tailnet）
    @Test
    fun remoteCodeEnrollsOnlyThroughTailnet() {
        var shown = ""
        val e = phone.enrollment(phone.remoteConfig)
        val grant = e.request { shown = it }
        assertEquals(listOf(TestPki.HOST to 13083), phone.tailnetDials.toList())
        assertEquals(emptyList(), phone.dials.toList(), "不直连局域网")
        assertEquals(1, phone.tailnetWaits.get())
        assertTrue("\r\nHost: ${TestPki.HOST}:13083\r\n" in gateway.server.requests.single(), "按规范主机名提交")
        assertEquals(DeviceEnrollment.fingerprint(keys.issued.values.single().chain[0].publicKey.encoded), shown)
        assertTrue(Regex("([0-9A-F]{4} ){3}[0-9A-F]{4}").matches(shown), "与家里终端的写法一致")
        e.finish(grant)
        assertEquals("00112233445566aa", phone.restart().identity.registered(TestPki.HOST)?.deviceId)
        for (secret in listOf(gateway.token, "enrollhost", gateway.secretText())) assertTrue(secret !in files())
    }

    // [req:device-sign-in#phone-enrollment]（remote-tunnel-not-ready）
    @Test
    fun remoteFailuresKeepOldRegistration() {
        phone.enroll()
        val old = phone.identity.registered(TestPki.HOST)
        val sent = gateway.server.requests.size
        fun check(want: Reason, name: String) {
            assertEquals(want, fails(phone.enrollment(phone.remoteConfig)).reason, name)
            assertEquals(old, phone.identity.registered(TestPki.HOST), name)
            assertEquals(1, keys.issued.size, "$name：新密钥应删除")
        }
        phone.tailnetUp = false
        check(Reason.UNREACHABLE, "隧道没有就绪")
        assertEquals(0, phone.tailnetDials.size, "没有就绪就不连接")
        phone.tailnetUp = true
        phone.online = false
        check(Reason.UNREACHABLE, "连不上登记口")
        assertEquals(sent, gateway.server.requests.size, "没有提交注册码")
        phone.online = true
        for ((code, want) in listOf("not_allowed" to Reason.UNREACHABLE, "declined" to Reason.DECLINED, "token_used" to Reason.BAD_CODE)) {
            gateway.enrollReply = { TestHome.response(403, """{"ok":false,"code":"$code","error":"x"}""") }
            check(want, code)
        }
        assertEquals(1, phone.dials.size, "只有第一次本机登记走局域网，失败后也不回落")
    }

    // [req:device-sign-in#phone-enrollment]（not-home）
    @Test
    fun remoteStrangerGetsNothing() {
        for (leaf in listOf(TestPki.publicLeaf, TestPki.wrongHostLeaf)) TestHome(leaf).use { stranger ->
            val e = DeviceEnrollment(phone.remoteConfig, phone.identity, phone.trust, phone::dial, { _, _, _ -> java.net.Socket("127.0.0.1", stranger.port) }, { true })
            assertEquals(Reason.NOT_HOME, fails(e).reason)
            assertEquals(0, stranger.requests.size)
        }
        val localOnly = DeviceEnrollment(phone.remoteConfig, phone.identity, phone.trust, phone::dial)
        assertEquals(Reason.UNREACHABLE, fails(localOnly).reason, "没有接上内嵌 Tailscale 时不改走别的路")
        assertEquals(0, phone.dials.size)
    }

    @Test
    fun sealedSecretIsBoundToDevice() {
        phone.enroll()
        val r = phone.identity.registered(TestPki.HOST)!!
        assertEquals(20, phone.vault.open(r.sealed, r.context).size)
        assertFailsWith<VaultException> { phone.vault.open(r.sealed, r.copy(deviceId = "ffffffffffffffff").context) }
    }

    @Test
    fun refusalsAreNamedAndCleanUp() {
        phone.enroll()
        val before = keys.issued.keys.toSet()
        fun reply(status: Int, code: String): (String) -> String = { TestHome.response(status, """{"ok":false,"code":"$code","error":"x"}""") }
        for ((r, want) in listOf(
            reply(403, "declined") to Reason.DECLINED, reply(403, "bad_token") to Reason.BAD_CODE, reply(409, "token_used") to Reason.BAD_CODE,
            reply(403, "not_lan") to Reason.UNREACHABLE, reply(500, "internal") to Reason.BAD_REPLY, { _: String -> "" } to Reason.INTERRUPTED, { _: String -> TestHome.ok("<html>") } to Reason.BAD_REPLY,
        )) {
            gateway.enrollReply = r
            assertEquals(want, fails().reason)
            assertEquals(before, keys.issued.keys.toSet(), "$want 后应删除新密钥，保留原有密钥")
            assertNotNull(phone.identity.registered(TestPki.HOST))
        }
    }

    @Test
    fun rejectsMismatchedGrant() {
        val other = TestPki.newDevice()
        val foreignIssuer = TestPki.newDevice("home-root")
        fun chain() = keys.issued.values.single().chain
        for ((name, body) in mapOf<String, () -> String>(
            "别人的证书" to { gateway.enrolled(other.chain) },
            "签发者不符" to { gateway.enrolled(listOf(chain()[0], foreignIssuer.chain[1])) },
            "只有一张证书" to { gateway.enrolled(chain().take(1)) },
            "密钥长度不对" to { gateway.enrolled(chain(), totp = "ABCD") },
            "算法不同" to { gateway.enrolled(chain(), algorithm = "SHA256") },
            "位数不同" to { gateway.enrolled(chain(), digits = 8) },
            "周期不同" to { gateway.enrolled(chain(), period = 60) },
            "设备编号不合法" to { gateway.enrolled(chain(), id = "../x") },
        )) {
            gateway.enrollReply = { TestHome.ok(body()) }
            assertEquals(Reason.BAD_REPLY, fails().reason, name)
            assertEquals(0, keys.issued.size, name)
        }
    }

    @Test
    fun nothingIsSentUnlessHomeIsVerified() {
        for (leaf in listOf(TestPki.publicLeaf, TestPki.wrongHostLeaf)) TestHome(leaf).use { stranger ->
            val e = DeviceEnrollment(phone.config, phone.identity, phone.trust, { _, _, _ -> java.net.Socket("127.0.0.1", stranger.port) })
            assertEquals(Reason.NOT_HOME, fails(e).reason)
            assertEquals(0, stranger.requests.size)
        }
        phone.online = false
        assertEquals(Reason.UNREACHABLE, fails().reason)
        phone.online = true
        phone.vault.lockScreen = false
        assertEquals(Reason.NO_LOCK_SCREEN, fails().reason)
        phone.vault.lockScreen = true
        keys.broken = true
        assertEquals(Reason.NO_SECURE_KEYS, fails().reason)
        keys.broken = false
        fun config(s: String) = phone.enrollment(ServiceConfig.parse("dsh1;origin=https://${TestPki.HOST}:18791$s"))
        assertEquals(Reason.NO_LAN_ADDRESS, fails(config(";enroll=${gateway.token}")).reason)
        assertEquals(Reason.BAD_CODE, fails(config(";lan=192.168.0.122:18791")).reason)
        assertEquals(0, gateway.server.requests.size)
        assertEquals(0, keys.issued.size)
    }

    @Test
    fun cancelledConfirmationCanBeRepeated() {
        val e = phone.enrollment()
        val grant = e.request {}
        phone.vault.outcomes += VaultException.Reason.CANCELLED
        assertEquals(VaultException.Reason.CANCELLED, assertFailsWith<VaultException> { e.finish(grant) }.reason)
        assertNull(phone.identity.registered(TestPki.HOST))
        e.finish(grant)
        assertNotNull(phone.identity.registered(TestPki.HOST))
        assertEquals(1, gateway.server.requests.size, "不用重新扫码")
    }

    @Test
    fun discardRemovesKeyAndKeepsOldRegistration() {
        phone.enroll()
        val old = phone.identity.registered(TestPki.HOST)
        val e = phone.enrollment()
        e.discard(e.request {})
        assertEquals(1, keys.issued.size)
        assertEquals(old, phone.identity.registered(TestPki.HOST))
    }

    @Test
    fun reEnrollmentReplacesDeviceAndSession() {
        phone.enroll()
        phone.session.login()
        assertNotNull(phone.session.cookieFor("https://${TestPki.HOST}:13080/"))
        gateway.enrollReply = { TestHome.ok(gateway.enrolled(keys.issued.values.single { it.name == keys.created.last() }.chain, id = "aaaaaaaaaaaaaaaa")) }
        val old = phone.session.cookieFor("https://${TestPki.HOST}:13080/")!!.substringAfter('=')
        assertTrue(old in files())
        phone.enroll()
        assertTrue(old !in files(), "旧会话不应留在文件里")
        assertEquals(listOf(keys.created.last()), keys.issued.keys.toList(), "旧密钥应删除")
        assertNull(phone.session.cookieFor("https://${TestPki.HOST}:13080/"), "旧会话应清除")
        assertNull(phone.restart().session.cookieFor("https://${TestPki.HOST}:13080/"))
    }

    @Test
    fun cancelStopsWaiting() {
        val waiting = CountDownLatch(1)
        val hold = CountDownLatch(1)
        gateway.onEnroll = { waiting.countDown(); hold.await(10, TimeUnit.SECONDS) }
        val e = phone.enrollment()
        val pool = Executors.newSingleThreadExecutor()
        val f = pool.submit<EnrollException> { fails(e) }
        assertTrue(waiting.await(5, TimeUnit.SECONDS))
        e.cancel()
        assertEquals(Reason.INTERRUPTED, f.get(3, TimeUnit.SECONDS).reason)
        assertEquals(0, keys.issued.size)
        hold.countDown()
        pool.shutdown()
    }

    @Test
    fun nothingSecretInText() {
        val grant = phone.enrollment().request {}
        gateway.enrollReply = { TestHome.response(403, """{"ok":false,"code":"bad_token","error":"${gateway.token} ${gateway.secretText()}"}""") }
        val error = java.io.StringWriter().also { fails().printStackTrace(java.io.PrintWriter(it)) }.toString()
        phone.enroll2(grant)
        for (text in listOf(grant.toString(), error, phone.identity.registered(TestPki.HOST).toString(), phone.identity.toString())) {
            for (s in listOf(gateway.token, gateway.secretText(), "BEGIN CERTIFICATE")) assertTrue(s !in text, text)
        }
    }

    private fun Phone.enroll2(grant: DeviceEnrollment.Grant) = enrollment().finish(grant)

    @Test
    fun damagedRecordMeansNotRegistered() {
        phone.enroll()
        val f = phone.dir.resolve(DeviceIdentity.FILE_NAME).toFile()
        f.writeText(f.readText().dropLast(30))
        assertNull(phone.restart().identity.registered(TestPki.HOST))
        assertNull(phone.restart().identity.keyManager())
    }

    @Test
    fun lostPrivateKeyMeansNotRegistered() {
        phone.enroll()
        keys.issued.clear()
        assertNull(phone.restart().identity.registered(TestPki.HOST))
    }

    /** 旧登记已经读不出来（文件损坏或私钥丢失）时重新登记，旧会话同样不能留下。 */
    @Test
    fun reEnrollmentDropsSessionOfUnreadableRegistration() {
        for (lostKey in listOf(false, true)) {
            val phone = Phone(gateway, keys)
            val name = if (lostKey) "私钥丢失" else "文件损坏"
            val session = phone.dir.resolve(GatewaySession.FILE_NAME).toFile()
            gateway.enrollReply = null
            phone.enroll()
            phone.now += if (lostKey) 120_000 else 0 // 假网关不接受上一轮用过的时间步
            phone.session.login()
            assertTrue("session-value" in session.readText(), name)
            if (lostKey) keys.issued.clear() else phone.dir.resolve(DeviceIdentity.FILE_NAME).toFile().run { writeText(readText().dropLast(30)) }
            val restarted = phone.restart()
            assertNull(restarted.identity.registered(TestPki.HOST), name)
            gateway.enrollReply = { TestHome.ok(gateway.enrolled(keys.issued.getValue(keys.created.last()).chain, id = "bbbbbbbbbbbbbbbb")) }
            restarted.enroll()
            assertFalse(session.exists(), "$name：旧会话不应留在文件里")
        }
    }

    @Test
    fun forgetRemovesEverything() {
        phone.enroll()
        phone.session.login()
        phone.identity.forget()
        assertEquals("", files(), "不留下任何文件内容")
        assertEquals(0, keys.issued.size)
        assertNull(phone.identity.registered(TestPki.HOST))
        assertNull(phone.restart().identity.registered(TestPki.HOST))
    }
}
