package work.keepwriting.core

import java.net.URI
import java.nio.file.Path
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import kotlin.io.path.readText

/** 网关眼中的这台设备。 */
class GatewayStatus(val authenticated: Boolean, val renewDue: Boolean)

/**
 * 与家里认证网关的会话（device-sign-in）：登录、退出、识别会话失效、换发设备证书。
 *
 * [dshUrl] 是发现内容里 dsh 的规范地址，还没取得发现内容时为 null。[dir] 与 [DeviceIdentity] 的目录相同。
 * 除 [cookieFor] 外都会联网，在后台线程调用。失败时抛 [VaultException]（用户没有确认）、[GatewayException]
 * （家里明确给出的原因）、[RouteException]（连不上）或 [HttpException]。
 * [connector] 没连上时必须抛 [RouteException]（[HomeConnector] 如此）：其他异常会被当作请求已经发出。
 */
class GatewaySession(
    private val identity: DeviceIdentity,
    private val dir: Path,
    private val connector: Connector,
    private val dshUrl: () -> String?,
    private val clock: () -> Long = System::currentTimeMillis,
    private val sleep: (Long) -> Unit = Thread::sleep,
) {
    /** [lastStep] 是提交过动态码的最后一个时间步。 */
    private class State(val deviceId: String, val cookie: String?, val lastStep: Long?)

    private val http = HttpSocket(connector)
    private val loginLock = Any()
    private var signingIn: FutureTask<Unit>? = null
    private val renewLock = Any()
    private val stateLock = Any()
    private var state: State? = load()

    /** 发给 [url] 的 Cookie 请求头；没有会话，或 [url] 不是 dsh 的规范地址时为 null。 */
    fun cookieFor(url: String): String? {
        val base = dshUrl()?.let(::httpsUri) ?: return null
        val u = try { URI(url) } catch (_: Exception) { return null }
        val port = if (u.port == -1) 443 else u.port
        if (u.scheme?.lowercase() != "https" || u.host?.lowercase() != base.host || port != base.port) return null
        return cookie()?.let(::header)
    }

    /**
     * 检查一个 dsh 地址的响应，返回家里给出的原因；普通响应（包括 dsh 自己的 401）返回 null。
     * [sentCookie] 是那次请求带的 Cookie 头：会话失效时只清除它对应的会话。
     */
    fun inspect(response: HttpSocket.Response, sentCookie: String?): GatewayError? {
        val error = GatewayError.of(response) ?: return null
        if (error.code == GatewayError.Code.LOGIN_REQUIRED) expire(sentCookie)
        if (!error.needsRebinding) return error
        // 可能只是换证前发出的旧请求：用当前证书核实
        return try {
            status()
            null
        } catch (e: GatewayException) {
            e.error
        } catch (_: Exception) {
            error
        }
    }

    fun status(): GatewayStatus {
        val sent = cookie()?.let(::header)
        val m = json(call("GET", "status", sent))
        val authenticated = authenticated(m)
        if (!authenticated) expire(sent)
        return GatewayStatus(authenticated, m["renew_due"] == Json.Value.BoolValue(true))
    }

    /** 只看一眼家里的网关在不在：不带会话、不改本机状态，也不登录、不换证。没有得到网关的正常答复时抛异常，种类同 [status]。 */
    fun ping(timeoutMs: Int) {
        val r = request("GET", "status", null, via = HttpSocket(connector, timeoutMs))
        GatewayError.of(r)?.let { throw GatewayException(it) }
        if (r.status != 200) throw HttpException("网关 HTTP ${r.status}")
        authenticated(json(r))
    }

    /**
     * 确保已登录：需要时请用户确认一次。登录期间的其他调用等待并得到同一个结果，包括用户取消；
     * 结束之后再调用才会重新询问，所以失败后要由用户发起，不要自动再调。
     */
    fun login() = signIn(join = true) {
        if (cookie() != null) return@signIn
        status() // 连不上或已被吊销时，不打扰用户
        val record = record()
        val secret = identity.vault.open(record.sealed, record.context)
        try { submit(secret) } finally { secret.fill(0) }
    }

    /** 登记保存后的首次登录：直接用手里的密钥，不再确认；之后密钥即从内存清除。 */
    fun login(grant: DeviceEnrollment.Grant) = signIn(join = false) {
        val secret = checkNotNull(grant.secret) { "这次登记已经结束" }
        check(identity.registered(grant.host)?.deviceId == grant.deviceId) { "登记还没有保存" }
        try { submit(secret) } finally { grant.wipe() }
    }

    /** 同一时刻只有一个 [run] 在执行。[join] 为真时直接采用正在进行的那次的结果，否则等它结束再执行自己的。 */
    private fun signIn(join: Boolean, run: () -> Unit) {
        val own = FutureTask(run, Unit)
        while (true) {
            val running = synchronized(loginLock) { signingIn ?: own.also { signingIn = it } }
            if (running === own) break
            if (join) return result(running)
            runCatching { result(running) }.exceptionOrNull()?.let { if (it is InterruptedException) throw it }
        }
        try { own.run() } finally { synchronized(loginLock) { signingIn = null } }
        result(own)
    }

    private fun result(task: FutureTask<Unit>) {
        try { task.get() } catch (e: ExecutionException) { throw e.cause!! }
    }

    /** 清除本机会话；返回家里是否已确认退出。不会打断正在进行的登录，界面应避免两者重叠。 */
    fun logout(): Boolean {
        val sent = cookie()?.let(::header) ?: return true
        return try {
            call("POST", "logout", sent)
            true
        } catch (_: Exception) {
            false
        } finally {
            expire(sent)
        }
    }

    /** 已登录且到了换证时间时换发设备证书，返回是否换了。 */
    fun renewIfDue(): Boolean = synchronized(renewLock) {
        val status = status()
        if (!status.authenticated || !status.renewDue) return false
        val record = record()
        val sent = cookie()?.let(::header)
        val r = send("POST", "renew", sent)
        if (r.status == 409) return false
        val chain = DeviceIdentity.acceptChain(json(accepted(r, sent))["cert_chain"], record.chain[0].publicKey) ?: throw HttpException("换发的证书不合要求")
        identity.replace(record.copy(chain = chain))
        // 立即用一次新证书，让家里尽快停用旧的
        runCatching { status() }
        return true
    }

    /** 提交动态码。发出后没有答复时，下一个时间步再试一次。 */
    private fun submit(secret: ByteArray) {
        var retried = false
        while (true) {
            val used = current()?.lastStep
            val step = unusedStep(used)
            save(null, step)
            val r = try {
                request("POST", "login", null, """{"code":"${Totp.code(secret, step)}"}""")
            } catch (e: RouteException) {
                save(null, used) // 没有连上，这个码没有用掉
                throw e
            } catch (e: Exception) {
                if (retried || Thread.currentThread().isInterrupted) throw e
                retried = true
                continue
            }
            save(sessionIn(accepted(r, null)) ?: throw HttpException("登录答复里没有会话"), step)
            return
        }
    }

    /** 当前时间步；已经用过就等到下一个。手机时间被调回很多时不等，由家里判断。 */
    private fun unusedStep(used: Long?): Long {
        val now = clock()
        val step = Totp.step(now)
        if (used == null || used - step !in 0..1) return step
        sleep((used + 1) * Totp.STEP_MS - now)
        return used + 1
    }

    private fun sessionIn(r: HttpSocket.Response): String? =
        r.headers.filter { it.first.equals("Set-Cookie", ignoreCase = true) }.mapNotNull { SessionCookies.parseSetCookie(it.second) }
            .firstOrNull { it.name == COOKIE && "secure" in it.attrs && it.attrs["path"] == "/" && "domain" !in it.attrs && VALUE.matches(it.value) }?.value

    // ---- 请求 ----

    private fun record(): DeviceRecord = dshUrl()?.let(::httpsUri)?.let { identity.registered(it.host) }
        ?: throw GatewayException(GatewayError(GatewayError.Code.DEVICE_UNKNOWN, null))

    private fun request(method: String, action: String, cookie: String?, body: String = "", via: HttpSocket = http): HttpSocket.Response {
        record()
        val base = httpsUri(dshUrl()!!)!!
        val headers = listOfNotNull(cookie?.let { "Cookie" to it }, ("Content-Type" to "application/json").takeIf { method == "POST" })
        return via.request(method, "https://${base.host}:${base.port}/__gw/api/$action", headers, body.toByteArray().takeIf { method == "POST" }, maxBody = MAX_BODY)
    }

    /** 同 [request]，但请求途中换了证书、因旧证书作废而被拒时，用新证书再发一次。 */
    private fun send(method: String, action: String, cookie: String?): HttpSocket.Response {
        while (true) {
            val used = record().chain[0]
            val r = request(method, action, cookie)
            if (GatewayError.of(r)?.needsRebinding != true || record().chain[0] == used) return r
        }
    }

    private fun accepted(r: HttpSocket.Response, sentCookie: String?): HttpSocket.Response {
        if (r.status == 200) return r
        val error = GatewayError.of(r) ?: throw HttpException("网关 HTTP ${r.status}")
        // 设备不再受信任时会话一并作废，不让 [login] 误以为还登录着
        if (error.needsRebinding) expire(cookie()?.let(::header))
        if (error.code == GatewayError.Code.LOGIN_REQUIRED) expire(sentCookie)
        throw GatewayException(error)
    }

    private fun call(method: String, action: String, cookie: String?) = accepted(send(method, action, cookie), cookie)

    private fun authenticated(m: Map<String, Json.Value>) = (m["authenticated"] as? Json.Value.BoolValue)?.value ?: throw HttpException("网关答复不合要求")

    private fun json(r: HttpSocket.Response) = (Json.parse(r.bodyText()) as? Json.Value.Object)?.members ?: throw HttpException("网关答复不合要求")

    // ---- 本机状态 ----

    private fun header(value: String) = "$COOKIE=$value"
    private fun cookie() = current()?.cookie

    /** 重新登记后设备编号不同，旧状态自动作废。 */
    private fun current(): State? {
        val id = dshUrl()?.let(::httpsUri)?.let { identity.registered(it.host) }?.deviceId ?: return null
        return synchronized(stateLock) { state }?.takeIf { it.deviceId == id }
    }

    private fun expire(sentCookie: String?) = synchronized(stateLock) {
        val s = current()
        if (s?.cookie != null && header(s.cookie) == sentCookie) save(null, s.lastStep)
    }

    /** 内存里的状态为准；写不进文件只影响重启之后。 */
    private fun save(cookie: String?, lastStep: Long?) = synchronized(stateLock) {
        val next = State(record().deviceId, cookie, lastStep)
        state = next
        runCatching {
            val m = mapOf(
                "deviceId" to Json.Value.StringValue(next.deviceId),
                "cookie" to (cookie?.let(Json.Value::StringValue) ?: Json.Value.NullValue),
                "lastStep" to (lastStep?.let { Json.Value.NumberValue(it.toString()) } ?: Json.Value.NullValue),
            )
            writeAtomically(dir.resolve(FILE_NAME), Json.encode(Json.Value.Object(m)) + "\n")
        }
        Unit
    }

    private fun load(): State? = try {
        val m = (Json.parse(dir.resolve(FILE_NAME).readText()) as Json.Value.Object).members
        State(m.string("deviceId")!!, m.string("cookie")?.takeIf(VALUE::matches), (m["lastStep"] as? Json.Value.NumberValue)?.raw?.toLong())
    } catch (_: Exception) {
        null
    }

    companion object {
        const val FILE_NAME = "gateway-session.json"
        private const val COOKIE = "__Host-dsh_gw_session"
        private const val MAX_BODY = 64 * 1024
        private val VALUE = Regex("[A-Za-z0-9_-]{16,256}")
    }
}
