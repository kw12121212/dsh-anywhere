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
 */
class TlsTrust(
    homeRoots: List<X509Certificate>,
    deviceKey: X509KeyManager? = null,
    val system: SSLSocketFactory = SSLContext.getInstance("TLS").apply { init(null, null, null) }.socketFactory,
) {
    val home: SSLSocketFactory

    init {
        require(homeRoots.isNotEmpty()) { "至少要有一个家里根证书" }
        val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply { load(null, null) }
        homeRoots.forEachIndexed { i, c -> store.setCertificateEntry("home-$i", c) }
        val trust = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(store) }
        home = SSLContext.getInstance("TLS")
            .apply { init(deviceKey?.let { arrayOf(it) }, trust.trustManagers, null) }.socketFactory
    }

    companion object {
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
