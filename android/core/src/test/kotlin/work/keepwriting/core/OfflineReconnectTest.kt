package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** offline-auto-reconnect：不可达后自动重连的退避节奏、前后台与手动重试。 */
class OfflineReconnectTest {
    private fun reconnect() = OfflineReconnect()

    @Test
    fun startsAtOneSecondAndDoublesUpToSixty() {
        val r = reconnect()
        assertFalse(r.active)
        assertEquals(1_000L, r.onUnreachable())
        assertEquals(2_000L, r.onUnreachable())
        assertEquals(4_000L, r.onUnreachable())
        assertEquals(8_000L, r.onUnreachable())
        assertEquals(16_000L, r.onUnreachable())
        assertEquals(32_000L, r.onUnreachable())
        assertEquals(60_000L, r.onUnreachable())
        assertEquals(60_000L, r.onUnreachable())
        assertEquals(60_000L, r.onUnreachable())
        assertTrue(r.active)
    }

    @Test
    fun backgroundStopsRetryingAndForegroundTriesOnceFromTheStart() {
        val r = reconnect()
        r.onUnreachable()
        r.onUnreachable()
        r.onUnreachable()
        r.onBackground()
        // 后台判定不可达：返回 null，即不排定时
        assertNull(r.onUnreachable())
        assertNull(r.onUnreachable())
        assertTrue(r.active)
        // 回前台：仍在周期内 → 立即连一次，退避从 1 秒重新起步
        assertTrue(r.onForeground())
        assertEquals(1_000L, r.onUnreachable())
        assertEquals(2_000L, r.onUnreachable())
    }

    @Test
    fun foregroundOutsideAnOutageDoesNothing() {
        val r = reconnect()
        r.onBackground()
        assertFalse(r.onForeground())
    }

    @Test
    fun manualRetryRestartsTheBackoff() {
        val r = reconnect()
        repeat(5) { r.onUnreachable() } // 下一次本该是 32 秒
        r.onManualRetry()
        assertEquals(1_000L, r.onUnreachable())
        assertEquals(2_000L, r.onUnreachable())
    }

    @Test
    fun goingOnlineOrBeingRejectedEndsTheOutageAndResetsTheCount() {
        val r = reconnect()
        r.onUnreachable()
        r.onUnreachable()
        r.onUnreachable()
        r.reset()
        assertFalse(r.active)
        assertFalse(r.onForeground())
        assertEquals(1_000L, r.onUnreachable())
    }

    @Test
    fun usesTheSameCurveAsFeedReconnect() {
        val r = reconnect()
        assertEquals(FeedSync.defaultBackoffMs(0), r.onUnreachable())
        assertEquals(FeedSync.defaultBackoffMs(1), r.onUnreachable())
        assertEquals(FeedSync.defaultBackoffMs(2), r.onUnreachable())
    }
}
