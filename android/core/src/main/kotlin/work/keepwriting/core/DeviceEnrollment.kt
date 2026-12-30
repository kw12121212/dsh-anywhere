package work.keepwriting.core

import java.net.ConnectException
import java.net.Socket
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.Signature
import java.security.cert.X509Certificate
import java.util.Base64

/** 登记没有完成；信息里不含注册码，也不含家里返回的原文。 */
class EnrollException(val reason: Reason) : Exception("登记没有完成：$reason") {
    enum class Reason {
        /** 一行配置里没有局域网地址。 */
        NO_LAN_ADDRESS,
        /** 手机没有设置锁屏。 */
        NO_LOCK_SCREEN,
        /** 手机安全区无法生成密钥；不改用别的存储方式。 */
        NO_SECURE_KEYS,
        /** 连不上家里电脑：不在家里局域网，远程登记时内嵌 Tailscale 没有就绪，或登记命令没在运行。 */
        UNREACHABLE,
        /** 对方不是家里电脑：证书不受信任。 */
        NOT_HOME,
        /** 注册码缺失、无效或已用过。 */
        BAD_CODE,
        /** 远程登记的配对码录错次数用尽，或窗口在录入之前关闭。 */
        PAIR_REJECTED,
        /** 家里电脑没有同意。 */
        DECLINED,
        /** 等待时连接断开：登记窗口超时、命令退出或本机取消。 */
        INTERRUPTED,
        /** 家里返回的内容不合要求。 */
        BAD_REPLY,
        /** 远程登记已在本机保存，但没有得到家里的激活确认：绑定没有完成，原有绑定不变。 */
        NOT_CONFIRMED,
    }
}

/**
 * 登记这台手机（device-sign-in/phone-enrollment），协议见 tools/dsh-authgw/enroll.go。
 * 默认在家里局域网；登记码带远程登记地址时只经内嵌 Tailscale，不碰局域网地址，并且先预检：
 * 家里认可注册码与私钥证明之后，才生成配对码给用户看，请求里只带它的承诺。
 * 分两步：[request] 等家里电脑同意，[finish] 请用户确认一次并保存；[finish] 失败可以重试，放弃时调用 [discard]。
 * 远程登记时家里同意后设备还没有生效，第二步改为 [stage] 保存、[ack] 请家里激活，成功后替换原有登记并 [receipt] 签收。
 * 两个拨号的第三个参数都是建连超时毫秒数；[tailnetReady] 限时等内嵌 Tailscale 就绪，返回是否可用，只在远程登记时调用。
 * 全部在后台线程调用。
 */
class DeviceEnrollment(
    private val scanned: ServiceConfig.Parsed,
    private val identity: DeviceIdentity,
    private val trust: TlsTrust,
    private val dialDirect: (String, Int, Int) -> Socket,
    private val dialTailnet: (String, Int, Int) -> Socket = { _, _, _ -> throw ConnectException("没有内嵌 Tailscale") },
    private val tailnetReady: () -> Boolean = { false },
    private val sleep: (Long) -> Unit = Thread::sleep,
) {
    /** 预检通过后给用户看的配对码与登记目标，只在内存里。不是 data class：避免码随 toString 进入日志。 */
    class Pairing internal constructor(val code: String, val host: String, val label: String) {
        override fun toString() = "Pairing($host)"
    }

    /** 家里已同意、尚未保存的登记，只在内存里。 */
    class Grant internal constructor(
        internal val host: String,
        internal val deviceId: String,
        internal val key: DeviceKey,
        internal val chain: List<X509Certificate>,
        internal var secret: ByteArray?,
    ) {
        internal fun wipe() { secret?.fill(0); secret = null }
        override fun toString() = "Grant($deviceId)"
    }

    private val lock = Any()
    private var socket: Socket? = null
    private var cancelled = false

    /** 从其他线程停止等待，[request] 随即以 INTERRUPTED 结束。 */
    fun cancel() = synchronized(lock) {
        cancelled = true
        try { socket?.close() } catch (_: Exception) {}
    }

    /**
     * 提交公钥并阻塞到家里电脑作答，最长约 5 分钟。[onFingerprint] 收到公钥指纹，供用户与电脑上显示的核对。
     * [onPairing] 只在远程登记的预检通过后调用一次；这里不保留配对码，返回或抛异常后界面也应丢弃它。
     */
    fun request(onPairing: (Pairing) -> Unit = {}, onFingerprint: (String) -> Unit): Grant {
        val at = scanned.enrollHost ?: scanned.config.lan?.let { HostPort(it.host, PORT) } ?: throw EnrollException(EnrollException.Reason.NO_LAN_ADDRESS)
        val token = scanned.enrollToken ?: throw EnrollException(EnrollException.Reason.BAD_CODE)
        if (!identity.vault.ready()) throw EnrollException(EnrollException.Reason.NO_LOCK_SCREEN)
        if (scanned.enrollHost != null && !tailnetReady()) throw EnrollException(EnrollException.Reason.UNREACHABLE)
        val key = try { identity.keys.create() } catch (_: Exception) { throw EnrollException(EnrollException.Reason.NO_SECURE_KEYS) }
        var granted: Grant? = null
        try {
            onFingerprint(fingerprint(key.public.encoded))
            return exchange(key, at, token, onPairing).also { granted = it }
        } finally {
            if (granted == null) identity.keys.delete(key.alias)
        }
    }

    /**
     * 本机登记：请用户确认一次，加密保存，替换原有登记。抛异常时原有登记不变，可以重试。
     * [beforeSave] 在用户确认之后、开始保存之前执行；它抛异常就不保存。
     */
    fun finish(grant: Grant, beforeSave: () -> Unit = {}) {
        check(scanned.enrollHost == null) { "远程登记要等家里激活" }
        identity.replace(sealed(grant, beforeSave))
    }

    /** 远程登记：同 [finish]，但只写进文件，原有登记仍在使用；家里激活后由调用方决定生效还是撤回。 */
    internal fun stage(grant: Grant, beforeSave: () -> Unit = {}): DeviceIdentity.Staged = identity.stage(sealed(grant, beforeSave))

    private fun sealed(grant: Grant, beforeSave: () -> Unit): DeviceRecord {
        val secret = checkNotNull(grant.secret) { "这次登记已经结束" }
        val sealed = identity.vault.seal(secret, DeviceRecord.context(grant.host, grant.deviceId))
        beforeSave()
        return DeviceRecord(grant.host, grant.deviceId, grant.key.alias, grant.chain, sealed)
    }

    /**
     * 告诉家里：用户已确认，登记已保存。返回即家里已激活这台设备；没有得到激活确认时一律抛 NOT_CONFIRMED。
     * 答复可能丢在路上，连接出错时再试两次；家里对重复的回执照常答复。
     */
    fun ack(grant: Grant) {
        val m = try {
            confirm(grant, "/enroll/ack", ACK_DOMAIN, ACK_MS)
        } catch (_: Exception) {
            throw EnrollException(EnrollException.Reason.NOT_CONFIRMED)
        }
        if (m["activated"] != Json.Value.BoolValue(true) || m.string("device_id") != grant.deviceId) throw EnrollException(EnrollException.Reason.NOT_CONFIRMED)
    }

    /** 告诉家里：已收到激活成功，登记命令可以结束。没有送达时家里会撤销这台设备。 */
    fun receipt(grant: Grant) { confirm(grant, "/enroll/receipt", RECEIPT_DOMAIN, RECEIPT_MS) }

    private fun confirm(grant: Grant, path: String, domain: String, waitMs: Int): Map<String, Json.Value> {
        val at = checkNotNull(scanned.enrollHost) { "本机登记没有这一步" }
        val token = checkNotNull(scanned.enrollToken)
        val body = signed(grant.key, token, confirmMessage(domain, token, grant.deviceId, grant.key.public.encoded)) + ("device_id" to grant.deviceId)
        for (failed in 1..<CONFIRM_ATTEMPTS) {
            try {
                return post(at, path, body, waitMs)
            } catch (e: EnrollException) {
                if (e.reason != EnrollException.Reason.INTERRUPTED && e.reason != EnrollException.Reason.UNREACHABLE) throw e
            }
            sleep(RETRY_MS * failed)
        }
        return post(at, path, body, waitMs)
    }

    /** 放弃还没有保存的登记。家里电脑上已经多出一台设备，需要在那里吊销。 */
    fun discard(grant: Grant) {
        grant.wipe()
        if (identity.registered(grant.host)?.alias != grant.key.alias) identity.keys.delete(grant.key.alias)
    }

    private fun exchange(key: DeviceKey, at: HostPort, token: String, onPairing: (Pairing) -> Unit): Grant {
        val host = scanned.config.host
        val local = signed(key, token, proofMessage(token, key.public.encoded))
        if (scanned.enrollHost == null) return accept(post(at, "/enroll", local, WAIT_MS), host, key) ?: throw EnrollException(EnrollException.Reason.BAD_REPLY)
        val signed = local + ("confirm" to CONFIRM_CAPABILITY)
        val label = post(at, "/enroll/preflight", signed, PREFLIGHT_MS).string("label")?.takeIf(::readable) ?: throw EnrollException(EnrollException.Reason.BAD_REPLY)
        if (synchronized(lock) { cancelled }) throw EnrollException(EnrollException.Reason.INTERRUPTED)
        val code = newPairCode()
        onPairing(Pairing(code, host, label))
        val m = post(at, "/enroll", signed + ("pair" to pairCommit(token, code)), WAIT_MS)
        // 没有标明待确认的是旧网关：它不等手机确认就算完成，不能接受
        return m.takeIf { it["pending"] == Json.Value.BoolValue(true) }?.let { accept(it, host, key) } ?: throw EnrollException(EnrollException.Reason.BAD_REPLY)
    }

    /** 各登记请求共有的内容：注册码、公钥与对 [message] 的签名。 */
    private fun signed(key: DeviceKey, token: String, message: ByteArray): Map<String, String> {
        val proof = Signature.getInstance("SHA256withECDSA").run { initSign(key.private); update(message); sign() }
        return mapOf("token" to token, "spki" to Base64.getEncoder().encodeToString(key.public.encoded), "proof" to Base64.getEncoder().encodeToString(proof))
    }

    /** 每次新建连接，先核对家里证书再发内容；不是 200 时按家里给的错误码抛出。 */
    private fun post(at: HostPort, path: String, body: Map<String, String>, waitMs: Int): Map<String, Json.Value> {
        val dial = if (scanned.enrollHost != null) dialTailnet else dialDirect
        val direct = DirectConnector({ _, _ -> dial(at.host, at.port, CONNECT_TIMEOUT_MS).also(::hold) }, trust.home)
        var verified = false
        val connector = object : Connector {
            override fun open(host: String, port: Int, secure: Boolean, readTimeoutMs: Int) = direct.open(host, port, secure, readTimeoutMs).also { verified = true }
        }
        val reply = try {
            HttpSocket(connector, waitMs).request(
                "POST", "https://${scanned.config.host}:${at.port}$path", listOf("Content-Type" to "application/json"),
                Json.encode(Json.Value.Object(body.mapValues { Json.Value.StringValue(it.value) })).toByteArray(), maxBody = MAX_BODY,
            )
        } catch (e: Exception) {
            throw EnrollException(
                when {
                    verified || synchronized(lock) { cancelled } -> EnrollException.Reason.INTERRUPTED
                    HomeConnector.classify(e) == RouteFailure.UNTRUSTED -> EnrollException.Reason.NOT_HOME
                    else -> EnrollException.Reason.UNREACHABLE
                },
            )
        }
        val m = (Json.parse(reply.bodyText()) as? Json.Value.Object)?.members.orEmpty()
        if (reply.status != 200) throw EnrollException(REFUSALS[m.string("code")] ?: EnrollException.Reason.BAD_REPLY)
        return m
    }

    private fun hold(s: Socket) = synchronized(lock) {
        socket = s
        if (cancelled) s.close()
    }

    private fun accept(m: Map<String, Json.Value>, host: String, key: DeviceKey): Grant? {
        val id = m.string("device_id")?.takeIf(DEVICE_ID::matches) ?: return null
        val chain = DeviceIdentity.acceptChain(m["cert_chain"], key.public) ?: return null
        val totp = (m["totp"] as? Json.Value.Object)?.members ?: return null
        if (totp.string("algorithm") != "SHA1" || totp["digits"] != Json.Value.NumberValue("6") || totp["period"] != Json.Value.NumberValue("30")) return null
        val secret = totp.string("secret")?.let(Totp::decodeSecret) ?: return null
        return Grant(host, id, key, chain, secret)
    }

    companion object {
        /** 局域网登记口固定端口（tools/dsh-authgw 的 enrollPort）。 */
        private const val PORT = 13082
        private const val CONNECT_TIMEOUT_MS = 5_000
        /** 家里电脑的登记窗口是 5 分钟，略多等一会儿让它先给出答复。 */
        private const val WAIT_MS = 330_000
        /** 预检不等人，家里立即作答。 */
        private const val PREFLIGHT_MS = 15_000
        /** 声明支持两段确认；家里据此拒绝旧版 App。 */
        private const val CONFIRM_CAPABILITY = "ack-v1"
        private const val ACK_DOMAIN = "dsh-enroll-ack-v1"
        private const val RECEIPT_DOMAIN = "dsh-enroll-receipt-v1"
        /** 回执与签收都不等人，家里立即作答。三次回执要在家里按 y 之后的 2 分钟之内试完。 */
        private const val ACK_MS = 20_000
        private const val RECEIPT_MS = 10_000
        private const val CONFIRM_ATTEMPTS = 3
        private const val RETRY_MS = 500L
        private const val MAX_BODY = 64 * 1024
        private val DEVICE_ID = Regex("[0-9a-f]{16}")
        private val REFUSALS = mapOf(
            "not_lan" to EnrollException.Reason.UNREACHABLE,
            "pair_failed" to EnrollException.Reason.PAIR_REJECTED,
            "bad_token" to EnrollException.Reason.BAD_CODE,
            "token_used" to EnrollException.Reason.BAD_CODE,
            "declined" to EnrollException.Reason.DECLINED,
        )

        /** 证明持有私钥时签名的内容：绑定用途、注册码与公钥。 */
        internal fun proofMessage(token: String, spki: ByteArray) = "dsh-enroll-v1\u0000$token\u0000".toByteArray() + spki

        /** 回执与签收的签名内容：绑定用途、注册码、设备编号与公钥，与 tools/dsh-authgw 的 confirmMessage 一致。 */
        internal fun confirmMessage(domain: String, token: String, deviceId: String, spki: ByteArray) = "$domain\u0000$token\u0000$deviceId\u0000".toByteArray() + spki

        private val random = SecureRandom()

        /** 6 位数字，含前导零。 */
        internal fun newPairCode(): String = random.nextInt(1_000_000).toString().padStart(6, '0')

        /** 配对码的承诺，绑定这次的注册码；与 tools/dsh-authgw 共用 testdata/enroll-pair-vectors.json 核对。 */
        internal fun pairCommit(token: String, code: String): String =
            MessageDigest.getInstance("SHA-256").digest("dsh-enroll-pair-v1\u0000$token\u0000$code".toByteArray()).joinToString("") { "%02x".format(it) }

        /** 家里给的设备标签要显示给用户，规则与家里的 checkLabel 一致。 */
        private fun readable(label: String) = label.isNotBlank() && label.codePointCount(0, label.length) <= 40 && label.none { it < ' ' || it == '\u007f' }

        /** 供人核对的公钥指纹：SHA-256 前 8 字节，与家里电脑显示的写法一致。 */
        fun fingerprint(spki: ByteArray): String =
            MessageDigest.getInstance("SHA-256").digest(spki).take(8).chunked(2).joinToString(" ") { (a, b) -> "%02X%02X".format(a, b) }
    }
}
