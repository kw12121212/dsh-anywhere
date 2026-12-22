package work.keepwriting.dshanywhere

import java.io.File
import java.security.MessageDigest
import java.util.concurrent.ThreadLocalRandom

/**
 * 离线附件/录音的暂存目录（offline-media-outbox）：队列行只记文件名与字节数，媒体字节本身放在应用私有目录
 * `filesDir/offline-outbox/<源哈希>/` 下的独立文件里（不存 SQLite、不进离线缓存库、不随清除缓存删除）。
 * 按源分组：目录名是 harness 源（origin）的 sha256 十六进制前 16 位，换源时整目录清除。
 * 安全与隐私：只在应用私有目录、allowBackup=false；文件内容与文件名不写日志、不进诊断；
 * 读文件前校验文件名不含路径分隔符，数据库被改坏也不会读到目录之外。
 * 所有方法都是同步文件操作，由调用方在进程级写线程（AppGraph.offlineWriter）上调用；文件操作失败不外抛（[stage] 返回 null）。
 */
class OfflineMediaStore(private val root: File) {

    /** 暂存一段媒体字节：先写同目录临时文件再原子改名，返回暂存文件名；任何一步失败返回 null（临时文件清理掉）。 */
    fun stage(origin: String, bytes: ByteArray, ext: String): String? {
        val dir = dirOf(origin)
        var tmp: File? = null
        return try {
            if (!dir.exists() && !dir.mkdirs()) return null
            val name = newFileName(ext)
            val target = File(dir, name)
            if (target.exists()) return null
            val staged = File(dir, "$name.tmp")
            tmp = staged
            staged.outputStream().use { it.write(bytes) }
            if (!staged.renameTo(target)) return null
            tmp = null
            name
        } catch (_: Exception) {
            null
        } finally {
            tmp?.delete()
        }
    }

    /** 暂存文件；[fileName] 含路径分隔符或指向上级时返回一个不存在的文件，调用方按「文件缺失」处理。 */
    fun file(origin: String, fileName: String): File {
        val safe = fileName.isNotBlank() && fileName != "." && fileName != ".." &&
            fileName.indexOf('/') < 0 && fileName.indexOf('\\') < 0
        return File(dirOf(origin), if (safe) fileName else ".missing")
    }

    fun delete(origin: String, fileName: String) {
        file(origin, fileName).delete()
    }

    /** 清空该源的全部暂存文件（换源用）。会连在途上传正在读的文件一起删，设置页清除不得用它（改用 [sweep]）。 */
    fun deleteAll(origin: String) {
        val dir = dirOf(origin)
        dir.listFiles()?.forEach { it.delete() }
        dir.delete()
    }

    /** 孤儿清理：删除该源目录里不在 [referenced] 里的文件（启动时以队列快照为参照；设置页清除以剩余行为参照）。 */
    fun sweep(origin: String, referenced: Set<String>) {
        dirOf(origin).listFiles()?.forEach { if (it.name !in referenced) it.delete() }
    }

    /** 该源目录下暂存文件的字节合计（设置页占用显示用）。 */
    fun usedBytes(origin: String): Long = dirOf(origin).listFiles()?.sumOf { it.length() } ?: 0L

    private fun dirOf(origin: String): File = File(File(root, DIRECTORY), hashOf(origin))

    private fun newFileName(ext: String): String {
        val suffix = ext.filter { it.isLetterOrDigit() }.lowercase().take(8).ifEmpty { "bin" }
        return "${System.currentTimeMillis()}-${Integer.toHexString(ThreadLocalRandom.current().nextInt())}.$suffix"
    }

    companion object {
        const val DIRECTORY = "offline-outbox"

        /** 源 → 目录名：sha256 十六进制前 16 位，稳定且不含路径字符。 */
        fun hashOf(origin: String): String =
            MessageDigest.getInstance("SHA-256").digest(origin.toByteArray(Charsets.UTF_8))
                .joinToString("") { "%02x".format(it) }.take(16)
    }
}
