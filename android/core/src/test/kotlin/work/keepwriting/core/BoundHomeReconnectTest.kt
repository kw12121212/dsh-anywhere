package work.keepwriting.core

import java.net.Socket
import java.nio.file.Files
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue
import work.keepwriting.core.NetworkReconnectCoordinator.ProbeOutcome
import work.keepwriting.core.NetworkReconnectCoordinator.StepResult

/**
 * 绑定家里电脑后的重连探活（fix-bound-home-reconnect-loop）：端口能连上、但那头不是家里的网关时，
 * 按连不上处理，退避照常增长并转入离线。真实 TLS、真实的 [HomeAccess.probe]、协调器与两连败闸。
 */
class BoundHomeReconnectTest {
    private val keys = SoftKeys()
    private val gateway = FakeGateway(keys)
    private val vault = SoftVault()
    private val dir = Files.createTempDirectory("bound-home-reconnect")
    private var now = 1_800_000_000_000L
    @Volatile private var refused = false
    /** 不为 null 时连到本机的这个端口，而不是网关。 */
    @Volatile private var redirect: Int? = null
    /** 不为 null 时替换网关对状态检查的每一次答复（[FakeGateway.nextStatus] 只管一次，用掉就再放一个）。 */
    private var reply: (() -> String)? = null
        set(value) {
            field = value
            gateway.nextStatus = value?.let(::always)
        }

    private fun always(answer: () -> String): () -> String = { gateway.nextStatus = always(answer); answer() }

    init { gateway.now = { now } }

    @AfterTest
    fun tearDown() {
        gateway.close()
        dir.toFile().deleteRecursively()
    }

    private val home: HomeAccess by lazy {
        val identity = DeviceIdentity(dir, keys, vault)
        val dial = { _: String, _: Int, _: Int -> if (refused) throw java.net.ConnectException("refused") else Socket("127.0.0.1", redirect ?: gateway.server.port) }
        HomeAccess(dir, identity, TlsTrust(listOf(TestPki.homeRoot), identity::keyManager, TestPki.systemFactory), dial, dial, clock = { now }, sleep = { now += it })
            .also { it.bind("dsh1;origin=https://${TestPki.HOST}:18791;lan=192.168.77.1:18791;enroll=${gateway.token}").run { request {}; finish() } }
    }

    private fun json(status: Int, code: String) = TestHome.response(status, """{"ok":false,"code":"$code","error":"说明"}""")

    /**
     * 按外壳的顺序走一遍：连接前检查没通过就排下一次探活；探活可达则清零并立即再检查，不可达则按协调器给的延迟续排。
     * 不真的等待，只记下每次的延迟。
     */
    private inner class Shell {
        val gate = OfflineFailureGate()
        val delays = mutableListOf<Long>()
        val steps = mutableListOf<StepResult>()
        var offline = false
        var online = false
        private var checking = true
        val coordinator = NetworkReconnectCoordinator(
            tunnel = object : NetworkReconnectCoordinator.TunnelController {
                override fun snapshot() = NetworkReconnectCoordinator.TunnelSnapshot(NetworkReconnectCoordinator.TunnelPhase.CONNECTED, "127.0.0.1:1")
                override fun refreshNetworkFacts(state: NetworkReconnectCoordinator.NetworkState) = error("绑定后的探活不管隧道")
                override fun rebuildIfStale() = error("绑定后的探活不重建隧道")
            },
            probeDialer = { home.probe(it) },
            jitter = { 0.0 },
            isTailnetTarget = { false },
        )

        private fun failed() { if (gate.onNetworkFailure()) offline = true }

        fun run(rounds: Int) = repeat(rounds) {
            if (online) return@repeat
            if (checking) {
                when (home.checkIn(foreground = true)) {
                    HomeAccess.CheckIn.Ready -> { online = true; offline = false; gate.reset(); coordinator.reset() }
                    is HomeAccess.CheckIn.Unreachable -> { failed(); checking = false; delays += coordinator.nextBackoffDelayMs() }
                    else -> return
                }
            } else {
                when (val step = coordinator.onRetryTick().also { steps += it }) {
                    is StepResult.RetryScheduled -> { failed(); delays += step.delayMs }
                    else -> { gate.reset(); checking = true }
                }
            }
        }
    }

    private fun assertBacksOff(answer: () -> String) {
        home
        reply = answer
        val shell = Shell()
        shell.run(7)
        assertEquals(listOf(1_000L, 2_000L, 4_000L, 8_000L, 16_000L, 30_000L, 30_000L), shell.delays, "退避按既有曲线增长，不回到 1 秒")
        assertTrue(shell.offline, "连续失败后转入离线")
        assertFalse(shell.steps.any { it is StepResult.Connected || it is StepResult.ReachableWithAppError }, "不是网关就不算连上")
        assertEquals(6, shell.coordinator.consecutiveNetworkFailures)
        assertEquals(7, shell.gate.consecutiveFailures)

        reply = null
        shell.run(2)
        assertIs<StepResult.Connected>(shell.steps.last())
        assertTrue(shell.online, "网关恢复后重新连上")
        assertFalse(shell.offline)
        assertEquals(listOf(0, 0, 0), listOf(shell.gate.consecutiveFailures, shell.coordinator.consecutiveNetworkFailures, shell.coordinator.attempt))
    }

    // [req:phone-home-access#problems-are-named]
    @Test
    fun oldEntranceAnswering404BacksOffAndGoesOffline() = assertBacksOff { TestHome.response(404, "") }

    @Test
    fun oldEntranceAnswering401BacksOffAndGoesOffline() = assertBacksOff { TestHome.response(401, "<html>dsh</html>") }

    /** 网关在，但暂时读不到设备名单：连接前检查按连不上处理，探活若算可达，两者会互相清零、同样空转。 */
    @Test
    fun unavailableGatewayBacksOffAndGoesOffline() = assertBacksOff { json(503, "state_unavailable") }

    @Test
    fun otherServersAreNotTheGateway() {
        home
        val answers = mapOf(
            "404 空正文" to TestHome.response(404, ""),
            "401 网页" to TestHome.response(401, "<html>dsh</html>"),
            "404 未知错误码" to json(404, "not_found"),
            "200 网页" to TestHome.ok("<html>hi</html>"),
            "200 残缺 JSON" to TestHome.ok("""{"authenticated":"""),
            "200 其他 JSON" to TestHome.ok("""{"ok":true}"""),
            "200 类型不对" to TestHome.ok("""{"authenticated":"yes"}"""),
            "302" to TestHome.response(302, ""),
            "502 网页" to TestHome.response(502, "<html>bad gateway</html>"),
            "没有答复" to "",
        )
        for ((name, answer) in answers) {
            reply = { answer }
            assertEquals(ProbeOutcome.NetworkFailure, home.probe(2_000), name)
        }
        reply = null
        refused = true
        assertEquals(ProbeOutcome.NetworkFailure, home.probe(2_000), "拒绝连接")
    }

    /** 这些情况由连接前检查给出说明，探活不能当成断网。 */
    @Test
    fun gatewayAnswersCountAsReachable() {
        home
        assertEquals(ProbeOutcome.Success, home.probe(2_000), "已登录")
        reply = { TestHome.ok("""{"authenticated":false,"renew_due":false}""") }
        assertEquals(ProbeOutcome.Success, home.probe(2_000), "没有登录")
        for ((status, code) in listOf(401 to "login_required", 403 to "device_revoked", 403 to "device_expired", 403 to "device_unknown", 403 to "device_certificate_required", 429 to "too_many_requests")) {
            reply = { json(status, code) }
            assertEquals(ProbeOutcome.Success, home.probe(2_000), code)
        }
        reply = null
        gateway.deviceError = "device_revoked"
        val shell = Shell()
        shell.run(3)
        assertEquals(HomeAccess.CheckIn.Rebind(HomeAccess.Why.REVOKED), home.checkIn(foreground = true))
        assertEquals(emptyList(), shell.delays, "已吊销时停在说明，不自动重连")
    }

    /** 公网路线上有人冒充家里：不算断网，回到连接前检查，由它给出「有人冒充」的说明。 */
    @Test
    fun impostorIsLeftToTheCheckIn() {
        home
        TestHome(TestPki.publicLeaf).use { impostor ->
            redirect = impostor.port
            assertEquals(ProbeOutcome.TlsError, home.probe(2_000))
            assertIs<HomeAccess.CheckIn.Impostor>(home.checkIn(foreground = true))
        }
    }

    /** 探活只看一眼：不询问用户、不登录、不换证、不刷新发现内容，也不动现有会话。 */
    @Test
    fun probingChangesNothing() {
        home
        val prompts = vault.prompts.get()
        fun files() = dir.toFile().walk().filter { it.isFile }.associate { it.name to it.readText() }
        val before = files()
        val asked = gateway.server.requests.size
        gateway.renewDue = true
        for (answer in listOf(null, { TestHome.ok("""{"authenticated":false,"renew_due":true}""") }, { json(401, "login_required") }, { json(403, "device_revoked") }, { TestHome.response(404, "") })) {
            reply = answer
            home.probe(2_000)
        }
        assertEquals(List(5) { "GET /__gw/api/status" }, gateway.server.requests.drop(asked).map { it.substringBefore(" HTTP/") })
        assertEquals(prompts, vault.prompts.get())
        assertEquals(before, files())
        gateway.renewDue = false
        reply = null
        assertIs<HomeAccess.CheckIn.Ready>(home.checkIn(foreground = true))
        assertEquals(prompts, vault.prompts.get(), "会话还在，不用重新确认")
    }
}
