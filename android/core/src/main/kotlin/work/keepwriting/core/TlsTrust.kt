package work.keepwriting.core

import java.io.ByteArrayInputStream
import java.security.KeyStore
import java.security.cert.CertificateException
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509KeyManager

/**
 * 两种信任，由服务与路线决定用哪一种（design: trust-table）：
 * [home] 只认内置的家里根证书（含备用根），并出示设备证书；
 * [system] 只认系统证书，不出示设备证书——只用于发现、更新、诊断经 Tailscale 的逃生口。
 *
 * [deviceKey] 在设备证书变化后必须返回另一个对象：[home] 随之重建，不恢复用旧证书建立的 TLS 会话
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

    val home: SSLSocketFactory
        @Synchronized get() {
            val key = deviceKey()
            built?.let { if (it.first === key) return it.second }
            val factory = SSLContext.getInstance("TLS").apply { init(key?.let { arrayOf(it) }, trust, null) }.socketFactory
            built = key to factory
            return factory
        }

    companion object {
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
