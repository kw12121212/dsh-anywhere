package work.keepwriting.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * 串行预取队列（all-chat-offline-cache-and-prefetch 的 prefetch-throttled-and-retried 与 new-conversation-gets-prefetched）：
 * 假时钟 + 同步派发，验证次序、最小间隔、暂停恢复与计划替换，不真实等待。
 */
class SerialPrefetchQueueTest {
    private class Harness(intervalMs: Long) {
        var now = 1_000L
        val log = mutableListOf<String>()
        val waits = mutableListOf<Long>()
        var interrupted = false
        val queue = SerialPrefetchQueue(
            intervalMs = intervalMs,
            clock = { now },
            sleeper = { ms ->
                waits += ms
                if (interrupted) return@SerialPrefetchQueue false
                now += ms
                true
            },
            dispatcher = { run -> run() },
        )
    }

    @Test
    fun runsTargetsInOrderWithMinimumInterval() {
        val h = Harness(intervalMs = 200)
        h.queue.replace(listOf("a" to { h.log += "a"; h.now += 50 }, "b" to { h.log += "b" }, "c" to { h.log += "c" }))
        assertEquals(listOf("a", "b", "c"), h.log, "并发 1，按计划次序")
        // 间隔从上一次执行结束算起：a 跑了 50ms 后结束时才计时，所以两次都等满 200
        assertEquals(listOf(200L, 200L), h.waits, "第一次不等；之后每次距上次执行结束都等满间隔")
        assertEquals(0, h.queue.pendingCount)
    }

    @Test
    fun replaceSwapsUnstartedTargetsAndDedupesByKey() {
        val h = Harness(intervalMs = 0)
        // 第一个目标执行途中换计划：在途的照常结束，未开始的按新计划走
        val first = "old-1" to { h.log += "old-1"; h.queue.replace(listOf("new-1" to { h.log += "new-1" }, "new-1" to { h.log += "dup" }, "new-2" to { h.log += "new-2" })) }
        h.queue.replace(listOf(first, "old-2" to { h.log += "old-2" }))
        assertEquals(listOf("old-1", "new-1", "new-2"), h.log, "old-2 被换掉；同 key 的重复目标只留第一个")
    }

    @Test
    fun pauseHoldsUnstartedTargetsAndResumeContinues() {
        val h = Harness(intervalMs = 0)
        val hold = "a" to { h.log += "a"; h.queue.pause() }
        h.queue.replace(listOf(hold, "b" to { h.log += "b" }, "c" to { h.log += "c" }))
        assertEquals(listOf("a"), h.log, "暂停后在途的做完，未开始的留着")
        assertEquals(2, h.queue.pendingCount)
        h.queue.resume()
        assertEquals(listOf("a", "b", "c"), h.log)
        // 先暂停再给计划：不会执行，恢复后才执行
        h.queue.pause()
        h.queue.replace(listOf("d" to { h.log += "d" }))
        assertEquals(listOf("a", "b", "c"), h.log)
        h.queue.resume()
        assertEquals(listOf("a", "b", "c", "d"), h.log)
    }

    @Test
    fun stopDiscardsPendingAndIgnoresLaterPlans() {
        val h = Harness(intervalMs = 0)
        val hold = "a" to { h.log += "a"; h.queue.stop() }
        h.queue.replace(listOf(hold, "b" to { h.log += "b" }))
        assertEquals(listOf("a"), h.log)
        assertEquals(0, h.queue.pendingCount)
        h.queue.replace(listOf("c" to { h.log += "c" }))
        h.queue.resume()
        assertEquals(listOf("a"), h.log, "停止后新计划与恢复都不再生效")
    }

    @Test
    fun interruptedWaitEndsThisDrainWithoutRunningTheTarget() {
        val h = Harness(intervalMs = 100)
        h.queue.replace(listOf("a" to { h.log += "a" }, "b" to { h.log += "b" }, "c" to { h.log += "c" }))
        // 上面一轮 uninterrupted 已跑完；重来一轮：a 执行后把等待置为被中断
        h.log.clear()
        h.interrupted = false
        h.queue.replace(listOf("x" to { h.log += "x"; h.interrupted = true }, "y" to { h.log += "y" }))
        assertEquals(listOf("x"), h.log, "等待被中断：下一个目标不执行")
        assertEquals(1, h.queue.pendingCount)
        // 恢复中断后再次排空：接着执行剩下的
        h.interrupted = false
        h.queue.resume()
        assertEquals(listOf("x", "y"), h.log)
        assertTrue(h.waits.all { it >= 0 })
    }

    @Test
    fun isIdleTracksDrainAndPending() {
        // background-sync：没有待执行的目标且不在途才算空闲
        val h = Harness(intervalMs = 0)
        val idleSeen = mutableListOf<Boolean>()
        assertTrue(h.queue.isIdle, "还没给计划：空闲")
        // 第一个执行途中最后一个还没出队；第二个执行途中队列已空但它自己在途——两次都不空闲
        h.queue.replace(
            listOf(
                "a" to { idleSeen += h.queue.isIdle },
                "b" to { idleSeen += h.queue.isIdle },
            ),
        )
        assertEquals(listOf(false, false), idleSeen, "在途的那一次没结束前不算空闲，待执行已空也不算")
        assertTrue(h.queue.isIdle, "全部跑完：空闲")
        // 暂停后留着没跑的目标：不空闲；恢复跑完才空闲
        h.queue.pause()
        h.queue.replace(listOf("c" to { h.log += "c" }))
        assertEquals(1, h.queue.pendingCount)
        assertFalse(h.queue.isIdle, "暂停期间留着未执行的目标")
        h.queue.resume()
        assertTrue(h.queue.isIdle)
        assertEquals(listOf("c"), h.log)
    }
}
