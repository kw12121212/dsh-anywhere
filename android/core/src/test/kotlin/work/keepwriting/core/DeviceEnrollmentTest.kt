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
    fun tearDown() {
        gateway.close()
        phone.dispose()
    }

    private fun fails(e: DeviceEnrollment = phone.enrollment()) = assertFailsWith<EnrollException> { e.request {} }
    private fun files() = phone.dir.toFile().walk().filter(File::isFile).joinToString("\n") { it.readText() }

    @Test
    fun approvedEnrollmentIsStoredSealed() {
        var shown = ""
        val e = phone.enrollment()
        val grant = e.request { shown = it }
        assertEquals(listOf("192.168.77.1" to 13082), phone.dials.toList(), "只连局域网注册口")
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
        assertEquals(List(2) { TestPki.HOST to 13083 }, phone.tailnetDials.toList(), "预检与登记都走 Tailscale")
        assertEquals(emptyList(), phone.dials.toList(), "不直连局域网")
        assertEquals(1, phone.tailnetWaits.get())
        assertEquals(listOf("POST /enroll/preflight", "POST /enroll"), gateway.paths())
        assertTrue(gateway.server.requests.all { "\r\nHost: ${TestPki.HOST}:13083\r\n" in it }, "按规范主机名提交")
        assertEquals(DeviceEnrollment.fingerprint(keys.issued.values.single().chain[0].publicKey.encoded), shown)
        assertTrue(Regex("([0-9A-F]{4} ){3}[0-9A-F]{4}").matches(shown), "与家里终端的写法一致")
        phone.identity.commit(e.stage(grant))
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
        for ((code, want) in listOf("pair_failed" to Reason.PAIR_REJECTED, "bad_pair" to Reason.BAD_REPLY, "declined" to Reason.DECLINED, "token_used" to Reason.BAD_CODE)) {
            gateway.enrollReply = { TestHome.response(403, """{"ok":false,"code":"$code","error":"x"}""") }
            check(want, code)
        }
        assertEquals(1, phone.dials.size, "只有第一次本机登记走局域网，失败后也不回落")
    }

    // [req:device-sign-in#phone-enrollment]（remote-pair-after-preflight）
    @Test
    fun remotePairAfterPreflightIsShownAndSubmitted() {
        val seen = mutableListOf<Any>()
        gateway.onEnroll = { seen += "submitted" }
        val e = phone.enrollment(phone.remoteConfig)
        val grant = e.request(onPairing = { seen.add(listOf(it, gateway.paths())) }) { seen += "fingerprint" }
        assertEquals("fingerprint", seen[0], "指纹照常显示")
        val (pairing, before) = seen[1] as List<*>
        assertEquals(listOf("POST /enroll/preflight"), before, "预检之后、提交之前显示")
        assertEquals(listOf<Any>("submitted"), seen.drop(2))
        pairing as DeviceEnrollment.Pairing
        assertTrue(Regex("[0-9]{6}").matches(pairing.code))
        assertEquals(TestPki.HOST to "老板的手机", pairing.host to pairing.label)
        assertEquals(listOf<String?>(DeviceEnrollment.pairCommit(gateway.token, pairing.code)), gateway.pairs.toList())
        assertTrue(gateway.server.requests.none { "\"${pairing.code}\"" in it }, "明文码不发出去")
        phone.identity.commit(e.stage(grant))
        for (secret in listOf(pairing.code, gateway.pairs.single()!!)) {
            assertTrue(secret !in files(), "不落盘")
            for (text in listOf(pairing.toString(), grant.toString(), e.toString())) assertTrue(secret !in text)
        }
        assertEquals(6, List(200) { DeviceEnrollment.newPairCode() }.also { assertTrue(it.toSet().size > 150, "每次都是新的") }.map { it.length }.toSet().single())
    }

    // [req:device-sign-in#phone-enrollment]（remote-pair-after-preflight）
    @Test
    fun remotePreflightFailureShowsNoPairCode() {
        fun reply(status: Int, body: String): () -> String = { TestHome.response(status, body) }
        for ((r, want) in listOf(
            reply(403, """{"ok":false,"code":"bad_token","error":"x"}""") to Reason.BAD_CODE,
            reply(409, """{"ok":false,"code":"token_used","error":"x"}""") to Reason.BAD_CODE,
            reply(404, """{"ok":false,"code":"not_found","error":"x"}""") to Reason.BAD_REPLY,
            reply(200, """{"ok":true}""") to Reason.BAD_REPLY,
            reply(200, """{"ok":true,"label":" "}""") to Reason.BAD_REPLY,
            reply(200, """{"ok":true,"label":"${"长".repeat(41)}"}""") to Reason.BAD_REPLY,
            { "" } to Reason.INTERRUPTED,
        )) {
            gateway.preflightReply = r
            val e = phone.enrollment(phone.remoteConfig)
            assertEquals(want, assertFailsWith<EnrollException> { e.request(onPairing = { error("预检没通过就出码") }) {} }.reason)
        }
        phone.tailnetUp = false
        assertFailsWith<EnrollException> { phone.enrollment(phone.remoteConfig).request(onPairing = { error("没有就绪就出码") }) {} }
        assertEquals(0, gateway.pairs.size, "没有提交登记")
        assertEquals(0, keys.issued.size)
        // 预检期间取消：不出码，也不提交
        phone.tailnetUp = true
        val e = phone.enrollment(phone.remoteConfig)
        gateway.preflightReply = { e.cancel(); TestHome.ok("""{"ok":true,"label":"x"}""") }
        assertEquals(Reason.INTERRUPTED, assertFailsWith<EnrollException> { e.request(onPairing = { error("取消后仍出码") }) {} }.reason)
        assertEquals(0, gateway.pairs.size)
    }

    @Test
    fun pairCommitMatchesSharedVectors() {
        val cases = ((Json.parse(File("..", "..").resolve("testdata/enroll-pair-vectors.json").readText()) as Json.Value.Object).members["cases"] as Json.Value.Array).items
        assertTrue(cases.size >= 3)
        for (c in cases) {
            fun text(k: String) = ((c as Json.Value.Object).members[k] as Json.Value.StringValue).value
            assertEquals(text("commit"), DeviceEnrollment.pairCommit(text("token"), text("code")), text("name"))
        }
    }

    // [req:device-sign-in#phone-enrollment]（remote-pair-failed）
    @Test
    fun remotePairFailureKeepsOldRegistration() {
        phone.enroll()
        val old = phone.identity.registered(TestPki.HOST)
        val before = files()
        gateway.enrollReply = { TestHome.response(403, """{"ok":false,"code":"pair_failed","error":"x"}""") }
        var code = ""
        val e = assertFailsWith<EnrollException> { phone.enrollment(phone.remoteConfig).request(onPairing = { code = it.code }) {} }
        assertEquals(Reason.PAIR_REJECTED, e.reason)
        assertEquals(old, phone.identity.registered(TestPki.HOST))
        assertEquals(before, files())
        assertEquals(1, keys.issued.size, "新密钥已删除")
        val trace = java.io.StringWriter().also { e.printStackTrace(java.io.PrintWriter(it)) }.toString()
        for (secret in listOf(code, gateway.pairs.last()!!, gateway.token)) assertTrue(secret !in trace)
        gateway.enrollReply = null
        var second = ""
        phone.enrollment(phone.remoteConfig).request(onPairing = { second = it.code }) {}
        assertEquals(DeviceEnrollment.pairCommit(gateway.token, second), gateway.pairs.last(), "重新发起用新的码")
    }

    // [req:device-sign-in#phone-enrollment]（local-no-pairing）
    @Test
    fun localEnrollmentHasNoPairing() {
        val e = phone.enrollment()
        val grant = e.request(onPairing = { error("本机登记不应出码") }) {}
        e.finish(grant)
        assertFailsWith<IllegalStateException> { e.receipt(grant) }
        assertEquals(listOf("POST /enroll"), gateway.paths(), "不预检，也不回执、不签收")
        assertEquals(listOf<String?>(null), gateway.pairs.toList())
        assertEquals(setOf("token", "spki", "proof"), sent("/enroll").single().keys, "不声明两段确认")
    }

    /** 发往 [path] 的各次请求的正文。 */
    private fun sent(path: String) = gateway.server.requests.filter { it.startsWith("POST $path ") }
        .map { r -> (Json.parse(r.substringAfter("\r\n\r\n")) as Json.Value.Object).members.mapValues { (it.value as Json.Value.StringValue).value } }

    // [req:device-sign-in#phone-enrollment]（remote-confirm-saved-then-success、remote-old-gateway-fails、remote-ack-failed-rolls-back）
    @Test
    fun remoteEnrollmentUsesTwoSidedProtocol() {
        // 签名原文与网关逐字节一致：two_sided_test.go 写的是同一组固定值
        val vector = ((Json.parse(File("..", "..").resolve("testdata/device-auth-vectors.json").readText()) as Json.Value.Object).members["enroll_proof"] as Json.Value.Object).members
        fun text(k: String) = (vector[k] as Json.Value.StringValue).value
        for ((domain, want) in mapOf(
            "dsh-enroll-ack-v1" to "1d73cc26eb0786f5db49bf33b42185df1ff086bf280a5cd9c0a675fcea7c404f",
            "dsh-enroll-receipt-v1" to "df7a40d39f2584a92f35b397b6608dd2ba9915670dcc222c5640bbf3e3e6f974",
        )) {
            val raw = DeviceEnrollment.confirmMessage(domain, text("token"), "0123456789abcdef", java.util.Base64.getDecoder().decode(text("spki_base64")))
            assertEquals(want, java.security.MessageDigest.getInstance("SHA-256").digest(raw).joinToString("") { "%02x".format(it) }, domain)
        }

        val e = phone.enrollment(phone.remoteConfig)
        val grant = e.request {}
        assertEquals(listOf("ack-v1", "ack-v1"), (sent("/enroll/preflight") + sent("/enroll")).map { it["confirm"] })
        assertFailsWith<IllegalStateException> { e.finish(grant) }
        val staged = e.stage(grant)
        assertNull(phone.identity.registered(TestPki.HOST), "家里激活之前不生效")
        e.ack(grant)
        phone.identity.commit(staged)
        e.receipt(grant)
        assertNotNull(phone.identity.registered(TestPki.HOST))
        assertEquals(listOf("POST /enroll/preflight", "POST /enroll", "POST /enroll/ack", "POST /enroll/receipt"), gateway.paths())
        assertEquals(List(4) { TestPki.HOST to 13083 }, phone.tailnetDials.toList(), "都走内嵌 Tailscale")
        assertEquals(0, phone.dials.size)
        // 两步的签名各绑各的用途，互换不能通过
        val public = grant.key.public
        fun verifies(domain: String, proof: String) = java.security.Signature.getInstance("SHA256withECDSA").run {
            initVerify(public)
            update(DeviceEnrollment.confirmMessage(domain, gateway.token, grant.deviceId, public.encoded))
            verify(java.util.Base64.getDecoder().decode(proof))
        }
        for (step in listOf("ack", "receipt")) {
            val body = sent("/enroll/$step").single()
            assertEquals(setOf("token", "spki", "proof", "device_id"), body.keys)
            for (domain in listOf("ack", "receipt")) assertEquals(domain == step, verifies("dsh-enroll-$domain-v1", body.getValue("proof")))
        }

        // 家里没有明确说已激活这台设备，就不算成功，也不重试
        for ((name, reply) in mapOf(
            "没有 activated" to TestHome.ok("""{"ok":true,"device_id":"${grant.deviceId}"}"""),
            "activated 为假" to TestHome.ok("""{"ok":true,"activated":false,"device_id":"${grant.deviceId}"}"""),
            "别的设备" to TestHome.ok("""{"ok":true,"activated":true,"device_id":"ffffffffffffffff"}"""),
            "不是 JSON" to TestHome.ok("<html>"),
            "已经关闭" to TestHome.response(410, """{"ok":false,"code":"closed","error":"x"}"""),
            "被拒绝" to TestHome.response(403, """{"ok":false,"code":"bad_proof","error":"x"}"""),
            "家里出错" to TestHome.response(500, """{"ok":false,"code":"internal","error":"x"}"""),
        )) {
            val before = sent("/enroll/ack").size
            gateway.ackReply = { reply }
            assertEquals(Reason.NOT_CONFIRMED, assertFailsWith<EnrollException> { e.ack(grant) }.reason, name)
            assertEquals(1, sent("/enroll/ack").size - before, "$name：不重试")
        }

        // 旧网关不标明待确认：不接受
        for (reply in listOf<() -> String>({ gateway.enrolled(newest()) }, { gateway.enrolled(newest(), pending = true).replace("true,\"device_id\"", "\"yes\",\"device_id\"") })) {
            gateway.enrollReply = { TestHome.ok(reply()) }
            assertEquals(Reason.BAD_REPLY, fails(phone.enrollment(phone.remoteConfig)).reason)
            assertEquals(setOf(grant.key.alias), keys.issued.keys.toSet(), "新密钥应删除")
        }
    }

    private fun newest() = keys.issued.getValue(keys.created.last()).chain

    // [req:device-sign-in#phone-enrollment]（remote-confirm-saved-then-success）
    @Test
    fun remoteAckRetriesTransientThenSucceeds() {
        val e = phone.enrollment(phone.remoteConfig)
        val grant = e.request {}
        var lost = 2
        gateway.ackReply = { if (lost-- > 0) "" else it } // 家里已处理，答复丢在路上
        e.ack(grant)
        assertEquals(3, sent("/enroll/ack").size)
        assertEquals(listOf(500L, 1000L), phone.slept.toList())

        gateway.ackReply = { "" }
        assertEquals(Reason.NOT_CONFIRMED, assertFailsWith<EnrollException> { e.ack(grant) }.reason, "一直没有答复，不说成等待中断")
        assertEquals(6, sent("/enroll/ack").size, "次数有限")

        phone.online = false
        val dialed = phone.tailnetDials.size
        assertEquals(Reason.NOT_CONFIRMED, assertFailsWith<EnrollException> { e.ack(grant) }.reason, "登记口已经关了")
        assertEquals(3, phone.tailnetDials.size - dialed)
        phone.online = true

        lost = 1
        gateway.receiptReply = { if (lost-- > 0) "" else it }
        e.receipt(grant)
        assertEquals(2, sent("/enroll/receipt").size)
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
        assertEquals(Reason.BAD_CODE, fails(config(";lan=192.168.77.1:18791")).reason)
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
            try {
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
            } finally {
                phone.dispose()
            }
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
