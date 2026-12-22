package work.keepwriting.core

/**
 * 离线发送队列（chat-offline-send-queue）：客户端处于离线查看时发送的文字消息不立即发出，按 harness 源排在这里，
 * 恢复在线后按先后自动补发。只有请求从未发出的消息才会进队列——已经发出后失败的行不会回到队列，更不会被自动重发
 * （那是内存发送箱的事，见 [Outbox]）。
 * 规则：
 * - 行有四种状态：排队 [State.QUEUED]（请求从未发出）、发送中 [State.SENDING]（补发在途）、已发送 [State.SENT]
 *   （服务器已受理，等服务端消息对账后移除）、未发送 [State.FAILED]（补发被拒绝或网络失败，等用户重试或删除）。
 * - 认领（[claimNext]）总是取最早的排队行并先记为发送中，再由调用方发请求。
 * - 启动恢复（第一次 [activate] 时读库）：上次遗留的发送中转未发送——结果未知，不自动重发；已发送的行直接删除。
 * - 每个源的排队、发送中与未发送合计不超过上限，已发送待确认的不计入。
 * - 换源（[activate] 到另一个源）清除其它源的行。
 * - 离线附件与离线录音（offline-media-outbox）随行排队：行记媒体清单（[Row.media]，字节在私有暂存文件里），语音行带
 *   [Row.voicePending] 待转写标记；每源媒体字节合计不超过 [MEDIA_QUEUE_MAX_BYTES]，与条数上限同时生效。
 * 存储的任何异常都不外抛：写失败的行只在本次进程内保留（[storageFailed] 置位），读失败当作没有队列。
 * 非线程安全：所有方法由调用方在单一线程上收敛（:app 在进程级写线程上调用）；其它线程只读 [snapshot] 等只读属性。
 */
class SendQueue(
    private val store: Store,
    private val maxPending: Int = MAX_PENDING,
    private val now: () -> Long = { System.currentTimeMillis() },
) {
    enum class State { QUEUED, SENDING, SENT, FAILED }

    /**
     * 发送通道：BOT_SEND 经 POST /api/bot send（私聊，带 requestId 去重）；AGENT_SEND 同一端点但不带 requestId（Agent 会话）；
     * PROMPT 经 session/prompt（群聊文字）。补发时外壳据此把行交回对应的聊天控制器。
     */
    enum class Via { BOT_SEND, AGENT_SEND, PROMPT }

    /** 队列里的一行。[id] 为存储行号（写库失败时为负的临时号）；[outboxId] 是界面上的行号，与所属聊天内存发送箱共用计数器。 */
    data class Row(
        val id: Long,
        val outboxId: Long,
        val origin: String,
        val chatKey: String,
        val chatId: String,
        val sessionId: String,
        val text: String,
        val display: String,
        val window: Long,
        val requestId: String?,
        val mode: String?,
        val via: Via,
        val state: State,
        val createdAt: Long,
        val media: List<QueuedMedia> = emptyList(),
        val voicePending: Boolean = false,
    )

    /** 待入队的一行。[media] 为离线附件/录音（字节已写入私有暂存文件），语音行 [voicePending] 为真。 */
    data class Draft(
        val outboxId: Long,
        val chatKey: String,
        val chatId: String,
        val sessionId: String,
        val text: String,
        val display: String,
        val window: Long,
        val requestId: String?,
        val mode: String?,
        val via: Via,
        val media: List<QueuedMedia> = emptyList(),
        val voicePending: Boolean = false,
    )

    interface Store {
        /** 插入一行（[row].id 为 0），返回存储分配的行号；写失败返回 null。 */
        fun insert(row: Row): Long?

        /** 整行写回（状态变化）；返回是否成功。 */
        fun update(row: Row): Boolean

        fun delete(id: Long): Boolean

        /** 删除 [origin] 以外的全部行。 */
        fun deleteOtherOrigins(origin: String)

        /** 按创建先后读出全部行；读失败返回空列表。 */
        fun load(): List<Row>
    }

    /** 当前源的全部行（不可变快照，任意线程可读），按创建先后。 */
    @Volatile
    var snapshot: List<Row> = emptyList()
        private set

    @Volatile
    var origin: String? = null
        private set

    /** 有过一次存储失败：之后的行只在本次进程内保留。 */
    @Volatile
    var storageFailed: Boolean = false
        private set

    private val rows = ArrayList<Row>()
    private var loaded = false
    private var synthetic = 0L

    /** 还在排队（请求从未发出）的条数，离线提示条显示用。 */
    val queuedCount: Int get() = snapshot.count { it.state == State.QUEUED }

    /** 排队、发送中与未发送的条数（计入上限；已发送待确认的不计）。 */
    fun pendingCount(): Int = snapshot.count { it.state != State.SENT }

    /** 排队、发送中与未发送行的媒体字节合计（已发送待确认的不计；文字行 0）。 */
    fun usedMediaBytes(): Long = snapshot.filter { it.state != State.SENT }.sumOf { row -> row.media.sumOf { it.bytes } }

    /** 还能不能再入队一条带 [mediaBytes] 媒体字节的行：条数与媒体字节两个上限都没到。 */
    fun canAccept(mediaBytes: Long = 0): Boolean =
        pendingCount() < maxPending && usedMediaBytes() + mediaBytes <= MEDIA_QUEUE_MAX_BYTES

    /** 当前源的队列已到上限（条数或媒体字节），新的附件/语音不再入队。 */
    val isFull: Boolean get() = !canAccept(0)

    /** 当前源的某个聊天的队列行，按创建先后。 */
    fun rows(chatKey: String): List<Row> = snapshot.filter { it.chatKey == chatKey }

    fun get(outboxId: Long): Row? = snapshot.firstOrNull { it.outboxId == outboxId }

    /**
     * 指定当前 harness 源。第一次调用时读库并做启动恢复；换到另一个源时清除其它源的行。同一个源重复调用无副作用。
     * 调用前 [enqueue] 与 [claimNext] 都不工作。
     */
    fun activate(origin: String) {
        if (!loaded) {
            loaded = true
            recover()
        }
        if (this.origin != origin) {
            this.origin = origin
            val dropped = rows.filter { it.origin != origin }
            rows.removeAll { it.origin != origin }
            if (dropped.any { it.id > 0 }) guard { store.deleteOtherOrigins(origin) }
        }
        publish()
    }

    private fun recover() {
        for (row in guard { store.load() } ?: emptyList()) {
            when (row.state) {
                // 上次运行时请求在途，结果未知：交给用户决定，不自动重发
                State.SENDING -> {
                    val failed = row.copy(state = State.FAILED)
                    rows.add(failed)
                    guard { store.update(failed) }
                }
                // 服务器已经受理，聊天历史里就是真实消息：占位行不留
                State.SENT -> if (row.id > 0) guard { store.delete(row.id) }
                else -> rows.add(row)
            }
        }
    }

    /** 入队一条离线发送的消息：请求不发出，等联网后补发。队列已满或还没有指定源时返回 null。 */
    fun enqueue(draft: Draft): Row? {
        val origin = origin ?: return null
        if (!canAccept(draft.media.sumOf { it.bytes })) return null
        val base = Row(
            id = 0,
            outboxId = draft.outboxId,
            origin = origin,
            chatKey = draft.chatKey,
            chatId = draft.chatId,
            sessionId = draft.sessionId,
            text = draft.text,
            display = draft.display,
            window = draft.window,
            requestId = draft.requestId,
            mode = draft.mode,
            via = draft.via,
            state = State.QUEUED,
            createdAt = now(),
            media = draft.media,
            voicePending = draft.voicePending,
        )
        val id = guard { store.insert(base) }
        val row = if (id != null) base.copy(id = id) else base.copy(id = --synthetic)
        if (id == null) storageFailed = true
        rows.add(row)
        publish()
        return row
    }

    /**
     * 离线语音转写成功：把转写文字写回发送中的语音行（[text]/[display]）、清待转写标记，并把该行的 [Row.media] 清空——
     * 录音文件随后由调用方删除，这里同步释放媒体字节占用，也让该行之后不再被当作附件/语音行重传。
     * 只对发送中的行有效；行已不在队列或不在发送中时什么也不做，返回 false。
     */
    fun updateTranscribed(id: Long, text: String, display: String): Boolean {
        val i = rows.indexOfFirst { it.id == id && it.state == State.SENDING }
        if (i < 0) return false
        val row = rows[i].copy(text = text, display = display, voicePending = false, media = emptyList())
        rows[i] = row
        if (row.id > 0) guard { store.update(row) }
        publish()
        return true
    }

    /**
     * 未发送的媒体/语音行点按重试：行从「未发送」回到「发送中」并原样留在队列（媒体清单与 requestId 不变，
     * 不经 [takeFailed] 删行、不丢暂存文件），由调用方按同一补发流水线重发。只对未发送的行有效，其它状态返回 null。
     */
    fun retryFailed(outboxId: Long): Row? {
        val i = rows.indexOfFirst { it.outboxId == outboxId && it.state == State.FAILED }
        if (i < 0) return null
        val row = rows[i].copy(state = State.SENDING)
        rows[i] = row
        if (row.id > 0) guard { store.update(row) }
        publish()
        return row
    }

    /** 认领最早的排队行并记为发送中（先落盘再由调用方发请求）；没有排队行时返回 null。 */
    fun claimNext(): Row? {
        val i = rows.indexOfFirst { it.state == State.QUEUED }
        if (i < 0) return null
        val row = rows[i].copy(state = State.SENDING)
        rows[i] = row
        if (row.id > 0) guard { store.update(row) }
        publish()
        return row
    }

    /** 补发成功：发送中转已发送，等服务端消息对账后移除。行已不在队列或不在发送中时什么也不做。 */
    fun markSent(id: Long) = settle(id, State.SENT)

    /** 补发失败：发送中转未发送，等用户重试或删除，不再自动重发。 */
    fun markFailed(id: Long) = settle(id, State.FAILED)

    /** 认领后还没发出就中断了（补发途中离线、换源）：把发送中的行放回排队。请求没发出过，放回是安全的。 */
    fun requeue(id: Long) {
        val i = rows.indexOfFirst { it.id == id && it.state == State.SENDING }
        if (i < 0) return
        val row = rows[i].copy(state = State.QUEUED)
        rows[i] = row
        if (row.id > 0) guard { store.update(row) }
        publish()
    }

    /**
     * 后台同步被强停或前台接管（background-sync）：把当前所有发送中的行置回未发送并落库——请求可能已发出、结果未知，
     * 不放回排队自动重发（那是 [requeue]），交给用户重试或删除。不删行、不动媒体与语音字段（暂存文件留给用户重试）。
     * 返回被改的行；没有发送中的行时什么都不做。
     */
    fun failSending(): List<Row> {
        val failed = ArrayList<Row>()
        for (i in rows.indices) {
            val row = rows[i]
            if (row.state != State.SENDING) continue
            val changed = row.copy(state = State.FAILED)
            rows[i] = changed
            if (changed.id > 0) guard { store.update(changed) }
            failed.add(changed)
        }
        if (failed.isNotEmpty()) publish()
        return failed
    }

    private fun settle(id: Long, state: State) {
        val i = rows.indexOfFirst { it.id == id && it.state == State.SENDING }
        if (i < 0) return
        val row = rows[i].copy(state = state)
        rows[i] = row
        if (row.id > 0) guard { store.update(row) }
        publish()
    }

    /** 删除一行（排队、已发送或未发送）；发送中的行删不掉，返回 false。 */
    fun remove(outboxId: Long): Boolean {
        val i = rows.indexOfFirst { it.outboxId == outboxId && it.state != State.SENDING }
        if (i < 0) return false
        val row = rows.removeAt(i)
        if (row.id > 0) guard { store.delete(row.id) }
        publish()
        return true
    }

    /** 取出一条未发送的行并移出队列：用户点按重试时交给内存发送箱按在线流程重发。其它状态的行取不到。 */
    fun takeFailed(outboxId: Long): Row? {
        val i = rows.indexOfFirst { it.outboxId == outboxId && it.state == State.FAILED }
        if (i < 0) return null
        val row = rows.removeAt(i)
        if (row.id > 0) guard { store.delete(row.id) }
        publish()
        return row
    }

    /**
     * 设置页「清除附件与语音队列」（offline-media-outbox）：移除所有带媒体或待转写、且不在发送中的行（排队中与未发送的），
     * 逐行落库删除，返回被删的行（调用方据此删暂存文件）。纯文字行与发送中的行保留——发送中的行正在上传读取文件，删了会出错。
     */
    fun clearMediaRows(): List<Row> {
        val removed = rows.filter { (it.media.isNotEmpty() || it.voicePending) && it.state != State.SENDING }
        if (removed.isEmpty()) return emptyList()
        for (row in removed) if (row.id > 0) guard { store.delete(row.id) }
        rows.removeAll { removed.contains(it) }
        publish()
        return removed
    }

    private fun publish() {
        snapshot = rows.toList()
    }

    /** 存储操作一律不外抛：失败即记一笔，返回 null。 */
    private inline fun <T> guard(block: () -> T): T? = try {
        block()
    } catch (_: Exception) {
        storageFailed = true
        null
    }

    companion object {
        /** 每个源最多保留的排队、发送中与未发送条数。 */
        const val MAX_PENDING = 200

        /** 每个源的离线附件/语音队列媒体字节上限（排队、发送中与未发送行合计；已发送待确认的不计）。 */
        const val MEDIA_QUEUE_MAX_BYTES = 512L * 1024 * 1024

        /**
         * 队列行映射成发送箱行时用的行号偏移：界面上的行号 = [QUEUE_ID_BASE] + 行的 outboxId，
         * 与内存发送箱自己的行号（远小于它）不会相撞，重试与删除据此路由回队列。
         */
        const val QUEUE_ID_BASE = 1_000_000_000L

        fun isQueueEntry(entryId: Long): Boolean = entryId >= QUEUE_ID_BASE

        fun outboxIdOf(entryId: Long): Long = entryId - QUEUE_ID_BASE

        /** 库里存的状态名 → 枚举；本版本不认识的名字返回 null。 */
        fun stateOf(name: String?): State? = State.values().firstOrNull { it.name == name }

        /** 库里存的通道名 → 枚举；本版本不认识的名字返回 null。 */
        fun viaOf(name: String?): Via? = Via.values().firstOrNull { it.name == name }

        /**
         * 读回一行时用的状态（persisted-enum-unknown-fails-safe）：本版本不认识的状态名或通道名一律按未发送处理。
         * 不认识的通道若照原状态补发，会经错误的通道发出；未发送的行不会自动补发，留在界面上等用户决定。
         */
        fun loadedState(stateName: String?, viaName: String?): State =
            if (stateOf(stateName) == null || viaOf(viaName) == null) State.FAILED else stateOf(stateName)!!

        /** 队列行 → 发送箱行：页面沿用发送箱的渲染，排队中的行状态为 [Outbox.State.QUEUED]。 */
        fun Row.toEntry(): Outbox.Entry = Outbox.Entry(
            id = QUEUE_ID_BASE + outboxId,
            chatKey = chatKey,
            text = text,
            display = display,
            receipts = emptyList(),
            state = when (state) {
                State.QUEUED -> Outbox.State.QUEUED
                State.SENDING -> Outbox.State.SENDING
                State.SENT -> Outbox.State.SENT
                State.FAILED -> Outbox.State.FAILED
            },
            window = window,
            requestId = requestId,
            useBotSend = via != Via.PROMPT,
            mode = mode,
        )
    }

    /**
     * 聊天控制器接入离线队列的入口（:app 的外壳提供实现，把变更投递到写线程）。enqueue / remove 立即返回，
     * 真正的落盘在写线程上排队；回调都在调用方的状态 executor 上执行。控制器只在 executor 线程上使用它
     * （发送入口里对 [isFull] 的同步预检除外）。
     */
    abstract class Access {
        /** 当前源的队列已到上限（条数或媒体字节）。 */
        abstract val isFull: Boolean

        /** 还能不能再入队一条带 [mediaBytes] 媒体字节的行（页面发送前的同步预检，按队列快照算）。 */
        abstract fun canAccept(mediaBytes: Long = 0): Boolean

        /** 当前源里某个聊天的队列行（只读快照，按创建先后）。 */
        abstract fun rows(chatKey: String): List<Row>

        /** 入队一条离线发送的消息；是否入队成功经 [onDone] 告知。 */
        abstract fun enqueue(draft: Draft, onDone: (Boolean) -> Unit)

        /** 把一段离线附件/录音的字节写进应用私有暂存目录，返回暂存文件名；失败返回 null。 */
        abstract fun stageMedia(bytes: ByteArray, ext: String): String?

        /** 读回一段暂存媒体的字节；文件不存在或读失败返回 null（补发时由聊天控制器上传/转写）。 */
        abstract fun readMedia(fileName: String): ByteArray?

        /** 删除一组媒体对应的暂存文件（删除队列行、入队失败回滚、清除时用）。 */
        abstract fun deleteMedia(media: List<QueuedMedia>)

        /** 删除一条队列行（发送中的删不掉）。 */
        abstract fun remove(outboxId: Long)

        /** 取出一条未发送的行交给内存发送箱重试；取到（或取不到）后经 [onTaken] 告知。 */
        abstract fun takeFailed(outboxId: Long, onTaken: (Row?) -> Unit)

        /**
         * 未发送的媒体/语音行点按重试：行从「未发送」回到「发送中」并留在队列，由外壳按同一补发流水线重发、单条结算
         * （不经 [takeFailed]、不丢暂存文件）。离线或行已不是未发送时不重发，经 [onStarted] 告知 false。
         */
        abstract fun retryFailed(outboxId: Long, onStarted: (Boolean) -> Unit)
    }
}

/** 一条排队消息的补发结果：交回外壳的补发循环，决定继续、停止还是稍后重试。 */
enum class SendOutcome {
    /** 服务器已受理：转已发送等对账移除，继续补发下一条。 */
    SENT,
    /** 服务器拒绝（如会话已不存在）：这一条转未发送，继续补发下一条。 */
    REJECTED,
    /** 请求发出后网络失败：这一条转未发送并停止本轮补发；连接仍在时稍后重试补发其余行。 */
    CONNECTION_LOST,
    /** 会话失效或 Host 未受信任：这一条转未发送并停止本轮补发，等恢复在线后再继续。 */
    BLOCKED,
}
