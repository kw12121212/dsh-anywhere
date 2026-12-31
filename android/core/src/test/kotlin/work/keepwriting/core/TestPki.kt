package work.keepwriting.core

import java.io.File
import java.math.BigInteger
import java.net.InetAddress
import java.net.Socket
import java.net.SocketTimeoutException
import java.nio.file.Files
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.PublicKey
import java.security.Signature
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.security.spec.ECGenParameterSpec
import java.time.LocalDateTime
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.ExtendedSSLSession
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SNIHostName
import javax.net.ssl.SNIMatcher
import javax.net.ssl.SNIServerName
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.StandardConstants
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509KeyManager
import javax.security.auth.x500.X500Principal

/** 选路测试用的证书：家里根、备用根、扮演「系统信任」的公共根，以及设备 CA。由 JDK 的 keytool 现场签发。 */
internal object TestPki {
    const val HOST = "home.test"
    private const val PASSWORD = "changeit"
    private val dir: File by lazy { Files.createTempDirectory("core-test-pki").toFile().also { d -> Runtime.getRuntime().addShutdownHook(Thread { d.deleteRecursively() }) } }

    private fun keytool(vararg args: String) {
        val p = ProcessBuilder(listOf(File(System.getProperty("java.home"), "bin/keytool").path) + args + listOf("-storepass", PASSWORD))
            .directory(dir).redirectErrorStream(true).start()
        val out = p.inputStream.readBytes().toString(Charsets.UTF_8)
        check(p.waitFor() == 0) { "keytool 失败：$out" }
    }

    private fun load(name: String): KeyStore =
        KeyStore.getInstance("PKCS12").apply { File(dir, "$name.p12").inputStream().use { load(it, PASSWORD.toCharArray()) } }

    private fun ca(name: String): X509Certificate {
        keytool("-genkeypair", "-alias", "k", "-keyalg", "EC", "-groupname", "secp256r1", "-validity", "30", "-dname", "CN=$name", "-ext", "bc:c", "-keystore", "$name.p12", "-storetype", "PKCS12", "-keypass", PASSWORD)
        return load(name).getCertificate("k") as X509Certificate
    }

    private fun leaf(name: String, issuer: String, host: String): KeyStore {
        keytool("-genkeypair", "-alias", "k", "-keyalg", "EC", "-groupname", "secp256r1", "-dname", "CN=$name", "-keystore", "$name.p12", "-storetype", "PKCS12", "-keypass", PASSWORD)
        keytool("-certreq", "-alias", "k", "-keystore", "$name.p12", "-file", "$name.csr")
        keytool("-gencert", "-alias", "k", "-keystore", "$issuer.p12", "-infile", "$name.csr", "-outfile", "$name.crt", "-validity", "30", "-ext", "san=dns:$host")
        keytool("-exportcert", "-alias", "k", "-keystore", "$issuer.p12", "-file", "$name.issuer")
        keytool("-importcert", "-noprompt", "-alias", "issuer", "-file", "$name.issuer", "-keystore", "$name.p12")
        keytool("-importcert", "-noprompt", "-alias", "k", "-file", "$name.crt", "-keystore", "$name.p12")
        return load(name)
    }

    val homeRoot by lazy { ca("home-root") }
    val backupRoot by lazy { ca("backup-root") }
    private val publicRoot by lazy { ca("public-root") }
    private val deviceRoot by lazy { ca("device-root") }
    val homeLeaf by lazy { homeRoot; leaf("home-leaf", "home-root", HOST) }
    val backupLeaf by lazy { backupRoot; leaf("backup-leaf", "backup-root", HOST) }
    val publicLeaf by lazy { publicRoot; leaf("public-leaf", "public-root", HOST) }
    val wrongHostLeaf by lazy { homeRoot; leaf("wrong-host", "home-root", "other.test") }
    private val deviceLeaf by lazy { deviceRoot; leaf("device", "device-root", "device") }

    private fun trust(root: X509Certificate) = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply {
        init(KeyStore.getInstance(KeyStore.getDefaultType()).apply { load(null, null); setCertificateEntry("r", root) })
    }.trustManagers

    private fun keys(ks: KeyStore) = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply { init(ks, PASSWORD.toCharArray()) }.keyManagers

    /** 设备 CA 签发的一对密钥与证书链；[reissue] 为同一把公钥换发新证书。进程内签发，不逐个调用 keytool。 */
    class Issued(val name: String, val private: PrivateKey, val chain: List<X509Certificate>)

    private val counter = AtomicInteger()

    fun newDevice(issuer: String = "device-root"): Issued {
        deviceRoot; homeRoot
        val pair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
        val name = "issued-${counter.incrementAndGet()}"
        return Issued(name, pair.private, sign(name, pair.public, issuer))
    }

    fun reissue(old: Issued) = Issued(old.name, old.private, sign(old.name, old.chain[0].publicKey, "device-root"))

    private fun sign(name: String, public: PublicKey, issuer: String): List<X509Certificate> {
        val store = load(issuer)
        val ca = store.getCertificate("k") as X509Certificate
        fun der(tag: Int, vararg parts: ByteArray): ByteArray {
            val body = parts.fold(ByteArray(0), ByteArray::plus)
            val size = body.size
            val length = when {
                size < 0x80 -> byteArrayOf(size.toByte())
                size < 0x100 -> byteArrayOf(0x81.toByte(), size.toByte())
                else -> byteArrayOf(0x82.toByte(), (size shr 8).toByte(), size.toByte())
            }
            return byteArrayOf(tag.toByte()) + length + body
        }
        fun time(offsetDays: Long) = der(0x17, DateTimeFormatter.ofPattern("yyMMddHHmmss'Z'").format(LocalDateTime.now(ZoneOffset.UTC).plusDays(offsetDays)).toByteArray())
        val algorithm = der(0x30, byteArrayOf(0x06, 0x08, 0x2a, 0x86.toByte(), 0x48, 0xce.toByte(), 0x3d, 0x04, 0x03, 0x02)) // ecdsa-with-SHA256
        val tbs = der(
            0x30, der(0xa0, der(0x02, byteArrayOf(2))), der(0x02, BigInteger.valueOf(counter.incrementAndGet().toLong()).toByteArray()), algorithm,
            ca.subjectX500Principal.encoded, der(0x30, time(-1), time(30)), X500Principal("CN=$name").encoded, public.encoded,
        )
        val signature = Signature.getInstance("SHA256withECDSA").run { initSign(store.getKey("k", PASSWORD.toCharArray()) as PrivateKey); update(tbs); sign() }
        val cert = der(0x30, tbs, algorithm, der(0x03, byteArrayOf(0), signature))
        return listOf(CertificateFactory.getInstance("X.509").generateCertificate(cert.inputStream()) as X509Certificate, ca)
    }

    val deviceKey: X509KeyManager by lazy { keys(deviceLeaf).first { it is X509KeyManager } as X509KeyManager }

    /** 扮演系统信任：只认公共根。 */
    val systemFactory: SSLSocketFactory by lazy { newSystemFactory() }
    fun newSystemFactory(): SSLSocketFactory = SSLContext.getInstance("TLS").apply { init(null, trust(publicRoot), null) }.socketFactory

    val trust: TlsTrust by lazy { TlsTrust(listOf(homeRoot, backupRoot), deviceKey, systemFactory) }

    fun serverContext(leaf: KeyStore): SSLContext = SSLContext.getInstance("TLS").apply { init(keys(leaf), trust(deviceRoot), null) }
}

/**
 * 扮演家里（或冒充者）的一个 HTTPS 入口，记录收到的请求与设备证书。[rejectSni] 时拒绝带 SNI 的握手；
 * [persistent] 时同一条连接上可以连续请求。
 */
internal class TestHome(
    leaf: KeyStore = TestPki.homeLeaf,
    private val handshakeDelayMs: Long = 0,
    rejectSni: Boolean = false,
    private val persistent: Boolean = false,
    private val respond: (request: String) -> String = { ok("hi") },
) : AutoCloseable {
    val requests = CopyOnWriteArrayList<String>()
    val clientCertificates = CopyOnWriteArrayList<String>()
    val clientLeaves = CopyOnWriteArrayList<X509Certificate>()
    @Volatile var accepted = 0

    /** 每次完成的握手一项：客户端发来的 SNI，没有发就是空列表。 */
    val sni = CopyOnWriteArrayList<List<String>>()

    private val server = (TestPki.serverContext(leaf).serverSocketFactory.createServerSocket(0, 50, InetAddress.getByName("127.0.0.1")) as SSLServerSocket)
        .apply {
            wantClientAuth = true
            if (rejectSni) {
                val nothing = object : SNIMatcher(StandardConstants.SNI_HOST_NAME) { override fun matches(name: SNIServerName) = false }
                sslParameters = sslParameters.apply { sniMatchers = listOf(nothing) }
            }
        }
    val port: Int get() = server.localPort

    init {
        thread {
            while (!server.isClosed) {
                val c = try { server.accept() as javax.net.ssl.SSLSocket } catch (_: Exception) { return@thread }
                accepted++
                thread {
                    c.use {
                        runCatching {
                            Thread.sleep(handshakeDelayMs)
                            c.startHandshake()
                            val leaf = runCatching { c.session.peerCertificates[0] as X509Certificate }.getOrNull()
                            clientCertificates += leaf?.subjectX500Principal?.name.orEmpty()
                            leaf?.let { clientLeaves += it }
                            sni += (c.session as ExtendedSSLSession).requestedServerNames.map { (it as SNIHostName).asciiName }
                            val input = c.inputStream
                            do {
                                val head = StringBuilder()
                                while (!head.endsWith("\r\n\r\n")) {
                                    val b = input.read()
                                    if (b < 0) return@runCatching
                                    head.append(b.toChar())
                                }
                                // 有正文时一并读入，请求原文 = 头部 + 正文
                                val length = Regex("(?i)\\r\\nContent-Length: (\\d+)").find(head)?.groupValues?.get(1)?.toInt() ?: 0
                                head.append(String(input.readNBytes(length)))
                                requests += head.toString()
                                c.outputStream.apply { write(respond(head.toString()).toByteArray()); flush() }
                            } while (persistent)
                        }
                    }
                }
            }
        }
    }

    override fun close() = server.close()

    companion object {
        fun ok(body: String, headers: String = "") = response(200, body, headers)
        fun response(status: Int, body: String, headers: String = "") =
            "HTTP/1.1 $status X\r\nContent-Type: application/json\r\n${headers}Content-Length: ${body.toByteArray().size}\r\nConnection: close\r\n\r\n$body"
        private fun thread(run: () -> Unit) = Thread(run).apply { isDaemon = true; start() }
    }
}

/** 按目标主机决定拨号结果，并记录什么时候拨了哪里。 */
internal class TestNetwork {
    val dials = CopyOnWriteArrayList<Pair<String, Long>>()
    private val start = System.nanoTime()
    @Volatile var behaviour: (host: String) -> Any = { REFUSE }

    fun elapsed(): Long = (System.nanoTime() - start) / 1_000_000
    fun dialed(host: String) = dials.count { it.first == host }

    val dial: (String, Int, Int) -> Socket = { host, _, timeout ->
        dials += host to elapsed()
        when (val b = behaviour(host)) {
            HANG -> { Thread.sleep(timeout.toLong()); throw SocketTimeoutException("timeout") }
            REFUSE -> throw java.net.ConnectException("refused")
            is TestHome -> Socket("127.0.0.1", b.port)
            else -> error("未知行为 $b")
        }
    }

    companion object {
        const val HANG = "hang"
        const val REFUSE = "refuse"
    }
}
