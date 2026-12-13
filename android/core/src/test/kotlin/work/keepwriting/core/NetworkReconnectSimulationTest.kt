package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Android 断线重连纯 JVM 模拟测试（android-network-reconnect）：
 * 假时钟 + 故障注入覆盖 8 项有牙契约，验证切网刷新、僵死重建、10s 冷却、
 * 失败降级、Doze 恢复、闪断与抖动退避、连续 20 次切换压测以及未配置/非 tailnet/TLS/HTTP 零重建。
 */
class NetworkReconnectSimulationTest {

    private class FakeClock(var now: Long = 100_000L) : NetworkReconnectCoordinator.Clock {
        override fun nowMs(): Long = now
        fun advance(ms: Long) {
            now += ms
        }
    }

    private class FakeTunnel(
        var phase: NetworkReconnectCoordinator.TunnelPhase = NetworkReconnectCoordinator.TunnelPhase.CONNECTED,
        var socksEndpoint: String? = "127.0.0.1:41234",
        var tailscaledStatePreserved: Boolean = true,
    ) : NetworkReconnectCoordinator.TunnelController {
        var lastRefreshedIfname: String? = null
        var refreshCount: Int = 0
        var rebuildCount: Int = 0
        var activeNodes: Int = if (phase == NetworkReconnectCoordinator.TunnelPhase.CONNECTED) 1 else 0
        var maxActiveNodes: Int = activeNodes
        val lifecycleEvents = mutableListOf<String>()
        var staleUntilRebuild: Boolean = false
        var failNextRebuild: Boolean = false

        override fun snapshot() = NetworkReconnectCoordinator.TunnelSnapshot(phase, socksEndpoint)

        override fun refreshNetworkFacts(state: NetworkReconnectCoordinator.NetworkState) {
            refreshCount += 1
            lastRefreshedIfname = state.ifname
        }

        override fun rebuildIfStale(): Boolean {
            if (phase == NetworkReconnectCoordinator.TunnelPhase.NOT_CONFIGURED ||
                phase == NetworkReconnectCoordinator.TunnelPhase.NEEDS_KEY
            ) {
                return false
            }
            rebuildCount += 1
            // 严格先 close + 置空再 new，确保全程 activeNodes <= 1
            if (activeNodes > 0) {
                activeNodes -= 1
                lifecycleEvents += "close"
            }
            socksEndpoint = null
            phase = NetworkReconnectCoordinator.TunnelPhase.CONNECTING
            if (failNextRebuild) {
                failNextRebuild = false
                phase = NetworkReconnectCoordinator.TunnelPhase.FAILED
                socksEndpoint = null
                // 保留已持久化的 tailscaled.state 不删除
                throw RuntimeException("simulated rebuild failure")
            }
            activeNodes += 1
            if (activeNodes > maxActiveNodes) maxActiveNodes = activeNodes
            lifecycleEvents += "new"
            phase = NetworkReconnectCoordinator.TunnelPhase.CONNECTED
            socksEndpoint = "127.0.0.1:41235"
            staleUntilRebuild = false
            return true
        }
    }

    @Test
    fun wifiToCellularSwitchRequiresRefreshNetworkFacts() {
        val clock = FakeClock()
        val tunnel = FakeTunnel()
        var currentIfname = "wlan0"
        val coordinator = NetworkReconnectCoordinator(
            tunnel = tunnel,
            probeDialer = {
                clock.advance(200)
                // 假隧道在收到新网卡 rmnet0 的 refreshNetworkFacts() 前恒失败（删刷新必红）
                if (tunnel.lastRefreshedIfname == currentIfname) {
                    NetworkReconnectCoordinator.ProbeOutcome.Success
                } else {
                    NetworkReconnectCoordinator.ProbeOutcome.NetworkFailure
                }
            },
            clock = clock,
            jitter = { 0.0 },
        )

        currentIfname = "rmnet0"
        val t0 = clock.now
        val res = coordinator.onNetworkChanged(
            NetworkReconnectCoordinator.NetworkState(available = true, networkId = "cell-1", ifname = "rmnet0"),
        )
        val elapsed = clock.now - t0
        assertEquals(NetworkReconnectCoordinator.StepResult.Connected, res)
        assertEquals("rmnet0", tunnel.lastRefreshedIfname)
        assertTrue(tunnel.refreshCount >= 1)
        assertTrue(elapsed <= 3_000L, "切网恢复耗时应 <= 3s，实际 ${elapsed}ms")
    }

    @Test
    fun staleTunnelTwoConsecutiveFailuresTriggersRebuildCloseBeforeNew() {
        val clock = FakeClock()
        val tunnel = FakeTunnel().apply { staleUntilRebuild = true }
        val coordinator = NetworkReconnectCoordinator(
            tunnel = tunnel,
            probeDialer = {
                clock.advance(200)
                if (tunnel.staleUntilRebuild) {
                    NetworkReconnectCoordinator.ProbeOutcome.NetworkFailure
                } else {
                    NetworkReconnectCoordinator.ProbeOutcome.Success
                }
            },
            clock = clock,
            jitter = { 0.0 },
        )

        // 切网刷新后第 1 次探测仍失败：进入退避，尚未重建
        val first = coordinator.onNetworkChanged(
            NetworkReconnectCoordinator.NetworkState(available = true, networkId = "cell-1", ifname = "rmnet0"),
        )
        assertTrue(first is NetworkReconnectCoordinator.StepResult.RetryScheduled)
        assertEquals(0, tunnel.rebuildCount)

        // 第 2 次探测仍失败：触发 rebuildIfStale（删重建必红），且 close 先于 new
        val second = coordinator.onRetryTick()
        assertEquals(NetworkReconnectCoordinator.StepResult.Connected, second)
        assertEquals(1, tunnel.rebuildCount)
        assertEquals(listOf("close", "new"), tunnel.lifecycleEvents)
        assertTrue(tunnel.maxActiveNodes <= 1)
    }

    @Test
    fun rebuildCooldownBlocksWithin10sAndAllowsAfter10s() {
        val clock = FakeClock()
        val tunnel = FakeTunnel().apply { staleUntilRebuild = true }
        val coordinator = NetworkReconnectCoordinator(
            tunnel = tunnel,
            probeDialer = { NetworkReconnectCoordinator.ProbeOutcome.LoopbackProxyFailure },
            clock = clock,
            jitter = { 0.0 },
        )

        // 首次触发重建
        val r1 = coordinator.onRetryTick()
        assertTrue(r1 is NetworkReconnectCoordinator.StepResult.RetryScheduled)
        assertEquals(1, tunnel.rebuildCount)

        // < 10s 内连续失败不得二次重建
        clock.advance(9_999L)
        val r2 = coordinator.onRetryTick()
        assertTrue(r2 is NetworkReconnectCoordinator.StepResult.RetryScheduled)
        assertFalse(r2.rebuilt)
        assertEquals(1, tunnel.rebuildCount)

        // >= 10s 后允许再次重建
        clock.advance(1L)
        val r3 = coordinator.onRetryTick()
        assertTrue(r3 is NetworkReconnectCoordinator.StepResult.RetryScheduled)
        assertTrue(r3.rebuilt)
        assertEquals(2, tunnel.rebuildCount)
        assertTrue(tunnel.maxActiveNodes <= 1)
    }

    @Test
    fun rebuildFailureDegradesToFailedPreservesStateAndBacksOff() {
        val clock = FakeClock()
        val tunnel = FakeTunnel().apply { failNextRebuild = true }
        val coordinator = NetworkReconnectCoordinator(
            tunnel = tunnel,
            probeDialer = { NetworkReconnectCoordinator.ProbeOutcome.LoopbackProxyFailure },
            clock = clock,
            jitter = { 0.0 },
        )

        val res = coordinator.onRetryTick()
        assertTrue(res is NetworkReconnectCoordinator.StepResult.RetryScheduled)
        assertEquals(NetworkReconnectCoordinator.TunnelPhase.FAILED, tunnel.phase)
        assertNull(tunnel.socksEndpoint)
        assertTrue(tunnel.tailscaledStatePreserved, "重建失败不得删除 tailscaled.state")
        assertTrue(res.delayMs in 750L..30_000L)
    }

    @Test
    fun dozeBackgroundZeroProbesAndForegroundRecoversWithin3s() {
        val clock = FakeClock()
        val tunnel = FakeTunnel()
        var probeCount = 0
        val coordinator = NetworkReconnectCoordinator(
            tunnel = tunnel,
            probeDialer = {
                probeCount += 1
                clock.advance(150)
                NetworkReconnectCoordinator.ProbeOutcome.Success
            },
            clock = clock,
            jitter = { 0.0 },
        )

        // 进后台前为 ONLINE 态，退到后台期间切网/定时滴答均零探测零重建
        coordinator.onBackground()
        val bgNet = coordinator.onNetworkChanged(
            NetworkReconnectCoordinator.NetworkState(available = true, networkId = "cell-doze", ifname = "rmnet0"),
        )
        assertEquals(NetworkReconnectCoordinator.StepResult.DeferredInBackground, bgNet)
        assertEquals(NetworkReconnectCoordinator.StepResult.DeferredInBackground, coordinator.onRetryTick())
        assertEquals(0, probeCount)
        assertEquals(0, tunnel.rebuildCount)

        // 回前台立即刷新并 <= 3s 恢复
        val t0 = clock.now
        val fg = coordinator.onForeground()
        val elapsed = clock.now - t0
        assertEquals(NetworkReconnectCoordinator.StepResult.Connected, fg)
        assertEquals(1, probeCount)
        assertTrue(elapsed <= 3_000L)
    }

    @Test
    fun flapAndJitteredBackoffBounds() {
        val clock = FakeClock()
        val tunnel = FakeTunnel()

        val lowJitter = NetworkReconnectCoordinator(tunnel, { NetworkReconnectCoordinator.ProbeOutcome.NetworkFailure }, clock, { -1.0 })
        val zeroJitter = NetworkReconnectCoordinator(tunnel, { NetworkReconnectCoordinator.ProbeOutcome.NetworkFailure }, clock, { 0.0 })
        val highJitter = NetworkReconnectCoordinator(tunnel, { NetworkReconnectCoordinator.ProbeOutcome.NetworkFailure }, clock, { 1.0 })

        // 1s 起步，±25% 范围 [750ms, 1250ms]
        assertEquals(750L, lowJitter.computeBackoffMs(0))
        assertEquals(1_000L, zeroJitter.computeBackoffMs(0))
        assertEquals(1_250L, highJitter.computeBackoffMs(0))

        // 指数翻倍后硬封顶 [750ms, 30_000ms]（即使 +25% 也不超过 30_000ms）
        assertEquals(22_500L, lowJitter.computeBackoffMs(6))
        assertEquals(30_000L, zeroJitter.computeBackoffMs(6))
        assertEquals(30_000L, highJitter.computeBackoffMs(6))

        // 1s / 10s / 60s 闪断：断网等待，恢复后立即重连
        for (outageMs in listOf(1_000L, 10_000L, 60_000L)) {
            var online = false
            val flapCoord = NetworkReconnectCoordinator(
                tunnel = FakeTunnel(),
                probeDialer = {
                    clock.advance(100)
                    if (online) NetworkReconnectCoordinator.ProbeOutcome.Success
                    else NetworkReconnectCoordinator.ProbeOutcome.NetworkFailure
                },
                clock = clock,
                jitter = { 0.0 },
            )
            assertEquals(
                NetworkReconnectCoordinator.StepResult.WaitingNetwork,
                flapCoord.onNetworkChanged(NetworkReconnectCoordinator.NetworkState(false, "n", "")),
            )
            clock.advance(outageMs)
            online = true
            val t0 = clock.now
            assertEquals(
                NetworkReconnectCoordinator.StepResult.Connected,
                flapCoord.onNetworkChanged(NetworkReconnectCoordinator.NetworkState(true, "n", "wlan0")),
            )
            assertTrue(clock.now - t0 <= 3_000L)
        }
    }

    @Test
    fun twentyConsecutiveNetworkSwitchesSucceedAtLeast95PercentWithin3s() {
        val clock = FakeClock()
        val tunnel = FakeTunnel()
        var currentIfname = "wlan0"
        val coordinator = NetworkReconnectCoordinator(
            tunnel = tunnel,
            probeDialer = {
                clock.advance(150)
                if (tunnel.staleUntilRebuild || tunnel.lastRefreshedIfname != currentIfname) {
                    NetworkReconnectCoordinator.ProbeOutcome.NetworkFailure
                } else {
                    NetworkReconnectCoordinator.ProbeOutcome.Success
                }
            },
            clock = clock,
            jitter = { 0.0 },
        )

        var successes = 0
        for (i in 1..20) {
            clock.advance(11_000L) // 两次切换间隔满足冷却
            currentIfname = if (i % 2 == 0) "wlan0" else "rmnet0"
            // 每 4 次模拟一次僵死隧道，每 5 次模拟一次 1s 闪断
            if (i % 5 == 0) {
                coordinator.onNetworkChanged(NetworkReconnectCoordinator.NetworkState(false, "lost-$i", ""))
                clock.advance(1_000L)
            }
            if (i % 4 == 0) {
                tunnel.staleUntilRebuild = true
            }
            val t0 = clock.now
            var res = coordinator.onNetworkChanged(NetworkReconnectCoordinator.NetworkState(true, "net-$i", currentIfname))
            if (res is NetworkReconnectCoordinator.StepResult.RetryScheduled) {
                clock.advance(res.delayMs)
                res = coordinator.onRetryTick()
            }
            val elapsed = clock.now - t0
            if (res == NetworkReconnectCoordinator.StepResult.Connected && elapsed <= 3_000L) {
                successes += 1
            }
        }
        assertTrue(successes >= 19, "连续 20 次切换成功率应 >= 95%（>=19/20），实际 $successes/20")
        assertEquals(20, successes, "纯 JVM 模拟目标应达到 20/20")
        assertTrue(tunnel.maxActiveNodes <= 1)
    }

    @Test
    fun unconfiguredNonTailnetAndRemoteAppErrorsNeverTriggerRebuild() {
        val clock = FakeClock()

        // 1. 未配置隧道（NOT_CONFIGURED / NEEDS_KEY）零触碰 rebuildIfStale 与 refreshNetworkFacts
        for (phase in listOf(
            NetworkReconnectCoordinator.TunnelPhase.NOT_CONFIGURED,
            NetworkReconnectCoordinator.TunnelPhase.NEEDS_KEY,
        )) {
            val tunnel = FakeTunnel(phase = phase, socksEndpoint = null)
            val coord = NetworkReconnectCoordinator(
                tunnel = tunnel,
                probeDialer = { NetworkReconnectCoordinator.ProbeOutcome.LoopbackProxyFailure },
                clock = clock,
                jitter = { 0.0 },
            )
            coord.onNetworkChanged(NetworkReconnectCoordinator.NetworkState(true, "n", "wlan0"))
            coord.onRetryTick()
            assertEquals(0, tunnel.refreshCount)
            assertEquals(0, tunnel.rebuildCount)
        }

        // 2. 非 tailnet 目标零触碰 rebuildIfStale
        val lanTunnel = FakeTunnel()
        val lanCoord = NetworkReconnectCoordinator(
            tunnel = lanTunnel,
            probeDialer = { NetworkReconnectCoordinator.ProbeOutcome.NetworkFailure },
            clock = clock,
            jitter = { 0.0 },
            isTailnetTarget = { false },
        )
        lanCoord.onNetworkChanged(NetworkReconnectCoordinator.NetworkState(true, "n", "wlan0"))
        lanCoord.onRetryTick()
        assertEquals(0, lanTunnel.rebuildCount)

        // 3. 远端 TLS 错或 HTTP 401 响应（已穿透隧道）零触碰 rebuildIfStale
        for (outcome in listOf(
            NetworkReconnectCoordinator.ProbeOutcome.TlsError,
            NetworkReconnectCoordinator.ProbeOutcome.HttpResponse(401),
        )) {
            val tunnel = FakeTunnel()
            val coord = NetworkReconnectCoordinator(
                tunnel = tunnel,
                probeDialer = { outcome },
                clock = clock,
                jitter = { 0.0 },
            )
            val res = coord.onNetworkChanged(NetworkReconnectCoordinator.NetworkState(true, "n", "wlan0"))
            assertTrue(res is NetworkReconnectCoordinator.StepResult.ReachableWithAppError)
            assertEquals(0, tunnel.rebuildCount)
        }
    }

    @Test
    fun coldStartForegroundWithoutPriorNetworkCallbackStillRefreshesAndRebuilds() {
        val clock = FakeClock()
        val tunnel = FakeTunnel().apply { staleUntilRebuild = true }
        val coordinator = NetworkReconnectCoordinator(
            tunnel = tunnel,
            probeDialer = {
                clock.advance(150)
                if (tunnel.staleUntilRebuild) {
                    NetworkReconnectCoordinator.ProbeOutcome.NetworkFailure
                } else {
                    NetworkReconnectCoordinator.ProbeOutcome.Success
                }
            },
            clock = clock,
            jitter = { 0.0 },
        )

        // 冷启后从未收到过 onNetworkChanged（lastNetwork == null），进后台再回前台两连败仍须刷新并重建
        coordinator.onBackground()
        val first = coordinator.onForeground()
        assertTrue(first is NetworkReconnectCoordinator.StepResult.RetryScheduled)
        assertTrue(tunnel.refreshCount >= 1)
        assertEquals(0, tunnel.rebuildCount)

        clock.advance(first.delayMs)
        val second = coordinator.onRetryTick()
        assertEquals(NetworkReconnectCoordinator.StepResult.Connected, second)
        assertEquals(1, tunnel.rebuildCount)
        assertEquals(listOf("close", "new"), tunnel.lifecycleEvents)
    }

    @Test
    fun stateMethodsDoNotBlockWhileRebuildIsInFlight() {
        val clock = FakeClock()
        val enteredRebuild = java.util.concurrent.CountDownLatch(1)
        val releaseRebuild = java.util.concurrent.CountDownLatch(1)
        val blockingTunnel = object : NetworkReconnectCoordinator.TunnelController {
            override fun snapshot() = NetworkReconnectCoordinator.TunnelSnapshot(
                NetworkReconnectCoordinator.TunnelPhase.CONNECTED,
                "127.0.0.1:41234",
            )

            override fun refreshNetworkFacts(state: NetworkReconnectCoordinator.NetworkState) = Unit

            override fun rebuildIfStale(): Boolean {
                enteredRebuild.countDown()
                releaseRebuild.await(5, java.util.concurrent.TimeUnit.SECONDS)
                return true
            }
        }
        val coordinator = NetworkReconnectCoordinator(
            tunnel = blockingTunnel,
            probeDialer = { NetworkReconnectCoordinator.ProbeOutcome.LoopbackProxyFailure },
            clock = clock,
            jitter = { 0.0 },
        )

        val ioThread = Thread { coordinator.onRetryTick() }.apply { isDaemon = true; start() }
        assertTrue(enteredRebuild.await(2, java.util.concurrent.TimeUnit.SECONDS), "应进入阻塞中的 rebuildIfStale")

        val done = java.util.concurrent.CountDownLatch(1)
        val callerThread = Thread {
            coordinator.onBackground()
            coordinator.reset()
            val d = coordinator.nextBackoffDelayMs()
            assertTrue(d in 750L..30_000L)
            done.countDown()
        }.apply { isDaemon = true; start() }

        try {
            assertTrue(
                done.await(200, java.util.concurrent.TimeUnit.MILLISECONDS),
                "rebuildIfStale 在途时 onBackground/reset/nextBackoffDelayMs 不应被阻塞超过 200ms",
            )
            assertFalse(coordinator.inForeground)
        } finally {
            releaseRebuild.countDown()
            ioThread.join(2_000)
            callerThread.join(2_000)
        }
    }
}
