package work.keepwriting.dshanywhere

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import work.keepwriting.core.Connector
import work.keepwriting.core.DeviceIdentity
import work.keepwriting.core.DialProbe
import work.keepwriting.core.DirectConnector
import work.keepwriting.core.HarnessConfig
import work.keepwriting.core.HomeAccess
import work.keepwriting.core.RouteFailureInfo
import work.keepwriting.core.RoutePreference
import work.keepwriting.core.RouteStatus
import work.keepwriting.core.SetupCheck
import work.keepwriting.core.TailnetRouting
import work.keepwriting.core.TlsTrust
import java.io.File

/**
 * 进程内单例装配点：持有配置目录（App 私有存储 filesDir/config）与配置状态。
 * 代理桥与更新状态属于进程而非 Activity：Activity 重建（深色模式、语言等配置变化）
 * 经 [get] 复用同一实例，不再起第二个代理桥（fix-android-update-lifecycle）。
 * 校验、剥离与三态读取都在 core 的 HarnessConfig/HarnessUrl（tech/android-client 的
 * pure-logic-in-core），这里只做框架装配与状态暴露。
 */
class AppGraph private constructor(context: Context) {
    enum class ConfigState { NeedsSetup, InvalidConfig, Ready }

    /** 内嵌 tailnet 隧道（可选；android-tstunnel 交付）。 */
    val tunnel = TunnelManager.get(context)

    /** 原生分流拨号（dsbot-native-shell）：tailnet 目标经内嵌节点 SOCKS5、其余直连。 */
    val nativeDial = NativeDial(tunnel)

    /** 正在前台的界面，确认身份时用（MainActivity 的 onStart / onStop 维护）。 */
    @Volatile
    var activity: androidx.activity.ComponentActivity? = null

    /** 绑定后 dsh 当前走的路线（设置页与连接详情显示）。 */
    var homeRoute by mutableStateOf(RouteStatus(RouteStatus.Phase.IDLE))
        private set

    /** 绑定家里电脑（phone-home-access）。文件放在系统不备份、换机不传输的目录。 */
    val home: HomeAccess = run {
        val dir = File(context.applicationContext.noBackupFilesDir, "home").toPath()
        val identity = DeviceIdentity(dir, KeystoreDeviceKeys(), KeystoreSecretVault(context.applicationContext) { activity })
        val trust = BuildConfig.HOME_ROOTS_PEM.takeIf { it.isNotEmpty() }?.let { TlsTrust(TlsTrust.parseRoots(it), identity::keyManager) }
        HomeAccess(
            dir, identity, trust,
            dialDirect = { h, p, t -> TailnetRouting.directConnect(h, p, t) },
            dialTailnet = { h, p, t -> nativeDial.dial(h, p, t) },
            onRoute = { homeRoute = it },
            tailnetReady = tunnel::awaitReady,
            // 通知来自测速线程；到主线程再读一次，先后到达的通知就不会互相盖掉
            onSpeedTest = { android.os.Handler(android.os.Looper.getMainLooper()).post { refreshHomeSpeedTest() } },
            onRouteFailure = { _, _, info -> recordRouteFailure(info) },
        )
    }

    /** 连接路线测速的状态（可观察，route-speed-test）；以 [home] 为准，只在主线程更新。 */
    var homeSpeedTest by mutableStateOf(home.speedTestState())
        private set

    /** 这台手机是否有家里签发的设备证书（可观察）；没有时不能测速。由 [homeChanged] 更新。 */
    var homeRegistered by mutableStateOf(home.registered)
        private set

    /** 用户选的路线偏好（可观察）；以 [home] 为准，由 [setHomeRoutePreference] 与 [homeChanged] 更新。 */
    var homeRoutePreference by mutableStateOf(home.routePreference())
        private set

    /** 手头的发现内容（可观察），供设置页显示来源与时间。 */
    var homeDiscovery by mutableStateOf(home.discovery())
        private set

    /** 是否已绑定家里电脑（可观察）；以 [home] 为准，由 [homeChanged] 更新。 */
    var homeBound by mutableStateOf(home.bound)
        private set

    /** App 唯一的连接入口（native-network-path）：发往家里主机名的走家里的路线，其余分流拨号。 */
    val connector: Connector = home.connector(DirectConnector({ h, p -> nativeDial.dial(h, p) }))

    /** 绑定流程：属于进程，界面重建后继续。 */
    val homeBinding = HomeBindingFlow(this)

    /** 原生会话（dsbot-api-client）：建会话/cookie 持久化/WebView 迁移与 gate 判定。 */
    val nativeSession = NativeSession(context.applicationContext, connector, home)

    /** 自更新（android-self-update）。 */
    val updates = UpdateManager(context, connector, home)

    /** 诊断上报（diagnostics-reporting）：未配置端点时零行为。 */
    val diagnostics = DiagnosticsManager.get(context).also {
        it.attachConnector(connector)
        // 检查更新失败也进错误态上报（自托管源/GitHub 查询失败可观测）
        updates.attachFailureReporter(it::recordUpdateFailure)
    }

    var configState by mutableStateOf(ConfigState.NeedsSetup)
        private set
    var cleanUrl by mutableStateOf<String?>(null)
        private set

    // 保存成功后待主页面加载一次的原始地址（含 token）：只留存内存，不落盘、不显示；
    // android-main-webview 到来后由主页面消费。
    private var pendingRawUrl: String? = null

    private val appContext: Context = context.applicationContext

    /** 系统连接管理器（android-network-reconnect 注册/反注册默认网络回调）。 */
    val connectivityManager: android.net.ConnectivityManager?
        get() = appContext.getSystemService(android.net.ConnectivityManager::class.java)

    /** 上次打开的聊天（dsbot-chat-cache 启动预取用，只存 id 与类型，不存聊天内容）：独立偏好文件。 */
    val chatPrefs: android.content.SharedPreferences by lazy { appContext.getSharedPreferences("chat", Context.MODE_PRIVATE) }

    /** 应用缓存目录（dsbot-reader-files 的交付文件下载落在 cache/downloads/）。 */
    val cacheDir: File get() = appContext.cacheDir

    /** 本机已读状态（dsbot-read-state）：私有文件 read-state.json，进程内单例。 */
    val readStore: ReadStore by lazy { ReadStore(appContext.filesDir) }

    /** 离线缓存（offline-viewing）：读应答与团队列表落在应用私有目录的 SQLite 库里；进程内单例，首次使用才打开。 */
    val offlineStore by lazy { OfflineStore(appContext) }
    val offlineCache by lazy { work.keepwriting.core.OfflineCache(offlineStore) }

    /** 离线缓存的写线程：写库与淘汰在这里排队，不拖慢读取线程。连接会随 Activity 重建而替换，写线程属于进程，不关闭。 */
    val offlineWriter: java.util.concurrent.ExecutorService by lazy {
        java.util.concurrent.Executors.newSingleThreadExecutor { r -> Thread(r, "offline-cache-writer").apply { isDaemon = true } }
    }

    /**
     * 离线发送队列（chat-offline-send-queue）：离线查看时发出的文字消息落在独立的库 send-queue.db 里，联网后自动补发。
     * 进程内单例；全部方法只在上面的写线程上调用，其它线程只读它的只读属性（snapshot 等）。
     */
    val sendQueueStore by lazy { SendQueueStore(appContext) }
    val sendQueue by lazy { work.keepwriting.core.SendQueue(sendQueueStore) }

    /** 离线附件/录音的暂存文件（offline-media-outbox）：应用私有目录 filesDir/offline-outbox/<源哈希>/，与队列库、缓存库都分开。 */
    val offlineMediaStore by lazy { OfflineMediaStore(appContext.filesDir) }

    /**
     * 在役连接注册的「离线缓存已清除」回调（offline-cache-manage）：清内存页缓存与重连编排归连接，
     * [clearOfflineCache] 在写线程清完三张表后调用（写线程上执行，连接自行切回状态 executor）。
     * 设置页不持有连接（叠在外壳上），经此槽位找到当前连接。
     */
    @Volatile
    var offlineCacheCleared: (() -> Unit)? = null

    /**
     * 在役连接注册的「立即重连」（manual-route-choice）：重新选路并真正重建连接。
     * 设置页不持有连接（叠在外壳上），经此槽位找到当前连接；主线程调用。
     */
    @Volatile
    var homeReconnect: (() -> Unit)? = null

    /** 离线缓存占用（字节，offline-cache-manage）：库文件（含 -wal / -shm）的大小合计；写线程读取后回调。 */
    fun offlineCacheUsageBytes(onRead: (Long) -> Unit) {
        offlineWriter.execute { onRead(offlineCache.usageBytes()) }
    }

    /**
     * 清除离线缓存（设置页「清除缓存」确认后调用，offline-cache-manage）：写线程清空读应答、团队列表
     * 与消息索引三张表并 VACUUM，完成后通知在役连接收尾（清内存页缓存；离线查看中清掉团队内容并重试
     * 一次连接）。发送队列、地址、偏好与诊断都在别的存储，不受影响。
     */
    fun clearOfflineCache() {
        val cleared = offlineCacheCleared
        offlineWriter.execute {
            offlineCache.clearAll()
            // 阅读位置指向的缓存页随离线缓存一起没了：一并清掉（reading-position-persistence）
            runCatching { readingAnchors.clearAll() }
            runCatching { cleared?.invoke() }
        }
    }

    /** 阅读位置的持久化（reading-position-persistence）：私有文件 read-anchors.json，自带写线程，随清除离线缓存一起清。 */
    val readingAnchors: ReadingAnchorStore by lazy { ReadingAnchorStore(appContext.filesDir) }

    /** 离线附件/语音队列被清除后通知在役连接刷新队列视图（写线程回调；NativeShell 启动时设置）。 */
    @Volatile
    var offlineMediaQueueCleared: (() -> Unit)? = null

    /** 离线附件/语音队列的媒体字节占用（设置页显示用）：与入队上限同口径——排队、发送中与未发送行的媒体字节合计；写线程回调。 */
    fun offlineMediaQueueUsageBytes(onRead: (Long) -> Unit) {
        offlineWriter.execute { onRead(sendQueue.usedMediaBytes()) }
    }

    /**
     * 清除离线附件与语音队列（设置页「清除附件与语音队列」确认后调用，offline-media-outbox）：写线程移除本源所有
     * 带媒体或待转写、且不在发送中的队列行（排队中与未发送的），删掉它们的暂存文件；再以清理后剩余行（在途发送中的
     * 媒体行）仍引用的文件名为参照做一次孤儿清理——被在途行引用的文件保留，只清未被引用的。不动文字队列、离线缓存库、
     * 地址与偏好；完成后通知在役连接刷新队列视图。
     */
    fun clearOfflineMediaQueue() {
        val cleared = offlineMediaQueueCleared
        offlineWriter.execute {
            val origin = sendQueue.origin
            val removed = sendQueue.clearMediaRows()
            if (origin != null) {
                for (row in removed) for (m in row.media) offlineMediaStore.delete(origin, m.fileName)
                val remainingReferenced = sendQueue.snapshot.flatMap { it.media }.map { it.fileName }.toSet()
                offlineMediaStore.sweep(origin, remainingReferenced)
            }
            runCatching { cleared?.invoke() }
        }
    }

    // ---- 后台同步（background-sync）----

    /** 应用是否在前台（MainActivity 的 onCreate / onStart 置真、onStop 置假）：为真时后台同步跳过，在途的让出。 */
    @Volatile
    var appForeground = false

    /** 进程级同步闸：同一时刻只有一个后台同步；前台连接的 start / onForeground 等它归零后再接管。 */
    val backgroundSyncActive = java.util.concurrent.atomic.AtomicBoolean(false)

    /**
     * 预先登记一次带联网约束的即时同步（退后台、离线入队、发送遇网络失败时调用）：之后连不上、进程又被杀，
     * 联网恢复仍能由系统唤醒。已有未执行的即时任务则沿用，不堆积。
     */
    fun enqueueBackgroundSyncNow() {
        SyncScheduler.enqueueImmediate(appContext)
    }

    /** 手机本机外观与语言（dsbot-phone-prefs）。 */
    val phone: PhonePrefsStore by lazy { PhonePrefsStore(appContext).also { PhonePrefsStore.current = it } }

    /** 「应用内提醒」开关（dsbot-notices-banner）：独立偏好文件，键 bannerEnabled，默认开。 */
    val noticePrefs: android.content.SharedPreferences by lazy { appContext.getSharedPreferences("notices", Context.MODE_PRIVATE) }
    private val harnessConfig = HarnessConfig(File(context.filesDir, "config").toPath())

    fun load() {
        phone // 尽早初始化：界面语言在首个文案（含启动时的更新检查失败提示）之前就绪
        readStore // 已读文件在 onCreate 时读入，而不是首次组合团队页时
        // 24 小时前的下载目录在后台线程清理（dsbot-reader-files）
        Thread({ ChatMedia.cleanup(appContext.cacheDir) }, "downloads-cleanup").apply { isDaemon = true }.start()
        diagnostics.setHome(home.diagnosticsUrl)
        diagnostics.start(diagnosticsBuildInfo(appContext))
        nativeSession.load()
        if (home.bound) {
            // 绑定后地址来自家里的发现内容；原来保存的地址留着，解除绑定后恢复
            cleanUrl = home.dshUrl
            configState = ConfigState.Ready
            return
        }
        when (val load = harnessConfig.load()) {
            HarnessConfig.Load.Missing -> {
                cleanUrl = null
                configState = ConfigState.NeedsSetup
            }
            HarnessConfig.Load.Invalid -> {
                cleanUrl = null
                configState = ConfigState.InvalidConfig
            }
            is HarnessConfig.Load.Ok -> {
                cleanUrl = load.url
                configState = ConfigState.Ready
            }
        }
    }

    /** 绑定或解除绑定之后（主线程）：更新各处使用的地址，并让外壳按新的方式重新连接。 */
    fun homeChanged() {
        homeBound = home.bound
        homeRegistered = home.registered
        refreshHomeSpeedTest()
        homeRoute = home.route()
        homeRoutePreference = home.routePreference()
        homeDiscovery = home.discovery()
        requestReload()
    }

    /** 保存路线偏好（主线程），对下一次连接生效，不断开当前连接。没有存下时返回 false，原来的偏好照旧。 */
    fun setHomeRoutePreference(preference: RoutePreference): Boolean {
        val saved = runCatching { home.setRoutePreference(preference) }.isSuccess
        homeRoutePreference = home.routePreference()
        return saved
    }

    /** 开始测速（主线程），在后台进行；不能开始时什么都不变。 */
    fun startHomeSpeedTest() {
        home.startSpeedTest()
        refreshHomeSpeedTest()
    }

    /** 取消测速（主线程）。 */
    fun cancelHomeSpeedTest() {
        home.cancelSpeedTest()
        refreshHomeSpeedTest()
    }

    private fun refreshHomeSpeedTest() { homeSpeedTest = home.speedTestState() }

    /** 在发起连接的线程上：只读本机状态并交给诊断的工作线程，不做文件或网络操作。 */
    private fun recordRouteFailure(info: RouteFailureInfo) =
        diagnostics.recordRouteFailure(info, routeFailureFacts(connectivityManager, tunnel.state.name))

    /** 正在解除绑定（要联网告知家里，最长十几秒）。 */
    var homeUnbinding by mutableStateOf(false)
        private set

    /** 解除绑定：属于进程，离开设置页也会做完。 */
    fun unbindHome() {
        if (homeUnbinding) return
        homeUnbinding = true
        Thread({
            runCatching { home.unbind() }
            android.os.Handler(android.os.Looper.getMainLooper()).post {
                homeUnbinding = false
                homeChanged()
            }
        }, "home-unbind").start()
    }

    /** 发现内容可能改了 dsh 与诊断地址：连接前检查之后调用。 */
    fun refreshHomeAddresses() {
        if (!home.bound) return
        if (cleanUrl != home.dshUrl) cleanUrl = home.dshUrl
        diagnostics.setHome(home.diagnosticsUrl)
        homeDiscovery = home.discovery()
    }

    /** 绑定前保存的旧地址（不含 token），解除绑定后恢复使用；没有则为 null。 */
    fun savedOldUrl(): String? = (harnessConfig.load() as? HarnessConfig.Load.Ok)?.url

    /** 目标要等手机上的 Tailscale 隧道连上才能访问：绑定了家里电脑时不需要，它只是其中一条路线。 */
    fun needsTunnel(url: String): Boolean = !home.handles(url) && SetupCheck.isTailnetUrl(url)

    /** 加载是否已执行过（[ensureLoaded] 的标记；[requestReload] 重读配置不受它约束）。 */
    private var loaded = false

    /**
     * 只加载一次（background-sync）：Activity 的 onCreate 与后台同步的 Worker 都可能先到，后到的直接返回。
     * 加载全程持锁：两处同时到达时后到的等先到的加载完，不会双跑。
     */
    @Synchronized
    fun ensureLoaded() {
        if (loaded) return
        load()
        loaded = true
    }

    /** 校验并保存：成功返回干净地址并把原始地址交给主页面加载一次；校验失败抛
     *  HarnessUrl.ValidationError 由界面显示原因，写入失败抛 IOException 由界面显示
     *  固定错误（均不含 token）。 */
    fun save(rawUrl: String): String {
        val clean = harnessConfig.save(rawUrl)
        cleanUrl = clean
        configState = ConfigState.Ready
        // 原始地址同样去首尾空白：输入法可能带入尾部空格，带进 java.net.URI 会直接
        // 抛 URISyntaxException（旧 WebView 路径能容忍、原生建会话不能）。
        pendingRawUrl = rawUrl.trim()
        return clean
    }

    /** 保存前验证（android-setup-verify；阻塞，只可在后台线程调用）：隧道经
     *  connectAndAwait，探测经与主页面相同的分流拨号（tailnet 目标经内嵌节点）。 */
    fun verifySetup(rawUrl: String, keyInput: String, onStage: (SetupCheck.Stage) -> Unit): SetupCheck.Result =
        SetupCheck.verify(
            rawUrl, keyInput, tunnel.state,
            connectTunnel = { key -> tunnel.connectAndAwait(key) },
            probe = { clean -> DialProbe.probe(clean, connector) },
            onStage = onStage,
        )

    /** 主页面取走待加载的原始地址（一次性）。 */
    fun consumePendingRawUrl(): String? {
        val raw = pendingRawUrl
        pendingRawUrl = null
        return raw
    }

    /** 连接周期计数：设置页保存后递增，驱动原生外壳重新走连接流程（NativeShell 观察）。 */
    var reloadTick by mutableStateOf(0)
        private set

    /**
     * 当前连接的团队偏好（dsbot-prefs-theme）：连接层每次应用 state 时写入，MainActivity 据此生成配色、聊天页据此选布局；
     * 不在本机持久保存。启动后首个 state 之前与保存设置重新连接时为 null（用默认配色），不沿用上一个地址的团队偏好。
     */
    var teamPrefs by mutableStateOf<work.keepwriting.core.TeamPrefs.Prefs?>(null)

    /**
     * 当前连接的用户自定义主题（dsbot043-appearance，prefs.themes 的 my-* 项）：
     * 连接层应用 state 时随 teamPrefs 一并写入，配色与主题列表使用；生命周期与 teamPrefs 相同。
     */
    var userThemes by mutableStateOf<Map<String, work.keepwriting.core.TeamPrefs.UserTheme>>(emptyMap())

    /** 重读配置并请求原生外壳重新连接；配置失效时调用方应回到首次设置页。 */
    fun requestReload() {
        teamPrefs = null
        userThemes = emptyMap()
        load()
        reloadTick++
    }

    companion object {
        /** 诊断报告的版本与设备信息（进程启动时读一次 PackageManager）。 */
        private fun diagnosticsBuildInfo(context: Context): DiagnosticsManager.BuildInfo = try {
            val info = context.packageManager.getPackageInfo(context.packageName, 0)
            DiagnosticsManager.BuildInfo(
                versionName = info.versionName ?: "?",
                versionCode = (info.longVersionCode),
                device = android.os.Build.MODEL ?: "?",
                osVersion = "Android ${android.os.Build.VERSION.RELEASE} (API ${android.os.Build.VERSION.SDK_INT})",
            )
        } catch (_: Exception) {
            DiagnosticsManager.BuildInfo("?", 0L, "?", "?")
        }

        @Volatile
        private var instance: AppGraph? = null

        fun get(context: Context): AppGraph =
            instance ?: synchronized(this) {
                instance ?: AppGraph(context.applicationContext).also { instance = it }
            }
    }
}
