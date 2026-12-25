package work.keepwriting.dshanywhere

import android.content.Context
import androidx.work.Worker
import androidx.work.WorkerParameters
import work.keepwriting.core.BackgroundSyncPolicy
import work.keepwriting.core.TunnelStateMachine
import java.util.concurrent.TimeUnit

/**
 * 后台同步的一轮（background-sync）：在应用进程内以无界面模式复用既有连接流水线——拉取团队 state、预取全部会话首页、
 * 补发当前源的排队消息（纯文字、附件、离线语音转写）。调用方是 [SyncWorker]（WorkManager 线程）。
 * 按源隔离；会话失效、403、未配置地址或不可达时停止本轮且不清缓存与队列；不写日志、不新增远端写入、不改远程协议。
 */
object BackgroundSyncRunner {
    /** 一轮同步的最长时限：超过即收尾（还在途的补发行置回未发送），由 WorkManager 按退避重试。 */
    private const val SYNC_TIMEOUT_MS = 60_000L

    fun run(context: Context): BackgroundSyncPolicy.SyncResult {
        val graph = AppGraph.get(context.applicationContext)
        graph.ensureLoaded()
        // 前台活跃（由前台连接负责同步）或地址未配置 / 配置失效：本轮无事可做
        if (BackgroundSyncPolicy.shouldSkip(graph.appForeground, graph.configState == AppGraph.ConfigState.Ready)) {
            return BackgroundSyncPolicy.SyncResult.OK
        }
        // 进程级同步闸：同一时刻只有一个后台同步；已有同步在途时本轮直接让过
        if (!graph.backgroundSyncActive.compareAndSet(false, true)) return BackgroundSyncPolicy.SyncResult.OK
        try {
            // 拿到闸后复查前台：shouldSkip 与拿闸之间用户可能已打开应用，此时由前台连接负责同步——本轮让出，不建连接也不碰队列
            if (graph.appForeground) return BackgroundSyncPolicy.SyncResult.CANCELLED
            val clean = graph.cleanUrl ?: return BackgroundSyncPolicy.SyncResult.OK
            val tunnelResult = prepareTunnel(graph, clean)
            if (tunnelResult != BackgroundSyncPolicy.SyncResult.OK) return tunnelResult
            // 拉隧道可能耗时数秒：建连接前再复查一次前台
            if (graph.appForeground) return BackgroundSyncPolicy.SyncResult.CANCELLED
            val connection = NativeShellConnection(graph, headless = true)
            val result = try {
                connection.runHeadlessSync(SYNC_TIMEOUT_MS) { graph.appForeground }
            } finally {
                // 先停连接（停领新行、停预取与各线程池），再把遗留的发送中行置回未发送并等它落库；
                // 同一写线程块里把其中的纯文字行收口为草稿（chat-draft-persistence：媒体 / 语音行保持未发送可重试）；
                // 限时并容错：极端卡顿时不让这一步把同步闸锁死
                connection.stop()
                runCatching { graph.offlineWriter.submit { graph.sendQueue.failSending(); reclaimFailedTextRows(graph) }.get(5, TimeUnit.SECONDS) }
            }
            return result
        } finally {
            // failSending 落完之后才放开同步闸：前台接管（awaitBackgroundSyncIdle）据此不会与收尾并发
            graph.backgroundSyncActive.set(false)
        }
    }

    /**
     * tailnet 隧道（tunnel-background-policy，遵守 tunnel-single-worker）：非 tailnet 目标不碰隧道；tailnet 目标先看是否根本
     * 没配置（需要密钥，或既无持久状态又无密钥）——是则零触碰 tstunnel.* 直接算本轮无需同步；否则在本线程串行拉起
     * （connectAndAwait 内部在隧道线程上执行并等到结果），未配置 / 需要密钥同样算无需同步，没连上算不可达，连上才继续。
     * 冷进程里 TunnelManager.state 的初值恒为未配置，所以不按它判断，按磁盘上的持久状态与密钥判断。
     */
    private fun prepareTunnel(graph: AppGraph, clean: String): BackgroundSyncPolicy.SyncResult {
        if (!graph.needsTunnel(clean)) return BackgroundSyncPolicy.SyncResult.OK
        val tunnel = graph.tunnel
        val unconfigured = tunnel.state == TunnelStateMachine.State.NEEDS_KEY ||
            (!tunnel.hasPersistedState() && !tunnel.hasAuthKey())
        if (unconfigured) return BackgroundSyncPolicy.SyncResult.OK
        return when (tunnel.connectAndAwait(null)) {
            TunnelStateMachine.State.CONNECTED -> BackgroundSyncPolicy.SyncResult.OK
            TunnelStateMachine.State.NOT_CONFIGURED, TunnelStateMachine.State.NEEDS_KEY -> BackgroundSyncPolicy.SyncResult.OK
            TunnelStateMachine.State.CONNECTING, TunnelStateMachine.State.FAILED -> BackgroundSyncPolicy.SyncResult.UNREACHABLE
        }
    }
}

/**
 * WorkManager 的执行壳：跑一轮后台同步，返回值按 BackgroundSyncPolicy 分类——完成、取消、会话失效、被拒与前台让过都是成功；
 * 只有网络类失败（不可达、超时）在尝试次数未到上限时让 WorkManager 按退避重试。执行中抛出的异常同样按不可达处理。
 */
class SyncWorker(appContext: Context, params: WorkerParameters) : Worker(appContext, params) {
    override fun doWork(): Result {
        val result = try {
            BackgroundSyncRunner.run(applicationContext)
        } catch (_: Exception) {
            BackgroundSyncPolicy.SyncResult.UNREACHABLE
        }
        return when (BackgroundSyncPolicy.workerOutcome(result, runAttemptCount)) {
            BackgroundSyncPolicy.SyncOutcome.SUCCESS -> Result.success()
            BackgroundSyncPolicy.SyncOutcome.RETRY -> Result.retry()
        }
    }
}
