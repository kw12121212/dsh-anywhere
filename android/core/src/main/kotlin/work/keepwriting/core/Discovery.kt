package work.keepwriting.core

import java.io.IOException
import java.net.Socket
import java.nio.file.Path
import kotlin.io.path.readText

/** 发现内容里的一个服务：规范地址与按优先顺序排列的路线。 */
data class HomeService(val url: String, val port: Int, val routes: List<Route>)

/** 家里给出的三个服务地址（home-route-selection/discovery-cache）。 */
data class Discovery(val dsh: HomeService, val updates: HomeService, val diagnostics: HomeService) {
    companion object {
        private const val SCHEMA = "dsh-discovery/1"

        /**
         * 任何一处不合要求都整份拒绝（返回 null）。主机名必须与配置相同：内容决定请求与会话发往哪里，
         * 不允许它指向别处。不认识的路线种类忽略，便于以后扩展。
         */
        fun parse(text: String, config: ServiceConfig): Discovery? {
            val root = (Json.parse(text) as? Json.Value.Object)?.members ?: return null
            if (root.string("schema") != SCHEMA) return null
            val services = (root["services"] as? Json.Value.Object)?.members ?: return null
            val dsh = service(services["dsh"], config) ?: return null
            val updates = service(services["updates"], config) ?: return null
            val diagnostics = service(services["diagnostics"], config) ?: return null
            // 信任方式按端口区分，dsh 不能与只认系统证书的入口共用端口
            if (dsh.port in setOf(config.port, updates.port, diagnostics.port)) return null
            // 选路按端口查路线，同一端口不能有两份不同的路线
            if (updates.port == diagnostics.port && updates.routes != diagnostics.routes) return null
            return Discovery(dsh, updates, diagnostics)
        }

        private fun service(value: Json.Value?, config: ServiceConfig): HomeService? {
            val m = (value as? Json.Value.Object)?.members ?: return null
            val url = m.string("url") ?: return null
            val u = httpsUri(url) ?: return null
            if (u.host != config.host) return null
            val routes = mutableListOf<Route>()
            for (item in (m["routes"] as? Json.Value.Array)?.items ?: return null) {
                val r = (item as? Json.Value.Object)?.members ?: return null
                val kind = RouteKind.entries.firstOrNull { it.name.lowercase() == r.string("kind") } ?: continue
                val address = HostPort.parse(r.string("dial").orEmpty()) ?: return null
                if (routes.none { it.kind == kind }) routes += Route(kind, address.host, address.port)
            }
            return if (routes.isEmpty()) null else HomeService(url, u.port, routes.sortedBy { it.kind })
        }
    }
}

/** [source] 说明内容从哪里来；[failure] 是没能取到新内容的原因。 */
class DiscoveryResult(val discovery: Discovery, val source: Source, val fetchedAtMs: Long, val failure: Exception? = null) {
    enum class Source { FETCHED, CACHE, STALE_CACHE }
}

/**
 * 按一行配置找到家里：读取并缓存发现内容，并给出按它选路的 [connector]。
 * [dialDirect] 与 [dialTailnet] 见 [HomeConnector]。
 */
class HomeDirectory(
    private val config: ServiceConfig,
    private val cacheDir: Path,
    trust: TlsTrust,
    dialDirect: (String, Int, Int) -> Socket,
    dialTailnet: (String, Int, Int) -> Socket,
    timings: RouteTimings = RouteTimings(),
    onRouteFailure: (host: String, port: Int, RouteFailureInfo) -> Unit = { _, _, _ -> },
    onStatus: (host: String, port: Int, RouteStatus) -> Unit = { _, _, _ -> },
    private val clock: () -> Long = System::currentTimeMillis,
) {
    private class Cached(val discovery: Discovery, val body: String, val etag: String?, val fetchedAtMs: Long)

    private val fetchLock = Any()

    @Volatile
    private var cache: Cached? = loadCache()

    val connector = HomeConnector(::target, trust, dialDirect, dialTailnet, timings, onRouteFailure = onRouteFailure, onStatus = onStatus)

    /** 手头的发现内容，不联网。 */
    fun cached(): DiscoveryResult? = cache?.let {
        DiscoveryResult(it.discovery, if (isFresh(it)) DiscoveryResult.Source.CACHE else DiscoveryResult.Source.STALE_CACHE, it.fetchedAtMs)
    }

    /**
     * 取得发现内容：缓存新鲜就直接用，否则请求；请求不成时退回旧内容并注明原因，没有旧内容才抛异常
     * （[RouteException]、[GatewayException] 或 [HttpException]）。
     */
    fun discover(force: Boolean = false): DiscoveryResult = synchronized(fetchLock) {
        val old = cache
        if (!force && old != null && isFresh(old)) return cached()!!
        try {
            val fresh = fetch(old)
            cache = fresh
            // 存不下只影响下次启动，不影响这次使用
            runCatching { saveCache(fresh) }
            DiscoveryResult(fresh.discovery, DiscoveryResult.Source.FETCHED, fresh.fetchedAtMs)
        } catch (e: Exception) {
            if (old == null) throw e
            DiscoveryResult(old.discovery, DiscoveryResult.Source.STALE_CACHE, old.fetchedAtMs, e)
        }
    }

    private fun isFresh(c: Cached) = clock() - c.fetchedAtMs in 0 until TTL_MS

    private fun fetch(old: Cached?): Cached {
        val headers = old?.etag?.let { listOf("If-None-Match" to it) }.orEmpty()
        val r = HttpSocket(connector).request("GET", config.origin + PATH, headers, maxBody = MAX_BODY)
        if (r.status == 304 && old != null) return Cached(old.discovery, old.body, old.etag, clock())
        if (r.status != 200) throw GatewayError.of(r)?.let(::GatewayException) ?: HttpException("发现内容 HTTP ${r.status}")
        val body = r.bodyText()
        val discovery = Discovery.parse(body, config) ?: throw HttpException("发现内容不合要求")
        return Cached(discovery, body, r.header("ETag")?.takeIf { t -> t.none(Char::isISOControl) }, clock())
    }

    /** 哪个端口能走哪些路线、经 Tailscale 时认哪种证书（design: trust-table）。 */
    private fun target(host: String, port: Int): HomeTarget? {
        if (host != config.host) return null
        val d = cache?.discovery
        val (dshPort, dshRoutes) = dsh(d)
        if (port == dshPort) return HomeTarget(dshRoutes, systemTrustOnTailscale = false)
        val found = listOfNotNull(d?.updates, d?.diagnostics).firstOrNull { it.port == port }?.routes.orEmpty()
        if (port != config.port) return found.takeIf { it.isNotEmpty() }?.let { HomeTarget(it, systemTrustOnTailscale = true) }
        // 发现入口：以用户填的配置为准，配置没写的路线用发现内容补上
        val own = configured()
        return HomeTarget((own + found.filter { f -> own.none { it.kind == f.kind } }).sortedBy { it.kind }, systemTrustOnTailscale = true)
    }

    /** dsh 的端口与能走的路线，不联网。 */
    fun dsh(): Pair<Int, List<Route>> = dsh(cache?.discovery)

    /** 还没取得过发现内容时按约定端口访问 dsh，主机取自配置。 */
    private fun dsh(d: Discovery?) = if (d != null) d.dsh.port to d.dsh.routes else DSH_PORT to configured(DSH_PORT)

    /** 用户填的三个地址；[port] 不为空时换成这个端口。 */
    private fun configured(port: Int? = null) = listOfNotNull(
        config.lan?.let { Route(RouteKind.LAN, it.host, port ?: it.port) },
        config.relay?.let { Route(RouteKind.RELAY, it.host, port ?: it.port) },
        Route(RouteKind.TAILSCALE, config.host, port ?: config.port),
    )

    private val cacheFile: Path get() = cacheDir.resolve(CACHE_FILE)

    private fun saveCache(c: Cached) = writeAtomically(
        cacheFile,
        Json.encode(
            Json.Value.Object(
                mapOf(
                    "config" to Json.Value.StringValue(config.line),
                    "etag" to (c.etag?.let(Json.Value::StringValue) ?: Json.Value.NullValue),
                    "fetchedAtMs" to Json.Value.NumberValue(c.fetchedAtMs.toString()),
                    "body" to Json.Value.StringValue(c.body),
                ),
            ),
        ),
    )

    /** 缺失、损坏、属于别的配置，都当作没有缓存。 */
    private fun loadCache(): Cached? = try {
        val m = (Json.parse(cacheFile.readText()) as Json.Value.Object).members
        val body = (m["body"] as Json.Value.StringValue).value
        if ((m["config"] as Json.Value.StringValue).value != config.line) null
        else Cached(Discovery.parse(body, config)!!, body, (m["etag"] as? Json.Value.StringValue)?.value, (m["fetchedAtMs"] as Json.Value.NumberValue).raw.toLong())
    } catch (_: Exception) {
        null
    }

    companion object {
        const val CACHE_FILE = "discovery-cache.json"

        /** dsh 入口的约定端口（方案 6.6）；取得发现内容后以它为准。 */
        const val DSH_PORT = 13080
        private const val PATH = "/api/discovery/v1"
        private const val TTL_MS = 300_000L
        private const val MAX_BODY = 64 * 1024
    }
}

/** 家里明确给出的拒绝原因（认证网关与发现服务共用的错误码）。收到它就不该换路重试。 */
data class GatewayError(val code: Code, val retryAfterSeconds: Int?) {
    enum class Code { LOGIN_REQUIRED, INVALID_CODE, DEVICE_REVOKED, DEVICE_EXPIRED, DEVICE_UNKNOWN, DEVICE_CERTIFICATE_REQUIRED, THROTTLED, UNAVAILABLE }

    /** 只能回家重新登记。 */
    val needsRebinding: Boolean
        get() = code in setOf(Code.DEVICE_REVOKED, Code.DEVICE_EXPIRED, Code.DEVICE_UNKNOWN, Code.DEVICE_CERTIFICATE_REQUIRED)

    companion object {
        private val CODES = mapOf(
            "login_required" to Code.LOGIN_REQUIRED,
            "invalid_code" to Code.INVALID_CODE,
            "device_revoked" to Code.DEVICE_REVOKED,
            "device_expired" to Code.DEVICE_EXPIRED,
            "device_unknown" to Code.DEVICE_UNKNOWN,
            "device_certificate_required" to Code.DEVICE_CERTIFICATE_REQUIRED,
            "too_many_attempts" to Code.THROTTLED,
            "too_many_requests" to Code.THROTTLED,
            "upstream_unavailable" to Code.UNAVAILABLE,
            "state_unavailable" to Code.UNAVAILABLE,
            "device_list_unavailable" to Code.UNAVAILABLE,
        )

        /** 不是家里约定的错误格式时返回 null，按普通 HTTP 错误处理。 */
        fun of(r: HttpSocket.Response): GatewayError? {
            if (r.status < 400) return null
            val m = (Json.parse(r.bodyText()) as? Json.Value.Object)?.members ?: return null
            if (m["ok"] != Json.Value.BoolValue(false)) return null
            val code = CODES[(m["code"] as? Json.Value.StringValue)?.value] ?: return null
            return GatewayError(code, r.header("Retry-After")?.trim()?.toIntOrNull()?.takeIf { it >= 0 })
        }
    }
}

class GatewayException(val error: GatewayError) : IOException("家里拒绝了请求：${error.code}")
