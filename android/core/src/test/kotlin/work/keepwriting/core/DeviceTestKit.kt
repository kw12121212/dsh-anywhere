package work.keepwriting.core

import java.net.Socket
import java.security.PrivateKey
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.spec.GCMParameterSpec

/** 软件实现的设备私钥：证书由测试 CA 预先签好，[chainOf] 供假网关按公钥取出。 */
internal class SoftKeys : DeviceKeys {
    val issued = ConcurrentHashMap<String, TestPki.Issued>()
    val created = CopyOnWriteArrayList<String>()

    @Volatile var broken = false

    override fun create(): DeviceKey {
        if (broken) throw java.security.ProviderException("keystore")
        val d = TestPki.newDevice()
        issued[d.name] = d
        created += d.name
        return DeviceKey(d.name, d.chain[0].publicKey, d.private)
    }

    /** 取密钥时先执行；抛异常表示系统密钥库出错。 */
    @Volatile var onFind: () -> Unit = {}

    override fun find(alias: String): PrivateKey? { onFind(); return issued[alias]?.private }
    override fun delete(alias: String) { issued.remove(alias) }
    fun chainOf(spki: ByteArray) = issued.values.single { it.chain[0].publicKey.encoded.contentEquals(spki) }.chain
}

/** 软件实现的保险箱：真的加密，并记录要求用户确认了几次。 */
internal class SoftVault : SecretVault {
    private val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    @Volatile var lockScreen = true
    /** 依次对每次确认生效；用完后都成功。 */
    val outcomes = ArrayDeque<VaultException.Reason?>()
    val prompts = java.util.concurrent.atomic.AtomicInteger()
    /** 用户多久才作答。 */
    @Volatile var answerAfterMs = 0L

    private fun confirm() {
        prompts.incrementAndGet()
        Thread.sleep(answerAfterMs)
        synchronized(outcomes) { outcomes.removeFirstOrNull() }?.let { throw VaultException(it) }
    }

    override fun ready() = lockScreen

    override fun seal(secret: ByteArray, context: ByteArray): Sealed {
        confirm()
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key); updateAAD(context) }
        return Sealed(c.iv, c.doFinal(secret))
    }

    override fun open(sealed: Sealed, context: ByteArray): ByteArray {
        confirm()
        return try {
            Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, sealed.iv)); updateAAD(context) }.doFinal(sealed.data)
        } catch (_: AEADBadTagException) {
            throw VaultException(VaultException.Reason.FAILED)
        }
    }
}

/**
 * 扮演家里的登记口与认证网关，规则照 tools/dsh-authgw：防重放、统一的 401、错误码、换证。
 * 真实网关的行为由 interop-smoke 另行核对。
 */
internal class FakeGateway(private val keys: SoftKeys) : AutoCloseable {
    val secret = ByteArray(20) { (it * 7 + 3).toByte() }
    val token = "0123456789abcdef0123456789abcdef"
    var enrollReply: ((defaultReply: String) -> String)? = null
    var onEnroll: () -> Unit = {}
    @Volatile var now = { 0L }
    @Volatile var deviceError: String? = null
    @Volatile var renewDue = false
    @Volatile var renewReply: String? = null
    /** 替换下一次状态答复，只用一次。 */
    @Volatile var nextStatus: (() -> String)? = null
    /** 前几次登录照常处理，但不送回答复。 */
    @Volatile var dropLoginReplies = 0
    @Volatile var loginReply: String? = null
    @Volatile var setCookie: (value: String) -> String = { "__Host-dsh_gw_session=$it; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict" }
    /** 发现服务的答复；null 表示这台服务没有发现接口。 */
    @Volatile var discovery: (() -> String)? = null
    val codes = CopyOnWriteArrayList<String>()
    val sessions: MutableSet<String> = ConcurrentHashMap.newKeySet()
    private var lastStep = Long.MIN_VALUE
    private var issuedSessions = 0

    val server = TestHome(respond = ::respond)
    fun paths() = server.requests.map { it.substringBefore(" HTTP/") }

    private fun error(status: Int, code: String, headers: String = "") = TestHome.response(status, """{"ok":false,"code":"$code","error":"说明"}""", headers)

    private fun field(body: String, name: String) = ((Json.parse(body) as Json.Value.Object).members[name] as Json.Value.StringValue).value

    private fun respond(r: String): String {
        val body = r.substringAfter("\r\n\r\n")
        if (r.startsWith("POST /enroll ")) { pairs += (Json.parse(body) as Json.Value.Object).members["pair"]?.let { (it as Json.Value.StringValue).value }; return enroll(body) }
        for (step in listOf("ack", "receipt")) if (r.startsWith("POST /enroll/$step ")) return confirmed(step, body)
        if (r.startsWith("POST /enroll/preflight ")) return preflightReply?.invoke() ?: checked(body) ?: TestHome.ok("""{"ok":true,"label":"老板的手机"}""")
        if (r.startsWith("GET /api/discovery/v1 ")) discovery?.let { return it() }
        deviceError?.let { return error(403, it) }
        val cookie = Regex("(?i)\r\nCookie: __Host-dsh_gw_session=([^\r]*)").find(r)?.groupValues?.get(1).orEmpty()
        val authed = cookie in sessions
        return when (r.substringBefore(" HTTP/")) {
            "GET /__gw/api/status" -> nextStatus?.also { nextStatus = null }?.invoke() ?: TestHome.ok("""{"authenticated":$authed,"device":"手机","cert_not_after":"2027-01-01T00:00:00Z","renew_due":$renewDue}""")
            "POST /__gw/api/login" -> login(field(body, "code"))
            "POST /__gw/api/logout" -> { sessions.remove(cookie); TestHome.ok("""{"ok":true}""") }
            "POST /__gw/api/renew" -> renewReply ?: if (!authed) error(401, "login_required") else error(409, "not_due")
            else -> if (r.startsWith("GET /__gw/")) error(404, "not_found") else if (authed) TestHome.ok("dsh") else error(401, "login_required")
        }
    }

    @Synchronized
    private fun login(code: String): String {
        codes += code
        loginReply?.let { return it }
        val cur = Totp.step(now())
        val step = (cur - 1..cur + 1).firstOrNull { it > lastStep && Totp.code(secret, it) == code } ?: return error(401, "invalid_code")
        lastStep = step
        val value = "session-value-${"%030d".format(++issuedSessions)}"
        sessions += value
        if (dropLoginReplies > 0) { dropLoginReplies--; return "" }
        return TestHome.ok("""{"ok":true}""", "Set-Cookie: ${setCookie(value)}\r\n")
    }

    /** 每次正式登记带的配对码承诺；本机登记没有。 */
    val pairs = CopyOnWriteArrayList<String?>()
    @Volatile var preflightReply: (() -> String)? = null

    /** 注册码与持有证明不对时给出拒绝。 */
    private fun checked(body: String): String? {
        if (field(body, "token") != token) return error(403, "bad_token")
        val spki = Base64.getDecoder().decode(field(body, "spki"))
        val ok = java.security.Signature.getInstance("SHA256withECDSA").run {
            initVerify(java.security.KeyFactory.getInstance("EC").generatePublic(java.security.spec.X509EncodedKeySpec(spki)))
            update("dsh-enroll-v1\u0000$token\u0000".toByteArray() + spki)
            verify(Base64.getDecoder().decode(field(body, "proof")))
        }
        return if (ok) null else error(400, "bad_proof")
    }

    /** 之后登记的设备编号。 */
    @Volatile var deviceId = "00112233445566aa"

    private fun enroll(body: String): String {
        onEnroll()
        checked(body)?.let { return it }
        val spki = Base64.getDecoder().decode(field(body, "spki"))
        val reply = TestHome.ok(enrolled(keys.chainOf(spki), pending = "\"confirm\":\"ack-v1\"" in body))
        return enrollReply?.invoke(reply) ?: reply
    }

    /** 替换回执与签收的答复；请求本身照常核对。 */
    @Volatile var ackReply: ((defaultReply: String) -> String)? = null
    @Volatile var receiptReply: ((defaultReply: String) -> String)? = null

    /** 远程登记按 y 之后手机发来的两步，签名原文照 enroll.go 的 confirmMessage 另写一遍。 */
    private fun confirmed(step: String, body: String): String {
        val spki = Base64.getDecoder().decode(field(body, "spki"))
        val id = field(body, "device_id")
        val ok = field(body, "token") == token && id == deviceId && java.security.Signature.getInstance("SHA256withECDSA").run {
            initVerify(java.security.KeyFactory.getInstance("EC").generatePublic(java.security.spec.X509EncodedKeySpec(spki)))
            update("dsh-enroll-$step-v1".toByteArray() + 0 + token.toByteArray() + 0 + id.toByteArray() + 0 + spki)
            verify(Base64.getDecoder().decode(field(body, "proof")))
        }
        if (!ok) return error(403, "bad_proof")
        val reply = TestHome.ok(if (step == "ack") """{"ok":true,"activated":true,"device_id":"$id"}""" else """{"ok":true}""")
        return (if (step == "ack") ackReply else receiptReply)?.invoke(reply) ?: reply
    }

    fun enrolled(chain: List<java.security.cert.X509Certificate>, id: String = deviceId, totp: String = secretText(), algorithm: String = "SHA1", digits: Int = 6, period: Int = 30, pending: Boolean = false) =
        """{"ok":true,${if (pending) "\"pending\":true," else ""}"device_id":"$id","cert_chain":${pems(chain)},"totp":{"secret":"$totp","algorithm":"$algorithm","digits":$digits,"period":$period}}"""

    fun renewed(chain: List<java.security.cert.X509Certificate>) = TestHome.ok("""{"ok":true,"cert_chain":${pems(chain)}}""")

    private fun pems(chain: List<java.security.cert.X509Certificate>) = Json.encode(
        Json.Value.Array(chain.map { Json.Value.StringValue("-----BEGIN CERTIFICATE-----\n" + Base64.getMimeEncoder(64, "\n".toByteArray()).encodeToString(it.encoded) + "\n-----END CERTIFICATE-----\n") }),
    )

    fun secretText(): String {
        val alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
        return secret.joinToString("") { (it.toInt() and 0xff).toString(2).padStart(8, '0') }.chunked(5).joinToString("") { alphabet[it.toInt(2)].toString() }
    }

    override fun close() = server.close()
}

/** 一台手机：同一个目录可以「重启」出新的实例。 */
internal class Phone(val gateway: FakeGateway, val keys: SoftKeys, val vault: SoftVault = SoftVault(), val dir: java.nio.file.Path = java.nio.file.Files.createTempDirectory("phone")) {
    @Volatile var now = 1_800_000_000_000L
    val slept = CopyOnWriteArrayList<Long>()
    @Volatile var online = true
    val dials = CopyOnWriteArrayList<Pair<String, Int>>()
    val identity = DeviceIdentity(dir, keys, vault)
    val trust = TlsTrust(listOf(TestPki.homeRoot, TestPki.backupRoot), identity::keyManager, TestPki.systemFactory)
    val config: ServiceConfig.Parsed = ServiceConfig.parse("dsh1;origin=https://${TestPki.HOST}:18791;lan=192.168.77.1:18791;relay=203.0.113.10:18791;enroll=${gateway.token}")
    val connector = HomeConnector(
        { h, p -> if (h == TestPki.HOST && p == 13080) HomeTarget(listOf(Route(RouteKind.LAN, "192.168.77.1", 13080)), false) else null },
        trust, ::dial, ::dial,
    )
    val session = GatewaySession(identity, dir, connector, { "https://${TestPki.HOST}:13080" }, { now }, { ms -> slept += ms; now += ms })

    init { gateway.now = { now } }

    fun dial(host: String, port: Int, @Suppress("UNUSED_PARAMETER") timeoutMs: Int): Socket {
        dials += host to port
        if (!online) throw java.net.ConnectException("refused")
        return Socket("127.0.0.1", gateway.server.port)
    }

    fun enrollment(c: ServiceConfig.Parsed = config, t: TlsTrust = trust) = DeviceEnrollment(c, identity, t, ::dial, ::dialTailnet, { tailnetWaits.incrementAndGet(); tailnetUp }, { slept += it })

    // ---- 远程登记 ----
    @Volatile var tailnetUp = true
    val tailnetWaits = java.util.concurrent.atomic.AtomicInteger()
    val tailnetDials = CopyOnWriteArrayList<Pair<String, Int>>()
    val remoteConfig: ServiceConfig.Parsed = ServiceConfig.parse("${config.config.line};enroll=${gateway.token};enrollhost=${TestPki.HOST}:13083")

    private fun dialTailnet(host: String, port: Int, @Suppress("UNUSED_PARAMETER") timeoutMs: Int): Socket {
        tailnetDials += host to port
        if (!online) throw java.net.ConnectException("refused")
        return Socket("127.0.0.1", gateway.server.port)
    }
    fun enroll() = enrollment().run { request {}.also(::finish) }

    /** 登记后重启，手里不再有明文密钥。 */
    fun enrolledAndRestarted(): Phone { enroll(); return restart() }
    fun restart() = Phone(gateway, keys, vault, dir).also { it.now = now }
    fun dispose() {
        dir.toFile().deleteRecursively()
    }
}
