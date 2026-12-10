package work.keepwriting.core

/**
 * 发送箱（dsbot-outbox-retry）：按聊天保存尚未被服务端确认的本地消息行（发送中 / 未发送），
 * 服务端出现对应用户行后移除。只学上游手机端 outbox 的行为；只在内存、不自动重发。
 * 离线排队（chat-offline-send-queue）的行不在发送箱里，由 SendQueue 保存，显示时映射成 [Entry]（状态 [State.QUEUED]）。
 * 非线程安全：由调用方的单线程 executor 收敛。
 */
class Outbox {
    /**
     * SENDING：请求在途；SENT：请求成功、等服务端用户行出现；FAILED：请求失败、等用户重试或删除。
     * QUEUED：离线排队——请求从未发出，联网后自动补发（只用于 SendQueue 的行）。
     */
    enum class State { QUEUED, SENDING, SENT, FAILED }

    /**
     * 本地行：[text] 为实际提交的文本（对账用），[display] 为显示文本（含附件名），[receipts] 为旧版附件
     * 回执（重试时原样重发），[window] 为发送时该聊天已知的最大顺序值（私聊为 seq，群聊为服务端 time）——
     * 只有顺序值更大的服务端行才能确认它。[stagedImages]/[stagedFiles] 为 0.4.3 暂存附件 id，
     * [requestId] 为单条发送固定的去重 id（手动重试原样复用），[useBotSend] 标记经 POST /api/bot send 提交。
     */
    data class Entry(
        val id: Long,
        val chatKey: String,
        val text: String,
        val display: String,
        val receipts: List<String>,
        val state: State,
        val window: Long,
        val stagedImages: List<String> = emptyList(),
        val stagedFiles: List<String> = emptyList(),
        val requestId: String? = null,
        val useBotSend: Boolean = false,
        val mode: String? = null,
    )

    /** 服务端用户行：order 为顺序值（私聊 seq、群聊服务端 time），为空时无法判断先后，不参与对账。 */
    data class UserRow(val order: Long?, val text: String)

    private val byChat = LinkedHashMap<String, MutableList<Entry>>()
    private var nextId = 1L

    /**
     * 预留一个显示顺序号（chat-offline-send-queue）：离线排队的行借它作为界面上的行号，
     * 与本聊天的内存发送箱行共用同一个计数器，合并显示时按行号排序就是真实先后。
     */
    fun reserveId(): Long = nextId++

    /** 让后续行号都大于 [id]：进程重启后内存计数器从头开始，而队列里可能还留着上次运行的行号。 */
    fun reserveUpTo(id: Long) {
        if (nextId <= id) nextId = id + 1
    }

    /** 把一条已经带着行号的行原样放回发送箱（离线队列里的未发送消息点按重试时，从队列移进这里）。 */
    fun restore(entry: Entry): Entry {
        reserveUpTo(entry.id)
        byChat.getOrPut(entry.chatKey) { mutableListOf() }.add(entry)
        return entry
    }

    fun add(
        chatKey: String,
        text: String,
        display: String,
        receipts: List<String>,
        window: Long,
        stagedImages: List<String> = emptyList(),
        stagedFiles: List<String> = emptyList(),
        requestId: String? = null,
        useBotSend: Boolean = false,
        mode: String? = null,
    ): Entry {
        val e = Entry(
            id = nextId++,
            chatKey = chatKey,
            text = text,
            display = display,
            receipts = receipts,
            state = State.SENDING,
            window = window,
            stagedImages = stagedImages,
            stagedFiles = stagedFiles,
            requestId = requestId,
            useBotSend = useBotSend,
            mode = mode,
        )
        byChat.getOrPut(chatKey) { mutableListOf() }.add(e)
        return e
    }

    fun entries(chatKey: String): List<Entry> = byChat[chatKey]?.toList() ?: emptyList()

    fun get(id: Long): Entry? = byChat.values.asSequence().flatten().firstOrNull { it.id == id }

    /** 改状态（重试置回 SENDING、失败置 FAILED）；条目已被对账移除时返回 null。 */
    fun setState(id: Long, state: State): Entry? {
        for (list in byChat.values) {
            val i = list.indexOfFirst { it.id == id }
            if (i >= 0) {
                val updated = list[i].copy(state = state)
                list[i] = updated
                return updated
            }
        }
        return null
    }

    fun remove(id: Long): Boolean {
        for ((key, list) in byChat) {
            if (list.removeAll { it.id == id }) {
                if (list.isEmpty()) byChat.remove(key)
                return true
            }
        }
        return false
    }

    /**
     * 对账：为本地行在 [userRows] 中找第一条顺序值非空、大于其窗口、未被占用、规范化文本相同的服务端行，
     * 找到即移除该本地行；分两轮——先让发送中/已发送的行按发送顺序匹配，剩余的服务端行再给未发送的行
     * （未发送但实际已送达的也要消掉，免得重试重复；又不能让一条真失败的行抢走后来同文本发送的确认）。
     * 排队中的行不参与对账（请求从未发出，不可能已被确认）。返回被移除的 id。
     */
    fun reconcile(chatKey: String, userRows: List<UserRow>): List<Long> {
        val list = byChat[chatKey] ?: return emptyList()
        val eligible = list.filter { it.state != State.QUEUED }
        val hit = matchPending(eligible.map { Pending(it.text, it.window, it.state == State.FAILED) }, userRows)
        val gone = HashSet<Long>()
        for (i in eligible.indices) {
            if (hit[i]) gone.add(eligible[i].id)
        }
        if (gone.isEmpty()) return emptyList()
        list.removeAll { it.id in gone }
        if (list.isEmpty()) byChat.remove(chatKey)
        return eligible.map { it.id }.filter { it in gone }
    }

    /** 对账用的一条本地消息：[failed] 为 true 表示请求已经发出且失败，留到第二轮才参与匹配。 */
    data class Pending(val text: String, val window: Long, val failed: Boolean)

    companion object {
        private val SPACES = Regex("\\s+")

        /** 去空白比较：折叠连续空白、去首尾。 */
        fun normalize(text: String): String = text.replace(SPACES, " ").trim()

        /**
         * 两轮对账的匹配规则（单一实现，内存发送箱与离线队列共用，见 [reconcile]）：
         * 第一轮按 [pending] 的顺序匹配非失败行，第二轮用剩余的服务端行匹配失败行。
         * 返回与 [pending] 等长的数组，true 表示该行被服务端确认。
         */
        fun matchPending(pending: List<Pending>, userRows: List<UserRow>): BooleanArray {
            val hit = BooleanArray(pending.size)
            val used = HashSet<Int>()
            for (matchFailed in booleanArrayOf(false, true)) {
                for (i in pending.indices) {
                    if (pending[i].failed != matchFailed) continue
                    val want = normalize(pending[i].text)
                    val found = userRows.indices.firstOrNull { j ->
                        val order = userRows[j].order
                        j !in used && order != null && order > pending[i].window && normalize(userRows[j].text) == want
                    } ?: continue
                    used.add(found)
                    hit[i] = true
                }
            }
            return hit
        }
    }
}

/** 照片压缩的尺寸换算（dsbot-outbox-retry）：长边超过上限时等比缩小，否则不处理（不放大）。 */
object ImageSizing {
    const val MAX_EDGE = 2048

    /** 缩小后的 (宽, 高)；不需要缩小或尺寸无效时返回 null。 */
    fun target(width: Int, height: Int, maxEdge: Int = MAX_EDGE): Pair<Int, Int>? {
        if (width <= 0 || height <= 0 || maxEdge <= 0) return null
        val long = maxOf(width, height)
        if (long <= maxEdge) return null
        val scale = maxEdge.toDouble() / long
        val w = maxOf(1, Math.round(width * scale).toInt())
        val h = maxOf(1, Math.round(height * scale).toInt())
        return if (width >= height) maxEdge to h else w to maxEdge
    }

    /** 解码时的 2 的幂次采样率：在不低于目标尺寸的前提下尽量降低内存。 */
    fun sampleSize(width: Int, height: Int, maxEdge: Int = MAX_EDGE): Int {
        var sample = 1
        val long = maxOf(width, height)
        while (long / (sample * 2) >= maxEdge) sample *= 2
        return sample
    }
}
