package work.keepwriting.dshanywhere

import work.keepwriting.core.ChatReadingAnchor
import java.io.File
import java.util.concurrent.Executors

/**
 * 阅读位置的持久化（reading-position-persistence）：应用私有文件 read-anchors.json（独立状态文件，编解码在 core 的
 * [ChatReadingAnchor]）。只存会话种类 / id、稳定行键与像素偏移，不含消息正文。读容错（缺失或损坏视为空）、原子写
 * （临时文件落盘后改名，写失败置脏、下次写入时重写全量），键按源隔离。内存表在锁内改、整份文本在锁内生成，
 * 落盘在专用单线程写线程（调用方多为状态 executor）。
 */
class ReadingAnchorStore(dir: File) {
    private val file = File(dir, "read-anchors.json")
    private val writer = Executors.newSingleThreadExecutor { r -> Thread(r, "read-anchors-writer").apply { isDaemon = true } }
    private val lock = Any()
    private val anchors = LinkedHashMap<String, ChatReadingAnchor.Anchor>()

    @Volatile
    private var dirty = false

    init {
        anchors.putAll(ChatReadingAnchor.decode(loadText()))
    }

    /** 某源某会话上次离开时的阅读位置；没有返回 null。 */
    fun load(origin: String?, chatKind: String, chatId: String): ChatReadingAnchor.Anchor? = synchronized(lock) {
        anchors[ChatReadingAnchor.keyOf(origin, chatKind, chatId)]?.takeIf { it.chatKind == chatKind && it.chatId == chatId }
    }

    /** 记录某会话离开时的阅读位置（整份重写，投写线程）。 */
    fun save(origin: String?, anchor: ChatReadingAnchor.Anchor) {
        val text = synchronized(lock) {
            anchors[ChatReadingAnchor.keyOf(origin, anchor.chatKind, anchor.chatId)] = anchor
            ChatReadingAnchor.encode(anchors)
        }
        writer.execute { write(text) }
    }

    /**
     * 清掉不是 [current] 源的全部记录（换源后旧源的阅读位置没有意义）。
     * 保存/读取用的源键是 harness 的 host:port（ChatController 的 hostOf），而外壳传入的 [current] 是
     * scheme://host:port（OfflineCache.originOf）：两种写法都算当前源，避免启动同步把当前源的锚点误清
     * （all-platform-chat-cache-first：冷启动缓存上屏后要按持久化锚点恢复位置）。
     */
    fun purgeOtherOrigins(current: String?) {
        val origins = if (current == null) listOf("") else listOf(current, current.substringAfter("://", current)).distinct()
        val prefixes = origins.map { "$it|" }
        val text = synchronized(lock) {
            anchors.entries.removeAll { (key, _) -> prefixes.none { key.startsWith(it) } }
            ChatReadingAnchor.encode(anchors)
        }
        writer.execute { write(text) }
    }

    /** 全部清掉（用户清除离线缓存时；阅读位置指向的缓存页已经没有了）。 */
    fun clearAll() {
        val text = synchronized(lock) {
            anchors.clear()
            ChatReadingAnchor.encode(anchors)
        }
        writer.execute { write(text) }
    }

    /** 记录数（诊断用）。 */
    fun size(): Int = synchronized(lock) { anchors.size }

    /** 等已排队的写盘全部落盘（测试用：单线程 FIFO，投一个空任务并等它完成；不改任何读写行为）。 */
    internal fun awaitWrites() { writer.submit {}.get() }

    private fun loadText(): String = try {
        if (file.isFile) file.readText(Charsets.UTF_8) else ""
    } catch (_: Exception) {
        ""
    }

    private fun write(text: String) {
        val tmp = File(file.parentFile, "${file.name}.tmp")
        dirty = try {
            java.io.FileOutputStream(tmp).use { out ->
                out.write(text.toByteArray(Charsets.UTF_8))
                out.fd.sync() // 落盘后再改名：断电时不留下空文件
            }
            !tmp.renameTo(file)
        } catch (_: Exception) {
            true
        }
    }
}
