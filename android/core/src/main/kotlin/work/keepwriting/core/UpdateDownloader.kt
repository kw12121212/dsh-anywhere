package work.keepwriting.core

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.OutputStream
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * 流式取回：GET url（带给定请求头），先把响应头交给 onHead，再把响应体写进它返回的流；
 * 返回 null 则断开、不读正文。onProgress 按 (本次响应已写字节, 响应体总长，未知为 0) 回调。
 */
typealias UpdateStreamFetch = (
    url: String,
    headers: List<Pair<String, String>>,
    onHead: (StreamHead) -> OutputStream?,
    onProgress: (written: Long, total: Long) -> Unit,
) -> Unit

/**
 * 更新包下载与校验（android-self-update）：断点续传下载 APK 与同名 .sha256 到
 * [dir]，恒时比对校验。资产地址由 [assetUrl] 按资产名给出（生产为 GitHub Release
 * 下载地址，JUnit 为本地 HttpServer）。
 *
 * 磁盘约定（fix-android-update-lifecycle）：APK 先写 <apk>.part，校验通过才改名为
 * 正式 <apk>——正式文件存在即「已校验可安装」，进程被杀、界面重建与再次检查都据此
 * 恢复；中途被杀只留下 .part，下次续传（或 416 已完整）后重新校验。
 *
 * 流式续传（fix-android-update-resume）：写正文前先看响应头——206 与已下载部分对得上才
 * 追加，200 直接用本次正文重写，其余错误响应不碰 .part。<apk>.part.meta 记下这份 .part
 * 对应的 sha256 与服务端校验器。旧的部分字节用不上时从头重下，每次 [download] 至多一次，
 * 并经 [onResumeRestart] 告知；从 0 开始的下载校验失败不重下。
 */
class UpdateDownloader(
    private val dir: File,
    /** 流式取回（生产必传：自托管源的 ts.net 主机名要把解析交给代理侧，
     *  Android HttpURLConnection 会先本地解析）；null 时直接用 HttpURLConnection。 */
    private val streamFetch: UpdateStreamFetch? = null,
    /** 已下载的部分作废、改为从头下载时回调（下载线程上，每次 [download] 至多一次）。 */
    private val onResumeRestart: () -> Unit = {},
    private val assetUrl: (name: String) -> String,
) {
    /** 校验失败（不一致、.sha256 缺失或格式不符）：已下载文件已删除。 */
    class VerificationFailed : IOException("sha256 mismatch")

    /** 资产请求得到非 200/206 状态。 */
    private class HttpStatus(val code: Int) : IOException("HTTP $code")

    /** 下载并校验 [info] 的 APK；成功返回已校验的 APK 文件（已校验过则直接返回）。
     *  同一实例同一时刻只跑一个下载：并发调用串行化，后到者进入时正式 APK 已就绪则直接返回，
     *  不再取回、不与前者同写一份 .part（fix-android-update-concurrent-download）。 */
    @Synchronized
    fun download(info: UpdateCheck.UpdateInfo, onProgress: (done: Long, total: Long) -> Unit = { _, _ -> }): File {
        dir.mkdirs()
        val apkFile = File(dir, info.apkAsset)
        val partFile = File(dir, info.apkAsset + PART_SUFFIX)
        val metaFile = File(dir, info.apkAsset + META_SUFFIX)
        val shaFile = File(dir, info.sha256Asset)
        adoptLegacyPartial(partFile)
        // 新下载开始前清理其他版本的残留（本版本的续传进度与已校验包保留）。
        val keep = setOf(apkFile.name, partFile.name, metaFile.name, shaFile.name)
        var droppedOldPartial = false
        dir.listFiles()?.filter { it.name !in keep }?.forEach {
            if (PARTIAL_NAME.matches(it.name) && it.length() > 0) droppedOldPartial = true
            it.deleteRecursively()
        }
        if (apkFile.isFile) return apkFile

        fun discardAll(): Nothing {
            partFile.delete()
            metaFile.delete()
            shaFile.delete()
            throw VerificationFailed()
        }
        // 期望 sha256 的两个来源：自托管清单直接给出；GitHub 模式抓 .sha256 资产
        //（体积很小，每次全新获取，不续传——已完整时续传请求只会得到 416）。
        val expected = info.manifestSha256 ?: run {
            shaFile.delete()
            try {
                fetchSha256(info.sha256Asset, shaFile)
            } catch (e: HttpStatus) {
                // Release 缺 .sha256：无从校验，删除已下载部分并按校验失败处理。
                if (e.code != 404) throw e
                discardAll()
            }
            UpdateCheck.parseSha256(shaFile.readText()) ?: discardAll()
        }
        val verified = if (streamFetch != null) {
            // 换了版本：旧版本的部分文件已清掉，本次从头下载。
            if (droppedOldPartial && partFile.length() == 0L) onResumeRestart()
            fetchApkStreamed(streamFetch, assetUrl(info.apkAsset), partFile, metaFile, expected, info.size, onProgress)
        } else {
            fetch(info.apkAsset, partFile, resume = true, onProgress = onProgress)
            matches(partFile, expected, info.size)
        }
        if (!verified) discardAll()
        if (!partFile.renameTo(apkFile)) throw IOException("rename failed")
        metaFile.delete()
        return apkFile
    }

    /** 旧版本续传时把 .part 改名为 .part.resume，中断后就留在那里：并回 .part（两者并存取较长者）。 */
    private fun adoptLegacyPartial(partFile: File) {
        val legacy = File(partFile.path + LEGACY_RESUME_SUFFIX)
        if (legacy.isFile && legacy.length() > partFile.length()) legacy.renameTo(partFile)
        legacy.delete()
    }

    /** 期望 sha256 与文件内容恒时比对；已知大小时一并核对。 */
    private fun matches(file: File, expected: String, size: Long?): Boolean {
        if (size != null && file.length() != size) return false
        val actual = sha256Of(file) ?: return false
        return MessageDigest.isEqual(expected.toByteArray(), actual.toByteArray())
    }

    /**
     * 恢复已校验的更新包：返回版本高于 [currentVersionCode] 的正式 APK（版本，文件）；
     * 版本不高于本机的正式 APK（已安装完成）连同其 .part/.sha256 一并删除。
     */
    fun readyApk(currentVersionCode: Int): Pair<String, File>? {
        var ready: Pair<String, File>? = null
        for (f in dir.listFiles().orEmpty()) {
            val version = APK_NAME.matchEntire(f.name)?.groupValues?.get(1) ?: continue
            val code = UpdateCheck.versionCodeOf(version) ?: continue
            if (code <= currentVersionCode) {
                dir.listFiles().orEmpty().filter { it.name.startsWith(f.name) }.forEach { it.delete() }
            } else if (f.isFile && (ready == null || code > UpdateCheck.versionCodeOf(ready.first)!!)) {
                ready = version to f
            }
        }
        return ready
    }

    /** 下载资产到 [target]；[resume] 时对已有部分带 Range 续传：206 追加、200 重写、416 视为已完整。 */
    private fun fetch(name: String, target: File, resume: Boolean, onProgress: (Long, Long) -> Unit = { _, _ -> }) {
        val conn = URL(assetUrl(name)).openConnection() as HttpURLConnection
        conn.connectTimeout = 30_000
        conn.readTimeout = 30_000
        try {
            val existing = if (resume && target.isFile) target.length() else 0L
            if (existing > 0) conn.setRequestProperty("Range", "bytes=$existing-")
            val code = conn.responseCode
            // 起点越界：服务器上的文件不比已下载部分更长，即已下载完整，交给校验判定。
            if (existing > 0 && code == 416) return
            if (code != 200 && code != 206) throw HttpStatus(code)
            val resumeFrom = if (code == 206) existing else 0L
            val total = (conn.contentLengthLong.takeIf { it > 0 } ?: 0L) + resumeFrom
            RandomAccessFile(target, "rw").use { out ->
                if (resumeFrom == 0L) out.setLength(0) // 服务器忽略 Range：从零重写并截断旧尾部
                out.seek(resumeFrom)
                conn.inputStream.use { input ->
                    val buf = ByteArray(64 * 1024)
                    var done = resumeFrom
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        done += n
                        onProgress(done, total)
                    }
                }
            }
        } finally {
            conn.disconnect()
        }
    }

    /** .sha256 资产：每次全新获取，不续传，也不受清单 size 约束。 */
    private fun fetchSha256(name: String, target: File) {
        val fetch = streamFetch ?: return fetch(name, target, resume = false)
        var status = 0
        stream(fetch, assetUrl(name), emptyList(), target) { head ->
            status = head.status
            if (head.status == 200) Write(from = 0, end = head.contentLength) else null
        }
        if (status != 200) throw HttpStatus(status)
    }

    /**
     * 取回 APK 到 [part] 并校验，返回是否通过。用到旧的部分字节而对不上时丢弃并从头再下
     * 一次；第二次从 0 开始，不会再重下。网络中断与 HTTP 错误直接抛出，[part] 留给下次续传。
     */
    private fun fetchApkStreamed(
        fetch: UpdateStreamFetch, url: String, part: File, meta: File,
        expected: String, size: Long?, onProgress: (Long, Long) -> Unit,
    ): Boolean {
        fun restart() {
            part.delete()
            meta.delete()
            onResumeRestart()
        }
        val saved = PartMeta.read(meta)
        if (part.length() > 0 && saved != null && saved.sha256 != expected) restart()
        while (true) {
            val existing = part.length()
            val verdict = requestApk(fetch, url, part, meta, expected, size, onProgress)
            if (verdict !is Reject && matches(part, expected, size)) return true
            // 从 0 下载的，或本次已用 200 的正文重写过的，不再重下。
            if (existing == 0L || verdict is Rewrite) return false
            restart()
        }
    }

    /** 发一次 APK 请求，按响应头决定正文去向；返回该决定（错误状态抛 [HttpStatus]）。 */
    private fun requestApk(
        fetch: UpdateStreamFetch, url: String, part: File, meta: File,
        expected: String, size: Long?, onProgress: (Long, Long) -> Unit,
    ): Verdict {
        val existing = part.length()
        val saved = if (existing > 0) PartMeta.read(meta) else null
        val headers = buildList {
            if (existing > 0) {
                add("Range" to "bytes=$existing-")
                (saved?.etag ?: saved?.lastModified)?.let { add("If-Range" to it) }
            }
        }
        var verdict: Verdict = Reject
        stream(fetch, url, headers, part, onProgress) { head ->
            val v = judge(head, existing, saved, size)
            verdict = v
            when (v) {
                is Rewrite -> {
                    // 先截断再记新校验器：中途被杀不会留下「旧字节配新 ETag」。
                    FileOutputStream(part).close()
                    PartMeta(expected, size, strongEtag(head.etag), head.lastModified).write(meta)
                    if (existing > 0) onResumeRestart()
                    Write(from = 0, end = head.contentLength ?: size)
                }
                is Append -> {
                    if (saved == null) PartMeta(expected, size, strongEtag(head.etag), head.lastModified).write(meta)
                    Write(from = existing, end = v.total)
                }
                else -> null
            }
        }
        (verdict as? Failed)?.let { throw HttpStatus(it.status) }
        return verdict
    }

    /** 响应头对已下载的 [existing] 字节意味着什么。 */
    private sealed interface Verdict

    /** 200：用本次正文从 0 重写。 */
    private data object Rewrite : Verdict

    /** 206 且与已下载部分衔接：追加到 [total] 字节。 */
    private class Append(val total: Long) : Verdict

    /** 416 且总长等于已下载字节：已完整。 */
    private data object Complete : Verdict

    /** 与已下载部分或清单大小对不上。 */
    private data object Reject : Verdict

    /** 其它状态：与已下载部分无关的错误。 */
    private class Failed(val status: Int) : Verdict

    private fun judge(head: StreamHead, existing: Long, saved: PartMeta?, size: Long?): Verdict = when {
        head.status == 200 ->
            if (size != null && head.contentLength != null && head.contentLength != size) Reject else Rewrite
        existing > 0 && head.status == 206 -> {
            val m = head.contentRange?.let { CONTENT_RANGE.matchEntire(it.trim()) }
            val (start, end, total) = m?.groupValues?.drop(1)?.map { it.toLongOrNull() } ?: listOf(null, null, null)
            if (start == existing && end != null && total != null && end >= start && end + 1 == total &&
                (size == null || total == size) && sameFile(head, saved)
            ) Append(total) else Reject
        }
        existing > 0 && head.status == 416 -> {
            val total = head.contentRange?.let { UNSATISFIED_RANGE.matchEntire(it.trim()) }?.groupValues?.get(1)?.toLongOrNull()
            if (total == existing && (size == null || total == size)) Complete else Reject
        }
        else -> Failed(head.status)
    }

    /** 206 的校验器与已记录的一致：强 ETag 必须相同；Last-Modified 可以合法省略，给出时须相同。 */
    private fun sameFile(head: StreamHead, saved: PartMeta?): Boolean = when {
        saved == null -> true
        saved.etag != null -> strongEtag(head.etag) == saved.etag
        saved.lastModified != null -> head.lastModified == null || head.lastModified == saved.lastModified
        else -> true
    }

    /** 正文从 [from] 写起，写完文件应有 [end] 字节（未知为 null）。 */
    private class Write(val from: Long, val end: Long?)

    /** 一次流式取回：[plan] 按响应头决定写不写、从哪写起；正文短于声明按中断抛出，已写部分保留。 */
    private fun stream(
        fetch: UpdateStreamFetch, url: String, headers: List<Pair<String, String>>, target: File,
        onProgress: (Long, Long) -> Unit = { _, _ -> },
        plan: (StreamHead) -> Write?,
    ) {
        var write: Write? = null
        var out: OutputStream? = null
        try {
            fetch(url, headers, { head ->
                write = plan(head)
                write?.let { FileOutputStream(target, true).also { o -> out = o } }
            }) { written, total ->
                val from = write?.from ?: 0L
                onProgress(from + written, if (total > 0) from + total else 0L)
            }
        } finally {
            out?.close()
        }
        val end = write?.end ?: return
        if (target.length() < end) throw IOException("response body ended early")
    }

    /** .part 的来历：它要凑成的 sha256、清单大小，以及服务端给它的校验器。 */
    private class PartMeta(val sha256: String, val size: Long?, val etag: String?, val lastModified: String?) {
        /** 原子替换：先写临时文件再改名。 */
        fun write(file: File) {
            val tmp = File(file.path + ".tmp")
            tmp.writeText(listOf(sha256, size?.toString().orEmpty(), etag.orEmpty(), lastModified.orEmpty()).joinToString("\n"))
            if (!tmp.renameTo(file)) throw IOException("meta rename failed")
        }

        companion object {
            /** 缺失或损坏返回 null，按没有记录处理。 */
            fun read(file: File): PartMeta? {
                val lines = try {
                    file.readText().split('\n')
                } catch (_: IOException) {
                    return null
                }
                if (lines.size != 4) return null
                val sha = UpdateCheck.parseSha256(lines[0]) ?: return null
                return PartMeta(sha, lines[1].toLongOrNull(), strongEtag(lines[2]), lines[3].ifEmpty { null })
            }
        }
    }

    private fun sha256Of(f: File): String? = try {
        val md = MessageDigest.getInstance("SHA-256")
        f.inputStream().use { input ->
            val buf = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                md.update(buf, 0, n)
            }
        }
        md.digest().joinToString("") { "%02x".format(it) }
    } catch (_: Exception) {
        null
    }

    companion object {
        const val PART_SUFFIX = ".part"
        const val META_SUFFIX = ".part.meta"
        private const val LEGACY_RESUME_SUFFIX = ".resume"
        private val PARTIAL_NAME = Regex("""^DSH-Anywhere-\d+\.\d+\.\d+\.apk\.part(\.resume)?$""")

        /** 206 的 Content-Range（总长未知的写法不认）与 416 的 Content-Range。 */
        private val CONTENT_RANGE = Regex("""^bytes (\d+)-(\d+)/(\d+)$""")
        private val UNSATISFIED_RANGE = Regex("""^bytes \*/(\d+)$""")

        private val APK_NAME = Regex("""^DSH-Anywhere-(\d+\.\d+\.\d+)\.apk$""")

        /** 强 ETag 原样返回；弱 ETag（W/）证明不了内容未变，视为没有。 */
        private fun strongEtag(value: String?): String? =
            value?.trim()?.takeIf { it.length >= 2 && it.startsWith('"') && it.endsWith('"') }
    }
}
