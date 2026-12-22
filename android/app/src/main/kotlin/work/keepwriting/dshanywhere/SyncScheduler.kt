package work.keepwriting.dshanywhere

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Network
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * 后台同步的调度（background-sync）：WorkManager 的唯一周期任务（约 15 分钟、联网约束、指数退避）与唯一即时任务
 * （联网可用、开机、退后台与离线入队时预先登记；进程被杀后联网恢复仍由系统唤醒）。任务名唯一且沿用 KEEP：
 * 重复登记不重置计时、不堆积。不加常驻前台服务、不申请电池优化白名单、默认不发系统通知。
 */
object SyncScheduler {
    const val PERIODIC_NAME = "dsh-background-sync-periodic"
    const val IMMEDIATE_NAME = "dsh-background-sync-now"
    const val PERIOD_MINUTES = 15L

    /** 失败后的首次退避（WorkManager 按指数增长）。 */
    private const val BACKOFF_SECONDS = 30L

    private val network = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
    private val callbackRegistered = AtomicBoolean(false)

    /** 保证周期任务已登记（App 启动与开机后各调一次；已登记则保持原计时，不因冷启动重置）。 */
    fun ensureScheduled(context: Context) {
        val request = PeriodicWorkRequestBuilder<SyncWorker>(PERIOD_MINUTES, TimeUnit.MINUTES)
            .setConstraints(network)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, BACKOFF_SECONDS, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(PERIODIC_NAME, ExistingPeriodicWorkPolicy.KEEP, request)
    }

    /** 登记一次即时同步（联网约束；已有未执行的即时任务则沿用，不堆积）。 */
    fun enqueueImmediate(context: Context) {
        val request = OneTimeWorkRequestBuilder<SyncWorker>()
            .setConstraints(network)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, BACKOFF_SECONDS, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(IMMEDIATE_NAME, ExistingWorkPolicy.KEEP, request)
    }

    /** 进程内只注册一次默认网络回调：网络可用时登记一次即时同步（仅进程存活期间有效；拿不到管理器或注册失败都不崩）。 */
    fun ensureNetworkCallback(context: Context) {
        if (!callbackRegistered.compareAndSet(false, true)) return
        runCatching {
            val cm = context.getSystemService(android.net.ConnectivityManager::class.java)
            if (cm == null) {
                // 拿不到管理器：复位标志，下次再试
                callbackRegistered.set(false)
                return
            }
            cm.registerDefaultNetworkCallback(object : android.net.ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    runCatching { enqueueImmediate(context.applicationContext) }
                }
            })
        }.onFailure { callbackRegistered.set(false) }
    }
}

/**
 * 开机与应用更新完成后（background-sync）：重新保证周期任务已登记并触发一次即时同步。只认 ACTION_BOOT_COMPLETED 与
 * ACTION_MY_PACKAGE_REPLACED；不启动界面、不读应用私有目录（此时设备未必已解锁），不随设备直接启动阶段运行。
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED -> {
                val app = context.applicationContext
                SyncScheduler.ensureScheduled(app)
                SyncScheduler.enqueueImmediate(app)
            }
        }
    }
}
