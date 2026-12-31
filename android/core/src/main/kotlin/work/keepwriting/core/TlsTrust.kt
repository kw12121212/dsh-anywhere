package work.keepwriting.core

import java.io.ByteArrayInputStream
import java.net.Socket
import java.security.KeyStore
import java.security.cert.CertificateException
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLEngine
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManager
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509ExtendedTrustManager
import javax.net.ssl.X509KeyManager
import javax.net.ssl.X509TrustManager

/**
 * 两种信任，由服务与路线决定用哪一种（design: trust-table）：
 * [home] 只认内置的家里根证书（含备用根），并出示设备证书；
 * [system] 只认系统证书，不出示设备证书——只用于发现、更新、诊断经 Tailscale 的逃生口。
 *
 * [deviceKey] 在设备证书变化后必须返回另一个对象：[home] 与 [boundHome] 随之重建，不恢复用旧证书建立的 TLS 会话
 * （device-sign-in/certificate-refresh）。
 */
class TlsTrust(
    homeRoots: List<X509Certificate>,
    private val deviceKey: () -> X509KeyManager?,
    val system: SSLSocketFactory = systemDefault(),
) {
    constructor(homeRoots: List<X509Certificate>, deviceKey: X509KeyManager? = null, system: SSLSocketFactory = systemDefault()) :
        this(homeRoots, { deviceKey }, system)

    private val trust = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply {
        require(homeRoots.isNotEmpty()) { "至少要有一个家里根证书" }
        val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply { load(null, null) }
        homeRoots.forEachIndexed { i, c -> store.setCertificateEntry("home-$i", c) }
        init(store)
    }.trustManagers
    private var built: Pair<X509KeyManager?, SSLSocketFactory>? = null
    private val bound = mutableMapOf<String, Pair<X509KeyManager?, SSLSocketFactory>>()

    val home: SSLSocketFactory
        @Synchronized get() {
            val key = deviceKey()
            built?.let { if (it.first === key) return it.second }
            val factory = factory(key, trust)
            built = key to factory
            return factory
        }

    /**
     * 与 [home] 信任相同，另外在握手内要求证书主机名就是 [host]，供不发 SNI 的 [layerRelayTls] 使用。
     * 每个主机名单独一份，不与 [home] 共用：恢复 TLS 会话时不再核对证书，共用就可能绕过主机名。
     */
    @Synchronized
    internal fun boundHome(host: String): SSLSocketFactory {
        val name = host.lowercase()
        val key = deviceKey()
        bound[name]?.let { if (it.first === key) return it.second }
        val factory = factory(key, arrayOf(BoundTrustManager(name, trust.firstNotNullOf { it as? X509TrustManager })))
        bound[name] = key to factory
        return factory
    }

    private fun factory(key: X509KeyManager?, trust: Array<TrustManager>): SSLSocketFactory =
        SSLContext.getInstance("TLS").apply { init(key?.let { arrayOf(it) }, trust, null) }.socketFactory

    /** 先由 [roots] 核对证书链，再要求证书里有一个 DNS 名称就是 [host]；不认通配符，也不看 CN。异常说明会进诊断，不带主机名。 */
    private class BoundTrustManager(private val host: String, private val roots: X509TrustManager) : X509ExtendedTrustManager() {
        private fun check(chain: Array<X509Certificate>, authType: String) {
            roots.checkServerTrusted(chain, authType)
            val names = chain[0].subjectAlternativeNames.orEmpty().filter { it[0] == DNS_NAME }.map { it[1] as String }
            if (names.none { it.equals(host, ignoreCase = true) }) throw CertificateException("host mismatch")
        }

        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) = check(chain, authType)
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String, socket: Socket?) = check(chain, authType)
        override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String, engine: SSLEngine?) = check(chain, authType)
        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String): Unit = throw CertificateException("client only")
        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String, socket: Socket?): Unit = throw CertificateException("client only")
        override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String, engine: SSLEngine?): Unit = throw CertificateException("client only")
        override fun getAcceptedIssuers(): Array<X509Certificate> = roots.acceptedIssuers
    }

    companion object {
        /** subjectAlternativeNames 里 dNSName 的类型号。 */
        private const val DNS_NAME = 2

        private fun systemDefault(): SSLSocketFactory = SSLContext.getInstance("TLS").apply { init(null, null, null) }.socketFactory

        /** 读取 PEM 里的全部证书；一张都没有或内容损坏时抛 [IllegalArgumentException]。 */
        fun parseRoots(pem: String): List<X509Certificate> {
            val blocks = Regex("-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----", RegexOption.DOT_MATCHES_ALL).findAll(pem).map { it.value }.toList()
            require(blocks.isNotEmpty()) { "没有找到证书" }
            val factory = CertificateFactory.getInstance("X.509")
            return blocks.map {
                try {
                    factory.generateCertificate(ByteArrayInputStream(it.toByteArray(Charsets.US_ASCII))) as X509Certificate
                } catch (e: CertificateException) {
                    throw IllegalArgumentException("证书内容损坏", e)
                }
            }
        }
    }
}
