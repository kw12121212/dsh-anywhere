package work.keepwriting.dshanywhere

import android.os.SystemClock
import android.util.Base64
import android.util.Log
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import work.keepwriting.core.DeviceEnrollment
import work.keepwriting.core.DeviceIdentity
import work.keepwriting.core.GatewayError
import work.keepwriting.core.GatewaySession
import work.keepwriting.core.HomeConnector
import work.keepwriting.core.HomeTarget
import work.keepwriting.core.HttpSocket
import work.keepwriting.core.Route
import work.keepwriting.core.RouteKind
import work.keepwriting.core.ServiceConfig
import work.keepwriting.core.TlsTrust
import java.net.InetSocketAddress
import java.net.Socket
import javax.net.ssl.SSLSocket

/**
 * 用系统 Keystore 里的私钥，对真实的 dsh-authgw 走完登记、登录、换证与吊销（device-sign-in）。
 * 需要外部准备好网关并经 adb reverse 转发，参数由 scripts/android-sign-in-check.sh 给出；没有参数时跳过。
 */
class SignInWithGatewayTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val args = InstrumentationRegistry.getArguments()
    private val dir = context.noBackupFilesDir.resolve("sign-in-test")

    @Before
    fun setUp() { ScreenLock.clear(); dir.deleteRecursively(); ScreenLock.set() }

    @After
    fun tearDown() { ScreenLock.clear(); dir.deleteRecursively() }

    private fun say(text: String) { Log.i("DshSignIn", text) }

    @Test
    fun enrollSignInRenewRevoke() {
        assumeTrue("没有网关参数", args.containsKey("code"))
        val config = ServiceConfig.parse(args.getString("code")!!)
        val roots = TlsTrust.parseRoots(String(Base64.decode(args.getString("roots"), Base64.DEFAULT)))
        val shift = args.getString("portShift")!!.toInt()
        val host = config.config.host
        val origin = "https://$host:13080"
        // 任何局域网地址都改到 adb reverse 在本机打开的端口
        val dial = { _: String, port: Int, timeout: Int -> Socket().apply { connect(InetSocketAddress("127.0.0.1", port + shift), timeout) } }

        val activity = ScreenLock.openApp()
        val keys = KeystoreDeviceKeys()
        val vault = KeystoreSecretVault(context, args.getString("perUse") != "false" && android.os.Build.VERSION.SDK_INT >= 30) { activity }
        val identity = DeviceIdentity(dir.toPath(), keys, vault)
        val trust = TlsTrust(roots, identity::keyManager)
        val connector = HomeConnector({ h, p -> if (h == host && p == 13080) HomeTarget(listOf(Route(RouteKind.LAN, "192.168.0.122", 13080)), false) else null }, trust, dial, dial)
        val session = GatewaySession(identity, dir.toPath(), connector, { origin })
        fun leaf() = identity.registered(host)!!.chain[0]
        fun get(path: String): Pair<HttpSocket.Response, String?> {
            val cookie = session.cookieFor(origin + path)
            return HttpSocket(connector).request("GET", origin + path, listOfNotNull(cookie?.let { "Cookie" to it })) to cookie
        }

        val enrollment = DeviceEnrollment(config, identity, trust, dial)
        val grant = enrollment.request { say("FINGERPRINT $it") }
        val (_, asked) = ScreenLock.answering { enrollment.finish(grant); session.login(grant) }.also { it.first.getOrThrow() }
        assertEquals("登记与首次登录只确认一次", 1, asked)

        (connector.open(host, 13080, true, 5_000) as SSLSocket).use { say("TLS ${it.session.protocol} ${it.session.cipherSuite}") }
        assertEquals(200, get("/").first.status)

        // 换证：新证书仍用同一把 Keystore 私钥
        val first = leaf()
        assertTrue(session.renewIfDue())
        assertNotEquals(first, leaf())
        assertEquals(first.publicKey, leaf().publicKey)
        assertEquals(200, get("/").first.status)

        // 退出后重新登录，要求确认一次
        assertTrue(session.logout())
        val (r, cookie) = get("/api/x")
        assertEquals(GatewayError.Code.LOGIN_REQUIRED, session.inspect(r, cookie)?.code)
        val (login, again) = ScreenLock.answering { session.login() }
        login.getOrThrow()
        assertEquals(1, again)
        assertTrue(session.status().authenticated)

        // 重启后登记与会话都还在，私钥仍能从 Keystore 取到
        val restarted = DeviceIdentity(dir.toPath(), KeystoreDeviceKeys(), vault)
        assertNotNull(restarted.registered(host))
        assertNotNull(restarted.keyManager())

        say("READY_TO_REVOKE")
        val until = SystemClock.uptimeMillis() + 30_000
        var error: GatewayError? = null
        while (error == null && SystemClock.uptimeMillis() < until) {
            SystemClock.sleep(500)
            error = get("/api/x").let { (x, c) -> session.inspect(x, c) }
        }
        assertEquals(GatewayError.Code.DEVICE_REVOKED, error?.code)
        val (refused, prompts) = ScreenLock.answering { session.login() }
        assertTrue(refused.isFailure)
        assertEquals("已吊销就不该让人确认", 0, prompts)
        identity.forget()
        assertFalse(dir.resolve(DeviceIdentity.FILE_NAME).exists())
        say("DONE")
    }
}
