package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * 自动重连活性红基线（android-reconnect-deadends），随规格提交，修复前必须失败：
 * 1) 网络可用性按活跃网络集合判定，旧网络 id 的 onLost 晚到不得把仍有活跃网络的连接标成无网络；
 * 2) 前台定时重试、回前台与手动重试不得被缓存的无网络标记拦成 WaitingNetwork，必须实际探活；
 * 3) 仍有活跃网络时收到旧网络 onLost，应像其他网络事件一样立即探活。
 */
class ReconnectLivenessTest {
    private class FakeTunnel : NetworkReconnectCoordinator.TunnelController {
        override fun snapshot() = NetworkReconnectCoordinator.TunnelSnapshot(
            NetworkReconnectCoordinator.TunnelPhase.NOT_CONFIGURED,
            null,
        )

        override fun refreshNetworkFacts(state: NetworkReconnectCoordinator.NetworkState) = Unit

        override fun rebuildIfStale(): Boolean = false
    }

    private fun coordinator(
        outcome: NetworkReconnectCoordinator.ProbeOutcome = NetworkReconnectCoordinator.ProbeOutcome.Success,
        onProbe: () -> Unit = {},
    ) = NetworkReconnectCoordinator(
        tunnel = FakeTunnel(),
        probeDialer = {
            onProbe()
            outcome
        },
        clock = { 100_000L },
        jitter = { 0.0 },
        isTailnetTarget = { false },
    )

    @Test
    fun lostEventFromOldNetworkDoesNotMarkOffline() {
        val coordinator = coordinator()
        assertEquals(
            NetworkReconnectCoordinator.StepResult.Connected,
            coordinator.onNetworkChanged(NetworkReconnectCoordinator.NetworkState(true, "cell-1", "rmnet0")),
        )
        // 旧 wifi 的 onLost 晚于新蜂窝的 onAvailable 到达：该 id 不在活跃集合里，不应把状态标成无网络
        coordinator.onNetworkChanged(NetworkReconnectCoordinator.NetworkState(false, "wifi-old", ""))
        assertTrue(coordinator.networkAvailable, "旧网络 id 的 onLost 不应把仍有活跃网络的连接标成无网络")
        assertEquals(
            NetworkReconnectCoordinator.StepResult.Connected,
            coordinator.onRetryTick(),
        )
    }

    @Test
    fun foregroundRetryTickStillProbesAfterNoNetworkEvent() {
        var probes = 0
        val coordinator = coordinator(onProbe = { probes += 1 })
        coordinator.onNetworkChanged(NetworkReconnectCoordinator.NetworkState(false, "lost-old", ""))
        assertEquals(
            NetworkReconnectCoordinator.StepResult.Connected,
            coordinator.onRetryTick(),
            "前台定时重试不得停在 WaitingNetwork，必须重新探活",
        )
        assertTrue(probes >= 1, "前台定时重试应实际调用探活")
    }

    @Test
    fun foregroundReturnStillProbesAfterNoNetworkEvent() {
        var probes = 0
        val coordinator = coordinator(onProbe = { probes += 1 })
        coordinator.onNetworkChanged(NetworkReconnectCoordinator.NetworkState(false, "lost-old", ""))
        assertEquals(
            NetworkReconnectCoordinator.StepResult.Connected,
            coordinator.onForeground(),
            "回到前台不得因缓存的无网络标记停在 WaitingNetwork",
        )
        assertTrue(probes >= 1, "回到前台应实际调用探活")
    }

    @Test
    fun manualRetryStillProbesAfterNoNetworkEvent() {
        var probes = 0
        val coordinator = coordinator(onProbe = { probes += 1 })
        coordinator.onNetworkChanged(NetworkReconnectCoordinator.NetworkState(false, "lost-old", ""))
        assertEquals(
            NetworkReconnectCoordinator.StepResult.Connected,
            coordinator.onManualRetry(),
            "手动重试不得因缓存的无网络标记停在 WaitingNetwork",
        )
        assertTrue(probes >= 1, "手动重试应实际调用探活")
    }

    @Test
    fun lostEventForOldNetworkWhileAnotherActiveProbesImmediately() {
        val coordinator = coordinator()
        assertEquals(
            NetworkReconnectCoordinator.StepResult.Connected,
            coordinator.onNetworkChanged(NetworkReconnectCoordinator.NetworkState(true, "cell-1", "rmnet0")),
        )
        assertEquals(
            NetworkReconnectCoordinator.StepResult.Connected,
            coordinator.onNetworkChanged(NetworkReconnectCoordinator.NetworkState(false, "wifi-old", "")),
            "旧网络 onLost 到达时仍有活跃网络，应立即探活而不是等待网络",
        )
    }

    @Test
    fun lostEventForOldNetworkKeepsActiveNetworkForFactsRefresh() {
        val refreshed = mutableListOf<Pair<Boolean, String>>()
        val tunnel = object : NetworkReconnectCoordinator.TunnelController {
            override fun snapshot() = NetworkReconnectCoordinator.TunnelSnapshot(
                NetworkReconnectCoordinator.TunnelPhase.CONNECTED,
                "127.0.0.1:41234",
            )

            override fun refreshNetworkFacts(state: NetworkReconnectCoordinator.NetworkState) {
                refreshed += state.available to state.ifname
            }

            override fun rebuildIfStale(): Boolean = false
        }
        val coordinator = NetworkReconnectCoordinator(
            tunnel = tunnel,
            probeDialer = { NetworkReconnectCoordinator.ProbeOutcome.Success },
            clock = { 100_000L },
            jitter = { 0.0 },
            isTailnetTarget = { true },
        )
        assertEquals(
            NetworkReconnectCoordinator.StepResult.Connected,
            coordinator.onNetworkChanged(NetworkReconnectCoordinator.NetworkState(true, "cell-1", "rmnet0")),
        )
        coordinator.onNetworkChanged(NetworkReconnectCoordinator.NetworkState(false, "wifi-old", ""))
        assertEquals(
            true to "rmnet0",
            refreshed.last(),
            "仍有活跃网络时，refreshNetworkFacts 不得收到 available=false / ifname 为空（否则会清空 Go 隧道的默认路由）",
        )
    }

    @Test
    fun retryTickRefreshesNetworkFactsForCurrentNetwork() {
        val refreshed = mutableListOf<Pair<Boolean, String>>()
        val tunnel = object : NetworkReconnectCoordinator.TunnelController {
            override fun snapshot() = NetworkReconnectCoordinator.TunnelSnapshot(
                NetworkReconnectCoordinator.TunnelPhase.CONNECTED,
                "127.0.0.1:41234",
            )

            override fun refreshNetworkFacts(state: NetworkReconnectCoordinator.NetworkState) {
                refreshed += state.available to state.ifname
            }

            override fun rebuildIfStale(): Boolean = false
        }
        val coordinator = NetworkReconnectCoordinator(
            tunnel = tunnel,
            probeDialer = { NetworkReconnectCoordinator.ProbeOutcome.Success },
            clock = { 100_000L },
            jitter = { 0.0 },
            isTailnetTarget = { true },
        )
        // 外壳的网络事件探测任务：先按序应用状态，再由合并后的探测任务调用 onRetryTick 探活
        coordinator.applyNetworkState(NetworkReconnectCoordinator.NetworkState(true, "cell-1", "rmnet0"))
        assertEquals(NetworkReconnectCoordinator.StepResult.Connected, coordinator.onRetryTick())
        assertEquals(
            listOf(true to "rmnet0"),
            refreshed,
            "网络事件的探测任务经 onRetryTick 探活前，必须先按当前活跃网络刷新网卡快照（否则 Go 隧道不知道切换后的网络）",
        )
    }

    @Test
    fun firstFailureSchedulesRetryWithConsecutiveFailures() {
        // weak-network-chat-resilience：首次网络层失败只排退避并把「已连续失败几次」带给外壳，
        // 由外壳保持重连中；连续第二次仍是 RetryScheduled 且计数为 2；探测成功后计数归零。
        var outcome: NetworkReconnectCoordinator.ProbeOutcome = NetworkReconnectCoordinator.ProbeOutcome.NetworkFailure
        var probes = 0
        val coordinator = NetworkReconnectCoordinator(
            tunnel = FakeTunnel(),
            probeDialer = {
                probes += 1
                outcome
            },
            clock = { 100_000L },
            jitter = { 0.0 },
            isTailnetTarget = { false },
        )

        val first = coordinator.onRetryTick()
        assertTrue(first is NetworkReconnectCoordinator.StepResult.RetryScheduled, "首次网络层失败应排退避重试，不直接给出终态")
        val firstScheduled = first as NetworkReconnectCoordinator.StepResult.RetryScheduled
        assertEquals(1, firstScheduled.consecutiveFailures, "首次失败的 consecutiveFailures 应为 1")
        assertEquals(1, coordinator.consecutiveNetworkFailures, "应与 consecutiveNetworkFailures 一致")
        assertEquals(false, firstScheduled.rebuilt)

        val second = coordinator.onRetryTick()
        assertTrue(second is NetworkReconnectCoordinator.StepResult.RetryScheduled, "第二次网络层失败仍排退避重试")
        assertEquals(2, (second as NetworkReconnectCoordinator.StepResult.RetryScheduled).consecutiveFailures, "第二次失败的 consecutiveFailures 应为 2")
        assertEquals(2, coordinator.consecutiveNetworkFailures)
        assertEquals(2, probes)

        // 探测成功：计数归零，回到在线
        outcome = NetworkReconnectCoordinator.ProbeOutcome.Success
        assertEquals(NetworkReconnectCoordinator.StepResult.Connected, coordinator.onRetryTick())
        assertEquals(0, coordinator.consecutiveNetworkFailures)
    }
}
