package work.keepwriting.core

/**
 * 串行预取队列的调度（all-chat-offline-cache-and-prefetch）：并发 1、相邻两次执行之间不小于 [intervalMs]，
 * 可暂停 / 恢复 / 停止；计划可整体替换（state 更新后重排）——在途的那一次照常跑完，未开始的按新计划走。
 * 纯逻辑：等待与执行经注入的 [sleeper] 与 [dispatcher] 完成，JUnit 用假时钟驱动，不真实等待；线程、网络与
 * 失败重试都在外壳。单个目标抛异常不影响后面的目标。
 */
class SerialPrefetchQueue(
    private val intervalMs: Long = DEFAULT_INTERVAL_MS,
    private val clock: () -> Long = System::currentTimeMillis,
    /** 睡 [ms] 毫秒；返回 false 表示被中断，本轮排空到此为止（之后仍可被再次排空）。 */
    private val sleeper: (ms: Long) -> Boolean,
    /** 把排空循环投到一个空闲就会执行它的线程（关闭后静默丢弃由调用方保证）。 */
    private val dispatcher: (run: () -> Unit) -> Unit,
) {
    init {
        require(intervalMs >= 0) { "intervalMs must not be negative" }
    }

    private class Slot(val run: () -> Unit)

    private val lock = Any()
    private val pending = ArrayDeque<Slot>()
    private var paused = false
    private var stopped = false
    private var draining = false
    /** 排空进行途中又收到恢复 / 新计划：本轮结束时需要再排一次（否则那次请求会被 draining 挡掉而停摆）。 */
    private var rerunRequested = false
    /** 上一次执行结束的时刻；null 表示还没执行过（第一次不等间隔）。只在排空线程上读写。 */
    private var lastFinishedAt: Long? = null

    /** 用新计划整体替换未开始的目标（同 [key] 只保留第一个）；不改变暂停状态。 */
    fun replace(plan: List<Pair<String, () -> Unit>>) {
        synchronized(lock) {
            if (stopped) return
            pending.clear()
            val seen = HashSet<String>()
            for ((key, run) in plan) {
                if (seen.add(key)) pending.addLast(Slot(run))
            }
        }
        drain()
    }

    /** 暂停：在途的那一次照常结束，未开始的留着等 [resume]。 */
    fun pause() {
        synchronized(lock) { paused = true }
    }

    fun resume() {
        synchronized(lock) { paused = false }
        drain()
    }

    /** 停止：丢弃未开始的目标，之后 [replace] 与 [resume] 都不再生效。 */
    fun stop() {
        synchronized(lock) {
            stopped = true
            pending.clear()
        }
    }

    /** 未开始的目标数。 */
    val pendingCount: Int
        get() = synchronized(lock) { pending.size }

    /** 没有待执行的目标，也没有在途的那一次（后台同步据此判断预取已静止）。 */
    val isIdle: Boolean
        get() = synchronized(lock) { pending.isEmpty() && !draining }

    private fun drain() {
        synchronized(lock) {
            if (stopped || paused || pending.isEmpty()) return
            if (draining) {
                rerunRequested = true
                return
            }
            draining = true
        }
        dispatcher { runLoop() }
    }

    /** 在预取线程上串行执行，直到没有可执行的目标或被暂停。 */
    private fun runLoop() {
        try {
            while (true) {
                val hasNext = synchronized(lock) { !stopped && !paused && pending.isNotEmpty() }
                if (!hasNext) return
                // 先等间隔、再出队：等待被中断时目标仍留在队列里，下次排空接着执行
                val last = lastFinishedAt
                if (last != null) {
                    val wait = (last + intervalMs - clock()).coerceAtLeast(0L)
                    if (wait > 0 && !sleeper(wait)) return
                }
                val slot = synchronized(lock) {
                    if (stopped || paused || pending.isEmpty()) null else pending.removeFirst()
                } ?: return
                try {
                    slot.run()
                } catch (_: Exception) {
                    // 单个目标失败（网络错误等）由它自己的重试策略处理，这里不让它打断队列
                }
                lastFinishedAt = clock()
            }
        } finally {
            // 只有排空途中收到过恢复 / 新计划才接着排（等待被中断而退出时不自动重试，等下一次 resume / replace）
            val again = synchronized(lock) {
                draining = false
                rerunRequested && !stopped && !paused && pending.isNotEmpty()
            }
            if (again) drain()
        }
    }

    companion object {
        /** 相邻两次预取的默认最小间隔。 */
        const val DEFAULT_INTERVAL_MS = 200L
    }
}
