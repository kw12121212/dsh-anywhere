package work.keepwriting.core

import java.net.ConnectException
import java.net.Socket
import java.security.MessageDigest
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
        /** 连不上家里电脑：不在家里局域网，远程登记时内嵌 Tailscale 没有就绪或不是允许的节点，或登记命令没在运行。 */
        UNREACHABLE,
        /** 对方不是家里电脑：证书不受信任。 */
        NOT_HOME,
        /** 注册码缺失、无效或已用过。 */
        BAD_CODE,
        /** 家里电脑没有同意。 */
        DECLINED,
        /** 等待时连接断开：登记窗口超时、命令退出或本机取消。 */
        INTERRUPTED,
        /** 家里返回的内容不合要求。 */
        BAD_REPLY,
    }
}

/**
 * 登记这台手机（device-sign-in/phone-enrollment），协议见 tools/dsh-authgw/enroll.go。
 * 默认在家里局域网；登记码带远程登记地址时只经内嵌 Tailscale，不碰局域网地址。
 * 分两步：[request] 等家里电脑同意，[finish] 请用户确认一次并保存；[finish] 失败可以重试，放弃时调用 [discard]。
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
) {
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

    /** 提交公钥并阻塞到家里电脑作答，最长约 5 分钟。[onFingerprint] 收到公钥指纹，供用户与电脑上显示的核对。 */
    fun request(onFingerprint: (String) -> Unit): Grant {
        val at = scanned.enrollHost ?: scanned.config.lan?.let { HostPort(it.host, PORT) } ?: throw EnrollException(EnrollException.Reason.NO_LAN_ADDRESS)
        val token = scanned.enrollToken ?: throw EnrollException(EnrollException.Reason.BAD_CODE)
        if (!identity.vault.ready()) throw EnrollException(EnrollException.Reason.NO_LOCK_SCREEN)
        if (scanned.enrollHost != null && !tailnetReady()) throw EnrollException(EnrollException.Reason.UNREACHABLE)
        val key = try { identity.keys.create() } catch (_: Exception) { throw EnrollException(EnrollException.Reason.NO_SECURE_KEYS) }
        var granted: Grant? = null
        try {
            onFingerprint(fingerprint(key.public.encoded))
            return exchange(key, at, token).also { granted = it }
        } finally {
            if (granted == null) identity.keys.delete(key.alias)
        }
    }

    /**
     * 请用户确认一次，加密保存，替换原有登记。抛异常时原有登记不变，可以重试。
     * [beforeSave] 在用户确认之后、开始保存之前执行；它抛异常就不保存。
     */
    fun finish(grant: Grant, beforeSave: () -> Unit = {}) {
        val secret = checkNotNull(grant.secret) { "这次登记已经结束" }
        val sealed = identity.vault.seal(secret, DeviceRecord.context(grant.host, grant.deviceId))
        beforeSave()
        identity.replace(DeviceRecord(grant.host, grant.deviceId, grant.key.alias, grant.chain, sealed))
    }

    /** 放弃还没有保存的登记。家里电脑上已经多出一台设备，需要在那里吊销。 */
    fun discard(grant: Grant) {
        grant.wipe()
        if (identity.registered(grant.host)?.alias != grant.key.alias) identity.keys.delete(grant.key.alias)
    }

    private fun exchange(key: DeviceKey, at: HostPort, token: String): Grant {
        val host = scanned.config.host
        val spki = key.public.encoded
        val proof = Signature.getInstance("SHA256withECDSA").run { initSign(key.private); update(proofMessage(token, spki)); sign() }
        val body = mapOf("token" to token, "spki" to Base64.getEncoder().encodeToString(spki), "proof" to Base64.getEncoder().encodeToString(proof))
        val dial = if (scanned.enrollHost != null) dialTailnet else dialDirect
        val direct = DirectConnector({ _, _ -> dial(at.host, at.port, CONNECT_TIMEOUT_MS).also(::hold) }, trust.home)
        var verified = false
        val connector = object : Connector {
            override fun open(host: String, port: Int, secure: Boolean, readTimeoutMs: Int) = direct.open(host, port, secure, readTimeoutMs).also { verified = true }
        }
        val reply = try {
            HttpSocket(connector, WAIT_MS).request(
                "POST", "https://$host:${at.port}/enroll", listOf("Content-Type" to "application/json"),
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
        return accept(m, host, key) ?: throw EnrollException(EnrollException.Reason.BAD_REPLY)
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
        private const val MAX_BODY = 64 * 1024
        private val DEVICE_ID = Regex("[0-9a-f]{16}")
        private val REFUSALS = mapOf(
            "not_lan" to EnrollException.Reason.UNREACHABLE,
            "not_allowed" to EnrollException.Reason.UNREACHABLE,
            "bad_token" to EnrollException.Reason.BAD_CODE,
            "token_used" to EnrollException.Reason.BAD_CODE,
            "declined" to EnrollException.Reason.DECLINED,
        )

        /** 证明持有私钥时签名的内容：绑定用途、注册码与公钥。 */
        internal fun proofMessage(token: String, spki: ByteArray) = "dsh-enroll-v1\u0000$token\u0000".toByteArray() + spki

        /** 供人核对的公钥指纹：SHA-256 前 8 字节，与家里电脑显示的写法一致。 */
        fun fingerprint(spki: ByteArray): String =
            MessageDigest.getInstance("SHA-256").digest(spki).take(8).chunked(2).joinToString(" ") { (a, b) -> "%02X%02X".format(a, b) }
    }
}
