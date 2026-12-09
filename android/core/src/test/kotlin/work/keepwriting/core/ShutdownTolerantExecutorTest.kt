package work.keepwriting.core

import org.junit.jupiter.api.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * 停止后容忍迟到投递的回归（fix-shell-stop-rejected-execution）：Activity 重建时旧连接 stop()
 * 依次关闭各线程池，在途的读线程、收尾中的状态任务仍会把结果投回来；线程池默认的 AbortPolicy
 * 在投递线程上抛 RejectedExecutionException，池线程上无人捕获即杀掉进程。
 */
class ShutdownTolerantExecutorTest {
    @Test
    fun barePoolRejectsSubmissionsAfterShutdown() {
        // 对照：不包装时关闭后的投递在调用线程上抛异常。
        val pool = Executors.newSingleThreadExecutor()
        pool.shutdownNow()
        assertFailsWith<RejectedExecutionException> { pool.execute {} }
    }

    @Test
    fun wrappedPoolDropsLateSubmissionsWithoutThrowing() {
        val pool = Executors.newSingleThreadExecutor()
        val tolerant = ShutdownTolerantExecutor(pool)
        val ran = AtomicInteger()
        pool.shutdownNow()
        // 关闭后的迟到投递：不抛，也不执行（用计数断言，不靠池线程上抛异常——那不会让用例失败）。
        tolerant.execute { ran.incrementAndGet() }
        tolerant.execute { ran.incrementAndGet() }
        assertTrue(tolerant.awaitTermination(2, TimeUnit.SECONDS))
        assertEquals(0, ran.get(), "迟到的任务不应执行")
    }

    @Test
    fun wrappedPoolBehavesAsThePoolWhileAlive() {
        val ran = AtomicInteger()
        val pool = Executors.newSingleThreadExecutor()
        val tolerant = ShutdownTolerantExecutor(pool)
        val latch = CountDownLatch(1)
        tolerant.execute {
            ran.incrementAndGet()
            latch.countDown()
        }
        assertTrue(latch.await(2, TimeUnit.SECONDS))
        assertEquals(1, ran.get())
        assertFalse(tolerant.isShutdown)
        // 生命周期方法原样落到被包装的池上。
        tolerant.shutdown()
        assertTrue(pool.isShutdown)
        assertTrue(tolerant.awaitTermination(2, TimeUnit.SECONDS))
        assertTrue(tolerant.isTerminated)
    }

    @Test
    fun concurrentSubmissionsDuringShutdownNeverEscape() {
        // 关闭与投递并发：任何一次投递都不许把 RejectedExecutionException 抛到调用线程。
        repeat(20) {
            val pool = Executors.newSingleThreadExecutor()
            val tolerant = ShutdownTolerantExecutor(pool)
            val escaped = AtomicReference<Throwable?>()
            val start = CountDownLatch(1)
            val submitters = (1..4).map {
                Thread {
                    start.await()
                    repeat(500) { tolerant.execute {} }
                }.apply {
                    isDaemon = true
                    setUncaughtExceptionHandler { _, e -> escaped.set(e) }
                    start()
                }
            }
            start.countDown()
            pool.shutdownNow()
            submitters.forEach { it.join(5000) }
            submitters.forEach { assertFalse(it.isAlive, "投递线程应正常结束") }
            assertNull(escaped.get(), "关闭期间的投递不应抛出异常")
        }
    }

    @Test
    fun defaultSchedulerStillRejectsAfterShutdown() {
        // 对照：ScheduledThreadPoolExecutor 默认同样是 AbortPolicy。
        val scheduler = ScheduledThreadPoolExecutor(1)
        scheduler.shutdownNow()
        assertFailsWith<RejectedExecutionException> {
            scheduler.scheduleWithFixedDelay({}, 1, 1, TimeUnit.MILLISECONDS)
        }
    }

    @Test
    fun schedulerWithDiscardPolicyToleratesLateScheduling() {
        val scheduler = ScheduledThreadPoolExecutor(1).apply { rejectedExecutionHandler = DROP_REJECTED_TASKS }
        scheduler.shutdownNow()
        // 关闭后的迟到调度：不抛；返回的 Future 已取消，而不是永远挂着。
        val once = scheduler.schedule({}, 1, TimeUnit.MILLISECONDS)
        val periodic = scheduler.scheduleWithFixedDelay({}, 1, 1, TimeUnit.MILLISECONDS)
        assertTrue(once.isCancelled)
        assertTrue(periodic.isCancelled)
        // execute 与 schedule 走同一个拒绝策略。
        scheduler.execute {}
    }
}
