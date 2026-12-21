package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** 离线判定两连败闸（weak-network-chat-resilience 的 single-slow-probe-stays-reconnecting 与 two-probe-failures-enter-offline）。 */
class OfflineFailureGateTest {
    @Test
    fun firstFailureKeepsReconnectingSecondGoesOffline() {
        val gate = OfflineFailureGate()
        assertEquals(0, gate.consecutiveFailures)
        assertFalse(gate.onNetworkFailure(), "首次网络层失败不得确认离线：外壳应保持重连中并保留内容")
        assertEquals(1, gate.consecutiveFailures)
        assertTrue(gate.onNetworkFailure(), "连续第二次网络层失败确认离线")
        assertEquals(2, gate.consecutiveFailures)
        assertTrue(gate.onNetworkFailure(), "之后的失败继续确认离线，计数不回绕")
        assertEquals(3, gate.consecutiveFailures)

        // 成功信号归零：又是从「首败不确认」开始
        gate.reset()
        assertEquals(0, gate.consecutiveFailures)
        assertFalse(gate.onNetworkFailure())
    }

    @Test
    fun thresholdIsConfigurableButNeverASingleFailure() {
        val gate = OfflineFailureGate(threshold = 3)
        assertFalse(gate.onNetworkFailure())
        assertFalse(gate.onNetworkFailure())
        assertTrue(gate.onNetworkFailure())
        assertFailsWith<IllegalArgumentException> { OfflineFailureGate(threshold = 1) }
    }
}
