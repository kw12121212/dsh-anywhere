package work.keepwriting.core

import java.net.Socket
import java.nio.file.Path
import java.security.Principal
import java.security.PrivateKey
import java.security.PublicKey
import java.security.cert.X509Certificate
import java.util.Base64
import javax.net.ssl.SSLEngine
import javax.net.ssl.X509ExtendedKeyManager
import javax.net.ssl.X509KeyManager
import kotlin.io.path.deleteIfExists
import kotlin.io.path.exists
import kotlin.io.path.readText

/** 设备私钥的存放处；App 里是系统 Keystore，私钥不能导出。 */
interface DeviceKeys {
    /** 生成一把新的 ECDSA P-256 密钥，不影响已有的。 */
    fun create(): DeviceKey
    fun find(alias: String): PrivateKey?
    fun delete(alias: String)
}

class DeviceKey(val alias: String, val public: PublicKey, val private: PrivateKey)

/** 加密后的动态码密钥。 */
class Sealed(val iv: ByteArray, val data: ByteArray)

/**
 * 动态码密钥的保险箱。[seal] 与 [open] 每次都要用户用指纹或锁屏确认，会一直阻塞到有结果，
 * 只能在后台线程调用；没有得到确认时抛 [VaultException]。[context] 与密文绑定，不一致就解不开。
 */
interface SecretVault {
    /** 手机设置了锁屏，可以使用。 */
    fun ready(): Boolean
    fun seal(secret: ByteArray, context: ByteArray): Sealed
    fun open(sealed: Sealed, context: ByteArray): ByteArray
}

class VaultException(val reason: Reason) : Exception("没有取得动态码密钥：$reason") {
    enum class Reason {
        /** 用户取消。 */
        CANCELLED,
        /** 没有通过确认，或系统报错。 */
        FAILED,
        /** App 不在前台，无法请用户确认。 */
        NEEDS_FOREGROUND,
        /** 锁屏被移除过，密钥已永久作废，只能回家重新登记。 */
        KEY_LOST,
    }
}

/** 一次成功登记的全部内容；[chain] 是设备证书加签发它的设备 CA。 */
data class DeviceRecord(val host: String, val deviceId: String, val alias: String, val chain: List<X509Certificate>, val sealed: Sealed) {
    /** 密文绑定到这个家的这台设备。 */
    val context: ByteArray get() = context(host, deviceId)

    override fun toString() = "DeviceRecord($deviceId)"

    companion object {
        internal fun context(host: String, deviceId: String) = "dsh-totp-v1\u0000$host\u0000$deviceId".toByteArray()
    }
}

/**
 * 这台手机的登记信息（device-sign-in）。[dir] 必须在系统备份与换机传输之外。
 * [keyManager] 交给 [TlsTrust] 在 TLS 握手时出示设备证书。
 */
class DeviceIdentity(private val dir: Path, internal val keys: DeviceKeys, internal val vault: SecretVault) {
    private class Current(val record: DeviceRecord, val keyManager: X509KeyManager)

    @Volatile
    private var current: Current? = load()

    /** 在 [host] 这个家的登记；没有登记、文件损坏或私钥已丢失时为 null。 */
    fun registered(host: String): DeviceRecord? = current?.record?.takeIf { it.host == host }

    /** 证书变化后返回另一个对象，[TlsTrust] 据此放弃旧的 TLS 会话。 */
    fun keyManager(): X509KeyManager? = current?.keyManager

    /** 只清除本机的登记；家里那一份要在家里电脑上吊销。 */
    @Synchronized
    fun forget() {
        val old = current
        current = null
        file.deleteIfExists()
        dropSession()
        old?.let { keys.delete(it.record.alias) }
    }

    /** 已经写进文件、还没有生效的登记；[previous] 是原来的文件内容。 */
    internal class Staged internal constructor(internal val record: DeviceRecord, internal val keyManager: X509KeyManager, internal val previous: String?)

    /** 存盘成功才生效；换了密钥时删除旧的。 */
    @Synchronized
    internal fun replace(record: DeviceRecord) = commit(stage(record))

    /** 只写文件：内存里仍是原有登记，它的私钥与会话都留着，可以 [rollback]。 */
    @Synchronized
    internal fun stage(record: DeviceRecord): Staged {
        val private = checkNotNull(keys.find(record.alias)) { "设备私钥不存在" }
        val previous = if (file.exists()) file.readText() else null
        val fields = mapOf(
            "host" to record.host, "deviceId" to record.deviceId, "alias" to record.alias,
            "iv" to encode(record.sealed.iv), "secret" to encode(record.sealed.data),
        ).mapValues { Json.Value.StringValue(it.value) }
        val chain = Json.Value.Array(record.chain.map { Json.Value.StringValue(encode(it.encoded)) })
        writeAtomically(file, Json.encode(Json.Value.Object(fields + ("chain" to chain))) + "\n")
        return Staged(record, SingleKeyManager(record, private), previous)
    }

    /** 让 [staged] 生效，并清除原有登记的会话与私钥。抛异常时新登记已经生效，只是没有清理干净。 */
    @Synchronized
    internal fun commit(staged: Staged) {
        val record = staged.record
        val old = current?.record
        current = Current(record, staged.keyManager)
        if (old?.deviceId != record.deviceId) dropSession()
        if (old != null && old.alias != record.alias) keys.delete(old.alias)
    }

    /** 撤回 [staged]：文件恢复原样。新私钥由调用方删除。 */
    @Synchronized
    internal fun rollback(staged: Staged) {
        if (staged.previous == null) file.deleteIfExists() else writeAtomically(file, staged.previous)
    }

    /** [GatewaySession] 按设备编号识别会话，旧会话已经不会再用；这里只是不把它留在文件里。 */
    private fun dropSession() { dir.resolve(GatewaySession.FILE_NAME).deleteIfExists() }

    private val file: Path get() = dir.resolve(FILE_NAME)

    private fun load(): Current? = try {
        val m = (Json.parse(file.readText()) as Json.Value.Object).members
        fun text(name: String) = checkNotNull(m.string(name))
        val chain = (m["chain"] as Json.Value.Array).items.joinToString("\n") {
            "-----BEGIN CERTIFICATE-----\n" + (it as Json.Value.StringValue).value + "\n-----END CERTIFICATE-----"
        }
        val record = DeviceRecord(text("host"), text("deviceId"), text("alias"), TlsTrust.parseRoots(chain), Sealed(decode(text("iv")), decode(text("secret"))))
        keys.find(record.alias)?.let { Current(record, SingleKeyManager(record, it)) }
    } catch (_: Exception) {
        null
    }

    private fun encode(b: ByteArray) = Base64.getEncoder().encodeToString(b)
    private fun decode(s: String) = Base64.getDecoder().decode(s)

    /** 只有一把 EC 密钥：对方要客户端证书时就出示它。 */
    private class SingleKeyManager(private val record: DeviceRecord, private val private: PrivateKey) : X509ExtendedKeyManager() {
        private fun choose(types: Array<out String>?) = record.alias.takeIf { types == null || types.any { it.startsWith("EC") } }
        override fun chooseClientAlias(keyType: Array<out String>?, issuers: Array<out Principal>?, socket: Socket?) = choose(keyType)
        override fun chooseEngineClientAlias(keyType: Array<out String>?, issuers: Array<out Principal>?, engine: SSLEngine?) = choose(keyType)
        override fun getClientAliases(keyType: String?, issuers: Array<out Principal>?): Array<String> = arrayOf(record.alias)
        override fun getCertificateChain(alias: String?): Array<X509Certificate>? = if (alias == record.alias) record.chain.toTypedArray() else null
        override fun getPrivateKey(alias: String?): PrivateKey? = if (alias == record.alias) private else null
        override fun getServerAliases(keyType: String?, issuers: Array<out Principal>?): Array<String>? = null
        override fun chooseServerAlias(keyType: String?, issuers: Array<out Principal>?, socket: Socket?): String? = null
    }

    companion object {
        const val FILE_NAME = "device.json"

        /** 家里返回的证书链：恰好两张，第一张用 [public] 且由第二张 CA 签发；否则返回 null。 */
        internal fun acceptChain(value: Json.Value?, public: PublicKey): List<X509Certificate>? = try {
            val chain = (value as Json.Value.Array).items.flatMap { TlsTrust.parseRoots((it as Json.Value.StringValue).value) }
            val (leaf, ca) = chain
            leaf.verify(ca.publicKey)
            chain.takeIf { it.size == 2 && ca.basicConstraints >= 0 && leaf.publicKey.encoded.contentEquals(public.encoded) }
        } catch (_: Exception) {
            null
        }
    }
}
