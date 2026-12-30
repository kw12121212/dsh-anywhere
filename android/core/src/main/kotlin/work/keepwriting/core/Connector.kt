package work.keepwriting.core

import java.net.Socket
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

/**
 * 给出一条可以直接收发的连接：secure 时已完成 TLS 握手与主机名校验。所有手写客户端
 * （HttpSocket、WsClient、DialProbe）都从这里拿连接，TLS 只在本文件与 TlsTrust 里建立
 * （tech/android-client 的 tls-only-in-connector）。
 *
 * 刻意不是 fun interface：旧构造方式接收拨号 lambda，两者不能混淆。
 */
interface Connector {
    fun open(host: String, port: Int, secure: Boolean, readTimeoutMs: Int): Socket
}

/** 单一地址：拨号后按需分层 TLS。没有一行配置时一直使用它。 */
class DirectConnector(
    private val dial: (String, Int) -> Socket,
    private val tls: SSLSocketFactory = SSLSocketFactory.getDefault() as SSLSocketFactory,
) : Connector {
    override fun open(host: String, port: Int, secure: Boolean, readTimeoutMs: Int): Socket {
        val raw = dial(host, port)
        return closingOnFailure(raw) {
            raw.soTimeout = readTimeoutMs
            if (secure) layerTls(raw, host, port, tls) else raw
        }
    }
}

/**
 * 测速用的一条独立连接（home-route-selection/route-speed-test）：按 [dial] 拨通后，不论哪条路线都只认家里的根证书，
 * 并出示设备证书；经 Tailscale 也不用系统证书。[onDialed] 收到底层套接字，抛异常即放弃。
 */
internal fun openProbeSocket(host: String, port: Int, trust: TlsTrust, readTimeoutMs: Int, dial: () -> Socket, onDialed: (Socket) -> Unit): Socket {
    val raw = dial()
    return closingOnFailure(raw) {
        onDialed(raw)
        raw.soTimeout = readTimeoutMs
        raw.tcpNoDelay = true
        layerTls(raw, host, port, trust.home)
    }
}

internal inline fun <T> closingOnFailure(raw: Socket, block: () -> T): T = try {
    block()
} catch (e: Exception) {
    try { raw.close() } catch (_: Exception) {}
    throw e
}

/** 在同一套接字上分层 TLS：SNI 与证书主机名都按 [host] 核对，与实际拨号地址无关。 */
internal fun layerTls(raw: Socket, host: String, port: Int, factory: SSLSocketFactory): SSLSocket =
    (factory.createSocket(raw, host, port, true) as SSLSocket).also { t ->
        t.sslParameters = t.sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS" }
        t.startHandshake()
    }
