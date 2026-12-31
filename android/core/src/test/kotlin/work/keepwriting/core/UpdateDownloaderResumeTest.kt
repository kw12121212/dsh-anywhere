package work.keepwriting.core

import java.io.File
import java.io.IOException
import java.net.SocketException
import java.nio.file.Files
import java.security.MessageDigest
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

/**
 * 更新包流式续传（fix-android-update-resume）：假取回模拟熄屏断网、续传再次中断与损坏的
 * 部分文件，按磁盘内容、请求起点与抛出的异常断言。
 */
// [req:android-app#update-download-resume]
class UpdateDownloaderResumeTest {
    private val dir: File = Files.createTempDirectory("updates-resume").toFile()
    private val version = "1.0.2"
    private val apkName = "DSH-Anywhere-$version.apk"
    private val apkBytes = ByteArray(300_000) { (it * 31 + 7).toByte() }
    private val info = UpdateCheck.UpdateInfo(
        version, apkName, "$apkName.sha256", VersionSpec.versionCode(version), manifestSha256 = sha256Hex(apkBytes),
    )

    @AfterTest
    fun tearDown() {
        dir.deleteRecursively()
    }

    @Test
    fun interruptedResumeKeepsPartialAndNextDownloadResumes() {
        val froms = mutableListOf<Long>()
        val d = UpdateDownloader(
            dir,
            streamFetch = { _, rangeFrom, sink, _ ->
                froms += rangeFrom
                val from = rangeFrom.toInt()
                val stopAt = when (froms.size) {
                    1 -> 120_000
                    2 -> 180_000
                    else -> apkBytes.size
                }
                sink.write(apkBytes, from, stopAt - from)
                if (stopAt < apkBytes.size) throw SocketException("Software caused connection abort")
                (if (from > 0) 206 else 200) to (stopAt - from).toLong()
            },
        ) { name -> "https://updates.test/$name" }
        assertFailsWith<IOException> { d.download(info) }
        assertFailsWith<IOException> { d.download(info) }
        val apk = d.download(info)
        assertContentEquals(apkBytes, apk.readBytes())
        assertEquals(listOf(0L, 120_000L, 180_000L), froms, "每次都应从已下载处续传")
    }

    @Test
    fun resumedShaMismatchRetriesFromZeroOnce() {
        File(dir, apkName + UpdateDownloader.PART_SUFFIX).writeBytes(apkBytes.copyOfRange(0, 120_000))
        val froms = mutableListOf<Long>()
        val d = UpdateDownloader(
            dir,
            streamFetch = { _, rangeFrom, sink, _ ->
                froms += rangeFrom
                val body = if (rangeFrom > 0) ByteArray(apkBytes.size - rangeFrom.toInt()) else apkBytes
                sink.write(body)
                (if (rangeFrom > 0) 206 else 200) to body.size.toLong()
            },
        ) { name -> "https://updates.test/$name" }
        val apk = d.download(info)
        assertContentEquals(apkBytes, apk.readBytes())
        assertEquals(listOf(120_000L, 0L), froms, "续传拼出的包校验不符时从头重下一次")
    }

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}
