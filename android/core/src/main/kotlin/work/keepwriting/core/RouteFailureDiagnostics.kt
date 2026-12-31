package work.keepwriting.core

import java.net.SocketTimeoutException
import java.net.UnknownHostException
import javax.net.ssl.SSLException

/** 路线失败停在哪一步（diagnostics-reporting 的 route-failure-diagnostics）；报告里写小写名。 */
enum class RouteFailureStage { DNS, TCP, TLS, CERTIFICATE, TIMEOUT, UNAVAILABLE, OTHER }

/** 一次尝试进行到哪一步。 */
internal enum class RoutePhase { DIAL, TLS }

/**
 * 一条路线的一次失败。[message] 已经脱敏，不含地址与凭据；[exceptionTypes] 是异常链的简单类名，外层在前。
 * [dialMs] 与 [tlsMs] 是拨号与 TLS 握手各自用掉的时间，没走到的一步为 0。
 */
data class RouteFailureInfo(
    val route: RouteKind,
    val preference: RoutePreference,
    val failure: RouteFailure,
    val stage: RouteFailureStage,
    val exceptionTypes: List<String>,
    val message: String,
    val elapsedMs: Long,
    val dialMs: Long = 0,
    val tlsMs: Long = 0,
)

/** 失败时手机的网络情况：[networkType] 为 wifi、cellular、ethernet、other 或 none，[tailnet] 是内置 Tailscale 的状态名。 */
data class RouteFailureFacts(val networkType: String, val systemVpn: Boolean, val tailnet: String)

/** 交给诊断上报的内容：[message] 稳定不变，供服务端归组；细节都在 [breadcrumbs]。 */
data class RouteFailureReport(val message: String, val breadcrumbs: List<String>)

object RouteFailureText {
    private const val MAX_CAUSES = 8

    // 没有结尾的 PEM（被截断）一直遮到末尾
    private val PEM = Regex("""-----BEGIN [^-]*-----[\s\S]*?(?:-----END [^-]*-----|\z)""")
    private val COOKIE_HEADER = Regex("""\b((?:Set-)?Cookie\s*:)[^\r\n]*""", RegexOption.IGNORE_CASE)
    private val COOKIE_VALUE = Regex("""((?:__Host-|__Secure-)[\w.-]+|[\w.-]*session[\w.-]*)=(?:"[^"]*"|[^;,\s]*)""", RegexOption.IGNORE_CASE)
    private val URL = Regex("""\b[A-Za-z][A-Za-z0-9+.-]*://[^\s"'<>]*""")
    private val BRACKETED_IPV6 = Regex("""\[[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*(?:%[\w.-]+)?](?::\d+)?""")
    private val IPV4 = Regex("""\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?""")
    // 只是候选：时间（12:34:56）也长这样，见 isIpv6
    private val IPV6 = Regex("""(?<!\w)(?:[0-9A-Fa-f]{0,4}:){2,}[0-9A-Fa-f]*(?:%[\w.-]+)?""")
    private val HOST_NAME = Regex("""(?:[A-Za-z0-9_-]+\.)+[A-Za-z][A-Za-z0-9-]*(?::\d+)?""")
    private val CLASS_NAME = Regex("""(?:[a-z_][a-z0-9_]*\.)+[A-Z][A-Za-z0-9]*[a-z][A-Za-z0-9]*""")
    private val PORT = Regex("""\b(port\s*[=:]?\s*)\d+""", RegexOption.IGNORE_CASE)
    private val SPACES = Regex("""\s+""")

    internal fun causes(e: Throwable): List<Throwable> =
        generateSequence(e) { it.cause.takeIf { c -> c !== it } }.take(MAX_CAUSES).toList()

    /** 匿名类没有简单类名，用它的父类。 */
    internal fun typeName(e: Throwable): String = generateSequence<Class<*>>(e.javaClass) { it.superclass }.first { it.simpleName.isNotEmpty() }.simpleName

    /** 各层异常的说明合在一起，没有脱敏。 */
    internal fun rawMessage(causes: List<Throwable>): String = causes.mapNotNull { it.message?.takeIf(String::isNotBlank) }.joinToString(" | ")

    /**
     * 判断停在哪一步，先匹配到的为准。[phase] 为 null 表示没有开始拨号；[causes] 为空表示整轮超时或没有拨号。
     * [RouteFailure.UNTRUSTED] 就是异常链里有证书类异常，见 [HomeConnector.classify]。
     */
    internal fun stage(failure: RouteFailure, causes: List<Throwable>, phase: RoutePhase?): RouteFailureStage = when {
        failure == RouteFailure.UNAVAILABLE -> RouteFailureStage.UNAVAILABLE
        failure == RouteFailure.UNTRUSTED -> RouteFailureStage.CERTIFICATE
        causes.any { it is UnknownHostException } -> RouteFailureStage.DNS
        failure == RouteFailure.TIMEOUT || causes.any { it is SocketTimeoutException } -> RouteFailureStage.TIMEOUT
        phase == RoutePhase.TLS || causes.any { it is SSLException } -> RouteFailureStage.TLS
        phase == RoutePhase.DIAL -> RouteFailureStage.TCP
        else -> RouteFailureStage.OTHER
    }

    /** 去掉 [raw] 里的地址、主机名、端口、网址与凭据，并压成一行。[requestHost] 是请求的主机名，[routeHost] 是实际拨号的地址。 */
    fun sanitizeMessage(raw: String, requestHost: String, routeHost: String): String {
        var text = DiagText.sanitize(raw)
        text = PEM.replace(text, "[pem]")
        text = COOKIE_HEADER.replace(text) { "${it.groupValues[1]} ***" }
        text = COOKIE_VALUE.replace(text) { "${it.groupValues[1]}=***" }
        text = URL.replace(text, "[url]")
        text = BRACKETED_IPV6.replace(text, "[ip]")
        text = IPV4.replace(text, "[ip]")
        text = IPV6.replace(text) { if (isIpv6(it.value)) "[ip]" else it.value }
        text = HOST_NAME.replace(text) { if (CLASS_NAME.matches(it.value)) it.value else "[host]" }
        for (host in listOf(requestHost, routeHost)) {
            if (host.isNotBlank()) text = Regex(Regex.escape(host) + """(?::\d+)?""", RegexOption.IGNORE_CASE).replace(text, "[host]")
        }
        text = PORT.replace(text) { "${it.groupValues[1]}***" }
        return SPACES.replace(text, " ").trim()
    }

    /** 有「::」，或有五个以上冒号：完整的 IPv6、MAC 地址与证书指纹都算。 */
    private fun isIpv6(text: String) = "::" in text || text.count { it == ':' } >= 5

    /** 稳定的短标题：只有路线与阶段，不能放会变的内容，否则服务端归不到一组。 */
    fun title(info: RouteFailureInfo): String = "路线连接失败（${code(info.route)}，${code(info.stage)}）"

    fun breadcrumbs(info: RouteFailureInfo, facts: RouteFailureFacts): List<String> = listOf(
        "route" to code(info.route),
        "mode" to if (info.preference.kind == null) "auto" else "fixed",
        "preference" to code(info.preference),
        "failure" to code(info.failure),
        "stage" to code(info.stage),
        "exception_chain" to info.exceptionTypes.take(MAX_CAUSES).joinToString(" > ").ifEmpty { "none" },
        "error" to info.message.ifEmpty { "none" },
        "elapsed_ms" to info.elapsedMs.coerceAtLeast(0),
        "dial_ms" to info.dialMs.coerceAtLeast(0),
        "tls_ms" to info.tlsMs.coerceAtLeast(0),
        "network" to facts.networkType,
        "system_vpn" to facts.systemVpn,
        "tailnet" to facts.tailnet,
    ).map { (name, value) -> DiagText.breadcrumb("$name=$value") }

    private fun code(value: Enum<*>) = value.name.lowercase()
}

/**
 * 决定一次路线失败要不要上报：没有启用时什么都不记；同一（路线、阶段、失败分类、异常首类、网络类型）只报一次，
 * 总数不超过 [cap]，直到 [reset]。可在任意线程调用。
 */
class RouteFailureDiagnostics(private val enabled: () -> Boolean = { true }, private val cap: Int = 16) {
    private val seen = HashSet<List<Any?>>()

    fun accept(info: RouteFailureInfo, facts: RouteFailureFacts): RouteFailureReport? {
        if (!enabled()) return null
        val key = listOf(info.route, info.stage, info.failure, info.exceptionTypes.firstOrNull(), facts.networkType)
        val fresh = synchronized(this) { seen.size < cap && seen.add(key) }
        return if (fresh) RouteFailureReport(RouteFailureText.title(info), RouteFailureText.breadcrumbs(info, facts)) else null
    }

    fun reset() = synchronized(this) { seen.clear() }
}
