package work.keepwriting.core

import java.net.Socket
import java.net.URI
import java.nio.file.Path
import kotlin.io.path.deleteIfExists
import kotlin.io.path.readText

/**
 * 绑定家里电脑之后的全部能力（phone-home-access），界面只和它打交道：绑定、连接前检查、
 * 按主机名分流、识别使用中的失效、解除绑定。没有绑定时一切照旧。
 *
 * [dir] 存放一行配置、发现缓存、设备登记、会话与路线偏好，必须在系统备份之外。[trust] 为 null 表示安装包没有内置
 * 家里根证书，绑定功能不可用。[onRoute] 收到 dsh 当前路线的变化，可能在任一连接线程上。
 * [onSpeedTest] 收到测速状态的变化，可能在任一线程上；解除绑定、重新绑定或换地址而清空时不通知。
 * [onRouteFailure] 收到 dsh 路线的失败，见 [HomeConnector]；发现、更新与诊断服务的不通知：诊断上报自己也走这些路线。
 * [tailnetReady] 限时等内嵌 Tailscale 就绪并返回是否可用，只在远程登记前调用。
 * 除 [connector]、[cookieFor]、[handles]、[setRoutePreference]、[startSpeedTest]、[cancelSpeedTest]、[speedTestState] 与各属性外都会联网或等待用户，在后台线程调用。
 */
class HomeAccess(
    private val dir: Path,
    private val identity: DeviceIdentity,
    private val trust: TlsTrust?,
    private val dialDirect: (String, Int, Int) -> Socket,
    private val dialTailnet: (String, Int, Int) -> Socket,
    private val onRoute: (RouteStatus) -> Unit = {},
    private val tailnetReady: () -> Boolean = { false },
    private val clock: () -> Long = System::currentTimeMillis,
    private val sleep: (Long) -> Unit = Thread::sleep,
    private val onSpeedTest: (SpeedTestState) -> Unit = {},
    private val onRouteFailure: (host: String, port: Int, RouteFailureInfo) -> Unit = { _, _, _ -> },
) {
    class BindException(val reason: Reason) : Exception("不能绑定：$reason") {
        enum class Reason {
            /** 安装包没有内置家里根证书。 */
            NO_ROOTS,
            /** 只有地址、没有注册码，而这台手机没有绑定过这个家。 */
            NO_CODE,
            /** 只有地址、没有注册码，而且是另一个家的。 */
            OTHER_HOME,
        }
    }

    enum class Why { EXPIRED, CANCELLED, FAILED, CODE_REJECTED, THROTTLED, REVOKED, CERTIFICATE_EXPIRED, UNKNOWN_DEVICE, KEY_LOST }

    /** 连接前检查的结论。 */
    sealed interface CheckIn {
        data object Ready : CheckIn
        /** 要用户确认身份；[retryAfterSeconds] 仅在尝试过多时给出。 */
        data class Confirm(val why: Why, val retryAfterSeconds: Int? = null) : CheckIn
        /** 只能回家重新绑定。 */
        data class Rebind(val why: Why) : CheckIn
        /** 这条路线上有人冒充家里。 */
        data class Impostor(val route: RouteKind) : CheckIn
        data class Unreachable(val reason: ProbeFailure.Reason) : CheckIn
    }

    private class Active(val config: ServiceConfig, val directory: HomeDirectory, val session: GatewaySession)

    private val store = ServiceConfigStore(dir)

    /** 保存绑定、连接前检查与解除绑定互不重叠：不会在解除之后又写入刚登录的会话。 */
    private val flow = Any()

    /** 用户已经拒绝或没有通过的那次确认；不为 null 时不再自动询问。 */
    private var declined: CheckIn.Confirm? = null

    /** 换偏好与更换 [active] 互斥。不用 [flow]：它可能正在联网或等用户，换路线不能跟着等。 */
    private val routing = Any()
    private val preferenceFile = dir.resolve(PREFERENCE_FILE)

    @Volatile
    private var preference = loadPreference()

    @Volatile
    private var active: Active? = (store.load() as? ServiceConfigStore.Load.Ok)?.let { open(it.config) }

    /** 没有内置家里根证书时为 null，也就不能绑定。 */
    private val speedTest: HomeSpeedTest? = trust?.let {
        HomeSpeedTest(
            target = { active?.let { a -> a.directory.dsh().let { (port, routes) -> SpeedTestTarget(a.config.host, port, routes) } } },
            registered = { registered },
            trust = it,
            dial = { r, timeoutMs -> (if (r.kind == RouteKind.TAILSCALE) dialTailnet else dialDirect)(r.host, r.port, timeoutMs) },
            onChange = { onSpeedTest(speedTestState()) },
        )
    }

    val available: Boolean get() = trust != null
    val bound: Boolean get() = active != null
    val config: ServiceConfig? get() = active?.config

    /** 已绑定，而且这台手机有家里签发的设备证书。 */
    val registered: Boolean get() = active?.let { identity.registered(it.config.host) != null } ?: false

    /** 三个服务的规范地址；没有绑定时为 null。还没取得过发现内容时用约定的地址。 */
    val dshUrl: String? get() = active?.let { found(it)?.dsh?.url ?: "https://${it.config.host}:${HomeDirectory.DSH_PORT}" }
    val updatesUrl: String? get() = active?.let { found(it)?.updates?.url ?: "${it.config.origin}/dsh-updates/" }
    val diagnosticsUrl: String? get() = active?.let { found(it)?.diagnostics?.url ?: "${it.config.origin}/api/diagnostics/reports" }

    /** 手头的发现内容，供界面显示来源与获取时间。 */
    fun discovery(): DiscoveryResult? = active?.directory?.cached()

    fun route(): RouteStatus = active?.let { it.directory.connector.status(it.config.host, port(it)) } ?: RouteStatus(RouteStatus.Phase.IDLE)

    /** 用户选的路线偏好；没有选过、文件缺失或内容不认识时为自动。 */
    fun routePreference(): RoutePreference = preference

    /**
     * 保存路线偏好，对下一次连接生效，不断开已有的连接。没有绑定时抛 [IllegalStateException]；
     * 存不下时抛 [java.io.IOException]，原来的偏好照旧生效。
     */
    fun setRoutePreference(preference: RoutePreference) = synchronized(routing) {
        val a = checkNotNull(active) { "没有绑定" }
        writeAtomically(preferenceFile, preference.name.lowercase(), ownerOnly = true)
        this.preference = preference
        a.directory.connector.setPreference(preference)
    }

    /**
     * 对各条已配置的路线测速（route-speed-test），在后台进行；不影响当前连接、当前路线与路线偏好。
     * 正在测、测完不到 30 秒、没有绑定或没有设备证书时返回 false。
     */
    fun startSpeedTest(): Boolean = speedTest?.start() ?: false

    /** 停止测速，不保留已经测到的结果。 */
    fun cancelSpeedTest() { speedTest?.cancel() }

    /** 测速状态，只在内存里；剩余冷却时间在读取时计算。 */
    fun speedTestState(): SpeedTestState = speedTest?.state() ?: SpeedTestState()

    private fun loadPreference(): RoutePreference {
        val saved = runCatching { preferenceFile.readText() }.getOrNull()
        return RoutePreference.entries.firstOrNull { it.name.lowercase() == saved } ?: RoutePreference.AUTO
    }

    fun networkChanged() { active?.directory?.connector?.networkChanged() }

    // ---- 绑定 ----

    /** [text] 是二维码内容或粘贴的同一行文字；不可用时直接抛异常，不发起任何连接。 */
    fun bind(text: String): Binding {
        val scanned = ServiceConfig.parse(text)
        val trust = trust ?: throw BindException(BindException.Reason.NO_ROOTS)
        if (scanned.enrollToken == null) throw BindException(BindException.Reason.NO_CODE)
        return Binding(scanned, DeviceEnrollment(scanned, identity, trust, dialDirect, dialTailnet, tailnetReady, sleep))
    }

    /**
     * 依次调用 [request]、[finish]；[finish] 失败可以再来一次，不要了就 [abandon]。
     * [abandon] 可以在任何时刻、任何线程调用：开始保存之前放弃的一定不会保存，开始保存之后不再受理。
     */
    inner class Binding internal constructor(private val scanned: ServiceConfig.Parsed, private val enrollment: DeviceEnrollment) {
        private val lock = Any() // 只保护下面三项，不在持有时联网或等用户
        private var grant: DeviceEnrollment.Grant? = null
        private var abandoned = false
        private var saving = false

        /** 是否远程登记：指纹要在私聊里核对，连接只经内嵌 Tailscale。 */
        val remote: Boolean get() = scanned.enrollHost != null

        /** 提交登记并等家里电脑作答，最长约 5 分钟；[onFingerprint] 收到供人核对的指纹，[onPairing] 收到远程登记的配对码。 */
        fun request(onPairing: (DeviceEnrollment.Pairing) -> Unit = {}, onFingerprint: (String) -> Unit) {
            val g = enrollment.request(onPairing, onFingerprint)
            if (synchronized(lock) { if (!abandoned) grant = g; abandoned }) {
                discard(g)
                throw EnrollException(EnrollException.Reason.INTERRUPTED)
            }
        }

        /**
         * 请用户确认一次，保存并登录。返回后绑定即生效；登录没成功时，下次连接再请用户确认。抛异常时原有绑定不变。
         * 远程登记保存后还要得到家里的激活确认；没有得到时抛 [EnrollException] NOT_CONFIRMED，这次登记随之作废，不能再试。
         */
        fun finish() = synchronized(flow) {
            val g = synchronized(lock) { checkNotNull(grant) { "家里还没有同意，或已经放弃" } }
            val old = store.load()
            val restoreConfig = { runCatching { if (old is ServiceConfigStore.Load.Ok) store.save(old.config.line) else store.clear() } }
            val beforeSave: () -> Unit = {
                synchronized(lock) { check(!abandoned) { "已经放弃" }; saving = true }
                store.save(scanned.config.line)
            }
            val staged = try {
                if (remote) enrollment.stage(g, beforeSave) else { enrollment.finish(g, beforeSave); null }
            } catch (e: Exception) {
                if (synchronized(lock) { saving }) {
                    restoreConfig()
                    synchronized(lock) { saving = false }
                }
                throw e
            }
            if (staged != null) {
                try {
                    enrollment.ack(g)
                } catch (_: Exception) {
                    runCatching { identity.rollback(staged) }
                    restoreConfig()
                    synchronized(lock) { grant = null; saving = false }
                    discard(g)
                    throw EnrollException(EnrollException.Reason.NOT_CONFIRMED)
                }
                runCatching { identity.commit(staged) } // 家里已经激活：旧密钥或旧会话没清理掉，不影响使用
                runCatching { enrollment.receipt(g) } // 先于发现与登录：家里等到签收才算完成
            }
            synchronized(lock) { grant = null }
            try {
                declined = null
                val a = synchronized(routing) { open(scanned.config)!!.also { active = it } }
                speedTest?.reset()
                runCatching { a.directory.discover(force = true) }
                runCatching { a.session.login(g) }
            } finally {
                g.wipe()
            }
            Unit
        }

        /** 停止等待并放弃这次绑定，返回是否受理；已经开始保存时不受理。家里若已同意，要在那里吊销这台设备。 */
        fun abandon(): Boolean {
            val g = synchronized(lock) {
                if (saving) return false
                abandoned = true
                grant.also { grant = null }
            }
            enrollment.cancel()
            g?.let(::discard)
            return true
        }

        /** 密钥删不掉时只是多留一把用不到的，不影响放弃。 */
        private fun discard(g: DeviceEnrollment.Grant) { runCatching { enrollment.discard(g) } }
    }

    /** 家里地址变了：[text] 是同一个家、不含注册码的一行配置。登记与会话不变。 */
    fun updateAddresses(text: String) = synchronized(flow) {
        val next = ServiceConfig.parse(text).config
        if (next.host != active?.config?.host) throw BindException(BindException.Reason.OTHER_HOME)
        store.save(next.line)
        synchronized(routing) { active = open(next) }
        speedTest?.reset()
    }

    // ---- 使用 ----

    /**
     * 每次连接前调用：刷新发现内容，确认已登录，需要时请用户确认，证书到时间就换新。
     * [foreground] 为假时从不询问用户。
     */
    fun checkIn(foreground: Boolean): CheckIn = synchronized(flow) {
        val a = active ?: return CheckIn.Rebind(Why.UNKNOWN_DEVICE)
        if (identity.registered(a.config.host) == null) return CheckIn.Rebind(Why.UNKNOWN_DEVICE)
        runCatching { a.directory.discover() } // 取不到就用上次的，或约定的地址
        try {
            val status = a.session.status()
            if (!status.authenticated) {
                if (!foreground) return CheckIn.Confirm(Why.EXPIRED)
                declined?.let { return it }
                a.session.login()
            }
            if (status.renewDue) {
                try {
                    a.session.renewIfDue()
                } catch (e: Exception) { // 换新失败不影响使用，除非手机已经不受信任
                    if (e is GatewayException && e.error.needsRebinding) throw e
                }
            }
            CheckIn.Ready
        } catch (e: Exception) {
            judge(e)
        }
    }

    /**
     * 重连用的探活（只读，不询问用户）：家里的网关答复了才算可达，别的服务答什么都不算。口径与 [checkIn] 一致：
     * 它会判为连不上的，这里也不可达，否则两者互相清零，重连就不会放慢；有人冒充时报 TLS 错，交给 [checkIn] 说明。
     */
    fun probe(timeoutMs: Int): NetworkReconnectCoordinator.ProbeOutcome {
        val a = active ?: return NetworkReconnectCoordinator.ProbeOutcome.NetworkFailure
        return try {
            a.session.ping(timeoutMs)
            NetworkReconnectCoordinator.ProbeOutcome.Success
        } catch (e: Exception) {
            when {
                e is GatewayException && e.error.code != GatewayError.Code.UNAVAILABLE -> NetworkReconnectCoordinator.ProbeOutcome.Success
                e is RouteException && e.untrusted != null -> NetworkReconnectCoordinator.ProbeOutcome.TlsError
                else -> NetworkReconnectCoordinator.ProbeOutcome.NetworkFailure
            }
        }
    }

    /** 用户点了「确认身份」：下一次 [checkIn] 可以再次询问。 */
    fun askAgain() = synchronized(flow) { declined = null }

    private fun judge(e: Exception): CheckIn = when (e) {
        is VaultException -> when (e.reason) {
            VaultException.Reason.CANCELLED -> decline(Why.CANCELLED)
            VaultException.Reason.FAILED -> decline(Why.FAILED)
            VaultException.Reason.NEEDS_FOREGROUND -> CheckIn.Confirm(Why.EXPIRED)
            VaultException.Reason.KEY_LOST -> CheckIn.Rebind(Why.KEY_LOST)
        }
        is GatewayException -> when (e.error.code) {
            GatewayError.Code.INVALID_CODE -> decline(Why.CODE_REJECTED)
            GatewayError.Code.THROTTLED -> decline(Why.THROTTLED, e.error.retryAfterSeconds)
            GatewayError.Code.LOGIN_REQUIRED -> CheckIn.Confirm(Why.EXPIRED)
            GatewayError.Code.DEVICE_REVOKED -> CheckIn.Rebind(Why.REVOKED)
            GatewayError.Code.DEVICE_EXPIRED -> CheckIn.Rebind(Why.CERTIFICATE_EXPIRED)
            GatewayError.Code.DEVICE_UNKNOWN, GatewayError.Code.DEVICE_CERTIFICATE_REQUIRED -> CheckIn.Rebind(Why.UNKNOWN_DEVICE)
            GatewayError.Code.UNAVAILABLE -> CheckIn.Unreachable(ProbeFailure.Reason.OTHER)
        }
        is RouteException -> e.untrusted?.let { CheckIn.Impostor(it) } ?: CheckIn.Unreachable(ProbeFailure.classify(e))
        else -> CheckIn.Unreachable(ProbeFailure.classify(e))
    }

    private fun decline(why: Why, retryAfterSeconds: Int? = null) = CheckIn.Confirm(why, retryAfterSeconds).also { declined = it }

    /** 发往家里主机名的连接走家里的路线，其余交给 [other]。 */
    fun connector(other: Connector): Connector = object : Connector {
        override fun open(host: String, port: Int, secure: Boolean, readTimeoutMs: Int): Socket {
            val a = active
            return (if (a != null && host.lowercase() == a.config.host) a.directory.connector else other).open(host, port, secure, readTimeoutMs)
        }
    }

    /** [url] 是否发往绑定的家。 */
    fun handles(url: String): Boolean {
        val home = active?.config?.host ?: return false
        return try { URI(url).host?.lowercase() == home } catch (_: Exception) { false }
    }

    /** 发往 [url] 的 Cookie 请求头；不是家里的 dsh 地址时为 null。 */
    fun cookieFor(url: String): String? = active?.session?.cookieFor(url)

    /** 使用中收到的响应是否说明要重新 [checkIn]：会话失效，或手机不再受信任。[sentCookie] 是那次请求带的 Cookie。 */
    fun inspect(response: HttpSocket.Response, sentCookie: String?): Boolean {
        val error = active?.session?.inspect(response, sentCookie) ?: return false
        return error.code == GatewayError.Code.LOGIN_REQUIRED || error.needsRebinding
    }

    // ---- 解除绑定 ----

    /** 清除本机的一切绑定内容；返回家里是否确认了退出。家里电脑上仍要吊销这台手机。 */
    fun unbind(): Boolean = synchronized(flow) {
        val confirmed = active?.session?.logout() ?: true
        synchronized(routing) {
            active = null
            preference = RoutePreference.AUTO
        }
        speedTest?.reset()
        declined = null
        preferenceFile.deleteIfExists()
        identity.forget()
        store.clear()
        dir.resolve(HomeDirectory.CACHE_FILE).deleteIfExists()
        return confirmed
    }

    private fun open(config: ServiceConfig): Active? {
        val trust = trust ?: return null
        lateinit var opened: Active
        val directory = HomeDirectory(
            config, dir, trust, dialDirect, dialTailnet,
            onRouteFailure = { host, port, info -> if (port == port(opened)) onRouteFailure(host, port, info) },
            onStatus = { _, port, status -> if (port == port(opened)) onRoute(status) },
            clock = clock,
        )
        directory.connector.setPreference(preference)
        val session = GatewaySession(identity, dir, directory.connector, { directory.cached()?.discovery?.dsh?.url ?: "https://${config.host}:${HomeDirectory.DSH_PORT}" }, clock, sleep)
        opened = Active(config, directory, session)
        return opened
    }

    private fun found(a: Active) = a.directory.cached()?.discovery
    private fun port(a: Active) = found(a)?.dsh?.port ?: HomeDirectory.DSH_PORT

    override fun toString() = "HomeAccess(bound=$bound)"

    private companion object {
        const val PREFERENCE_FILE = "route-preference"
    }
}
