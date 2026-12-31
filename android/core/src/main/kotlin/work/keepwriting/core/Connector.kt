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
 * 并出示设备证书；经 Tailscale 也不用系统证书。[relay] 表示走公网中转，见 [layerRelayTls]。
 * [onDialed] 收到底层套接字，抛异常即放弃。
 */
internal fun openProbeSocket(
    host: String,
    port: Int,
    trust: TlsTrust,
    readTimeoutMs: Int,
    relay: Boolean = false,
    dial: () -> Socket,
    onDialed: (Socket) -> Unit,
): Socket {
    val raw = dial()
    return closingOnFailure(raw) {
        onDialed(raw)
        raw.soTimeout = readTimeoutMs
        raw.tcpNoDelay = true
        if (relay) layerRelayTls(raw, host, port, trust) else layerTls(raw, host, port, trust.home)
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

/**
 * 公网中转专用的 TLS 分层：不发 SNI（有的网络会按 SNI 重置连接），主机名照样按 [host] 核对。
 * 对端名给 IP 字面量，因为 Android 的 TLS 库会忽略空的 serverNames、改按对端名发 SNI，而 IP 从不发送；
 * 这样系统就没有主机名可核对，所以固定使用 [TlsTrust.boundHome]，由它在握手内核对。
 */
internal fun layerRelayTls(raw: Socket, host: String, port: Int, trust: TlsTrust): SSLSocket =
    (trust.boundHome(host).createSocket(raw, raw.inetAddress.hostAddress, port, true) as SSLSocket).also { t ->
        t.sslParameters = t.sslParameters.apply { serverNames = emptyList() }
        t.startHandshake()
    }
