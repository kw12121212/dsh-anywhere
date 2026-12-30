package work.keepwriting.core

import java.net.URI
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.PosixFilePermissions
import java.security.SecureRandom
import kotlin.io.path.deleteIfExists
import kotlin.io.path.readText
import kotlin.io.path.writeText

/** 可拨号的地址。 */
data class HostPort(val host: String, val port: Int) {
    override fun toString() = "$host:$port"

    companion object {
        private val DOMAIN = Regex("([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z]([a-z0-9-]*[a-z0-9])?")
        private val NAME = Regex("([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)*[a-z]([a-z0-9-]*[a-z0-9])?")

        fun isDomain(host: String) = DOMAIN.matches(host)

        /** 「主机:端口」；主机是 IPv4 或主机名，不接受手机本机地址。 */
        fun parse(text: String): HostPort? {
            val host = text.substringBeforeLast(':', "").lowercase()
            val port = parsePort(text.substringAfterLast(':', "")) ?: return null
            val ipv4 = host.split('.').let { p -> p.size == 4 && p.all { o -> o.length in 1..3 && o.all(Char::isDigit) && o.toInt() <= 255 } }
            if ((!ipv4 && !NAME.matches(host)) || TailnetRouting.isLoopbackTarget(host)) return null
            return HostPort(host, port)
        }

        private fun parsePort(s: String): Int? =
            if (s.length in 1..5 && s.all { it in '0'..'9' }) s.toInt().takeIf { it in 1..65535 } else null
    }
}

/**
 * 一行配置（home-route-selection/one-line-config）：只含公开地址。登记二维码里的合一码
 * 多一个一次性注册码，远程合一码再多一个远程登记地址，解析后单独给出，不属于配置本身，也从不保存。
 */
data class ServiceConfig(
    /** 规范主机名，三条路线都用它核对证书。 */
    val host: String,
    /** 发现、更新、诊断服务的端口。 */
    val port: Int,
    val lan: HostPort?,
    val relay: HostPort?,
) {
    val origin: String get() = "https://$host" + if (port == 443) "" else ":$port"

    /** 规范写法：用于保存与再次显示。 */
    val line: String
        get() = "dsh1;origin=$origin" + (lan?.let { ";lan=$it" } ?: "") + (relay?.let { ";relay=$it" } ?: "")

    enum class ErrorCategory { NOT_DSH1, TOO_LONG, MALFORMED, UNKNOWN_FIELD, DUPLICATE_FIELD, BAD_ORIGIN, BAD_LAN, BAD_RELAY, BAD_ENROLL, BAD_ENROLL_HOST }

    /** [field] 只在字段名本身形态正常时给出；信息里从不含输入原文。 */
    class InvalidException(val category: ErrorCategory, val field: String? = null) : Exception(category.name)

    /** 不是 data class：避免注册码随 toString 进入日志。 */
    class Parsed(
        val config: ServiceConfig,
        val enrollToken: String?,
        /** 远程登记地址，经内嵌 Tailscale 连接；null 表示在家里局域网登记。 */
        val enrollHost: HostPort? = null,
    ) {
        override fun toString() = "Parsed(${config.line}, enroll=${enrollToken != null}, remote=${enrollHost != null})"
    }

    companion object {
        private const val MAX_BYTES = 512
        /** 远程登记口固定端口（tools/dsh-authgw 的 remoteEnrollPort）。 */
        private const val REMOTE_ENROLL_PORT = 13083
        private val FIELD = Regex("[a-zA-Z]{1,16}")
        private val TOKEN = Regex("[0-9a-f]{32}")

        fun parse(raw: String): Parsed {
            fun fail(c: ErrorCategory, field: String? = null): Nothing = throw InvalidException(c, field?.takeIf(FIELD::matches))
            val text = raw.trim()
            if (!text.startsWith("dsh1;")) fail(ErrorCategory.NOT_DSH1)
            if (text.toByteArray().size > MAX_BYTES) fail(ErrorCategory.TOO_LONG)
            if (text.any { it.isWhitespace() || it.isISOControl() }) fail(ErrorCategory.MALFORMED)
            val fields = mutableMapOf<String, String>()
            val body = text.removePrefix("dsh1;")
            for (part in if (body.isEmpty()) emptyList() else body.split(';')) {
                if ('=' !in part) fail(ErrorCategory.MALFORMED)
                val name = part.substringBefore('=')
                if (name !in setOf("origin", "lan", "relay", "enroll", "enrollhost")) fail(ErrorCategory.UNKNOWN_FIELD, name)
                if (fields.put(name, part.substringAfter('=')) != null) fail(ErrorCategory.DUPLICATE_FIELD, name)
            }
            val (host, port) = parseOrigin(fields["origin"].orEmpty()) ?: fail(ErrorCategory.BAD_ORIGIN)
            fun address(name: String, error: ErrorCategory) =
                fields[name]?.takeIf { it.isNotEmpty() }?.let { HostPort.parse(it) ?: fail(error) }
            val lan = address("lan", ErrorCategory.BAD_LAN)
            val relay = address("relay", ErrorCategory.BAD_RELAY)
            val enroll = fields["enroll"]
            if (enroll != null && !TOKEN.matches(enroll)) fail(ErrorCategory.BAD_ENROLL)
            // 只能指向同一个家的远程登记口，否则注册码可能被交到别处
            val enrollHost = fields["enrollhost"]?.let { text ->
                HostPort.parse(text)?.takeIf { enroll != null && it == HostPort(host, REMOTE_ENROLL_PORT) } ?: fail(ErrorCategory.BAD_ENROLL_HOST)
            }
            return Parsed(ServiceConfig(host, port, lan, relay), enroll, enrollHost)
        }

        private fun parseOrigin(text: String): Pair<String, Int>? {
            val u = httpsUri(text) ?: return null
            if (u.rawPath != "" && u.rawPath != "/") return null
            return u.host to u.port
        }
    }
}

/** https 绝对地址：主机是域名，没有账号、查询与片段。端口缺省补成 443，主机转小写。 */
internal class HttpsUri(val host: String, val port: Int, val rawPath: String)

internal fun httpsUri(text: String): HttpsUri? {
    val u = try { URI(text) } catch (_: Exception) { return null }
    val host = u.host?.lowercase() ?: return null
    if (u.scheme?.lowercase() != "https" || u.rawUserInfo != null || u.rawQuery != null || u.rawFragment != null) return null
    val port = if (u.port == -1) 443 else u.port
    if (!HostPort.isDomain(host) || port !in 1..65535) return null
    return HttpsUri(host, port, u.rawPath.orEmpty())
}

/** 一行配置的读取与原子保存；与旧的 harness 地址分文件存放，互不影响。 */
class ServiceConfigStore(private val dir: Path) {
    sealed interface Load {
        data object Missing : Load
        data object Invalid : Load
        data class Ok(val config: ServiceConfig) : Load
    }

    private val file: Path get() = dir.resolve(FILE_NAME)

    fun load(): Load {
        if (!Files.isRegularFile(file)) return Load.Missing
        return try {
            val line = (Json.parse(file.readText()) as Json.Value.Object).members["serviceConfig"] as Json.Value.StringValue
            Load.Ok(ServiceConfig.parse(line.value).config)
        } catch (_: Exception) {
            Load.Invalid
        }
    }

    /** 校验并保存；不合法时抛 [ServiceConfig.InvalidException]，已有配置不变。注册码只返回，不写入文件。 */
    fun save(raw: String): ServiceConfig.Parsed {
        val parsed = ServiceConfig.parse(raw)
        writeAtomically(file, Json.encode(Json.Value.Object(mapOf("serviceConfig" to Json.Value.StringValue(parsed.config.line)))) + "\n")
        return parsed
    }

    fun clear() {
        file.deleteIfExists()
    }

    companion object {
        const val FILE_NAME = "service-config.json"
    }
}

/** 临时文件加改名（state-persistence）：写入中断不会留下半份内容。 */
internal fun writeAtomically(file: Path, text: String, ownerOnly: Boolean = false) {
    Files.createDirectories(file.parent)
    val tmp = file.resolveSibling(".${file.fileName}.${Integer.toHexString(SecureRandom().nextInt())}.tmp")
    try {
        if (ownerOnly) Files.createFile(tmp, PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")))
        tmp.writeText(text)
        try {
            Files.move(tmp, file, StandardCopyOption.ATOMIC_MOVE)
        } catch (_: AtomicMoveNotSupportedException) {
            Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING)
        }
    } finally {
        tmp.deleteIfExists()
    }
}
