package work.keepwriting.core

import java.io.File
import java.net.Socket
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/** 连接入口（tech/android-client 的 tls-only-in-connector）与旧用法不变。 */
class ConnectorTest {
    /** TLS 只能在连接入口建立：别处再出现这些写法，就可能漏掉主机名校验或用错信任。 */
    @Test
    fun tlsIsOnlyCreatedInConnector() {
        val banned = Regex("""\.createSocket\(|SSLContext|TrustManager|startHandshake|X509ExtendedTrust""")
        val root = File("src/main/kotlin/work/keepwriting/core")
        val allowed = setOf(root.resolve("Connector.kt"), root.resolve("TlsTrust.kt"))
        val offenders = File("src/main/kotlin").walk().filter { it.extension == "kt" && it !in allowed }
            .filter { f -> f.readLines().any { l -> !l.trimStart().startsWith("*") && !l.trimStart().startsWith("//") && banned.containsMatchIn(l) } }
            .map { it.path }.toList()
        assertEquals(emptyList(), offenders)
        assertTrue(banned.containsMatchIn(root.resolve("Connector.kt").readText()), "扫描规则已经匹配不到任何东西")
    }

    @Test
    fun directConnectorVerifiesHostname() {
        TestHome(TestPki.wrongHostLeaf).use { s ->
            val c = DirectConnector({ _, _ -> Socket("127.0.0.1", s.port) }, TestPki.trust.home)
            assertEquals(ProbeFailure.Reason.TLS, ProbeFailure.classify(assertFailsWith<Exception> { c.open(TestPki.HOST, 1, true, 2000) }))
            assertEquals(0, s.requests.size)
        }
    }

    @Test
    fun clientsAcceptConnector() {
        TestHome(respond = { if ("Upgrade: websocket" in it) "HTTP/1.1 401 X\r\n\r\n" else TestHome.ok("hi") }).use { s ->
            val c = DirectConnector({ _, _ -> Socket("127.0.0.1", s.port) }, TestPki.trust.home)
            val url = "https://${TestPki.HOST}:1/"
            assertEquals("hi", HttpSocket(c).request("GET", url).bodyText())
            assertEquals(DialProbe.ProbeResult.Reachable, DialProbe.probe(url, c))
            assertEquals(false, DialProbe.isSessionExpired(url, "a=b", c))
            assertEquals(401, assertFailsWith<WsClient.HandshakeException> { WsClient(c).connect(TestPki.HOST, 1, true, "/x", TestPki.HOST) }.status)
        }
    }

    @Test
    fun rootsFromPem() {
        fun pem(c: java.security.cert.X509Certificate) = "-----BEGIN CERTIFICATE-----\n" + java.util.Base64.getMimeEncoder().encodeToString(c.encoded) + "\n-----END CERTIFICATE-----\n"
        assertEquals(listOf(TestPki.homeRoot, TestPki.backupRoot), TlsTrust.parseRoots("# 说明\n" + pem(TestPki.homeRoot) + "\n" + pem(TestPki.backupRoot)))
        for (bad in listOf("", "hello", "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n")) assertFailsWith<IllegalArgumentException>(bad) { TlsTrust.parseRoots(bad) }
        assertFailsWith<IllegalArgumentException> { TlsTrust(emptyList()) }
    }
}
