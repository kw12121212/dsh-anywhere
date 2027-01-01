package work.keepwriting.core

import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.net.SocketException
import java.nio.file.Files
import java.security.MessageDigest
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * 更新包流式续传（fix-android-update-resume）：假取回按响应头与正文模拟熄屏断网、续传再次
 * 中断、提前断流、错误状态与文件已变，按磁盘内容、请求头、抛出的异常与回调次数断言。
 */
// [req:android-app#update-download-resume]
class UpdateDownloaderResumeTest {
    private val dir: File = Files.createTempDirectory("updates-resume").toFile()
    private val version = "1.0.2"
    private val apkName = "DSH-Anywhere-$version.apk"
    private val partFile = File(dir, "$apkName.part")
    private val metaFile = File(dir, "$apkName.part.meta")
    private val legacyFile = File(dir, "$apkName.part.resume")
    private val apkBytes = ByteArray(300_000) { (it * 31 + 7).toByte() }
    private val apkSize = apkBytes.size.toLong()
    private val etag = "\"v1\""
    private val modified = "Thu, 31 Dec 2026 15:00:00 GMT"
    private val info = UpdateCheck.UpdateInfo(
        version, apkName, "$apkName.sha256", VersionSpec.versionCode(version), manifestSha256 = sha256Hex(apkBytes),
    )

    /** 一次响应：[body] 写完后若有 [fail] 则抛出（连接中断）。 */
    private class Reply(val head: StreamHead, val body: ByteArray = ByteArray(0), val fail: IOException? = null)

    private class Request(val range: String?, val ifRange: String?)

    /** 收到的 APK 请求，按序。 */
    private val requests = mutableListOf<Request>()

    /** 从头重下的回调次数。 */
    private var restarts = 0

    /** 下载器要求读正文的次数（onHead 返回了流）。 */
    private var bodiesRead = 0

    @AfterTest
    fun tearDown() {
        dir.deleteRecursively()
    }

    @Test
    fun interruptedResumeKeepsPartialAndNextDownloadResumes() {
        val d = downloader { n, from ->
            when (n) {
                1 -> ok().cutAt(120_000, SocketException("Software caused connection abort"))
                2 -> partial(from).cutAt(60_000, SocketException("Software caused connection abort"))
                else -> partial(from)
            }
        }
        assertFailsWith<SocketException> { d.download(info) }
        assertPartial(120_000)
        assertFailsWith<SocketException> { d.download(info) }
        assertPartial(180_000)
        assertInstallable(d.download(info))
        assertEquals(listOf(null, "bytes=120000-", "bytes=180000-"), requests.map { it.range }, "每次都应从已下载处续传")
        assertEquals(0, restarts, "网络中断不算从头重下")
    }

    @Test
    fun resumedShaMismatchRetriesFromZeroOnce() {
        seedPartial(120_000)
        val d = downloader { _, from ->
            if (from > 0) partial(from, body = ByteArray(apkBytes.size - from)) else ok()
        }
        assertInstallable(d.download(info))
        assertEquals(listOf("bytes=120000-", null), requests.map { it.range }, "续传拼出的包校验不符时从头重下一次")
        assertEquals(1, restarts)
    }

    @Test
    fun processKilledWhileResumingRecoversPartialOnNextDownload() {
        // 本版本：被杀时留下 .part 与元数据
        seedPartial(150_000)
        seedMeta()
        assertInstallable(downloader { _, from -> partial(from) }.download(info))
        assertEquals("bytes=150000-", requests.single().range)

        // 旧版本：续传时被杀只剩 .part.resume
        reset()
        legacyFile.writeBytes(apkBytes.copyOf(180_000))
        assertInstallable(downloader { _, from -> partial(from) }.download(info))
        assertEquals("bytes=180000-", requests.single().range)

        // 两者并存：取较长者
        for ((part, legacy) in listOf(100_000 to 180_000, 180_000 to 100_000)) {
            reset()
            seedPartial(part)
            legacyFile.writeBytes(apkBytes.copyOf(legacy))
            assertInstallable(downloader { _, from -> partial(from) }.download(info))
            assertEquals("bytes=180000-", requests.single().range, ".part=$part .part.resume=$legacy")
        }
        assertEquals(0, restarts)
    }

    @Test
    fun resumeSendsRangeAndIfRangeWithStoredStrongEtag() {
        // 首次下载中断时取回只抛异常：校验器须在收到响应头时就已存下
        val d = downloader { n, from ->
            if (n == 1) ok().cutAt(120_000, SocketException("reset")) else partial(from)
        }
        assertFailsWith<SocketException> { d.download(info) }
        assertInstallable(d.download(info))
        assertEquals(listOf(null, etag), requests.map { it.ifRange })
        assertEquals("bytes=120000-", requests.last().range)

        // 没有强 ETag（弱 ETag 不算）时用 Last-Modified
        reset()
        val weak = downloader { n, from ->
            if (n == 1) ok(etag = "W/\"v1\"").cutAt(120_000, SocketException("reset")) else partial(from, etag = "W/\"v1\"")
        }
        assertFailsWith<SocketException> { weak.download(info) }
        assertInstallable(weak.download(info))
        assertEquals(listOf(null, modified), requests.map { it.ifRange })
        assertEquals(0, restarts)
    }

    @Test
    fun validatorMismatchRestartsFromZeroWithNotice() {
        val other = "Fri, 01 Jan 2027 00:00:00 GMT"
        fun run(savedEtag: String?, replyEtag: String?, replyModified: String?) {
            reset()
            seedPartial(120_000)
            seedMeta(etag = savedEtag)
            assertInstallable(
                downloader { _, from -> if (from > 0) partial(from, replyEtag, replyModified) else ok() }.download(info),
            )
        }
        for ((saved, replyEtag, replyModified) in listOf(
            Triple(etag, "\"v2\"", modified), // 强 ETag 不同
            Triple(etag, null, modified), // 强 ETag 缺失
            Triple(null, null, other), // 只有 Last-Modified 且不同
        )) {
            run(saved, replyEtag, replyModified)
            assertEquals(listOf("bytes=120000-", null), requests.map { it.range }, "$saved → $replyEtag, $replyModified")
            assertEquals(1, restarts)
            assertEquals(1, bodiesRead, "不符的 206 不读正文")
        }
        // 206 可以合法省略 Last-Modified：照常续传
        run(null, null, null)
        assertEquals(listOf<String?>("bytes=120000-"), requests.map { it.range })
        assertEquals(0, restarts)
    }

    @Test
    fun serverIgnoringRangeRestartsFromZeroWithNotice() {
        // 旧部分比新包还长、内容也不同：须截断后重写
        partFile.writeBytes(ByteArray(400_000) { 1 })
        seedMeta(etag = "\"old\"")
        var metaAtBody: String? = null
        beforeBody = {
            assertEquals(0L, partFile.length(), "写正文前旧内容已截断")
            metaAtBody = metaFile.readText()
        }
        assertInstallable(downloader { _, _ -> ok() }.download(info))
        assertEquals(1, requests.size, "直接用本次 200 的正文，不另发请求")
        assertEquals("bytes=400000-", requests.single().range)
        assertEquals(1, restarts)
        assertTrue(etag in metaAtBody!!, "写正文前已记下新文件的校验器")

        // 重写后仍校验不符：到此为止
        reset()
        seedPartial(120_000)
        assertFailsWith<UpdateDownloader.VerificationFailed> {
            downloader { _, _ -> ok(body = ByteArray(apkBytes.size)) }.download(info)
        }
        assertEquals(1, requests.size)
        assertEquals(1, restarts)
        assertEmptyDir()
    }

    @Test
    fun rangeHeaderMismatchRestartsFromZeroWithNotice() {
        for (range in listOf(
            "bytes 0-299999/300000", // 起点不是已下载处
            "bytes 120001-299999/300000",
            "bytes 120000-199999/300000", // 没给到末尾
            "bytes 120000-299999/*", // 总长未知
            "bytes 120000-399999/400000", // 与清单大小不符
            "garbage",
            null,
        )) {
            reset()
            seedPartial(120_000)
            seedMeta()
            val d = downloader { _, from ->
                if (from > 0) partial(from).let { Reply(it.head.copy(contentRange = range), it.body) } else ok()
            }
            assertInstallable(d.download(info.copy(size = apkSize)))
            assertEquals(listOf("bytes=120000-", null), requests.map { it.range }, "Content-Range=$range")
            assertEquals(1, restarts, "Content-Range=$range")
            assertEquals(1, bodiesRead, "不符的 206 不读正文：$range")
        }
    }

    @Test
    fun unsatisfiedRangeCompletesOnlyWhenTotalMatches() {
        // 总长等于已下载：已完整，直接校验；错误正文不得写进文件
        seedPartial(apkBytes.size)
        seedMeta()
        assertInstallable(downloader { _, _ -> unsatisfied("bytes */300000") }.download(info.copy(size = apkSize)))
        assertEquals(1, requests.size)
        assertEquals(0, bodiesRead)
        assertEquals(0, restarts)

        for (range in listOf("bytes */200000", "bytes */*", null)) {
            reset()
            seedPartial(apkBytes.size) // 内容完整，仍须以服务端给出的总长为准
            seedMeta()
            assertInstallable(downloader { _, from -> if (from > 0) unsatisfied(range) else ok() }.download(info))
            assertEquals(listOf("bytes=300000-", null), requests.map { it.range }, "Content-Range=$range")
            assertEquals(1, restarts)
        }
    }

    @Test
    fun changedExpectedShaDiscardsPartialAndRestarts() {
        // 同名文件换了内容：元数据里的 sha256 与清单不同，不发续传请求
        seedPartial(120_000)
        seedMeta(sha256 = "0".repeat(64))
        assertInstallable(downloader { _, from -> if (from > 0) partial(from) else ok() }.download(info))
        assertEquals(listOf<String?>(null), requests.map { it.range })
        assertEquals(1, restarts)

        // 换了版本：旧版本的部分文件被清理，同样提示
        for (old in listOf("DSH-Anywhere-1.0.1.apk.part", "DSH-Anywhere-1.0.1.apk.part.resume")) {
            reset()
            File(dir, old).writeBytes(ByteArray(1_000))
            File(dir, "DSH-Anywhere-1.0.1.apk.part.meta").writeText("x")
            assertInstallable(downloader { _, _ -> ok() }.download(info))
            assertEquals(listOf<String?>(null), requests.map { it.range })
            assertEquals(1, restarts, old)
        }

        // 旧版本只剩已装完的包、没有部分文件：不是续传失败，不提示
        reset()
        File(dir, "DSH-Anywhere-1.0.1.apk").writeBytes(ByteArray(1_000))
        assertInstallable(downloader { _, _ -> ok() }.download(info))
        assertEquals(0, restarts)
    }

    @Test
    fun manifestSizeMismatchRestartsFromZeroOnce() {
        val sized = info.copy(size = apkSize + 1)
        // 持有部分文件：丢弃并从头再试一次，仍不符即失败
        seedPartial(120_000)
        seedMeta()
        assertFailsWith<UpdateDownloader.VerificationFailed> {
            downloader { _, from -> if (from > 0) partial(from) else ok() }.download(sized)
        }
        assertEquals(listOf("bytes=120000-", null), requests.map { it.range })
        assertEquals(1, restarts)
        assertEquals(0, bodiesRead, "响应头阶段就该中止")
        assertEmptyDir()

        // 全新下载：一次请求即失败，不重下也不提示
        reset()
        assertFailsWith<UpdateDownloader.VerificationFailed> { downloader { _, _ -> ok() }.download(sized) }
        assertEquals(1, requests.size)
        assertEquals(0, restarts)
        assertEquals(0, bodiesRead)
        assertEmptyDir()

        // 清单大小只约束 APK，不约束 .sha256 资产
        reset()
        val shaText = "${sha256Hex(apkBytes)}  $apkName\n"
        val apk = downloader(shaReply = Reply(StreamHead(200, shaText.length.toLong()), shaText.toByteArray())) { _, _ -> ok() }
            .download(info.copy(manifestSha256 = null, size = apkSize))
        assertContentEquals(apkBytes, apk.readBytes())
        assertEquals(setOf(apkName, "$apkName.sha256"), dir.list()!!.toSet())
    }

    /** 同一实例两个线程同时 [UpdateDownloader.download]：后到者等先到者结束，不再取回、不写同一份 .part
     *  （fix-android-update-concurrent-download；旧代码两个线程各取回一次、同时写 .part）。 */
    @Test
    fun concurrentDownloadsDoNotWriteTheSamePartTwice() {
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val fetches = AtomicInteger()
        val active = AtomicInteger()
        val maxActive = AtomicInteger()
        val d = UpdateDownloader(
            dir,
            streamFetch = { _, _, onHead, _ ->
                fetches.incrementAndGet()
                val now = active.incrementAndGet()
                maxActive.updateAndGet { maxOf(it, now) }
                entered.countDown()
                try {
                    release.await(5, TimeUnit.SECONDS)
                    val sink = onHead(StreamHead(200, apkSize, null, etag, modified))!!
                    sink.write(apkBytes)
                } finally {
                    active.decrementAndGet()
                }
            },
        ) { name -> "https://updates.test/$name" }
        val results = arrayOfNulls<Result<File>>(2)
        val threads = listOf(0, 1).map { i ->
            Thread {
                results[i] = runCatching { d.download(info) }
            }
        }
        threads[0].start()
        assertTrue(entered.await(5, TimeUnit.SECONDS), "线程 A 应已进入取回")
        threads[1].start()
        Thread.sleep(300)
        release.countDown()
        threads.forEach { it.join(10_000) }
        threads.forEachIndexed { i, t -> assertFalse(t.isAlive, "线程 ${'A' + i} 应在 10 秒内结束") }
        assertEquals(1, maxActive.get(), "同一时刻只应有一个线程在取回")
        assertEquals(1, fetches.get(), "正式 APK 已就绪时后到者不应再取回")
        val apks = results.map { it!!.getOrThrow() }
        apks.forEach { assertInstallable(it) }
    }

    @Test
    fun freshShaMismatchStopsAfterOneRestartWithoutLoop() {
        val corrupt = ByteArray(apkBytes.size)
        // 续传后不符 → 从头重下仍不符 → 失败
        seedPartial(120_000)
        seedMeta()
        assertFailsWith<UpdateDownloader.VerificationFailed> {
            downloader { _, from -> if (from > 0) partial(from, body = ByteArray(apkBytes.size - from)) else ok(body = corrupt) }
                .download(info)
        }
        assertEquals(listOf("bytes=120000-", null), requests.map { it.range })
        assertEquals(1, restarts)
        assertEmptyDir()

        // 全新下载不符：一次即失败
        reset()
        assertFailsWith<UpdateDownloader.VerificationFailed> { downloader { _, _ -> ok(body = corrupt) }.download(info) }
        assertEquals(1, requests.size)
        assertEquals(0, restarts)
        assertEmptyDir()
    }

    @Test
    fun legacyPartialWithoutMetaResumesAndVerifies() {
        for (meta in listOf(null, "损坏的元数据")) {
            reset()
            seedPartial(120_000)
            meta?.let { metaFile.writeText(it) }
            assertInstallable(downloader { _, from -> partial(from) }.download(info))
            assertEquals("bytes=120000-", requests.single().range)
            assertEquals(null, requests.single().ifRange, "没有记录校验器就不带 If-Range")
            assertEquals(0, restarts)
        }
    }

    @Test
    fun truncatedBodyKeepsPartialAndResumes() {
        // 服务端正常断流：不抛异常，但正文短于声明
        val d = downloader { n, from ->
            when (n) {
                1 -> ok().cutAt(120_000)
                2 -> partial(from).cutAt(60_000)
                else -> partial(from)
            }
        }
        for (kept in listOf(120_000, 180_000)) {
            val e = assertFailsWith<IOException> { d.download(info) }
            assertFalse(e is UpdateDownloader.VerificationFailed, "中断不是校验失败")
            assertPartial(kept)
        }
        assertInstallable(d.download(info))
        assertEquals(listOf(null, "bytes=120000-", "bytes=180000-"), requests.map { it.range })
        assertEquals(0, restarts)
    }

    @Test
    fun errorResponseKeepsPartialUntouched() {
        for (status in listOf(503, 404)) {
            reset()
            seedPartial(120_000)
            seedMeta()
            val d = downloader { n, from ->
                if (n == 1) Reply(StreamHead(status, 11), "unavailable".toByteArray()) else partial(from)
            }
            val e = assertFailsWith<IOException> { d.download(info) }
            assertFalse(e is UpdateDownloader.VerificationFailed)
            assertPartial(120_000)
            assertEquals(1, requests.size, "不自动重试")
            assertInstallable(d.download(info))
            assertEquals(listOf("bytes=120000-", "bytes=120000-"), requests.map { it.range }, "HTTP $status")
            assertEquals(0, restarts)
        }
    }

    // ---- 假服务端 ----

    private fun ok(etag: String? = this.etag, body: ByteArray = apkBytes) =
        Reply(StreamHead(200, body.size.toLong(), null, etag, modified), body)

    private fun partial(
        from: Int,
        etag: String? = this.etag,
        lastModified: String? = modified,
        body: ByteArray = apkBytes.copyOfRange(from, apkBytes.size),
    ) = Reply(StreamHead(206, body.size.toLong(), "bytes $from-${apkBytes.size - 1}/${apkBytes.size}", etag, lastModified), body)

    private fun unsatisfied(range: String?) = Reply(StreamHead(416, 13, range), "invalid range".toByteArray())

    /** 声明的长度不变，只给前 [n] 字节。 */
    private fun Reply.cutAt(n: Int, fail: IOException? = null) = Reply(head, body.copyOf(n), fail)

    /** 下一次正文写入前执行一次。 */
    private var beforeBody: (() -> Unit)? = null

    /** [reply]：第几次 APK 请求、Range 起点（没有为 0）→ 响应。 */
    private fun downloader(shaReply: Reply? = null, reply: (n: Int, from: Int) -> Reply) = UpdateDownloader(
        dir,
        streamFetch = { url, headers, onHead, onProgress ->
            val h = headers.toMap()
            val r = if (url.endsWith(".sha256")) {
                shaReply ?: error("不该取 .sha256")
            } else {
                requests += Request(h["Range"], h["If-Range"])
                reply(requests.size, h["Range"]?.removePrefix("bytes=")?.removeSuffix("-")?.toInt() ?: 0)
            }
            val sink: OutputStream? = onHead(r.head)
            if (sink != null) {
                if (!url.endsWith(".sha256")) bodiesRead++
                beforeBody?.invoke()
                beforeBody = null
                sink.write(r.body)
                onProgress(r.body.size.toLong(), r.head.contentLength ?: 0L)
                r.fail?.let { throw it }
            }
        },
        onResumeRestart = { restarts++ },
    ) { name -> "https://updates.test/$name" }

    // ---- 磁盘状态 ----

    private fun seedPartial(n: Int) = partFile.writeBytes(apkBytes.copyOf(n))

    private fun seedMeta(sha256: String = sha256Hex(apkBytes), etag: String? = this.etag) =
        metaFile.writeText(listOf(sha256, "", etag.orEmpty(), modified).joinToString("\n"))

    private fun reset() {
        dir.listFiles()!!.forEach { it.delete() }
        requests.clear()
        restarts = 0
        bodiesRead = 0
    }

    private fun assertPartial(n: Int) = assertContentEquals(apkBytes.copyOf(n), partFile.readBytes(), "已下载部分应原样保留")

    private fun assertInstallable(apk: File) {
        assertContentEquals(apkBytes, apk.readBytes())
        assertEquals(setOf(apkName), dir.list()!!.toSet(), "校验通过后只留正式 APK")
    }

    private fun assertEmptyDir() = assertEquals(emptyList(), dir.list()!!.toList(), "校验失败后不留任何文件")

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}
