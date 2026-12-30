package work.keepwriting.dshanywhere

import android.content.Context
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import work.keepwriting.core.AnrDetection
import work.keepwriting.core.Connector
import work.keepwriting.core.DiagBatching
import work.keepwriting.core.DiagDelivery
import work.keepwriting.core.DiagEndpoint
import work.keepwriting.core.DiagEndpointConfig
import work.keepwriting.core.DiagErrorDedup
import work.keepwriting.core.DiagJson
import work.keepwriting.core.DiagKinds
import work.keepwriting.core.DiagLimits
import work.keepwriting.core.DiagQueue
import work.keepwriting.core.DiagReport
import work.keepwriting.core.DiagText
import work.keepwriting.core.HttpSocket
import work.keepwriting.core.ProbeFailure
import work.keepwriting.core.RouteFailureDiagnostics
import work.keepwriting.core.RouteFailureFacts
import work.keepwriting.core.RouteFailureInfo
import work.keepwriting.core.TunnelStateMachine
import work.keepwriting.core.diagTimestamp
import java.io.File
import java.util.UUID

/**
 * 诊断上报装配（diagnostics-reporting 规格）：崩溃类捕获（未捕获异常链回系统默认处理、
 * ANR 看门狗）与错误态捕获（加载失败按原因分类、隧道失败按原因分类，同会话同类一次），
 * 报告经 core 的构造/脱敏/有界队列组包后，经 App 唯一的连接入口发送到用户配置的端点，或绑定的
 * 家里电脑；失败静默入队、下次启动或下次错误触发点重试；任何路径不得阻塞界面或触发隧道启动。
 * 未配置端点时零行为：不产生、不保存、不发送任何报告。
 */
class DiagnosticsManager private constructor(private val appContext: Context) {
    /** 用户填写的规范化端点；null 为未配置（设置卡片显示用）。 */
    var configured by mutableStateOf<String?>(null)
        private set

    /** 绑定家里电脑后由发现服务给出的上报地址（phone-home-access），优先于 [configured]。 */
    @Volatile
    private var homeUrl: String? = null

    /** 当前生效的上报地址；null 时零行为。 */
    private val endpoint: String? get() = homeUrl ?: configured

    private val endpointConfig = DiagEndpointConfig(File(appContext.filesDir, "config").toPath())
    private val queue = DiagQueue(File(appContext.filesDir, "diagnostics-queue").toPath())
    private val dedup = DiagErrorDedup()
    private val routeFailureDiagnostics = RouteFailureDiagnostics(enabled = { endpoint != null })
    private val worker = HandlerThread("dsh-diag").apply { start() }
    private val handler = Handler(worker.looper)
    @Volatile
    private var sendInFlight = false
    @Volatile
    private var captureInstalled = false
    @Volatile
    private var anrReported = false

    /** 主线程最近一次心跳时间（看门狗线程与主线程共享）。 */
    @Volatile
    private var mainTickMs = 0L

    /** 版本与设备信息（进程启动时注入一次；core 保持纯 JVM 不依赖 android.*）。 */
    data class BuildInfo(val versionName: String, val versionCode: Long, val device: String, val osVersion: String)

    @Volatile
    private var buildInfo = BuildInfo("?", 0L, "?", "?")

    /** 启动时装载：读端点配置、注入构建信息；已配置时安装捕获器并补报待发队列。 */
    fun start(info: BuildInfo) {
        buildInfo = info
        when (val load = endpointConfig.load()) {
            is DiagEndpointConfig.Load.Ok -> {
                configured = load.endpoint
            }
            DiagEndpointConfig.Load.Missing -> {}
            DiagEndpointConfig.Load.Invalid -> {} // 配置损坏视同未配置：零行为，用户可重新保存
        }
        if (endpoint != null) {
            installCapture()
            triggerSend()
        }
    }

    /** 绑定、解除绑定或家里地址变化时调用；[url] 为 null 表示没有绑定。解除后又没有手工地址时，回到未配置。 */
    fun setHome(url: String?) {
        if (url == homeUrl) return
        homeUrl = url
        routeFailureDiagnostics.reset()
        if (endpoint == null) {
            handler.post { if (endpoint == null) queue.clear() }
        } else if (buildInfo.versionName != "?") {
            installCapture()
            triggerSend()
        }
    }

    /** 校验并保存端点（设置卡片）；返回规范化端点，非法返回 null 且不修改配置。 */
    fun saveEndpoint(raw: String): String? {
        val normalized = try {
            endpointConfig.save(raw)
        } catch (_: IllegalArgumentException) {
            return null
        }
        configured = normalized
        installCapture()
        triggerSend()
        return normalized
    }

    /** 清除手工端点；没有绑定家里电脑时连同待发队列一起清除，回到未配置（此后不再有任何上报行为）。 */
    fun clearEndpoint() {
        endpointConfig.clear()
        configured = null
        routeFailureDiagnostics.reset()
        if (endpoint == null) queue.clear()
    }

    /** 主页面显示本地错误页时的错误态报告（同会话同原因一次）。 */
    fun recordLoadError(cleanUrl: String, reason: ProbeFailure.Reason) {
        if (endpoint == null) return
        if (dedup.seen("load:${reason.name}")) return
        // 去重在调用方（内存级，无 I/O）；落盘与发送移到 worker 线程，不在主线程做文件 I/O。
        val threadName = Thread.currentThread().name
        val message = "harness 加载失败（${reasonText(reason)}）：${work.keepwriting.core.HarnessUrl.redact(cleanUrl)}"
        handler.post { enqueue(DiagKinds.ERROR, message, stackTrace = "", threadName = threadName) }
    }

    /** 隧道进入失败/需要 key 状态时的错误态报告（同会话同原因一次；reason 已脱敏）。 */
    fun recordTunnelFailure(state: TunnelStateMachine.State, sanitizedReason: String) {
        if (endpoint == null) return
        if (state != TunnelStateMachine.State.FAILED && state != TunnelStateMachine.State.NEEDS_KEY) return
        val key = "tunnel:" + sanitizedReason.substringBefore('\n').take(60)
        if (dedup.seen(key)) return
        val threadName = Thread.currentThread().name
        val message =
            "隧道${if (state == TunnelStateMachine.State.NEEDS_KEY) "需要重新输入 key" else "连接失败"}：$sanitizedReason"
        handler.post { enqueue(DiagKinds.ERROR, message, stackTrace = "", threadName = threadName) }
    }

    /** 检查更新失败时的错误态报告（同会话一次；reason 为已含原因的失败文案）。 */
    fun recordUpdateFailure(reason: String) {
        if (endpoint == null) return
        if (dedup.seen("update-check")) return
        val threadName = Thread.currentThread().name
        handler.post { enqueue(DiagKinds.ERROR, reason, stackTrace = "", threadName = threadName) }
    }

    /**
     * 聊天页加载失败（chat-load-error-diagnostics）的错误态报告（同会话同目标同原因一次）：
     * target 为 "bot"（私聊）或 "room"（群聊）；code 为 bot 错误码或 "network"。
     * 消息只含目标类型与原因代码——不含地址、API 载荷与聊天内容（报告内容与脱敏纪律）。
     */
    fun recordChatLoadError(target: String, code: String) {
        if (endpoint == null) return
        if (dedup.seen("chat-load:$target:$code")) return
        val threadName = Thread.currentThread().name
        val message = "聊天页加载失败（${if (target == "room") "群聊" else "私聊"}，$code）"
        handler.post { enqueue(DiagKinds.ERROR, message, stackTrace = "", threadName = threadName) }
    }

    /** dsh 的一条路线没连上（route-failure-diagnostics）：同会话同类一次、总数有上限，换地址或清除端点后重新计。可在任意线程调用。 */
    fun recordRouteFailure(info: RouteFailureInfo, facts: RouteFailureFacts) {
        val report = routeFailureDiagnostics.accept(info, facts) ?: return
        handler.post { enqueue(DiagKinds.ERROR, report.message, stackTrace = "", breadcrumbs = report.breadcrumbs) }
    }

    // ---- 内部：构造、入队与发送 ----

    private fun enqueue(
        kind: String, message: String, stackTrace: String,
        threadName: String = Thread.currentThread().name, breadcrumbs: List<String> = emptyList(),
    ) {
        queue.add(
            DiagReport(
                id = UUID.randomUUID().toString(),
                kind = kind,
                occurredAt = diagTimestamp(System.currentTimeMillis()),
                appVersionName = buildInfo.versionName,
                appVersionCode = buildInfo.versionCode,
                device = buildInfo.device,
                osVersion = buildInfo.osVersion,
                thread = threadName,
                message = DiagText.truncateBytes(DiagText.sanitize(message), DiagLimits.MAX_MESSAGE_BYTES),
                stackTrace = DiagText.truncateBytes(DiagText.sanitize(stackTrace), DiagLimits.MAX_STACK_BYTES),
                breadcrumbs = breadcrumbs,
            )
        )
        triggerSend()
    }

    /** 崩溃类：未捕获异常处理器里同步落盘（进程即将终止，不做网络发送）。 */
    private fun installCapture() {
        if (captureInstalled) return
        captureInstalled = true
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e ->
            try {
                if (endpoint != null && buildInfo.versionName != "?") {
                    queue.add(crashReport(threadName = t.name, e = e))
                }
            } catch (_: Throwable) {
            }
            previous?.uncaughtException(t, e)
        }
        startAnrWatchdog()
    }

    private fun crashReport(threadName: String, e: Throwable): DiagReport =
        DiagReport(
            id = UUID.randomUUID().toString(),
            kind = DiagKinds.CRASH,
            occurredAt = diagTimestamp(System.currentTimeMillis()),
            appVersionName = buildInfo.versionName,
            appVersionCode = buildInfo.versionCode,
            device = buildInfo.device,
            osVersion = buildInfo.osVersion,
            thread = threadName,
            message = DiagText.truncateBytes(DiagText.sanitize(e.toString()), DiagLimits.MAX_MESSAGE_BYTES),
            stackTrace = DiagText.truncateBytes(
                DiagText.sanitize(android.util.Log.getStackTraceString(e)),
                DiagLimits.MAX_STACK_BYTES,
            ),
        )

    /** ANR 看门狗：判定在 core 的 AnrDetection（post 前后观察值比较）；发现无响应时
     *  从 Thread.getAllStackTraces() 提取主线程当前堆栈——ANR 排障最关键的字段。 */
    private fun startAnrWatchdog() {
        val main = Handler(Looper.getMainLooper())
        val mainThread = Looper.getMainLooper().thread
        val tick = object : Runnable {
            override fun run() {
                mainTickMs = System.currentTimeMillis()
                anrReported = false
            }
        }
        main.post(tick)
        Thread({
            while (true) {
                Thread.sleep(AnrDetection.DEFAULT_INTERVAL_MS)
                if (endpoint == null) continue
                val observed = mainTickMs
                main.post(tick)
                Thread.sleep(AnrDetection.DEFAULT_GRACE_MS)
                if (AnrDetection.isUnresponsive(observed, mainTickMs) && !anrReported) {
                    anrReported = true
                    try {
                        val stack = Thread.getAllStackTraces()[mainThread]
                            ?.joinToString("\n") { it.toString() }
                            .orEmpty()
                        queue.add(
                            DiagReport(
                                id = UUID.randomUUID().toString(),
                                kind = DiagKinds.ANR,
                                occurredAt = diagTimestamp(System.currentTimeMillis()),
                                appVersionName = buildInfo.versionName,
                                appVersionCode = buildInfo.versionCode,
                                device = buildInfo.device,
                                osVersion = buildInfo.osVersion,
                                thread = "main",
                                message = DiagText.truncateBytes(
                                    "主线程无响应超过 ${AnrDetection.DEFAULT_GRACE_MS / 1000} 秒",
                                    DiagLimits.MAX_MESSAGE_BYTES,
                                ),
                                stackTrace = DiagText.truncateBytes(
                                    DiagText.sanitize(stack),
                                    DiagLimits.MAX_STACK_BYTES,
                                ),
                            )
                        )
                        triggerSend()
                    } catch (_: Throwable) {
                    }
                }
            }
        }, "dsh-anr-watchdog").apply { isDaemon = true }.start()
    }

    private fun triggerSend() {
        handler.post(this::sendRound)
    }

    /** 一轮发送：分批发送待发队列；去留按 [DiagDelivery]，要保留时结束本轮。 */
    private fun sendRound() {
        if (endpoint == null || sendInFlight) return
        sendInFlight = true
        try {
            val home = homeUrl
            val url = home ?: ((endpointConfig.load() as? DiagEndpointConfig.Load.Ok)?.endpoint ?: return).trimEnd('/') + "/api/diagnostics/reports"
            val items = queue.load()
            for (batch in DiagBatching.batches(items)) {
                when (DiagDelivery.of(post(url, DiagJson.encodeBatch(batch.map { it.report })), home != null)) {
                    DiagDelivery.DONE, DiagDelivery.DISCARD -> queue.remove(batch.map { it.name })
                    DiagDelivery.KEEP -> return
                }
            }
        } catch (_: Throwable) {
        } finally {
            sendInFlight = false
        }
    }

    /** App 唯一的连接入口（AppGraph 装配时注入）：tailnet 端点的域名由代理侧解析，家里的地址自己选路。 */
    @Volatile
    private var connector: Connector? = null

    fun attachConnector(connector: Connector) {
        this.connector = connector
    }

    private fun post(url: String, body: String): Int? = runCatching {
        HttpSocket(connector!!).request("POST", url, listOf("Content-Type" to "application/json; charset=utf-8"), body.toByteArray(Charsets.UTF_8)).status
    }.getOrNull()

    private fun reasonText(reason: ProbeFailure.Reason): String = when (reason) {
        ProbeFailure.Reason.DNS -> "无法解析主机名"
        ProbeFailure.Reason.REFUSED -> "连接被拒绝"
        ProbeFailure.Reason.TIMEOUT -> "连接超时"
        ProbeFailure.Reason.TLS -> "安全连接失败"
        ProbeFailure.Reason.OTHER -> "连接失败"
    }

    companion object {
        @Volatile
        private var instance: DiagnosticsManager? = null

        fun get(context: Context): DiagnosticsManager =
            instance ?: synchronized(this) {
                instance ?: DiagnosticsManager(context.applicationContext).also { instance = it }
            }
    }
}
