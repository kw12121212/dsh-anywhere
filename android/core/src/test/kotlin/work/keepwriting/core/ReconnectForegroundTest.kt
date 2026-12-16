package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * android-reconnect-foreground-deadend：协调器前台标志的同步更新行为。
 * 回前台必须在排定任何代际检查之前恢复前台标志；回后台必须同步清除并让定时重试
 * 返回 DeferredInBackground（后台零探测）；前台恢复同样从退避起点重新计数。
 */
class ReconnectForegroundTest {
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
    fun backgroundFlagDefersTickAndSynchronousForegroundRestoresProbing() {
        var probes = 0
        val coordinator = coordinator(onProbe = { probes += 1 })
        coordinator.onBackground()
        assertEquals(
            NetworkReconnectCoordinator.StepResult.DeferredInBackground,
            coordinator.onRetryTick(),
            "后台时定时重试不得探活",
        )
        assertEquals(0, probes)

        // 回前台在调度任何代际检查前同步恢复前台标志，下一次退避到点能正常探活
        coordinator.setForeground(true)
        assertEquals(
            NetworkReconnectCoordinator.StepResult.Connected,
            coordinator.onRetryTick(),
            "同步恢复前台上限标志后，定时重试必须真正探活",
        )
        assertTrue(probes >= 1, "前台定时重试应实际调用探活")
    }

    @Test
    fun setForegroundTrueResetsBackoffAttempt() {
        val coordinator = coordinator(outcome = NetworkReconnectCoordinator.ProbeOutcome.NetworkFailure)
        val first = coordinator.onRetryTick() as NetworkReconnectCoordinator.StepResult.RetryScheduled
        assertEquals(1_000L, first.delayMs)
        assertEquals(1, coordinator.attempt)

        coordinator.setForeground(true)
        assertEquals(0, coordinator.attempt, "回到前台必须从退避起点重新计数")
        assertEquals(1_000L, coordinator.nextBackoffDelayMs())
    }

    @Test
    fun setForegroundFalseStopsAutomaticProbeUntilForegroundTrue() {
        var probes = 0
        val coordinator = coordinator(onProbe = { probes += 1 })
        coordinator.setForeground(true)
        assertEquals(NetworkReconnectCoordinator.StepResult.Connected, coordinator.onRetryTick())
        val before = probes

        coordinator.setForeground(false)
        assertEquals(NetworkReconnectCoordinator.StepResult.DeferredInBackground, coordinator.onRetryTick())
        assertEquals(before, probes, "后台标志下定时重试不得探活")
        coordinator.onBackground()
        assertEquals(NetworkReconnectCoordinator.StepResult.DeferredInBackground, coordinator.onRetryTick())

        coordinator.setForeground(true)
        assertEquals(NetworkReconnectCoordinator.StepResult.Connected, coordinator.onRetryTick())
        assertTrue(probes > before)
    }
}
