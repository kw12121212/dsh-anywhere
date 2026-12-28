package work.keepwriting.dshanywhere

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import work.keepwriting.core.ChatRender
import work.keepwriting.core.DsbotApi
import work.keepwriting.core.Json
import work.keepwriting.core.DsbotModels
import work.keepwriting.core.RoomChat

/**
 * 群聊控制器（dsbot-group-chat）：room-chat 取群历史（成员归属渲染）、群消息提交
 * （session/prompt，sessionId=room 会话；@提及即文本中的 @成员名）、停止群/成员、
 * room-progress、群目标 goal-draft/goal-control。复用 ChatController 的 executor
 * 收敛模式与流式状态机；渲染 rows 与私聊同构（ChatRender.Item + speaker 字段）。
 */
class RoomChatController(
    private val api: (endpoint: String, payloadJson: String, onResult: (DsbotApi.Result) -> Unit) -> Unit,
    private val execute: (Runnable) -> Unit,
    private val rpcCall: (endpoint: String, requestJson: String, onResult: (work.keepwriting.core.DshMux.Result) -> Unit) -> Unit,
    /** 附件上传通道（dsbot-attachments）：uploadFileBinary，executor 内回调。 */
    private val upload: (
        sessionId: String, name: String, mediaType: String?, bytes: ByteArray,
        onResult: (DsbotApi.Result) -> Unit,
    ) -> Unit = { _, _, _, _, _ -> },
    /** 打开/重取失败回调（chat-load-error-diagnostics 诊断上报）：executor 内触发，
     *  参数为原因代码（bot 错误码或 "network"）；不改变 notice 行为。 */
    private val onLoadFailure: ((code: String) -> Unit)? = null,
    /** 成功/信息类一次性提示通道（fix-room-stop-entries）：executor 内回调；未注入时退回行内 notice。 */
    private val onInfo: ((text: String) -> Unit)? = null,
    /** 缓存键的主机部分（harness 的 host:port；dsbot-chat-cache）。 */
    private val hostOf: () -> String? = { null },
    /** 群历史读取通道：网络在独立 IO 线程、回调投回状态 executor（dsbot-chat-cache）；缺省退回 [api]。 */
    private val readApi: (endpoint: String, payloadJson: String, onResult: (DsbotApi.Result) -> Unit) -> Unit = api,
    /**
     * 两阶段读通道（offline-first-chat-display）：进入群聊而当前没有任何可显示的内容时，先读持久化离线缓存立即上屏
     * （[applyCachedPage]），再后台刷新并原地合并。缺省 null——只走 [readApi]，行为同以前。
     */
    private val readCachedFirst: TwoPhaseRead? = null,
    /**
     * 缓存优先阶段的更早群消息读取（all-platform-chat-cache-first）：只读本地缓存（OfflineCache.cached），不发网络、不等慢网；
     * 缓存页上屏后立即按持久化阅读锚点沿缓存更早分页水合（最多 3 页）。缺省 null——缓存优先阶段不水合，保留 pendingAnchor 等 onFresh。
     */
    private val readCachedEarlier: ((endpoint: String, payloadJson: String, onResult: (DsbotApi.Result?) -> Unit) -> Unit)? = null,
    /**
     * 阅读位置的持久化（reading-position-persistence）：滚动时按稳定行键落盘，重启后进入群聊按它找回位置
     * （找不到就沿本地缓存的更早分页链最多水合 3 页，仍未命中回落最新底部）。缺省 null——只用内存里的滚动记忆。
     */
    private val readingAnchors: ReadingAnchorStore? = null,
    /** 0.4.3 暂存上传通道（专用单线程顺序上传队列、长读超时，回调投回状态 executor；dsbot043-attachments）。 */
    private val stageUpload: (endpoint: String, buildPayload: () -> String, onResult: (DsbotApi.Result) -> Unit) -> Unit = { ep, build, onRes ->
        api(ep, build(), onRes)
    },
    /** 0.4.7 二进制上传通道（dsbot047-send-idempotency）：null 时文件始终走 stage-file。 */
    private val binaryUpload: ((name: String, mediaType: String?, bytes: ByteArray, onResult: (DsbotApi.Result) -> Unit) -> Unit)? = null,
    /** 当前远端附件发送模式（STAGED_ALL / STAGED_IMAGES_ONLY / LEGACY）。 */
    private val attachmentMode: () -> work.keepwriting.core.StagedAttachments.Mode = { work.keepwriting.core.StagedAttachments.Mode.LEGACY },
    /** 当前远端 state.imageLimits（缺省为上游默认常量）。 */
    private val imageLimits: () -> work.keepwriting.core.StagedAttachments.Limits = { work.keepwriting.core.StagedAttachments.Limits() },
    /** 写操作成功或 bot/stale 后的静默 state 补拉（用于 0.4.3 停靠区 userQuestions 状态同步）。 */
    private val onStateRefresh: (() -> Unit)? = null,
    /**
     * 离线发送队列（chat-offline-send-queue）：离线查看时发送的纯文字群消息经它入队，联网后由外壳补发。
     * 缺省为 null——离线时不排队，行为同以前。
     */
    private val sendQueue: work.keepwriting.core.SendQueue.Access? = null,
    /**
     * 发送触发重连（android-reconnect-deadends）：离线入队成功（落盘回调 ok == true）时触发，外壳据此立即做一次连接检查。
     * 缺省为 null——不触发，行为同以前。
     */
    private val onOfflineQueued: (() -> Unit)? = null,
    /**
     * 发送触发重连（android-reconnect-deadends）：在线发送请求因网络失败（DsbotApi Reason.NETWORK 或 mux 的 "gateway/closed"）时触发；
     * 401/403 等非网络失败不触发。缺省为 null——不触发，行为同以前。
     */
    private val onSendNetworkFailure: (() -> Unit)? = null,
    /**
     * 纯文字发送失败退回草稿（chat-draft-persistence）：在线发送失败且该行无附件、正文非空时，从发送箱移除该行并经此通道
     * 把文字与待复用 requestId 写回该群草稿（外壳注入 PhonePrefsStore.restoreChatDraft）。缺省 null——失败仍留「未发送」行。
     */
    private val onRestoreDraft: ((key: String, text: String, requestId: String?) -> Unit)? = null,
    /**
     * 未发送行重试的首份 state 守卫（fix-android-retry-before-first-state）：ONLINE 但当前连接尚未应用在线 state 时返回 true（外壳已补拉 state），
     * 此时点按重试不认领、不派发，行留「未发送」并提示稍后再试。缺省 false 不拦。
     */
    private val retryBlockedByPendingState: () -> Boolean = { false },
) {
    data class Row(val key: Long, val item: ChatRender.Item)

    var rows by mutableStateOf<List<Row>>(emptyList())
        private set

    /** 离线查看中的提示文案（offline-viewing）：外壳在不可达期间写入、恢复在线后清空；见 ChatController.offlineHint。 */
    var offlineHint by mutableStateOf<String?>(null)

    /** 离线查看中打开群聊失败且没有任何可显示的内容时存这里的离线提示，页面在中央显示它；其余情况为 null。 */
    var offlineEmptyText by mutableStateOf<String?>(null)
        private set

    /** 首屏读取在途且当前没有任何可显示的内容（见 ChatController.openingEmpty）。 */
    var openingEmpty by mutableStateOf(false)
        private set

    /** 当前呈现内容所属的群目标（all-platform-chat-cache-first）：见 ChatController.contentTarget；页面只在等于自己目标时渲染内容。 */
    var contentTarget by mutableStateOf<String?>(null)
        private set

    /** 最近一次刷新失败或缓存回退且当前目标已有可显示行（all-platform-chat-cache-first）：在线显示同步失败提示+重试。 */
    var syncFailed by mutableStateOf(false)
        private set

    /**
     * 最近一次打开群聊失败的错误码（bot 错误码或 "network"；成功或换群后清空，all-platform-chat-cache-first R2）：
     * 无行且首次加载失败时页面据此把 ChatEntryState 的 failed 置真并显示可读失败态与重试，不显示「群聊还没有消息」。
     */
    var loadErrorCode by mutableStateOf<String?>(null)
        private set

    /** 当前缓存/读取代际票据：换群、重开、清缓存、换源递增，过期缓存回调不得改任何状态。 */
    @Volatile private var cacheTicket = 0

    /**
     * 当前聊天读到的最新条目时间（目标 id 与服务端毫秒；dsbot-read-state 标记已读用）。带 id 是为了
     * 切换聊天时上一个聊天的时间不会被记到新聊天上。executor 线程写入。
     */
    var newest by mutableStateOf<Pair<String, Long>?>(null)
        private set

    private fun bumpNewest(id: String, at: Long?) {
        if (at == null || at <= 0) return
        val cur = newest?.takeIf { it.first == id }
        if (cur != null && cur.second >= at) return
        newest = id to at
    }
    var streamingText by mutableStateOf<String?>(null)
        private set
    var busy by mutableStateOf(false)
        private set
    /** 「当前提示是离线队列已满」的标记：恢复在线时要撤掉这条提示；比对文案的话，切换语言后就对不上了。 */
    private var noticeIsQueueFull = false
    private val noticeState = mutableStateOf<String?>(null)

    /** 底部提示。经 setter 换文案时上面的标记一并清掉，标记只由 [showQueueFullNotice] 留下。 */
    var notice: String?
        get() = noticeState.value
        private set(value) {
            noticeIsQueueFull = false
            noticeState.value = value
        }
    var announcement by mutableStateOf<String?>(null)
        private set
    var canLoadEarlier by mutableStateOf(false)
        private set
    var loadingEarlier by mutableStateOf(false)
        private set
    /** 「加载更早」代际：UI 线程在 loadEarlier() 里读取，executor 线程在换群时递增，所以是 volatile；在途旧页的回调据此丢弃（fix-android-load-earlier-stale-guard）。 */
    @Volatile private var loadEarlierGen = 0
    /** 整页替换代际：UI 线程在 loadEarlier() 里读取，executor 线程在 reconcile / replaceRows 整页替换或合并改写列表时递增，所以是 volatile；同游标但列表已被改写的在途旧页据此丢弃（fix-android-load-earlier-list-gen）。 */
    @Volatile private var rowsGen = 0
    var running by mutableStateOf<List<String>>(emptyList())
        private set
    /** 停止请求在途的成员（fix-room-stop-entries）：成员活动行上的停止键在请求期间禁用，回调后清除。 */
    var stoppingMembers by mutableStateOf<Set<String>>(emptySet())
        private set
    /** 全群停止请求是否在途（fix-room-stop-entries）：顶栏溢出菜单的停止项在请求期间禁用，回调后清除。 */
    var stoppingRoom by mutableStateOf(false)
        private set

    /** 团队名册（state.bots 的名称与颜色），群页渲染成员归属时优先于条目自带值；页面在组合时更新，executor 线程读取。 */
    @Volatile
    var roster: Map<String, RoomChat.Speaker> = emptyMap()
    var jumpSignal by androidx.compose.runtime.mutableIntStateOf(0)
        private set

    @Volatile private var roomId: String? = null
    private var cursor: Json.Value? = null
    private var nextRowKey = 0L

    /** 打开群聊：缓存先上屏并恢复滚动位置，再后台刷新（room-chat 含 running/speaking 与公告）。 */
    fun open(id: String) {
        execute(Runnable { openOnExecutor(id, restore = true) })
    }

    private var openPending = false
    /** 当前 notice 是否来自群聊加载失败：后台/回前台刷新成功时只清除加载失败，不覆盖附件超限或发送失败提示。 */
    private var noticeIsLoadError = false
    private val liveInFlight = mutableListOf<ChatRender.Item>()

    /** 滚动恢复请求（dsbot-chat-cache）：自增时 UI 把列表滚到 [restoreAnchor]（只恢复属于当前群的位置）。 */
    var restoreSignal by androidx.compose.runtime.mutableIntStateOf(0)
        private set
    var restoreAnchor: Pair<String, work.keepwriting.core.ScrollAnchorMemory.Anchor>? = null
        private set

    // ---- 缓存与单飞（dsbot-chat-cache / dsbot043-live-sync；全部在 executor 线程读写）----
    private data class RoomMeta(
        val tip: work.keepwriting.core.LiveSync.RoomTip?,
        val pageMaxTime: Long,
        val pageUserRows: List<work.keepwriting.core.Outbox.UserRow>,
        val serverCount: Int,
    )

    private val cache = work.keepwriting.core.ChatCache<ChatRender.Item>()
    private val scrollMemory = work.keepwriting.core.ScrollAnchorMemory()
    private val flight = work.keepwriting.core.ReadFlight()
    /** 0.4.3 room-chat 增量游标、发送箱时间窗口与已落定行数，生命周期严格与 [cache] LRU 同步。 */
    private val roomMeta = HashMap<String, RoomMeta>()
    /** 当前打开群聊中已由服务端 room-chat 确认的前缀行数（其后为 SSE 实时追加尾部）。 */
    private var serverCount = 0

    private fun keyOf(id: String) = work.keepwriting.core.ChatCache.key(hostOf(), "room", id)

    /**
     * 群的草稿键（chat-draft-persistence）：与聊天缓存同口径（宿主 + room + id）。页面按自己的 roomId 取键，
     * 这样切换群的第一帧就拿到新群的键（控制器打开在 executor 上异步完成）；不传 id 为当前打开的群，没打开为 null。
     */
    fun draftKey(id: String? = roomId): String? = id?.let { keyOf(it) }

    private fun pruneMetaToCache() {
        val activeKeys = cache.keys().toSet()
        roomMeta.keys.retainAll(activeKeys)
    }

    private fun saveToCache(tip: work.keepwriting.core.LiveSync.RoomTip? = roomId?.let { roomMeta[keyOf(it)]?.tip }) {
        val id = roomId ?: return
        val cur = rows
        if (cur.isEmpty()) return
        val k = keyOf(id)
        cache.put(k, work.keepwriting.core.ChatCache.Entry(cur.map { it.item }, cursor, id, extra = announcement))
        roomMeta[k] = RoomMeta(tip, pageMaxTime, pageUserRows, serverCount)
        pruneMetaToCache()
    }

    private fun reconcile(fresh: List<ChatRender.Item>) {
        rowsGen++ // 合并改写列表：游标不变时游标守卫拦不住，同游标的在途旧页也作废
        val old = rows
        val match = work.keepwriting.core.RowIdentity.match(old.map { it.item }, fresh)
        rows = fresh.mapIndexed { j, item -> if (match[j] >= 0) old[match[j]] else Row(nextRowKey++, item) }
    }

    /** 页面离开时按锚点保存滚动位置（UI 线程调用，投递到 executor）。 */
    fun saveScrollAnchor(atBottom: Boolean, rowKey: Long?, offsetPx: Int) {
        execute(Runnable {
            roomId?.let { id ->
                val k = keyOf(id)
                if (atBottom || rowKey == null) scrollMemory.saveAtBottom(k)
                else scrollMemory.saveRow(k, rowKey, offsetPx)
                // 持久化（reading-position-persistence）：按稳定行键（时间）落盘，重启后按它找回；非消息行按贴底记
                val store = readingAnchors
                if (store != null) {
                    val stable = if (atBottom || rowKey == null) null else rows.firstOrNull { it.key == rowKey }?.let { stableKeyOf(it.item) }
                    store.save(
                        hostOf(),
                        work.keepwriting.core.ChatReadingAnchor.Anchor("room", id, stable, if (atBottom) 0 else offsetPx, atBottom || stable == null),
                    )
                }
            }
        })
    }

    /** 启动预取（只写缓存，不改当前显示）；同步保存时间窗口与发送箱对账行，仅当 roster 已就绪时保存 tip。 */
    fun prefetch(id: String) {
        execute(Runnable {
            if (roomId == id || cache[keyOf(id)] != null) return@Runnable
            readApi("room-chat", RoomChat.roomChatRequest(id)) { res ->
                if (res !is DsbotApi.Result.Ok || roomId == id || cache[keyOf(id)] != null) return@readApi
                val page = RoomChat.decodeRoomPage(res.value)
                val ann = (res.value as? Json.Value.Object)?.members?.get("announcement")?.let { (it as? Json.Value.StringValue)?.value }
                val rendered = RoomChat.renderRoom(page, roster)
                val k = keyOf(id)
                cache.put(k, work.keepwriting.core.ChatCache.Entry(rendered, page.cursor, id, extra = ann))
                val users = page.items.filter { it.kind == "user" }
                    .map { work.keepwriting.core.Outbox.UserRow(it.time ?: it.seq, it.text ?: "") }
                val maxTime = page.items.maxOfOrNull { it.time ?: -1L } ?: -1L
                // 若预取时 roster 尚未注入，不缓存 tip，使首次进群仍执行一次整页渲染补齐成员颜色与当前昵称
                val tipToKeep = if (roster.isNotEmpty()) page.tip else null
                roomMeta[k] = RoomMeta(tipToKeep, maxTime, users, rendered.size)
                pruneMetaToCache()
            }
        })
    }

    /** 前台兜底轮询（executor 线程调用）：有成员流式提示时跳过，不清提示。 */
    fun pollRefresh() {
        val id = roomId ?: return
        if (streamingText != null) return
        openOnExecutor(id, keepStream = true)
    }

    /** 0.4.3 feed `event: room {roomId}` 信号（executor 线程调用）：当前打开该群且无流式提示时触发单飞增量同步。 */
    fun onRoomEvent(targetRoomId: String) {
        if (roomId != targetRoomId || streamingText != null) return
        openOnExecutor(targetRoomId, keepStream = true)
    }

    /**
     * 打开/刷新（dsbot-chat-cache）：同私聊——换目标先存缓存、命中立即上屏，[restore] 时按滚动记忆恢复
     * （同一群重进也恢复），单飞读取首页后经 core 的 ChatRefresh 合并；非轮询路径清除「成员正在输入」提示
     * （断线丢掉 end 帧时不会卡住）。
     */
    private fun openOnExecutor(id: String, keepStream: Boolean = false, restore: Boolean = false) {
        if (roomId != id) {
            saveToCache()
            cacheTicket++
            contentTarget = null
            syncFailed = false
            loadErrorCode = null
            roomId = id
            liveInFlight.clear()
            pageUserRows = emptyList()
            pageMaxTime = -1L
            attachments.clear() // 0.4.3 暂存池不绑定 sessionId，切换群聊必须清空草稿附件，避免跨群串发
            refreshOutboxView() // 发送箱按群保存：换群显示目标群自己的本地行
            loadEarlierGen++ // 换群聊：在途的旧「加载更早」应答作废，在途标记不带入新群（缓存命中与未命中都覆盖）
            loadingEarlier = false
            val k = keyOf(id)
            val hit = cache[k]
            if (hit != null) {
                replaceRows(hit.items)
                contentTarget = id
                cursor = hit.cursor
                canLoadEarlier = hit.cursor != null
                announcement = hit.extra
                val meta = roomMeta[k]
                pageMaxTime = meta?.pageMaxTime ?: -1L
                pageUserRows = meta?.pageUserRows ?: emptyList()
                serverCount = (meta?.serverCount ?: hit.items.size).coerceIn(0, hit.items.size)
                notice = null
                noticeIsLoadError = false
            } else {
                rows = emptyList()
                cursor = null
                canLoadEarlier = false
                announcement = null
                pageMaxTime = -1L
                pageUserRows = emptyList()
                serverCount = 0
                roomMeta.remove(k)
                notice = null
                noticeIsLoadError = false
            }
            offlineEmptyText = null
            prefetchedEarlier.clear()
            pendingAnchor = null
            anchorHydrationGen++ // 换群聊：在途的旧阅读位置水合作废（fix-android-offline-queue-robustness）
            hydratingAnchor = false
            running = emptyList()
            stoppingMembers = emptySet()
            stoppingRoom = false
        }
        if (!keepStream) streamingText = null
        if (restore) {
            resetAnchorHydrationBudget()
            val memory = if (rows.isNotEmpty()) scrollMemory[keyOf(id)] else null
            if (memory != null) {
                restoreAnchor = id to memory
                restoreSignal++
            } else {
                // 内存里没有（重启后，或还没有可显示的行）：按持久化的阅读位置恢复（reading-position-persistence）——
                // 首屏到达后已显示的行里有就定位，没有就沿本地缓存的更早分页链最多水合 3 页，仍未命中回落最新底部
                val persisted = readingAnchors?.load(hostOf(), "room", id)
                pendingAnchor = persisted?.takeIf { !it.atBottom && it.rowKey != null }
                if (rows.isNotEmpty() && pendingAnchor == null) jumpSignal++
            }
        }
        val gen = when (val begin = flight.begin(id)) {
            is work.keepwriting.core.ReadFlight.Begin.Start -> begin.gen
            else -> return // 在途：已排队一次或忽略
        }
        val ticket = ++cacheTicket
        openPending = true
        openingEmpty = rows.isEmpty()
        val reqKey = keyOf(id)
        val afterTip = if (rows.isNotEmpty() && cache[reqKey] != null) roomMeta[reqKey]?.tip else null
        val request = RoomChat.roomChatRequest(id, afterTipJson = afterTip?.let(work.keepwriting.core.LiveSync::tipJson))
        val onFresh: (DsbotApi.Result) -> Unit = onFresh@{ res ->
            val fin = flight.finish(gen)
            if (fin.stale || roomId != id || ticket != cacheTicket) return@onFresh
            openPending = false
            openingEmpty = false
            val wasEmpty = rows.isEmpty()
            when (res) {
                is DsbotApi.Result.Ok -> {
                    if (res.fromCache) {
                        // 缓存回退不是真实网络成功（all-platform-chat-cache-first）：不清 syncFailed、不覆写非空行/流式提示/阅读位置；
                        // 只有当前没有可显示行时才用缓存页上屏，已有内容只置同步失败。
                        if (rows.isEmpty()) {
                            val page = RoomChat.decodeRoomPage(res.value)
                            if (!page.incremental) {
                                val rendered = RoomChat.renderRoom(page, roster)
                                replaceRows(rendered)
                                cursor = page.cursor
                                canLoadEarlier = page.cursor != null
                                announcement = (res.value as? Json.Value.Object)?.members?.get("announcement")?.let { (it as? Json.Value.StringValue)?.value }
                                pageMaxTime = page.items.maxOfOrNull { it.time ?: -1L } ?: -1L
                                pageUserRows = page.items.filter { it.kind == "user" }
                                    .map { work.keepwriting.core.Outbox.UserRow(it.time ?: it.seq, it.text ?: "") }
                                serverCount = rendered.size
                            }
                        }
                        contentTarget = id
                        if (rows.isNotEmpty()) {
                            syncFailed = true
                            if (wasEmpty && pendingAnchor == null) jumpSignal++
                        }
                    } else {
                    syncFailed = false
                    loadErrorCode = null
                    val page = RoomChat.decodeRoomPage(res.value)
                    notePage(page)
                    running = page.running
                    val respObj = res.value as? Json.Value.Object
                    if (!page.incremental || respObj?.members?.containsKey("announcement") == true) {
                        announcement = respObj?.members?.get("announcement")?.let { (it as? Json.Value.StringValue)?.value }
                    }
                    val rendered = RoomChat.renderRoom(page, roster)
                    val merge = work.keepwriting.core.LiveSync.mergeRoomPage(
                        current = rows.map { it.item },
                        page = page,
                        rendered = rendered,
                        committedCount = serverCount,
                    )
                    if (merge.changed) reconcile(merge.items)
                    serverCount = rows.size
                    if (!merge.keepCursor) {
                        cursor = page.cursor
                        canLoadEarlier = page.cursor != null
                    }
                    val nextTip = merge.nextTip
                    // 回放在途实时条目（重取期间到达的消息与纯附件条目）；0.4.3 群消息不带 seq，需兼容按内容去重
                    val replay = liveInFlight.toList()
                    liveInFlight.clear()
                    for (extra in replay) {
                        val dup = when (extra) {
                            is ChatRender.Item.Message -> rows.any {
                                val m = it.item as? ChatRender.Item.Message
                                m != null && if (extra.seq != null && m.seq != null) m.seq == extra.seq
                                else (m.fromUser == extra.fromUser && m.markdown == extra.markdown && m.speakerName == extra.speakerName)
                            }
                            is ChatRender.Item.ViaTag -> rows.any {
                                val v = it.item as? ChatRender.Item.ViaTag
                                v != null && if (extra.seq != null && v.seq != null) v.seq == extra.seq else v.via == extra.via
                            }
                            is ChatRender.Item.UserFile, is ChatRender.Item.Image, is ChatRender.Item.PresentedFile ->
                                rows.any { it.item == extra }
                            else -> true
                        }
                        if (!dup) appendItem(extra)
                    }
                    offlineEmptyText = null
                    if (noticeIsLoadError) {
                        notice = null
                        noticeIsLoadError = false
                    }
                    if (wasEmpty) jumpSignal++
                    saveToCache(tip = nextTip)
                    reconcileOutbox()
                    contentTarget = id
                    }
                }
                is DsbotApi.Result.BotError -> {
                    liveInFlight.clear()
                    loadErrorCode = res.code
                    notice = tr("加载群聊失败：${res.code}", "Could not load group chat: ${res.code}")
                    noticeIsLoadError = true
                    contentTarget = id
                    if (rows.isNotEmpty()) syncFailed = true
                    onLoadFailure?.invoke(res.code)
                }
                is DsbotApi.Result.Failure -> {
                    liveInFlight.clear()
                    loadErrorCode = "network"
                    // 离线查看中且没有任何可显示的内容：本地库与内存都没有这个群的缓存，不是加载失败——
                    // 页面中央显示离线提示（RoomChatPage），这里不再给底部的小字
                    val hint = offlineHint
                    val offlineEmpty = if (hint != null && rows.isEmpty()) hint else null
                    offlineEmptyText = offlineEmpty
                    // 已经显示着缓存页（两阶段读的本地优先显示）：刷新失败不是错误，不报网络失败
                    notice = if (offlineEmpty != null || rows.isNotEmpty()) null else tr("加载群聊失败（网络）", "Could not load group chat (network)")
                    noticeIsLoadError = true
                    contentTarget = id
                    if (rows.isNotEmpty()) syncFailed = true
                    onLoadFailure?.invoke("network")
                }
            }
            if (fin.rerun) openOnExecutor(id, keepStream = true)
            // 重启后按持久化阅读位置找回（首屏已到；被重排的那次读取完成后再处理）
            if (pendingAnchor != null && !openPending) resolvePendingAnchor()
        }
        // 两阶段读（offline-first-chat-display）：当前没有可显示的内容时，先把持久化离线缓存里的上次应答上屏，再后台刷新。
        // 查缓存用不带 after 的规范请求体（增量请求的键与预取写入的那条对不上）
        val twoPhase = readCachedFirst
        if (twoPhase != null && rows.isEmpty()) {
            twoPhase.read(
                "room-chat", request, cachePayloadJson = RoomChat.roomChatRequest(id),
                onCached = { cached ->
                    // 缓存回调带本次打开票据：换群/重开/清缓存/换源后旧回调不得改任何状态
                    if (roomId == id && ticket == cacheTicket && rows.isEmpty()) applyCachedPage(id, cached, ticket)
                },
                onFresh = onFresh,
            )
        } else {
            readApi("room-chat", request, onFresh)
        }
    }

    /**
     * 首屏先用持久化离线缓存里的群聊页（offline-first-chat-display）：立即显示、可滚动，不置 loading 空态、不清流式提示；
     * 随后网络结果按既有合并规则原地更新。页面摘要（公告、用户行、最大时间、服务器行数）按内存缓存命中的同一口径补齐。
     */
    private fun applyCachedPage(id: String, cached: DsbotApi.Result, ticket: Int) {
        if (ticket != cacheTicket) return
        if (cached !is DsbotApi.Result.Ok || roomId != id || rows.isNotEmpty()) return
        val page = RoomChat.decodeRoomPage(cached.value)
        if (page.incremental) return
        val rendered = RoomChat.renderRoom(page, roster)
        if (rendered.isEmpty()) return
        replaceRows(rendered)
        cursor = page.cursor
        canLoadEarlier = page.cursor != null
        announcement = (cached.value as? Json.Value.Object)?.members?.get("announcement")?.let { (it as? Json.Value.StringValue)?.value }
        pageMaxTime = page.items.maxOfOrNull { it.time ?: -1L } ?: -1L
        pageUserRows = page.items.filter { it.kind == "user" }
            .map { work.keepwriting.core.Outbox.UserRow(it.time ?: it.seq, it.text ?: "") }
        serverCount = rendered.size
        openingEmpty = false
        contentTarget = id
        // 刷新已在缓存上屏前失败（少见时序）：缓存可读时同样提示同步失败，离线由 offlineHint 压住显示
        if (noticeIsLoadError) syncFailed = true
        // 冷启动/重进带持久化锚点：缓存页上屏后立即沿本地缓存链恢复位置（只读缓存，不发网络、不等慢网）；
        // 缓存链内未命中且 onFresh 仍在途时保留 pendingAnchor，等 onFresh 落定后再按既有规则恢复/回落最新
        if (pendingAnchor != null) resolvePendingAnchor(cacheOnly = true)
    }

    /** 已提前预取过的更早页请求体（单飞去重：同一页不重复预取）；切换群聊时清空。 */
    private val prefetchedEarlier = HashSet<String>()

    /** 更早页的提前预取在途。 */
    private var prefetchingEarlier = false
    /** 重启后要按持久化阅读位置找回的那一行（只在当前群聊、首屏到达后处理；切换群聊时清空）。 */
    private var pendingAnchor: work.keepwriting.core.ChatReadingAnchor.Anchor? = null

    /** 为找回阅读位置读更早页在途。 */
    private var hydratingAnchor = false
    /** 阅读锚点水合代际（fix-android-offline-queue-robustness）：换群聊时自增，让在途的旧水合回调作废；只增不减。 */
    private var anchorHydrationGen = 0
    /**
     * 阅读锚点水合剩余页预算（all-platform-chat-cache-first R3）：缓存优先阶段与随后的网络阶段共享 HYDRATE_PAGES 页总预算；
     * 一次锚点恢复开始时重置，阶段切换与 onFresh 先到/后到都不重置；实际发起一页更早读取才扣 1。
     */
    private var anchorHydrationBudget = work.keepwriting.core.ChatReadingAnchor.HYDRATE_PAGES

    private fun resetAnchorHydrationBudget() {
        anchorHydrationBudget = work.keepwriting.core.ChatReadingAnchor.HYDRATE_PAGES
    }

    /** 行的稳定键（reading-position-persistence）：消息按序号或时间；分隔符等非消息行没有。 */
    private fun stableKeyOf(item: ChatRender.Item): String? =
        (item as? ChatRender.Item.Message)?.let { work.keepwriting.core.ChatReadingAnchor.stableRowKeyOf(it.seq, it.at) }

    /**
     * 按持久化的阅读位置找回这一行（reading-position-persistence，executor 线程）：已显示的行里有就定位到它；没有就沿本地缓存
     * 的更早分页游标链再读一页前插，最多 [work.keepwriting.core.ChatReadingAnchor.HYDRATE_PAGES] 页（读取经缓存回退，离线时沿
     * 本地缓存链走）；仍未命中回落到最新底部。正在加载更早页时不水合，直接回落。
     */
    private fun resolvePendingAnchor(cacheOnly: Boolean = false) {
        if (hydratingAnchor) return // 防重入（fix-android-offline-queue-robustness）：慢水合在途时再触发不二次水合；回调先清锁再递归，递归不受影响
        val id = roomId ?: return
        val pending = pendingAnchor ?: return
        val stableKeys = rows.map { stableKeyOf(it.item) ?: "" } // 没有稳定键的行（分隔符等）不会与锚点的行键相等
        if (work.keepwriting.core.ChatReadingAnchor.findRow(pending, listOf(stableKeys))) {
            val row = rows[stableKeys.indexOf(pending.rowKey)]
            pendingAnchor = null
            restoreAnchor = id to work.keepwriting.core.ScrollAnchorMemory.Anchor(atBottom = false, rowKey = row.key, offsetPx = pending.offsetPx)
            restoreSignal++
            resetAnchorHydrationBudget()
            return
        }
        val next = cursor
        if (anchorHydrationBudget <= 0 || next == null || loadingEarlier) {
            // 缓存优先阶段：本地缓存链内没找到且 onFresh 仍在途时保留 pendingAnchor，不提前清空跳底
            if (cacheOnly && openPending) return
            fallbackToBottom()
            return
        }
        if (cacheOnly && readCachedEarlier == null) {
            // 未注入缓存读回调：本阶段不发起读取、不扣预算；onFresh 仍在途则保留 pendingAnchor，否则转网络阶段用完整预算继续
            if (openPending) return
            resolvePendingAnchor(cacheOnly = false)
            return
        }
        val gen = ++anchorHydrationGen
        hydratingAnchor = true
        fetchEarlierForAnchor(id, gen, cacheOnly) { ok ->
            // 先判代际与当前群聊：换群聊后旧回调直接作废，不能把新群聊的水合锁清掉（fix-android-offline-queue-robustness）
            if (gen != anchorHydrationGen || roomId != id) return@fetchEarlierForAnchor
            hydratingAnchor = false
            anchorHydrationBudget -= 1 // 实际发起了一页更早读取（缓存读或网络读）才计预算
            if (ok) resolvePendingAnchor(cacheOnly)
            else if (cacheOnly && openPending) {
                // 本地缓存链没有这一行，且首次网络刷新还在途：保留 pendingAnchor 等 onFresh 落定后按剩余预算继续/回落最新
            } else if (cacheOnly) {
                // 缓存未命中但网络首屏已先完成（onFresh 已落定）：转网络阶段用剩余预算继续（阶段切换不重置预算）
                resolvePendingAnchor(cacheOnly = false)
            } else fallbackToBottom()
        }
    }

    private fun fallbackToBottom() {
        pendingAnchor = null
        resetAnchorHydrationBudget()
        jumpSignal++
    }

    /**
     * 为找回阅读位置读一页更早群消息并前插（请求与 [loadEarlier] 相同；结果只进当前列表与内存缓存，持久化离线缓存由读取通道落库）。
     * [onDone](是否读到了) 回到 executor 线程。
     */
    private fun fetchEarlierForAnchor(id: String, gen: Int, cacheOnly: Boolean = false, onDone: (Boolean) -> Unit) {
        val earlier = cursor ?: return onDone(false)
        val handle: (DsbotApi.Result?) -> Unit = handle@{ res ->
            // 两道过期检查都在改列表 / 游标 / 缓存之前（fix-android-offline-stale-hydration）：先判代际与会话（换群聊后作废），
            // 再判游标：同一会话里加载更早或整页重取已改了列表，这一页丢弃，回 true 让外层按新列表重新找锚点
            if (gen != anchorHydrationGen || roomId != id) return@handle onDone(false)
            if (cursor != earlier) return@handle onDone(true)
            val page = (res as? DsbotApi.Result.Ok)?.value?.let { RoomChat.decodeRoomPage(it) } ?: return@handle onDone(false)
            val rendered = RoomChat.renderRoom(page, roster)
            if (rendered.isEmpty()) {
                cursor = null
                canLoadEarlier = false
                return@handle onDone(false)
            }
            val existing = rows
            val junction = ChatRender.junctionSeparator(rendered, existing.map { it.item })
            val merged = ArrayList<Row>(rendered.size + existing.size + 1)
            rendered.forEach { merged.add(Row(nextRowKey++, it)) }
            junction?.let { merged.add(Row(nextRowKey++, it)) }
            val addedCount = merged.size
            merged.addAll(existing)
            rows = merged
            serverCount += addedCount
            cursor = page.cursor
            canLoadEarlier = page.cursor != null
            saveToCache()
            onDone(true)
        }
        if (cacheOnly) {
            // 缓存优先阶段的水合只走本地缓存读（不发网络、不等慢网）
            val reader = readCachedEarlier
            if (reader != null) reader("room-chat", RoomChat.roomChatRequest(id, Json.encode(earlier))) { res -> handle(res) } else onDone(false)
        } else {
            readApi("room-chat", RoomChat.roomChatRequest(id, Json.encode(earlier))) { res -> handle(res) }
        }
    }

    /**
     * 更早一页的提前预取（prefetch-buffer）：列表接近顶部时由页面调用。有更早游标、没有在加载或预取、这一页没预取过才读一次；
     * 结果只写持久化离线缓存（读取成功即落库），不动当前列表。离线查看中不预取。executor 线程。
     */
    fun prefetchEarlierPage() {
        execute(Runnable {
            val id = roomId ?: return@Runnable
            val cur = cursor ?: return@Runnable
            if (!canLoadEarlier || loadingEarlier || prefetchingEarlier) return@Runnable
            if (offlineHint != null) return@Runnable
            val body = RoomChat.roomChatRequest(id, Json.encode(cur))
            if (!prefetchedEarlier.add(body)) return@Runnable
            prefetchingEarlier = true
            readApi("room-chat", body) { prefetchingEarlier = false }
        })
    }

    private fun replaceRows(items: List<ChatRender.Item>) {
        rowsGen++ // 整页替换列表：游标不变时游标守卫拦不住，同游标的在途旧页也作废
        rows = items.map { Row(nextRowKey++, it) }
    }

    /** feed 重连后补取当前群页（断线窗口内发布的群消息不可重放）。executor 线程内调用。 */
    fun refreshIfOpen() {
        val id = roomId ?: return
        // 流式续接（stream-continuity-on-reconnect）：重连后的整页重取不清已显示的流式提示，与当前列表合并续接
        openOnExecutor(id, keepStream = true)
    }

    fun loadEarlier() {
        if (loadingEarlier || roomId == null || cursor == null) return
        // 先置位在途标记、再捕获代际（fix-android-load-earlier-stale-guard，实现评审 R1 的 M1）：本函数由 UI 线程直接调用，
        // 反过来写的话，与 executor 切会话交错时旧请求会过期返回而不复位，新会话的「加载更早」就一直卡在加载中
        loadingEarlier = true
        val gen = loadEarlierGen
        val rowsGenAt = rowsGen // 发请求时的整页替换代际：应答到达前列表已被整页替换 / 合并改写（哪怕游标没变）则丢弃这一页
        val id = roomId ?: run { loadingEarlier = false; return }
        val cur = cursor ?: run { loadingEarlier = false; return }
        val endpoint = "room-chat"
        val payload = RoomChat.roomChatRequest(id, Json.encode(cur))
        val handle: (DsbotApi.Result) -> Unit = handle@{ res ->
            if (gen != loadEarlierGen || rowsGen != rowsGenAt || roomId != id) return@handle // 过期应答：换群后到达、或同游标但列表已被整页替换 / 合并改写的旧页整体丢弃，不碰任何状态
            loadingEarlier = false
            if (cursor != cur) return@handle // 同一群内首页刷新或水合改写：捕获的游标不再是当前游标
            when (res) {
                is DsbotApi.Result.Ok -> {
                    val page = RoomChat.decodeRoomPage(res.value)
                    // 交界时间分隔（android-chat-polish）：更早页与既有列表之间按两侧最近带时间消息判定
                    val renderedItems = RoomChat.renderRoom(page, roster)
                    val existing = rows
                    val junction = ChatRender.junctionSeparator(renderedItems, existing.map { it.item })
                    val next = ArrayList<Row>(renderedItems.size + existing.size + 1)
                    renderedItems.forEach { next.add(Row(nextRowKey++, it)) }
                    junction?.let { next.add(Row(nextRowKey++, it)) }
                    val addedCount = next.size
                    next.addAll(existing)
                    rows = next
                    serverCount += addedCount
                    cursor = page.cursor
                    canLoadEarlier = page.cursor != null
                    saveToCache()
                }
                is DsbotApi.Result.BotError -> notice = tr("更早记录加载失败：${res.code}", "Could not load earlier messages: ${res.code}")
                is DsbotApi.Result.Failure -> notice = tr("更早记录加载失败（网络）", "Could not load earlier messages (network)")
            }
        }
        // 离线查看时群聊更早分页只读本地缓存（all-platform-chat-cache-first R3）：api 通道不经离线回退，
        // 用注入的 cache-only 读回调前插已缓存更早页，不发网络、不报「更早记录加载失败（网络）」。
        val reader = readCachedEarlier
        if (offlineHint != null && reader != null) {
            reader(endpoint, payload) { cached -> handle(cached ?: DsbotApi.Result.Failure(null, DsbotApi.Reason.NETWORK)) }
        } else {
            api(endpoint, payload) { res -> handle(res) }
        }
    }

    // ---- 发送箱（dsbot-outbox-retry；全部在 executor 线程读写）----

    private val outboxStore = work.keepwriting.core.Outbox()
    /** 当前群的本地待确认消息（发送中 / 未发送），渲染在聊天末尾。 */
    var outbox by mutableStateOf<List<work.keepwriting.core.Outbox.Entry>>(emptyList())
        private set
    var sentSignal by androidx.compose.runtime.mutableIntStateOf(0)
        private set
    var sendScrollSignal by androidx.compose.runtime.mutableIntStateOf(0)
        private set

    private fun refreshOutboxView() {
        // 离线队列的行映射成发送箱行一并显示，按各行在内存发送箱计数器里的顺序号排先后（chat-offline-send-queue）
        val key = roomId?.let { keyOf(it) }
        val queued = key?.let { k -> sendQueue?.rows(k).orEmpty() } ?: emptyList()
        queued.maxOfOrNull { it.outboxId }?.let(outboxStore::reserveUpTo)
        val own = key?.let { outboxStore.entries(it) } ?: emptyList()
        outbox = (own.map { it.id to it } + queued.map { it.outboxId to work.keepwriting.core.SendQueue.run { it.toEntry() } })
            .sortedBy { it.first }
            .map { it.second }
    }

    /** 队列有变化（入队、补发推进、删除）：重画合并后的发送箱。外壳在 executor 线程上调用。 */
    fun onSendQueueChanged() {
        refreshOutboxView()
    }

    /** 当前群队列里已经发出过的行（已发送待确认、未发送）：与服务端用户行一起对账。排队中的行请求从未发出，不参与。 */
    private fun attemptedQueueRows(): List<work.keepwriting.core.SendQueue.Row> =
        roomId?.let { id -> sendQueue?.rows(keyOf(id)).orEmpty() }?.filter {
            it.state == work.keepwriting.core.SendQueue.State.SENT || it.state == work.keepwriting.core.SendQueue.State.FAILED
        } ?: emptyList()

    /**
     * 群聊的对账依据：真实 room-chat 的用户行没有 seq（实测 {id, kind:user, text, time}），以服务端 time
     * 为顺序值。每次读取群页时记下用户行 (time, text) 与页面最大 time；窗口取发送时的最大 time（服务端时钟，
     * 与手机本地时钟无关）。
     */
    private var pageUserRows: List<work.keepwriting.core.Outbox.UserRow> = emptyList()
    private var pageMaxTime: Long = -1L

    /** 群页还没读到（不知道服务端最新 time）时不给自动确认的机会：本地行停在「已发送」，可删除。 */
    private fun window(): Long = if (pageMaxTime >= 0) pageMaxTime else Long.MAX_VALUE

    private fun notePage(page: RoomChat.RoomPage) {
        val incomingUsers = page.items.filter { it.kind == "user" }
            .map { work.keepwriting.core.Outbox.UserRow(it.time ?: it.seq, it.text ?: "") }
        pageUserRows = if (page.incremental) {
            if (incomingUsers.isEmpty()) pageUserRows else pageUserRows + incomingUsers
        } else {
            incomingUsers
        }
        pageMaxTime = maxOf(pageMaxTime, page.items.maxOfOrNull { it.time ?: -1L } ?: -1L)
        roomId?.let { bumpNewest(it, page.items.maxOfOrNull { it.time ?: 0L }) }
    }

    private fun reconcileOutbox() {
        val id = roomId ?: return
        val key = keyOf(id)
        val queued = attemptedQueueRows()
        if (queued.isEmpty()) {
            if (outboxStore.reconcile(key, pageUserRows).isNotEmpty()) refreshOutboxView()
            return
        }
        val own = outboxStore.entries(key).filter { it.state != work.keepwriting.core.Outbox.State.QUEUED }
        val pending = own.map { work.keepwriting.core.Outbox.Pending(it.text, it.window, it.state == work.keepwriting.core.Outbox.State.FAILED) } +
            queued.map { work.keepwriting.core.Outbox.Pending(it.text, it.window, it.state == work.keepwriting.core.SendQueue.State.FAILED) }
        val hit = work.keepwriting.core.Outbox.matchPending(pending, pageUserRows)
        var changed = false
        for (i in own.indices) {
            if (hit[i]) changed = outboxStore.remove(own[i].id) || changed
        }
        for (j in queued.indices) {
            if (hit[own.size + j]) sendQueue?.remove(queued[j].outboxId)
        }
        if (changed) refreshOutboxView()
    }

    /** 「离线队列已满」的提示文案：发送处与结束离线查看处共用。 */
    private fun offlineQueueFullNotice() = tr("离线排队的消息已满（200 条或 512MiB），请先删除一些", "The offline queue is full (200 items or 512MiB). Delete some queued messages first")

    private fun showQueueFullNotice() {
        noticeState.value = offlineQueueFullNotice()
        noticeIsQueueFull = true
        noticeIsLoadError = false
    }

    /**
     * 结束离线查看（外壳恢复在线时调用）：恢复在线后队列会自动补发，「离线队列已满」的提示不再成立，一并撤掉；
     * 其余提示是用户上一步操作的结果，留给下一次操作更新。
     */
    fun leaveOfflineViewing() {
        offlineHint = null
        if (noticeIsQueueFull) notice = null
        // 离线期间选进附件栏、还没上传的本地附件（offline-media-outbox）：恢复在线后按在线路径上传，不自动发消息
        for (att in attachments) {
            if (att.status == "idle") uploadAttachment(att)
        }
    }

    /**
     * 离线缓存被用户清除（外壳在写线程清完库后调用，executor 线程执行）：丢弃全部页缓存、滚动记忆与
     * 页元数据（增量游标随缓存一并失效），当前显示的行不变。
     */
    fun clearOfflineCaches() {
        execute(Runnable {
            val rebindId = roomId
            val rebind = openPending && rows.isEmpty() && rebindId != null
            cacheTicket++
            flight.reset()
            openPending = false // 复位加载/打开中标记：首屏在途时清缓存也不会停在「加载中」
            openingEmpty = false
            anchorHydrationGen++ // 作废在途锚点水合：旧页不得插回当前列表
            hydratingAnchor = false
            loadEarlierGen++ // 作废在途更早分页
            loadingEarlier = false
            syncFailed = false
            cache.clear()
            scrollMemory.clear()
            roomMeta.clear()
            // 阅读位置指向的缓存页已清：持久化的阅读位置一并清掉（reading-position-persistence）
            readingAnchors?.clearAll()
            if (rebind && rebindId != null) {
                // 首屏在途且当前无行：复位后为当前群目标重新发起既有读取并绑定呈现目标（旧首屏回调按票据作废）
                contentTarget = rebindId
                openOnExecutor(rebindId, keepStream = true)
            }
        })
    }

    /** 同步失败提示的「重试」（all-platform-chat-cache-first）：不清行、不清草稿、不跳底的刷新，成功清除提示。 */
    fun retrySync() {
        execute(Runnable {
            val id = roomId ?: return@Runnable
            openOnExecutor(id, keepStream = true)
        })
    }

    /** 重试打开当前群聊（加载失败态「重试」入口，all-platform-chat-cache-first R2）。 */
    fun retryOpen() {
        execute(Runnable {
            val id = roomId ?: return@Runnable
            openOnExecutor(id, keepStream = true)
        })
    }

    /** 群消息提交：进入发送箱后经 session/prompt（或 0.4.3 带暂存附件时走 send；@提及/引用都在文本中）。 */
    fun send(text: String, requestId: String? = null): Boolean {
        if (roomId == null) return false
        // 离线查看中纯文字消息排队等联网后补发（chat-offline-send-queue）；队列已满时拒绝并保留输入内容
        if (offlineHint != null && sendQueue?.isFull == true) {
            showQueueFullNotice()
            return false
        }
        // 失败后退回草稿、未编辑就重发的文字复用原 requestId（chat-draft-persistence）；没传则维持原逻辑（在线留空、离线入队生成）
        execute(Runnable { enqueue(text, text, emptyList(), requestId = requestId) })
        return true
    }

    /**
     * 离线查看中把一条纯文字群消息排进离线队列（chat-offline-send-queue）：请求发不出去，联网后自动补发。
     * 同步预检之后队列刚好被占满时返回 false，调用方改走原来的发送流程；落盘时才发现已满也一样，不悄悄丢掉用户写的内容。
     */
    private fun queueOffline(id: String, text: String, requestId: String? = null): Boolean {
        val queue = sendQueue ?: return false
        if (offlineHint == null) return false
        if (queue.isFull) return false
        queue.enqueue(
            work.keepwriting.core.SendQueue.Draft(
                outboxId = outboxStore.reserveId(),
                chatKey = keyOf(id),
                chatId = id,
                sessionId = id,
                text = text,
                display = text,
                window = window(),
                requestId = requestId ?: java.util.UUID.randomUUID().toString(),
                mode = null,
                via = work.keepwriting.core.SendQueue.Via.PROMPT,
            ),
        ) { ok ->
            if (ok) {
                refreshOutboxView()
                sendScrollSignal++
                onOfflineQueued?.invoke()
            } else {
                enqueue(text, text, emptyList(), requestId = requestId)
            }
        }
        return true
    }

    private fun enqueue(
        text: String,
        display: String,
        receipts: List<String>,
        stagedImages: List<String> = emptyList(),
        stagedFiles: List<String> = emptyList(),
        requestId: String? = null,
        useBotSend: Boolean = false,
    ) {
        val id = roomId ?: run {
            notice = tr("群会话未就绪，稍候再发", "Group session not ready, try again shortly")
            return
        }
        // 纯文字消息在离线查看中排队；带附件的消息在外层已被拒绝，不会走到这里
        if (receipts.isEmpty() && stagedImages.isEmpty() && stagedFiles.isEmpty() && queueOffline(id, text, requestId)) return
        val entry = outboxStore.add(
            chatKey = keyOf(id),
            text = text,
            display = display,
            receipts = receipts,
            window = window(),
            stagedImages = stagedImages,
            stagedFiles = stagedFiles,
            requestId = requestId,
            useBotSend = useBotSend,
        )
        refreshOutboxView()
        sendScrollSignal++
        dispatch(entry, id)
    }

    private fun dispatch(entry: work.keepwriting.core.Outbox.Entry, sessionId: String) {
        if (entry.useBotSend) {
            val payload = work.keepwriting.core.StagedAttachments.sendRequest(
                sessionId = sessionId,
                text = entry.text,
                images = entry.stagedImages,
                files = entry.stagedFiles,
                requestId = entry.requestId,
            )
            api("send", payload) { res ->
                when (res) {
                    is DsbotApi.Result.Ok -> {
                        outboxStore.setState(entry.id, work.keepwriting.core.Outbox.State.SENT)
                        sentSignal++
                        notice = null
                        noticeIsLoadError = false
                        refreshOutboxView()
                        if (roomId == sessionId) openOnExecutor(sessionId, keepStream = true)
                    }
                    is DsbotApi.Result.BotError -> {
                        failDispatched(entry, work.keepwriting.core.StagedAttachments.errorMessage(res.code, res.message))
                    }
                    is DsbotApi.Result.Failure -> {
                        if (res.reason == DsbotApi.Reason.NETWORK) onSendNetworkFailure?.invoke()
                        failDispatched(entry, tr("发送失败（网络）", "Send failed (network)"))
                    }
                }
            }
            return
        }
        val request = promptRequest(sessionId, entry.text, entry.receipts, entry.requestId)
        rpcCall("session/prompt", request) { res ->
            if (res is work.keepwriting.core.DshMux.Result.Err) {
                // mux 通道把断连、超时等传输层失败统一报成 gateway/closed
                if (res.code == "gateway/closed") onSendNetworkFailure?.invoke()
                failDispatched(entry, tr("发送失败：${res.code}", "Send failed: ${res.code}"))
            } else {
                outboxStore.setState(entry.id, work.keepwriting.core.Outbox.State.SENT)
                sentSignal++
                notice = null
                noticeIsLoadError = false
                refreshOutboxView()
                // 群的 feed 不推用户消息（只推 room 信号）：成功后立即重读群页，以服务端用户行确认本地行
                if (roomId == sessionId) openOnExecutor(sessionId, keepStream = true)
            }
        }
    }

    /**
     * 发送失败（chat-draft-persistence）：纯文字行不留「未发送」行——从发送箱移除并把文字与待复用 requestId 退回该群草稿，
     * 提示「内容已退回输入框」；带附件 / 回执的行仍转「未发送」，等用户点按重试或删除（草稿不承载附件）。
     */
    private fun failDispatched(entry: work.keepwriting.core.Outbox.Entry, failure: String) {
        if (isPlainTextEntry(entry) && onRestoreDraft != null) {
            outboxStore.remove(entry.id)
            onRestoreDraft.invoke(entry.chatKey, entry.text, entry.requestId)
            notice = tr("$failure，内容已退回输入框", "$failure. Returned to the input box")
        } else {
            outboxStore.setState(entry.id, work.keepwriting.core.Outbox.State.FAILED)
            notice = tr("$failure，可点按重试", "$failure. Tap to retry")
        }
        noticeIsLoadError = false
        refreshOutboxView()
    }

    /** 纯文字行：无附件（旧版回执与 0.4.3 暂存都为空）且正文非空——发送失败才退回草稿；带附件行保持「未发送」可重试。 */
    private fun isPlainTextEntry(entry: work.keepwriting.core.Outbox.Entry): Boolean =
        entry.receipts.isEmpty() && entry.stagedImages.isEmpty() && entry.stagedFiles.isEmpty() && entry.text.isNotBlank()

    /** 文字（或旧版附件）群消息的 session/prompt 请求体；在线发送、手动重试与离线补发共用。 */
    private fun promptRequest(sessionId: String, text: String, receiptIds: List<String>, requestId: String?): String =
        work.keepwriting.core.AttachmentMessages.promptRequest(
            requestId = requestId ?: java.util.UUID.randomUUID().toString(),
            sessionId = sessionId,
            receiptIds = receiptIds,
            text = if (receiptIds.isEmpty()) text else text.trim(),
        )

    /** 补发带附件行的上传结果：暂存 id（STAGED）、旧版回执（LEGACY）或失败。 */
    private sealed interface QueuedUploads {
        data class Staged(val images: List<String>, val files: List<String>) : QueuedUploads
        data class Legacy(val receipts: List<String>) : QueuedUploads
        data class Failed(val outcome: work.keepwriting.core.SendOutcome, val why: String) : QueuedUploads
    }

    /** 离线补发遇到网络层的失败：连接类（断网、超时）稍后重试；会话失效、Host 未受信任要等重新认证。 */
    private fun failureOutcome(res: DsbotApi.Result.Failure): work.keepwriting.core.SendOutcome =
        if (res.reason == DsbotApi.Reason.NETWORK) work.keepwriting.core.SendOutcome.CONNECTION_LOST
        else work.keepwriting.core.SendOutcome.BLOCKED

    /**
     * 补发一条带附件的离线排队群消息（offline-media-outbox）：按当前远端模式逐个上传暂存目录里的附件字节——
     * STAGED_ALL：图片 stage-image、文件 stage-file（0.4.7 二进制上传可用时先二进制上传、失败回退 stage-file）；
     * STAGED_IMAGES_ONLY：纯图片 stage-image、含文件走旧版回执；LEGACY：全部旧版回执——成功后按模式分流提交
     * （STAGED_* 经 POST send，LEGACY 经 session/prompt），复用入队时的 requestId；与私聊同一分流。
     * 附件文件缺失或上传被拒整行转未发送（REJECTED），网络失败停止本轮（CONNECTION_LOST），会话失效/Host 未受信停止（BLOCKED）。
     */
    fun dispatchQueuedMedia(row: work.keepwriting.core.SendQueue.Row, onDone: (work.keepwriting.core.SendOutcome) -> Unit) {
        execute(Runnable {
            if (row.via != work.keepwriting.core.SendQueue.Via.PROMPT) {
                onDone(work.keepwriting.core.SendOutcome.REJECTED)
                return@Runnable
            }
            val mode = attachmentMode()
            val hasFile = row.media.any { it.kind != work.keepwriting.core.MediaKind.IMAGE }
            val useStaged = when (mode) {
                work.keepwriting.core.StagedAttachments.Mode.STAGED_ALL -> true
                work.keepwriting.core.StagedAttachments.Mode.STAGED_IMAGES_ONLY -> !hasFile
                work.keepwriting.core.StagedAttachments.Mode.LEGACY -> false
            }
            uploadQueuedMedia(row, useStaged) { uploaded ->
                when (uploaded) {
                    is QueuedUploads.Failed -> {
                        if (roomId == row.chatId) {
                            notice = tr("${uploaded.why}，附件已保留，可点按重试", "${uploaded.why}. The attachment is kept; tap to retry")
                            noticeIsLoadError = false
                        }
                        onDone(uploaded.outcome)
                    }
                    else -> submitQueuedMedia(row, uploaded, useStaged, onDone)
                }
            }
        })
    }

    /**
     * 0.4.7 二进制上传是否可用（fix-android-connection-state-guards）：通道已注入，且按发送时的 [imageLimits] 判定。
     * 控制器贯穿整次连接，不能用构造时的 state 快照固化——无缓存首连时首份 state 尚未到达。
     */
    private fun binaryUploadEnabled(): Boolean = binaryUpload != null && work.keepwriting.core.StagedAttachments.binaryUploadAvailable(imageLimits())

    /** 逐个（串行）上传行内附件；结果经 [onDone] 一次交回。 */
    private fun uploadQueuedMedia(row: work.keepwriting.core.SendQueue.Row, useStaged: Boolean, onDone: (QueuedUploads) -> Unit) {
        val media = row.media
        val images = ArrayList<String>()
        val files = ArrayList<String>()
        val receipts = ArrayList<String>()
        val binaryFirst = binaryUploadEnabled()

        fun fail(outcome: work.keepwriting.core.SendOutcome, why: String) = onDone(QueuedUploads.Failed(outcome, why))

        fun stageFile(m: work.keepwriting.core.QueuedMedia, bytes: ByteArray, next: () -> Unit) {
            val payload = { work.keepwriting.core.StagedAttachments.stageFileRequest(m.name, work.keepwriting.core.StagedAttachments.encodeCanonicalBase64(bytes)) }
            stageUpload("stage-file", payload) { res ->
                when (res) {
                    is DsbotApi.Result.Ok ->
                        work.keepwriting.core.StagedAttachments.decodeStagedId(res.value)?.let { files += it; next() }
                            ?: fail(work.keepwriting.core.SendOutcome.REJECTED, tr("暂存应答无法解析", "Stage response could not be read"))
                    is DsbotApi.Result.BotError ->
                        fail(work.keepwriting.core.SendOutcome.REJECTED, work.keepwriting.core.StagedAttachments.errorMessage(res.code, res.message, isFile = true))
                    is DsbotApi.Result.Failure -> fail(failureOutcome(res), tr("上传失败（网络）", "Upload failed (network)"))
                }
            }
        }

        fun next(i: Int) {
            if (i >= media.size) {
                onDone(if (useStaged) QueuedUploads.Staged(images.toList(), files.toList()) else QueuedUploads.Legacy(receipts.toList()))
                return
            }
            val m = media[i]
            val bytes = sendQueue?.readMedia(m.fileName)
            if (bytes == null) {
                fail(work.keepwriting.core.SendOutcome.REJECTED, tr("附件暂存文件缺失", "The staged attachment is missing"))
                return
            }
            if (!useStaged) {
                upload(row.sessionId, m.name, m.mediaType, bytes) { res ->
                    when (res) {
                        is DsbotApi.Result.Ok ->
                            work.keepwriting.core.AttachmentMessages.decodeUpload(res.value)?.let { receipts += it.receiptId; next(i + 1) }
                                ?: fail(work.keepwriting.core.SendOutcome.REJECTED, tr("上传应答无法解析", "Upload response could not be read"))
                        is DsbotApi.Result.BotError -> fail(work.keepwriting.core.SendOutcome.REJECTED, tr("上传被拒：${res.code}", "Upload rejected: ${res.code}"))
                        is DsbotApi.Result.Failure -> fail(failureOutcome(res), tr("上传失败（网络）", "Upload failed (network)"))
                    }
                }
                return
            }
            if (m.kind == work.keepwriting.core.MediaKind.IMAGE) {
                val payload = { work.keepwriting.core.StagedAttachments.stageImageRequest(m.mediaType ?: "image/jpeg", work.keepwriting.core.StagedAttachments.encodeCanonicalBase64(bytes), m.name) }
                stageUpload("stage-image", payload) { res ->
                    when (res) {
                        is DsbotApi.Result.Ok ->
                            work.keepwriting.core.StagedAttachments.decodeStagedId(res.value)?.let { images += it; next(i + 1) }
                                ?: fail(work.keepwriting.core.SendOutcome.REJECTED, tr("暂存应答无法解析", "Stage response could not be read"))
                        is DsbotApi.Result.BotError ->
                            fail(work.keepwriting.core.SendOutcome.REJECTED, work.keepwriting.core.StagedAttachments.errorMessage(res.code, res.message, isFile = false))
                        is DsbotApi.Result.Failure -> fail(failureOutcome(res), tr("上传失败（网络）", "Upload failed (network)"))
                    }
                }
                return
            }
            val channel = binaryUpload
            if (binaryFirst && channel != null) {
                channel(m.name, m.mediaType, bytes) { res ->
                    val id = (res as? DsbotApi.Result.Ok)?.let { work.keepwriting.core.StagedAttachments.decodeStagedId(it.value) }
                    if (id != null) {
                        files += id
                        next(i + 1)
                    } else {
                        stageFile(m, bytes) { next(i + 1) }
                    }
                }
            } else {
                stageFile(m, bytes) { next(i + 1) }
            }
        }
        next(0)
    }

    /** 上传完成后的提交：STAGED_* 经 POST send（附件 id + 入队 requestId），LEGACY 经 session/prompt（回执）。 */
    private fun submitQueuedMedia(row: work.keepwriting.core.SendQueue.Row, uploaded: QueuedUploads, useStaged: Boolean, onDone: (work.keepwriting.core.SendOutcome) -> Unit) {
        fun done(outcome: work.keepwriting.core.SendOutcome) {
            if (outcome == work.keepwriting.core.SendOutcome.SENT) {
                // 群的 feed 不推用户消息：群正开着时成功后立即重读群页让服务端用户行确认这条排队行，并给一次轻触感
                if (roomId == row.chatId) {
                    sentSignal++
                    openOnExecutor(row.sessionId, keepStream = true)
                }
            } else if (roomId == row.chatId) {
                notice = if (outcome == work.keepwriting.core.SendOutcome.REJECTED) {
                    tr("排队消息发送失败，可点按重试", "A queued message could not be sent. Tap to retry")
                } else {
                    tr("排队消息发送失败（网络），可点按重试", "A queued message could not be sent (network). Tap to retry")
                }
                noticeIsLoadError = false
            }
            onDone(outcome)
        }
        if (useStaged) {
            val staged = uploaded as? QueuedUploads.Staged ?: return onDone(work.keepwriting.core.SendOutcome.REJECTED)
            api("send", work.keepwriting.core.StagedAttachments.sendRequest(sessionId = row.sessionId, text = row.text, images = staged.images, files = staged.files, requestId = row.requestId)) { res ->
                if (res is DsbotApi.Result.Failure && res.reason == DsbotApi.Reason.NETWORK) onSendNetworkFailure?.invoke()
                done(
                    when (res) {
                        is DsbotApi.Result.Ok -> work.keepwriting.core.SendOutcome.SENT
                        is DsbotApi.Result.BotError -> work.keepwriting.core.SendOutcome.REJECTED
                        is DsbotApi.Result.Failure -> failureOutcome(res)
                    },
                )
            }
            return
        }
        val legacy = uploaded as? QueuedUploads.Legacy ?: return onDone(work.keepwriting.core.SendOutcome.REJECTED)
        rpcCall("session/prompt", promptRequest(row.sessionId, row.text.trim(), legacy.receipts, row.requestId)) { res ->
            // mux 通道把断连、超时等传输层失败统一报成 gateway/closed
            if (res is work.keepwriting.core.DshMux.Result.Err && res.code == "gateway/closed") onSendNetworkFailure?.invoke()
            done(
                when (res) {
                    is work.keepwriting.core.DshMux.Result.Ok -> work.keepwriting.core.SendOutcome.SENT
                    is work.keepwriting.core.DshMux.Result.Err ->
                        if (res.code == "gateway/closed") work.keepwriting.core.SendOutcome.CONNECTION_LOST else work.keepwriting.core.SendOutcome.REJECTED
                },
            )
        }
    }

    /**
     * 补发一条离线排队的群消息（chat-offline-send-queue）：请求体与在线发送同一段代码，发往入队时记下的群会话，
     * 结果三态交回外壳的补发循环。不走内存发送箱，也不在这里改队列状态。
     */
    fun dispatchQueued(row: work.keepwriting.core.SendQueue.Row, onDone: (work.keepwriting.core.SendOutcome) -> Unit) {
        execute(Runnable {
            if (row.via != work.keepwriting.core.SendQueue.Via.PROMPT) {
                onDone(work.keepwriting.core.SendOutcome.REJECTED)
                return@Runnable
            }
            rpcCall("session/prompt", promptRequest(row.sessionId, row.text, emptyList(), row.requestId)) { res ->
                val outcome = when {
                    res is work.keepwriting.core.DshMux.Result.Ok -> {
                        // 群的 feed 不推用户消息：群正开着时成功后立即重读群页让服务端用户行确认这条排队行，并给一次轻触感
                        if (roomId == row.chatId) {
                            sentSignal++
                            openOnExecutor(row.sessionId, keepStream = true)
                        }
                        work.keepwriting.core.SendOutcome.SENT
                    }
                    // mux 通道把断连、超时等传输层失败统一报成 gateway/closed
                    res is work.keepwriting.core.DshMux.Result.Err && res.code == "gateway/closed" ->
                        work.keepwriting.core.SendOutcome.CONNECTION_LOST
                    else -> work.keepwriting.core.SendOutcome.REJECTED
                }
                // 补发失败的提示只给正开着这个群的人看：行本身已经转成「未发送，点按重试」
                if (outcome != work.keepwriting.core.SendOutcome.SENT && roomId == row.chatId) {
                    // 纯文字排队行失败由外壳从队列移除并退回草稿（chat-draft-persistence）：提示改为「内容已退回输入框」
                    val rejected = outcome == work.keepwriting.core.SendOutcome.REJECTED
                    notice = when {
                        rejected -> tr("排队消息发送失败，内容已退回输入框", "A queued message could not be sent. Returned to the input box")
                        else -> tr("排队消息发送失败（网络），内容已退回输入框", "A queued message could not be sent (network). Returned to the input box")
                    }
                    noticeIsLoadError = false
                }
                onDone(outcome)
            }
        })
    }

    /** 点按「未发送」重试：只在未发送状态下重新发出一次。队列里的未发送行先移出队列，再按在线流程重发。 */
    fun retryOutbox(id: Long) {
        execute(Runnable {
            // 首份 state 守卫（fix-android-retry-before-first-state）：在线但当前连接尚未应用在线 state 时，任何未发送行（队列行、在线失败行）
            // 的重试都不认领、不派发——空快照或上一连接的旧快照会让附件行误走旧上传链路；外壳已补拉 state，提示稍后再试
            if (retryBlockedByPendingState()) {
                notice = tr("尚未连接或该条已不在未发送状态，稍后再试", "Not connected yet or this item is no longer unsent. Try again later")
                noticeIsLoadError = false
                return@Runnable
            }
            if (work.keepwriting.core.SendQueue.isQueueEntry(id)) {
                val queue = sendQueue ?: return@Runnable
                val outboxId = work.keepwriting.core.SendQueue.outboxIdOf(id)
                // 带附件/语音的未发送行（offline-media-outbox）：留在队列从「未发送」回「发送中」按同一流水线重发，不进纯文字内存发送箱
                val queued = queue.rows(roomId?.let { keyOf(it) } ?: "").firstOrNull { it.outboxId == outboxId }
                if (queued != null && (queued.media.isNotEmpty() || queued.voicePending)) {
                    queue.retryFailed(outboxId) { started ->
                        if (!started) {
                            notice = tr("尚未连接或该条已不在未发送状态，稍后再试", "Not connected yet or this item is no longer unsent. Try again later")
                            noticeIsLoadError = false
                        }
                    }
                    return@Runnable
                }
                queue.takeFailed(work.keepwriting.core.SendQueue.outboxIdOf(id)) { row ->
                    if (row != null) retryFromQueue(row)
                }
                return@Runnable
            }
            val entry = outboxStore.get(id) ?: return@Runnable
            if (entry.state != work.keepwriting.core.Outbox.State.FAILED) return@Runnable
            val room = roomId ?: return@Runnable
            if (entry.chatKey != keyOf(room)) return@Runnable // 只重试当前群的行
            val sending = outboxStore.setState(id, work.keepwriting.core.Outbox.State.SENDING) ?: return@Runnable
            refreshOutboxView()
            dispatch(sending, room)
        })
    }

    /** 队列里的未发送行重试：带着原来的行号与 requestId 放回内存发送箱，之后与在线发送完全一样。 */
    private fun retryFromQueue(row: work.keepwriting.core.SendQueue.Row) {
        val room = roomId ?: return
        if (row.chatKey != keyOf(room)) return // 只重试当前群的行
        val entry = outboxStore.restore(
            work.keepwriting.core.Outbox.Entry(
                id = row.outboxId,
                chatKey = row.chatKey,
                text = row.text,
                display = row.display,
                receipts = emptyList(),
                state = work.keepwriting.core.Outbox.State.SENDING,
                window = row.window,
                requestId = row.requestId,
                // 按本群的在线通道发（纯文字群消息走 session/prompt），不看入队时记下的通道
                useBotSend = false,
                mode = row.mode,
            ),
        )
        refreshOutboxView()
        dispatch(entry, room)
    }

    /** 删除本地行：丢弃，不发送。队列里的行（排队中、已发送、未发送）从队列删除。 */
    fun deleteOutbox(id: Long) {
        execute(Runnable {
            if (work.keepwriting.core.SendQueue.isQueueEntry(id)) {
                sendQueue?.remove(work.keepwriting.core.SendQueue.outboxIdOf(id))
                return@Runnable
            }
            if (outboxStore.remove(id)) refreshOutboxView()
        })
    }

    // ---- 附件（dsbot-attachments / dsbot043-attachments；与 ChatController 同构，session 为群会话 id）----

    val attachments = mutableStateListOf<ChatController.PendingAttachment>()
    private var nextAttachmentId = 1L

    /** 从 ContentResolver URI 读取附件（相册/文件选择器）：先按元数据预拦超限，压缩与缩略图解码都在 attachIo 后台。 */
    fun addAttachmentFromUri(
        resolver: android.content.ContentResolver,
        uri: android.net.Uri,
        pickedAsImage: Boolean = false,
    ) {
        execute(Runnable {
            val originRoomId = roomId
            val snapshotMode = attachmentMode()
            val snapshotLimits = imageLimits()
            val snapshotBatch = attachments.map { work.keepwriting.core.StagedAttachments.BatchItem(it.isImage, it.bytes.size.toLong()) }
            val snapshotAllStaged = attachments.all { it.staged }
            attachIo.execute {
                val read = ImageCompress.readPickedUri(
                    resolver = resolver,
                    uri = uri,
                    mode = snapshotMode,
                    limits = snapshotLimits,
                    existingBatch = snapshotBatch,
                    existingAllStaged = snapshotAllStaged,
                    pickedAsImage = pickedAsImage,
                    deleteAfterRead = false,
                )
                execute(Runnable {
                    if (roomId != originRoomId) {
                        (read as? ImageCompress.PickedRead.Ready)?.preview?.recycle()
                        return@Runnable
                    }
                    when (read) {
                        is ImageCompress.PickedRead.Rejected -> {
                            notice = work.keepwriting.core.StagedAttachments.validationMessage(read.error, snapshotLimits)
                            noticeIsLoadError = false
                        }
                        ImageCompress.PickedRead.Unreadable -> {
                            notice = tr("无法读取所选内容", "Cannot read the selected item")
                            noticeIsLoadError = false
                        }
                        is ImageCompress.PickedRead.Ready ->
                            enqueuePickedAttachment(read.name, read.mediaType, read.bytes, read.isImage, read.preview)
                    }
                })
            }
        })
    }

    private fun enqueuePickedAttachment(
        name: String,
        mediaType: String?,
        bytes: ByteArray,
        isImage: Boolean,
        preview: android.graphics.Bitmap?,
    ) {
        val mode = attachmentMode()
        val limits = imageLimits()
        val existing = attachments.map { work.keepwriting.core.StagedAttachments.BatchItem(it.isImage, it.bytes.size.toLong()) }
        val useStaged = work.keepwriting.core.StagedAttachments.shouldUseStaged(mode, isImage, attachments.all { it.staged })
        if (useStaged) {
            val err = work.keepwriting.core.StagedAttachments.validateCandidate(
                isImage = isImage,
                name = name,
                mediaType = mediaType,
                byteCount = bytes.size.toLong(),
                existing = existing,
                limits = limits,
            )
            if (err != null) {
                preview?.recycle()
                notice = work.keepwriting.core.StagedAttachments.validationMessage(err, limits)
                noticeIsLoadError = false
                return
            }
        }
        if (!useStaged) {
            for (prev in attachments) {
                if (prev.staged) {
                    prev.staged = false
                    prev.stagedId = null
                    uploadAttachment(prev)
                }
            }
        }
        val att = ChatController.PendingAttachment(
            id = nextAttachmentId++,
            name = name.ifBlank { "file" },
            bytes = bytes,
            isImage = isImage,
            mediaType = mediaType,
            staged = useStaged,
            preview = preview,
        )
        attachments.add(att)
        // 离线查看中不立即上传（offline-media-outbox）：附件保持待发态，发送时随文字一起进离线队列；恢复在线再按在线路径上传
        if (offlineHint == null) uploadAttachment(att)
    }

    private val attachIo = java.util.concurrent.Executors.newSingleThreadExecutor { r -> Thread(r, "attach-io").apply { isDaemon = true } }

    fun removeAttachment(id: Long) {
        execute(Runnable { attachments.removeAll { it.id == id } })
    }

    fun retryAttachment(id: Long) {
        execute(Runnable {
            val att = attachments.firstOrNull { it.id == id } ?: return@Runnable
            if (att.status == "failed") uploadAttachment(att)
        })
    }

    /** 既有 stage-file/stage-image base64 暂存链路（0.4.7 二进制上传的回退路径）。 */
    private fun stageViaBase64(att: ChatController.PendingAttachment) {
        val endpoint = if (att.isImage) "stage-image" else "stage-file"
        stageUpload(
            endpoint,
            {
                val b64 = work.keepwriting.core.StagedAttachments.encodeCanonicalBase64(att.bytes)
                if (att.isImage) {
                    work.keepwriting.core.StagedAttachments.stageImageRequest(att.mediaType ?: "image/jpeg", b64, att.name)
                } else {
                    work.keepwriting.core.StagedAttachments.stageFileRequest(att.name, b64)
                }
            },
        ) { res ->
            if (attachments.none { it.id == att.id } || !att.staged) return@stageUpload
            when (res) {
                is DsbotApi.Result.Ok -> {
                    val id = work.keepwriting.core.StagedAttachments.decodeStagedId(res.value)
                    if (id != null) {
                        att.stagedId = id
                        att.status = "ready"
                    } else {
                        att.status = "failed"
                        att.failReason = tr("暂存应答无法解析", "Stage response could not be read")
                    }
                }
                is DsbotApi.Result.BotError -> {
                    att.status = "failed"
                    att.failReason = work.keepwriting.core.StagedAttachments.errorMessage(res.code, res.message, isFile = !att.isImage)
                }
                is DsbotApi.Result.Failure -> {
                    att.status = "failed"
                    att.failReason = tr("上传失败（网络）", "Upload failed (network)")
                }
            }
        }
    }

    private fun uploadAttachment(att: ChatController.PendingAttachment) {
        att.status = "uploading"
        att.failReason = null
        if (att.staged) {
            att.stagedId = null
            // 0.4.7 二进制上传（dsbot047-send-idempotency）：普通文件优先原始字节路由，失败回退 stage-file
            // 是否启用按发送时的 limits 判定（fix-android-connection-state-guards）：0.4.3 远端回退 stage-file
            val channel = binaryUpload
            if (!att.isImage && channel != null && binaryUploadEnabled() && att.bytes != null) {
                channel(att.name, att.mediaType, att.bytes!!) { res ->
                    if (attachments.none { it.id == att.id } || !att.staged) return@channel
                    val okId = (res as? DsbotApi.Result.Ok)?.let { work.keepwriting.core.StagedAttachments.decodeStagedId(it.value) }
                    if (okId != null) {
                        att.stagedId = okId
                        att.status = "ready"
                    } else {
                        stageViaBase64(att)
                    }
                }
                return
            }
            stageViaBase64(att)
            return
        }
        val id = roomId ?: run {
            att.status = "failed"
            att.failReason = tr("群会话未就绪", "Group session not ready")
            return
        }
        upload(id, att.name, att.mediaType, att.bytes) { res ->
            if (attachments.none { it.id == att.id } || att.staged) return@upload
            when (res) {
                is DsbotApi.Result.Ok -> {
                    val decoded = work.keepwriting.core.AttachmentMessages.decodeUpload(res.value)
                    if (decoded != null) {
                        att.receiptId = decoded.receiptId
                        att.status = "ready"
                    } else {
                        att.status = "failed"
                        att.failReason = tr("上传应答无法解析", "Upload response could not be read")
                    }
                }
                is DsbotApi.Result.BotError -> {
                    att.status = "failed"
                    att.failReason = tr("上传被拒：${res.code}", "Upload rejected: ${res.code}")
                }
                is DsbotApi.Result.Failure -> {
                    att.status = "failed"
                    att.failReason = tr("上传失败（网络）", "Upload failed (network)")
                }
            }
        }
    }

    /** 发送：有附件时要求全部 ready，0.4.3/send-images 经 send 提交，旧远端经 session/prompt 提交。 */
    fun sendOrAttach(text: String, requestId: String? = null): Boolean {
        // 纯文字路径把待复用 requestId 交给 send；带附件路径沿用原来的生成逻辑（草稿不承载附件，不复用其 requestId）
        if (attachments.isEmpty()) return send(text, requestId = requestId)
        // 离线查看中带附件的消息（offline-media-outbox）：附件字节写入私有暂存目录，随文字一起进离线队列，联网后自动上传并发送
        if (sendQueue != null && offlineHint != null) {
            return sendOfflineWithMedia(text)
        }
        if (roomId == null) {
            notice = tr("群会话未就绪，稍候再发", "Group session not ready, try again shortly")
            noticeIsLoadError = false
            return false
        }
        if (attachments.any { it.status == "uploading" }) {
            notice = tr("附件还在上传", "Attachments are still uploading")
            noticeIsLoadError = false
            return false
        }
        if (attachments.any { it.status == "failed" }) {
            notice = tr("有附件上传失败，重试或移除后再发", "An attachment failed to upload. Retry or remove it, then send")
            noticeIsLoadError = false
            return false
        }
        if (attachments.any { it.status != "ready" }) return false
        execute(Runnable {
            val id = roomId ?: run {
                notice = tr("群会话未就绪，稍候再发", "Group session not ready, try again shortly")
                noticeIsLoadError = false
                return@Runnable
            }
            if (attachments.any { it.status == "uploading" }) {
                notice = tr("附件还在上传", "Attachments are still uploading")
                noticeIsLoadError = false
                return@Runnable
            }
            if (attachments.any { it.status == "failed" }) {
                notice = tr("有附件上传失败，重试或移除后再发", "An attachment failed to upload. Retry or remove it, then send")
                noticeIsLoadError = false
                return@Runnable
            }
            if (attachments.any { it.status != "ready" }) return@Runnable
            if (attachments.isEmpty()) return@Runnable // 连点：上一次已把附件转入发送箱，不再发出空消息
            val allStaged = attachments.all { it.staged }
            val allLegacy = attachments.none { it.staged }
            if (!allStaged && !allLegacy) {
                notice = tr("附件上传通道不一致，请重新选择", "Attachment upload mode changed. Please re-select")
                noticeIsLoadError = false
                return@Runnable
            }
            val visible = buildString {
                if (text.isNotEmpty()) append(text).append('\n')
                attachments.forEach { append(tr("[附件] ", "[Attachment] ")).append(it.name).append('\n') }
            }.trimEnd()
            if (allStaged) {
                val images = attachments.filter { it.isImage }.mapNotNull { it.stagedId }
                val files = attachments.filter { !it.isImage }.mapNotNull { it.stagedId }
                if (images.size + files.size != attachments.size) {
                    notice = tr("有附件暂存未完成，请重试", "An attachment is not staged yet. Please retry")
                    noticeIsLoadError = false
                    return@Runnable
                }
                attachments.clear()
                enqueue(
                    text = text.trim(),
                    display = visible,
                    receipts = emptyList(),
                    stagedImages = images,
                    stagedFiles = files,
                    requestId = work.keepwriting.core.StagedAttachments.newRequestId(),
                    useBotSend = true,
                )
            } else {
                val receipts = attachments.mapNotNull { it.receiptId }
                if (receipts.size != attachments.size) {
                    notice = tr("有附件上传未完成，请重试", "An attachment upload is incomplete. Please retry")
                    noticeIsLoadError = false
                    return@Runnable
                }
                attachments.clear()
                enqueue(text.trim(), visible, receipts, requestId = work.keepwriting.core.StagedAttachments.newRequestId(), useBotSend = false)
            }
        })
        return true
    }

    /**
     * 离线查看中带附件的群消息（offline-media-outbox）：附件字节写入私有暂存目录，与文字组成同一条离线队列行（入队时生成
     * requestId，联网补发时按当时远端模式逐个上传再按 STAGED 或 LEGACY 模式分流提交）。群会话未就绪、队列已满或暂存失败时
     * 拒绝并保留输入与附件栏；成功后清空附件栏、刷新视图。同步预检后在 executor 上执行。
     */
    private fun sendOfflineWithMedia(text: String): Boolean {
        val queue = sendQueue ?: return false
        val id = roomId ?: run {
            notice = tr("群会话未就绪，稍候再发", "Group session not ready, try again shortly")
            noticeIsLoadError = false
            return false
        }
        val totalBytes = attachments.sumOf { it.bytes.size.toLong() }
        if (!queue.canAccept(totalBytes)) {
            showQueueFullNotice()
            return false
        }
        // 暂存每个附件（扩展名取原名的，图片无扩展名按 jpg、其它按 bin）；任一失败就删掉已暂存的，附件栏与输入保留
        val media = ArrayList<work.keepwriting.core.QueuedMedia>(attachments.size)
        for (att in attachments) {
            val ext = att.name.substringAfterLast('.', "").filter { it.isLetterOrDigit() }.lowercase()
                .ifEmpty { if (att.isImage) "jpg" else "bin" }
            val fileName = queue.stageMedia(att.bytes, ext)
            if (fileName == null) {
                queue.deleteMedia(media)
                notice = tr("附件没能写入离线暂存，请重试", "An attachment could not be staged offline. Please try again")
                noticeIsLoadError = false
                return false
            }
            media += work.keepwriting.core.QueuedMedia(
                kind = if (att.isImage) work.keepwriting.core.MediaKind.IMAGE else work.keepwriting.core.MediaKind.FILE,
                name = att.name,
                mediaType = att.mediaType,
                fileName = fileName,
                bytes = att.bytes.size.toLong(),
            )
        }
        val visible = buildString {
            if (text.isNotEmpty()) append(text).append('\n')
            attachments.forEach { append(tr("[附件] ", "[Attachment] ")).append(it.name).append('\n') }
        }.trimEnd()
        queue.enqueue(
            work.keepwriting.core.SendQueue.Draft(
                outboxId = outboxStore.reserveId(),
                chatKey = keyOf(id),
                chatId = id,
                sessionId = id,
                text = text,
                display = visible,
                window = window(),
                requestId = work.keepwriting.core.StagedAttachments.newRequestId(),
                mode = null,
                via = work.keepwriting.core.SendQueue.Via.PROMPT,
                media = media,
                voicePending = false,
            ),
        ) { ok ->
            if (ok) {
                attachments.clear()
                refreshOutboxView()
                sendScrollSignal++
                onOfflineQueued?.invoke()
            } else {
                queue.deleteMedia(media)
                notice = tr("附件没能排进离线队列，请重试", "Attachments could not be queued offline. Please try again")
                noticeIsLoadError = false
            }
        }
        return true
    }

    /** 听写实例的留存表（voice-dictation-return）：随本控制器 / 连接存活，页面组合销毁重建后切回原聊天仍取回原实例。只在主线程访问。 */
    val voiceDictations = VoiceDictationStore()

    /** 离线时还能不能再录一条语音排队：处于离线查看、群会话已就绪且队列未满（条数与媒体字节）。主线程同步预检。 */
    fun canQueueOfflineVoice(): Boolean = offlineHint != null && roomId != null && sendQueue?.canAccept(0) == true

    /**
     * 离线录音开始时快照群聊归属（offline-voice-target）：开始录音的群仍是当前群才返回；window 取此刻的对账窗口
     * （入队后不再重算）。主线程调用。
     */
    fun snapshotOfflineVoiceTarget(chatId: String): OfflineVoiceTarget? {
        if (chatId != roomId) return null
        val id = roomId ?: return null
        return OfflineVoiceTarget(keyOf(id), id, id, window())
    }

    /**
     * 离线查看时按住麦克风录完（offline-media-outbox，群聊）：录音写入私有暂存目录并入队为待转写语音行（不发出转写
     * 请求、不产生音频消息），联网补发时先转写再发文字。松手时已判离线就入队，这里不再看 offlineHint（原因见
     * ChatController.queueOfflineVoice）；拿不到归属、队列已满或暂存失败时提示并返回 false。
     * 行的群归属（含对账窗口）取自开始录音时的快照 [target]：切群后仍排进原群，拿不到即提示拒绝、不回落当前群。
     * 主线程回调（录音封装在后台线程完成）。
     */
    fun queueOfflineVoice(bytes: ByteArray, target: OfflineVoiceTarget?): Boolean {
        val queue = sendQueue ?: return false
        // 行的归属（含对账窗口）一律取开始录音时的快照：切聊天后当前 roomId 已指向新群，不得回落去读
        val voice = target ?: run {
            notice = tr("群会话未就绪，稍后再录", "Group session not ready, try again shortly")
            noticeIsLoadError = false
            return false
        }
        if (!queue.canAccept(bytes.size.toLong())) {
            showQueueFullNotice()
            return false
        }
        val fileName = queue.stageMedia(bytes, "wav")
        if (fileName == null) {
            notice = tr("语音没能写入离线暂存，请重试", "The recording could not be staged offline. Please try again")
            noticeIsLoadError = false
            return false
        }
        val media = listOf(
            work.keepwriting.core.QueuedMedia(
                kind = work.keepwriting.core.MediaKind.VOICE,
                name = tr("语音", "Voice"),
                mediaType = "audio/wav",
                fileName = fileName,
                bytes = bytes.size.toLong(),
            ),
        )
        queue.enqueue(
            work.keepwriting.core.SendQueue.Draft(
                outboxId = outboxStore.reserveId(),
                chatKey = voice.chatKey,
                chatId = voice.chatId,
                sessionId = voice.sessionId,
                text = "",
                display = tr("语音（联网后转写发送）", "Voice (transcribed and sent when back online)"),
                window = voice.window,
                requestId = work.keepwriting.core.StagedAttachments.newRequestId(),
                mode = null,
                via = work.keepwriting.core.SendQueue.Via.PROMPT,
                media = media,
                voicePending = true,
            ),
        ) { ok ->
            if (ok) {
                refreshOutboxView()
                // 只在用户仍停在这个群时滚动：在别的群入队原群的语音行，不把当前页面滚到底
                if (roomId == voice.chatId) sendScrollSignal++
                onOfflineQueued?.invoke()
            } else {
                queue.deleteMedia(media)
                notice = tr("语音没能排进离线队列，请重试", "The recording could not be queued offline. Please try again")
                noticeIsLoadError = false
            }
        }
        return true
    }

    /** 读取群会话附件字节（session/attachment，与私聊同语义）；失败走 notice。 */
    fun readAttachment(attachmentRefJson: String, onResult: (ByteArray?) -> Unit) {
        execute(Runnable {
            val sid = roomId ?: run {
                notice = tr("群会话未就绪，无法查看附件", "Group session not ready, cannot open the attachment")
                onResult(null)
                return@Runnable
            }
            rpcCall(
                "session/attachment",
                work.keepwriting.core.AttachmentMessages.attachmentRequest(sid, attachmentRefJson),
            ) { res ->
                when (res) {
                    is work.keepwriting.core.DshMux.Result.Ok -> {
                        val inner = res.value?.let { Json.parse(it) as? Json.Value.Object }
                        val data = (inner?.members?.get("data") as? Json.Value.StringValue)?.value
                        if (data != null) {
                            onResult(android.util.Base64.decode(data, android.util.Base64.DEFAULT))
                        } else {
                            notice = tr("附件内容无法解析", "Attachment content could not be read")
                            onResult(null)
                        }
                    }
                    is work.keepwriting.core.DshMux.Result.Err -> {
                        notice = tr("附件读取失败：${res.code}", "Could not read attachment: ${res.code}")
                        onResult(null)
                    }
                }
            }
        })
    }

    /** feed 事件（NativeShellConnection 转发，executor 线程）：stream 逐字、message 定格。 */
    fun onFeedEvent(event: String, dataJson: String) {
        val id = roomId ?: return
        when (event) {
            "stream" -> {
                val obj = Json.parse(dataJson) as? Json.Value.Object ?: return
                val session = (obj.members["sessionId"] as? Json.Value.StringValue)?.value
                if (session != null && session != id) return
                val phase = (obj.members["phase"] as? Json.Value.StringValue)?.value
                // 群内多成员并行：不拼接单一流（后到 start 会 conflate 前一成员的文本），
                // 流式仅作提示，条目落定一律经 message 事件（appendBotMessage 去重）
                streamingText = if (phase == "end") null else tr("成员正在输入…", "A member is typing…")
            }
            "message" -> {
                val obj = Json.parse(dataJson) as? Json.Value.Object ?: return
                val session = (obj.members["sessionId"] as? Json.Value.StringValue)?.value
                if (session != null && session != id) return
                streamingText = null
                val item = (obj.members["item"] as? Json.Value.Object) ?: return
                bumpNewest(id, (item.members["time"] as? Json.Value.NumberValue)?.raw?.toLongOrNull())
                val kind = (item.members["kind"] as? Json.Value.StringValue)?.value
                val text = (item.members["text"] as? Json.Value.StringValue)?.value
                if (kind == "user") {
                    // 用户消息实时上屏并对账发送箱（dsbot-outbox-retry / dsbot043-attachments）
                    val seq = (item.members["seq"] as? Json.Value.NumberValue)?.raw?.toLongOrNull()
                    val time = (item.members["time"] as? Json.Value.NumberValue)?.raw?.toLongOrNull()
                    val via = (item.members["via"] as? Json.Value.StringValue)?.value
                    val hasRefs = ((item.members["imageRefs"] as? Json.Value.Array)?.items?.isNotEmpty() == true) ||
                        ((item.members["fileRefs"] as? Json.Value.Array)?.items?.isNotEmpty() == true)
                    val order = time ?: seq
                    if (order != null) {
                        pageMaxTime = maxOf(pageMaxTime, order)
                        if (pageUserRows.none { it.order == order }) {
                            pageUserRows = pageUserRows + work.keepwriting.core.Outbox.UserRow(order, text ?: "")
                        }
                    }
                    val known = seq != null && rows.any { row ->
                        when (val existing = row.item) {
                            is ChatRender.Item.Message -> existing.fromUser && existing.seq == seq
                            is ChatRender.Item.ViaTag -> existing.seq == seq
                            else -> false
                        }
                    }
                    if (seq != null && !known) {
                        if (!text.isNullOrEmpty() || !hasRefs) {
                            if (text != null) appendItem(ChatRender.Item.Message(fromUser = true, markdown = text, turn = null, seq = seq, via = via, at = time))
                        } else if (via != null) {
                            appendItem(ChatRender.Item.ViaTag(via, seq))
                        }
                    }
                    reconcileOutbox()
                }
                if (kind == "bot" || kind == "user") {
                    // 实时条目附带的交付文件与图片引用即时显示（dsbot-reader-files）——放在消息之后追加
                    val extras = ChatRender.extras(work.keepwriting.core.DsbotModels.ChatItem(null, null, null, null, null, item))
                    if (extras.isNotEmpty()) pendingExtras = extras
                }
                if (kind == "bot" && text != null) {
                    val seq = (item.members["seq"] as? Json.Value.NumberValue)?.raw?.toLongOrNull()
                    val at = (item.members["time"] as? Json.Value.NumberValue)?.raw?.toLongOrNull()
                    val name = (item.members["name"] as? Json.Value.StringValue)?.value
                    val color = (item.members["color"] as? Json.Value.StringValue)?.value
                    val botId = ((obj.members["botId"] ?: item.members["botId"]) as? Json.Value.StringValue)?.value
                    // 与私聊同款：end 定格过的无序号同文本条目升级补序号，不重复追加
                    // 群长帖的全文文件随实时条目带上（「阅读全文」，dsbot-reader-files）
                    val whole = (ChatRender.renderItem(work.keepwriting.core.DsbotModels.ChatItem("bot", text, null, seq, null, item)) as? ChatRender.Item.Message)?.wholeFileJson
                    when (val d = ChatRender.appendBotMessage(rows.map { it.item }, text, seq, at)) {
                        is ChatRender.AppendDecision.Add ->
                            appendItem((d.item as ChatRender.Item.Message).copy(speakerName = name, speakerColor = color, speakerBotId = botId, wholeFileJson = whole))
                        is ChatRender.AppendDecision.Upgrade -> {
                            val cur = rows.toMutableList()
                            if (d.index in cur.indices) {
                                cur[d.index] = Row(cur[d.index].key, d.item.copy(speakerName = name, speakerColor = color, speakerBotId = botId, wholeFileJson = whole))
                                rows = cur
                            }
                        }
                    }
                }
                pendingExtras?.let { extras -> for (x in extras) if (rows.none { it.item == x }) appendItem(x) }
                pendingExtras = null
            }
        }
    }

    fun stopRoomWork() {
        val id = roomId ?: return
        // 在途登记与回调清除都在 executor 线程：单线程读改写，回调的清除不会覆盖刚登记的在途
        execute(Runnable {
            if (roomId != id || stoppingRoom) return@Runnable
            stoppingRoom = true
            api("stop-room-work", RoomChat.stopRoomWork(id)) { res ->
                val sameRoom = roomId == id
                if (sameRoom) stoppingRoom = false
                when (res) {
                    is DsbotApi.Result.Ok -> info(tr("已请求停止群工作", "Asked the group to stop"))
                    // 已换群：旧群的失败不落进新群的行内提示位
                    else -> if (sameRoom) notice = tr("停止群失败", "Could not stop the group")
                }
            }
        })
    }

    /** 群内停止单个成员：必须带真实群 id，roomId 为空串是私聊停止形态，会停掉该 Bot 私聊里的工作。 */
    fun stopMember(botId: String) {
        val id = roomId ?: return
        execute(Runnable {
            if (roomId != id || botId in stoppingMembers) return@Runnable
            stoppingMembers = stoppingMembers + botId
            api("stop-member-work", RoomChat.stopMemberWork(id, botId)) { res ->
                val sameRoom = roomId == id
                if (sameRoom) stoppingMembers = stoppingMembers - botId
                when (res) {
                    is DsbotApi.Result.Ok -> info(tr("已请求停止该成员", "Asked the member to stop"))
                    else -> if (sameRoom) notice = tr("停止成员失败", "Could not stop the member")
                }
            }
        })
    }

    /** 成功类提示走 Snackbar 通道：行内 notice 固定为错误色，成功提示落在那里会被读成失败。 */
    private fun info(text: String) {
        val sink = onInfo
        if (sink != null) sink(text) else notice = text
    }

    fun showProgress() {
        val id = roomId ?: return
        api("room-progress", RoomChat.roomProgress(id)) { res ->
            notice = when (res) {
                is DsbotApi.Result.Ok -> {
                    // value 为成员进度数组：逐元素取 botId/阶段文本；空数组=当前无进行中工作
                    val arr = res.value as? Json.Value.Array
                    val lines = arr?.items?.mapNotNull { el ->
                        val o = el as? Json.Value.Object ?: return@mapNotNull null
                        val who = listOf("botId", "name").firstNotNullOfOrNull { k ->
                            (o.members[k] as? Json.Value.StringValue)?.value
                        } ?: "?"
                        val what = listOf("stage", "task", "summary", "text").firstNotNullOfOrNull { k ->
                            (o.members[k] as? Json.Value.StringValue)?.value
                        } ?: ""
                        who + if (what.isNotEmpty()) ": " + what else ""
                    }.orEmpty()
                    if (lines.isEmpty()) tr("当前没有成员在工作", "No member is working") else tr("成员进度：", "Member progress:") + lines.joinToString("; ").take(200)
                }
                is DsbotApi.Result.BotError -> tr("进度不可用：", "Progress unavailable: ") + res.code
                is DsbotApi.Result.Failure -> tr("进度不可用（网络）", "Progress unavailable (network)")
            }
        }
    }

    fun goalDraft(text: String) {
        val id = roomId ?: return
        api("goal-draft", RoomChat.goalDraft(id, text)) { res ->
            notice = when (res) {
                is DsbotApi.Result.Ok -> tr("目标草稿已提交：${Json.encode(res.value).take(150)}", "Goal draft submitted: ${Json.encode(res.value).take(150)}")
                is DsbotApi.Result.BotError -> tr("目标草稿失败：${res.code} ${res.message.take(60)}", "Goal draft failed: ${res.code} ${res.message.take(60)}")
                is DsbotApi.Result.Failure -> tr("目标草稿失败（网络）", "Goal draft failed (network)")
            }
        }
    }

    fun goalControl(action: String) {
        val id = roomId ?: return
        api("goal-control", RoomChat.goalControl(id, action)) { res ->
            notice = when (res) {
                is DsbotApi.Result.Ok -> tr("目标操作（$action）完成：${Json.encode(res.value).take(120)}", "Goal action ($action) done: ${Json.encode(res.value).take(120)}")
                is DsbotApi.Result.BotError -> tr("目标操作失败：${res.code}", "Goal action failed: ${res.code}")
                is DsbotApi.Result.Failure -> tr("目标操作失败（网络）", "Goal action failed (network)")
            }
        }
    }


    /** 卡片作答（dsbot-interactive-cards / dsbot043-user-questions）：与私聊对称支持 userQuestions 错误映射与 stale 刷新。 */
    fun answerCard(endpoint: String, payloadJson: String, onDone: (Boolean) -> Unit) {
        val isUserQuestion = work.keepwriting.core.UserQuestions.isEndpoint(endpoint)
        execute(Runnable {
            api(endpoint, payloadJson) { res ->
                when (res) {
                    is DsbotApi.Result.Ok -> {
                        if (isUserQuestion) onStateRefresh?.invoke()
                        onDone(true)
                    }
                    is DsbotApi.Result.BotError -> {
                        notice = if (isUserQuestion) {
                            work.keepwriting.core.UserQuestions.errorMessage(res.code, res.message)
                        } else {
                            work.keepwriting.core.ChatBars.actionError(res.code)
                        }
                        if (isUserQuestion && res.code == "bot/stale") onStateRefresh?.invoke()
                        onDone(false)
                    }
                    is DsbotApi.Result.Failure -> {
                        notice = if (isUserQuestion) {
                            work.keepwriting.core.UserQuestions.errorMessage(null, null)
                        } else {
                            work.keepwriting.core.ChatBars.actionError("network")
                        }
                        onDone(false)
                    }
                }
            }
        })
    }

    fun postNotice(text: String?) {
        execute(Runnable { notice = text })
    }

    // ---- 群统计：逐成员 run-stats 汇总成一份可读弹窗 ----

    var statsText by mutableStateOf<String?>(null)
        private set

    /** 汇总 [ids]（与 [names] 一一对应）各成员的 run-stats；全部应答后拼接展示。 */
    fun showStats(ids: List<String>, names: List<String>) {
        if (ids.isEmpty()) {
            statsText = tr("群内没有成员", "No members in this group")
            return
        }
        val parts = arrayOfNulls<String>(ids.size)
        val pending = java.util.concurrent.atomic.AtomicInteger(ids.size)
        ids.forEachIndexed { i, id ->
            api("run-stats", "{\"botId\":${work.keepwriting.core.JsonString.of(id)}}") { res ->
                parts[i] = if (res is DsbotApi.Result.Ok) {
                    val body = work.keepwriting.core.BotStatsText.runStats(res.value).ifEmpty { tr("暂无统计数据", "No stats yet") }
                    tr("【${names.getOrElse(i) { id }}】\n$body", "[${names.getOrElse(i) { id }}]\n$body")
                } else {
                    tr("【${names.getOrElse(i) { id }}】统计不可用", "[${names.getOrElse(i) { id }}] stats unavailable")
                }
                if (pending.decrementAndGet() == 0) {
                    statsText = parts.filterNotNull().joinToString("\n\n")
                }
            }
        }
    }

    fun dismissStats() {
        statsText = null
    }

    /** 本条实时消息附带的内容，等消息本身追加后再追加（executor 内用）。 */
    private var pendingExtras: List<ChatRender.Item>? = null

    private fun appendItem(item: ChatRender.Item) {
        // 追加前的时间分隔（android-chat-polish）：与列表里最近一条带时间消息间隔超阈值时插一行
        val cur = rows
        val sep = ChatRender.junctionSeparator(cur.map { it.item }, listOf(item))
        val next = ArrayList<Row>(cur.size + (if (sep != null) 2 else 1))
        next.addAll(cur)
        if (sep != null) next.add(Row(nextRowKey++, sep))
        next.add(Row(nextRowKey++, item))
        rows = next
        if (openPending) liveInFlight.add(item)
    }
}
