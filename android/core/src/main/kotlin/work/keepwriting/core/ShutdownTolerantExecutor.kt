package work.keepwriting.core

import java.util.concurrent.AbstractExecutorService
import java.util.concurrent.ExecutorService
import java.util.concurrent.Future
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.RejectedExecutionHandler
import java.util.concurrent.TimeUnit

/**
 * 停止后容忍迟到投递的执行器（fix-shell-stop-rejected-execution）。
 *
 * 多线程共用的连接对象在 stop() 里依次关闭各线程池时，别的线程（IO 读线程、正在收尾的状态
 * 任务）可能正好把结果投回来。线程池默认的 AbortPolicy 会在投递线程上抛 RejectedExecutionException，
 * 池线程上的未捕获异常直接杀掉进程。包装后池已关闭时的投递静默丢弃——连接已停止，迟到的任务
 * 本来也不该再执行；存活期的行为原样落到被包装的池上。
 */
class ShutdownTolerantExecutor(private val pool: ExecutorService) : AbstractExecutorService() {
    override fun execute(command: Runnable) {
        try {
            pool.execute(command)
        } catch (_: RejectedExecutionException) {
            // 池已关闭：迟到的投递丢弃；任务本身是 Future 时一并取消，提交方不会永远等下去
            (command as? Future<*>)?.cancel(false)
        }
    }

    override fun shutdown() = pool.shutdown()

    override fun shutdownNow(): MutableList<Runnable> = pool.shutdownNow()

    override fun isShutdown(): Boolean = pool.isShutdown

    override fun isTerminated(): Boolean = pool.isTerminated

    override fun awaitTermination(timeout: Long, unit: TimeUnit): Boolean = pool.awaitTermination(timeout, unit)
}

/**
 * 直接暴露拒绝策略的线程池（ScheduledThreadPoolExecutor 等）用的丢弃型拒绝策略：
 * 关闭后到达的任务静默丢弃，任务本身是 Future 时一并取消，调用方拿到的 Future 不会永远挂着。
 * schedule 与 scheduleWithFixedDelay 的返回值是 ScheduledFuture，没法用 [ShutdownTolerantExecutor]
 * 包装，只能在池的拒绝策略上做。
 */
val DROP_REJECTED_TASKS = RejectedExecutionHandler { task, _ ->
    (task as? Future<*>)?.cancel(false)
}
