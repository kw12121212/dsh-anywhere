package work.keepwriting.core

import org.junit.jupiter.api.Test
import java.io.BufferedReader
import java.io.InputStream
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.AfterTest
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertIs
import kotlin.test.assertTrue

/**
 * HttpSocket 传输测试：本地真实服务端（明文 + TLS，TLS 复用 DialProbeHttpsTest 的
 * 自签证书模式——手写协议客户端的 https 分支必须有真实 TLS 服务端测试，
 * lesson socket-tls-tls-https-tls）。POST、重复 Set-Cookie、chunked、SSE 流式
 * 与读超时关窗都按对端可观察行为断言。
 */
class HttpSocketTest {
    private val cleanups = mutableListOf<() -> Unit>()

    @AfterTest
    fun tearDown() {
        cleanups.forEach { runCatching(it) }
    }

    @Test
    fun `POST 请求行与正文到达对端且响应解码 content-length`() {
        val seen = StringBuilder()
        val port = serve { client ->
            val head = readHead(client)
            seen.append(head)
            client.getOutputStream().write(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 13\r\nConnection: close\r\n\r\n{\"ok\":true}\r\n".toByteArray(),
            )
        }
        val res = HttpSocket(::dialLocal).request(
            "POST", "http://dsh.test:$port/api/bot",
            listOf("Content-Type" to "application/json"),
            """{"endpoint":"state"}""".toByteArray(),
        )
        assertEquals(200, res.status)
        assertEquals("""{"ok":true}""", res.bodyText().trimEnd('\r', '\n'))
        assertTrue(seen.startsWith("POST /api/bot HTTP/1.1\r\n"))
        assertTrue(seen.contains("Host: dsh.test:$port\r\n"))
        assertTrue(seen.contains("Content-Type: application/json\r\n"))
        assertTrue(seen.contains("Content-Length: 20\r\n"))
    }

    @Test
    fun `maxBody 超限即中止：大 Content-Length 不分配、读到 EOF 与 chunked 边读边限`() {
        val big = serve { client ->
            readHead(client)
            client.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Length: 999999999\r\nConnection: close\r\n\r\n".toByteArray())
        }
        assertFailsWith<HttpException> { HttpSocket(::dialLocal).request("GET", "http://img.test:$big/", maxBody = 1024) }
        val eof = serve { client ->
            readHead(client)
            val out = client.getOutputStream()
            out.write("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".toByteArray())
            out.write(ByteArray(4096))
        }
        assertFailsWith<HttpException> { HttpSocket(::dialLocal).request("GET", "http://img.test:$eof/", maxBody = 1024) }
        val chunked = serve { client ->
            readHead(client)
            val out = client.getOutputStream()
            out.write("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n".toByteArray())
            repeat(4) { out.write("400\r\n".toByteArray()); out.write(ByteArray(1024)); out.write("\r\n".toByteArray()) }
            out.write("0\r\n\r\n".toByteArray())
        }
        assertFailsWith<HttpException> { HttpSocket(::dialLocal).request("GET", "http://img.test:$chunked/", maxBody = 2048) }
        val ok = serve { client ->
            readHead(client)
            client.getOutputStream().write("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\nhello".toByteArray())
        }
        assertEquals("hello", HttpSocket(::dialLocal).request("GET", "http://img.test:$ok/", maxBody = 5).bodyText())
    }

    @Test
    fun `重复 Set-Cookie 头全部保留`() {
        val port = serve { client ->
            readHead(client)
            client.getOutputStream().write(
                "HTTP/1.1 200 OK\r\nSet-Cookie: a=1; Path=/\r\nSet-Cookie: dsh-auth-x=v1.y; HttpOnly\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray(),
            )
        }
        val res = HttpSocket(::dialLocal).request("GET", "http://dsh.test:$port/")
        val cookies = res.headers.filter { it.first.equals("Set-Cookie", true) }
        assertEquals(2, cookies.size)
        assertEquals("dsh-auth-x=v1.y; HttpOnly", cookies[1].second)
    }

    @Test
    fun `chunked 正文批量读取不逐字节打底层流`() {
        // 真实 dsh 的 /api/bot state 全量是 chunked + keep-alive（不发 EOF），正文 260KB 量级：
        // 逐字节 read() 在手机隧道链路上每字节一次系统调用（模拟器实测 260KB 读 15s），
        // 单线程 executor 被 state 重取占满后 chat 请求饿死（1.8.3 管家私聊打不开的根因）。
        // 断言底层单字节 read() 调用数与正文字节数解耦：头部/尺寸行的行读是百级，
        // 逐字节正文实现会到 26 万级。
        val body = ByteArray(256 * 1024) { (it % 251).toByte() }
        val counter = AtomicInteger(0)
        val port = serve { client ->
            readHead(client)
            val out = client.getOutputStream()
            out.write("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: keep-alive\r\n\r\n".toByteArray())
            var off = 0
            while (off < body.size) {
                val len = minOf(64 * 1024, body.size - off)
                out.write(("%x\r\n".format(len)).toByteArray())
                out.write(body, off, len)
                out.write("\r\n".toByteArray())
                off += len
            }
            out.write("0\r\n\r\n".toByteArray())
            out.flush()
            Thread.sleep(1_000) // keep-alive：不主动关流，靠终止块结束
        }
        val res = HttpSocket({ _, p -> CountingSocket(p, counter) }).request(
            "POST", "http://dsh.test:$port/api/bot",
            listOf("Content-Type" to "application/json"), "{}".toByteArray(),
        )
        assertEquals(body.size, res.body.size)
        assertTrue(counter.get() < 4096, "底层单字节 read() 次数=${counter.get()}（应与正文字节数解耦）")
    }

    @Test
    fun `chunked 正文解码与调用方 Host 替换`() {
        val seen = StringBuilder()
        val port = serve { client ->
            seen.append(readHead(client))
            val body = "0123456789"
            client.getOutputStream().write(
                "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n5\r\n01234\r\n5\r\n56789\r\n0\r\n\r\n".toByteArray(),
            )
        }
        val res = HttpSocket(::dialLocal).request(
            "POST", "http://dsh.test:$port/api/bot",
            listOf("Host" to "spike-invalid.example", "Content-Type" to "application/json"),
            "{}".toByteArray(),
        )
        assertEquals(10, res.body.size)
        assertEquals("0123456789", res.bodyText())
        // 调用方提供 Host 时不再写默认头：对端只见到一个 Host
        assertEquals(1, Regex("(?m)^Host:").findAll(seen).count())
        assertTrue(seen.contains("Host: spike-invalid.example\r\n"))
    }

    @Test
    fun `feed 订阅收帧直到 stop`() {
        val port = serve { client ->
            readHead(client)
            val out = client.getOutputStream()
            out.write("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n".toByteArray())
            fun sse(text: String) {
                val payload = text.toByteArray(Charsets.UTF_8)
                out.write(("%x\r\n".format(payload.size)).toByteArray())
                out.write(payload)
                out.write("\r\n".toByteArray())
                out.flush()
            }
            sse("event: hello\ndata: {\"revision\":7}\n\n")
            sse(": keepalive\n\n")
            sse("event: stream\ndata: {\"phase\":\"start\"}\n\n")
            // 保持连接开着，等客户端主动关
            Thread.sleep(5_000)
        }
        val frames = mutableListOf<Pair<String, String>>()
        val count = AtomicInteger(0)
        val n = HttpSocket(::dialLocal, readTimeoutMs = 8_000).feed(
            "http://dsh.test:$port/api/bot/feed",
            emptyList(),
            stop = { count.get() >= 2 },
        ) { e, d ->
            frames.add(e to d)
            count.incrementAndGet()
        }
        assertEquals(2, n.frames)
        assertEquals("hello", frames[0].first)
        assertEquals("""{"revision":7}""", frames[0].second)
        assertEquals("stream", frames[1].first)
    }

    @Test
    fun `feed 多字节字符跨 chunk 边界不损坏`() {
        // 一个 chunk 的 payload 末尾是 3 字节 CJK 字符的前 2 字节，第 2 个 chunk 补齐
        // 剩余字节 + 帧尾——按字节块各自解码会得到 U+FFFD（评审 MUST FIX）。
        val full = "event: message\ndata: {\"text\":\"消息内容测试\"}\n\n".toByteArray(Charsets.UTF_8)
        val splitAt = full.size - 3 // 截在第 2 个 CJK 字符中间附近
        val port = serve { client ->
            readHead(client)
            val out = client.getOutputStream()
            fun chunk(bytes: ByteArray) {
                out.write(("%x\r\n".format(bytes.size)).toByteArray())
                out.write(bytes)
                out.write("\r\n".toByteArray())
                out.flush()
            }
            out.write("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n".toByteArray())
            chunk(full.copyOfRange(0, splitAt))
            chunk(full.copyOfRange(splitAt, full.size))
            Thread.sleep(5_000)
        }
        val frames = mutableListOf<Pair<String, String>>()
        HttpSocket(::dialLocal, readTimeoutMs = 8_000).feed(
            "http://dsh.test:$port/api/bot/feed",
            emptyList(),
            stop = { frames.size >= 1 },
        ) { e, d -> frames.add(e to d) }
        assertEquals(1, frames.size)
        assertEquals("message", frames[0].first)
        assertEquals("""{"text":"消息内容测试"}""", frames[0].second)
    }

    @Test
    fun `feed 带 Last-Event-ID 续传并报告轮换结束形态`() {
        // 0.4.3 形态：帧带 id，队列空时写 : rotate 后服务端关流（feed-rotation-resume-043）
        val head = java.util.concurrent.atomic.AtomicReference<String>()
        val port = serve { client ->
            head.set(readHead(client))
            val out = client.getOutputStream()
            out.write("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n".toByteArray())
            out.write("id: b00t:41\nevent: hello\ndata: {\"revision\":7,\"resumed\":true,\"feedSeq\":41}\n\n".toByteArray())
            out.write("id: b00t:42\nevent: live\ndata: {}\n\n: rotate\n\n".toByteArray())
            out.flush()
        }
        var now = 0L
        val frames = mutableListOf<String>()
        val end = HttpSocket(::dialLocal, readTimeoutMs = 8_000).feed(
            "http://dsh.test:$port/api/bot/feed",
            emptyList(),
            stop = { false },
            lastEventId = "b00t:40",
            clock = { now.also { now += 6_000 } },
            onFrameId = { frames.add("id=$it") }, // 每帧在事件之后回调 id（App 据此推进游标）
        ) { e, _ -> frames.add(e) }
        assertTrue(head.get().contains("Last-Event-ID: b00t:40\r\n"))
        assertEquals(listOf("hello", "id=b00t:41", "live", "id=b00t:42"), frames)
        assertEquals(HttpSocket.FeedEnd(frames = 2, lastEventId = "b00t:42", rotated = true, cleanEof = true, durationMs = 6_000), end)
    }

    @Test
    fun `feed 无游标不发 Last-Event-ID，含换行的游标被拒发`() {
        val heads = java.util.concurrent.CopyOnWriteArrayList<String>()
        val port = serve { client ->
            heads.add(readHead(client))
            client.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\nevent: hello\ndata: {}\n\n".toByteArray())
        }
        val http = HttpSocket(::dialLocal, readTimeoutMs = 8_000)
        val plain = http.feed("http://dsh.test:$port/api/bot/feed", emptyList(), stop = { false }) { _, _ -> }
        http.feed("http://dsh.test:$port/api/bot/feed", emptyList(), stop = { false }, lastEventId = "a:1\r\nX-Evil: 1") { _, _ -> }
        assertEquals(2, heads.size)
        assertTrue(heads.none { it.contains("Last-Event-ID") || it.contains("X-Evil") })
        // 0.3.10 形态：无 id 行、无注释的正常关流
        assertEquals(null, plain.lastEventId)
        assertEquals(false, plain.rotated)
        assertEquals(true, plain.cleanEof)
    }

    @Test
    fun `feed 读超时结束不算正常关流`() {
        val port = serve { client ->
            readHead(client)
            val out = client.getOutputStream()
            out.write("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\nid: b:1\nevent: hello\ndata: {}\n\n".toByteArray())
            out.flush()
            Thread.sleep(3_000)
        }
        val end = HttpSocket(::dialLocal, readTimeoutMs = 500).feed("http://dsh.test:$port/api/bot/feed", emptyList(), stop = { false }) { _, _ -> }
        assertEquals("b:1", end.lastEventId)
        assertEquals(false, end.cleanEof)
    }

    @Test
    fun `feed 非 200 抛 FeedHttpException`() {
        val port = serve { client ->
            readHead(client)
            client.getOutputStream().write("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
            client.getInputStream().read()
        }
        assertFailsWith<FeedHttpException> {
            HttpSocket(::dialLocal).feed("http://dsh.test:$port/api/bot/feed", emptyList(), stop = { false }) { _, _ -> }
        }
    }

    @Test
    fun `TLS 分层请求与主机名校验`() {
        val port = serveTls { client ->
            readHead(client)
            client.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".toByteArray())
        }
        val res = HttpSocket({ _, _ -> dialTlsLocal(port) }, tls = TestTls.trustingFactory)
            .request("GET", "https://dsh.test:$port/")
        assertEquals(200, res.status)
        assertEquals("ok", res.bodyText())
        // 证书只签给 dsh.test：换主机名校验失败（lesson socket-tls-tls-https-tls）
        assertFailsWith<Exception> {
            HttpSocket({ _, _ -> dialTlsLocal(port) }, tls = TestTls.trustingFactory)
                .request("GET", "https://other.test:$port/")
        }
    }

    // ---- 本地服务端脚手架 ----

    @Test
    fun streamGetExposesHeadersAndLength() {
        val bodyMayGo = CountDownLatch(1)
        val body = ByteArray(5_000) { it.toByte() }
        val port = serve { client ->
            val head = readHead(client)
            val out = client.getOutputStream()
            when {
                head.startsWith("GET /half-head ") ->
                    out.write("HTTP/1.1 206 Partial Content\r\nContent-Length: 5000\r\n".toByteArray())
                else -> {
                    out.write(
                        ("HTTP/1.1 206 Partial Content\r\ncontent-length: 9000\r\nContent-Range: bytes 1000-9999/10000\r\n" +
                            "ETag: \"v1\"\r\nLast-Modified: Thu, 31 Dec 2026 15:00:00 GMT\r\nConnection: close\r\n\r\n").toByteArray(),
                    )
                    out.flush()
                    if (head.startsWith("GET /gated ")) bodyMayGo.await(5, TimeUnit.SECONDS)
                    out.write(body) // 只给 5000 就断
                }
            }
        }
        val http = HttpSocket(::dialLocal)
        val expected = StreamHead(206, 9_000, "bytes 1000-9999/10000", "\"v1\"", "Thu, 31 Dec 2026 15:00:00 GMT")

        // 服务端等响应头交出后才发正文：头先于正文
        val seen = mutableListOf<StreamHead>()
        val got = java.io.ByteArrayOutputStream()
        val progress = mutableListOf<Pair<Long, Long>>()
        http.get(
            "http://dsh.test:$port/gated",
            onHead = { seen += it; bodyMayGo.countDown(); got },
        ) { written, total -> progress += written to total }
        assertEquals(listOf(expected), seen)
        assertTrue(body.contentEquals(got.toByteArray()), "提前断开前的正文已写进回调返回的流")
        assertEquals(5_000L to 9_000L, progress.last(), "进度按本次响应计")

        // 正文写到一半出错：响应头此前已经交出
        seen.clear()
        assertFailsWith<java.net.SocketException> {
            http.get("http://dsh.test:$port/broken", onHead = {
                seen += it
                object : java.io.OutputStream() {
                    override fun write(b: Int) = throw java.net.SocketException("reset")
                }
            })
        }
        assertEquals(listOf(expected), seen)

        // 返回 null：不读正文、不报进度
        http.get("http://dsh.test:$port/refused", onHead = { null }) { _, _ -> error("不该读正文") }

        // 头没收全就断开：报错，不交出残缺的头
        assertFailsWith<HttpException> { http.get("http://dsh.test:$port/half-head", onHead = { error("头不完整") }) }
    }

    private fun dialLocal(host: String, port: Int): Socket = Socket("127.0.0.1", port)

    /** 统计底层单字节 read() 调用数的 Socket 包装（数组形态 read 不计）。 */
    private class CountingSocket(port: Int, private val counter: AtomicInteger) : Socket("127.0.0.1", port) {
        private var wrapped: InputStream? = null

        override fun getInputStream(): InputStream {
            val existing = wrapped
            if (existing != null) return existing
            val src = super.getInputStream()
            val counting = object : java.io.FilterInputStream(src) {
                override fun read(): Int {
                    counter.incrementAndGet()
                    return super.read()
                }
            }
            wrapped = counting
            return counting
        }
    }

    private fun dialTlsLocal(port: Int): Socket = Socket("127.0.0.1", port)

    /** 明文服务端：每个连接交给 [handle]；读到 EOF 或关流即结束。 */
    private fun serve(handle: (Socket) -> Unit): Int {
        val ss = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
        cleanups += { ss.close() }
        Thread {
            while (!ss.isClosed) {
                val client = try { ss.accept() } catch (_: Exception) { return@Thread }
                Thread { client.use { runCatching { handle(it) } } }.apply { isDaemon = true }.start()
            }
        }.apply { isDaemon = true }.start()
        return ss.localPort
    }

    /** TLS 服务端（复用 DialProbeHttpsTest 的证书模式）。 */
    private fun serveTls(handle: (Socket) -> Unit): Int {
        val ss = TestTls.serverContext().serverSocketFactory
            .createServerSocket(0, 8, InetAddress.getByName("127.0.0.1")) as javax.net.ssl.SSLServerSocket
        cleanups += { ss.close() }
        Thread {
            while (!ss.isClosed) {
                val client = try { ss.accept() } catch (_: Exception) { return@Thread }
                Thread { client.use { runCatching { handle(it) } } }.apply { isDaemon = true }.start()
            }
        }.apply { isDaemon = true }.start()
        return ss.localPort
    }

    private fun readHead(client: Socket): String {
        val reader = BufferedReader(InputStreamReader(client.getInputStream(), Charsets.ISO_8859_1))
        val sb = StringBuilder()
        while (true) {
            val line = reader.readLine() ?: break
            sb.append(line).append("\r\n")
            if (line.isEmpty()) break
        }
        return sb.toString()
    }
}
