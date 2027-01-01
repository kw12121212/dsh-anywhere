package work.keepwriting.dshanywhere

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/** 隧道未就绪失败后的补查恰一次（fix-android-update-tunnel-retry-race）：
 *  纯类 [TunnelRetryGate]，不依赖 Android 运行时。 */
class TunnelRetryGateTest {
    @Test
    fun tunnelReadyAtFailureRetriesImmediatelyAndNotAgain() {
        val gate = TunnelRetryGate()
        assertTrue(gate.onTunnelFailure { true }, "失败时隧道已就绪应立即补查")
        assertFalse(gate.onTunnelConnected(), "立即补查后不应再消费一次")
    }

    @Test
    fun pendingConsumedOnceWhenTunnelConnects() {
        val gate = TunnelRetryGate()
        assertFalse(gate.onTunnelFailure { false }, "失败时隧道未就绪应挂起待补查")
        assertTrue(gate.onTunnelConnected(), "隧道连上应消费补查一次")
        assertFalse(gate.onTunnelConnected(), "二次连上不应再补")
    }

    @Test
    fun connectDuringFailureStillRetriesExactlyOnce() {
        // ready=false：失败方求值未就绪 → 挂起，排队的连接事件消费一次
        // ready=true：失败方锁内求值已就绪 → 立即补查，排队的连接事件看到 pending 已清
        for (ready in listOf(false, true)) {
            val gate = TunnelRetryGate()
            val inProbe = CountDownLatch(1)
            val release = CountDownLatch(1)
            val done = CountDownLatch(2)
            var immediate = false
            var consumed = false
            // T1：失败方持锁，在 tunnelReadyNow 内等放行
            val failure = thread(start = false) {
                immediate = gate.onTunnelFailure {
                    inProbe.countDown()
                    release.await()
                    ready
                }
                done.countDown()
            }
            // T2：连接事件在失败方持锁期间进来，应排队等锁
            val connected = thread(start = false) {
                consumed = gate.onTunnelConnected()
                done.countDown()
            }
            failure.start()
            assertTrue(inProbe.await(2, TimeUnit.SECONDS), "失败方未进入锁内求值")
            connected.start()
            Thread.sleep(100)
            assertTrue(connected.isAlive, "ready=$ready 连接事件应仍在锁外排队")
            release.countDown()
            assertTrue(done.await(2, TimeUnit.SECONDS), "ready=$ready 两线程应在 2 秒内结束")
            // done 归零只说明两边都 countDown 了，线程可能还在收尾：先 join 再判（铁匠 R1 B1）
            failure.join(2000)
            connected.join(2000)
            assertFalse(failure.isAlive || connected.isAlive, "ready=$ready 两线程应已结束")
            assertNotEquals(immediate, consumed, "ready=$ready 应恰一次补查")
            assertEquals(ready, immediate, "ready=$ready 立即补查结果")
        }
    }
}
