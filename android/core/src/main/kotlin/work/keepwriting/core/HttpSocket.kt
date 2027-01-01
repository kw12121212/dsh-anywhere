package work.keepwriting.core

import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.Socket
import java.net.URI
import javax.net.ssl.SSLSocketFactory

/**
 * 经注入拨号函数的极简 HTTP/1.1 传输（dsbot-api-client）：与 DialProbe 同一手写
 * 请求风格——https 在同一套接字上分层 TLS（SNI+主机名校验），请求与响应走同一个
 * 套接字（由 [Connector] 建立）。相比探测多了 POST、全部响应头（含重复 Set-Cookie）、content-length/
 * chunked/EOF 三种正文形态，以及 /api/bot/feed 的流式 SSE 订阅（帧解析复用
 * [SseParser]）。生产拨号是 TailnetRouting.splitDial（tailnet 目标经内嵌节点）；
 * 目标源限定与 cookie/Host 附加由调用方负责（tech/dsbot-api 的
 * auth-cookie-and-host 与 exact-path-construction）。
 */
class HttpSocket(
    private val connector: Connector,
    private val readTimeoutMs: Int = 30_000,
) {
    /** 单一地址：拨号后按需分层 TLS。建连超时由 [dial] 自己掌握。 */
    constructor(
        dial: (String, Int) -> Socket,
        @Suppress("UNUSED_PARAMETER") connectTimeoutMs: Int = 15_000,
        readTimeoutMs: Int = 30_000,
        tls: SSLSocketFactory = SSLSocketFactory.getDefault() as SSLSocketFactory,
    ) : this(DirectConnector(dial, tls), readTimeoutMs)

    class Response(
        val status: Int,
        val headers: List<Pair<String, String>>,
        val body: ByteArray,
    ) {
        fun header(name: String): String? =
            headers.firstOrNull { it.first.equals(name, ignoreCase = true) }?.second

        fun bodyText(): String = String(body, Charsets.UTF_8)
    }

    /** 单次请求：不跟随重定向、不带任何状态（重定向与 cookie 由调用方决定）。 */
    fun request(
        method: String,
        url: String,
        headers: List<Pair<String, String>> = emptyList(),
        body: ByteArray? = null,
        /** 响应体上限：Content-Length 超限不分配直接抛 [HttpException]，分块/读到 EOF 超限即中止。 */
        maxBody: Int = Int.MAX_VALUE,
    ): Response {
        val u = URI(url)
        val host = u.host ?: throw IllegalArgumentException("URL 缺主机")
        val port = if (u.port > 0) u.port else if (u.scheme?.lowercase() == "https") 443 else 80
        val path = buildString {
            append(u.rawPath?.ifEmpty { null } ?: "/")
            if (!u.rawQuery.isNullOrEmpty()) append('?').append(u.rawQuery)
        }
        return open(u, host, port).use { s ->
            val hostHeader = host + if (port != 80 && port != 443) ":$port" else ""
            val out = s.getOutputStream()
            val sb = StringBuilder("$method $path HTTP/1.1\r\n")
            // 调用方显式提供 Host 时不再写默认头（重复 Host 本身就会被对端拒绝）。
            if (headers.none { it.first.equals("Host", ignoreCase = true) }) {
                sb.append("Host: $hostHeader\r\n")
            }
            for ((k, v) in headers) sb.append("$k: $v\r\n")
            if (body != null) sb.append("Content-Length: ${body.size}\r\n")
            sb.append("Connection: close\r\n\r\n")
            out.write(sb.toString().toByteArray(Charsets.ISO_8859_1))
            if (body != null) out.write(body)
            out.flush()
            readResponse(s.getInputStream(), maxBody)
        }
    }

    /**
     * 一次 feed 订阅的结束形态（tech/dsbot-api 的 feed-rotation-resume-043）：[frames] 收到的帧数，
     * [lastEventId] 最近事件 id（续传游标，0.3.10 为 null），[rotated] 是否收到 `: rotate`，
     * [cleanEof] 是否由服务端正常关流结束（读异常/超时与 [stop] 均为 false），[durationMs] 连接存活时长。
     */
    data class FeedEnd(
        val frames: Int,
        val lastEventId: String?,
        val rotated: Boolean,
        val cleanEof: Boolean,
        val durationMs: Long,
    )

    /**
     * 订阅 SSE：GET [url] 并把每个 (event, data) 帧回调给 [onFrame]（带 id 的帧随后回调 [onFrameId]），直到 [stop]
     * 返回 true、读超时或服务端关流。[lastEventId] 非空时以 Last-Event-ID 请求头续传。
     * 返回结束形态 [FeedEnd]；HTTP 非 200 抛 [FeedHttpException]。注释保活行由 [SseParser] 处理。
     */
    fun feed(
        url: String,
        headers: List<Pair<String, String>>,
        stop: () -> Boolean,
        lastEventId: String? = null,
        clock: () -> Long = System::currentTimeMillis,
        /** 每个带 id 的帧在 [onFrame] 之后回调其 id（调用方据此在处理完该帧后推进续传游标）。 */
        onFrameId: (String) -> Unit = {},
        onFrame: (event: String, data: String) -> Unit,
    ): FeedEnd {
        val u = URI(url)
        val host = u.host ?: throw IllegalArgumentException("URL 缺主机")
        val port = if (u.port > 0) u.port else if (u.scheme?.lowercase() == "https") 443 else 80
        val parser = SseParser()
        var frames = 0
        var cleanEof = false
        val startedAt = clock()
        open(u, host, port).use { s ->
            val out = s.getOutputStream()
            val sb = StringBuilder("GET ${u.rawPath ?: "/"}${if (!u.rawQuery.isNullOrEmpty()) "?" + u.rawQuery else ""} HTTP/1.1\r\n")
            // 与 request() 相同的守卫：调用方显式提供 Host 时不写默认头（重复 Host 会被对端拒绝）。
            if (headers.none { it.first.equals("Host", ignoreCase = true) }) {
                sb.append("Host: ${host + if (port != 80 && port != 443) ":$port" else ""}\r\n")
            }
            sb.append("Accept: text/event-stream\r\n")
            for ((k, v) in headers) sb.append("$k: $v\r\n")
            // 续传游标只含 boot:seq（字母数字、连字符与冒号）；含 CR/LF 等控制字符时不发，防请求头注入
            if (lastEventId != null && lastEventId.none { it.isISOControl() }) sb.append("Last-Event-ID: $lastEventId\r\n")
            sb.append("Connection: close\r\n\r\n")
            out.write(sb.toString().toByteArray(Charsets.ISO_8859_1))
            out.flush()

            val input = s.getInputStream()
            val status = readStatusLine(input) ?: throw FeedHttpException("无状态行")
            val code = status.split(' ').getOrNull(1)?.toIntOrNull() ?: throw FeedHttpException("状态行异常")
            if (code != 200) throw FeedHttpException("feed HTTP $code", code, runCatching { readResponse(input, MAX_REFUSAL, status) }.getOrNull())
            var chunked = false
            while (true) {
                val line = readLine(input) ?: throw FeedHttpException("头部中断")
                if (line.isEmpty()) break
                val k = line.substringBefore(':').trim().lowercase()
                val v = line.substringAfter(':', "").trim()
                if (k == "transfer-encoding" && v.lowercase().contains("chunked")) chunked = true
            }
            val source: InputStream = if (chunked) ChunkedInput(input) else input
            // 按「字符」读而不是按字节块再各自解码：UTF-8 多字节字符跨读边界时
            // 逐块 String(bytes) 会把截断序列替换为 U+FFFD（评审 MUST FIX），中文
            // 消息会静默丢失。InputStreamReader 的解码器持有跨读状态。
            val reader = java.io.InputStreamReader(source, Charsets.UTF_8)
            val cbuf = CharArray(4096)
            while (!stop()) {
                val n = try {
                    reader.read(cbuf)
                } catch (_: Exception) {
                    break // 读超时或连接结束：订阅窗口自然关闭
                }
                if (n < 0) {
                    cleanEof = true
                    break
                }
                for (frame in parser.feed(String(cbuf, 0, n))) {
                    onFrame(frame.event, frame.data)
                    frame.id?.let(onFrameId)
                    frames++
                }
            }
            for (frame in parser.finish()) {
                onFrame(frame.event, frame.data)
                frame.id?.let(onFrameId)
                frames++
            }
        }
        return FeedEnd(frames, parser.lastEventId, parser.rotated, cleanEof, clock() - startedAt)
    }

    // ---- 底层读写 ----

    /**
     * 流式 GET：先把响应头交给 [onHead]，再把响应体（chunked/定长/EOF 均支持）写进它
     * 返回的流，不驻留内存——大体积资产（更新 APK）经注入拨号下载用。[onHead] 返回
     * null 即断开、不读正文；流由调用方关闭。Range 等请求头由调用方经 [headers] 提供。
     * [onProgress] 每写出一段回调 (本次响应已写字节数, 响应体总长——content-length
     * 缺失为 0)。响应体提前结束时正常返回，由调用方按响应头声明的长度判断是否收全。
     */
    fun get(
        url: String,
        headers: List<Pair<String, String>> = emptyList(),
        onHead: (StreamHead) -> OutputStream?,
        onProgress: ((written: Long, total: Long) -> Unit)? = null,
    ) {
        val u = URI(url)
        val host = u.host ?: throw IllegalArgumentException("URL 缺主机")
        val port = if (u.port > 0) u.port else if (u.scheme?.lowercase() == "https") 443 else 80
        val path = buildString {
            append(u.rawPath?.ifEmpty { null } ?: "/")
            if (!u.rawQuery.isNullOrEmpty()) append('?').append(u.rawQuery)
        }
        open(u, host, port).use { s ->
            val hostHeader = host + if (port != 80 && port != 443) ":$port" else ""
            val out = s.getOutputStream()
            val sb = StringBuilder("GET $path HTTP/1.1\r\n")
            if (headers.none { it.first.equals("Host", ignoreCase = true) }) {
                sb.append("Host: $hostHeader\r\n")
            }
            for ((k, v) in headers) sb.append("$k: $v\r\n")
            sb.append("Connection: close\r\n\r\n")
            out.write(sb.toString().toByteArray(Charsets.ISO_8859_1))
            out.flush()

            val input = s.getInputStream()
            val statusLine = readStatusLine(input) ?: throw HttpException("无状态行")
            val status = statusLine.split(' ').getOrNull(1)?.toIntOrNull() ?: throw HttpException("状态码异常")
            var contentLength = -1L
            var chunked = false
            var contentRange: String? = null
            var etag: String? = null
            var lastModified: String? = null
            while (true) {
                // 头没收全就断开不能当成「没有这些头」，否则会误判成文件已变
                val line = readLine(input) ?: throw HttpException("响应头中断")
                if (line.isEmpty()) break
                val idx = line.indexOf(':')
                if (idx <= 0) continue
                val k = line.substring(0, idx).trim()
                val v = line.substring(idx + 1).trim()
                when (k.lowercase()) {
                    "content-length" -> contentLength = v.toLongOrNull() ?: -1L
                    "transfer-encoding" -> if (v.lowercase().contains("chunked")) chunked = true
                    "content-range" -> contentRange = v
                    "etag" -> etag = v
                    "last-modified" -> lastModified = v
                }
            }
            val sink = onHead(
                StreamHead(status, contentLength.takeIf { it >= 0 && !chunked }, contentRange, etag, lastModified),
            ) ?: return
            val source: InputStream = if (chunked) ChunkedInput(input) else input
            val buf = ByteArray(64 * 1024)
            var written = 0L
            while (true) {
                val n = source.read(buf)
                if (n < 0) break
                sink.write(buf, 0, n)
                written += n
                onProgress?.invoke(written, if (contentLength >= 0) contentLength else 0L)
                if (contentLength in 0..written) break
            }
        }
    }

    private fun open(u: URI, host: String, port: Int): Socket =
        connector.open(host, port, u.scheme?.lowercase() == "https", readTimeoutMs)

    /** [firstLine] 是调用方已经读出的状态行。 */
    private fun readResponse(input: InputStream, maxBody: Int = Int.MAX_VALUE, firstLine: String? = null): Response {
        var statusLine = firstLine ?: readStatusLine(input) ?: throw HttpException("无状态行")
        var attempts = 0
        while (!statusLine.startsWith("HTTP/") && attempts < 4) {
            statusLine = readStatusLine(input) ?: throw HttpException("无状态行")
            attempts++
        }
        if (!statusLine.startsWith("HTTP/")) throw HttpException("状态行非 HTTP")
        val status = statusLine.split(' ').getOrNull(1)?.toIntOrNull() ?: throw HttpException("状态码异常")

        val headers = mutableListOf<Pair<String, String>>()
        var contentLength = -1
        var chunked = false
        while (true) {
            val line = readLine(input) ?: break
            if (line.isEmpty()) break
            val idx = line.indexOf(':')
            if (idx <= 0) continue
            val k = line.substring(0, idx).trim()
            val v = line.substring(idx + 1).trim()
            headers.add(k to v)
            when (k.lowercase()) {
                "content-length" -> contentLength = v.toIntOrNull() ?: -1
                "transfer-encoding" -> if (v.lowercase().contains("chunked")) chunked = true
            }
        }
        val body: ByteArray = when {
            status == 204 || status == 304 || status in 100..199 -> ByteArray(0)
            chunked -> ChunkedInput(input).use { readLimited(it, maxBody) }
            contentLength > maxBody -> throw HttpException("响应体超过上限")
            contentLength >= 0 -> {
                val buf = ByteArray(contentLength)
                var off = 0
                while (off < buf.size) {
                    val n = input.read(buf, off, buf.size - off)
                    if (n < 0) break
                    off += n
                }
                buf.copyOf(off)
            }
            else -> readLimited(input, maxBody) // Connection: close 读到 EOF
        }
        return Response(status, headers, body)
    }

    /** 读到流结束，超过 [max] 字节即抛 [HttpException]（不无限累积）。 */
    private fun readLimited(input: InputStream, max: Int): ByteArray {
        if (max == Int.MAX_VALUE) return input.readBytes()
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(16 * 1024)
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            if (out.size() + n > max) throw HttpException("响应体超过上限")
            out.write(buf, 0, n)
        }
        return out.toByteArray()
    }

    private fun readStatusLine(input: InputStream): String? {
        var lines = 0
        while (lines < 4) {
            val line = readLine(input) ?: return null
            if (line.startsWith("HTTP/")) return line
            lines++
        }
        return null
    }

    /** 读一行（\r\n 或 \n）；流结束返回 null。 */
    private fun readLine(input: InputStream): String? {
        val sb = StringBuilder()
        while (true) {
            val c = input.read()
            if (c < 0) return if (sb.isEmpty()) null else sb.toString()
            if (c == '\n'.code) return sb.toString().trimEnd('\r')
            if (c != '\r'.code) sb.append(c.toChar())
            if (sb.length > 1 shl 20) throw HttpException("行超长")
        }
    }

    /** chunked 解码（feed 流式读也复用）。 */
    private class ChunkedInput(private val raw: InputStream) : InputStream() {
        private var remaining = 0
        private var done = false
        private var readBody = false

        override fun read(): Int {
            if (done) return -1
            if (remaining == 0) {
                if (readBody) readRawLine() // 上一块尾 CRLF
                val sizeLine = readRawLine() ?: throw HttpException("chunked 尺寸行中断")
                val size = sizeLine.substringBefore(';').trim().toIntOrNull(16) ?: throw HttpException("chunked 尺寸行异常")
                if (size == 0) {
                    done = true
                    while (true) {
                        val t = readRawLine() ?: break
                        if (t.isEmpty()) break
                    }
                    return -1
                }
                remaining = size
                readBody = true
            }
            val b = raw.read()
            if (b < 0) throw HttpException("chunked 流中断")
            remaining--
            return b
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            // 正文按 chunk 剩余量批量搬运：逐字节 read() 在手机隧道链路上每字节一次
            // 系统调用，state 全量 260KB 读 15s，单线程 executor 被 state 重取占满后
            // chat 请求饿死（1.8.3 私聊打不开的根因）。当前 chunk 读尽即返回：流式
            // 调用按块推进，不因填缓冲而阻塞，也避免中途异常丢弃已读字节。
            var i = 0
            while (i < len && !done) {
                if (remaining == 0) {
                    if (readBody) readRawLine() // 上一块尾 CRLF
                    val sizeLine = readRawLine() ?: throw HttpException("chunked 尺寸行中断")
                    val size = sizeLine.substringBefore(';').trim().toIntOrNull(16) ?: throw HttpException("chunked 尺寸行异常")
                    if (size == 0) {
                        done = true
                        while (true) {
                            val t = readRawLine() ?: break
                            if (t.isEmpty()) break
                        }
                        break
                    }
                    remaining = size
                    readBody = true
                }
                val n = raw.read(b, off + i, minOf(len - i, remaining))
                if (n <= 0) throw HttpException("chunked 流中断")
                i += n
                remaining -= n
                if (remaining == 0) break // 当前 chunk 读尽即返回：SSE 帧到达即上浮，不等待填满缓冲
            }
            return if (i == 0 && len > 0) -1 else i
        }

        fun readBytes(): ByteArray {
            val out = ByteArrayOutputStream()
            val buf = ByteArray(8192)
            while (true) {
                val n = read(buf)
                if (n < 0) break
                out.write(buf, 0, n)
            }
            return out.toByteArray()
        }

        private fun readRawLine(): String? {
            val sb = StringBuilder()
            while (true) {
                val c = raw.read()
                if (c < 0) return if (sb.isEmpty()) null else sb.toString()
                if (c == '\n'.code) return sb.toString().trimEnd('\r')
                if (c != '\r'.code) sb.append(c.toChar())
                if (sb.length > 65536) throw HttpException("chunked 行超长")
            }
        }
    }
}

/** 流式取回的响应头：没有的头为 null。 */
data class StreamHead(
    val status: Int,
    val contentLength: Long? = null,
    val contentRange: String? = null,
    val etag: String? = null,
    val lastModified: String? = null,
)

/** 传输层异常（网络/TLS/协议形态，不含任何用户输入原文）。 */
class HttpException(message: String) : Exception(message)

/** 拒绝订阅的答复最多读这么多，只用来判断原因。 */
private const val MAX_REFUSAL = 64 * 1024

/** feed 订阅的 HTTP 层失败（非 200 或流中断）；status 为服务端状态码（流中断时 null），response 是非 200 时的完整答复（读不出时 null）。 */
class FeedHttpException(message: String, val status: Int? = null, val response: HttpSocket.Response? = null) : Exception(message)
